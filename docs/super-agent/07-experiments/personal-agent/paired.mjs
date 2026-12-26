import assert from "node:assert/strict";
import { readFileSync, writeFileSync } from "node:fs";
import { registerHooks } from "node:module";
import { local } from "./model.mjs";
import { digest, expected } from "./task.mjs";

const dir = import.meta.dirname;
const mode = process.argv[2];
const batch = process.argv[4] ?? "1";
assert(["1", "2"].includes(batch));
const inputs = JSON.parse(readFileSync(`${dir}/recording.json`));
const base = readFileSync(`${dir}/trial.mjs`, "utf8");
assert(dir.includes("/.tmp/sa-audit/personal-agent/run."));
function swap(source, from, to) {
  assert.equal(source.split(from).length, 2);
  return source.replace(from, to);
}
let isolated = swap(
  base,
  'import { routes } from "./controls.mjs";',
  'import { dag } from "./dag.mjs"; const routes={D:dag};',
);
isolated = swap(isolated, 'import { mastraRead } from "./mastra-reader.mjs";', "");
isolated = swap(
  isolated,
  'const read = route === "A" ? mastraRead : piRead;',
  'assert.equal(route,"D"); const read=piRead;',
);
isolated = swap(isolated, 'from "./proposal.mjs"', 'from "./pi-plan.mjs"');
writeFileSync(`${dir}/pi-only.mjs`, isolated);
const guard = registerHooks({
  resolve(id, context, next) {
    if (id.startsWith("@mastra/") || id.includes("/@mastra/"))
      throw Error(`unexpected Mastra dependency: ${id}`);
    return next(id, context);
  },
});
const { trial: pi } = await import("./pi-only.mjs");
const mlx = mode === "live" ? await local(process.argv[3]) : null;
const records = mode === "live" ? {} : structuredClone(inputs);
const rows = [];
async function run(trial, route, round, fault = "ok") {
  const path = `${dir}/${route}-${round}-${fault}`;
  const { calls, outcome, branches, tools, seen, total } = await trial({
    dir: path,
    route,
    mlx,
    records,
    fault,
  });
  const state =
    { missing: "partial", cancel: "canceled", "late-cancel": "canceled" }[fault] ?? "complete";
  const count = +(state === "complete" || fault === "late-cancel");
  assert.equal(outcome.state, state);
  assert.equal(outcome.effects, count);
  assert.equal(outcome.requests, count);
  assert.equal(outcome.bytes, count * expected.length);
  assert.equal(seen.at(-1).text === "报告已送达。", state === "complete");
  assert.equal(outcome.hash, count ? digest(expected) : null);
  if (fault === "ok") {
    assert.equal(calls.length, 7);
    assert.deepEqual(tools.map((x) => x.key).sort(), ["A", "B", "C"]);
    assert.equal(branches.length, 3);
    assert(Math.max(...branches.map((x) => x.start)) < Math.min(...branches.map((x) => x.end)));
  }
  if (["retry", "missing"].includes(fault))
    assert.equal(
      tools
        .map((x) => x.key)
        .sort()
        .join(""),
      "ABBC",
    );
  if (fault === "duplicate") {
    const again = await trial({ dir: path, route, mlx, records });
    assert.equal(again.calls.length + again.tools.length, 0);
    assert.deepEqual(again.outcome, outcome);
  }
  for (const c of calls) assert.deepEqual(records[c.id], inputs[c.id]);
  const tokens = (field) => calls.reduce((sum, c) => sum + c[field], 0);
  rows.push({
    round,
    route,
    fault,
    totalMs: total,
    firstProgressMs: seen[0].at,
    input: tokens("input"),
    output: tokens("output"),
    calls: calls.map((x) => x.id),
    readers: branches.map((x) => x.sdk),
    seen: seen.map((s) => s.text),
    outcome,
  });
  console.error(mode, round, route, fault, state);
}
try {
  await run(pi, "D", 0);
  if (mode === "replay")
    for (const fault of ["retry", "missing", "duplicate", "cancel", "late-cancel"])
      await run(pi, "D", 0, fault);
  const recovered =
    mode === "replay" ? await (await import("./restart.mjs")).restart(pi) : undefined;
  guard.deregister();
  const { trial } = await import("./trial.mjs");
  const orders = mode === "live" ? ["DAC", "ACD", "CDA", "DCA", "CAD", "ADC"] : ["ACD"];
  if (batch === "2" && mode === "live") {
    orders.reverse();
    for (const route of ["C", "A"]) await run(trial, route, 0);
  }
  for (const [index, order] of orders.entries())
    for (const route of order) {
      await run(route === "D" ? pi : trial, route, index + 1);
      if (mode === "replay" && route !== "D")
        for (const fault of ["retry", "missing", "duplicate", "cancel", "late-cancel"])
          await run(trial, route, index + 1, fault);
    }
  const versions = Object.fromEntries(
    [
      ["@mastra/core", "."],
      ["@ag-ui/client", "."],
      ["@earendil-works/pi-agent-core", "packages/adapters"],
    ].map(([pkg, root]) => [
      pkg,
      JSON.parse(readFileSync(`${root === "." ? dir : root}/node_modules/${pkg}/package.json`))
        .version,
    ]),
  );
  console.log(
    JSON.stringify(
      {
        mode,
        node: process.versions.node,
        versions,
        model: mlx?.info,
        trialSource: digest(base),
        piSource: digest(isolated),
        guarded: "D round 0",
        orders,
        recovered,
        rows,
      },
      null,
      2,
    ),
  );
} finally {
  await mlx?.close();
}
