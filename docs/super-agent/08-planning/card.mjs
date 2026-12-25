import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { stripVTControlCharacters } from "node:util";

const root = resolve(import.meta.dirname, "../../..");
const data = JSON.parse(readFileSync(new URL("backlog.json", import.meta.url)));
const task = data.tasks.find((x) => x.id === process.argv[2]);
assert(task, "请使用计划中存在的 TASK 编号");
assert(
  task.reviewer === task.owner && task.review_slot === `R-${task.id}`,
  "复核责任或审核编号不符",
);
const test = task.test_path;
assert(
  /^(packages|apps)\/[A-Za-z0-9./_()[\]-]+$/.test(test) &&
    !test.includes("..") &&
    task.allowed_files.includes(test),
);
const pg = test.endsWith(".postgres.test.ts");
const role = process.argv.includes("--review") ? "review" : "code";
assert(task.pg_pool === (Number(task.owner.slice(1)) <= 5 ? "PG1" : "PG2"));
function command(who) {
  if (pg)
    return ["node", "docs/super-agent/08-planning/agents/integration.mjs", task.owner, who, test];
  if (task.original) {
    const old = JSON.parse(
      readFileSync(new URL("../09-tasks/tasks.json", import.meta.url)),
    ).tasks.find((t) => t.id === task.id);
    assert(old && old.test === test && old.commandKind !== "postgres");
    return ["node", "docs/super-agent/09-tasks/run-card.mjs", task.id];
  }
  return ["pnpm", "exec", "vitest", "run", "--maxWorkers=2", test];
}
const cmd = command(role);
if (process.argv.includes("--fixture") || process.argv.includes("--describe")) {
  const { id, input_contract, input_example, expected_result, exceptions, preconditions } = task;
  console.log(
    JSON.stringify(
      {
        id,
        owner: task.owner,
        reviewer: task.reviewer,
        review_slot: task.review_slot,
        pg_pool: task.pg_pool,
        reviewCmd: command("review"),
        input_contract,
        input_example,
        expected_result,
        exceptions,
        preconditions,
        cmd,
        production: "NOT_VERIFIED",
      },
      null,
      2,
    ),
  );
  process.exit(0);
}
assert(existsSync(resolve(root, test)), "预期的交付测试尚不存在，不可签收");
const env = { ...process.env, CI: "1", RAKAZO_ENV_FILE: "none", NO_COLOR: "1" };
for (const k of Object.keys(env))
  if (
    /^(?:CI_POSTGRES|DATABASE_|REALTIME_DATABASE|VERIFY_|PG(?:HOST|PORT|USER|DATABASE|SERVICE|PASSWORD))/.test(
      k,
    )
  )
    delete env[k];
const result = spawnSync(cmd[0], cmd.slice(1), {
  env,
  cwd: root,
  encoding: "utf8",
  timeout: 1200000,
  maxBuffer: 32000000,
});
if (result.error) throw result.error;
const log = stripVTControlCharacters(`${result.stdout}\n${result.stderr}`)
  .replace(/postgres(ql)?:\/\/\S+/gi, "[连接已隐藏]")
  .replaceAll(root, ".");
if (pg && task.mode === "red") {
  const next = data.tasks.find((t) => t.upstream === task.upstream && t.mode === "green");
  const named = log.includes(`AO-${task.upstream}`) && /AssertionError|expected .* to /i.test(log);
  const missing =
    /Cannot find (?:module|package)|Failed to (?:load|resolve)/.test(log) &&
    next?.allowed_files.some(
      (f) => f !== test && f.endsWith(".ts") && log.includes(f.split("/").pop().slice(0, -3)),
    );
  assert(
    result.status === 1 &&
      (named || missing) &&
      !/ECONNREFUSED|permission denied|SyntaxError|PrismaClientInitializationError|transform failed/i.test(
        log,
      ),
    "仅接受明确命中的预期缺口",
  );
  console.log("RED 仅检查预期缺口，不能作为行为已实现的证据");
  process.exit(0);
}
if (result.status !== 0) console.error(log.slice(-1800));
assert.equal(result.status, 0, "指定测试未通过");
if (pg || !task.original) {
  const matches = [...log.matchAll(/^\s*Tests\s+(\d+) passed \((\d+)\)\s*$/gm)];
  assert.equal(matches.length, 1);
  assert(
    matches[0][1] === matches[0][2] &&
      Number(matches[0][1]) >=
        (task.mode === "green" || (task.scope === "upstream" && task.mode === "test") ? 1 : 2),
  );
  assert(/^\s*Test Files\s+1 passed \(1\)\s*$/m.test(log));
}
console.log(task.id, "本地检查通过。集成签收仍需独立证据。");
