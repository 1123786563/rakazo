import assert from "node:assert/strict";
import { receive } from "./engine.mjs";
import { recover, state } from "./recovery.mjs";
import { goal, one, seed } from "./seed.mjs";

export async function databaseRestart(h) {
  const actor = await seed(h.pool);
  const trials = [];
  let db = h;
  for (let round = 1; round <= 5; round++) {
    const pending = [];
    const { started } = await one(db.pool, "SELECT pg_postmaster_start_time() AS started");
    for (const arm of round % 2 ? ["A", "B"] : ["B", "A"]) {
      const id = await goal(db.pool, actor);
      const { job } = await receive(
        db.pool,
        id,
        { source: "a", key: "reboot" },
        { protect: arm === "B" },
      );
      assert(job);
      pending.push({ arm, id, before: await state(db.pool, id) });
    }
    db = await h.restart();
    const { restarted, standby } = await one(
      db.pool,
      `SELECT pg_postmaster_start_time()>$1::timestamptz AS restarted,
    pg_is_in_recovery() AS standby`,
      [started],
    );
    assert(restarted && !standby);
    const rows = [];
    for (const { id, arm, before } of pending) {
      const persisted = await state(db.pool, id);
      assert.deepEqual(persisted, before);
      const handled = await recover(db, id);
      const result = await state(db.pool, id);
      assert.equal(result.accepted, Number(arm === "B"));
      assert.equal(result.observations, result.accepted);
      rows.push({ arm, before, persisted, handled, result });
    }
    trials.push({ round, restarted, standby, rows });
  }
  return trials;
}
