import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { join } from "node:path";
import { performance } from "node:perf_hooks";
import { setTimeout as delay } from "node:timers/promises";
import { root } from "../plan.mjs";
import { validateDatabase } from "./pg.mjs";

// Run only inside the wrapper. A failed probe must not leave the table locked.
const url = validateDatabase(process.env.RAKAZO_BOARD_POSTGRES_URL, "LockProbe");
const { Client } = createRequire(join(root, "packages/db/package.json"))("pg");
const config = { connectionString: url, statement_timeout: 110000 };
const holder = new Client(config);
const writer = new Client(config);
const fatal = [];
// The driver may also report a socket close after the server's SQLSTATE.
holder.on("error", (e) => {
  if (e.code || fatal.length === 0) fatal.push(e.code);
});
try {
  await holder.connect();
  await writer.connect();
  const settings = (
    await writer.query(`select current_setting('server_version') as version,
    current_setting('lock_timeout') as lock, current_setting('idle_in_transaction_session_timeout') as idle`)
  ).rows[0];
  assert.deepEqual([settings.lock, settings.idle], ["45s", "90s"]);
  await writer.query("create table probe(n int); insert into probe values(0)");
  const hold = () => holder.query("begin; update probe set n=n+1");
  const write = () => writer.query("update probe set n=n+1 returning n");
  // A control with no timeout stays blocked until rollback.
  await hold();
  await writer.query("set lock_timeout = 0");
  const pending = write();
  await delay(300);
  const blocked = (
    await holder.query("select pg_backend_pid() = any(pg_blocking_pids($1)) as held", [
      writer.processID,
    ])
  ).rows[0].held;
  await holder.query("rollback");
  assert(blocked);
  assert.equal((await pending).rows[0].n, 1);
  await writer.query("reset lock_timeout");
  const before = performance.now();
  await hold();
  const refused = await write().then(
    () => null,
    (error) => error.code,
  );
  const waited = Math.round(performance.now() - before);
  assert.equal(refused, "55P03");
  await writer.query("set lock_timeout = 0");
  assert.equal((await write()).rows[0].n, 2);
  assert.deepEqual(fatal, ["25P03"]);
  console.log(
    JSON.stringify(
      {
        node: process.versions.node,
        settings,
        controlBlocked: blocked,
        lockError: refused,
        lockMs: waited,
        idleError: fatal[0],
        recoveredMs: Math.round(performance.now() - before),
        committed: 2,
        rolledBack: 2,
      },
      null,
      2,
    ),
  );
} finally {
  await holder.end();
  await writer.end();
}
