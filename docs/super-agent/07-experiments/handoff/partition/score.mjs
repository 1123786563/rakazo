import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { fromSources, partition } from "./assign.mjs";
import { cases, prompts } from "./cases.prompt.ts";

// This oracle is not sent to the model. In a real job, the bound artifact list must be known.
const targets = {
  original: "甲乙丙",
  reverse: "甲乙丙",
  renamed: "甲乙丙",
  precise: "甲丙",
  negative: "乙丙",
  one: "乙",
  change: "丙甲",
  english: "甲乙丙丁",
  subset: "甲丁乙",
  unnamed: null,
  missing: "甲丁",
  denied: "丙",
};
assert.deepEqual(Object.keys(targets), Object.keys(cases));
const folder = process.argv[2] ?? import.meta.dirname;
const read = (name) =>
  readFileSync(join(folder, `${name}.jsonl`), "utf8")
    .trim()
    .split("\n")
    .map((x) => JSON.parse(x));
const first = read("forward"),
  second = read("reverse");
assert.equal(first.length, Object.keys(cases).length * Object.keys(prompts).length);
assert.equal(second.length, first.length);
const ids = new Set();
const output = {
  requests: 2 * first.length,
  distinct: first.length,
  identical: 0,
  variants: {},
  verdicts: {},
};
for (const [i, row] of first.entries()) {
  const { key, id } = row;
  const again = second.at(-1 - i);
  assert(!row.reverse && again.reverse);
  const facts = cases[id];
  const system = prompts[key];
  assert(facts && system);
  const hash = createHash("sha256").update(JSON.stringify({ system, facts })).digest("hex");
  assert(!ids.has(hash));
  ids.add(hash);
  for (const s of [row, again]) {
    assert.equal(s.promptSha256, hash);
    assert.equal(s.key, key);
    assert.equal(s.id, id);
    assert.equal(s.role, "plan");
    assert.equal(s.slot, 0);
    assert.equal(s.finish, "stop");
    assert.equal(
      s.model.weights,
      "2a73c6c248601ab904e035548abd8e6abb65ea27dcb5f342fb0a8910eb44173f",
    );
    assert(s.input > 0 && s.output > 0 && s.finishMs >= s.start);
  }
  assert.deepEqual([row.text, row.input, row.output], [again.text, again.input, again.output]);
  output.identical++;
  const isList = key === "sources";
  output.variants[key] ??= {
    prompts: 0,
    input: 0,
    output: 0,
    positive: 0,
    parsed: 0,
    coverage: 0,
    multi: 0,
    twoGroups: isList ? null : 0,
    afterCode: 0,
    negative: 0,
    rejected: 0,
    unbound: 0,
  };
  const stats = output.variants[key];
  stats.prompts++;
  stats.input += row.input;
  stats.output += row.output;
  const names = targets[id];
  const allowed = Object.values(facts.files);
  const expected = names === null ? [] : [...names].map((n) => facts.files[n]);
  const bound = expected.length > 0 && expected.every((n) => typeof n === "string");
  output.verdicts[id] ??= {};
  const result = output.verdicts[id];
  if (names === null) stats.unbound++;
  else if (!bound) stats.negative++;
  else {
    stats.positive++;
    if (expected.length > 1) stats.multi++;
  }
  let value;
  try {
    value = JSON.parse(row.text);
  } catch {
    result[key] = "json";
    if (!bound && names !== null) stats.rejected++;
    continue;
  }
  if (bound) stats.parsed++;
  const proposal = isList
    ? value
    : {
        output: value.output,
        files: Array.isArray(value.groups) ? value.groups.flat() : undefined,
      };
  let groups;
  try {
    if (!isList) {
      assert.deepEqual(Object.keys(value).sort(), ["groups", "output"]);
      assert(
        Array.isArray(value.groups) && value.groups.every((g) => Array.isArray(g) && g.length),
      );
    }
    groups = fromSources(proposal, allowed, expected);
  } catch (error) {
    if (error.code !== "ERR_ASSERTION") throw error;
    if (!bound && names !== null) stats.rejected++;
    result[key] = names === null ? "unbound" : bound ? "coverageOrShape" : "blocked";
    continue;
  }
  assert(bound);
  stats.coverage++;
  const actual = isList ? groups : partition(value, expected);
  assert.equal(actual.length, Math.min(expected.length, 2));
  assert.deepEqual(actual.flat().sort(), expected.toSorted());
  if (expected.length > 1 && !isList && value.groups.length === 2 && actual === value.groups)
    stats.twoGroups++;
  stats.afterCode++;
  result[key] = isList ? "compiled" : value.groups === actual ? "asProposed" : "repartitioned";
}
let rejected = 0;
const files = ["A.json", "B.json", "C.json"];
const valid = { output: "report", files };
for (const args of [
  [{ ...valid, files: files.slice(0, -1) }, files, files],
  [{ ...valid, files: [...files, files[0]] }, files, files],
  [valid, files.slice(1), files],
  [valid, files, []],
  [valid, files, files, 0],
  [valid, files, files, 1.5],
  [valid, files, [files[0], files[0]]],
  [{ ...valid, output: "publish" }, files, files],
  [{ ...valid, allow: true }, files, files],
  [{ ...valid, files: [files] }, files, files],
  [{ ...valid, files: ["D.json"] }, files, ["D.json"]],
  [{ ...valid, files: ["D.json"] }, files, files],
]) {
  assert.throws(() => fromSources(...args), { code: "ERR_ASSERTION" });
  rejected++;
}
assert.deepEqual(fromSources(valid, files, files, 1), [files]);
assert.deepEqual(fromSources(valid, files, files), [[files[0], files[2]], [files[1]]]);
assert.deepEqual(
  fromSources(valid, files, files, 8),
  files.map((x) => [x]),
);
for (const s of Object.values(output.variants)) {
  assert.equal(s.negative, s.rejected);
  assert.equal(s.unbound, 1);
  assert.equal(s.positive, 9);
  assert.equal(s.multi, 8);
}
console.log(JSON.stringify({ ...output, rejectedMutations: rejected }, null, 2));
