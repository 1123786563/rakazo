import assert from "node:assert/strict";
import { readFileSync, writeFileSync } from "node:fs";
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
  ToolResultEntry,
} from "@earendil-works/pi-durable";
import { openNodeSqliteStorage } from "@earendil-works/pi-durable/storage/sqlite/node";
import { obj } from "@earendil-works/pi-schema";
import { policy } from "./policies.mjs";
import { dispatch, identity, kill, sink } from "./sink.mjs";

const [dir, policies, mode, point, pass] = process.argv.slice(2);
const api = await policy(policies);
const receiver = sink(dir);
const first = pass === "first";
const faux = fauxProvider();
const models = createModels();
models.setProvider(faux.provider);
const registry = createRegistry();
const fixture = defineTool({
  name: "deliver",
  description: "Fixture delivery",
  parameters: obj({}),
  ...(mode === "default" || (mode === "downgrade" && !first) ? {} : { replay: "safe" }),
  async execute(_, tool, context) {
    const prior = await tool.memo("identity", identity(api), context);
    const outcome = dispatch(
      api,
      receiver,
      mode,
      point,
      prior,
      !first && point !== "model" && point !== "admit",
    );
    return { output: [{ type: "text", text: outcome }], isError: outcome === "review" };
  },
});
registry.install(defineExtension({ name: "lab", tools: [fixture] }));
function model(request) {
  const last = request.messages.at(-1);
  receiver.mark("model", last.role);
  if (
    point === "loop" ||
    (first && (point === "model" || (point === "result" && last.role === "toolResult")))
  )
    kill();
  if (last.role === "toolResult")
    return fauxAssistantMessage(last.isError ? "review" : "confirmed");
  return fauxAssistantMessage([fauxToolCall("deliver", {}, { id: "send-1" })], {
    stopReason: "toolUse",
  });
}
faux.setResponses(Array(8).fill(model));
const storage = await openNodeSqliteStorage(join(dir, "pi.db"));
const harness = await Harness.open(
  storage,
  {
    models,
    registry,
    settings: { retry: { enabled: true, maxRetries: 2, baseDelayMs: 5 }, restartLimit: 4 },
    onReport: (r) => receiver.mark("report", r.kind),
  },
  ctx,
);
const root = await harness.root(ctx, { agent: { model: { provider: "faux", modelId: "faux-1" } } });
const draft = { type: "input", content: "Deliver report r1", requestId: "one-request" };
const file = join(dir, "submission.json");
if (first) {
  const sub = await root.submit(draft, ctx);
  writeFileSync(file, JSON.stringify(sub.id));
  if (point === "admit") kill();
  await sub.wait(ctx);
  throw Error("missing injected interruption");
}
const id = JSON.parse(readFileSync(file, "utf8"));
const sub = await harness.submission(id, ctx);
assert(sub, "lost accepted input");
harness.resume();
const final = await sub.wait(ctx);
const again = await root.submit(draft, ctx);
const changed = await root.submit({ ...draft, content: "Deliver another report r2" }, ctx);
const entries = (await root.entries({}, 100, undefined, ctx)).items;
const results = entries.filter((item) => ToolResultEntry.is(item)).map((item) => item.model[0]);
const failed = results.filter((r) => r.isError);
const summary = {
  status: final.status,
  reason: final.reason ?? null,
  sameId: again.id === id,
  changedPayloadSameId: changed.id === id,
  inputs: entries.filter((e) => e.kind === "pi.user").length,
  tools: results.length,
  errors: failed.length,
  interrupted: failed.some((r) => r.content.some((c) => c.text?.includes("was interrupted"))),
  outcome: failed.length || results.length === 0 ? "review" : "confirmed",
};
await harness.close(ctx);
receiver.close();
console.log(JSON.stringify(summary));
