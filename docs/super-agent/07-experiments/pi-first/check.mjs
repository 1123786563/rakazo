import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { globSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { resolve } from "node:path";

const file = (name) => readFileSync(new URL(name, import.meta.url));
const load = (name) => JSON.parse(file(name));
const root = resolve(import.meta.dirname, "../../../..");
const probe = (name) =>
  JSON.parse(
    execFileSync(process.execPath, ["--import", "tsx", resolve(import.meta.dirname, name)], {
      cwd: root,
      encoding: "utf8",
      timeout: 90000,
      env: { ...process.env, RAKAZO_ENV_FILE: "none" },
    }),
  );
const manifests = file("../../01-research/evidence/workspace.tsv")
  .toString()
  .trimEnd()
  .split("\n")
  .slice(1)
  .map((line) => line.split("\t")[0]);
assert.deepEqual(
  new Set(manifests),
  new Set(
    globSync(
      [
        "package.json",
        "packages/*/package.json",
        "apps/*/package.json",
        "infra/sandboxes/*/package.json",
        "infra/*/package.json",
      ],
      { cwd: root },
    ),
  ),
);
for (const path of [...manifests, "pnpm-lock.yaml"])
  assert.doesNotMatch(
    readFileSync(resolve(root, path), "utf8"),
    /@mastra\/|["']mastra["']\s*:/i,
    path,
  );
const fromRoot = createRequire(resolve(root, "packages/adapters/package.json"));
assert.throws(() => fromRoot.resolve("@mastra/core/agent"), { code: "MODULE_NOT_FOUND" });
const native = probe("native.mjs");
assert.deepEqual(native, load("native.json"));
assert.deepEqual({ ...native, mode: "mlx" }, load("live.json"));
assert.equal(native.sdkResolutions, 0);
const cases = probe("boundary.mjs");
assert.deepEqual(cases, load("boundary.json"));
assert.equal(new Set(cases.checks.map(([id]) => id)).size, cases.checks.length);
const cards = probe("cards.mjs");
assert.equal(cards.validated.length, 6);
const report = file("../handoff/evidence/report.md.txt");
const digest = createHash("sha256").update(report).digest("hex");
const restarts = {};
for (const decision of ["allow", "deny"]) {
  const trace = load("api-" + decision + ".json");
  assert.equal(trace.planner, "pi");
  assert.equal(trace.sdkResolutions, 0);
  assert.equal(trace.generations.length, 8);
  assert(
    trace.generations.every(
      (x) =>
        Number.isFinite(x.start) && x.start >= 0 && x.finishMs > x.start && x.finish === "stop",
    ),
  );
  assert.deepEqual(JSON.parse(trace.generations[0].text), {
    files: ["A.json", "B.json", "C.json"],
    output: "report",
  });
  assert.deepEqual(trace.groups, [["A.json", "C.json"], ["B.json"]]);
  assert.equal(trace.before.distinctHelpers, 2);
  assert(trace.before.overlapMs > 0 && trace.before.originalReused);
  assert.deepEqual(trace.before.reads.map((x) => x.name + (x.fault ? "-retry" : "")).sort(), [
    "A.json",
    "B.json",
    "C.json",
    "C.json-retry",
  ]);
  assert.deepEqual(trace.process, {
    signal: "SIGKILL",
    differentProcess: true,
    oldSessions: 4,
    restoredSameRefs: true,
  });
  assert.deepEqual(trace.modelRequests, { before: 12, waiting: 0, after: 1 });
  assert.equal(trace.before.waiting, "waiting_input");
  assert.equal(trace.before.effects, 0);
  for (const record of [trace.before, trace.restored, trace.after])
    assert.deepEqual(record.attachment, {
      bytes: report.length,
      sha256: digest,
      codes: [200, 304, 404, 401],
    });
  assert.equal(trace.restored.waiting, trace.before.waiting);
  assert.equal(trace.restored.attempts, trace.before.attempts);
  assert.equal(trace.after.decision, decision);
  assert.deepEqual(trace.after.answerCodes, [404, 409, 200, 409]);
  assert.equal(trace.after.effects, Number(decision === "allow"));
  assert.equal(trace.after.replayedReads, 0);
  assert.equal(trace.after.attempts, 2);
  assert.equal(trace.after.runCount, trace.after.completed);
  restarts[decision] = {
    effects: trace.after.effects,
    overlapMs: trace.before.overlapMs,
    bytes: report.length,
  };
}
const optional = load("optional.json");
assert.equal(optional.sdk, "1.91.0");
assert.equal(optional.agentLoads, 1);
assert.equal(optional.workflowLoads, 1);
const seen = optional.events.map(([id, method, status]) => [id, method, status].join("/"));
const index = (step) => {
  const position = seen.indexOf(step);
  assert(position >= 0, step);
  return position;
};
assert(index("cancel/start/waiting") < index("deny/resume/failed"));
assert(index("deny/resume/failed") < seen.lastIndexOf("approve/inspect/waiting"));
assert(seen.lastIndexOf("approve/inspect/waiting") < index("cancel/cancel/cancelled"));
assert(index("cancel/cancel/cancelled") < index("approve/resume/candidate"));
assert(index("approve/resume/candidate") < index("deny/inspect/failed"));
for (const [run, method, status] of [
  ["agent", "propose", "candidate"],
  ["approve", "start", "waiting"],
  ["approve", "resume", "candidate"],
  ["deny", "status", "success"],
  ["deny", "resume", "failed"],
  ["cancel", "cancel", "cancelled"],
  ["cancel", "inspect", "cancelled"],
  ["approve", "inspect", "candidate"],
]) {
  assert(optional.events.some(([a, b, c]) => a === run && b === method && c === status));
}
console.log(
  JSON.stringify(
    {
      manifests: manifests.length,
      enterpriseSdkResolved: false,
      native,
      typedCards: cards.validated,
      portCases: cases.checks.length,
      archivedApiRestarts: restarts,
      archivedOptionalSdk: optional.sdk,
      production: "NOT_VERIFIED",
    },
    null,
    2,
  ),
);
