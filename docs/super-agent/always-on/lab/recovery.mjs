import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { fileURLToPath } from "node:url";
import { backup, deliver, execute, receive } from "./engine.mjs";
import { runOnce } from "./postgres.mjs";
import { goal, one, seed } from "./seed.mjs";

export async function interrupt(url, id, arm, point) {
  const p = spawn(process.execPath, [fileURLToPath(new URL("crash.mjs", import.meta.url))], {
    stdio: ["pipe", "ignore", "pipe"],
    env: { PATH: process.env.PATH, TZ: "UTC" },
    timeout: 30000,
  });
  let error = "";
  p.stderr.on("data", (x) => {
    error += x.toString();
  });
  const exited = once(p, "close");
  p.stdin.end(JSON.stringify({ url, id, arm, point }));
  const [status, signal] = await exited;
  if (signal !== "SIGKILL" || status !== null || error)
    throw Error(`Fault injection failed ${point} ${error.replaceAll(url, "[lab]").slice(0, 500)}`);
  return signal;
}
export async function state(pool, id) {
  return one(
    pool,
    `SELECT g.phase,g.checkpoint_version::int AS checkpoint,
     (SELECT count(*)::int FROM ao.inbox i WHERE i.goal_id=g.id) AS received,
     (SELECT count(*)::int FROM ao.inbox i WHERE i.goal_id=g.id AND i.state='applied') AS applied,
     (SELECT count(*)::int FROM ao.journal i WHERE i.goal_id=g.id AND i.disposition='observed') AS observations,
     (SELECT count(*)::int FROM ao.outbox i WHERE i.goal_id=g.id) AS messages,
     (SELECT count(*)::int FROM ao.outbox i WHERE i.goal_id=g.id AND i.state='accepted') AS accepted,
     (SELECT count(*)::int FROM graphile_worker.jobs j JOIN ao.batches b ON b.goal_id=g.id
       WHERE j.key LIKE 'goal.%:'||b.batch_id||':%') AS backups,
     (SELECT coalesce(max(r."leaseFence"),0) FROM ao.batches b JOIN runs r ON r.id=b.run_id WHERE b.goal_id=g.id) AS fence,
     (SELECT count(*)::int FROM runs r JOIN ao.batches b ON r.id=b.run_id WHERE b.goal_id=g.id AND r.status='completed') AS terminal
   FROM ao.goals g WHERE g.id=$1`,
    [id],
  );
}
export async function recover(h, id) {
  const runs = await h.pool.query(
    `UPDATE runs SET "leaseExpiresAt"=clock_timestamp()-interval '1 second'
   WHERE status='running' AND id IN (SELECT run_id FROM ao.batches WHERE goal_id=$1) RETURNING id`,
    [id],
  );
  const armed = await h.pool.query(
    `SELECT j.task_identifier,b.run_id,split_part(j.key,':',3)::int AS fence
    FROM graphile_worker.jobs j JOIN ao.batches b ON j.key LIKE 'goal.%:'||b.batch_id||':%'
    WHERE b.goal_id=$1 AND j.run_at>clock_timestamp()`,
    [id],
  );
  for (const row of armed.rows)
    await backup(h.pool, row.task_identifier, { id, run: row.run_id, fence: row.fence }, true);
  const handled = [];
  await runOnce({
    connectionString: h.url,
    taskList: {
      "goal.recover": async (job) => {
        if (job.id === id) handled.push({ task: "recover", changed: await execute(h.pool, job) });
      },
      "goal.deliver": async (job) => {
        if (job.id === id)
          handled.push({ task: "deliver", changed: Boolean(await deliver(h.pool, job)) });
      },
    },
  });
  return { expired: runs.rowCount, advanced: armed.rowCount, handled };
}
async function crashCase(h, actor, point, arm) {
  const id = await goal(h.pool, actor);
  const signal = await interrupt(h.url, id, arm, point);
  const before = await state(h.pool, id);
  const retry = point === "receiving";
  if (retry) {
    assert.equal(before.received + before.backups, 0);
    const { job } = await receive(h.pool, id, { source: "a", key: "request" });
    assert(await execute(h.pool, job));
  }
  const recovery = await recover(h, id);
  const after = await state(h.pool, id);
  assert.equal(after.backups, 0);
  assert.equal(after.received, 1);
  if (arm === "B" || retry) {
    assert.equal(after.phase, "idle");
    assert.equal(after.observations, 1);
    assert.equal(after.terminal, 1);
    assert.equal(after.applied, 1);
    assert.equal(after.messages, 1);
    assert.equal(after.accepted, 1);
    assert.equal(after.checkpoint, 2);
    if (!retry) {
      assert.equal(before.backups, 1);
      assert.equal(recovery.handled.length, 1);
      assert(recovery.handled[0].changed);
    }
    if (["closing", "progress"].includes(point)) assert.equal(after.fence, 2);
  } else if (point === "progress") {
    assert.equal(after.observations, 2);
    assert.equal(after.accepted, 1);
  } else {
    assert.equal(after.accepted, 0);
    if (point === "accepted") assert.equal(after.terminal, 0);
    if (point === "closing") assert.equal(after.terminal, 1);
    if (point === "closed") assert.equal(after.messages, 1);
  }
  return { point, arm, signal, before, retry, recovery, after };
}

async function locked(h) {
  const run = `lock-${(await seed(h.pool)).space}`;
  const job = { run, id: "synthetic", fence: 1 };
  const task = "goal.locktest";
  const count = async () =>
    Number(
      (
        await one(h.pool, "SELECT count(*) FROM graphile_worker.jobs WHERE task_identifier=$1", [
          task,
        ])
      ).count,
    );
  await backup(h.pool, task, job, true);
  const observed = [];
  let during = 0;
  const handle = async (payload) => {
    observed.push(payload.fence);
    await backup(h.pool, task, job);
    during = await count();
    assert.equal(during, 2);
  };
  await runOnce({ connectionString: h.url, taskList: { [task]: handle } });
  assert.deepEqual(observed, [1]);
  const remaining = await count();
  assert.equal(remaining, 1);
  await h.pool.query("SELECT graphile_worker.remove_job($1)", [`${task}:${run}:1`]);
  return { during, remaining, handlers: observed.length };
}

export async function recovery(h, rounds = 5) {
  const actor = await seed(h.pool);
  const trials = [];
  for (let round = 1; round <= rounds; round++) {
    const rows = [];
    for (const point of ["receiving", "accepted", "progress", "closing", "closed"]) {
      for (const arm of round % 2 ? ["A", "B"] : ["B", "A"])
        rows.push(await crashCase(h, actor, point, arm));
    }
    trials.push({ round, rows, locked: await locked(h) });
  }
  return trials;
}
