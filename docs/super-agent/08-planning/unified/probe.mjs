// Offline feasibility probes only. Inputs and expected results come from the real task book.
import assert from "node:assert/strict";
import { rows, seeds } from "./convert.mjs";

export function probe() {
  const checks = {};
  function verify(n, fn, invalid) {
    const id = "TASK-" + n,
      t = rows.get(id);
    assert.deepEqual(fn(structuredClone(t.input_example)), t.expected_result, id);
    for (const value of invalid) assert.throws(() => fn(value), assert.AssertionError);
    checks[id] = 1 + invalid.length;
  }
  verify(
    3001,
    (files) => {
      const names = files.map((f) => f.name);
      assert(
        names.length === 3 &&
          new Set(names).size === 3 &&
          names.every((n) => ["A.json", "B.json", "C.json"].includes(n)),
      );
      assert(files.every((f) => Number.isSafeInteger(f.bytes) && f.bytes > 0));
      return names;
    },
    [
      ["A.json", "A.json", "C.json"],
      ["/A.json", "B.json", "C.json"],
      ["A.json", "B.json", "C.json\0"],
    ].map((names) => names.map((name) => ({ name, bytes: 10 }))),
  );
  const session = rows.get("TASK-3003").input_example[0];
  verify(
    3003,
    (views) => {
      assert(views.length === 2);
      for (const key of ["thread", "run", "user"])
        assert(views[0][key] && views[0][key] === views[1][key]);
      return null;
    },
    ["thread", "run", "user"].map((k) => [session, { ...session, [k]: "other" }]),
  );
  verify(
    3004,
    ({ task, revision, step }) => {
      assert(task && step && Number.isSafeInteger(revision) && revision > 0);
      return JSON.stringify([task, revision, step]);
    },
    [
      { task: "t", step: "A", revision: 0 },
      { task: "t", revision: 1 },
    ],
  );
  verify(
    1001,
    ({ value }) => {
      assert(
        typeof value === "string" &&
          value.length >= 1 &&
          value.length <= 96 &&
          ![...value].some((x) => x.charCodeAt(0) < 32),
      );
      return value;
    },
    [{ value: "x".repeat(97) }, { value: "x\n" }, { value: "" }],
  );
  const select = ({ request }) => ({
    included: request.visible.filter((ref) => request.allowed.includes(ref)),
  });
  verify(1206, select, []);
  assert.deepEqual(select({ request: { allowed: [], visible: ["B"], token: "hidden" } }), {
    included: [],
  });
  checks["TASK-1206"]++;
  const fences = ({ saved, live }) =>
    ["generation", "grantEpoch", "planRevision", "fence"].every(
      (k) => saved[k] != null && saved[k] === live[k],
    );
  verify(1301, fences, []);
  for (const k of Object.keys(rows.get("TASK-1301").input_example.saved)) {
    const input = structuredClone(rows.get("TASK-1301").input_example);
    delete input.live[k];
    assert(!fences(input));
    checks["TASK-1301"]++;
  }
  verify(
    1302,
    ({ start, timeout, margin }) => {
      const end = Date.parse(start) + timeout + margin;
      assert(
        timeout > 0 &&
          margin >= 0 &&
          Number.isSafeInteger(end) &&
          Number.isFinite(new Date(end).getTime()),
      );
      return new Date(end).toISOString().replace(".000Z", "Z");
    },
    [-1, Number.MAX_SAFE_INTEGER].map((margin) => ({
      start: "2026-12-16T10:00:00Z",
      timeout: 1,
      margin,
    })),
  );
  verify(
    1402,
    ({ a, b }) => {
      for (const x of [a, b]) assert(/^[1-9]\d{0,18}$/.test(x) && BigInt(x) < 2n ** 63n);
      return Math.sign(Number(BigInt(a) - BigInt(b)));
    },
    ["01", "-1", "9223372036854775808"].map((a) => ({ a, b: "1" })),
  );
  const layout = ({ widths }) =>
    widths.map((n) => (n < 760 ? "single" : n < 1160 ? "drawer" : "wide"));
  verify(1805, layout, []);
  assert.deepEqual(layout({ widths: [1] }), ["single"]);
  checks["TASK-1805"]++;
  const cache = ({ scopes }) => {
    const keys = scopes.map((s) => JSON.stringify(s));
    return { uniqueKeys: new Set(keys).size, reconnectSame: keys[0] === keys[1] };
  };
  verify(1902, cache, []);
  const scope = rows.get("TASK-1902").input_example.scopes[0];
  for (let i = 0; i < scope.length; i++) {
    assert(!cache({ scopes: [scope, scope.with(i, "other")] }).reconnectSame);
    checks["TASK-1902"]++;
  }
  assert.deepEqual(new Set(Object.keys(checks)), seeds);
  return checks;
}
if (import.meta.main) console.log(JSON.stringify(probe()));
