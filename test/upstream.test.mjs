import test from "node:test";
import assert from "node:assert/strict";
import { wireModel } from "../src/proxy.mjs";

// Defeito 19/12/2026: ids "claude/..." (formato OmniRoute) iam para api.anthropic.com e davam 404.
test("direto na Anthropic o id vai sem o prefixo de catálogo; no gateway fica", () => {
  assert.equal(wireModel("claude/claude-haiku-5-5", "https://api.anthropic.com"), "claude-haiku-5-5");
  assert.equal(wireModel("claude-opus-5-5", "https://api.anthropic.com/"), "claude-opus-5-5");
  assert.equal(wireModel("claude/claude-haiku-5-5", "http://127.0.0.1:20128"), "claude/claude-haiku-5-5");
  assert.equal(wireModel(undefined, "https://api.anthropic.com"), undefined);
});
