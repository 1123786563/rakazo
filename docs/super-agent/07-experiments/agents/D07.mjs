import assert from "node:assert/strict";

export default async function (db) {
  await db.query(`
    CREATE TABLE actions (action_id text PRIMARY KEY, params jsonb NOT NULL);
    CREATE TABLE connector_calls (action_id text NOT NULL, order_no text);
    CREATE TABLE receipts (action_id text PRIMARY KEY REFERENCES actions, order_no text NOT NULL);
  `);

  async function dispatch(id, params) {
    const claim = await db.query(
      "INSERT INTO actions VALUES ($1, $2) ON CONFLICT (action_id) DO NOTHING",
      [id, params],
    );
    if (claim.rowCount) {
      // The simulated connector records every call, but its reply is lost.
      await db.query("INSERT INTO connector_calls (action_id) VALUES ($1)", [id]);
      return null;
    }
    const prior = await db.query(
      `SELECT order_no FROM actions LEFT JOIN receipts USING (action_id)
       WHERE action_id = $1 AND params = $2`,
      [id, params],
    );
    if (!prior.rowCount) throw new Error("Action parameters changed");
    return prior.rows[0].order_no;
  }

  async function reconcile(id) {
    const lookup = await db.query("SELECT order_no FROM connector_calls WHERE action_id = $1", [
      id,
    ]);
    const order = lookup.rows[0]?.order_no;
    if (lookup.rowCount !== 1 || !order?.trim()) return 0;
    const saved = await db.query(
      "INSERT INTO receipts VALUES ($1, $2) ON CONFLICT (action_id) DO NOTHING",
      [id, order],
    );
    return saved.rowCount;
  }

  const id = "purchase";
  const params = { item: "paper", quantity: 2 };
  const changed = { ...params, quantity: 3 };
  const publishOrder = (value) =>
    db.query("UPDATE connector_calls SET order_no = $1 WHERE action_id = $2", [value, id]);
  assert.equal(await dispatch(id, params), null);
  assert.deepEqual((await db.query("SELECT * FROM connector_calls")).rows, [
    { action_id: id, order_no: null },
  ]);
  assert.equal(await reconcile(id), 0);
  assert.equal(await dispatch(id, { quantity: 2, item: "paper" }), null);
  await assert.rejects(dispatch(id, changed), /Action parameters changed/);
  for (const blank of ["", "   ", "\t\n", "\u00a0"]) {
    await publishOrder(blank);
    assert.equal(await reconcile(id), 0);
  }
  assert.equal((await db.query("SELECT * FROM receipts")).rowCount, 0);

  const order = "order-72";
  await publishOrder(order);
  assert.equal(await reconcile("unrelated"), 0);
  assert.equal(await reconcile(id), 1);
  assert.equal(await reconcile(id), 0);
  assert.equal(await dispatch(id, params), order);
  await assert.rejects(dispatch(id, changed), /Action parameters changed/);

  const calls = await db.query("SELECT * FROM connector_calls");
  const receipts = await db.query("SELECT * FROM receipts");
  assert.deepEqual(calls.rows, [{ action_id: id, order_no: order }]);
  assert.deepEqual(receipts.rows, calls.rows);
  return { dispatches: calls.rowCount, receipts: receipts.rowCount };
}
