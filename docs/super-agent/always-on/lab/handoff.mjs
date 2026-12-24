import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { claim, deliver, finish, receive, work } from "./engine.mjs";
import { goal, one, seed } from "./seed.mjs";

async function opening(pool, actor, arm) {
  const key = randomUUID();
  const ids = await Promise.all([
    goal(pool, actor, key),
    goal(pool, actor, arm === "B" ? key : randomUUID()),
  ]);
  const count = new Set(ids).size;
  assert.equal(count, arm === "B" ? 1 : 2);
  await assert.rejects(goal(pool, actor, key, "private:changed"), /Creation conflict/);
  const { sources } = await one(
    pool,
    "SELECT count(*)::int AS sources FROM ao.sources WHERE goal_id=ANY($1)",
    [ids],
  );
  assert.equal(sources, count * 5);
  return { count, sources };
}

async function changeAfterCommit(pool, arm, change) {
  const actor = await seed(pool);
  const id = await goal(pool, actor);
  const { job } = await receive(pool, id, { source: "a", key: "result" });
  const lease = await work(pool, await claim(pool, job));
  const { delivery } = await finish(pool, lease);
  if (change === "revoke")
    await pool.query("UPDATE ao.goals SET grant_epoch=grant_epoch+1 WHERE id=$1", [id]);
  if (change === "pause")
    await pool.query("UPDATE ao.goals SET phase='paused',generation=generation+1 WHERE id=$1", [
      id,
    ]);
  if (change === "expire")
    await pool.query("UPDATE ao.goals SET ends_at=clock_timestamp() WHERE id=$1", [id]);
  if (change === "leave") await pool.query("DELETE FROM space_members WHERE id=$1", [actor.member]);
  if (arm === "A") {
    await pool.query(
      "UPDATE ao.outbox SET state='accepted',receipt_ref='assumed' WHERE goal_id=$1 AND state='pending'",
      [id],
    );
    await pool.query("SELECT graphile_worker.remove_job($1)", [`goal.deliver:${job.run}:0`]);
  } else {
    await deliver(pool, delivery);
    assert.equal(await deliver(pool, delivery), 0);
  }
  const row = await one(
    pool,
    "SELECT state,receipt_ref IS NOT NULL AS receipt FROM ao.outbox WHERE goal_id=$1",
    [id],
  );
  const accepted = change === "none" || arm === "A";
  assert.equal(row.state, accepted ? "accepted" : "cancelled");
  assert.equal(row.receipt, accepted);
  return { change, ...row };
}
export async function handoff(h) {
  const actor = await seed(h.pool);
  const trials = [];
  for (let round = 1; round <= 5; round++) {
    const rows = [];
    for (const arm of round % 2 ? ["A", "B"] : ["B", "A"]) {
      const transitions = [];
      for (const change of ["none", "revoke", "pause", "leave", "expire"])
        transitions.push(await changeAfterCommit(h.pool, arm, change));
      rows.push({ arm, open: await opening(h.pool, actor, arm), transitions });
    }
    trials.push({ round, rows });
  }
  return trials;
}
