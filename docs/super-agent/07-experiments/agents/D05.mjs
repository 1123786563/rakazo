import assert from "node:assert/strict";

export default async function (db) {
  await db.query(`
    CREATE TABLE events (thread text, seq int, message text NOT NULL, PRIMARY KEY (thread, seq));
    CREATE TABLE cursors (thread text PRIMARY KEY, position int NOT NULL);
    CREATE TABLE presented (thread text, message text, PRIMARY KEY (thread, message));
    INSERT INTO cursors VALUES ('alpha', 0), ('beta', 0);
  `);

  async function receive(thread, seq, message) {
    const result = await db.query("INSERT INTO events VALUES ($1, $2, $3) ON CONFLICT DO NOTHING", [
      thread,
      seq,
      message,
    ]);
    return result.rowCount;
  }

  async function advance(thread) {
    const state = await db.query("SELECT position FROM cursors WHERE thread = $1", [thread]);
    let cursor = state.rows[0].position;
    const pending = await db.query(
      "SELECT seq, message FROM events WHERE thread = $1 AND seq > $2 ORDER BY seq",
      [thread, cursor],
    );
    const shown = [];
    for (const { seq, message } of pending.rows) {
      if (seq !== cursor + 1) break;
      cursor = seq;
      const inserted = await db.query(
        "INSERT INTO presented VALUES ($1, $2) ON CONFLICT DO NOTHING",
        [thread, message],
      );
      if (inserted.rowCount) shown.push(message);
    }
    await db.query("UPDATE cursors SET position = $2 WHERE thread = $1", [thread, cursor]);
    return { cursor, shown };
  }

  await receive("alpha", 3, "third");
  assert.deepEqual(await advance("alpha"), { cursor: 0, shown: [] });
  await receive("alpha", 1, "first");
  assert.deepEqual(await advance("alpha"), { cursor: 1, shown: ["first"] });
  assert.equal(await receive("alpha", 3, "third"), 0);
  assert.deepEqual(await advance("alpha"), { cursor: 1, shown: [] });

  await receive("beta", 1, "other-first");
  await receive("beta", 2, "other-second");
  assert.deepEqual(await advance("beta"), { cursor: 2, shown: ["other-first", "other-second"] });
  assert.deepEqual(await advance("alpha"), { cursor: 1, shown: [] });

  await receive("alpha", 2, "second");
  assert.deepEqual(await advance("alpha"), { cursor: 3, shown: ["second", "third"] });
  assert.equal(await receive("alpha", 2, "second"), 0);
  await receive("alpha", 4, "third");
  assert.deepEqual(await advance("alpha"), { cursor: 4, shown: [] });

  const result = await db.query(`
    SELECT position AS cursor,
      (SELECT count(*)::int FROM events WHERE thread = 'alpha') AS events,
      (SELECT count(*)::int FROM presented WHERE thread = 'alpha') AS messages
    FROM cursors WHERE thread = 'alpha'
  `);
  assert.deepEqual(result.rows, [{ cursor: 4, events: 4, messages: 3 }]);
  return result.rows[0];
}
