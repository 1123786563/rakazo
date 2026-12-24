import assert from "node:assert/strict";
import { execute, receive } from "./engine.mjs";
import { accept } from "./inbox.mjs";
import { tx } from "./postgres.mjs";
import { goal, lockGoal, one, seed } from "./seed.mjs";

const stream = [
  { source: "a", key: "same" },
  { source: "a", key: "same" },
  { source: "b", key: "same" },
  { source: "a", key: "same", value: "changed" },
  { source: "a", key: "same", value: "changed" },
  ...[3, 1, 3, 2].map((version) => ({ source: "stock", key: `s${version}`, version })),
  ...[3, 1, 4, 1, 2].map((version) => ({ source: "ledger", key: `d${version}`, version })),
  { source: "ledger", key: "rewritten", value: "mismatch", version: 3 },
  { source: "ledger", key: "missing-version" },
  { source: "a", key: "new-epoch", epoch: 2 },
];

async function interleaved(pool, actor, arm) {
  const id = await goal(pool, actor);
  const observations = [];
  let arrival = 0;
  for (const input of stream) {
    const row = await tx(pool, async (c) => {
      const g = await lockGoal(c, id);
      const state = await accept(
        c,
        g,
        arm === "B" ? input : { source: "a", key: `arrival-${++arrival}`, value: input },
      );
      if (arm === "A" && input.version)
        await c.query("UPDATE ao.sources SET cursor_version=$3 WHERE goal_id=$1 AND source_id=$2", [
          id,
          input.source,
          input.version,
        ]);
      const counts = await one(
        c,
        `SELECT (SELECT cursor_version::int FROM ao.sources WHERE goal_id=$1 AND source_id='stock') AS stock,
       (SELECT cursor_version::int FROM ao.sources WHERE goal_id=$1 AND source_id='ledger') AS ledger,
       count(*) FILTER (WHERE state='gap')::int AS gaps, count(*) FILTER (WHERE state='ready')::int AS ready
       FROM ao.inbox WHERE goal_id=$1`,
        [id],
      );
      return { state, ...counts };
    });
    observations.push(row);
  }
  const { conflicts } = await one(
    pool,
    "SELECT count(*)::int AS conflicts FROM ao.journal WHERE goal_id=$1 AND disposition='conflict'",
    [id],
  );
  const { ledger, stock, ready } = observations.at(-1);
  const ordered = (
    await pool.query(
      `SELECT source_id,event_key FROM ao.inbox
   WHERE goal_id=$1 AND state='ready' ORDER BY source_id,source_version,seq`,
      [id],
    )
  ).rows.map((x) => `${x.source_id}/${x.event_key}`);
  if (arm === "B") {
    assert.deepEqual([ledger, stock, ready, conflicts], [4, 3, 7, 2]);
    assert.deepEqual(
      observations.slice(9, 14).map((x) => [x.ledger, x.gaps]),
      [
        [0, 1],
        [1, 1],
        [1, 2],
        [1, 2],
        [4, 0],
      ],
    );
    assert.deepEqual(ordered, [
      "a/same",
      "b/same",
      "ledger/d1",
      "ledger/d2",
      "ledger/d3",
      "ledger/d4",
      "stock/s3",
    ]);
    assert.deepEqual(
      observations.map((x) => x.state),
      [
        "ready",
        "duplicate",
        "ready",
        "conflict",
        "conflict",
        "ready",
        "obsolete",
        "duplicate",
        "obsolete",
        "gap",
        "ready",
        "gap",
        "duplicate",
        "ready",
        "conflict",
        "invalid",
        "disabled",
      ],
    );
  } else {
    assert.deepEqual([ledger, stock, ready, conflicts], [3, 2, stream.length, 0]);
  }
  return { observations, ordered, conflicts };
}

async function burst(pool, actor, arm) {
  const id = await goal(pool, actor);
  const results = await Promise.all(
    Array.from({ length: 16 }, (_, i) =>
      receive(pool, id, { source: "a", key: arm === "B" ? "burst" : `try-${i}` }),
    ),
  );
  const started = results.filter((r) => r.job);
  assert.equal(started.length, 1);
  if (arm === "B") {
    await assert.rejects(
      pool.query(
        `INSERT INTO ao.batches(goal_id,batch_id,generation,state)
      VALUES ($1,'duplicate',1,'open')`,
        [id],
      ),
      { code: "23505" },
    );
  }
  assert(await execute(pool, started[0].job));
  const counts = await one(
    pool,
    `SELECT count(*)::int AS consumed,
    count(DISTINCT batch_id)::int AS batches FROM ao.inbox WHERE goal_id=$1 AND state='applied'`,
    [id],
  );
  const duplicates = results.filter((r) => r.state === "duplicate").length;
  assert.deepEqual(
    [counts.consumed, counts.batches, duplicates],
    arm === "B" ? [1, 1, 15] : [16, 2, 0],
  );
  return { submitted: results.length, duplicates, ...counts };
}

async function rebinding(pool, actor, arm) {
  const id = await goal(pool, actor);
  const attempt = (epoch) =>
    tx(pool, async (c) =>
      accept(c, await lockGoal(c, id), {
        source: "a",
        key: "same",
        epoch: arm === "B" ? epoch : 1,
      }),
    );
  const first = await attempt(1);
  if (arm === "B")
    await pool.query("UPDATE ao.sources SET epoch=2 WHERE goal_id=$1 AND source_id='a'", [id]);
  const late = await attempt(1);
  const fresh = await attempt(2);
  assert.equal(late, arm === "B" ? "disabled" : "duplicate");
  assert.equal(fresh, arm === "B" ? "ready" : "duplicate");
  return { first, late, fresh };
}

export async function events(h, rounds = 5) {
  const actor = await seed(h.pool);
  const trials = [];
  for (let round = 1; round <= rounds; round++) {
    const rows = [];
    for (const arm of round % 2 ? ["A", "B"] : ["B", "A"]) {
      rows.push({
        arm,
        merge: await interleaved(h.pool, actor, arm),
        burst: await burst(h.pool, actor, arm),
        rebind: await rebinding(h.pool, actor, arm),
      });
    }
    trials.push({ round, rows });
  }
  return { stream, trials };
}
