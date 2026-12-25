import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { Pool, repo, runMigrations } from "../../always-on/lab/postgres.mjs";
import { validateDatabase } from "../../always-on/plan/agents/pg.mjs";

export function privateUrl() {
  return validateDatabase(process.env.DATABASE_URL, "durability-probe");
}

export async function withLab(fn) {
  const url = privateUrl();
  const pool = new Pool({
    connectionString: url,
    max: 5,
    connectionTimeoutMillis: 6000,
    statement_timeout: 15000,
  });
  try {
    const {
      rows: [row],
    } = await pool.query(
      "SELECT current_database() AS db, to_regclass('public.runs') IS NULL AS fresh",
    );
    assert.equal(row.db, new URL(url).pathname.slice(1));
    assert(row.fresh);
    execFileSync(join(repo, "packages/db/node_modules/.bin/prisma"), ["migrate", "deploy"], {
      cwd: join(repo, "packages/db"),
      stdio: "pipe",
      timeout: 240000,
      env: {
        PATH: process.env.PATH,
        HOME: process.env.HOME,
        CI: "1",
        TZ: "UTC",
        RAKAZO_ENV_FILE: "none",
        DATABASE_URL: url,
        DATABASE_MIGRATION_URL: url,
        REALTIME_DATABASE_URL: url,
      },
    });
    await runMigrations({ connectionString: url });
    await pool.query(
      readFileSync(new URL("../../always-on/lab/schema.sql", import.meta.url), "utf8"),
    );
    const {
      rows: [environment],
    } = await pool.query(`SELECT current_setting('server_version') AS postgres,
      current_setting('fsync') AS fsync, current_setting('synchronous_commit') AS sync,
      (SELECT count(*)::int FROM _prisma_migrations WHERE finished_at IS NOT NULL) AS migrations`);
    const results = await fn({ pool, url, apiUrl: url });
    return { environment: { ...environment, node: process.version }, ...results };
  } finally {
    await pool.end();
  }
}
