import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdirSync, writeFileSync } from "node:fs";
import { stripTypeScriptTypes } from "node:module";
import { join } from "node:path";
import { pathToFileURL } from "node:url";

const d13 = "02f3643e3431f791ebf3c40a791e3d782159d52d";
const files = [
  [d13, "packages/core/src/node/approval-effect-key.ts"],
  [d13, "packages/core/src/node/goal-action-key.ts"],
  ["5645739b5cdcc71ab817aa9d20f6f75fe44234e7", "packages/core/src/goals/retry-effect.ts"],
  ["9aef88887db7b4b113f96335abdcae2eef7ae1bd", "packages/adapters/src/goals/failure.ts"],
];

export async function prepare(dir) {
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, "package.json"), '{"type":"module"}\n', { flag: "wx" });
  const manifest = [];
  for (const [commit, path] of files) {
    const source = execFileSync("git", ["show", `${commit}:${path}`], { encoding: "utf8" });
    const file = path.split("/").pop().replace(".ts", ".js");
    writeFileSync(join(dir, file), stripTypeScriptTypes(source), { flag: "wx" });
    manifest.push({ path, commit, sha256: createHash("sha256").update(source).digest("hex") });
  }
  const { goalActionKey, goalActionRequestDigest, chooseEffectRecovery, classifyFailure } =
    await policy(dir);
  const id = goalActionKey("goal", "send", { a: 1, b: 2 }, "first");
  assert.equal(id, goalActionKey("goal", "send", { b: 2, a: 1 }, "first"));
  assert.notEqual(id, goalActionKey("goal", "send", { b: 2, a: 1 }, "second"));
  assert.notEqual(goalActionRequestDigest({ to: "a" }), goalActionRequestDigest({ to: "b" }));
  const now = "2026-12-25T00:00:00Z";
  const next = "2026-12-25T00:01:00Z";
  const cases = [];
  for (const [evidence, caps, expected] of [
    [{}, { lookup: true }, "lookup"],
    [{ lookupResult: "applied" }, {}, "done"],
    [{ lookupResult: "definitelyAbsent" }, {}, "retrySameKey"],
    [{ lookupResult: "definitelyAbsent" }, { writePermitted: false }, "review"],
    [{ receipt: "confirmed", conflict: true }, {}, "review"],
    [{ notStarted: true }, {}, "retrySameKey"],
    [{}, { dedupUntil: next }, "retrySameKey"],
    [{}, { dedupUntil: now }, "review"],
    [{}, { dedupUntil: next, writePermitted: false }, "review"],
    [{}, { lookup: true, readPermitted: false }, "review"],
    [{ lookupResult: "unknown" }, { lookup: true }, "lookup"],
  ]) {
    const result = chooseEffectRecovery(
      { state: "uncertain", ...evidence },
      { lookup: false, readPermitted: true, writePermitted: true, dedupUntil: null, ...caps },
      now,
    );
    assert.equal(result, expected);
    cases.push({ evidence, caps, result });
  }
  const failures = [];
  for (const [code, state, kind] of [
    ["timeout", "before_dispatch", "retry_now"],
    ["timeout", "uncertain", "review"],
    ["rate_limited", "before_dispatch", "retry_at"],
    ["revoked", "before_dispatch", "wait"],
    ["over_budget", "before_dispatch", "wait"],
  ]) {
    const choice = classifyFailure(code, state, new Date(next));
    assert.equal(choice.kind, kind);
    failures.push({ code, state, choice });
  }
  return { manifest, cases, failures };
}
export async function policy(dir) {
  return Object.assign(
    {},
    ...(await Promise.all(
      ["goal-action-key", "failure", "retry-effect"].map(
        (name) => import(pathToFileURL(join(dir, `${name}.js`))),
      ),
    )),
  );
}
