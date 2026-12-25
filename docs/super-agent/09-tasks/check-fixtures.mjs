import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { layers, revision } from "../06-contracts/types.ts";
import {
  calendarGaps,
  checkChild,
  classifyWrite,
  compareRevision,
  offlineView,
  resultFields,
} from "./calibration/slices.ts";

const plan = JSON.parse(readFileSync(new URL("tasks.json", import.meta.url), "utf8"));
const byId = new Map(plan.tasks.map((t) => [t.id, t]));
const counts = {};
for (const t of plan.tasks) {
  const input = t.sample?.given ?? JSON.parse(t.input);
  assert.ok(input !== null && input !== undefined, t.id);
  counts[t.owner] = (counts[t.owner] ?? 0) + 1;
  if (t.scope === "increment") {
    assert.equal(t.sample.then?.productionSigned !== true, true, t.id);
    for (const name of [
      "revision",
      "grantEpoch",
      "fence",
      "approvalVersion",
      "generation",
      "budgetMicros",
      "connectionVersion",
      "controlEpoch",
    ]) {
      const scan = (obj) => {
        if (!obj || typeof obj !== "object") return;
        if (typeof obj[name] === "string") revision(obj[name]);
        for (const value of Object.values(obj)) scan(value);
      };
      scan(input);
    }
  }
}
const done = [];
const check = (id, fn) => {
  const row = byId.get("TASK-" + id);
  const fixture = JSON.parse(
    execFileSync(
      process.execPath,
      [fileURLToPath(new URL("run-card.mjs", import.meta.url)), row.id, "--fixture"],
      { encoding: "utf8" },
    ),
  );
  assert.equal(fixture.id, row.id);
  assert.equal(fixture.production, "NOT_VERIFIED");
  assert.deepEqual(fixture.given, row.sample.given);
  assert.deepEqual(fn(fixture.given), fixture.then, row.id);
  done.push(row.id);
};
check(1003, ({ value }) => {
  const groups = layers(value);
  return {
    steps: groups.flat().length,
    edges: value.steps.reduce((n, s) => n + s.requires.length, 0),
  };
});
check(1102, ({ draft }) => layers(draft));
check(1115, ({ dates }) => calendarGaps(dates));
check(1402, ({ a, b }) => compareRevision(a, b));
check(1318, ({ order, reply }) => checkChild(order, reply));
check(1720, ({ errors }) => {
  const results = errors.map(classifyWrite);
  return {
    retryable: results.map((r) => r.kind === "failed" && r.retryable),
    last: results.at(-1).kind,
  };
});
check(1925, ({ input }) => {
  const view = offlineView(input);
  return { showDraft: view.draft === input.draft, canApprove: view.canApprove };
});
check(1520, ({ result }) => {
  const v = resultFields(result);
  return {
    citationCount: v.sources.length,
    missing: v.missing,
    delivered: v.notification === "已送达",
  };
});
console.log(
  JSON.stringify(
    { decoded: byId.size, owners: counts, executed: done, production: "NOT_VERIFIED" },
    null,
    2,
  ),
);
