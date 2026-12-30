import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, relative } from "node:path";
import { repo } from "./postgres.mjs";

const modules = [
  "packages/db/src/database/leases",
  "packages/db/src/database/row-security",
  "packages/db/src/runs/run-history-lease",
  "packages/db/src/history/history-retention",
  "packages/adapters/src/runs/lifecycle/run-effects",
  "packages/adapters/src/runs/lifecycle/run-drain",
  "packages/adapters/src/routines/routine-coalescing",
  "packages/adapters/src/runs/wakeups/run-wakeup",
  "packages/adapters/src/runs/wakeups/wakeup",
  "packages/adapters/src/runs/wakeups/job-reconciler",
  "packages/memory/src/commit",
  "packages/testkit/src/evals/suites/eval-memory",
  "packages/testkit/src/evals/suites/memory-long/eval-memory-long",
].map((x) => `${x}.postgres.test.ts`);

export function report(raw) {
  const files = raw.testResults
    .map((file) => {
      const outcomes = file.assertionResults.map((test) => test.status);
      const count = (s) => outcomes.filter((x) => x === s).length;
      return {
        path: relative(repo, file.name),
        status: file.status,
        passed: count("passed"),
        failed: count("failed"),
        pending: outcomes.filter((x) => !["passed", "failed"].includes(x)).length,
      };
    })
    .sort((a, b) => a.path.localeCompare(b.path));
  assert.deepEqual(files.map((f) => f.path).sort(), modules.toSorted());
  return {
    total: raw.numTotalTests,
    passed: raw.numPassedTests,
    failed: raw.numFailedTests,
    pending: raw.numPendingTests,
    files,
  };
}
export function runRegression(h) {
  const output = mkdtempSync(join(tmpdir(), "ao-tests-"));
  try {
    const path = join(output, "test.json");
    let error;
    try {
      h.cli(
        "vitest",
        [
          "run",
          "--no-file-parallelism",
          "--reporter=default",
          "--reporter=json",
          `--outputFile.json=${path}`,
          ...modules,
        ],
        {
          VERIFY_DATABASE: "1",
          MCP_ALLOW_PRIVATE_ENDPOINT: "true",
          RAKAZO_LIVE_MODEL_CATALOG: "off",
          DATABASE_URL: h.apiUrl,
          REALTIME_DATABASE_URL: h.apiUrl,
        },
      );
    } catch (cause) {
      if (!existsSync(path)) throw cause;
      error = cause;
    }
    const raw = JSON.parse(readFileSync(path, "utf8"));
    const results = report(raw);
    const failures = raw.testResults.flatMap((file) =>
      file.assertionResults
        .filter((test) => test.status === "failed")
        .map((test) => ({
          file: relative(repo, file.name),
          name: test.fullName,
        })),
    );
    if (error && !failures.length) throw error;
    return { results, failures };
  } finally {
    rmSync(output, { force: true, recursive: true });
  }
}

export function regression(h) {
  const { results, failures } = runRegression(h);
  assert.deepEqual(failures, []);
  assert.equal(results.passed, results.total);
  assert(results.files.every((f) => f.status === "passed" && f.passed > 0));
  return results;
}
