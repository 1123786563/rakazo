import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { once } from "node:events";
import { fileURLToPath } from "node:url";
import { isolated, status } from "../../08-planning/agents/pg.mjs";

if (process.argv[2] === "--child") {
  await isolated("D09", "review", async () => {
    process.send("ready");
    await once(process, "message");
  });
} else {
  const cli = fileURLToPath(new URL("../../08-planning/agents/pg.mjs", import.meta.url));
  const recover = () =>
    JSON.parse(
      execFileSync(process.execPath, [cli, "recover", "D09"], { encoding: "utf8", timeout: 45000 }),
    );
  const before = status()[1];
  assert.equal(before.databases + before.roles, 0, "run the crash drill in an idle lab");
  const child = spawn(process.execPath, [fileURLToPath(import.meta.url), "--child"], {
    stdio: ["ignore", "ignore", "inherit", "ipc"],
  });
  const ended = once(child, "exit");
  const deadline = AbortSignal.timeout(45000);
  let active, first, second;
  try {
    const [message] = await once(child, "message", { signal: deadline });
    assert.equal(message, "ready");
    active = recover();
    assert.equal(active.removed, 0);
    assert.equal(active.active, 1);
  } finally {
    child.kill("SIGKILL");
    const [, signal] = await ended;
    first = recover();
    second = recover();
    assert.equal(signal, "SIGKILL");
  }
  assert.equal(first.removed, 1);
  assert.equal(second.removed, 0);
  const after = status()[1];
  assert.deepEqual(before, after);
  console.log(
    JSON.stringify(
      {
        pool: after.key,
        signal: "SIGKILL",
        whileRunning: active,
        afterExit: first,
        replay: second,
        remaining: { databases: after.databases, roles: after.roles },
      },
      null,
      2,
    ),
  );
}
