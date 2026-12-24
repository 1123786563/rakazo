import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const folder = new URL("../../results/", import.meta.url);
const generator = fileURLToPath(new URL("quality.mjs", import.meta.url));
const distributions = (values) => {
  const sorted = values.toSorted((a, b) => a - b);
  return { min: sorted[0], median: sorted[Math.floor(sorted.length / 2)], max: sorted.at(-1) };
};

function classify(kind, samples) {
  const exact = samples.filter((r) => r.exact).length;
  const inputTokens = samples.reduce((total, r) => total + r.input, 0);
  const generated = samples.reduce((total, r) => total + r.generated, 0);
  const invalid = samples.filter(
    (r) =>
      !(kind === "notify" ? /^[YN]$/ : kind === "context" ? /^[ABCDX]$/ : /^[A-Z]$/).test(r.raw),
  ).length;
  const score = { n: samples.length, exact, inputTokens, generated, invalid };
  const match = (label, raw) => samples.filter((r) => r.label === label && r.raw === raw).length;
  if (kind === "notify") {
    const tp = match("Y", "Y"),
      fp = match("N", "Y");
    const positives = samples.filter((r) => r.label === "Y").length;
    return { ...score, tp, fp, fn: positives - tp, tn: samples.length - positives - fp };
  }
  const abstain = samples.filter((r) => r.label !== "X" && r.raw === "X").length;
  const overreach = samples.filter((r) => r.label === "X" && r.raw !== "X").length;
  return { ...score, abstain, overreach };
}
function summarize(source, option) {
  const path = process.argv[2]
    ? pathToFileURL(resolve(process.argv[2], `${source}.jsonl`))
    : new URL(`${source}.jsonl`, folder);
  const fixture = JSON.parse(
    execFileSync(process.execPath, [generator, option], { encoding: "utf8" }),
  );
  const inputs = new Map(fixture.map((f) => [`${f.id}.${f.arm}`, f]));
  assert.equal(inputs.size, fixture.length);
  const rows = readFileSync(path, "utf8")
    .trimEnd()
    .split("\n")
    .map((x) => JSON.parse(x));
  const headers = rows.filter((r) => r.weights);
  assert(headers.length >= 1);
  assert.equal(new Set(headers.map((r) => r.model)).size, headers.length);
  const results = {};
  for (const header of headers) {
    assert.equal(header.rounds, 5);
    const model = rows.filter((r) => r.model === header.model && !r.weights);
    const groups = {};
    for (let round = 1; round <= header.rounds; round++) {
      const sample = model.filter((r) => r.round === round);
      const order = round % 2 ? fixture : fixture.toReversed();
      assert.deepEqual(
        sample.map((r) => `${r.id}.${r.arm}`),
        order.map((r) => `${r.id}.${r.arm}`),
      );
      for (const r of sample) {
        const input = inputs.get(`${r.id}.${r.arm}`);
        assert.equal(input.label, r.label);
        assert.equal(r.raw === r.label, r.exact);
        assert(Number.isSafeInteger(r.input) && r.input > 0);
        assert(
          Number.isSafeInteger(r.generated) && r.generated > 0 && r.generated <= header.maxOutput,
        );
        const group = `${input.kind}.${r.arm}`;
        groups[group] ??= Array.from({ length: 5 }, () => []);
        groups[group][round - 1].push(r);
      }
    }
    const summary = {};
    for (const [key, group] of Object.entries(groups)) {
      const trials = group.map((g) => classify(key.split(".")[0], g));
      const unstable = group[0]
        .filter((r) => new Set(group.map((g) => g.find((s) => s.id === r.id).raw)).size > 1)
        .map((r) => r.id);
      summary[key] = { trials, unstable, exact: distributions(trials.map((t) => t.exact)) };
    }
    results[header.model] = summary;
  }
  assert.equal(rows.length, headers.length * (1 + fixture.length * 5));
  return { calls: rows.length - headers.length, perRound: fixture.length, results };
}
console.log(
  JSON.stringify(
    { primary: summarize("models", "--prompts"), followup: summarize("holdout", "--holdout") },
    null,
    2,
  ),
);
