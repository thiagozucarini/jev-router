import test from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import {
  sanitizeSchema,
  newTurnPrompt,
  applyTier,
  claudeModels,
  conversationKey,
  sessionOf,
  startProxy,
} from "../src/proxy.mjs";

test("only the sentinel model is routed", () => {
  assert.equal(isAuto("jev-router"), true);
  assert.equal(isAuto("claude-opus-4-6"), false, "a model the user picked is theirs");
  assert.equal(isAuto("claude-haiku-4-5-20251001"), false, "internal Haiku calls pass through");
  assert.equal(isAuto(undefined), false);
});

test("the sentinel is not mistaken for a real tier", () => {
  assert.equal(tierOf("jev-router"), null);
});
import { idOf, tierOf, isAuto } from "../src/config.mjs";
import { writeDecision, writeStatus, readStatus, pruneStale, STATUS_DIR } from "../src/status.mjs";
import { mkdirSync, statSync, utimesSync, writeFileSync, existsSync } from "node:fs";
import { join } from "node:path";
// The suite exercises the default routing. JEV_CHEAP_FIRST set in the user environment would
// change it, so the tests pin it off; cheap-first has its own tests in cheapfirst.test.mjs.
process.env.JEV_CHEAP_FIRST = "0";

test("reads the session id out of Claude Code's metadata", () => {
  const sid = "11111111-2222-4333-8444-555555555555";
  assert.equal(sessionOf({ metadata: { user_id: JSON.stringify({ session_id: sid }) } }), sid);
  assert.equal(sessionOf({ metadata: { user_id: "not-json" } }), "");
  assert.equal(sessionOf({}), "");
});

test("status round-trips per session and misses cleanly", () => {
  const sid = `test-${process.pid}`;
  writeStatus(sid, { tier: "opus", confidence: 0.87, reason: "jev" });
  assert.deepEqual(readStatus(sid), { tier: "opus", confidence: 0.87, reason: "jev" });
  assert.equal(readStatus("no-such-session"), null);
  assert.doesNotThrow(() => writeStatus("", { tier: "opus" }));
});

test("status files are private to their owner", { skip: process.platform === "win32" }, () => {
  const sid = `perm-${process.pid}`;
  writeStatus(sid, { tier: "opus" });
  assert.equal(statSync(STATUS_DIR).mode & 0o777, 0o700);
  assert.equal(statSync(join(STATUS_DIR, `${sid}.json`)).mode & 0o777, 0o600);
});

test("stale status files are pruned and fresh ones kept", () => {
  mkdirSync(STATUS_DIR, { recursive: true });
  const stale = join(STATUS_DIR, `stale-${process.pid}.json`);
  const fresh = join(STATUS_DIR, `fresh-${process.pid}.json`);
  writeFileSync(stale, "{}");
  writeFileSync(fresh, "{}");
  const old = new Date(Date.now() - 8 * 24 * 60 * 60 * 1000);
  utimesSync(stale, old, old);
  // The count is not asserted: STATUS_DIR is shared, and another process may prune the file first.
  pruneStale();
  assert.equal(existsSync(stale), false);
  assert.equal(existsSync(fresh), true);
});

test("routing status retains the exact recent Jev exchanges", () => {
  // Unique per run: a pid reused by the OS left the previous run's history in the shared temp dir.
  const sid = `history-${process.pid}-${Date.now()}`;
  writeDecision(sid, { prompt: "first", jev: { request: { id: 1 }, response: { confidence: 0.6 } } });
  writeDecision(sid, { prompt: "second", jev: { request: { id: 2 }, response: { confidence: 0.8 } } });
  const status = readStatus(sid);
  assert.equal(status.prompt, "second");
  assert.deepEqual(status.history.map(({ prompt }) => prompt), ["first", "second"]);
  assert.equal(status.history[0].jev.response.confidence, 0.6);
});

test("recognises older model versions within a tier", () => {
  assert.equal(tierOf("claude-sonnet-4-6"), "sonnet");
  assert.equal(tierOf("claude-sonnet-5"), "sonnet");
  assert.equal(tierOf("claude-haiku-4-5-20251001"), "haiku");
  assert.equal(tierOf("claude-opus-4-1"), "opus");
  assert.equal(tierOf("claude-fable-5-1[1m]"), "fable");
  assert.equal(tierOf("gpt-9"), null);
  assert.equal(tierOf(undefined), null);
});

test("keeps available Claude model versions as separate Jev choices", () => {
  assert.deepEqual(
    claudeModels([
      { id: "claude-opus-5", display_name: "Claude Opus 5" },
      { id: "claude-opus-4-8", display_name: "Claude Opus 4.8" },
    ]).map(({ id, tier }) => ({ id, tier })),
    [
      { id: "claude-opus-5", tier: "opus" },
      { id: "claude-opus-4-8", tier: "opus" },
    ],
  );
});

test("Claude proxy sends exact account models to Jev and routes the chosen version", async (t) => {
  const seen = [];
  const upstream = http.createServer((req, res) => {
    const chunks = [];
    req.on("data", (chunk) => chunks.push(chunk));
    req.on("end", () => {
      if (req.url.startsWith("/v1/models")) {
        res.setHeader("content-type", "application/json");
        return res.end(JSON.stringify({
          data: [
            { id: "claude-opus-5", display_name: "Claude Opus 5" },
            { id: "claude-opus-4-8", display_name: "Claude Opus 4.8" },
            { id: "claude-sonnet-5", display_name: "Claude Sonnet 5" },
          ],
        }));
      }
      seen.push(JSON.parse(Buffer.concat(chunks)));
      res.setHeader("content-type", "application/json");
      res.end('{"id":"msg_1","type":"message","model":"claude-opus-4-8"}');
    });
  });
  await new Promise((resolve) => upstream.listen(0, "127.0.0.1", resolve));
  t.after(() => upstream.close());

  const { port, close } = await startProxy({
    upstreamURL: `http://127.0.0.1:${upstream.address().port}`,
    route: async ({ models }) => {
      assert.deepEqual(models.map((model) => model.id), [
        "claude-opus-5",
        "claude-opus-4-8",
        "claude-sonnet-5",
      ]);
      return { choice: "claude-opus-4-8", confidence: 0.91, ms: 1 };
    },
  });
  t.after(close);

  await fetch(`http://127.0.0.1:${port}/v1/models`).then((response) => response.json());
  await fetch(`http://127.0.0.1:${port}/v1/messages`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      model: "jev-router",
      tools: [{ name: "Bash" }],
      messages: [{ role: "user", content: "debug this race" }],
    }),
  });

  assert.equal(seen[0].model, "claude-opus-4-8");
});

test("a routed request without metadata is recorded under the conversation key", async (t) => {
  const upstream = http.createServer((req, res) => {
    req.on("data", () => {});
    req.on("end", () => {
      res.setHeader("content-type", "application/json");
      res.end('{"id":"msg_1","type":"message","model":"claude-sonnet-5"}');
    });
  });
  await new Promise((resolve) => upstream.listen(0, "127.0.0.1", resolve));
  t.after(() => upstream.close());

  const { port, close } = await startProxy({
    upstreamURL: `http://127.0.0.1:${upstream.address().port}`,
    route: async () => ({ choice: idOf("sonnet"), confidence: 0.77, ms: 1 }),
  });
  t.after(close);

  // Exactly what `claude -p` sends first: no metadata, so no session id.
  const body = {
    model: "jev-router",
    tools: [{ name: "Bash" }],
    messages: [{ role: "user", content: `rename this variable ${process.pid}` }],
  };
  await fetch(`http://127.0.0.1:${port}/v1/messages`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });

  assert.equal(sessionOf(body), "", "the request carries no session id");
  const status = readStatus(conversationKey(body));
  assert.ok(status, "the decision is filed under the conversation key instead of being dropped");
  assert.equal(status.tier, "sonnet");
  assert.equal(status.confidence, 0.77);
});

// Regression (12/12/2026): the first turn of every conversation was pinned to opus because
// Claude Code's hook context pushed it past downgradeMaxContextTokens, though no cache existed yet.
test("the opening turn can downgrade even with a large context", async (t) => {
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
    route: async ({ models }) => ({ choice: models.find((m) => m.tier === "haiku").id, confidence: 0.99, ms: 1 }),
  });
  t.after(close);

  const body = {
    model: "jev-router",
    tools: [{ name: "Bash" }],
    messages: [{ role: "user", content: `say hi ${process.pid} ${"x".repeat(200000)}` }],
  };
  await fetch(`http://127.0.0.1:${port}/v1/messages`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });

  assert.match(seen[0].model, /haiku/);
});

const withTools = (messages) => ({ tools: [{ name: "Bash" }], messages });

test("converts a draft-04 boolean exclusiveMinimum into a draft 2020-12 number", () => {
  const schema = { type: "object", properties: { topN: { minimum: 0, exclusiveMinimum: true } } };
  sanitizeSchema(schema);
  assert.deepEqual(schema.properties.topN, { exclusiveMinimum: 0 });
});

test("drops a false exclusiveMaximum and keeps the bound", () => {
  const schema = { properties: { n: { maximum: 10, exclusiveMaximum: false } } };
  sanitizeSchema(schema);
  assert.deepEqual(schema.properties.n, { maximum: 10 });
});

test("leaves an already-valid numeric bound alone", () => {
  const schema = { properties: { n: { exclusiveMinimum: 5 } } };
  sanitizeSchema(schema);
  assert.equal(schema.properties.n.exclusiveMinimum, 5);
});

test("reaches schemas nested in arrays and sub-objects", () => {
  const schema = { anyOf: [{ items: { minimum: 1, exclusiveMinimum: true } }] };
  sanitizeSchema(schema);
  assert.deepEqual(schema.anyOf[0].items, { exclusiveMinimum: 1 });
});

test("survives null and primitive nodes", () => {
  assert.doesNotThrow(() => sanitizeSchema(null));
  assert.doesNotThrow(() => sanitizeSchema({ a: null, b: 3, c: "x" }));
});

test("reads a plain string prompt as a new turn", () => {
  assert.equal(newTurnPrompt(withTools([{ role: "user", content: "fix the bug" }])), "fix the bug");
});

test("reads a text block prompt as a new turn", () => {
  const body = withTools([{ role: "user", content: [{ type: "text", text: "fix the bug" }] }]);
  assert.equal(newTurnPrompt(body), "fix the bug");
});

test("ignores a tool_result continuation mid-turn", () => {
  const body = withTools([
    { role: "user", content: "fix the bug" },
    { role: "assistant", content: [{ type: "tool_use", id: "t1", name: "Bash", input: {} }] },
    { role: "user", content: [{ type: "tool_result", tool_use_id: "t1", content: "done" }] },
  ]);
  assert.equal(newTurnPrompt(body), null);
});

// Regression (12/12/2026): Claude Code began appending hook context as a trailing
// `role: "system"` message, so every turn read as "no prompt" and Jev was never asked.
test("reads the user prompt when hook context trails as a system message", () => {
  const body = withTools([
    { role: "user", content: "fix the bug" },
    { role: "system", content: [{ type: "text", text: "SessionStart hook success" }] },
  ]);
  assert.equal(newTurnPrompt(body), "fix the bug");
});

test("ignores a tool_result continuation even with trailing system context", () => {
  const body = withTools([
    { role: "user", content: "fix the bug" },
    { role: "assistant", content: [{ type: "tool_use", id: "t1", name: "Bash", input: {} }] },
    { role: "user", content: [{ type: "tool_result", tool_use_id: "t1", content: "ok" }] },
    { role: "system", content: "hook context" },
  ]);
  assert.equal(newTurnPrompt(body), null);
});

test("ignores auxiliary calls that carry no tools", () => {
  const body = { messages: [{ role: "user", content: "summarise this" }] };
  assert.equal(newTurnPrompt(body), null);
});

test("ignores a request whose last message is from the assistant", () => {
  const body = withTools([{ role: "assistant", content: "thinking" }]);
  assert.equal(newTurnPrompt(body), null);
});

test("ignores an empty prompt", () => {
  assert.equal(newTurnPrompt(withTools([{ role: "user", content: "   " }])), null);
});

test("survives a malformed body", () => {
  assert.equal(newTurnPrompt(undefined), null);
  assert.equal(newTurnPrompt({}), null);
  assert.equal(newTurnPrompt({ tools: [], messages: [] }), null);
});

test("strips system reminders Claude Code injects into the prompt", () => {
  const body = withTools([
    {
      role: "user",
      content: "fix the bug\n<system-reminder>be careful\nabout things</system-reminder>",
    },
  ]);
  assert.equal(newTurnPrompt(body), "fix the bug");
});

test("a prompt that is only a system reminder is not a turn", () => {
  const body = withTools([{ role: "user", content: "<system-reminder>noise</system-reminder>" }]);
  assert.equal(newTurnPrompt(body), null);
});

// Haiku 5.5 aceita thinking adaptativo (guia oficial haiku-5-5, lido em 2026-12-22): manter thinking
// e effort, e a estratégia de limpeza de thinking continua válida.
test("routing to haiku keeps adaptive thinking, effort and thinking-clearing strategies", () => {
  const body = {
    model: "claude-sonnet-4-6",
    thinking: { type: "adaptive" },
    output_config: { effort: "medium" },
    context_management: { edits: [{ type: "clear_thinking_20251015", keep: "all" }] },
  };
  applyTier(body, "haiku");
  assert.equal(body.model, idOf("haiku"));
  assert.deepEqual(body.thinking, { type: "adaptive" });
  assert.deepEqual(body.output_config, { effort: "medium" });
  assert.deepEqual(body.context_management, { edits: [{ type: "clear_thinking_20251015", keep: "all" }] });
});

test("routing to haiku keeps every context-management strategy (thinking is on there)", () => {
  const body = {
    model: "claude-sonnet-4-6",
    context_management: { edits: [{ type: "clear_tool_uses_20250919" }, { type: "clear_thinking_20251015" }] },
  };
  applyTier(body, "haiku");
  assert.deepEqual(body.context_management, { edits: [{ type: "clear_tool_uses_20250919" }, { type: "clear_thinking_20251015" }] });
});

test("routing to opus leaves thinking and effort intact", () => {
  const body = {
    model: "claude-sonnet-4-6",
    thinking: { type: "adaptive" },
    output_config: { effort: "medium" },
  };
  applyTier(body, "opus");
  assert.equal(body.model, idOf("opus"));
  assert.deepEqual(body.thinking, { type: "adaptive" });
  assert.deepEqual(body.output_config, { effort: "medium" });
});

test("an unknown tier leaves the request untouched", () => {
  const body = { model: "claude-sonnet-4-6", thinking: { type: "adaptive" } };
  applyTier(body, "nonsense");
  assert.equal(body.model, "claude-sonnet-4-6");
});

test("a conversation keeps one key as it grows, and differs from a sub-agent", () => {
  const main = { messages: [{ role: "user", content: "main task" }] };
  const grown = {
    messages: [{ role: "user", content: "main task" }, { role: "assistant", content: "ok" }],
  };
  const sub = { messages: [{ role: "user", content: "sub-agent task" }] };
  assert.equal(conversationKey(main), conversationKey(grown));
  assert.notEqual(conversationKey(main), conversationKey(sub));
});

test("the key ignores the cache_control breakpoint Claude Code moves between requests", () => {
  const first = {
    messages: [
      {
        role: "user",
        content: [
          { type: "text", text: "<system-reminder>x</system-reminder>" },
          { type: "text", text: "do the thing", cache_control: { type: "ephemeral", ttl: "1h" } },
        ],
      },
    ],
  };
  const later = {
    messages: [
      {
        role: "user",
        content: [
          { type: "text", text: "<system-reminder>x</system-reminder>" },
          { type: "text", text: "do the thing" },
        ],
      },
      { role: "assistant", content: "working" },
    ],
  };
  assert.equal(conversationKey(first), conversationKey(later));
});

test("the same opening text in two sessions gets two keys", () => {
  const mk = (id) => ({
    metadata: { user_id: JSON.stringify({ session_id: id }) },
    messages: [{ role: "user", content: "same opening" }],
  });
  assert.notEqual(conversationKey(mk("a")), conversationKey(mk("b")));
});

test("the key survives metadata that is not JSON", () => {
  const body = { metadata: { user_id: "not-json" }, messages: [{ role: "user", content: "hi" }] };
  assert.doesNotThrow(() => conversationKey(body));
});

// Regressão: Opus 5.5 responde 400 a temperature/top_p/top_k e a thinking disabled/enabled
// (models/opus-5-5/migration-guide, lido 15/12/2026). Sem este teste, o roteamento para opus os mandava.
test("routing to opus strips sampling params and non-adaptive thinking", () => {
  const body = {
    model: "claude-sonnet-4-6",
    temperature: 0.7,
    top_p: 0.9,
    top_k: 40,
    thinking: { type: "disabled" },
    output_config: { effort: "high" },
  };
  applyTier(body, "opus");
  assert.equal(body.temperature, undefined);
  assert.equal(body.top_p, undefined);
  assert.equal(body.top_k, undefined);
  assert.equal(body.thinking, undefined);
  assert.deepEqual(body.output_config, { effort: "high" });
});

test("routing to opus keeps adaptive thinking", () => {
  const body = { model: "x", thinking: { type: "adaptive" } };
  applyTier(body, "opus");
  assert.deepEqual(body.thinking, { type: "adaptive" });
});

// Regressão: Opus 5.5 responde 400 a tool_choice any/tool (models/opus-5-5/migration-guide, lido 15/12/2026).
test("routing to opus turns forced tool_choice into auto", () => {
  for (const tc of [{ type: "any" }, { type: "tool", name: "get_weather" }]) {
    const body = { model: "x", tool_choice: tc };
    applyTier(body, "opus");
    assert.deepEqual(body.tool_choice, { type: "auto" });
  }
});

test("routing to opus keeps tool_choice auto and none", () => {
  for (const tc of [{ type: "auto" }, { type: "none" }]) {
    const body = { model: "x", tool_choice: tc };
    applyTier(body, "opus");
    assert.deepEqual(body.tool_choice, tc);
  }
});

// Regressão: guias de migração oficiais da Claude 5 (lidos em 2026-12-22). Antes desta correção,
// applyTier só tratava o Opus; Sonnet 5.6 e Haiku 5.5 recebiam sampling, thinking com budget e
// tool_choice forçado, e a API respondia 400.
test("applyTier: Sonnet 5.6 drops sampling params and turns forced tool choice into auto", () => {
  const body = {
    model: "claude-opus-5-6",
    temperature: 0.7,
    top_p: 0.9,
    top_k: 40,
    thinking: { type: "adaptive" },
    tool_choice: { type: "any" },
    output_config: { effort: "high" },
  };
  applyTier(body, "sonnet");
  assert.equal(body.model, idOf("sonnet"));
  assert.match(body.model, /claude-sonnet-5-6$/);
  assert.equal("temperature" in body, false);
  assert.equal("top_p" in body, false);
  assert.equal("top_k" in body, false);
  assert.deepEqual(body.tool_choice, { type: "auto" });
  assert.deepEqual(body.thinking, { type: "adaptive" });
});

test("applyTier: Haiku 5.5 turns manual thinking budget into adaptive and keeps effort", () => {
  const body = {
    thinking: { type: "enabled", budget_tokens: 8000 },
    temperature: 1,
    output_config: { effort: "medium" },
  };
  applyTier(body, "haiku");
  assert.match(body.model, /claude-haiku-5-5$/);
  assert.deepEqual(body.thinking, { type: "adaptive" });
  assert.equal("temperature" in body, false);
  assert.deepEqual(body.output_config, { effort: "medium" });
});

test("applyTier: Haiku 5.5 keeps forced tool choice (it is allowed there)", () => {
  const body = { tool_choice: { type: "tool", name: "x" } };
  applyTier(body, "haiku");
  assert.deepEqual(body.tool_choice, { type: "tool", name: "x" });
});

test("applyTier: thinking disabled is removed on Opus 5.6 (adaptive is always on)", () => {
  const body = { thinking: { type: "disabled" } };
  applyTier(body, "opus");
  assert.equal("thinking" in body, false);
});

// Trava os IDs oficiais (platform.claude.com/docs/en/about-claude/models/overview, lido em 2026-12-22):
// quando sair um modelo novo, este teste falha e obriga a conferir a tabela antes de trocar.
test("TIERS usam os IDs de API oficiais da Claude 5", async () => {
  const { TIERS } = await import("../src/config.mjs");
  const ids = Object.fromEntries(TIERS.map((t) => [t.name, t.id.replace(/^claude\//, "")]));
  assert.deepEqual(ids, {
    haiku: "claude-haiku-5-5",
    sonnet: "claude-sonnet-5-6",
    opus: "claude-opus-5-6",
    fable: "claude-fable-5-2",
  });
});

// Regressão: um Haiku 4.5 que venha do catálogo da conta no lugar do tier não aceita thinking
// adaptativo (400). Decide-se pelo modelo, então o thinking sai junto com as edições de thinking.
test("applyTier: legacy Haiku 4.5 id behind the haiku tier loses thinking and thinking edits", () => {
  const body = {
    thinking: { type: "adaptive" },
    output_config: { effort: "medium" },
    context_management: { edits: [{ type: "clear_thinking_20251015" }, { type: "clear_tool_uses_20250919" }] },
  };
  applyTier(body, "haiku", "claude-haiku-4-5-20251001");
  assert.equal("thinking" in body, false);
  assert.deepEqual(body.context_management, { edits: [{ type: "clear_tool_uses_20250919" }] });
});

// Haiku 5.5 aceita thinking desligado: o campo tem de ficar, senão o thinking volta a ligar.
test("applyTier: Haiku 5.5 keeps thinking disabled and drops thinking edits", () => {
  const body = {
    thinking: { type: "disabled" },
    context_management: { edits: [{ type: "clear_thinking_20251015" }] },
  };
  applyTier(body, "haiku");
  assert.deepEqual(body.thinking, { type: "disabled" });
  assert.equal("context_management" in body, false);
});

// Sonnet, Opus e Fable: thinking desligado não existe; o campo sai (default adaptativo).
test("applyTier: fable drops thinking disabled and sampling params", () => {
  const body = { thinking: { type: "disabled" }, top_p: 0.9 };
  applyTier(body, "fable");
  assert.equal("thinking" in body, false);
  assert.equal("top_p" in body, false);
});

// Regressão: Haiku 4.5 legado dá 400 com output_config.effort (API, 2026-12-22). Antes o tier haiku
// tinha effort=true e o campo passava.
test("applyTier: legacy Haiku 4.5 id drops output_config.effort", () => {
  const body = { output_config: { effort: "medium" } };
  applyTier(body, "haiku", "claude-haiku-4-5-20251001");
  assert.equal("output_config" in body, false);
});
