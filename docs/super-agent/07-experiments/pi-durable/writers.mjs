import assert from "node:assert/strict";
import { fork, spawnSync } from "node:child_process";
import { once } from "node:events";
import { mkdtempSync, realpathSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { BACKGROUND_CONTEXT as ctx } from "@earendil-works/chord/context";
import {
  createModels,
  fauxAssistantMessage,
  fauxProvider,
  fauxToolCall,
} from "@earendil-works/pi-ai";
import {
  createRegistry,
  defineExtension,
  defineTool,
  Harness,
  ReadOnlySession,
} from "@earendil-works/pi-durable";
import { openNodeSqliteStorage } from "@earendil-works/pi-durable/storage/sqlite/node";
import { obj } from "@earendil-works/pi-schema";
import { sink } from "./sink.mjs";

const [, file, path, role] = process.argv;
async function open() {
  const store = sink(path);
  const models = createModels();
  const faux = fauxProvider();
  models.setProvider(faux.provider);
  const registry = createRegistry();
  const inspect = defineTool({
    name: "inspect",
    description: "Synthetic read",
    parameters: obj({}),
    replay: "safe",
    async execute() {
      store.mark("body", role);
      if (role === "primary") {
        const release = once(process, "message");
        process.send("inside");
        await release;
      }
      return { output: [{ type: "text", text: "ok" }] };
    },
  });
  registry.install(defineExtension({ name: "observer", tools: [inspect] }));
  const done = fauxAssistantMessage("done");
  faux.setResponses(
    role === "primary"
      ? [
          fauxAssistantMessage([fauxToolCall("inspect", {}, { id: "c1" })], {
            stopReason: "toolUse",
          }),
          done,
        ]
      : [done],
  );
  const h = await Harness.open(
    await openNodeSqliteStorage(join(path, "pi.db")),
    { models, registry, readOnly: role === "viewer" },
    ctx,
  );
  const root = await h.root(ctx, { agent: { model: { provider: "faux", modelId: "faux-1" } } });
  const draft = { type: "input", content: "Test", requestId: "shared" };
  if (role === "viewer") {
    assert.throws(() => h.resume(), ReadOnlySession);
    await assert.rejects(root.submit(draft, ctx), ReadOnlySession);
    const page = await root.entries({}, 100, undefined, ctx);
    assert(page.items.length > 0);
    store.mark("readonly", "blocked");
  } else {
    const result = await (await root.submit(draft, ctx)).wait(ctx);
    assert.equal(result.status, "done");
    store.mark("done", role);
  }
  await h.close(ctx);
  store.close();
  if (process.connected) process.disconnect();
}

async function run() {
  const trials = [];
  assert(realpathSync(path).startsWith(`${realpathSync(".tmp")}/`));
  for (let round = 1; round <= 3; round++)
    for (const secondary of ["viewer", "writer"]) {
      const dir = mkdtempSync(join(path, "writers-"));
      const env = { PATH: process.env.PATH, TZ: "UTC", PI_OFFLINE: "1", HOME: dir };
      const primary = fork(file, [dir, "primary"], { env, execArgv: [], timeout: 28000 });
      const exit = once(primary, "exit");
      try {
        await Promise.race([
          once(primary, "message"),
          exit.then(() => {
            throw Error("no active call");
          }),
        ]);
        // The second writer is deliberately outside the documented contract, on a throwaway file.
        const next = spawnSync(process.execPath, [file, dir, secondary], {
          env,
          encoding: "utf8",
          timeout: 15000,
        });
        assert.equal(next.status, 0, next.stderr.slice(-600));
        if (secondary === "writer") primary.kill("SIGKILL");
        else primary.send("release");
        const [code, signal] = await exit;
        const s = sink(dir);
        const row = { round, secondary, code, signal, ...s.report() };
        s.close();
        assert.equal(row.bodies, secondary === "viewer" ? 1 : 2);
        assert.equal(row.effects, 0);
        assert.equal(row.trace.at(-1), secondary === "viewer" ? "done.primary" : "done.writer");
        trials.push(row);
      } finally {
        if (primary.exitCode === null && primary.signalCode === null) primary.kill("SIGKILL");
      }
    }
  writeFileSync(join(path, "writers.json"), `${JSON.stringify({ trials }, null, 2)}\n`, {
    flag: "wx",
  });
  console.log(trials.map((t) => t.trace));
}
if (role) await open();
else await run();
