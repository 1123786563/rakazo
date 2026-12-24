import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { accept, digest } from "./inbox.mjs";
import { tx } from "./postgres.mjs";
import { lockGoal, one, stamp } from "./seed.mjs";

export function backup(c, task, job, due = false) {
  return c.query(
    `SELECT graphile_worker.add_job($1::text,$2::json,
   run_at=>clock_timestamp()+CASE WHEN $3 THEN interval '0 seconds' ELSE interval '330 seconds' END,
   job_key=>$4)`,
    [task, JSON.stringify(job), due, `${task}:${job.run}:${job.fence}`],
  );
}
function remove(c, task, job) {
  return c.query("SELECT graphile_worker.remove_job($1)", [`${task}:${job.run}:${job.fence}`]);
}

async function scoped(c, id) {
  const anchor = await one(
    c,
    `SELECT t.id FROM threads t JOIN ao.goals g ON g.thread_id=t.id
    JOIN space_members m ON m.id=g.membership_id AND m."spaceId"=g.space_id AND m."userId"=g.owner_id
    WHERE g.id=$1 AND t."memberBotId"=g.bot_id AND t."memberUserId"=g.owner_id AND t."spaceId"=g.space_id
    FOR UPDATE OF t`,
    [id],
  );
  if (!anchor) throw Error("Inactive private anchor");
  const g = await lockGoal(c, id);
  if (g.thread_id !== anchor.id) throw Error("Anchor changed");
  return g;
}
async function startBatch(c, g, protect = true) {
  if (g.phase !== "idle") return null;
  await c.query(
    `UPDATE ao.inbox i SET state='held' FROM ao.sources s WHERE i.goal_id=$1
    AND i.state='ready' AND s.goal_id=i.goal_id AND i.source_id=s.source_id
    AND (i.generation<>$2 OR NOT s.enabled OR i.epoch<>s.epoch)`,
    [g.id, g.generation],
  );
  const ready = await one(c, "SELECT 1 FROM ao.inbox WHERE goal_id=$1 AND state='ready' LIMIT 1", [
    g.id,
  ]);
  if (!ready) return null;
  const run = randomUUID(),
    task = randomUUID();
  await c.query(
    `INSERT INTO tasks(id,"spaceId","botId","threadId","userId",prompt,status,"updatedAt")
   VALUES ($1,$2,$3,$4,$5,'fixture','queued',now())`,
    [task, g.space_id, g.bot_id, g.thread_id, g.owner_id],
  );
  await c.query(
    `INSERT INTO runs(id,"spaceId","botId","threadId","taskId","userId",status,trigger,"updatedAt","clientNonce")
   VALUES ($1,$2,$3,$4,$5,$6,'queued','goal',now(),$1)`,
    [run, g.space_id, g.bot_id, g.thread_id, task, g.owner_id],
  );
  await c.query(
    `INSERT INTO ao.batches(goal_id,batch_id,generation,run_id,state) VALUES($1,$2,$3,$2,'open')`,
    [g.id, run, g.generation],
  );
  await c.query(
    "UPDATE ao.inbox SET state='attached',batch_id=$2 WHERE goal_id=$1 AND state='ready'",
    [g.id, run],
  );
  await c.query("UPDATE ao.goals SET phase='ready' WHERE id=$1", [g.id]);
  const job = { id: g.id, run, fence: 0 };
  if (protect) await backup(c, "goal.recover", job);
  return job;
}
export function receive(pool, id, event, { protect = true, precommit } = {}) {
  return tx(pool, async (c) => {
    const g = await scoped(c, id);
    const state = await accept(c, g, event);
    const job = state === "ready" ? await startBatch(c, g, protect) : null;
    await precommit?.(c);
    return { state, job };
  });
}

export function claim(pool, job) {
  return tx(pool, async (c) => {
    const g = await lockGoal(c, job.id);
    if (g.expired || !["ready", "running"].includes(g.phase)) return null;
    const worker = randomUUID();
    const leased = await one(
      c,
      `UPDATE runs r SET status='running',"leaseOwner"=$3,"leaseFence"="leaseFence"+1,
      "leaseExpiresAt"=clock_timestamp()+interval '300 seconds',"startedAt"=coalesce("startedAt",clock_timestamp())
    FROM ao.batches b WHERE r.id=$2 AND b.run_id=r.id AND b.goal_id=$1 AND b.generation=$4 AND b.state='open'
      AND r."leaseFence"=$5 AND (r.status='queued' OR (r.status='running' AND r."leaseExpiresAt"<=clock_timestamp()))
    RETURNING r."leaseFence" AS fence,r."taskId" AS task`,
      [job.id, job.run, worker, g.generation, job.fence],
    );
    if (!leased) return null;
    const next = { id: job.id, run: job.run, fence: leased.fence };
    await c.query(
      `UPDATE attempts SET status='interrupted',"finishedAt"=now()
       WHERE "runId"=$1 AND status='running' AND fence<$2`,
      [job.run, next.fence],
    );
    await c.query(`INSERT INTO attempts(id,"runId",fence,status) VALUES ($1,$2,$3,'running')`, [
      worker,
      job.run,
      next.fence,
    ]);
    await c.query("UPDATE tasks SET status='running' WHERE id=$1", [leased.task]);
    await c.query("UPDATE ao.goals SET phase='running' WHERE id=$1", [job.id]);
    await stamp(c, job.id, `claim:${worker}`, digest(next), "running");
    await backup(c, "goal.recover", next);
    await remove(c, "goal.recover", job);
    return { ...next, worker, checkpoint: g.checkpoint_version, generation: g.generation };
  });
}

async function writable(c, g, lease) {
  if (
    g.phase !== "running" ||
    g.generation !== lease.generation ||
    g.checkpoint_version !== lease.checkpoint
  )
    return false;
  return Boolean(
    await one(
      c,
      `SELECT 1 FROM runs r JOIN ao.batches b ON b.run_id=r.id
   WHERE r.id=$1 AND b.goal_id=$2 AND b.state='open' AND b.generation=$3 AND r."leaseOwner"=$4
      AND r."leaseFence"=$5 AND r.status='running' AND r."leaseExpiresAt">clock_timestamp() FOR UPDATE OF r`,
      [lease.run, g.id, g.generation, lease.worker, lease.fence],
    ),
  );
}
async function checkpoint(c, g, lease, stage) {
  const row = await one(
    c,
    `UPDATE ao.goals SET checkpoint_version=checkpoint_version+1
    WHERE id=$1 AND checkpoint_version=$2 RETURNING checkpoint_version`,
    [g.id, lease.checkpoint],
  );
  assert(row);
  const info = { stage, receipt: `proof:${lease.run}` };
  await c.query(
    `INSERT INTO ao.checkpoints(goal_id,version,generation,batch_id,step_key,progress)
    VALUES ($1,$2,$3,$4,$5,$6)`,
    [g.id, row.checkpoint_version, g.generation, lease.run, `${stage}:${lease.run}`, info],
  );
  return row.checkpoint_version;
}
export function saveProgress(pool, lease) {
  return tx(pool, async (c) => {
    const g = await lockGoal(c, lease.id);
    if (!(await writable(c, g, lease))) return null;
    const version = await checkpoint(c, g, lease, "read");
    await stamp(c, g.id, `read:${lease.run}`, digest(version), "checkpoint");
    return { ...lease, checkpoint: version };
  });
}

export async function work(pool, lease, persist = true) {
  const saved = await one(
    pool,
    `SELECT progress FROM ao.checkpoints
   WHERE goal_id=$1 AND version=$2 AND generation=$3 AND batch_id=$4`,
    [lease.id, lease.checkpoint, lease.generation, lease.run],
  );
  if (saved?.progress.stage === "read" && saved.progress.receipt === `proof:${lease.run}`)
    return lease;
  const authorized = await tx(pool, async (c) => {
    if (!(await writable(c, await lockGoal(c, lease.id), lease))) return false;
    await stamp(c, lease.id, `observe:${lease.worker}`, "synthetic", "observed");
    return true;
  });
  if (!authorized) return null;
  return persist ? saveProgress(pool, lease) : lease;
}

export function finish(
  pool,
  lease,
  { split = false, precommit, protect = true, recheck = true } = {},
) {
  return tx(pool, async (c) => {
    const g = await scoped(c, lease.id);
    if (!(await writable(c, g, lease))) return null;
    const completed = await one(
      c,
      `UPDATE runs SET status='completed',"completedAt"=now(),
      "leaseOwner"=NULL,"leaseExpiresAt"=NULL WHERE id=$1 RETURNING "taskId" AS task`,
      [lease.run],
    );
    const attempt = await c.query(
      `UPDATE attempts SET status='completed',"finishedAt"=now()
      WHERE "runId"=$1 AND fence=$2 AND status='running'`,
      [lease.run, lease.fence],
    );
    assert.equal(attempt.rowCount, 1);
    await c.query("UPDATE tasks SET status='completed' WHERE id=$1", [completed.task]);
    const { seq } = await one(
      c,
      `UPDATE threads SET "nextEventSeq"="nextEventSeq"+1 WHERE id=$1 RETURNING "nextEventSeq" AS seq`,
      [g.thread_id],
    );
    await c.query(
      `INSERT INTO events(id,"spaceId","threadId","botId",seq,type,payload,"runId")
      VALUES ($1,$2,$3,$4,$5,'run.completed','{}',$6)`,
      [randomUUID(), g.space_id, g.thread_id, g.bot_id, seq, lease.run],
    );
    await remove(c, "goal.recover", lease);
    if (split) return { incomplete: true };
    const version = await checkpoint(c, g, lease, "complete");
    await c.query(
      "UPDATE ao.inbox SET state='applied' WHERE goal_id=$1 AND batch_id=$2 AND state='attached'",
      [g.id, lease.run],
    );
    await c.query("UPDATE ao.batches SET state='closed' WHERE goal_id=$1 AND batch_id=$2", [
      g.id,
      lease.run,
    ]);
    await c.query("UPDATE ao.goals SET phase='idle' WHERE id=$1", [g.id]);
    await c.query(
      `INSERT INTO ao.outbox(goal_id,delivery_key,recipient_key,channel,body_ref,payload_hash,not_before,state,generation,grant_epoch)
       VALUES ($1,$2,$3,'private','fixture:result',$4,clock_timestamp(),'pending',$5,$6)`,
      [g.id, lease.run, g.owner_id, digest(version), g.generation, g.grant_epoch],
    );
    const delivery = { id: g.id, run: lease.run, fence: 0 };
    if (protect) await backup(c, "goal.deliver", delivery);
    const next = recheck ? await startBatch(c, { ...g, phase: "idle" }) : null;
    await stamp(c, g.id, `close:${lease.run}`, digest(version), "closed");
    await precommit?.(c);
    return { next, delivery };
  });
}

export function deliver(pool, job) {
  return tx(pool, async (c) => {
    const g = await lockGoal(c, job.id);
    const active = await one(
      c,
      `SELECT 1 FROM space_members m JOIN threads t ON t."spaceId"=m."spaceId"
         WHERE m.id=$1 AND m."spaceId"=$2 AND m."userId"=$3 AND t.id=$4 AND t."memberBotId"=$5 AND t."memberUserId"=$3
         FOR SHARE OF m`,
      [g.membership_id, g.space_id, g.owner_id, g.thread_id, g.bot_id],
    );
    const row = await one(
      c,
      `SELECT delivery_key,(generation=$4 AND grant_epoch=$5 AND $6::boolean AND ($7::timestamptz IS NULL OR clock_timestamp()<$7))
         AS permitted FROM ao.outbox WHERE goal_id=$1 AND delivery_key=$2 AND recipient_key=$3
         AND state='pending' AND channel='private' AND not_before<=clock_timestamp() FOR UPDATE`,
      [
        g.id,
        job.run,
        g.owner_id,
        g.generation,
        g.grant_epoch,
        Boolean(active) && !["paused", "stopped"].includes(g.phase),
        g.ends_at,
      ],
    );
    if (!row) return 0;
    const state = row.permitted ? "accepted" : "cancelled";
    await c.query(
      `UPDATE ao.outbox SET state=$4,receipt_ref=$5 WHERE goal_id=$1 AND delivery_key=$2
         AND recipient_key=$3 AND channel='private'`,
      [g.id, job.run, g.owner_id, state, row.permitted ? "private:receipt" : null],
    );
    await stamp(c, g.id, `delivered:${job.run}`, "private", state);
    await remove(c, "goal.deliver", job);
    return Number(row.permitted);
  });
}

export async function execute(pool, job) {
  const lease = await claim(pool, job);
  if (!lease) return false;
  const final = await work(pool, lease);
  if (!final) return false;
  const result = await finish(pool, final);
  if (!result) return false;
  await deliver(pool, result.delivery);
  if (result.next) await execute(pool, result.next);
  return true;
}
