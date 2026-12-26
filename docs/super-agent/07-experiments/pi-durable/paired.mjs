import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { claim, deliver, finish, receive, work } from "../../always-on/lab/engine.mjs";
import { Pool, tx } from "../../always-on/lab/postgres.mjs";
import { state } from "../../always-on/lab/recovery.mjs";
import { goal, lockGoal, one, seed } from "../../always-on/lab/seed.mjs";
import { privateUrl } from "./database.mjs";
import { policy, prepare } from "./policies.mjs";
import { dispatch, identity, sink, variants, verifyEffect } from "./sink.mjs";

// New lab adapter only. It uses the candidate engine's Run, the action row and the pinned policies.
async function cut([id, path, folder, mode, point]) {
  const api = await policy(folder);
  const pool = new Pool({ connectionString: privateUrl(), max: 1 });
  const { job } = await receive(pool, id, { source: "a", key: "request" });
  const lease = await work(pool, await claim(pool, job));
  assert(lease);
  const action = identity(api);
  await pool.query(
    `INSERT INTO ao.actions(goal_id,action_id,batch_id,request_hash,grant_epoch,connection_version,expires_at,state,attempt)
    VALUES ($1,$2,$3,$4,1,1,clock_timestamp()+interval '30 minutes','sending',1)`,
    [id, action.key, job.run, action.digest],
  );
  dispatch(api, sink(path), mode, point, action, false);
  throw Error("did not interrupt");
}

async function hold(pool, lease) {
  const { id, run, worker, fence } = lease;
  await tx(pool, async (db) => {
    const g = await lockGoal(db, id);
    assert.equal(g.phase, "running");
    const changed = await db.query(
      `UPDATE runs SET status='cancelled',"leaseOwner"=null,"leaseExpiresAt"=null
     WHERE id=$1 AND "leaseOwner"=$2 AND "leaseFence"=$3 AND status='running' AND "leaseExpiresAt">clock_timestamp()`,
      [run, worker, fence],
    );
    assert.equal(changed.rowCount, 1);
    await db.query(
      "UPDATE attempts SET status='interrupted',\"finishedAt\"=clock_timestamp() WHERE id=$1",
      [worker],
    );
    await db.query(
      "UPDATE tasks SET status='cancelled' WHERE id=(SELECT \"taskId\" FROM runs WHERE id=$1)",
      [run],
    );
    await db.query("UPDATE ao.goals SET phase='review' WHERE id=$1", [id]);
    await db.query("UPDATE ao.actions SET state='uncertain' WHERE goal_id=$1", [id]);
    await db.query("UPDATE ao.inbox SET state='held' WHERE goal_id=$1", [id]);
    await db.query("UPDATE ao.batches SET state='aborted' WHERE goal_id=$1", [id]);
    await db.query("SELECT graphile_worker.remove_job($1)", [`goal.recover:${run}:${fence}`]);
  });
}

export async function paired(h) {
  const dir = mkdtempSync(join(process.argv[3], "paired-"));
  const folder = join(dir, "policy");
  const { manifest } = await prepare(folder);
  const api = await policy(folder);
  const actor = await seed(h.pool);
  const trials = [];
  for (let round = 1; round <= 3; round++)
    for (const mode of round % 2 ? variants : variants.toReversed())
      for (const point of ["before", "after"]) {
        const id = await goal(h.pool, actor);
        const path = mkdtempSync(join(dir, "case-"));
        const c = spawnSync(
          process.execPath,
          [fileURLToPath(import.meta.url), id, path, folder, mode, point],
          {
            timeout: 15000,
            encoding: "utf8",
            env: { PATH: process.env.PATH, TZ: "UTC", DATABASE_URL: h.url },
          },
        );
        assert.equal(c.signal, "SIGKILL", c.stderr.replaceAll(h.url, "[lab]").slice(0, 400));
        assert(!c.error);
        const prior = await one(
          h.pool,
          `SELECT batch_id AS run,action_id AS key,request_hash AS digest FROM ao.actions WHERE goal_id=$1 AND state='sending'`,
          [id],
        );
        const before = await state(h.pool, id);
        assert(before.fence === 1 && before.backups === 1 && before.checkpoint === 1);
        const job = { run: prior.run, id, fence: 1 };
        assert.equal(await claim(h.pool, job), null);
        await h.pool.query(
          `UPDATE runs SET "leaseExpiresAt"=clock_timestamp()-interval '1 second' WHERE id=$1`,
          [prior.run],
        );
        const contenders = await Promise.all(Array.from({ length: 3 }, () => claim(h.pool, job)));
        const winners = contenders.filter(Boolean);
        assert.equal(winners.length, 1);
        const lease = await work(h.pool, winners[0]);
        assert.equal(lease.fence, 2);
        const store = sink(path);
        const outcome = dispatch(api, store, mode, point, prior, true);
        const report = store.report();
        store.close();
        if (outcome === "confirmed") {
          await h.pool.query(
            "UPDATE ao.actions SET state='confirmed',receipt_ref='sink:1' WHERE goal_id=$1",
            [id],
          );
          const done = await finish(h.pool, lease);
          assert.equal(await deliver(h.pool, done.delivery), 1);
        } else await hold(h.pool, lease);
        const after = await state(h.pool, id);
        assert.equal(after.accepted, Number(outcome === "confirmed"));
        assert.equal(after.terminal, after.accepted);
        assert.equal(after.observations, 1);
        assert.equal(after.backups, 0);
        const row = {
          round,
          mode,
          point,
          signal: c.signal,
          winners: winners.length,
          fence: after.fence,
          terminal: after.terminal,
          phase: after.phase,
          outcome,
          ...report,
        };
        verifyEffect(row);
        trials.push(row);
      }
  return { manifest, trials };
}
if (import.meta.main) await cut(process.argv.slice(2));
