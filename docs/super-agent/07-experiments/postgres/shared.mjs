import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const [actor, command, ...args] = process.argv.slice(2);
assert(/^[A-J]$/.test(actor) && command, "指定开发线和校验命令");
const container = "rakazo-always-on-pg";
const check = spawnSync(
  "docker",
  [
    "inspect",
    "--format",
    '{{.State.Running}} {{json (index .NetworkSettings.Ports "5432/tcp")}}',
    container,
  ],
  { encoding: "utf8", timeout: 10000 },
);
assert.equal(check.status, 0, "本机共享开发实例不可用，不新建容器");
assert(check.stdout.startsWith("true "), "共享开发实例未运行，不重启容器");
assert.deepEqual(JSON.parse(check.stdout.slice(5)), [{ HostIp: "127.0.0.1", HostPort: "5541" }]);
const pg = fileURLToPath(new URL("../../always-on/plan/agents/pg.mjs", import.meta.url));
const run = spawnSync(process.execPath, [pg, actor, "run", command, ...args], { stdio: "inherit" });
if (run.error) throw run.error;
process.exitCode = run.status ?? 1;
