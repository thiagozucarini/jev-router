import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { maskPersonal } from "../src/mask.mjs";

// Defeito que estes testes prendem: o roteador enviava o texto do pedido à TypeSafe sem mascarar dado pessoal.
test("mascara e-mail, CPF, CNPJ e telefone", () => {
  const out = maskPersonal("mande para ana@exemplo.com, CPF 123.456.789-09, CNPJ 12.345.678/0001-90, tel (11) 91234-5678");
  assert.doesNotMatch(out, /ana@exemplo|123\.456|12\.345|91234/);
  assert.match(out, /<email>.*<cpf>.*<cnpj>.*<tel>/);
});

test("mascara caminho com nome de usuário do Windows", () => {
  assert.equal(maskPersonal("abra C:\\Users\\Maria\\Documentos\\a.txt"), "abra ~\\Documentos\\a.txt");
});

test("não altera texto de código comum nem números curtos", () => {
  const t = "rode node --test e veja 117 testes em 48 s, porta 56953";
  assert.equal(maskPersonal(t), t);
});

// Defeito de 12/12/2026: o nome do usuário foi escrito no código, num repositório com remoto no GitHub.
test("mascara nomes lidos de arquivo fora do repositório", () => {
  const dir = mkdtempSync(join(tmpdir(), "mask-"));
  const arq = join(dir, "nomes.txt");
  writeFileSync(arq, "Fulana\r\nde Tal\n\n");
  assert.equal(maskPersonal("Fulana pediu; fulana de tal; Fulanas ficam", arq),
    "<nome> pediu; <nome> <nome>; Fulanas ficam");
  assert.equal(maskPersonal("Fulana", join(dir, "nao-existe.txt")), "Fulana");
});

test("o código não traz os nomes do arquivo local de nomes", (t) => {
  let names;
  try {
    names = readFileSync(join(homedir(), ".jev-router", "nomes.txt"), "utf8").split(/\r?\n/).map((s) => s.trim()).filter(Boolean);
  } catch {
    return t.skip("sem ~/.jev-router/nomes.txt nesta máquina");
  }
  for (const f of ["../src/mask.mjs", "./mask.test.mjs"]) {
    const src = readFileSync(new URL(f, import.meta.url), "utf8").toLowerCase();
    for (const n of names) assert.ok(!src.includes(n.toLowerCase()), `${f} contém um nome do arquivo local`);
  }
});

test("aceita valor não texto sem quebrar", () => {
  assert.equal(maskPersonal(undefined), "");
  assert.equal(maskPersonal(42), "42");
});

// Defeito de 29/12/2026: só C:\\Users\\ era mascarado; o nome vazava em caminho com barra normal.
test("mascara caminho de usuário com barra normal e do Git Bash", () => {
  assert.equal(maskPersonal("abra c:/Users/Maria/a.txt e /c/Users/Maria/b.txt"), "abra ~/a.txt e ~/b.txt");
});
