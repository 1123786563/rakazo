import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { join, resolve } from "node:path";

const here = import.meta.dirname;
const out = process.argv[2] ? resolve(process.argv[2]) : here;
const read = (root, file) => readFileSync(join(root, file));
const digest = (bytes) => createHash("sha256").update(bytes).digest("hex");
const raw = read(out, "trace.jsonl");
const results = JSON.parse(read(out, "results.json"));
const rows = raw.toString().trim().split("\n").map(JSON.parse);
assert.equal(rows.length, 24);
assert.equal(results.base, "884741e882d84edc8deecb49c66a3de045816034");
for (const [file, expected] of Object.entries(results.sourceSha256)) {
  assert.equal(digest(read(here, file)), expected, file);
}
const runs = results.runs;
assert.deepEqual(
  runs.map((r) => r.name),
  ["primary-1", "prior-1", "prior-2", "primary-2"],
);
for (const run of runs) {
  assert.equal(run.traceSha256, digest(raw));
  assert.equal(run.cases, rows.length);
  assert.equal(run.versions["@mastra/core"], "1.91.0");
  assert.equal(
    run.versions["@assistant-ui/react-ag-ui"],
    run.name.startsWith("prior") ? "0.1.20" : "0.1.21",
  );
  for (const entry of run.sizes) {
    const lines = read(here, entry.entry)
      .toString()
      .split("\n")
      .filter((line) => line.trim()).length;
    assert.equal(entry.nonblankLines, lines);
  }
}
for (const [first, second] of [
  [0, 3],
  [1, 2],
]) {
  assert.deepEqual({ ...runs[first], name: null }, { ...runs[second], name: null });
}
for (const variant of ["official", "guarded", "external"]) {
  const cases = Object.fromEntries(
    rows.filter((one) => one.variant === variant).map((r) => [r.scenario, r]),
  );
  const { dialog, rejoin, error } = cases;
  assert.deepEqual(dialog.received, [7, 3, 13]);
  assert.deepEqual(dialog.dom.first.answers, ["请提供"]);
  assert.deepEqual(dialog.dom.result.answers, ["请提供三个日期。", "相隔 7 天和 8 天。"]);
  assert.deepEqual(rejoin.dom.pausedReload, rejoin.dom.paused);
  assert.deepEqual(rejoin.dom.cut.alerts, ["未完成"]);
  assert.equal(rejoin.dropped.length, 1);
  assert(rejoin.subscriptions.some((s) => s.reads.some((r) => r.reason === "online")));
  for (const r of [dialog, rejoin]) {
    assert.equal(r.executions.length, 1);
    assert.deepEqual(r.executions[0].gaps, [7, 8]);
    assert.deepEqual(r.dom.restored.tools, r.dom.result.tools);
    assert.deepEqual(r.dom.restored.files, ["dates.csv"]);
    assert.deepEqual(r.dom.restored.custom, ["intervals.txt"]);
    assert.equal(r.dom.restored.checked, "3");
    assert.equal(r.download.sha256, digest("相隔 7 天和 8 天。"));
  }
  assert.equal(error.wire[0].events.at(-1).type, "RUN_ERROR");
  assert.equal(error.mastra[0].at(-1).reason, "error");
  assert.deepEqual(error.dom.restored.status, ["incomplete"]);
  for (const [key, reason, damaged] of [
    ["duplicate", "duplicate", "请提供请提供三个日期。"],
    ["reorder", "gap", "三个日期。请提供"],
    ["conflict", "conflict", "请提供冲突三个日期。"],
    ["scope", "scope", "异域三个日期。"],
    ["truncated", "incomplete", "请提供三个日期。"],
  ]) {
    const r = cases[key];
    assert.deepEqual(r.dom.restored.answers, ["请提供三个日期。"]);
    if (variant === "official") {
      assert.deepEqual(r.dom.firstEnd.answers, [damaged]);
      assert.deepEqual(r.dom.firstEnd.status, [key === "truncated" ? "incomplete" : "complete"]);
    } else {
      assert.deepEqual(r.subscriptions[0].violations, [reason]);
      assert.deepEqual(r.dom.firstEnd.answers, r.dom.restored.answers);
    }
  }
}
if (out !== here) assert(raw.equals(read(here, "trace.jsonl")), "archived trace differs");
console.log("PASS PoC-01 PoC-03", rows.length, "cases", runs.length, "runs", digest(raw));
