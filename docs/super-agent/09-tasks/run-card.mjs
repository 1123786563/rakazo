import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const dir = dirname(fileURLToPath(import.meta.url));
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
throw new Error("首轮卡只支持 --fixture 和 --describe。实际任务从 Always-on 台账领取。");
