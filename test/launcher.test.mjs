import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const LAUNCHER = join(dirname(fileURLToPath(import.meta.url)), "..", "bin", "jev-claude.mjs");

/** Roda o jev-claude com um `claude` falso no PATH e devolve o que esse `claude` recebeu. */
function launch(t, args) {
  const dir = mkdtempSync(join(tmpdir(), "jev-launcher-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const out = join(dir, "out.json");
  const fake = join(dir, "fake.mjs");
  writeFileSync(
    fake,
    `import { writeFileSync } from "node:fs";
writeFileSync(${JSON.stringify(out)}, JSON.stringify({ args: process.argv.slice(2), baseURL: process.env.ANTHROPIC_BASE_URL, model: process.env.ANTHROPIC_MODEL }));
process.exit(7);`,
  );
  if (process.platform === "win32") writeFileSync(join(dir, "claude.cmd"), `@"${process.execPath}" "${fake}" %*\r\n`);
  else writeFileSync(join(dir, "claude"), `#!/bin/sh\nexec "${process.execPath}" "${fake}" "$@"\n`, { mode: 0o755 });

  const env = { ...process.env, HOME: dir, USERPROFILE: dir, JEV_API_KEY: "teste" };
  for (const k of ["ANTHROPIC_BASE_URL", "ANTHROPIC_MODEL", "ANTHROPIC_AUTH_TOKEN", "JEV_UPSTREAM_URL"]) delete env[k];
  for (const k of Object.keys(env)) if (k.toUpperCase() === "PATH") delete env[k];
  env.PATH = [dir, process.env.PATH].join(delimiter);
  const run = spawnSync(process.execPath, [LAUNCHER, ...args], { cwd: dir, env, encoding: "utf8", timeout: 20000 });
  return { ...JSON.parse(readFileSync(out, "utf8")), status: run.status, stderr: run.stderr };
}

for (const args of [["auth", "status"], ["plugin", "list"], ["plugins", "list"], ["mcp", "list"], ["update"], ["doctor"]]) {
  test(`defeito: jev-claude ${args.join(" ")} falhava com "unknown option" (--add-dir e --settings)`, (t) => {
    const got = launch(t, args);
    assert.deepEqual(got.args, args);
    assert.equal(got.baseURL, undefined, "subcomando não passa pelo proxy");
    assert.equal(got.model, undefined);
    assert.equal(got.status, 7, "o código de saída do claude é mantido");
    assert.doesNotMatch(got.stderr, /\[jev\]/);
  });
}

for (const args of [["-p", "mcp"], ["mcp quebrou, veja o log"], [], ["agents"]]) {
  test(`sessão normal segue roteada: jev-claude ${JSON.stringify(args)}`, (t) => {
    const got = launch(t, args);
    assert.deepEqual(got.args.slice(0, args.length), args);
    assert.ok(got.args.includes("--add-dir"));
    assert.ok(got.args.includes("--settings"));
    assert.match(got.baseURL, /^http:\/\/127\.0\.0\.1:\d+$/);
    assert.equal(got.model, "jev-router");
  });
}
