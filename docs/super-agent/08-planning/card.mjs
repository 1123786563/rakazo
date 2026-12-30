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
const args = process.argv.slice(3);
const describing = args.includes("--fixture") || args.includes("--describe");
const actor = args.find((s) => s.startsWith("--actor="))?.slice(8);
if (pg && actor !== undefined) assert(/^[A-J]$/.test(actor), "请使用审核简报给出的 pgOwner");
const first = data.splits[task.id];
if (first) {
  assert(!task.upstream && !pg && first.allowed_files.includes(first.test_path));
  assert(task.allowed_files.includes(first.test_path) && first.test_path !== test);
  assert(/^(packages|apps)\/[\w/-]+\.test\.tsx?$/.test(first.test_path));
}
const unit = (path) => ["pnpm", "exec", "vitest", "run", "--maxWorkers=2", path];
const cmd = task.upstream
  ? null
  : pg
    ? [
        "node",
        "docs/super-agent/always-on/plan/agents/pg.mjs",
        actor ?? null,
        "run",
        "pnpm",
        "test:integration",
        "--spec=" + test,
      ]
    : unit(test);
const firstCmd = first ? unit(first.test_path) : null;
if (describing) {
  const { id, input_contract, input_example, expected_result, exceptions, preconditions } = task;
  console.log(
    JSON.stringify(
      {
        id,
        owner: task.owner,
        reviewer: task.reviewer,
        review_slot: task.review_slot,
        pg_pool: pg && !task.upstream ? "always-on" : null,
        scope: task.scope,
        reviewCmd: cmd,
        firstCmd,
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
assert(!task.upstream, "只读映射，禁止重复执行 Always-on 任务");
if (pg) assert(actor, "须提供领取人或 review-brief 指定的 pgOwner");
assert(existsSync(resolve(root, test)), "预期的交付测试尚不存在，不可签收");
if (first) assert(existsSync(resolve(root, first.test_path)), "缺少第一段测试，不可签收");
const env = { ...process.env, CI: "1", RAKAZO_ENV_FILE: "none", NO_COLOR: "1" };
for (const k of Object.keys(env))
  if (
    /^(?:CI_POSTGRES|DATABASE_|REALTIME_DATABASE|VERIFY_|PG(?:HOST|PORT|USER|DATABASE|SERVICE|PASSWORD))/.test(
      k,
    )
  )
    delete env[k];
for (const command of [firstCmd, cmd].filter(Boolean)) {
  const result = spawnSync(command[0], command.slice(1), {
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
  if (result.status !== 0) console.error(log.slice(-1800));
  assert.equal(result.status, 0, "指定测试未通过");
  const matches = [...log.matchAll(/^\s*Tests\s+(\d+) passed \((\d+)\)\s*$/gm)];
  assert.equal(matches.length, 1);
  assert(matches[0][1] === matches[0][2] && Number(matches[0][1]) >= 2);
  assert(/^\s*Test Files\s+1 passed \(1\)\s*$/m.test(log));
}
console.log(task.id, "本地检查通过。集成签收仍需独立证据。");
