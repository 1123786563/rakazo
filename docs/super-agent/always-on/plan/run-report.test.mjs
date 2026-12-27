import assert from "node:assert/strict";
import { test } from "node:test";
import { validateRun } from "./ledger.mjs";
import { countReportedTests } from "./run-report.mjs";

test("uses the actual suite and rejects skipped and duplicate tests", () => {
  const assertionResults = ["positive", "negative"].map((fullName) => ({
    fullName,
    status: "passed",
  }));
  const suite = { name: "/repo/goal.test.ts", status: "passed", assertionResults };
  const report = { success: true, numPassedTests: 2, numTotalTests: 2, testResults: [suite] };
  assert.equal(countReportedTests(report, "/repo", "goal.test.ts"), 2);
  assert.throws(() => countReportedTests(report, "/repo", "other.test.ts"), /缺少指定/);
  assert.throws(
    () => countReportedTests({ ...report, testResults: [suite, suite] }, "/repo", "goal.test.ts"),
    /只包含指定套件/,
  );
  assertionResults[1].status = "skipped";
  assert.throws(() => countReportedTests(report, "/repo", "goal.test.ts"), /未运行/);
  assertionResults[1] = { ...assertionResults[0] };
  assert.throws(() => countReportedTests(report, "/repo", "goal.test.ts"), /重复用例/);
});

test("binds first-hand execution evidence to the head and all required suites", () => {
  const head = "a".repeat(40);
  const card = { test: "main.test.ts", command: "main" };
  const companion = { test: "companion.test.ts", command: "companion" };
  const plan = { ...card, companionSuites: [companion] };
  const run = (suite, report) => ({
    command: suite.command,
    passed: 2,
    skipped: 0,
    exit: 0,
    files: "c".repeat(64),
    output: "d".repeat(64),
    execution: { head, suite: suite.test, report },
  });
  const evidence = { ...run(card, "e".repeat(64)), companions: [run(companion, "f".repeat(64))] };
  assert.doesNotThrow(() => validateRun(plan, evidence, head));
  assert.throws(() => validateRun(plan, evidence, "b".repeat(40)), /测试提交/);
  assert.throws(() => validateRun(plan, { ...evidence, exit: 1 }, head), /失败/);
  assert.throws(() => validateRun(plan, { ...evidence, companions: [] }, head), /数量/);
  evidence.companions[0].execution.report = evidence.execution.report;
  assert.throws(() => validateRun(plan, evidence, head), /重复/);
});
