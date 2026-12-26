import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, realpathSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { BACKGROUND_CONTEXT as ctx } from "@earendil-works/chord/context";
import { createModels, fauxAssistantMessage, fauxProvider } from "@earendil-works/pi-ai";
import {
  createRegistry,
  defineExtension,
  GenerationTask,
  Harness,
  hook,
} from "@earendil-works/pi-durable";
import { openNodeSqliteStorage } from "@earendil-works/pi-durable/storage/sqlite/node";
import { kill, sink } from "./sink.mjs";

const [, file, dir, pass] = process.argv;
async function run() {
  const s = sink(dir),
    models = createModels(),
    faux = fauxProvider(),
    registry = createRegistry();
  models.setProvider(faux.provider);
  registry.install(
    defineExtension({
      name: "hook-observer",
      hooks: [
        hook(GenerationTask, {
          onRunEnd(end) {
            s.mark("hook", end.reason);
            if (pass === "interrupt") kill();
            s.post("notice", "report", true);
          },
        }),
      ],
    }),
  );
  faux.setResponses([
    () => {
      s.mark("model");
      return fauxAssistantMessage("ok");
    },
  ]);
  const h = await Harness.open(
    await openNodeSqliteStorage(join(dir, "hook.db")),
    { models, registry },
    ctx,
  );
  const root = await h.root(ctx, { agent: { model: { provider: "faux", modelId: "faux-1" } } });
  const result = await (
    await root.submit({ type: "input", content: "report", requestId: "same" }, ctx)
  ).wait(ctx);
  assert.equal(result.status, "done");
  await h.waitForIdle(ctx);
  await h.close(ctx);
  s.mark("status", result.status);
  s.close();
}
if (pass) await run();
else {
  assert(realpathSync(dir).startsWith(`${realpathSync(".tmp")}/`));
  const trials = [];
  for (let round = 1; round <= 3; round++)
    for (const mode of ["control", "interrupt"]) {
      const path = mkdtempSync(join(dir, "hook-"));
      for (const action of [mode, "resume"]) {
        const child = spawnSync(process.execPath, [file, path, action], {
          env: { PATH: process.env.PATH, HOME: path, PI_OFFLINE: "1", TZ: "UTC" },
          timeout: 20000,
          encoding: "utf8",
        });
        assert(!child.error);
        if (action === "interrupt") assert.equal(child.signal, "SIGKILL", child.stderr.slice(-350));
        else assert.equal(child.status, 0, child.stderr.slice(-350));
      }
      const s = sink(path);
      const row = { mode, round, hooks: s.count("hook"), ...s.report() };
      s.close();
      assert(
        row.models === 1 &&
          row.hooks === 1 &&
          row.effects === Number(mode === "control") &&
          row.trace.at(-1) === "status.done",
        JSON.stringify(row),
      );
      trials.push(row);
    }
  writeFileSync(join(dir, "hook.json"), `${JSON.stringify({ trials }, null, 2)}\n`, { flag: "wx" });
}
