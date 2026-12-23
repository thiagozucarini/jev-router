import { createHash } from "node:crypto";
import { TIER_NAMES, THRESHOLDS as DEFAULT_THRESHOLDS, OVERRIDE_PATTERNS, EFFORT_RULES, rankOf } from "./config.mjs";

/** The tier the user named explicitly in the prompt, or null. */
export function detectOverride(prompt) {
  const hit = OVERRIDE_PATTERNS.find((p) => p.re.test(prompt ?? ""));
  return hit ? hit.tier : null;
}

/**
 * Nearest tier the account can actually run. Prefers stepping up rather than down so we
 * never silently hand a hard task to a weaker model, but never steps up into `fable`
 * (which bills extra usage credits) unless that is what was asked for.
 */
function clampToAvailable(tier, available) {
  if (available.includes(tier)) return tier;
  const rank = rankOf(tier);
  const up = TIER_NAMES.filter(
    (t, i) => i > rank && available.includes(t) && (t !== "fable" || tier === "fable"),
  );
  if (up.length) return up[0];
  const down = TIER_NAMES.filter((t, i) => i < rank && available.includes(t));
  return down.length ? down[down.length - 1] : null;
}

/**
 * Turns a Jev answer into the model we will actually run. Pure and total: any missing,
 * malformed, or unavailable input falls back to the model already in use.
 *
 * @param {object} input
 * @param {string} input.prompt        raw user prompt, for explicit-override detection
 * @param {?{choice: string, confidence: number}} input.jev  null when Jev failed
 * @param {string} input.current       tier currently active in the session
 * @param {string[]} input.available   tier names the account can run
 * @param {number} input.contextTokens approximate size of the conversation so far
 * @param {?string} [input.override]   explicit tier already detected (replay has no prompt text);
 *                                     when omitted it is detected from `prompt`
 * @param {object} [input.thresholds]  overrides for THRESHOLDS (replay of an alternative policy)
 * @returns {{tier: string, reason: string, changed: boolean}}
 */
export function decide({ prompt, jev, current, available, contextTokens = 0, firstTurn = false, override: given, thresholds, cheapFirst = false, corrected = false }) {
  const THRESHOLDS = { ...DEFAULT_THRESHOLDS, ...thresholds };
  const settle = (tier, reason) => {
    const final = clampToAvailable(tier, available) ?? current;
    const why = final === tier ? reason : `${reason}+unavailable`;
    return { tier: final, reason: final === current ? `${why}/no-change` : why, changed: final !== current };
  };

  const override = given !== undefined ? given : detectOverride(prompt);
  if (override) return settle(override, "override");

  // Cheap-first (opt-in, JEV_CHEAP_FIRST=1): pedido simples começa em haiku; a partir de
  // `complexSonnetAt` começa em sonnet (no experimento de 2026-12-22 o haiku perdeu nas tarefas difíceis).
  // Prova ou gabarito no primeiro turno vai a opus; correção do usuário sobe um degrau; nunca desce.
  if (cheapFirst) {
    if (firstTurn && EXAM.test(prompt ?? "")) return settle("opus", "cheap-first-exam");
    // O piso de sonnet vale só no 1º turno: aplicado em todo turno, a conversa longa ficava presa nele
    // (simulação no log: +140% de custo, contra +60% só no 1º turno). No meio, sobe por erro ou correção.
    const hard = firstTurn && jev?.metrics?.taskComplexity >= THRESHOLDS.complexSonnetAt;
    const base = firstTurn || !TIER_NAMES.includes(current) ? (hard ? "sonnet" : "haiku") : current;
    if (!corrected) return settle(base, hard ? "cheap-first-complex" : "cheap-first");
    const up = TIER_NAMES[rankOf(base) + 1];
    const ok = up && up !== "fable" && rankOf(up) <= rankOf("opus") && available.includes(up);
    return settle(ok ? up : base, ok ? "cheap-first-corrected" : "cheap-first");
  }

  if (!jev || !TIER_NAMES.includes(jev.choice)) return settle(current, "jev-unavailable");

  let target = jev.choice;

  if (jev.confidence < THRESHOLDS.minConfidence) {
    if (rankOf(target) < rankOf(current)) return settle(current, "low-confidence-no-downgrade");
    const ceiling = Math.max(rankOf(current), rankOf(THRESHOLDS.uncertainCeiling));
    if (rankOf(target) > ceiling) return settle(TIER_NAMES[ceiling], "low-confidence-capped");
  }

  // First turn: this conversation has built no prompt cache yet, so there is nothing to lose.
  const cacheLimit = target === "haiku" ? THRESHOLDS.downgradeToHaikuMaxContextTokens : THRESHOLDS.downgradeMaxContextTokens;
  if (rankOf(target) < rankOf(current) && !firstTurn && contextTokens > cacheLimit) {
    return settle(current, "downgrade-not-worth-cache-rebuild");
  }

  return settle(target, "jev");
}

/**
 * Loop escalation (opt-in, JEV_LOOP_ESCALATE). A turn that started on a cheap tier keeps it for
 * every tool-loop continuation; this lets observed trouble lift it once, mid-turn. Triggers are
 * a tool error (`error`) and a call to a tool with side effects (`side-effect`). It only ever
 * moves up, one step, never into `fable`, at most once per turn, and never under manual control.
 * The move rebuilds the prompt cache for the rest of the turn, which is why it is off by default.
 *
 * @param {object} input
 * @param {string} input.tier          tier the turn is running on
 * @param {boolean} input.escalated    whether this turn already escalated
 * @param {{toolErrors: number, sideEffects: number}} input.signals  from the continuation
 * @param {string[]} input.triggers    enabled triggers: "error", "side-effect"
 * @param {string[]} input.available   tier names the account can run
 * @param {string} [input.ceiling]     highest tier escalation may reach (default "opus")
 * @returns {?{tier: string, reason: string}} the new tier, or null to stay
 */
export function escalateInLoop({ tier, escalated, signals, triggers, available, ceiling = "opus" }) {
  if (escalated || !signals) return null;
  const why =
    triggers.includes("error") && signals.toolErrors > 0
      ? "loop-tool-error"
      : triggers.includes("side-effect") && signals.sideEffects > 0
        ? "loop-side-effect"
        : null;
  if (!why) return null;
  const next = TIER_NAMES[rankOf(tier) + 1];
  if (!next || next === "fable" || rankOf(next) > rankOf(ceiling) || !available.includes(next)) return null;
  return { tier: next, reason: why };
}

/**
 * Reads JEV_LOOP_ESCALATE: unset/"0" off, "1" tool errors only, or a comma list of triggers.
 * `side-effect` must be named: it counts every Bash call, read-only ones included, so it would
 * lift almost every coding loop.
 */
export function loopEscalationTriggers(env = process.env) {
  const raw = env.JEV_LOOP_ESCALATE;
  if (!raw || raw === "0") return [];
  if (raw === "1") return ["error"];
  return raw.split(",").map((s) => s.trim()).filter((s) => s === "error" || s === "side-effect");
}

/** Nível de esforço pela nota de raciocínio do Jev (0 a 1); null sem nota, e o do cliente fica. */
export function chooseEffort(reasoning, tier) {
  const rule = EFFORT_RULES[tier];
  if (!rule || typeof reasoning !== "number") return null;
  return reasoning >= rule.at ? rule.above : "low";
}

/** Reads JEV_EFFORT: "auto" deixa o jev escolher o esforço por turno. Desligado por padrão. */
/**
 * JEV_AB=1: sorteio para comparar a regra nova com a antiga no uso real. O braço sai de um hash da
 * unidade (sessão), então não muda quando o proxy reinicia. "antigo": sem esforço automático e sem o
 * piso de sonnet. Desligado, devolve null.
 */
export const abArm = (unit, env = process.env) =>
  // Sem sessão (1º pedido do `claude -p`), sem log ou sem as duas regras ligadas, não há o que comparar.
  env.JEV_AB === "1" && unit && env.JEV_EVAL_LOG && effortAutoEnabled(env) && cheapFirstEnabled(env) ? (createHash("sha1").update(String(unit)).digest()[0] & 1 ? "antigo" : "novo") : null;

export const effortAutoEnabled = (env = process.env) => env.JEV_EFFORT === "auto";

/** Reads JEV_CHEAP_FIRST: "1" turns the cheap-first mode on. Off by default. */
export const cheapFirstEnabled = (env = process.env) => env.JEV_CHEAP_FIRST === "1";

/** Prova ou questão de concurso: na escada só opus/low resolveu F1 nas duas repetições. */
const EXAM = /\b(prova|quest[ãa]o|quest[õo]es|gabarito)\b/i;

/** Erros de capacidade seguidos: zera quando uma continuação não tem erro de capacidade. */
export const capabilityStreak = (prev, signals) => (signals?.capErrors > 0 ? prev + 1 : 0);
