import test from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import { decide, cheapFirstEnabled, capabilityStreak } from "../src/policy.mjs";
import { startProxy } from "../src/proxy.mjs";

const available = ["haiku", "sonnet", "opus"];
const jev = (choice, confidence = 0.9) => ({ choice, confidence });
const base = { current: "opus", available, contextTokens: 500 };

test("cheap-first: first turn starts on haiku even when Jev asks for opus", () => {
  const r = decide({ ...base, prompt: "rename foo", jev: jev("opus"), firstTurn: true, cheapFirst: true });
  assert.equal(r.tier, "haiku");
  assert.equal(r.reason, "cheap-first");
});

test("cheap-first: exam wording on the first turn goes to opus", () => {
  const r = decide({ ...base, prompt: "resolva esta questão de prova", jev: jev("haiku"), firstTurn: true, cheapFirst: true });
  assert.equal(r.tier, "opus");
  assert.match(r.reason, /^cheap-first-exam/); // "/no-change" is appended: current is already opus
});

test("cheap-first: a user correction steps up one tier from haiku", () => {
  const r = decide({ ...base, prompt: "não, isso está errado", jev: jev("haiku"), firstTurn: false, cheapFirst: true, corrected: true, current: "haiku" });
  assert.equal(r.tier, "sonnet");
  assert.equal(r.reason, "cheap-first-corrected");
});

test("cheap-first: a correction never goes into fable", () => {
  const r = decide({ ...base, prompt: "errado", jev: jev("opus"), firstTurn: false, cheapFirst: true, corrected: true, current: "opus", available: ["haiku", "sonnet", "opus", "fable"] });
  assert.equal(r.tier, "opus");
});

test("cheap-first off: the same first turn follows Jev as before", () => {
  const r = decide({ ...base, prompt: "rename foo", jev: jev("haiku"), firstTurn: true, cheapFirst: false });
  assert.equal(r.tier, "haiku");
  assert.equal(r.reason, "jev");
});

test("cheapFirstEnabled reads only JEV_CHEAP_FIRST=1", () => {
  assert.equal(cheapFirstEnabled({ JEV_CHEAP_FIRST: "1" }), true);
  assert.equal(cheapFirstEnabled({ JEV_CHEAP_FIRST: "0" }), false);
  assert.equal(cheapFirstEnabled({}), false);
});

test("capability streak counts consecutive capability errors and resets on a clean step", () => {
  let s = 0;
  s = capabilityStreak(s, { capErrors: 1 });
  s = capabilityStreak(s, { capErrors: 1 });
  assert.equal(s, 2);
  s = capabilityStreak(s, { capErrors: 0 });
  assert.equal(s, 0);
});

test("proxy with JEV_CHEAP_FIRST=1 sends the opening turn to haiku", async (t) => {
  const seen = [];
  const upstream = http.createServer((req, res) => {
    const chunks = [];
    req.on("data", (c) => chunks.push(c));
    req.on("end", () => {
      seen.push(JSON.parse(Buffer.concat(chunks).toString()));
      res.setHeader("content-type", "application/json");
      res.end('{"id":"msg_1","type":"message"}');
    });
  });
  await new Promise((resolve) => upstream.listen(0, "127.0.0.1", resolve));
  t.after(() => upstream.close());

  const { port, close } = await startProxy({
    upstreamURL: `http://127.0.0.1:${upstream.address().port}`,
    env: { JEV_CHEAP_FIRST: "1" },
    route: async ({ models }) => ({ choice: models.find((m) => m.tier === "opus").id, confidence: 0.95, ms: 1 }),
  });
  t.after(close);

  await fetch(`http://127.0.0.1:${port}/v1/messages`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      model: "jev-router",
      tools: [{ name: "Bash" }],
      messages: [{ role: "user", content: `rename this ${process.pid}` }],
    }),
  });

  assert.match(seen[0].model, /haiku/);
});
