import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { stripVTControlCharacters } from "node:util";

const dir = dirname(fileURLToPath(import.meta.url));
const cwd = resolve(dir, "../../..");
const data = JSON.parse(readFileSync(resolve(dir, "tasks.json"), "utf8"));
const task = data.tasks.find((item) => item.id === process.argv[2]);
assert(task, "请提供 tasks.json 中存在的 TASK 编号");
if (process.argv.includes("--fixture")) {
  const trial = task.sample ?? {
    given: JSON.parse(task.input),
    // biome-ignore lint/suspicious/noThenProperty: A serialized expectation string, never a callable.
    then: task.example,
  };
  console.log(
    JSON.stringify(
      {
        id: task.id,
        contract: task.contract,
        ...trial,
        negative: task.negative,
        requires: task.requires || null,
        production: "NOT_VERIFIED",
      },
      null,
      2,
    ),
  );
  process.exit(0);
}
const pg = task.commandKind === "postgres";
const spec = task.test;
assert(/^(apps|packages)\/[-\w./]+$/.test(spec) && !spec.includes(".."));
const args = {
  postgres: ["test:integration", "--spec=" + spec],
  vitest: ["exec", "vitest", "run", "--maxWorkers=2", spec],
  schema: ["--filter", "@rakazo/db", "exec", "prisma", "validate"],
  typecheck: ["--filter", "@rakazo/" + spec.split("/")[1], "check"],
}[task.commandKind];
assert(args);
const command = pg
  ? ["node", "docs/super-agent/07-experiments/postgres/shared.mjs", task.owner, "pnpm", ...args]
  : ["pnpm", ...args];
if (process.argv.includes("--describe")) {
  console.log(
    JSON.stringify({
      task: task.id,
      mode: task.mode,
      temporaryDatabase: pg,
      command,
      requires: task.requires,
    }),
  );
  process.exit(0);
}
assert(existsSync(resolve(cwd, spec)), "交付文件尚未实现，不能签收");
const env = {
  ...process.env,
  CI: "1",
  RAKAZO_ENV_FILE: "none",
  NO_COLOR: "1",
  VERIFY_PROVIDERS: "",
  CI_POSTGRES_URL: "",
  VERIFY_DATABASE: "",
  COPY_TEST_DATABASE: "",
};
for (const key of [
  "DATABASE_URL",
  "DATABASE_MIGRATION_URL",
  "RAKAZO_BOARD_POSTGRES_URL",
  "REALTIME_DATABASE_URL",
  "COPY_TEST_DATABASE",
  "VERIFY_DATABASE",
  "CI_POSTGRES_URL",
])
  delete env[key];
const result = spawnSync(command[0], command.slice(1), {
  cwd,
  env,
  encoding: "utf8",
  timeout: 1200000,
  maxBuffer: 32 * 1024 * 1024,
});
if (result.error) throw result.error;
const log = stripVTControlCharacters(result.stdout + "\n" + result.stderr)
  .replace(/postgres(ql)?:\/\/\S+/gi, "[已隐藏连接]")
  .replaceAll(cwd, ".");
const suite = pg || task.commandKind === "vitest";
if (task.mode === "red") {
  const next = data.tasks.filter(
    (item) => item.upstream === task.upstream && item.mode === "green",
  )[0];
  const named = log.includes("AO-" + task.upstream) && /AssertionError|expected .* to /i.test(log);
  const targetMissing =
    /Cannot find (?:module|package)|Failed to (?:load|resolve)/.test(log) &&
    next.writes.some(
      (f) => f !== spec && f.endsWith(".ts") && log.includes(f.split("/").pop().slice(0, -3)),
    );
  assert(
    result.status === 1 &&
      (named || targetMissing) &&
      !/ECONNREFUSED|permission denied|SyntaxError|PrismaClientInitializationError|transform failed/i.test(
        log,
      ),
    "预置卡只接受明确的预期缺口，已有实现应改跑原卡复核",
  );
  console.log("RED 仅确认预置缺口，产品行为尚未通过");
} else {
  if (result.status !== 0) console.error(log.slice(-3000));
  assert.equal(result.status, 0, "指定验证未通过");
  if (suite) {
    const counts = [...log.matchAll(/^\s*Tests\s+(\d+) passed \((\d+)\)\s*$/gm)];
    assert(
      counts.length === 1 &&
        counts[0][1] === counts[0][2] &&
        Number(counts[0][1]) >=
          (task.mode === "green" || (task.scope === "upstream" && task.mode === "test") ? 1 : 2),
      "须实际执行指定行为，禁止跳过",
    );
    assert(/^\s*Test Files\s+1 passed \(1\)\s*$/m.test(log));
    console.log("执行断言", counts[0][1]);
  }
  console.log("本地验证通过", task.id);
  if (task.requires) console.log("仍需独立验收", task.requires);
}
