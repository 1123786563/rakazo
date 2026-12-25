import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import { basename, join } from "node:path";

const [folder, out] = process.argv.slice(2);
const group = JSON.parse(readFileSync(join(folder, "upstream.json"), "utf8"));
assert.equal(group.numFailedTests, 0);
assert.equal(group.numPendingTests, 0);
assert.equal(group.numPassedTests, 294);
const hash = (f) => createHash("sha256").update(readFileSync(f)).digest("hex");
const files = group.testResults
  .map((row) => ({
    file: basename(row.name),
    sha256: hash(row.name),
    tests: row.assertionResults.map((t) => ({ name: t.fullName, status: t.status })),
  }))
  .sort((a, b) => a.file.localeCompare(b.file, "en"));
assert.equal(files.length, 15);
const source = join(folder, "src/packages/durable");
const refs = [
  "README.md",
  "src/harness/harness.ts",
  "src/harness/submissions.ts",
  "src/harness/generation.ts",
  "src/harness/tool.ts",
  "src/harness/scheduler.ts",
  "src/harness/task-graph.ts",
  "src/harness/parks.ts",
  "src/harness/run-ends.ts",
  "src/session/session.ts",
  "src/session/writer.ts",
  "src/codemode/codemode.ts",
  "src/codemode/deadline.ts",
  "src/storage/sqlite/node.ts",
  "src/storage/store/storage.ts",
];
writeFileSync(
  join(out, "upstream.json"),
  `${JSON.stringify(
    {
      tag: "v1.11.0",
      archive: hash(join(folder, "pi.tgz")),
      runner: "vitest@4.1.12",
      node: process.version,
      sources: Object.fromEntries(refs.map((f) => [f, hash(join(source, f))])),
      files,
    },
    null,
    2,
  )}\n`,
  { flag: "wx" },
);
