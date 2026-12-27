import assert from "node:assert/strict";
import { resolve } from "node:path";

export const integrationEntry = "packages/testkit/src/cli/harness.ts";

export function countReportedTests(report, cwd, expectedSuite) {
  assert(report.success === true, "测试报告未通过");
  assert.equal(report.testResults.length, 1, "测试报告必须只包含指定套件");
  const [suite] = report.testResults;
  assert.equal(resolve(cwd, suite.name), resolve(cwd, expectedSuite), "缺少指定测试套件");
  assert.equal(suite.status, "passed", "指定测试套件未通过");
  const tests = suite.assertionResults;
  const names = tests.map(({ fullName, status }) => {
    assert.equal(status, "passed", "存在未通过或未运行用例");
    assert(typeof fullName === "string" && fullName.length > 0, "缺少用例名称");
    return fullName;
  });
  assert.equal(new Set(names).size, names.length, "存在重复用例");
  assert.equal(report.numTotalTests, names.length, "测试报告总数不符");
  assert.equal(report.numPassedTests, names.length, "测试报告通过数不符");
  return names.length;
}

export function executionContext(run, head) {
  if (run?.execution)
    return { head: head ?? run.execution.head, suites: new Set(), reports: new Set() };
}

export function validateExecution(card, run, { head, suites, reports }) {
  const execution = run.execution;
  assert(execution && /^[a-f0-9]{40}$/.test(execution.head), "缺少测试提交");
  if (head) assert.equal(execution.head, head, "测试提交与验收提交不符");
  assert.equal(execution.suite, card.test, "测试套件与验收范围不符");
  assert(/^[a-f0-9]{64}$/.test(execution.report), "缺少测试报告摘要");
  if (execution.launch !== undefined) {
    const { boardHead, harnessHash, argv } = execution.launch;
    assert(card.pg && /^[a-f0-9]{40}$/.test(boardHead), "共享看板提交不符");
    assert(/^[a-f0-9]{64}$/.test(harnessHash), "缺少共享入口摘要");
    assert.deepEqual(
      argv,
      [
        "pnpm",
        "exec",
        "tsx",
        "$BOARD_ROOT/" + integrationEntry,
        "--integration",
        "--spec=" + card.test,
      ],
      "共享看板启动参数与套件不符",
    );
  }
  assert(!suites.has(execution.suite) && !reports.has(execution.report), "测试证据重复");
  suites.add(execution.suite);
  reports.add(execution.report);
}
