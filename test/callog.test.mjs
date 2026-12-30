import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { zstdDecompressSync } from "node:zlib";
import { logCall, origemDaChamada } from "../src/callog.mjs";
import { askJev } from "../src/router.mjs";

const tmp = () => join(mkdtempSync(join(tmpdir(), "callog-")), "chamadas.jsonl");

test("origemDaChamada usa JEV_ORIGEM e cai no turno do roteador", () => {
  assert.equal(origemDaChamada({ JEV_ORIGEM: " conferir-eval " }), "conferir-eval");
  assert.equal(origemDaChamada({}), "jev-router-turno");
  assert.equal(origemDaChamada({ JEV_ORIGEM: "  " }), "jev-router-turno");
});

test("logCall grava uma linha JSON sem texto de prompt", () => {
  const file = tmp();
  logCall({ origem: "teste", ok: true, ms: 12, file });
  logCall({ origem: "teste", ok: false, ms: 3, erro: "x".repeat(300), file });
  const [a, b] = readFileSync(file, "utf-8").trim().split("\n").map(JSON.parse);
  assert.equal(a.origem, "teste");
  assert.equal(a.ok, true);
  assert.equal(a.erro, null);
  assert.equal(b.erro.length, 120);
  assert.ok(!("prompt" in a));
});

test("askJev registra a chamada com a origem quando falha sem chave", async () => {
  const file = tmp();
  const saved = { ...process.env };
  try {
    delete process.env.JEV_API_KEY;
    delete process.env.TYPESAFE_API_KEY;
    process.env.JEV_ORIGEM = "teste-askjev";
    process.env.JEV_CALL_LOG = file;
    const r = await askJev({
      prompt: "pedido de teste",
      current: "sonnet",
      contextTokens: 0,
      models: [{ id: "claude-haiku-5-5" }, { id: "claude-sonnet-5-5" }],
    });
    assert.equal(r, null);
    assert.ok(existsSync(file));
    const rec = JSON.parse(readFileSync(file, "utf-8").trim());
    assert.equal(rec.origem, "teste-askjev");
    assert.equal(rec.ok, false);
    assert.ok(!readFileSync(file, "utf-8").includes("pedido de teste"));
  } finally {
    process.env = saved;
  }
});

test("askJev manda a versão fixa do Jev, não o alias jev-latest", async () => {
  const saved = { ...process.env };
  const fetchReal = globalThis.fetch;
  let corpo;
  try {
    delete process.env.TYPESAFE_DEFAULT_MODEL;
    process.env.JEV_API_KEY = "teste";
    process.env.JEV_CALL_LOG = tmp();
    globalThis.fetch = async (_url, init) => {
      corpo = init.body;
      return new Response("{}", { status: 400 });
    };
    const { askJev: novo } = await import("../src/router.mjs?versao-fixa");
    await novo({ prompt: "oi", current: "sonnet", contextTokens: 0, models: [{ id: "claude-haiku-5-5" }] });
    const texto = typeof corpo === "string" ? corpo : zstdDecompressSync(Buffer.from(corpo)).toString("utf-8");
    assert.equal(JSON.parse(texto).model, "jev-1.16.0");
  } finally {
    globalThis.fetch = fetchReal;
    process.env = saved;
  }
});
