import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";

const read = (name) => readFileSync(new URL(name, import.meta.url), "utf8");
const raw = read("AXLAB27.md.txt");
const digest = createHash("sha256").update(raw).digest("hex");
assert.equal(digest, "1c310634f71481044fa07974cfeef1175c550703736685af8451bfdb8dd67e9c");
const records = ["A", "B", "C"].map((key) => {
  const [, who, date, change] = read(key + ".txt")
    .trim()
    .split(" ");
  const row = raw.split("\n").find((x) => x.startsWith("| " + date + " |"));
  assert.ok(row && [who, change, key + ".txt"].every((x) => row.includes(x)));
  return { key, date };
});
const days = records
  .slice(1)
  .map(({ date }, i) => (Date.parse(date) - Date.parse(records[i].date)) / 86400000);
const claimed = Number(raw.match(/间隔均为 (\d+) 天/)[1]);
const violations = days.flatMap((actual, i) =>
  actual === claimed ? [] : [records[i].key + "-" + records[i + 1].key],
);
assert.deepEqual(days, [7, 8]);
assert.deepEqual(violations, ["B-C"]);
console.log(
  JSON.stringify(
    {
      digest,
      bytes: Buffer.byteLength(raw),
      records,
      days,
      claimed,
      violations,
      verdict: "needs_correction",
    },
    null,
    2,
  ),
);
