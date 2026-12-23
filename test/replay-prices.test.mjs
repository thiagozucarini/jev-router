import test from "node:test";
import assert from "node:assert/strict";
import { turnCost } from "../src/replay.mjs";

// Regressão: o replay ignorava a faixa acima de 100k do Haiku 5.5 (tabela oficial: $0.50/$2.50 acima de 100k).
test("turnCost: haiku prompt over 100k tokens uses the over-100k price", () => {
  const usage = { input_tokens: 150000, output_tokens: 0 };
  assert.equal(turnCost("haiku", usage, 150000), 0.075); // 150k * $0.50/MTok
});

test("turnCost: haiku prompt at or under 100k keeps the base price", () => {
  assert.equal(turnCost("haiku", { input_tokens: 100000, output_tokens: 0 }, 100000), 0.01);
});

test("turnCost: the threshold counts cache reads and writes too", () => {
  const usage = { input_tokens: 60000, cache_read_input_tokens: 50000, output_tokens: 0 };
  assert.ok(Math.abs(turnCost("haiku", usage, 110000) - (50000 * 0.5 * 0.1 + 60000 * 0.5) / 1e6) < 1e-12);
});
