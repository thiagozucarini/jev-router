// Regressões de 2026-12-30: o proxy esquecia o modelo da conversa e assumia opus.
import assert from "node:assert/strict";
import http from "node:http";
import { linkSync, mkdtempSync, readFileSync, readdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { abArm } from "../src/policy.mjs";
import { conversationKey, startProxy } from "../src/proxy.mjs";
import { STATUS_DIR, writeStatus } from "../src/status.mjs";

const seen = [];
const upstream = http.createServer((req, res) => {
  const chunks = [];
  req.on("data", (c) => chunks.push(c));
  req.on("end", () => {
    if (req.method === "GET") return res.end(JSON.stringify({ data: catalog }));
    seen.push(JSON.parse(Buffer.concat(chunks).toString()));
    res.end('{"type":"message"}');
  });
});
let catalog = [];
await new Promise((ok) => upstream.listen(0, "127.0.0.1", ok));
test.after(() => (upstream.close(), upstream.closeAllConnections()));

const jev = (complexity) => async ({ models }) => ({ choice: models.find((m) => m.tier === "haiku").id, confidence: 0.95, ms: 1, metrics: { taskComplexity: complexity } });

/** Um proxy novo, como depois de um reinício. */
async function proxy(t, { env = { JEV_CHEAP_FIRST: "1" }, complexity = 0.1 } = {}) {
  const { port, close } = await startProxy({ upstreamURL: `http://127.0.0.1:${upstream.address().port}`, env, route: jev(complexity) });
  t.after(close);
  const url = `http://127.0.0.1:${port}`;
  const send = async (session, messages, headers = {}) => {
    const metadata = session ? { user_id: JSON.stringify({ session_id: session }) } : undefined;
    await fetch(`${url}/v1/messages`, { method: "POST", headers, body: JSON.stringify({ model: "jev-router", tools: [{ name: "Bash" }], metadata, messages }) }).then((r) => r.text());
    return seen.at(-1);
  };
  return { url, send };
}

const first = [{ role: "user", content: "TEXTO-SECRETO um" }];
const second = [...first, { role: "assistant", content: "ok" }, { role: "user", content: "segue" }];
const loop = (error) => [
  { role: "assistant", content: [{ type: "tool_use", id: "t", name: "Bash", input: {} }] },
  { role: "user", content: [{ type: "tool_result", tool_use_id: "t", is_error: error, content: error ? "AssertionError" : "ok" }] },
];

for (const [tier, complexity] of [["haiku", 0.1], ["sonnet", 0.6]]) {
  test(`defeito: proxy reiniciado trocava ${tier} por opus`, async (t) => {
    const before = await (await proxy(t, { complexity })).send(`reinicio-${tier}`, first);
    assert.match(before.model, new RegExp(tier));
    const after = await (await proxy(t)).send(`reinicio-${tier}`, second);
    assert.equal(after.model, before.model);
  });
}

test("defeito: proxy reiniciado no meio do turno trocava o modelo e o esforço", async (t) => {
  const env = { JEV_CHEAP_FIRST: "1", JEV_EFFORT: "auto" };
  const before = await (await proxy(t, { env, complexity: 0.6 })).send("meio", first);
  assert.match(before.model, /sonnet/);
  const after = await (await proxy(t, { env })).send("meio", [...first, ...loop(false)]);
  assert.equal(after.model, before.model);
  assert.deepEqual(after.output_config, before.output_config);
});

test("defeito: conversa expulsa da memória (mais de 50) voltava em opus", async (t) => {
  const { send } = await proxy(t);
  const before = await send("expulsa", first);
  for (let i = 0; i < 52; i++) await send(`outra-${i}`, first);
  assert.equal((await send("expulsa", second)).model, before.model);
});

test("a subida no meio do turno também sobrevive ao reinício", async (t) => {
  const { send } = await proxy(t);
  await send("subida", first);
  const twoErrors = [...first, ...loop(true), ...loop(true)];
  await send("subida", [...first, ...loop(true)]);
  assert.match((await send("subida", twoErrors)).model, /sonnet/);
  assert.match((await (await proxy(t)).send("subida", [...twoErrors, ...loop(false)])).model, /sonnet/);
});

test("o modelo gravado vale nos dois braços do sorteio", async (t) => {
  const env = { JEV_CHEAP_FIRST: "1", JEV_EFFORT: "auto", JEV_AB: "1", JEV_EVAL_LOG: join(mkdtempSync(join(tmpdir(), "jev-estado-")), "eval.jsonl") };
  for (const arm of ["novo", "antigo"]) {
    const session = Array.from({ length: 50 }, (_, i) => `braco-${i}`).find((s) => abArm(s, env) === arm);
    const before = await (await proxy(t, { env })).send(session, first);
    assert.match(before.model, /haiku/);
    assert.equal((await (await proxy(t, { env })).send(session, second)).model, before.model, arm);
  }
});

test("sem id de sessão nada é reaproveitado: o mesmo texto seria outra conversa", async (t) => {
  await (await proxy(t)).send(null, first);
  assert.match((await (await proxy(t)).send(null, second)).model, /opus/);
});

test("camada gravada que não está mais liberada (fable) ou arquivo inválido volta ao padrão opus", async (t) => {
  for (const [session, saved] of [["fable", { tier: "fable", model: "claude-fable-5-2" }], ["lixo", { tier: 7 }], ["nulo", null]]) {
    const key = conversationKey({ metadata: { user_id: JSON.stringify({ session_id: session }) }, messages: first });
    writeStatus(`conv-${key}`, saved);
    assert.match((await (await proxy(t)).send(session, second)).model, /opus/, session);
  }
});

test("modelo gravado que saiu do catálogo da conta é trocado por outro da mesma camada", async (t) => {
  const key = conversationKey({ metadata: { user_id: JSON.stringify({ session_id: "aposentado" }) }, messages: first });
  writeStatus(`conv-${key}`, { tier: "haiku", model: "claude-haiku-4-5" });
  catalog = [{ id: "claude-haiku-5-5" }, { id: "claude-sonnet-5-6" }, { id: "claude-opus-5-6" }];
  t.after(() => (catalog = []));
  const { url, send } = await proxy(t);
  await fetch(`${url}/v1/models`).then((r) => r.text());
  assert.equal((await send("aposentado", second)).model, "claude-haiku-5-5");
});

test("o arquivo da conversa não guarda texto do pedido", async (t) => {
  await (await proxy(t)).send("sigilo", first);
  const files = readdirSync(STATUS_DIR).filter((f) => f.startsWith("conv-"));
  assert.ok(files.length > 0);
  for (const f of files) assert.doesNotMatch(readFileSync(join(STATUS_DIR, f), "utf8"), /SECRETO/);
});

test("defeito: a gravação esvaziava o arquivo antes de escrever e uma queda no meio perdia o estado", () => {
  writeStatus("atomica", { tier: "haiku" });
  const file = join(STATUS_DIR, "atomica.json");
  const old = join(STATUS_DIR, "atomica-antiga.txt");
  // O segundo nome aponta para o mesmo arquivo: se a gravação for por troca, ele guarda o conteúdo antigo.
  linkSync(file, old);
  writeStatus("atomica", { tier: "sonnet" });
  assert.equal(JSON.parse(readFileSync(file, "utf8")).tier, "sonnet");
  assert.equal(JSON.parse(readFileSync(old, "utf8")).tier, "haiku");
  assert.deepEqual(readdirSync(STATUS_DIR).filter((f) => f.endsWith(".tmp")), []);
});

test("defeito: modelo de outra camada ou esforço inexistente no arquivo ia para a API", async (t) => {
  const messages = [...first, ...loop(false)];
  for (const [session, model] of [["modelo-numero", 7], ["modelo-trocado", "claude-opus-5-6"]]) {
    const key = conversationKey({ metadata: { user_id: JSON.stringify({ session_id: session }) }, messages: first });
    writeStatus(`conv-${key}`, { tier: "sonnet", model, effort: "banana" });
    const sent = await (await proxy(t)).send(session, messages);
    assert.match(String(sent.model), /sonnet/, session);
    assert.notEqual(sent.output_config?.effort, "banana");
  }
});

test("defeito: o reinício zerava a contagem de erros seguidos e atrasava a subida", async (t) => {
  const { send } = await proxy(t);
  await send("contagem", first);
  await send("contagem", [...first, ...loop(true)]);
  assert.match((await (await proxy(t)).send("contagem", [...first, ...loop(true), ...loop(true)])).model, /sonnet/);
});

// Formato capturado do Claude Code 2.1.358 em 2026-12-30: o resumo vira a primeira mensagem e a chave muda.
const resumo = (text) => ({ role: "user", content: [{ type: "text", text: `This session is being continued from a previous conversation that ran out of context. The summary below covers the earlier portion.\n${text}` }] });
const compactada = [resumo("A prova falhou e o usuário disse que não funcionou."), { role: "assistant", content: "ok" }, { role: "user", content: "segue" }];

for (const [tier, complexity] of [["haiku", 0.1], ["sonnet", 0.6]]) {
  test(`defeito: conversa compactada trocava ${tier} por opus`, async (t) => {
    const { send } = await proxy(t, { complexity });
    const before = await send(`compacta-${tier}`, first);
    assert.match(before.model, new RegExp(tier));
    assert.equal((await send(`compacta-${tier}`, compactada)).model, before.model);
    // Segunda compactação, já com o proxy reiniciado.
    const again = [resumo("Outro resumo."), ...compactada.slice(1)];
    assert.equal((await (await proxy(t)).send(`compacta-${tier}`, again)).model, before.model);
  });
}

test("defeito: compactação automática relia o resumo como pedido novo e trocava o modelo", async (t) => {
  const { send } = await proxy(t, { complexity: 0.6 });
  const before = await send("compacta-auto", first);
  assert.match(before.model, /sonnet/);
  assert.equal((await send("compacta-auto", [compactada[0]])).model, before.model);
});

test("compactação da conversa principal não herda o modelo de um subagente, nem o contrário", async (t) => {
  const agent = { "x-claude-code-agent-id": "agente-1" };
  const main = await (await proxy(t, { complexity: 0.6 })).send("compacta-agente", first);
  const sub = await (await proxy(t)).send("compacta-agente", [{ role: "user", content: "tarefa do subagente" }], agent);
  assert.match(main.model, /sonnet/);
  assert.match(sub.model, /haiku/);
  const { send } = await proxy(t);
  assert.equal((await send("compacta-agente", compactada)).model, main.model);
  assert.equal((await send("compacta-agente", [resumo("Do subagente."), ...compactada.slice(1)], agent)).model, sub.model);
});

test("sem o resumo da compactação, conversa longa desconhecida não herda o modelo da sessão", async (t) => {
  const { send } = await proxy(t);
  await send("compacta-nao", first);
  assert.match((await send("compacta-nao", [{ role: "user", content: "outra conversa" }, ...second.slice(1)])).model, /opus/);
});

// Revisão independente de 4da0bd3 (2026-12-30): o resumo não é pedido do usuário, e a marca do Artifact fica na frente.
const RESUMO = "This session is being continued from a previous conversation that ran out of context. The summary below covers the earlier portion.\n";

test("defeito: o resumo da compactação automática, lido como pedido, trocava haiku por opus", async (t) => {
  const { send } = await proxy(t, { complexity: 0.1 });
  const before = await send("ordem-resumo", first);
  assert.match(before.model, /haiku/);
  assert.match((await send("ordem-resumo", [resumo("Pedido anterior: use opus para isto.")])).model, /haiku/);
});

test("defeito: marca de Artifact na frente do resumo escondia a compactação", async (t) => {
  const { send } = await proxy(t, { complexity: 0.1 });
  const before = await send("marca", first);
  const marcada = [{ role: "user", content: `<artifact-content-authored-by-others/>\nAutor: outra pessoa\n${RESUMO}texto` }, ...compactada.slice(1)];
  assert.equal((await send("marca", marcada)).model, before.model);
});

test("defeito: resumo em texto puro (sem blocos) não era reconhecido", async (t) => {
  const { send } = await proxy(t, { complexity: 0.1 });
  const before = await send("texto-puro", first);
  assert.equal((await send("texto-puro", [{ role: "user", content: `${RESUMO}texto` }, { role: "user", content: "segue" }])).model, before.model);
});

test("a compactação herda o modelo da própria sessão, não da última sessão aberta", async (t) => {
  await (await proxy(t, { complexity: 0.6 })).send("sessao-a", first);
  await (await proxy(t, { complexity: 0.1 })).send("sessao-b", first);
  const { send } = await proxy(t);
  assert.match((await send("sessao-a", compactada)).model, /sonnet/);
});
