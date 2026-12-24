import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { once } from "node:events";
import { execute, receive } from "./engine.mjs";
import { Client, Pool, tx } from "./postgres.mjs";
import { goal, one, seed, stamp } from "./seed.mjs";

async function snapshot(pool, id, space, owner) {
  return tx(pool, async (c) => {
    await c.query("SELECT set_config('app.space_id',$1,true),set_config('app.user_id',$2,true)", [
      space,
      owner,
    ]);
    return one(
      c,
      `SELECT
      (SELECT count(*)::int FROM ao.goals WHERE id=$1) AS goals,
      (SELECT count(*)::int FROM ao.inbox WHERE goal_id=$1) AS events,
      (SELECT count(*)::int FROM ao.checkpoints WHERE goal_id=$1) AS progress,
      (SELECT count(*)::int FROM ao.outbox WHERE goal_id=$1) AS results,
      (SELECT count(*)::int FROM ao.journal WHERE goal_id=$1) AS journal`,
      [id],
    );
  });
}
async function scope(h, api, arm) {
  const actor = await seed(h.pool),
    other = await seed(h.pool);
  const id = await goal(h.pool, actor);
  const { job } = await receive(h.pool, id, { source: "a", key: "private" });
  assert(await execute(h.pool, job));
  await h.pool.query(
    `INSERT INTO member(id,"organizationId","userId",role,"createdAt")
  SELECT $1,"organizationId",$2,'member',now() FROM spaces WHERE id=$3`,
    [`${other.member}-member`, other.owner, actor.space],
  );
  await h.pool.query(
    `INSERT INTO space_members(id,"spaceId","organizationId","userId","createdAt")
  SELECT $1,id,"organizationId",$2,now() FROM spaces WHERE id=$3`,
    [`${other.member}-peer`, other.owner, actor.space],
  );
  const login = arm === "A" ? h.pool : api;
  const read = (space, owner) => snapshot(login, id, space, owner);
  const visible = {
    owner: await read(actor.space, actor.owner),
    peer: await read(actor.space, other.owner),
    other: await read(other.space, other.owner),
    wrongSpace: await read(other.space, actor.owner),
    empty: await read("", ""),
  };
  const writes = await tx(login, async (c) => {
    await c.query("SELECT set_config('app.space_id',$1,true),set_config('app.user_id',$2,true)", [
      actor.space,
      actor.owner,
    ]);
    return (await c.query("UPDATE ao.goals SET phase='paused' WHERE id=$1", [id])).rowCount;
  });
  assert.equal(writes, Number(arm === "A"));
  await h.pool.query("DELETE FROM space_members WHERE id=$1", [actor.member]);
  visible.removed = await read(actor.space, actor.owner);
  await h.pool.query(
    `INSERT INTO space_members(id,"spaceId","organizationId","userId","createdAt")
  SELECT $1,id,"organizationId",$2,now() FROM spaces WHERE id=$3`,
    [`${actor.member}-rejoined`, actor.owner, actor.space],
  );
  visible.rejoined = await read(actor.space, actor.owner);
  assert.equal(visible.owner.goals, 1);
  for (const [who, counts] of Object.entries(visible)) {
    for (const n of Object.values(counts)) assert.equal(n > 0, arm === "A" || who === "owner", who);
  }
  return { visible, writes };
}

async function notifications(h, api, arm) {
  const actor = await seed(h.pool),
    id = await goal(h.pool, actor);
  const topic = `ao_${randomBytes(12).toString("hex")}`;
  const frames = [];
  const connect = async () => {
    const listener = new Client({ connectionString: h.apiUrl });
    await listener.connect();
    listener.on("notification", (m) => frames.push(m.payload));
    await listener.query(`LISTEN ${topic}`);
    return listener;
  };
  const read = () =>
    tx(api, async (c) => {
      await c.query("SELECT set_config('app.space_id',$1,true),set_config('app.user_id',$2,true)", [
        actor.space,
        actor.owner,
      ]);
      return (await one(c, "SELECT revision::int AS v FROM ao.goals WHERE id=$1", [id])).v;
    });
  const send = (c) => c.query("SELECT pg_notify($1,'')", [topic]);
  let listener = await connect();
  try {
    const initial = await read();
    const rollback = new Error("synthetic rollback");
    await assert.rejects(
      tx(h.pool, async (c) => {
        await stamp(c, id, "abort", "fixture", "abort");
        await send(c);
        throw rollback;
      }),
      rollback,
    );
    const afterRollback = await read();
    const next = once(listener, "notification", { signal: AbortSignal.timeout(5000) });
    await tx(h.pool, async (c) => {
      await stamp(c, id, "commit", "fixture", "committed");
      await send(c);
      assert.equal(frames.length, 0);
    });
    await next;
    const last = await read();
    await listener.end();
    await tx(h.pool, async (c) => {
      await stamp(c, id, "offline", "fixture", "offline");
      await send(c);
    });
    listener = await connect();
    const display = arm === "B" ? await read() : last;
    const current = await read();
    assert.deepEqual([initial, afterRollback, last, current], [1, 1, 2, 3]);
    assert.deepEqual(frames, [""]);
    assert.equal(display, arm === "A" ? 2 : 3);
    return { initial, afterRollback, last, display, current, frames };
  } finally {
    await listener.end();
  }
}

export async function isolation(h, rounds = 5) {
  const api = new Pool({ connectionString: h.apiUrl, max: 2 });
  try {
    const role = await one(
      api,
      `SELECT rolsuper AS superuser,rolbypassrls AS bypass,
     pg_has_role((SELECT relowner FROM pg_class WHERE oid='ao.goals'::regclass),'MEMBER') AS owner
     FROM pg_roles WHERE rolname=current_user`,
    );
    assert.deepEqual(role, { superuser: false, bypass: false, owner: false });
    const trials = [];
    for (let round = 1; round <= rounds; round++) {
      const rows = [];
      for (const arm of round % 2 ? ["A", "B"] : ["B", "A"]) {
        rows.push({
          arm,
          access: await scope(h, api, arm),
          signals: await notifications(h, api, arm),
        });
      }
      trials.push({ round, rows });
    }
    return { role, trials };
  } finally {
    await api.end();
  }
}
