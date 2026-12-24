import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, relative } from "node:path";
import { fileURLToPath } from "node:url";

const repo = fileURLToPath(new URL("../../../../", import.meta.url));
const expected = JSON.parse(readFileSync(new URL("../results/unit.json", import.meta.url), "utf8"));
const directory = mkdtempSync(join(tmpdir(), "ao-unit-"));
try {
  const path = join(directory, "report.json");
  const files = Object.keys(expected.files);
  assert(
    files.every(
      (f) => /^(packages|apps)\/[a-zA-Z0-9_./-]+\.test\.tsx?$/.test(f) && !f.includes(".."),
    ),
  );
  execFileSync(
    join(repo, "node_modules/.bin/vitest"),
    ["run", "--no-cache", "--maxWorkers", "2", "--reporter=json", `--outputFile=${path}`, ...files],
    {
      cwd: repo,
      env: { PATH: process.env.PATH, HOME: directory, TMPDIR: directory, CI: "1" },
      stdio: ["ignore", "ignore", "inherit"],
      timeout: 300000,
    },
  );
  const report = JSON.parse(readFileSync(path, "utf8"));
  assert.equal(report.numFailedTests + report.numPendingTests + report.numTodoTests, 0);
  const counts = {};
  for (const file of report.testResults) {
    assert.equal(file.status, "passed");
    assert(file.assertionResults.every((x) => x.status === "passed"));
    counts[relative(repo, file.name)] = file.assertionResults.length;
  }
  assert.deepEqual(counts, expected.files);
  assert.equal(report.numPassedTests, expected.passed);
  const version = JSON.parse(
    readFileSync(join(repo, "node_modules/vitest/package.json"), "utf8"),
  ).version;
  console.log(
    JSON.stringify(
      {
        node: process.version,
        vitest: version,
        passed: report.numPassedTests,
        failed: report.numFailedTests,
        pending: report.numPendingTests,
        files: Object.fromEntries(Object.entries(counts).sort()),
      },
      null,
      2,
    ),
  );
} finally {
  rmSync(directory, { recursive: true, force: true });
}
