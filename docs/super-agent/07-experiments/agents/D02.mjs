import assert from "node:assert/strict";

export default async function (db) {
  // Logical ticks make the exact expiry boundary reproducible.
  await db.query(`CREATE TABLE runs (
    id integer PRIMARY KEY, holder text NOT NULL, generation integer NOT NULL,
    lease_until integer NOT NULL, result text
  )`);
  await db.query("INSERT INTO runs VALUES (1, 'alpha', 1, 10, NULL)");

  const takeOver = (holder, tick) =>
    db.query(
      `UPDATE runs SET holder = $1, generation = generation + 1, lease_until = $2 + 10
       WHERE id = 1 AND lease_until <= $2 AND result IS NULL
       RETURNING holder, generation, lease_until`,
      [holder, tick],
    );
  const publish = async (holder, generation, tick, result) => {
    const { rowCount } = await db.query(
      `UPDATE runs SET result = $4
       WHERE id = 1 AND holder = $1 AND generation = $2
         AND lease_until > $3 AND result IS NULL AND $4::text IS NOT NULL`,
      [holder, generation, tick, result],
    );
    return rowCount;
  };

  assert.equal((await takeOver("beta", 9)).rowCount, 0);
  const expiredWrites = await publish("alpha", 1, 10, "expired");
  assert.equal(expiredWrites, 0);
  const takeover = await takeOver("beta", 10);
  assert.deepEqual(takeover.rows, [{ holder: "beta", generation: 2, lease_until: 20 }]);

  const invalid = [
    ["alpha", 1, "old worker"],
    ["beta", 1, "old generation"],
    ["alpha", 2, "wrong holder"],
    ["beta", 3, "future generation"],
  ];
  for (const [holder, generation, reason] of invalid) {
    assert.equal(await publish(holder, generation, 11, reason), 0, reason);
  }

  assert.equal(await publish("beta", 2, 11, null), 0, "missing result");
  const completed = await publish("beta", 2, 12, "winner");
  assert.equal(completed, 1);
  const retries = ["winner", "overwrite"];
  for (const result of retries) assert.equal(await publish("beta", 2, 13, result), 0);
  assert.equal((await takeOver("alpha", 20)).rowCount, 0);
  const saved = await db.query("SELECT holder, generation, result FROM runs");
  assert.deepEqual(saved.rows, [{ holder: "beta", generation: 2, result: "winner" }]);

  return {
    takeovers: takeover.rowCount,
    expiredWrites,
    invalidWorkersRejected: invalid.length,
    completed,
    duplicatesRejected: retries.length,
  };
}
