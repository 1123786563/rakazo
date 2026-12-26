import assert from "node:assert/strict";
import { existsSync, mkdirSync, readFileSync, unlinkSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { fromWorkspace } from "../../../07-experiments/workspace.mjs";
import { root } from "../plan.mjs";
import { migrationPrefix, prefixFile, temporaryDatabase, validateDatabase } from "./pg.mjs";

// Only a fresh, wrapper-owned database can supply the template. Never copy a test run.
const url = validateDatabase(process.env.CI_POSTGRES_URL, "PlanTemplate");
const dbPackageDir = join(root, "packages/db");
const { Client } = createRequire(join(dbPackageDir, "package.json"))("pg");
const admin = new Client({ connectionString: new URL("/postgres", url).href });
const marker = (fingerprint) => "always-on-clean-prefix-" + fingerprint;

async function prepare() {
  assert(!existsSync(prefixFile), "已有历史迁移模板，请先清理");
  const directory = join(dbPackageDir, "prisma/migrations");
  const baseline = migrationPrefix(directory);
  assert(
    baseline && baseline.last < "20270311000000_goals",
    "请在不含委托迁移的主工作区准备历史模板",
  );
  const client = new Client({ connectionString: url });
  await client.connect();
  try {
    const { rows } = await client.query(
      "SELECT count(*)::int AS n FROM pg_tables WHERE schemaname='public'",
    );
    assert.equal(rows[0].n, 0, "模板来源必须是空库");
    const { deployMigrations } = await fromWorkspace("@rakazo/db");
    await deployMigrations({ migrationUrl: url, dbPackageDir });
    assert.deepEqual(migrationPrefix(directory), baseline);
    const applied = await client.query(
      "SELECT migration_name FROM _prisma_migrations WHERE finished_at IS NOT NULL AND rolled_back_at IS NULL",
    );
    assert.equal(applied.rowCount, baseline.count);
  } finally {
    await client.end();
  }
  mkdirSync(dirname(prefixFile), { recursive: true });
  const id = temporaryDatabase("PlanTemplate");
  const source = new URL(url).pathname.slice(1);
  await admin.query(
    'CREATE DATABASE "' + id + '" TEMPLATE "' + source + '" ALLOW_CONNECTIONS false',
  );
  try {
    await admin.query(
      'COMMENT ON DATABASE "' + id + '" IS ' + "'" + marker(baseline.fingerprint) + "'",
    );
    const record = { id, ...baseline, expires: Date.now() + 12 * 60 * 60 * 1000 };
    writeFileSync(prefixFile, JSON.stringify(record), { flag: "wx" });
    console.log("历史迁移模板已就绪", baseline.count);
  } catch (error) {
    await admin.query('DROP DATABASE "' + id + '"');
    throw error;
  }
}

async function clear() {
  const { id, fingerprint } = JSON.parse(readFileSync(prefixFile, "utf8"));
  assert(typeof id === "string" && /^\w+$/.test(id));
  validateDatabase(new URL("/" + id, url).href, "PlanTemplate");
  const result = await admin.query(
    "SELECT datallowconn, shobj_description(oid, 'pg_database') AS tag FROM pg_database WHERE datname=$1",
    [id],
  );
  if (result.rowCount) {
    assert.deepEqual(result.rows[0], { datallowconn: false, tag: marker(fingerprint) });
    await admin.query('DROP DATABASE "' + id + '"');
  }
  unlinkSync(prefixFile);
}

await admin.connect();
try {
  if (process.argv[2] === "prepare") await prepare();
  else if (process.argv[2] === "clear") await clear();
  else throw new Error("使用 prepare 或 clear");
} finally {
  await admin.end();
}
