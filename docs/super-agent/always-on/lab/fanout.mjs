import assert from "node:assert/strict";
import { backup } from "./engine.mjs";
import { tx } from "./postgres.mjs";
import { goal, one, seed } from "./seed.mjs";

async function dispatch(pool, arm) {
  const actor = await seed(pool);
  const ids = [await goal(pool, actor), await goal(pool, actor)].sort();
  await pool.query("INSERT INTO ao.test_page(space) VALUES ($1)", [actor.space]);
  const advance = async (c) =>
    c.query("UPDATE ao.test_page SET cursor=1 WHERE space=$1", [actor.space]);
  const read = () =>
    one(
      pool,
      `SELECT cursor,
    (SELECT count(*)::int FROM agent_inboxes WHERE goal_id=ANY($2)) AS copies,
    (SELECT count(*)::int FROM graphile_worker.jobs WHERE key=ANY($3)) AS protections
    FROM ao.test_page WHERE space=$1`,
      [actor.space, ids, ids.map((id) => `goal.gap:${id}:1`)],
    );
  const put = async (c, id, ref) => {
    const source = JSON.stringify(["v1", id, "shared", 1]);
    const inserted = await c.query(
      `INSERT INTO agent_inboxes("spaceId",source,"sourceKey","eventRef",goal_id)
       VALUES ($1,$2,'change-2',$3,$4) ON CONFLICT DO NOTHING`,
      [actor.space, source, ref, id],
    );
    if (!inserted.rowCount) {
      const prior = await one(
        c,
        `SELECT "eventRef" FROM agent_inboxes
        WHERE "spaceId"=$1 AND source=$2 AND "sourceKey"='change-2'`,
        [actor.space, source],
      );
      if (prior.eventRef !== ref) throw Error("Conflicting source reference");
      return;
    }
    await backup(c, "goal.gap", { id, run: id, fence: 1 });
  };
  const apply = async (fail = false, ref = "fixture:v1") => {
    if (arm === "A") await tx(pool, advance);
    await tx(pool, async (c) => {
      for (const id of ids) {
        await put(c, id, ref);
        if (fail) throw Error("Interrupted after first target");
      }
      if (arm === "B") await advance(c);
    });
  };
  await assert.rejects(() => apply(true), /Interrupted after first target/);
  const interrupted = await read();
  assert.deepEqual(interrupted, { cursor: Number(arm === "A"), copies: 0, protections: 0 });
  if (interrupted.cursor === 0) await apply();
  const resumed = await read();
  const expected = arm === "A" ? 0 : 2;
  assert.deepEqual(resumed, { cursor: 1, copies: expected, protections: expected });
  await Promise.all([apply(), apply()]);
  await assert.rejects(() => apply(false, "fixture:v2"), /Conflicting source reference/);
  const replayed = await read();
  assert.deepEqual(replayed, { cursor: 1, copies: 2, protections: 2 });
  return { arm, interrupted, resumed, replayed, conflict: "rejected" };
}

export async function fanout(pool) {
  await pool.query(
    "CREATE TABLE ao.test_page(space text PRIMARY KEY, cursor int NOT NULL DEFAULT 0)",
  );
  const trials = [];
  for (let round = 1; round <= 5; round++) {
    const rows = [];
    for (const arm of round % 2 ? ["A", "B"] : ["B", "A"]) rows.push(await dispatch(pool, arm));
    trials.push({ round, rows });
  }
  return trials;
}
