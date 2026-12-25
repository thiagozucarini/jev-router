// Regressões e regras de 2026-12-22 (relatório de cascata e roteamento).
import assert from "node:assert/strict";
import http from "node:http";
import test from "node:test";
import { continuationSignals } from "../src/evallog.mjs";
import { decide } from "../src/policy.mjs";
import { startProxy } from "../src/proxy.mjs";
import { replay } from "../src/replay.mjs";

const available = ["haiku", "sonnet", "opus"];
const jev = (complexity, choice = "opus") => ({ choice, confidence: 0.9, metrics: { taskComplexity: complexity } });
const cf = (over) => decide({ prompt: "faça", available, current: "opus", contextTokens: 500, cheapFirst: true, firstTurn: true, ...over });

const failed = (text) =>
  continuationSignals({
    messages: [
      { role: "assistant", content: [{ type: "tool_use", name: "Bash" }] },
      { role: "user", content: [{ type: "tool_result", is_error: true, content: text }] },
    ],
  }).capErrors;

test("defeito: falha de teste com número 5xx ou 'Hook' no nome não é erro de ambiente", () => {
  assert.equal(failed("AssertionError: expected 512 to equal 511"), 1);
  assert.equal(failed("TypeError: useHook is not a function"), 1);
});

test("erros de ambiente continuam fora da conta", () => {
  for (const e of ["HTTP 503 Service Unavailable", "API Error: 529 overloaded", "status code 502", "429 Too Many Requests", "EACCES: permission denied", "PreToolUse hook blocked it"]) {
    assert.equal(failed(e), 0, e);
  }
});

test("cheap-first: complexidade a partir de 0,3 começa em sonnet; abaixo, em haiku", () => {
  assert.equal(cf({ jev: jev(0.29) }).tier, "haiku");
  assert.equal(cf({ jev: jev(0.3) }).tier, "sonnet");
  assert.equal(cf({ jev: jev(0.9) }).tier, "sonnet");
});

test("cheap-first: o piso de sonnet vale só no 1º turno; no meio mantém o tier", () => {
  assert.equal(cf({ jev: jev(0.9), current: "haiku", firstTurn: false }).tier, "haiku");
  assert.equal(cf({ jev: jev(0.1), current: "sonnet", firstTurn: false }).tier, "sonnet");
  assert.equal(cf({ jev: jev(0.1), current: "opus", firstTurn: false }).tier, "opus");
});

test("descida para haiku se paga abaixo de 98 mil tokens; para sonnet segue o teto de 20 mil", () => {
  const d = (choice, contextTokens) => decide({ prompt: "x", available, current: "opus", jev: jev(0.1, choice), contextTokens }).tier;
  assert.equal(d("haiku", 90_000), "haiku");
  assert.equal(d("haiku", 120_000), "opus");
  assert.equal(d("sonnet", 90_000), "opus");
});

test("defeito: o replay reproduz as decisões gravadas em cheap-first", () => {
  const rec = (turnId, from, tier, reason, taskComplexity) => ({
    type: "decision", turnId, conv: "c", from, tier, reason, metrics: { taskComplexity },
    jevTier: "opus", confidence: 0.9, available, contextTokens: 500,
  });
  const r = replay([
    rec("1", "opus", "haiku", "cheap-first", 0.1),
    rec("2", "haiku", "sonnet", "cheap-first-corrected", 0.1),
  ]);
  assert.equal(r.changed, 0);
});

async function listen(t, handler) {
  const server = http.createServer(handler);
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  t.after(() => {
    server.closeAllConnections();
    server.close();
  });
  return `http://127.0.0.1:${server.address().port}`;
}

for (const [name, path, init] of [
  ["mensagens", "/v1/messages", { method: "POST", body: "{}" }],
  ["lista de modelos", "/v1/models", {}],
]) {
  test(`defeito: resposta cortada no meio (${name}) vira erro, não travamento`, async (t) => {
    const upstreamURL = await listen(t, (req, res) => {
      res.writeHead(200, { "content-type": "application/json", "content-length": "1000" });
      res.write("{\"a\":");
      setTimeout(() => res.destroy(), 50);
    });
    const { port, close } = await startProxy({ upstreamURL, env: {} });
    t.after(close);
    const outcome = await fetch(`http://127.0.0.1:${port}${path}`, { ...init, signal: AbortSignal.timeout(3000) })
      .then((r) => r.text())
      .then(() => "completa", (e) => e.name);
    assert.ok(outcome !== "completa" && outcome !== "TimeoutError", outcome);
  });
}

test("defeito: cliente que cancela antes da resposta da API não derruba o proxy (ERR_STREAM_UNABLE_TO_PIPE)", async (t) => {
  const client = new AbortController();
  let calls = 0;
  const upstreamURL = await listen(t, (req, res) => {
    calls += 1;
    if (calls > 1) return res.end("{}");
    client.abort();
    setTimeout(() => res.end("{}"), 100);
  });
  const { port, close } = await startProxy({ upstreamURL, env: {} });
  t.after(close);
  const url = `http://127.0.0.1:${port}/v1/messages`;
  await assert.rejects(fetch(url, { method: "POST", body: "{}", signal: client.signal }), { name: "AbortError" });
  await new Promise((resolve) => setTimeout(resolve, 300));
  assert.equal((await fetch(url, { method: "POST", body: "{}" })).status, 200);
});

test("defeito: a trava de cache precisa do contextTokens no proxy (faltava numa versão não commitada)", async (t) => {
  const seen = [];
  const upstreamURL = await listen(t, (req, res) => {
    const chunks = [];
    req.on("data", (c) => chunks.push(c));
    req.on("end", () => {
      seen.push(JSON.parse(Buffer.concat(chunks).toString()));
      res.end('{"type":"message"}');
    });
  });
  let tier = "opus";
  const route = async ({ models }) => ({ choice: models.find((m) => m.tier === tier).id, confidence: 0.95, ms: 1 });
  const { port, close } = await startProxy({ upstreamURL, env: {}, route });
  t.after(close);
  const send = (content) =>
    fetch(`http://127.0.0.1:${port}/v1/messages`, {
      method: "POST",
      body: JSON.stringify({ model: "jev-router", tools: [{ name: "Bash" }], messages: [{ role: "user", content: "a".repeat(600_000) }, { role: "assistant", content: "ok" }, { role: "user", content }] }),
    }).then((r) => r.text());
  await send("primeiro");
  tier = "haiku";
  await send("segundo");
  assert.match(seen[1].model, /opus/);
});

test("defeito: nomes e caminhos com timeout, network, hook ou rejected são erro do código", () => {
  for (const e of [
    "TypeError: setTimeout is not a function",
    "No module named 'networkx'",
    "Cannot find module './hooks/useAuth'",
    'React Hook "useState" is called conditionally',
    "promise rejected with 'bad input'",
    "expected 'blocked' to equal 'active'",
    "Error in src/sandbox/x.js",
    "KeyError: rate_limit",
    "expected status 500 to equal 200",
  ]) assert.equal(failed(e), 1, e);
  for (const e of [
    "Command timed out after 120s", "connect ETIMEDOUT", "network error", "rate limit exceeded",
    "Claude requested permissions to use Bash, but you haven't granted it yet.",
    "The user rejected this tool use", "PreToolUse:Bash hook error: blocked", "Request was aborted",
  ]) assert.equal(failed(e), 0, e);
});

test("defeito: o replay reproduz cheap-first-exam e complex sem jevTier", () => {
  const base = { type: "decision", conv: "x", from: "opus", confidence: 0.9, available, contextTokens: 500 };
  assert.equal(replay([{ ...base, turnId: "1", tier: "opus", reason: "cheap-first-exam/no-change", jevTier: "haiku", metrics: { taskComplexity: 0.1 } }]).changed, 0);
  assert.equal(replay([{ ...base, turnId: "2", tier: "sonnet", reason: "cheap-first-complex", jevTier: null, metrics: { taskComplexity: 0.6 } }]).changed, 0);
});

async function session(t, env, route) {
  const seen = [];
  const upstreamURL = await listen(t, (req, res) => {
    const chunks = [];
    req.on("data", (c) => chunks.push(c));
    req.on("end", () => {
      seen.push(JSON.parse(Buffer.concat(chunks).toString()).model);
      res.end('{"type":"message"}');
    });
  });
  const { port, close } = await startProxy({ upstreamURL, env, route });
  t.after(close);
  const send = (messages) =>
    fetch(`http://127.0.0.1:${port}/v1/messages`, {
      method: "POST",
      body: JSON.stringify({ model: "jev-router", tools: [{ name: "Bash" }], messages }),
    }).then((r) => r.text());
  return { seen, send };
}
const pick = (tier, complexity = 0.1) => async ({ models }) => ({ choice: models.find((m) => m.tier === tier).id, confidence: 0.95, ms: 1, metrics: { taskComplexity: complexity } });

for (const env of [{}, { JEV_CHEAP_FIRST: "1" }]) {
  test(`defeito: conversa grande vista pela 1ª vez (proxy reiniciado) não cai no haiku ${JSON.stringify(env)}`, async (t) => {
    const { seen, send } = await session(t, env, pick("haiku"));
    await send([{ role: "user", content: "a".repeat(600_000) }, { role: "assistant", content: "ok" }, { role: "user", content: "segue" }]);
    assert.doesNotMatch(seen[0], /haiku/);
  });
}

const toolError = [
  { role: "assistant", content: [{ type: "tool_use", id: "t", name: "Bash", input: {} }] },
  { role: "user", content: [{ type: "tool_result", tool_use_id: "t", is_error: true, content: "AssertionError" }] },
];

test("defeito: um erro no turno anterior não conta junto com um erro no turno novo", async (t) => {
  const { seen, send } = await session(t, { JEV_CHEAP_FIRST: "1" }, pick("haiku"));
  const first = [{ role: "user", content: "um" }];
  await send(first);
  await send([...first, ...toolError]);
  const second = [...first, ...toolError, { role: "assistant", content: "fim" }, { role: "user", content: "dois" }];
  await send(second);
  await send([...second, ...toolError]);
  assert.match(seen.at(-1), /haiku/);
});

test("defeito: correção e erro no mesmo turno sobem um degrau só", async (t) => {
  const { seen, send } = await session(t, { JEV_CHEAP_FIRST: "1" }, pick("haiku"));
  const first = [{ role: "user", content: "um" }];
  await send(first);
  const second = [...first, { role: "assistant", content: "ok" }, { role: "user", content: "não, está errado" }];
  await send(second);
  await send([...second, ...toolError]);
  await send([...second, ...toolError, ...toolError]);
  assert.match(seen.at(-1), /sonnet/);
});
