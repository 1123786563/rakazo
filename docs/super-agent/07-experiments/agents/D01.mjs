import assert from "node:assert/strict";

export default async function (db) {
  await db.query(`
    CREATE TABLE plans (
      organization text,
      workspace text,
      plan_id integer,
      name text NOT NULL,
      PRIMARY KEY (organization, workspace, plan_id)
    );
    CREATE TABLE evidence (
      organization text NOT NULL,
      workspace text NOT NULL,
      plan_id integer NOT NULL,
      CONSTRAINT evidence_plan_scope FOREIGN KEY (organization, workspace, plan_id)
        REFERENCES plans (organization, workspace, plan_id)
    );
    INSERT INTO plans VALUES
      ('alpha', 'east', 1, 'Weekly'),
      ('beta',  'east', 2, 'Weekly'),
      ('alpha', 'west', 3, 'Weekly');
  `);

  const insert = "INSERT INTO evidence (organization, workspace, plan_id) VALUES ($1, $2, $3)";
  const valid = [
    ["alpha", "east", 1],
    ["beta", "east", 2],
    ["alpha", "west", 3],
  ];
  for (const row of valid) await db.query(insert, row);

  const violation = { code: "23503", constraint: "evidence_plan_scope" };
  await assert.rejects(db.query(insert, ["alpha", "east", 2]), violation, "cross-organization");
  await assert.rejects(db.query(insert, ["alpha", "east", 3]), violation, "cross-workspace");

  const { rows } = await db.query({
    text: "SELECT organization, workspace, plan_id FROM evidence ORDER BY plan_id",
    rowMode: "array",
  });
  assert.deepEqual(rows, valid);
  return { written: rows.length, crossOrganizationRejected: 1, crossWorkspaceRejected: 1 };
}
