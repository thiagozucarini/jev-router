import { test } from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { startProxy } from "../src/proxy.mjs";
import { abArm } from "../src/policy.mjs";
import { readEvalLog } from "../src/evallog.mjs";
import { abReport, formatAb } from "../src/replay.mjs";

const on = { JEV_AB: "1", JEV_EFFORT: "auto", JEV_CHEAP_FIRST: "1", JEV_EVAL_LOG: "1" };
const keys = Array.from({ length: 400 }, (_, i) => `conversa-${i}`);

test("sorteio desligado não dá braço", () => assert.equal(abArm("x", {}), null));

test("braço é estável por conversa e divide perto de metade", () => {
  const arms = keys.map((k) => abArm(k, on));
  assert.deepEqual(arms, keys.map((k) => abArm(k, on)));
  const novo = arms.filter((a) => a === "novo").length;
  assert.ok(novo > 160 && novo < 240, String(novo));
});

/** Uma conversa nova, com pedido difícil, pelo proxy; devolve o corpo enviado e a decisão gravada. */
async function run(t, wanted) {
  const dir = mkdtempSync(join(tmpdir(), "jev-ab-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const log = join(dir, "eval.jsonl");
  const seen = [];
  const upstream = http.createServer((req, res) => {
    const chunks = [];
    req.on("data", (c) => chunks.push(c));
    req.on("end", () => {
      seen.push(JSON.parse(Buffer.concat(chunks).toString()));
      res.end('{"type":"message"}');
    });
  });
  await new Promise((resolve) => upstream.listen(0, "127.0.0.1", resolve));
  t.after(() => {
    upstream.closeAllConnections();
    upstream.close();
  });
  const route = async ({ models }) => ({
    choice: models.find((m) => m.tier === "haiku").id,
    confidence: 0.9,
    ms: 1,
    metrics: { taskComplexity: 0.9, reasoningRequired: 0.9 },
  });
  const env = { JEV_AB: "1", JEV_EFFORT: "auto", JEV_CHEAP_FIRST: "1", JEV_EVAL_LOG: log };
  const { port, close } = await startProxy({ upstreamURL: `http://127.0.0.1:${upstream.address().port}`, env, route });
  t.after(close);
  // Tenta textos até cair no braço pedido.
  for (let i = 0; i < 40; i++) {
    await fetch(`http://127.0.0.1:${port}/v1/messages`, {
      method: "POST",
      body: JSON.stringify({ model: "jev-router", tools: [{ name: "Bash" }], output_config: { effort: "max" }, metadata: { user_id: JSON.stringify({ session_id: `s${i}` }) }, messages: [{ role: "user", content: `pedido ${i}` }] }),
    }).then((r) => r.text());
    const rec = readEvalLog(log).filter((r) => r.type === "decision").at(-1);
    if (rec.arm === wanted) return { body: seen.at(-1), rec };
  }
  assert.fail(`nenhuma conversa caiu em ${wanted}`);
}

test("braço antigo: esforço do usuário intacto e sem piso de sonnet", async (t) => {
  const { body, rec } = await run(t, "antigo");
  assert.equal(body.output_config.effort, "max");
  assert.equal(rec.tier, "haiku");
});

test("braço novo: esforço automático e piso de sonnet", async (t) => {
  const { body, rec } = await run(t, "novo");
  assert.equal(body.output_config.effort, "low");
  assert.equal(rec.tier, "sonnet");
});

test("ab: resume por braço, por conversa, e separa os pedidos difíceis", () => {
  const turn = (arm, conv, n, hard, errors) => [
    { type: "decision", turnId: `${conv}-${n}`, conv, session: conv, arm, tier: "haiku", contextTokens: 1000, metrics: { reasoningRequired: hard ? 0.9 : 0.1 } },
    { type: "outcome", turnId: `${conv}-${n}`, toolErrors: errors, retries: 0, userCorrected: false, usage: { input_tokens: 1_000_000, output_tokens: 0 } },
  ];
  const r = abReport([
    ...turn("novo", "a", 1, true, 1),
    ...turn("novo", "a", 2, false, 0),
    ...turn("antigo", "b", 1, true, 0),
    { type: "decision", turnId: "sem-braco", conv: "c", arm: null, tier: "haiku" },
  ]);
  assert.equal(r.all.novo.conversations, 1);
  assert.equal(r.all.novo.turns, 2);
  assert.equal(r.all.novo.negativeByConversation, 0.5);
  assert.equal(r.hard.novo.turns, 1);
  assert.equal(r.hard.novo.negativeByConversation, 1);
  assert.equal(r.hard.antigo.negativeByConversation, 0);
  assert.ok(r.all.antigo.cost > 0);
  assert.match(formatAb(r), /antigo/);
  // defeito: o relatório mostrava o resultado antes da amostra completa (convite a espiar).
  assert.doesNotMatch(formatAb(r), /sinal negativo|diferença|US\$/);
});

test("defeito: sem sessão, sem log ou sem as regras ligadas não há sorteio", () => {
  assert.equal(abArm("", on), null);
  for (const k of ["JEV_EFFORT", "JEV_CHEAP_FIRST", "JEV_EVAL_LOG"]) assert.equal(abArm("x", { ...on, [k]: undefined }), null);
});

test("defeito: o custo do ab cobrava o turno inteiro no modelo inicial", () => {
  const r = abReport([
    { type: "decision", turnId: "t", conv: "a", session: "s", arm: "antigo", tier: "haiku" },
    { type: "outcome", turnId: "t", toolErrors: 1, retries: 0, usage: { input_tokens: 10 }, cost: 8.1 },
  ]);
  assert.equal(r.all.antigo.cost, 8.1);
});

test("defeito: cada resposta é cobrada no modelo que a atendeu", async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "jev-ab-cost-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const log = join(dir, "eval.jsonl");
  const upstream = http.createServer((req, res) => {
    req.resume();
    req.on("end", () => res.end('{"type":"message","usage":{"input_tokens":30000,"output_tokens":0}}'));
  });
  await new Promise((resolve) => upstream.listen(0, "127.0.0.1", resolve));
  t.after(() => {
    upstream.closeAllConnections();
    upstream.close();
  });
  const route = async ({ models }) => ({ choice: models.find((m) => m.tier === "haiku").id, confidence: 0.9, ms: 1, metrics: { taskComplexity: 0.1, reasoningRequired: 0.1 } });
  const { port, close } = await startProxy({ upstreamURL: `http://127.0.0.1:${upstream.address().port}`, env: { JEV_EVAL_LOG: log }, route });
  t.after(close);
  const send = (content) =>
    fetch(`http://127.0.0.1:${port}/v1/messages`, {
      method: "POST",
      body: JSON.stringify({ model: "jev-router", tools: [{ name: "Bash" }], messages: content }),
    }).then((r) => r.text());
  const first = [{ role: "user", content: "um" }];
  for (let i = 0; i < 5; i++) await send(i ? [...first, { role: "assistant", content: [] }, { role: "user", content: [{ type: "tool_result", tool_use_id: "t", content: "ok" }] }] : first);
  await send([...first, { role: "user", content: "dois" }]);
  const out = readEvalLog(log).find((r) => r.type === "outcome");
  // 5 respostas de 30k no haiku: 5 x 30000 x 0,1 / 1e6. Somadas, cairiam na faixa de 100k (5x mais caro).
  assert.equal(Number(out.cost.toFixed(4)), 0.015);
});

test("defeito: npm test herdava as variáveis JEV_* do usuário e gravava no log real", () => {
  assert.deepEqual(Object.keys(process.env).filter((k) => k.startsWith("JEV_")), []);
});

test("defeito: decisão sem sessão (gravada por teste) entrava no sorteio", () => {
  const r = abReport([
    { type: "decision", turnId: "t", conv: "a", session: null, arm: "novo", tier: "haiku" },
    { type: "outcome", turnId: "t", toolErrors: 0, retries: 0, usage: {} },
  ]);
  assert.equal(r.all.novo.turns, 0);
});
