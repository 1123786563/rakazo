import assert from "node:assert/strict";

export default async function (db) {
  await db.query(`
    CREATE TABLE messages (id integer PRIMARY KEY, status text NOT NULL);
    CREATE TABLE sessions (
      id integer PRIMARY KEY,
      owner_id integer NOT NULL,
      message_id integer UNIQUE NOT NULL REFERENCES messages(id),
      state text NOT NULL,
      approved boolean NOT NULL DEFAULT false
    );
    INSERT INTO messages VALUES (101, 'pending'), (102, 'pending');
    INSERT INTO sessions (id, owner_id, message_id, state)
      VALUES (1, 7, 101, 'active'), (2, 7, 102, 'active');

    -- Both reads and writes use live session state, even when history still says pending.
    CREATE VIEW actionable AS
      SELECT * FROM sessions WHERE state = 'active' AND NOT approved;
  `);

  async function pending(owner) {
    const { rows } = await db.query(
      "SELECT message_id FROM actionable WHERE owner_id = $1 ORDER BY message_id",
      [owner],
    );
    return rows.map((row) => row.message_id);
  }

  async function approve(actor, message) {
    const { rowCount } = await db.query(
      "UPDATE actionable SET approved = true WHERE owner_id = $1 AND message_id = $2",
      [actor, message],
    );
    return rowCount;
  }

  assert.deepEqual(await pending(7), [101, 102]);
  await db.query("UPDATE sessions SET state = 'cancelled' WHERE id = 1");
  assert.deepEqual(await pending(7), [102]);
  assert.deepEqual(await pending(8), []);

  const result = {
    cancelledWrites: await approve(7, 101),
    foreignWrites: await approve(8, 102),
    ownerWrites: await approve(7, 102),
    replayWrites: await approve(7, 102),
  };
  assert.deepEqual(result, {
    cancelledWrites: 0,
    foreignWrites: 0,
    ownerWrites: 1,
    replayWrites: 0,
  });
  assert.deepEqual(await pending(7), []);

  const { rows } = await db.query(`
    SELECT m.id, m.status, s.state, s.approved
    FROM messages m JOIN sessions s ON s.message_id = m.id ORDER BY m.id
  `);
  assert.deepEqual(rows, [
    { id: 101, status: "pending", state: "cancelled", approved: false },
    { id: 102, status: "pending", state: "active", approved: true },
  ]);
  return result;
}
