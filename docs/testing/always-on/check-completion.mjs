// Use the same disposable Postgres instance and migrations as the Always-on lab.
import assert from "node:assert/strict";
import { EventEmitter, once } from "node:events";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { join } from "node:path";
import { backup } from "../../super-agent/always-on/lab/engine.mjs";
import { isolated, runOnce } from "../../super-agent/always-on/lab/postgres.mjs";

const adapters = createRequire(new URL("../../../packages/adapters/package.json", import.meta.url));
const legacy = adapters("graphile-worker").runOnce;
assert.ok(!Object.hasOwn(process.env, "CI_POSTGRES_URL"), "Remove CI_POSTGRES_URL for this probe");
mkdirSync(".tmp", { recursive: true });
const out = mkdtempSync(".tmp/goal-completion-");
console.log("Results in", out);
// Observe the completion DELETE waiting for this test's row lock, on a separate connection.
// Reading pg_stat_activity inside the blocking transaction can reuse an old snapshot.
async function waitForBlockedWrite(pool, pid) {
  const deadline = Date.now() + 10000;
  do {
    const result = await pool.query(
      "SELECT EXISTS(SELECT 1 FROM pg_stat_activity WHERE datname=current_database() AND $1::int=ANY(pg_blocking_pids(pid))) AS blocked",
      [pid],
    );
    if (result.rows[0].blocked) return;
  } while (Date.now() < deadline);
  throw new Error("The completion write never waited for the controlled lock");
}

async function trial({ pool, url }, source, variant, iteration) {
  const task = `goal.locktest.${source}.${variant}.${iteration}`;
  const job = { id: "synthetic", run: `probe-${iteration}`, fence: 1 };
  const count = async () =>
    Number(
      (
        await pool.query("SELECT count(*) FROM graphile_worker.jobs WHERE task_identifier=$1", [
          task,
        ])
      ).rows[0].count,
    );
  await backup(pool, task, job, true);
  const guard = await pool.connect();
  const observed = [];
  const events = new EventEmitter();
  const stopped = once(events, "worker:stop", { signal: AbortSignal.timeout(20000) });
  const handle = async (payload) => {
    observed.push(payload.fence);
    await backup(pool, task, job);
    assert.equal(await count(), 2);
    // Lock only the claimed job, never the successor that must survive.
    const held = await guard.query(
      `SELECT id FROM graphile_worker._private_jobs WHERE id IN
        (SELECT id FROM graphile_worker.jobs WHERE task_identifier=$1 AND locked_at IS NOT NULL)
        FOR UPDATE`,
      [task],
    );
    assert.equal(held.rowCount, 1);
  };
  const worker = variant === "default" ? legacy : runOnce;
  const connection = source === "pgPool" ? { pgPool: pool } : { connectionString: url };
  let returned = false;
  let early, seen;
  try {
    await guard.query("BEGIN");
    const finished = worker({ ...connection, events, taskList: { [task]: handle } }).then(() => {
      returned = true;
      return count();
    });
    try {
      await stopped;
      await waitForBlockedWrite(pool, guard.processID);
      assert.deepEqual(observed, [job.fence]);
      assert.equal(await count(), 2);
      early = returned;
      if (early) await finished;
    } finally {
      await guard.query("COMMIT");
      seen = await finished;
    }
    if (variant === "host") {
      assert.equal(early, false);
      assert.equal(seen, 1);
    }
    return {
      source,
      variant,
      iteration,
      invocations: observed.length,
      returnedBeforeCommit: early,
      seen,
    };
  } finally {
    guard.release();
    await pool.query("SELECT graphile_worker.remove_job($1)", [`${task}:${job.run}:1`]);
  }
}

await isolated(async (db) => {
  writeFileSync(join(out, "environment.json"), JSON.stringify(db.environment, null, 2) + "\n");
  const rows = [];
  for (const source of ["connectionString", "pgPool"]) {
    for (let i = 1; i <= 3; i++) {
      for (const variant of i % 2 ? ["default", "host"] : ["host", "default"]) {
        rows.push(await trial(db, source, variant, i));
      }
    }
  }
  writeFileSync(join(out, "result.json"), `${JSON.stringify(rows, null, 2)}\n`);
  assert.ok(
    rows.some((row) => row.variant === "default" && row.returnedBeforeCommit && row.seen === 2),
    "Control did not reproduce the stale read",
  );
});
