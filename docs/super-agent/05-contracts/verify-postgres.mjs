import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { validateDatabase } from "../always-on/plan/agents/pg.mjs";
import { validatePrisma } from "./validate-prisma.mjs";

const requireDb = createRequire(new URL("../../../packages/db/package.json", import.meta.url));
const { Client } = requireDb("pg");
const connectionString = validateDatabase(process.env.DATABASE_URL, "A");
const read = (path) => readFileSync(new URL(path, import.meta.url), "utf8");
const { sql, evidence } = validatePrisma();
const client = new Client({ connectionString, connectionTimeoutMillis: 5000 });
const query = (statement) => client.query(statement);
const rows = async (statement) => (await query(statement)).rows;

// 以 PostgreSQL 解析后的列、键与完整索引比较。部分索引和检查条件另计。
async function describe() {
  const columns = await rows(`
    SELECT table_name, column_name, data_type, is_nullable,
      CASE WHEN column_default = 'now()' THEN 'CURRENT_TIMESTAMP' ELSE column_default END AS initial
    FROM information_schema.columns WHERE table_schema='public' AND table_name LIKE 'agent_%'
    ORDER BY table_name, ordinal_position`);
  const keys = await rows(`
    SELECT conrelid::regclass::text AS parent, pg_get_constraintdef(oid) AS definition
    FROM pg_constraint WHERE conrelid::regclass::text LIKE 'agent_%' AND contype IN ('p','f')
    ORDER BY 1,2`);
  const indexes = await rows(`
    SELECT indexdef FROM pg_indexes WHERE schemaname='public'
      AND tablename LIKE 'agent_%' AND indexdef NOT LIKE '% WHERE %' ORDER BY 1`);
  return { columns, keys, indexes };
}

const rejected = {};
async function reject(name, statement, code) {
  await query("SAVEPOINT bad_write");
  try {
    await assert.rejects(query(statement), { code });
    rejected[name] = code;
  } finally {
    await query("ROLLBACK TO bad_write");
    await query("RELEASE bad_write");
  }
}
async function visibility(member, space = "s") {
  await query("SET LOCAL ROLE pg_read_all_data");
  await client.query("SELECT set_config('app.space_id',$1,true)", [space]);
  await client.query("SELECT set_config('app.user_id',$1,true)", [member]);
  const [counts] = await rows(`
    SELECT (SELECT COUNT(*)::int FROM agent_plans) plans,
           (SELECT COUNT(*)::int FROM agent_steps) steps,
           (SELECT COUNT(*)::int FROM agent_step_dependencies) edges,
           (SELECT COUNT(*)::int FROM agent_evidence) evidence`);
  await query("RESET ROLE");
  return counts;
}

await client.connect();
try {
  assert.deepEqual(await rows("SELECT tablename FROM pg_tables WHERE schemaname='public'"), []);
  await query("BEGIN");
  await query("SET LOCAL statement_timeout='15s'");
  await query(read("../07-experiments/postgres/base.sql"));
  await query(read("../always-on/lab/schema.sql"));
  await query("SAVEPOINT parents");
  // 仅在实验库把上游批次的表名对齐到原型。
  const generated = sql.replace('REFERENCES "goal_batches"', 'REFERENCES "ao"."batches"');
  await query(generated);
  const actual = await describe();
  const fixture = read("../07-experiments/postgres/fixture.sql");
  await query(fixture);
  const second = `INSERT INTO agent_plans(task_id,revision,goal_id,batch_id,generation,phase,criteria_ref)
    VALUES ('root',2,'g','b',1,'active','criteria2')`;
  assert.equal((await query(second)).rowCount, 1);
  await query("ROLLBACK TO parents");
  await query(read("../06-contracts/plan.sql"));
  assert.deepEqual(actual, await describe());
  const checks = await rows(`SELECT conname FROM pg_constraint WHERE contype='c'
    AND conrelid::regclass::text LIKE 'agent_%'`);
  assert.equal(checks.length, 11);
  const partial = (
    await rows(`SELECT indexname FROM pg_indexes WHERE tablename LIKE 'agent_%'
    AND indexdef LIKE '% WHERE %' ORDER BY 1`)
  ).map((row) => row.indexname);
  assert.deepEqual(partial, ["agent_plan_active", "agent_step_ready"]);
  await query(fixture);
  const owner = await visibility("u");
  const other = await visibility("other");
  assert.deepEqual(owner, { plans: 1, steps: 2, edges: 1, evidence: 1 });
  assert.deepEqual(other, { plans: 0, steps: 0, edges: 0, evidence: 0 });
  const otherSpace = await visibility("u", "other");
  assert.deepEqual(otherSpace, other);
  await query("SAVEPOINT membership");
  await query("UPDATE space_members SET id='rejoined' WHERE id='m'");
  const rejoined = await visibility("u");
  assert.deepEqual(rejoined, other);
  await query("ROLLBACK TO membership");
  await reject("secondActive", second, "23505");
  await reject("negativeAttempt", "UPDATE agent_steps SET attempt_no=-1", "23514");
  await reject("unknownMode", "UPDATE agent_steps SET mode='shell'", "23514");
  await reject("orphanBatch", "UPDATE agent_plans SET batch_id='other'", "23503");
  await reject("badDigest", "UPDATE agent_evidence SET digest='x'", "23514");
  await reject(
    "duplicateChild",
    "UPDATE agent_steps SET child_run_id='child' WHERE step_key='verify'",
    "23505",
  );
  await reject(
    "self",
    "INSERT INTO agent_step_dependencies VALUES ('root',1,'verify','verify')",
    "23514",
  );
  await reject(
    "danglingEdge",
    "INSERT INTO agent_step_dependencies VALUES ('root',1,'verify','absent')",
    "23503",
  );
  await reject("orphanProof", "UPDATE agent_evidence SET revision=2", "23503");
  await reject("oldRunDelete", "DELETE FROM runs WHERE id='child'", "23503");

  await reject("oldTaskDelete", "DELETE FROM tasks WHERE id='root'", "23503");
  const unrelatedDeleted = (await query("DELETE FROM runs WHERE id='later'")).rowCount;
  assert.equal(unrelatedDeleted, 1);

  await query("SAVEPOINT replan");
  await query("UPDATE agent_plans SET phase='superseded'");
  await query(second);
  await query(
    "INSERT INTO agent_steps SELECT task_id,2,step_key,mode,state,objective_ref,source_digest,NULL,0 FROM agent_steps WHERE step_key='verify'",
  );
  // 同名上游只存在第 1 版。新图失败时必须让原图仍然可执行。
  await assert.rejects(
    query("INSERT INTO agent_step_dependencies VALUES ('root',2,'verify','read')"),
    { code: "23503" },
  );
  await query("ROLLBACK TO replan");
  const restored = await rows("SELECT revision, phase FROM agent_plans");
  assert.deepEqual(restored, [{ revision: 1, phase: "active" }]);
  assert.deepEqual(await visibility("u"), owner);
  const [{ server_version: postgres }] = await rows("SHOW server_version");
  await query("ROLLBACK");
  assert.deepEqual(await rows("SELECT tablename FROM pg_tables WHERE schemaname='public'"), []);
  console.log(
    JSON.stringify(
      {
        ...evidence,
        postgres,
        pg: requireDb("pg/package.json").version,
        compared: {
          columns: actual.columns.length,
          keys: actual.keys.length,
          indexes: actual.indexes.length,
        },
        prismaOnlyAllowedSecondActive: true,
        sqlChecks: checks.length,
        partial,
        owner,
        other,
        otherSpace,
        rejoined,
        unrelatedDeleted,
        rejected,
        crossRevisionFailureRestored: restored,
        tablesAfterRollback: 0,
      },
      null,
      2,
    ),
  );
} finally {
  await client.end();
}
