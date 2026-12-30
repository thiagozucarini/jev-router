import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

// Carregado antes de cada arquivo de teste (npm test): sem as variáveis JEV_* do usuário, para o teste não
// gravar no log real (~/.jev-router/eval.jsonl) nem mudar de resultado conforme a máquina.
for (const name of Object.keys(process.env)) if (name.startsWith("JEV_")) delete process.env[name];

// Pasta temporária própria: o proxy grava ali o modelo de cada conversa, e um teste não pode ler o que outra
// execução (ou o jev em uso) gravou.
const tmp = mkdtempSync(join(tmpdir(), "jev-test-"));
for (const name of ["TMPDIR", "TEMP", "TMP"]) process.env[name] = tmp;
const clean = () => {
  try {
    rmSync(tmp, { recursive: true, force: true });
  } catch {
    // Arquivo ainda preso por outro processo; o sistema limpa depois.
  }
};
// Registrado só no fim: o log de avaliação também grava ao sair e recriaria a pasta.
process.once("beforeExit", () => process.on("exit", clean));
