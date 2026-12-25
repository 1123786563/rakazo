import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const read = (path) => readFileSync(new URL(path, import.meta.url), "utf8");
const db = "../../../packages/db/";
const scratch = fileURLToPath(new URL("../../../.tmp/sa-audit/phase2/contracts/", import.meta.url));

// 只模拟上游 TASK-0031 的候选键。两侧都有该模型，迁移差异不能新建它。
const batchKey = `
model GoalBatch {
  goalId  String @map("goal_id")
  batchId String @map("batch_id")

  @@id([goalId, batchId])
  @@map("goal_batches")
}
`;

export function validatePrisma() {
  mkdirSync(scratch, { recursive: true });
  const cwd = mkdtempSync(join(scratch, "prisma-"));
  const prisma = fileURLToPath(new URL(`${db}node_modules/.bin/prisma`, import.meta.url));
  function run(name, args, rejected) {
    const result = spawnSync(prisma, args, {
      cwd,
      encoding: "utf8",
      env: { PATH: process.env.PATH, CHECKPOINT_DISABLE: "1", NO_COLOR: "1" },
      timeout: 60000,
    });
    if (result.error) throw result.error;
    const log = result.stdout + result.stderr;
    writeFileSync(join(cwd, `${name}.log`), log);
    if (rejected) {
      assert.equal(result.status, 1, `${name}: ${log}`);
      assert.match(log, /P1012/);
      assert.match(log, rejected);
    } else {
      assert.equal(result.status, 0, `${name}: ${log}`);
    }
    return result.stdout;
  }

  const source = read(`${db}prisma/schema.prisma`);
  const shim = !/^model GoalBatch \{/m.test(source);
  const before = shim ? source + batchKey : source;
  const draft = read("plan.prisma");
  const after =
    before
      .replace("model Task {", "model Task {\n  agentPlans AgentPlan[]")
      .replace("model Run {", "model Run {\n  agentStep AgentStep?")
      .replace("model GoalBatch {", "model GoalBatch {\n  agentPlans AgentPlan[]") +
    "\n" +
    draft;

  function validate(name, model, rejected) {
    const file = `${name}.prisma`;
    writeFileSync(join(cwd, file), model);
    run(name, ["validate", "--schema", file], rejected);
  }
  validate("before", before);
  validate("after", after);
  const faults = [
    ["plan", / {2}agentPlans AgentPlan\[\]/, "", /missing an opposite relation field/],
    ["step", /childRunId\s+String\?/, "childRunId   Int?", /childRunId.*not matching the type/],
    ["dependency", /"(?:DependentStep|RequiredStep)",? */g, "", /Ambiguous relation detected/],
    ["evidence", / {2}evidence\s+AgentEvidence\[\]/, "", /missing an opposite relation field/],
  ];
  for (const [name, pattern, replacement, reason] of faults) {
    const mutant = after.replace(pattern, replacement).replaceAll("@relation()", "");
    assert.notEqual(mutant, after);
    validate(`bad-${name}`, mutant, reason);
  }
  validate("restored", after);
  // 此版本引擎需要 datasource。仅比较两个文件，避免加载产品环境。
  writeFileSync(
    join(cwd, "prisma.config.mjs"),
    'export default { datasource: { url: "postgresql://127.0.0.1:1/unused" } };',
  );
  run("migration", [
    "migrate",
    "diff",
    "--from-schema",
    "before.prisma",
    "--to-schema",
    "after.prisma",
    "--script",
    "--config",
    "prisma.config.mjs",
    "--output",
    "migration.sql",
  ]);
  const sql = readFileSync(join(cwd, "migration.sql"), "utf8");
  const tables = [...sql.matchAll(/CREATE TABLE "([^"]+)"/g)].map((m) => m[1]).sort();
  assert.deepEqual(tables, [
    "agent_evidence",
    "agent_plans",
    "agent_step_dependencies",
    "agent_steps",
  ]);
  for (const part of sql.replace(/^--.*$/gm, "").split(";")) {
    if (!part.trim()) continue;
    assert.match(
      part.trim(),
      /^(?:CREATE TABLE "agent_|CREATE (?:UNIQUE )?INDEX "agent_|ALTER TABLE "agent_\w+" ADD CONSTRAINT )/,
    );
  }
  const keys = sql.match(/FOREIGN KEY/g)?.length;
  assert.equal(keys, 7);
  for (const index of ["agent_plan_history", "agent_dependents", "agent_steps_child_run_id_key"]) {
    assert.ok(sql.includes(`INDEX "${index}"`), index);
  }
  const evidence = {
    prisma: JSON.parse(read(`${db}node_modules/prisma/package.json`)).version,
    batchKeyShim: shim,
    validated: ["before", "after", "restored"],
    rejectedP1012: faults.map(([name]) => name),
    created: tables,
    foreignKeys: keys,
  };
  return { sql, evidence };
}

if (import.meta.main) {
  const { evidence } = validatePrisma();
  console.log(JSON.stringify(evidence, null, 2));
}
