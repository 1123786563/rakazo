import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, renameSync, rmSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fromWorkspace } from "../../07-experiments/workspace.mjs";
import { validateDatabase } from "./agents/pg.mjs";
import { hash, loadPlan, root } from "./plan.mjs";

// Replay real SQL from a local reviewed A06 tree. No checkout, branch or live ledger changes.
const migrationUrl = validateDatabase(process.env.RAKAZO_BOARD_POSTGRES_URL, "FlowProbe");
const { deployMigrations } = await fromWorkspace("@rakazo/db");
const dbPackageDir = join(root, "packages/db");
const { Client } = createRequire(join(dbPackageDir, "package.json"))("pg");
const client = new Client({ connectionString: migrationUrl });
const revision = process.argv[2] ?? "1e5428fa79dffcab6263bb3d05889a59cc108422";
assert.match(revision, /^[a-f0-9]{40}$/);
const archive = execFileSync("git", ["archive", revision, "packages/db/prisma/migrations"], {
  cwd: root,
  maxBuffer: 32 * 1024 * 1024,
});
const path = mkdtempSync(join(tmpdir(), "goal-migrations-"));
const plan = loadPlan();
const inputs = {};
try {
  execFileSync("tar", ["-xf", "-", "-C", path], { input: archive });
  for (const id of ["A04", "A05", "A06"]) {
    const file = plan.map.get(id).files.find((name) => name.endsWith("/migration.sql"));
    inputs[id] = readFileSync(join(path, file), "utf8");
    renameSync(dirname(join(path, file)), join(path, id));
  }
  await client.connect();
  assert.equal(
    (await client.query("select to_regclass('public.goals') as existing")).rows[0].existing,
    null,
  );
  await deployMigrations({
    dbPackageDir,
    migrationUrl,
    migrationsDir: join(path, "packages/db/prisma/migrations"),
  });
  const server = (await client.query("show server_version")).rows[0].server_version;
  async function replay(ids) {
    await client.query("BEGIN");
    try {
      for (const id of ids) await client.query(inputs[id]);
      const { rows } = await client.query(`select relname as name, relrowsecurity as rls,
        (select count(*)::int from pg_policy where polrelid = pg_class.oid) as policies
        from pg_class where relnamespace='public'::regnamespace
        and relname in ('goal_journal','goal_sources','goal_timers') order by 1`);
      assert(rows.every((row) => row.rls && row.policies > 0));
      return { ids, tables: rows };
    } catch (error) {
      if (error.code !== "42P01") throw error;
      return { ids, sqlState: error.code, message: error.message };
    } finally {
      await client.query("ROLLBACK");
    }
  }
  const control = await replay(["A04", "A05", "A06"]);
  const candidate = await replay(["A05"]);
  const missing = await replay(["A06"]);
  const integrated = await replay(["A05", "A04", "A06"]);
  assert.equal(control.tables.length, 3);
  assert.deepEqual(
    candidate.tables,
    control.tables.filter((t) => t.name === "goal_sources"),
  );
  assert.equal(missing.sqlState, "42P01");
  assert.match(missing.message, /goal_sources/);
  assert.deepEqual(integrated.tables, control.tables);
  assert.deepEqual((await replay([])).tables, []);
  console.log(
    JSON.stringify(
      {
        node: process.versions.node,
        server,
        revision,
        inputs: Object.fromEntries(Object.entries(inputs).map(([id, sql]) => [id, hash(sql)])),
        baseline: "A03",
        control,
        candidate,
        missing,
        integrated,
        residualTables: 0,
      },
      null,
      2,
    ),
  );
} finally {
  await client.end();
  rmSync(path, { recursive: true, force: true });
}
