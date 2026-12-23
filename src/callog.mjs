// Call log: one JSONL line per request sent to TypeSafe Jev, tagged with the process that sent
// it, so the number of calls can be split by origin. Never holds prompt text.
import { appendFileSync, mkdirSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";

export const DEFAULT_CALL_FILE = join(homedir(), ".jev-router", "chamadas.jsonl");

/** Origin tag: JEV_ORIGEM from the caller's environment, else the router's own turn. */
export function origemDaChamada(env = process.env) {
  return env.JEV_ORIGEM?.trim() || "jev-router-turno";
}

/** Appends one call record. A broken log must never affect a request. */
export function logCall({ origem, ok, ms, erro = null, file = process.env.JEV_CALL_LOG || DEFAULT_CALL_FILE }) {
  try {
    mkdirSync(dirname(file), { recursive: true });
    const record = { ts: new Date().toISOString(), origem, ok, ms, erro: erro ? String(erro).slice(0, 120) : null };
    appendFileSync(file, `${JSON.stringify(record)}\n`, { mode: 0o600 });
  } catch {
    // Counting is best-effort.
  }
}
