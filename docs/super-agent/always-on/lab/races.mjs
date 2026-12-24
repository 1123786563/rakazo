import assert from "node:assert/strict";
import { fork } from "node:child_process";
import { once } from "node:events";
import { backup, claim, deliver, execute, finish, receive, saveProgress, work } from "./engine.mjs";
import { accept, fire } from "./inbox.mjs";
import { tx } from "./postgres.mjs";
import { goal, lockGoal, one, seed } from "./seed.mjs";

async function compete(h, job, count, arm) {
  const children = Array.from({ length: count }, () =>
    fork(new URL("peer.mjs", import.meta.url), [], {
      execArgv: [],
      env: { PATH: process.env.PATH, TZ: "UTC" },
      silent: true,
      timeout: 30000,
    }),
  );
  const completion = children.map((p) => once(p, "exit"));
  async function reply(child, index) {
    const data = await Promise.race([once(child, "message"), completion[index].then(() => null)]);
    if (!data) throw Error("Peer exited before barrier");
    return data[0];
  }
  try {
    const snapshots = await Promise.all(
      children.map(async (p, i) => {
        const ready = reply(p, i);
        p.send({ url: h.url, job, index: i, arm });
        return ready;
      }),
    );
    const sessions = new Set(snapshots.map((s) => s.backend)).size;
    assert.equal(sessions, count);
    assert(snapshots.every((s) => s.status === "queued" && s.fence === 0));
    const answers = await Promise.all(
      children.map(async (p, i) => {
        const done = reply(p, i);
        p.send("claim");
        return done;
      }),
    );
    const exits = await Promise.all(completion);
    assert(exits.every((e) => e[0] === 0));
    return { sessions, winners: answers.map((x) => x.lease).filter(Boolean) };
  } finally {
    for (const p of children) if (p.exitCode === null && p.signalCode === null) p.kill();
  }
}

async function claimCase(h, actor, arm, count) {
  const { pool } = h;
  const id = await goal(pool, actor);
  const { job } = await receive(pool, id, { source: "a", key: "claim" });
  const { sessions, winners } = await compete(h, job, count, arm);
  assert.equal(winners.length, arm === "B" ? 1 : count);
  await pool.query(
    `UPDATE runs SET "leaseExpiresAt"=clock_timestamp()-interval '1 second' WHERE id=$1`,
    [job.run],
  );
  let stale, revisionConflict, takeover;
  if (arm === "B") {
    const old = winners[0];
    const next = await claim(pool, { ...job, fence: old.fence });
    takeover = next.fence;
    stale =
      Number(Boolean(await saveProgress(pool, old))) + Number(Boolean(await finish(pool, old)));
    const fresh = await saveProgress(pool, next);
    revisionConflict = Number(Boolean(await finish(pool, next)));
    const result = await finish(pool, fresh);
    assert.equal(await deliver(pool, result.delivery), 1);
    assert.deepEqual([takeover, stale, revisionConflict], [2, 0, 0]);
  } else {
    const next = await one(
      pool,
      `UPDATE runs SET "leaseFence"="leaseFence"+1,"leaseOwner"='successor'
     WHERE id=$1 RETURNING "leaseFence" AS fence`,
      [job.run],
    );
    takeover = next.fence;
    stale = (await pool.query(`UPDATE runs SET checkpoint='stale' WHERE id=$1`, [job.run]))
      .rowCount;
    await pool.query(`UPDATE ao.goals SET checkpoint_version=1 WHERE id=$1`, [id]);
    revisionConflict = (
      await pool.query(`UPDATE ao.goals SET checkpoint_version=0 WHERE id=$1`, [id])
    ).rowCount;
    assert.deepEqual([stale, revisionConflict], [1, 1]);
    await pool.query("SELECT graphile_worker.remove_job($1)", [`goal.recover:${job.run}:0`]);
  }
  return { count, sessions, leases: winners.length, takeover, stale, revisionConflict };
}
async function arrival(h, actor, arm, timing) {
  const { pool } = h;
  const id = await goal(pool, actor);
  const { job } = await receive(pool, id, { source: "a", key: "start" });
  const lease = await work(pool, await claim(pool, job));
  const pending = await one(pool, "SELECT 1 FROM ao.inbox WHERE goal_id=$1 AND state='ready'", [
    id,
  ]);
  assert(!pending);
  const arrive = () => receive(pool, id, { source: "a", key: "late" });
  let late;
  if (timing === "before") late = await arrive();
  let crossing,
    blocked = false;
  const result = await finish(pool, lease, {
    recheck: arm === "B" || Boolean(pending),
    precommit:
      timing === "during"
        ? async (c) => {
            const { pid } = await one(c, "SELECT pg_backend_pid() AS pid");
            crossing = arrive();
            const deadline = Date.now() + 5000;
            while (!blocked && Date.now() < deadline) {
              ({ blocked } = await one(
                pool,
                "SELECT EXISTS (SELECT FROM pg_locks WHERE NOT granted AND $1=ANY(pg_blocking_pids(pid))) AS blocked",
                [pid],
              ));
            }
            assert(blocked);
          }
        : undefined,
  });
  if (timing !== "before") late = await (crossing ?? arrive());
  await deliver(pool, result.delivery);
  const next = result.next ?? late.job;
  if (next) assert(await execute(pool, next));
  const totals = await one(
    pool,
    `SELECT count(*) FILTER (WHERE state='applied')::int AS applied,
    count(*) FILTER (WHERE state='ready')::int AS stranded FROM ao.inbox WHERE goal_id=$1`,
    [id],
  );
  assert.equal(totals.stranded, Number(arm === "A" && timing === "before"));
  assert.equal(totals.applied, 2 - totals.stranded);
  return { timing, blocked, ...totals };
}
async function timer(h, actor, arm, action) {
  const { pool } = h;
  const id = await goal(pool, actor);
  await pool.query(
    `INSERT INTO ao.timers(goal_id,timer_id,version,due_at,zone,state)
   VALUES ($1,'reminder',1,clock_timestamp()+CASE WHEN $2 THEN interval '1 day' ELSE interval '-1 second' END,'UTC','armed')`,
    [id, action === "early"],
  );
  const handle = await one(pool, "SELECT version FROM ao.timers WHERE goal_id=$1", [id]);
  if (["cancel", "replace"].includes(action))
    await pool.query(`UPDATE ao.timers SET version=version+1,state=$2 WHERE goal_id=$1`, [
      id,
      action === "cancel" ? "cancelled" : "armed",
    ]);
  const send = (v, index) =>
    tx(pool, async (c) => {
      const g = await lockGoal(c, id);
      return arm === "A"
        ? accept(c, g, { source: "reminder", key: `wake-${index}` })
        : fire(c, g, v);
    });
  const responses = await Promise.all([send(handle.version, 1), send(handle.version, 2)]);
  if (action === "replace") responses.push(await send(2, 3));
  const { count } = await one(pool, "SELECT count(*)::int FROM ao.inbox WHERE goal_id=$1", [id]);
  assert.equal(
    count,
    arm === "A" ? responses.length : Number(action === "replace" || action === "due"),
  );
  return { action, responses: responses.sort(), count };
}

async function releaseFailure(h, actor) {
  const id = await goal(h.pool, actor);
  const { job } = await receive(h.pool, id, { source: "a", key: "failure" });
  await backup(h.pool, "goal.recover", job, true);
  const { ready } = await one(
    h.pool,
    `SELECT count(*)::int AS ready FROM graphile_worker.jobs
    WHERE key=$1 AND run_at<=clock_timestamp()`,
    [`goal.recover:${job.run}:0`],
  );
  assert.equal(ready, 1);
  assert(await execute(h.pool, job));
  const { remaining } = await one(
    h.pool,
    `SELECT count(*)::int AS remaining FROM graphile_worker.jobs
    WHERE key LIKE $1`,
    [`goal.%:${job.run}:%`],
  );
  assert.equal(remaining, 0);
  return { ready, remaining };
}

export async function races(h, rounds = 5) {
  const actor = await seed(h.pool);
  const trials = [];
  for (let round = 1; round <= rounds; round++) {
    const rows = [];
    for (const arm of round % 2 ? ["A", "B"] : ["B", "A"]) {
      const claims = [],
        arrivals = [],
        timers = [];
      for (const count of [2, 4, 8]) claims.push(await claimCase(h, actor, arm, count));
      for (const timing of ["before", "during", "after"])
        arrivals.push(await arrival(h, actor, arm, timing));
      for (const action of ["early", "due", "cancel", "replace"])
        timers.push(await timer(h, actor, arm, action));
      rows.push({ arm, claims, arrivals, timers });
    }
    trials.push({ round, rows, cleanFailure: await releaseFailure(h, actor) });
  }
  return trials;
}
