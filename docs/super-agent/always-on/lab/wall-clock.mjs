import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync } from "node:fs";
import { join, relative } from "node:path";
import { deliver, execute } from "./engine.mjs";
import { isolated, repo, run } from "./postgres.mjs";
import { interrupt, state } from "./recovery.mjs";
import { install } from "./role.mjs";
import { goal, one, seed } from "./seed.mjs";

async function observe(h) {
  const actor = await seed(h.pool);
  const trials = new Map();
  const { origin } = await one(h.pool, "SELECT clock_timestamp()::text AS origin");
  const elapsed = async () =>
    (
      await one(
        h.pool,
        "SELECT floor(extract(epoch FROM clock_timestamp()-$1::timestamptz)*1000)::int AS ms",
        [origin],
      )
    ).ms;
  for (let round = 1; round <= 5; round++) {
    for (const point of ["accepted", "progress", "closed"]) {
      for (const arm of round % 2 ? ["A", "B"] : ["B", "A"]) {
        const id = await goal(h.pool, actor);
        const startMs = await elapsed();
        const signal = await interrupt(h.url, id, arm, point);
        const before = await state(h.pool, id);
        const rows = await h.pool.query(
          `SELECT j.task_identifier AS task, floor(extract(epoch FROM j.run_at-$2::timestamptz)*1000)::int AS due,
           floor(extract(epoch FROM r."leaseExpiresAt"-$2::timestamptz)*1000)::int AS expiry
           FROM graphile_worker.jobs j JOIN ao.batches b ON j.key LIKE 'goal.%:'||b.batch_id||':%'
           JOIN runs r ON r.id=b.run_id WHERE b.goal_id=$1`,
          [id, origin],
        );
        const armed = arm === "B" || point === "progress";
        assert.equal(rows.rowCount, Number(armed));
        const backup = rows.rows[0] ?? null;
        if (backup) assert(backup.due - startMs >= 330000);
        if (point === "progress")
          assert(backup.expiry - startMs >= 300000 && backup.expiry < backup.due);
        trials.set(id, { round, point, arm, signal, startMs, before, backup, invocations: [] });
      }
    }
  }
  const waiting = new Set([...trials].filter(([, t]) => t.backup).map(([id]) => id));
  const done = Promise.withResolvers();
  function handle(task, perform) {
    return async (job) => {
      try {
        const t = trials.get(job.id);
        const fired = await elapsed();
        assert(waiting.has(job.id));
        assert.equal(t.backup.task, task);
        assert(fired >= t.backup.due);
        const changed = await perform(h.pool, job);
        assert(changed);
        t.invocations.push({ task, fired, finished: await elapsed() });
        waiting.delete(job.id);
        if (!waiting.size) done.resolve();
      } catch (error) {
        done.reject(error);
        throw error;
      }
    };
  }
  const startedMs = await elapsed();
  assert(startedMs < 300000);
  const runner = await run({
    connectionString: h.url,
    concurrency: 2,
    noHandleSignals: true,
    taskList: {
      "goal.recover": handle("goal.recover", execute),
      "goal.deliver": handle("goal.deliver", deliver),
    },
  });
  const timeout = setTimeout(
    () => done.reject(Error(`Timed out with ${waiting.size} recoveries pending`)),
    420000,
  );
  try {
    await done.promise;
  } finally {
    clearTimeout(timeout);
    await runner.stop();
  }
  for (const [id, t] of trials) {
    t.after = await state(h.pool, id);
    assert.equal(t.after.accepted, Number(Boolean(t.backup)));
    assert.equal(t.after.backups, 0);
    assert.equal(t.invocations.length, Number(Boolean(t.backup)));
    if (t.point === "progress") assert.equal(t.after.fence, 2);
    if (t.arm === "B") {
      for (const key of ["received", "applied", "observations", "accepted", "messages", "terminal"])
        assert.equal(t.after[key], 1);
    } else if (t.point === "progress") assert.equal(t.after.observations, 2);
  }
  return {
    environment: h.environment,
    startedMs,
    finishedMs: await elapsed(),
    trials: [...trials.values()],
  };
}

const result = await isolated(async (h) => observe(await install(h)));
const dir = mkdtempSync(join(repo, ".tmp", "always-on-wall-"));
writeFileSync(join(dir, "wall-clock.json"), `${JSON.stringify(result, null, 2)}\n`);
console.error("Passed", relative(repo, dir));
