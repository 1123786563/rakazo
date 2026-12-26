import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const read = (name) => readFileSync(new URL(name, import.meta.url), "utf8");
const labels = JSON.parse(read("labels.json"));
const rows = read("predictions.jsonl")
  .trim()
  .split("\n")
  .map((line) => JSON.parse(line));
const models = rows.filter((x) => x.weights);
assert.equal(models.length, 2);
const out = [];
for (const model of models) {
  for (const arm of ["free", "constrained"]) {
    const scores = [],
      mistakes = new Set();
    for (let trial = 1; trial <= 5; trial++) {
      const samples = rows.filter(
        (x) => x.model === model.model && x.trial === trial && x.arm === arm,
      );
      assert.deepEqual(samples.map((x) => x.id).sort(), Object.keys(labels).sort());
      assert(samples.every((x) => x.input > 0 && x.output > 0));
      for (const item of samples) if (item.value !== labels[item.id]) mistakes.add(item.id);
      scores.push(samples.filter((x) => x.value === labels[x.id]).length);
    }
    out.push({
      model: model.model,
      arm,
      scores,
      distinct: Object.keys(labels).length,
      mistakes: [...mistakes].sort(),
    });
  }
}
assert.equal(rows.length, models.length * (1 + 2 * 5 * Object.keys(labels).length));
console.log(JSON.stringify(out, null, 2));
