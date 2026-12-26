import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { once } from "node:events";
import { readFileSync } from "node:fs";
import { request } from "node:http";
import { createRequire } from "node:module";
import { join, resolve } from "node:path";
import { createInterface } from "node:readline";
import { fileURLToPath, pathToFileURL } from "node:url";
import { parseArgs } from "node:util";
import { customEvent } from "./interfaces.ts";

const { values } = parseArgs({
  options: { postgres: { type: "boolean" }, bridge: { type: "string" } },
});
const dir = fileURLToPath(new URL(".", import.meta.url));
const root = resolve(dir, "../../..");
const env = { ...process.env, TSX_DISABLE_CACHE: "1" };
const read = (name) => readFileSync(resolve(dir, name), "utf8");
const bin = (name) => resolve(root, "node_modules/.bin", name);
function execute(program, args) {
  return execFileSync(program, args, { cwd: root, env, encoding: "utf8", timeout: 180000 }).trim();
}
const node = (...args) => execute(process.execPath, args);
const local = (name) => resolve(dir, name);
const samples = JSON.parse(read("samples.json"));

async function checkCli(only) {
  const op = only ?? "workspaceService.read";
  const cli = spawn(
    process.execPath,
    ["--import", "tsx", local("server.ts"), "0", ...(only ? [only] : [])],
    { env, cwd: root, stdio: ["ignore", "pipe", "inherit"], timeout: 30000 },
  );
  const stopped = once(cli, "exit");
  const lines = createInterface({ input: cli.stdout });
  try {
    const { value: origin } = await lines[Symbol.asyncIterator]().next();
    assert.match(origin, /^http:\/\/127\.0\.0\.1:[1-9][0-9]*$/);
    const path = `/v1/examples/${op}`;
    const input = await (await fetch(origin + path)).json();
    const headers = { "Content-Type": "application/json" };
    const response = await fetch(`${origin}/v1/call/${op}`, {
      method: "POST",
      headers,
      body: JSON.stringify(input),
    });
    assert.deepEqual(await response.json(), samples.cases[op].normal.body);
    if (only) {
      const hidden = await fetch(`${origin}/v1/examples/eventStore.read`);
      assert.equal(hidden.status, 404);
      await hidden.text();
    } else {
      const status = await new Promise((resolve, reject) => {
        request(origin + path, { headers: { Host: "fixture.invalid" } }, (res) => {
          res.resume();
          resolve(res.statusCode);
        })
          .on("error", reject)
          .end();
      });
      assert.equal(status, 404);
      const large = await fetch(`${origin}/v1/call/${op}`, {
        method: "POST",
        headers,
        body: "x".repeat(65537),
      });
      assert.equal(large.status, 400);
      await large.text();
    }
    return only ?? "all";
  } finally {
    lines.close();
    cli.kill("SIGTERM");
    const [code, signal] = await stopped;
    assert.deepEqual([code, signal], [0, null]);
  }
}

async function checkBridge(folder) {
  const bridge = resolve(folder);
  const module = join(bridge, "ag-ui.mjs");
  assert.equal(readFileSync(module, "utf8"), read("../07-experiments/bridge/ag-ui.mjs"));
  const load = createRequire(module);
  const versions = {};
  for (const name of ["core", "encoder", "client"]) {
    const manifest = join(bridge, "node_modules/@ag-ui", name, "package.json");
    versions[name] = JSON.parse(readFileSync(manifest, "utf8")).version;
    assert.equal(versions[name], "1.0.7");
  }
  const { EventSchema } = load("@ag-ui/core/schemas");
  const { decode } = await import(pathToFileURL(module).href);
  const event = samples.cases["agUiAdapter.project"].normal.body.value;
  const identity = { threadId: "thread1", runId: "r1" };
  const frames = [
    { type: "RUN_STARTED", ...identity },
    event,
    { type: "RUN_FINISHED", ...identity, outcome: { type: "success" } },
  ];
  const { seen, sse } = await decode(frames);
  assert.deepEqual(seen, frames);
  const leak = { ...event, rawEvent: { internal: "synthetic" } };
  assert.equal(EventSchema.safeParse(leak).success, true);
  assert.equal(customEvent.safeParse(leak).success, false);
  return {
    versions,
    decoded: seen.map((e) => e.type),
    sseBytes: Buffer.byteLength(sse),
    sdkAllowsRawEvent: true,
    adapterAllowsRawEvent: false,
  };
}

execute(bin("tsc"), ["--project", local("tsconfig.json")]);
const behavior = node("--import", "tsx", local("verify.ts"), "--check");
const cli = [];
for (const name of [
  null,
  "agentRuntime.run",
  "computerProvider.perform",
  "connectorProvider.execute",
]) {
  cli.push(await checkCli(name));
}
const bridge = values.bridge ? await checkBridge(values.bridge) : null;
const database = JSON.parse(
  values.postgres
    ? node(
        local("../07-experiments/postgres/shared.mjs"),
        "A",
        process.execPath,
        local("verify-postgres.mjs"),
      )
    : node(local("validate-prisma.mjs")),
);
const versions = { node: process.version };
for (const pkg of ["typescript", "tsx", "@biomejs/biome", "zod"]) {
  const folder = pkg === "zod" ? "packages/contracts/" : "";
  versions[pkg] = JSON.parse(read(`../../../${folder}node_modules/${pkg}/package.json`)).version;
}
console.log(
  JSON.stringify(
    {
      versions,
      strict: true,
      behavior,
      cli,
      bridge,
      database,
      samplesSha256: createHash("sha256").update(read("samples.json")).digest("hex"),
    },
    null,
    2,
  ),
);
