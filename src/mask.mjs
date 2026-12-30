// Mascara dado pessoal antes de o texto do pedido sair para a TypeSafe (declarado no CLAUDE.md global, 10/12/2026).
// shortcut: regex local; só pega formatos fixos. Telefone exige hífen ou parênteses.
import { readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

const RULES = [
  [/[\w.+-]+@[\w-]+\.[\w.]+/g, "<email>"],
  [/\b\d{2}\.?\d{3}\.?\d{3}\/?\d{4}-?\d{2}\b/g, "<cnpj>"],
  [/\b\d{3}\.?\d{3}\.?\d{3}-?\d{2}\b/g, "<cpf>"],
  [/\(\d{2}\)\s?9?\d{4}-?\d{4}|\b\d{2}\s?9?\d{4}-\d{4}\b/g, "<tel>"],
  [/(?:\b[a-z]:|\/[a-z])[\\/]+Users[\\/]+[^\\/\s]+/gi, "~"],
];

// Nomes de pessoas ficam fora do repositório (dado pessoal não vai ao git): um por linha.
// shortcut: só nomes listados; nome que não está no arquivo passa. Trocar por NER se precisar de mais.
const NAMES_FILE = process.env.JEV_MASK_NAMES_FILE || join(homedir(), ".jev-router", "nomes.txt");
const cache = new Map();

function nameRule(file) {
  if (cache.has(file)) return cache.get(file);
  let rule = null;
  try {
    const names = readFileSync(file, "utf8").split(/\r?\n/).map((s) => s.trim()).filter(Boolean);
    if (names.length) {
      const alt = names.map((n) => n.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join("|");
      rule = new RegExp(`(?<![\\p{L}\\p{N}_])(?:${alt})(?![\\p{L}\\p{N}_])`, "giu");
    }
  } catch { /* arquivo ausente: sem máscara de nome (falha aberta) */ }
  cache.set(file, rule);
  return rule;
}

export function maskPersonal(text, namesFile = NAMES_FILE) {
  let out = String(text ?? "");
  for (const [re, tag] of RULES) out = out.replace(re, tag);
  const names = nameRule(namesFile);
  return names ? out.replace(names, "<nome>") : out;
}
