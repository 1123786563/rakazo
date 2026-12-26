import assert from "node:assert/strict";

export default async function (db) {
  await db.query(`
    CREATE TABLE device (id text PRIMARY KEY, generation int NOT NULL, online boolean NOT NULL);
    CREATE TABLE directory_grant (
      handle text PRIMARY KEY, device text NOT NULL REFERENCES device,
      generation int NOT NULL, directory text NOT NULL
    );
    CREATE TABLE job (
      id int PRIMARY KEY, handle text NOT NULL REFERENCES directory_grant, state text NOT NULL
    );
    INSERT INTO device VALUES ('alpha', 1, true), ('beta', 2, true);
    INSERT INTO directory_grant VALUES ('old', 'alpha', 1, 'drafts'), ('remote', 'beta', 2, 'drafts');
    INSERT INTO job VALUES (1, 'old', 'running'), (2, 'remote', 'running');
  `);

  const waiting = await db.query(`
    WITH offline AS (
      UPDATE device SET online = false WHERE id = 'alpha' AND generation = 1 RETURNING *
    )
    UPDATE job j SET state = 'waiting' FROM offline d, directory_grant g
    WHERE j.state = 'running' AND j.handle = g.handle
      AND (g.device, g.generation) = (d.id, d.generation)
    RETURNING j.state, j.handle`);
  assert.deepEqual(waiting.rows, [{ state: "waiting", handle: "old" }]);

  async function resume(device, generation, handle) {
    const result = await db.query(
      `UPDATE job j SET state = 'running', handle = g.handle
       FROM directory_grant original, directory_grant g, device d
       WHERE j.id = 1 AND j.state = 'waiting' AND j.handle = original.handle
         AND (g.device, g.directory) = (original.device, original.directory)
         AND (g.device, g.generation) = (d.id, d.generation)
         AND d.online AND d.id = $1 AND d.generation = $2 AND g.handle = $3`,
      [device, generation, handle],
    );
    return result.rowCount;
  }

  let denied = 0;
  async function reject(device, generation, handle) {
    assert.equal(await resume(device, generation, handle), 0, `${device} ${generation} ${handle}`);
    denied++;
  }

  await reject("alpha", 1, "old");
  await db.query("UPDATE device SET online = true, generation = generation + 1 WHERE id = 'alpha'");
  await reject("alpha", 1, "old");
  await reject("alpha", 2, "old");
  await reject("beta", 2, "remote");
  await reject("alpha", 2, "remote");
  await db.query(`
    INSERT INTO directory_grant
    SELECT 'unrelated', id, generation, 'archive' FROM device WHERE id = 'alpha' AND online`);
  await reject("alpha", 2, "unrelated");

  await db.query(`
    INSERT INTO directory_grant
    SELECT 'fresh', id, generation, 'drafts' FROM device WHERE id = 'alpha' AND online`);
  await reject("alpha", 1, "fresh");
  await reject("beta", 2, "fresh");
  await reject("alpha", 2, "old");
  const resumed = await resume("alpha", 2, "fresh");
  assert.equal(resumed, 1);
  const replayed = await resume("alpha", 2, "fresh");
  assert.equal(replayed, 0);
  const final = await db.query("SELECT state, handle FROM job ORDER BY id");
  assert.deepEqual(final.rows, [
    { state: "running", handle: "fresh" },
    { state: "running", handle: "remote" },
  ]);
  return { waiting: waiting.rowCount, denied, resumed, replayed };
}
