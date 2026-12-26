import assert from "node:assert/strict";

export default async function (db) {
  await db.query(`
    CREATE TABLE sessions (device text PRIMARY KEY, member_id int NOT NULL);
    CREATE TABLE memberships (
      workspace_id int, member_id int, PRIMARY KEY (workspace_id, member_id)
    );
    CREATE TABLE attachments (id int PRIMARY KEY, workspace_id int NOT NULL, body text NOT NULL);
    INSERT INTO sessions VALUES ('first', 1), ('second', 1), ('peer', 2);
    INSERT INTO memberships VALUES (10, 1), (10, 2), (20, 1);
    INSERT INTO attachments VALUES (102, 10, 'direct'), (201, 20, 'separate');
  `);

  const {
    rows: [notice],
  } = await db.query(`
    INSERT INTO attachments (id, workspace_id, body)
    SELECT 101, workspace_id, 'shared'
    FROM sessions JOIN memberships USING (member_id)
    WHERE device = 'first' AND workspace_id = 10
    RETURNING id AS "attachmentId"
  `);
  assert.deepEqual(notice, { attachmentId: 101 });

  const counts = { delivered: 0, denied: 0 };
  async function checkPickup(device, attachmentId, expected) {
    const { rows } = await db.query(
      `SELECT body FROM sessions
       JOIN memberships USING (member_id)
       JOIN attachments USING (workspace_id)
       WHERE device = $1 AND id = $2`,
      [device, attachmentId],
    );
    assert.deepEqual(rows, expected === null ? [] : [{ body: expected }]);
    if (rows.length) counts.delivered++;
    else counts.denied++;
  }

  await checkPickup("second", notice.attachmentId, "shared");
  await checkPickup("second", 102, "direct");
  const revoked = await db.query(
    "DELETE FROM memberships WHERE workspace_id = 10 AND member_id = 1",
  );
  assert.equal(revoked.rowCount, 1);

  await checkPickup("second", notice.attachmentId, null);
  await checkPickup("second", 102, null);
  await checkPickup("peer", notice.attachmentId, "shared");
  await checkPickup("peer", 102, "direct");
  await checkPickup("second", 201, "separate");
  return counts;
}
