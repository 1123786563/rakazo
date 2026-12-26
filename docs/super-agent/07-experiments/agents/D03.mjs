import assert from "node:assert/strict";

export default async function (db) {
  await db.query(`
    CREATE TABLE tasks (
      id text PRIMARY KEY,
      child_run text NOT NULL UNIQUE,
      state text NOT NULL,
      result text
    );
    INSERT INTO tasks (id, child_run, state) VALUES
      ('main', 'first', 'waiting'),
      ('independent', 'second', 'waiting');
  `);

  async function writeBack(task, run, result) {
    const { rowCount } = await db.query(
      `UPDATE tasks SET state = 'running', result = $3
       WHERE id = $1 AND child_run = $2 AND state = 'waiting'`,
      [task, run, result],
    );
    return rowCount;
  }

  const cancelled = await db.query(
    "UPDATE tasks SET state = 'cancelled' WHERE id = 'main' AND state = 'waiting' RETURNING child_run",
  );
  assert.deepEqual(cancelled.rows, [{ child_run: "first" }]);

  const counts = {
    lateWrites: await writeBack("main", "first", "late"),
    wrongRunWrites: await writeBack("independent", "first", "misrouted"),
    wrongParentWrites: await writeBack("main", "second", "misrouted"),
    acceptedWrites: await writeBack("independent", "second", "original"),
    duplicateWrites: await writeBack("independent", "second", "replacement"),
  };
  assert.deepEqual(counts, {
    lateWrites: 0,
    wrongRunWrites: 0,
    wrongParentWrites: 0,
    acceptedWrites: 1,
    duplicateWrites: 0,
  });
  const { rows } = await db.query("SELECT id, state, result FROM tasks ORDER BY id");
  assert.deepEqual(rows, [
    { id: "independent", state: "running", result: "original" },
    { id: "main", state: "cancelled", result: null },
  ]);
  return counts;
}
