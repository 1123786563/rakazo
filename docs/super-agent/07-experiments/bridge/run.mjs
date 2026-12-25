import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import * as stable from "@assistant-ui/react";
import * as next from "assistant-ui-react-next";
import {
  cancelEvents,
  decode,
  parallelEvents,
  protocolObservations,
  turnEvents,
} from "./ag-ui.mjs";
import { render } from "./assistant-ui.mjs";
import { cancel, parallel, runtimeObservations } from "./mastra.mjs";

const write = (name, value) =>
  writeFileSync(new URL(name, import.meta.url), `${JSON.stringify(value, null, 2)}\n`);
const runtime = await runtimeObservations();
runtime.cancellation = { race: await cancel("race"), waited: await cancel("wait") };
runtime.parallel = await parallel();
write("exp-02.json", runtime);
const routes = {};
for (const trial of runtime.trials.filter((t) => !t.faultAfterTool))
  routes[trial.route] = await decode(turnEvents(trial.last));
const protocol = await protocolObservations(runtime.trials.find((t) => t.route === "hybrid").last);
const branches = await decode(parallelEvents(runtime.parallel));
assert.throws(() => cancelEvents(runtime.cancellation.race));
const cancelled = await decode(cancelEvents(runtime.cancellation.waited));
assert.equal(cancelled.seen.at(-1).outcome.type, "cancelled");
const ui = {};
const views = Object.fromEntries(
  Object.entries(routes).map(([key, value]) => [key, value.messages]),
);
for (const [version, sdk] of [
  ["0.15.46", stable],
  ["0.16.0", next],
]) {
  ui[version] = await render(sdk, routes, branches, cancelled);
}
assert.deepEqual(ui["0.15.46"], ui["0.16.0"]);
write("exp-03-07.json", {
  experiments: ["EXP-03", "EXP-07"],
  protocol,
  decodedByRoute: views,
  parallel: { events: branches.seen, messages: branches.messages },
  cancelled: cancelled.seen,
  ui,
});
console.log("PASS EXP-02 EXP-03 EXP-07");
