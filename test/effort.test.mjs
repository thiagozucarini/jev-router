// SPEC.md: o jev regula o esforço (opcional, JEV_EFFORT=auto).
import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { chooseEffort } from "../src/policy.mjs";
import { startProxy } from "../src/proxy.mjs";

test("o nível sai da nota e do modelo, conforme a calibração de 2026-12-22", () => {
  assert.equal(chooseEffort(0.39, "haiku"), "low");
  assert.equal(chooseEffort(0.4, "haiku"), "high");
  assert.equal(chooseEffort(0.9, "sonnet"), "low");
  assert.equal(chooseEffort(0.4, "opus"), "medium");
  assert.equal(chooseEffort(undefined, "haiku"), null);
});

async function session(t, env, reasoning, tier = "haiku") {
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
    choice: models.find((m) => m.tier === tier).id,
    confidence: 0.9,
    ms: 1,
    metrics: { taskComplexity: 0.1, reasoningRequired: reasoning },
  });
  const { port, close } = await startProxy({ upstreamURL: `http://127.0.0.1:${upstream.address().port}`, env, route });
  t.after(close);
  const send = (messages) =>
    fetch(`http://127.0.0.1:${port}/v1/messages`, {
      method: "POST",
      body: JSON.stringify({ model: "jev-router", tools: [{ name: "Bash" }], output_config: { effort: "low" }, messages }),
    }).then((r) => r.text());
  return { seen, send };
}

const first = [{ role: "user", content: "um" }];
const toolError = [
  { role: "assistant", content: [{ type: "tool_use", id: "t", name: "Bash", input: {} }] },
  { role: "user", content: [{ type: "tool_result", tool_use_id: "t", is_error: true, content: "AssertionError" }] },
];

test("desligado, o esforço do usuário passa intacto", async (t) => {
  const { seen, send } = await session(t, {}, 0.9);
  await send(first);
  assert.equal(seen[0].output_config.effort, "low");
});

test("ligado, o turno inteiro usa o nível escolhido pela nota", async (t) => {
  const { seen, send } = await session(t, { JEV_EFFORT: "auto" }, 0.9);
  await send(first);
  await send([...first, ...toolError]);
  assert.deepEqual(seen.map((b) => b.output_config.effort), ["high", "high"]);
});

test("ligado, a falha repetida sobe primeiro o esforço e só depois o modelo", async (t) => {
  const { seen, send } = await session(t, { JEV_EFFORT: "auto", JEV_CHEAP_FIRST: "1" }, 0.1);
  const messages = [...first];
  await send(messages);
  for (let i = 0; i < 6; i++) {
    messages.push(...toolError);
    await send(messages);
  }
  const steps = seen.map((b) => `${b.model.split("-")[1]}/${b.output_config.effort}`);
  assert.deepEqual([...new Set(steps)], ["haiku/low", "haiku/high", "sonnet/high"]);
});

test("defeito: no modelo de topo não há para onde subir, mas o esforço sobe", async (t) => {
  const { seen, send } = await session(t, { JEV_EFFORT: "auto", JEV_LOOP_ESCALATE: "1" }, 0.1, "opus");
  await send(first);
  await send([...first, ...toolError]);
  assert.match(seen.at(-1).model, /opus/);
  assert.equal(seen.at(-1).output_config.effort, "high");
});

test("o log grava o esforço enviado", async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "jev-effort-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const file = path.join(dir, "eval.jsonl");
  const { send } = await session(t, { JEV_EFFORT: "auto", JEV_EVAL_LOG: file }, 0.4);
  await send(first);
  const rec = fs.readFileSync(file, "utf8").split("\n").filter(Boolean).map(JSON.parse).find((r) => r.type === "decision");
  assert.equal(rec.effort, "high");
});

test("defeito: o log não grava esforço quando o modelo não aceita o campo (haiku 4.5)", async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "jev-effort-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const file = path.join(dir, "eval.jsonl");
  const sent = [];
  const upstream = http.createServer((req, res) => {
    const chunks = [];
    req.on("data", (c) => chunks.push(c));
    req.on("end", () => {
      if (req.url.startsWith("/v1/models")) return res.end(JSON.stringify({ data: [{ id: "claude-haiku-4-5" }] }));
      sent.push(JSON.parse(Buffer.concat(chunks).toString()));
      res.end('{"type":"message"}');
    });
  });
  await new Promise((resolve) => upstream.listen(0, "127.0.0.1", resolve));
  t.after(() => {
    upstream.closeAllConnections();
    upstream.close();
  });
  const route = async ({ models }) => ({ choice: models.find((m) => m.tier === "haiku").id, confidence: 0.9, ms: 1, metrics: { reasoningRequired: 0.4 } });
  const { port, close } = await startProxy({ upstreamURL: `http://127.0.0.1:${upstream.address().port}`, env: { JEV_EFFORT: "auto", JEV_EVAL_LOG: file }, route });
  t.after(close);
  await fetch(`http://127.0.0.1:${port}/v1/models`).then((r) => r.text());
  await fetch(`http://127.0.0.1:${port}/v1/messages`, { method: "POST", body: JSON.stringify({ model: "jev-router", tools: [{ name: "Bash" }], messages: first }) }).then((r) => r.text());
  assert.match(sent[0].model, /haiku-4-5/);
  assert.equal(sent[0].output_config?.effort, undefined);
  const rec = fs.readFileSync(file, "utf8").split("\n").filter(Boolean).map(JSON.parse).find((r) => r.type === "decision");
  assert.equal(rec.effort, null);
});

test("no sonnet o esforço não sobe na falha: sobe o modelo", async (t) => {
  const { seen, send } = await session(t, { JEV_EFFORT: "auto", JEV_LOOP_ESCALATE: "1" }, 0.9, "sonnet");
  await send(first);
  await send([...first, ...toolError]);
  assert.match(seen.at(-1).model, /opus/);
  assert.equal(seen.at(-1).output_config.effort, "low");
});
