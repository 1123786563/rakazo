import assert from "node:assert/strict";

export default async function (db) {
  await db.query(`
    CREATE TABLE plans (
      plan text PRIMARY KEY,
      version integer NOT NULL,
      left_version integer,
      right_version integer
    );
    CREATE TABLE artifact_receipts (
      plan text,
      version integer,
      PRIMARY KEY (plan, version)
    );
    INSERT INTO plans (plan, version) VALUES ('alpha', 1), ('beta', 2);
  `);

  async function finish(plan, version, branch) {
    const { rowCount } = await db.query(
      `WITH progress AS (
         UPDATE plans SET
           left_version = CASE WHEN $3 = 'left' THEN version ELSE left_version END,
           right_version = CASE WHEN $3 = 'right' THEN version ELSE right_version END
         WHERE plan = $1 AND version = $2
         RETURNING plan, version, left_version, right_version
       )
       INSERT INTO artifact_receipts (plan, version)
       SELECT plan, version FROM progress
       WHERE left_version = version AND right_version = version
       ON CONFLICT (plan, version) DO NOTHING`,
      [plan, version, branch],
    );
    return rowCount;
  }

  assert.equal(await finish("alpha", 1, "right"), 0);
  const previous = await db.query(
    "UPDATE plans SET version = 2 WHERE plan = 'alpha' RETURNING right_version",
  );
  assert.deepEqual(previous.rows, [{ right_version: 1 }]);
  assert.equal(await finish("alpha", 2, "left"), 0);
  assert.equal(await finish("alpha", 2, "left"), 0);
  assert.equal(await finish("beta", 2, "right"), 0);
  assert.equal(await finish("alpha", 1, "right"), 0);

  const created = await finish("alpha", 2, "right");
  assert.equal(created, 1);
  const replays = (await finish("alpha", 2, "right")) + (await finish("alpha", 2, "left"));
  assert.equal(replays, 0);
  const receipts = await db.query("SELECT plan, version FROM artifact_receipts");
  assert.deepEqual(receipts.rows, [{ plan: "alpha", version: 2 }]);
  return { created, replayReceipts: replays, totalReceipts: receipts.rowCount };
}
