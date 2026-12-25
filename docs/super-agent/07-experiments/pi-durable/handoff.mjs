import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { mkdtempSync, realpathSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { BACKGROUND_CONTEXT as ctx } from "@earendil-works/chord/context";
import {
  createModels,
  fauxAssistantMessage,
  fauxProvider,
  fauxToolCall,
} from "@earendil-works/pi-ai";
import { createRegistry, defineExtension, defineTool, Harness } from "@earendil-works/pi-durable";
import { openNodeSqliteStorage } from "@earendil-works/pi-durable/storage/sqlite/node";
import { obj } from "@earendil-works/pi-schema";
import { policy, prepare } from "./policies.mjs";
import { identity, kill, sink } from "./sink.mjs";

const [, file, out, dir, mode, attempt] = process.argv;
async function exercise() {
  const api = await policy(join(out, "policy"));
  const s = sink(dir);
  const models = createModels();
  const faux = fauxProvider();
  models.setProvider(faux.provider);
  const registry = createRegistry();
  const send = defineTool({
    name: "deliver",
    description: "Fixture delivery",
    parameters: obj({}),
    replay: "safe",
    async execute(_, tool, context) {
      const stable = identity(api);
      const key = await tool.memo(
        "operation",
        mode === "business" ? stable.key : randomUUID(),
        context,
      );
      s.mark("body");
      s.post(key, stable.digest, true);
      if (attempt === "1") kill();
      return { output: [{ type: "text", text: "ok" }] };
    },
  });
  registry.install(defineExtension({ name: "delivery", tools: [send] }));
  function decide(request) {
    const last = request.messages.at(-1);
    s.mark("model", last.role);
    return last.role === "toolResult"
      ? fauxAssistantMessage("done")
      : fauxAssistantMessage([fauxToolCall("deliver", {}, { id: "c1" })], {
          stopReason: "toolUse",
        });
  }
  faux.setResponses([decide, decide]);
  const storage = join(dir, mode === "same" ? "shared.db" : `${attempt}.db`);
  const h = await Harness.open(await openNodeSqliteStorage(storage), { models, registry }, ctx);
  const root = await h.root(ctx, { agent: { model: { provider: "faux", modelId: "faux-1" } } });
  const result = await (
    await root.submit(
      { type: "input", content: "Deliver report r1", requestId: "one-request" },
      ctx,
    )
  ).wait(ctx);
  assert.equal(result.status, "done");
  await h.close(ctx);
  s.close();
}
async function measure() {
  assert(realpathSync(out).startsWith(`${realpathSync(".tmp")}/`));
  const cases = mkdtempSync(join(out, "handoff-"));
  const { manifest } = await prepare(join(cases, "policy"));
  const trials = [];
  for (let round = 1; round <= 3; round++)
    for (const mode of ["same", "fresh", "business"]) {
      const dir = mkdtempSync(join(cases, "case-"));
      for (const a of ["1", "2"]) {
        const proc = spawnSync(process.execPath, [file, cases, dir, mode, a], {
          encoding: "utf8",
          timeout: 20000,
          env: { PATH: process.env.PATH, HOME: dir, TZ: "UTC", PI_OFFLINE: "1" },
        });
        assert(!proc.error);
        if (a === "1") assert.equal(proc.signal, "SIGKILL", proc.stderr.slice(-500));
        else assert.equal(proc.status, 0, proc.stderr.slice(-500));
      }
      const s = sink(dir);
      const t = { round, mode, signal: "SIGKILL", ...s.report() };
      s.close();
      assert.equal(t.posts, 2);
      assert.equal(t.keys, mode === "fresh" ? 2 : 1);
      assert.equal(t.effects, t.keys);
      trials.push(t);
    }
  writeFileSync(join(out, "handoff.json"), `${JSON.stringify({ manifest, trials }, null, 2)}\n`, {
    flag: "wx",
  });
}
if (dir) await exercise();
else await measure();
