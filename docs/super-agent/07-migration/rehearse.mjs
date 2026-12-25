import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { validateDatabase } from "../always-on/plan/agents/pg.mjs";

const requireDb = createRequire(new URL("../../../packages/db/package.json", import.meta.url));
const { Client } = requireDb("pg");
const connectionString = validateDatabase(process.env.DATABASE_URL, "A");
const db = new Client({ connectionString, connectionTimeoutMillis: 5000 });
const competitor = new Client({ connectionString, connectionTimeoutMillis: 5000 });
const read = (path) => readFileSync(new URL(path, import.meta.url), "utf8");
const q = (s, p) => db.query(s, p);
const one = async (s) => (await q(s)).rows[0];
const data = {};
const snapshot = () =>
  one(`SELECT (SELECT count(*)::int FROM agent_plans) AS plans,
  (SELECT count(*)::int FROM agent_steps) AS steps,
  (SELECT count(*)::int FROM agent_step_dependencies) AS edges,
  (SELECT count(*)::int FROM agent_evidence) AS evidence,
  (SELECT count(*)::int FROM tasks WHERE id='root') AS parent,
  (SELECT count(*)::int FROM runs WHERE id='child') AS child,
  (SELECT count(*)::int FROM ao.actions WHERE receipt_ref IS NOT NULL) AS receipts`);
async function claim() {
  await q("SELECT id FROM ao.goals WHERE id='g' FOR UPDATE");
  await q("SELECT batch_id FROM ao.batches WHERE goal_id='g' ORDER BY batch_id FOR UPDATE");
  await q("SELECT id FROM tasks WHERE id='root' FOR UPDATE");
  await q("SELECT id FROM runs WHERE id IN ('child','r') ORDER BY id FOR UPDATE");
  await q("SELECT revision FROM agent_plans WHERE goal_id='g' ORDER BY revision FOR UPDATE");
  await q(
    "SELECT step_key FROM agent_steps WHERE task_id='root' ORDER BY revision,step_key FOR UPDATE",
  );
  await q("SELECT action_id FROM ao.actions WHERE goal_id='g' ORDER BY action_id FOR UPDATE");
  await q("SELECT delivery_key FROM ao.outbox WHERE goal_id='g' ORDER BY delivery_key FOR UPDATE");
  await q("SELECT call_id FROM ao.reservations WHERE goal_id='g' ORDER BY call_id FOR UPDATE");
  return (
    await one(`SELECT CASE
    WHEN EXISTS(SELECT FROM ao.batches WHERE goal_id='g' AND state='open') THEN 'active'
    WHEN EXISTS(SELECT FROM agent_plans WHERE goal_id='g' AND phase IN ('draft','active')) THEN 'graph'
    WHEN EXISTS(SELECT FROM agent_steps WHERE task_id='root' AND state NOT IN ('succeeded','failed','cancelled')) THEN 'step'
    WHEN EXISTS(SELECT FROM ao.actions WHERE goal_id='g' AND state NOT IN ('denied','expired','invalidated','confirmed','failed')) THEN 'action'
    WHEN EXISTS(SELECT FROM ao.outbox WHERE goal_id='g' AND state NOT IN ('confirmed','cancelled','failed')) THEN 'outbox'
    WHEN EXISTS(SELECT FROM ao.reservations WHERE goal_id='g' AND state IN ('held','unknown')) THEN 'funds'
    ELSE 'release' END AS decision`)
  ).decision;
}
async function cleanup(fault = false) {
  const state = await claim();
  if (state !== "release") return state;
  await q("DELETE FROM agent_evidence WHERE task_id='root'");
  await q("DELETE FROM agent_step_dependencies WHERE task_id='root'");
  if (fault) throw new Error("simulated crash");
  await q("DELETE FROM agent_steps WHERE task_id='root'");
  await q("DELETE FROM agent_plans WHERE task_id='root'");
  await q("DELETE FROM runs WHERE id='child'");
  return (await q("DELETE FROM tasks WHERE id='root'")).rowCount === 1 ? "removed" : "absent";
}

await db.connect();
await competitor.connect();
try {
  assert.deepEqual((await q("SELECT tablename FROM pg_tables WHERE schemaname='public'")).rows, []);
  data.postgres = (await one("SHOW server_version")).server_version;
  await q("SET statement_timeout='8s'");
  await q(read("../07-experiments/postgres/base.sql"));
  await q(read("../always-on/lab/schema.sql"));
  data.before = (await one("SELECT to_regclass('agent_plans') IS NULL AS missing")).missing;
  await q(read("../06-contracts/plan.sql"));
  await q(read("../07-experiments/postgres/fixture.sql"));
  const initial = await snapshot();
  await assert.rejects(q("DELETE FROM tasks WHERE id='root'"), { code: "23503" });
  await assert.rejects(q("DELETE FROM runs WHERE id='child'"), { code: "23503" });
  data.legacy = ["23503", "23503"];
  await q("BEGIN");
  data.active = await cleanup();
  assert.equal(data.active, "active");
  await q("UPDATE ao.batches SET state='closed';UPDATE agent_plans SET phase='partial'");
  data.step = await cleanup();
  assert.equal(data.step, "step");
  await q(
    "UPDATE agent_steps SET state='cancelled';UPDATE ao.actions SET state='denied';UPDATE ao.actions SET state='uncertain' WHERE action_id='a'",
  );
  data.uncertain = await cleanup();
  assert.equal(data.uncertain, "action");
  assert.deepEqual(await snapshot(), initial);
  await q(
    "UPDATE ao.actions SET state='confirmed',receipt_ref='frozen-receipt' WHERE action_id='a'",
  );
  data.pending = await cleanup();
  assert.equal(data.pending, "outbox");
  await q("UPDATE ao.outbox SET state='confirmed',receipt_ref='delivery-proof'");
  await q("INSERT INTO ao.budget_windows VALUES('g',now(),now()+interval '1 day',100,3,0)");
  await q("INSERT INTO ao.reservations VALUES('g',now(),'c',3,'unknown',NULL)");
  data.unsettled = await cleanup();
  assert.equal(data.unsettled, "funds");
  await q(
    "UPDATE ao.reservations SET state='settled',actual_micros=2; UPDATE ao.budget_windows SET held_micros=0, spent_micros=2",
  );
  await q("COMMIT");
  const before = await snapshot();
  await q("BEGIN");
  await assert.rejects(cleanup(true), /simulated crash/);
  await q("ROLLBACK");
  data.rollback = await snapshot();
  assert.deepEqual(data.rollback, before);
  await q("BEGIN");
  assert.equal(await claim(), "release");
  await assert.rejects(competitor.query("SELECT id FROM ao.goals WHERE id='g' FOR UPDATE NOWAIT"), {
    code: "55P03",
  });
  data.concurrent = "55P03";
  data.first = await cleanup();
  await q("COMMIT");
  await q("BEGIN");
  data.repeated = await cleanup();
  await q("COMMIT");
  data.after = await snapshot();
  assert.equal(data.first, "removed");
  assert.equal(data.repeated, "absent");
  assert.deepEqual(data.after, {
    plans: 0,
    steps: 0,
    edges: 0,
    evidence: 0,
    parent: 0,
    child: 0,
    receipts: 1,
  });
  assert.equal((await one("SELECT receipt_ref FROM ao.outbox")).receipt_ref, "delivery-proof");
  data.receiptRetained = true;
  console.log(JSON.stringify(data, null, 2));
} finally {
  await db.end();
  await competitor.end();
}
