// Every routing decision knob lives here, so the whole policy is reviewable in one file.
import { choice, score } from "@typesafe-ai/sdk";

/**
 * Model tiers, cheapest first. `id` is what goes into the API request body; `family` is the
 * substring used to recognise whatever model Claude Code asked for, which may be an older
 * version within the same tier such as `claude-sonnet-4-6`. The capability flags come from
 * the Agent SDK's model catalogue. Claude 5 tiers all take `effort`; thinking is adaptive
 * (Haiku may also turn it off). Manual thinking budgets are rejected, so proxy.applyTier
 * rewrites them.
 */
export const DOCS_CHECKED = "2026-12-30"; // data da última conferência com a documentação (conferir-modelos)
const COMMON = { contextTokens: 1_000_000, maxOutputTokens: 128_000 };
export const EFFORTS = ["low", "medium", "high", "xhigh", "max"];

// Uma linha por modelo: a conferência diária (~/.claude/ferramentas/conferir-modelos) lê e edita estas linhas.
// usd = [entrada, saída] por milhão de tokens; cacheHit = fração do preço de entrada nos acertos de cache.
export const TIERS = [
  { ...COMMON, name: "haiku", id: "claude/claude-haiku-5-5", family: "haiku", thinking: true, effort: true, defaultEffort: "medium", minEffort: "low", usd: [0.1, 0.5], usdOver100k: [0.5, 2.5], cacheHit: 0.1 },
  { ...COMMON, name: "sonnet", id: "claude/claude-sonnet-5-6", family: "sonnet", thinking: true, effort: true, defaultEffort: "medium", minEffort: "low", usd: [2, 10], cacheHit: 0.05 },
  { ...COMMON, name: "opus", id: "claude/claude-opus-5-6", family: "opus", thinking: true, effort: true, defaultEffort: "medium", minEffort: "low", usd: [4, 20], cacheHit: 0.05 },
  { ...COMMON, name: "fable", id: "claude/claude-fable-5-2", family: "fable", thinking: true, effort: true, defaultEffort: "high", minEffort: "low", usd: [8, 40], cacheHit: 0.025 },
];

export const TIER_NAMES = TIERS.map((t) => t.name);

export const rankOf = (name) => TIER_NAMES.indexOf(name);

export const idOf = (name) => TIERS.find((t) => t.name === name)?.id;

export const tierSpec = (name) => TIERS.find((t) => t.name === name);

/**
 * Sentinel model id offered as an extra row in Claude Code's /model picker. Claude Code
 * sends it verbatim because it does not validate model names behind a custom base URL, so
 * its presence in a request is an exact signal that the user wants this turn routed. Any
 * other model means the user picked one themselves and it must be passed straight through.
 */
export const AUTO_MODEL = "jev-router";

/** Whether a request should be routed, or passed through as the user's own choice. */
export const isAuto = (model) => model === AUTO_MODEL;

/** Tier name for a model string Claude Code sent, or null if we don't recognise it. */
export const tierOf = (model) =>
  TIERS.find((t) => typeof model === "string" && model.includes(t.family))?.name ?? null;

/**
 * Fable bills extra usage credits, so it is opt-in. Everything else is covered by a normal
 * subscription.
 */
export const availableTiers = () =>
  TIER_NAMES.filter((n) => n !== "fable" || process.env.JEV_ALLOW_FABLE === "1");

/** Versão fixa: `jev-latest` muda sem aviso e os limiares abaixo valem para uma versão. */
export const JEV_MODEL = "jev-1.16.0";

export const THRESHOLDS = {
  /** Below this Jev confidence we refuse to downgrade and cap upgrades at `uncertainCeiling`. */
  minConfidence: 0.3,
  /** Safest tier to land on when Jev is unsure. */
  uncertainCeiling: "sonnet",
  /**
   * Switching models invalidates the prompt cache; the next turn re-sends the whole
   * conversation. Measured at ~23.6k cache-creation tokens switching into Opus, so a
   * downgrade only pays off while the conversation is still small.
   */
  downgradeMaxContextTokens: 20000,
  /** Para o haiku a descida se paga bem acima disso; o teto é o degrau de preço dele em 100k. */
  downgradeToHaikuMaxContextTokens: 98000,
  /** Complexidade (0 a 1, dada pelo Jev) a partir da qual o cheap-first começa em sonnet. */
  complexSonnetAt: 0.3,
  /**
   * Per-attempt Jev HTTP timeout and the hard wall-clock deadline for the whole routing
   * call. Measured: ~300-350ms warm, ~900-1000ms on the first call (TLS handshake), so the
   * deadline leaves room for one retry after a cold-start timeout.
   */
  jevTimeoutMs: 1500,
  jevDeadlineMs: 3000,
  jevMaxRetries: 1,
};

/**
 * JEV_EFFORT=auto: abaixo de `at` (nota de raciocínio do Jev) usa low; a partir dele, `above`.
 * `onFailure` é o nível para o qual o esforço sobe quando o turno falha (null: sobe o modelo).
 * Calibração de 2026-12-22, 342 tarefas de resposta única: no haiku, high acertou 205 contra 180 do low
 * nas notas >= 0,4 (p=0,0003); no sonnet nenhum nível mudou o acerto. Opus não foi calibrado aqui: o corte
 * segue a medição da Anthropic (low 87,4% contra medium 92,8% em problemas difíceis).
 */
export const EFFORT_RULES = {
  haiku: { at: 0.4, above: "high", onFailure: "high" },
  sonnet: { at: Infinity, above: "low", onFailure: null },
  opus: { at: 0.4, above: "medium", onFailure: "high" },
  fable: { at: 0.4, above: "medium", onFailure: "high" },
};

export const CONTEXT_WINDOW_TOKENS = 200000;

const COMPLEXITY_SCALE = [
  "None",
  "Very low",
  "Low",
  "Some",
  "Moderate",
  "Moderate to high",
  "High",
  "Very high",
  "Severe",
  "Extreme",
];

export const COMPLEXITY_MAX_SCORE = COMPLEXITY_SCALE.length - 1;

/** Phrases that mean "the human already decided", checked against the raw prompt. */
export const OVERRIDE_PATTERNS = TIERS.map((t) => ({
  tier: t.name,
  re: new RegExp(
    `\\b(?:use|switch to|with|on)\\s+(?:${{
      haiku: "haiku|fast|luna",
      sonnet: "sonnet|balanced|terra",
      opus: "opus|strong|sol",
      fable: "fable|long|astra",
    }[t.name]})\\b`,
    "i",
  ),
}));

export const QUESTIONS = {
  task_complexity: score(
    "How complex is the coding task overall, including ambiguity, scope, and blast radius?",
    COMPLEXITY_SCALE,
  ),
  reasoning_required: score(
    "How much reasoning is required to complete the request correctly in one pass?",
    COMPLEXITY_SCALE,
  ),
  tool_complexity: score(
    "How complex is the tool use required, from no tools to many coordinated or stateful operations?",
    COMPLEXITY_SCALE,
  ),
};

const GUIDANCE = {
  haiku: {
    what: "Trivial, mechanical, or purely factual work.",
    signals: ["Rename, reformat, comment, or run one obvious command"],
    not_for: "Design judgement or multi-file reasoning.",
  },
  sonnet: {
    what: "Ordinary day-to-day engineering with a clear, bounded shape.",
    signals: ["Implement a specified function, test existing behaviour, or fix an understood local bug"],
    not_for: "Open-ended architecture, subtle concurrency, or unknown-cause debugging.",
  },
  opus: {
    what: "Hard reasoning, ambiguity, or high blast radius.",
    signals: ["Unknown-cause debugging, cross-module design, security, auth, concurrency, or migrations"],
    not_for: "Routine work with a clear implementation.",
  },
  fable: {
    what: "Very large or long-running work beyond a normal focused session.",
    signals: ["Whole-repo migration, unusually large context, or multi-hour autonomous execution"],
    not_for: "Anything a strong model can finish in one focused session.",
  },
};

/** Build a Jev choice from the exact models available to this account and CLI. */
export const questionForModels = (models) =>
  choice(
    [
      "Pick the cheapest exact model that can fully complete this coding request in one pass, without retrying on a stronger model.",
      "Treat different model versions as separate choices. Judge required reasoning, not requested reply length.",
    ],
    Object.fromEntries(
      models.map(({ id, tier, description }) => [
        id,
        { model: description ?? id, ...GUIDANCE[tier] },
      ]),
    ),
  );

/** Whether policy accepted Jev's exact model, including a version change within one tier. */
export const shouldUseExactModel = (reason, chosenTier, finalTier) =>
  (reason === "jev" || reason === "jev/no-change") && chosenTier === finalTier;
