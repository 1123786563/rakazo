import assert from "node:assert/strict";
import { execFile, execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { promisify } from "node:util";
import { root } from "../plan.mjs";
import { expansion, initialMembers } from "../team.mjs";
import { validateDatabase } from "./pg.mjs";

const { Client } = createRequire(join(root, "packages/db/package.json"))("pg");
const actors = [...initialMembers().keys(), ...expansion.keys(), "F", "J", "dev-next", "Dev-next"];
const wrapper = join(import.meta.dirname, "pg.mjs");
const instance = () =>
  execFileSync("docker", ["inspect", "--format", "{{.Id}}", "rakazo-always-on-pg"], {
    encoding: "utf8",
  }).trim();

async function probe(dir, index) {
  const url = validateDatabase(process.env.CI_POSTGRES_URL, actors[index]);
  assert.equal(process.env.RAKAZO_BOARD_POSTGRES_URL, url);
  const db = new URL(url).pathname.slice(1);
  const client = new Client({ connectionString: url });
  await client.connect();
  try {
    await client.query("CREATE TABLE sample(value integer)");
    await client.query("INSERT INTO sample VALUES ($1)", [index]);
    writeFileSync(join(dir, String(index)), db);
    for (let i = 0; i < 300 && !existsSync(join(dir, "go")); i++) await delay(100);
    assert(existsSync(join(dir, "go")), "未同时到达屏障");
    const result = await client.query("SELECT value FROM sample");
    assert.deepEqual(result.rows, [{ value: index }]);
  } finally {
    await client.end();
  }
  const admin = new Client({ connectionString: new URL("/postgres", url).href });
  await admin.connect();
  try {
    const copy = db + "_" + randomUUID().replaceAll("-", "");
    await admin.query('CREATE DATABASE "' + copy + '" TEMPLATE "' + db + '"');
  } finally {
    await admin.end();
  }
  if (index === actors.length - 1) process.exitCode = 9;
}

async function main() {
  const dir = mkdtempSync(join(tmpdir(), "ao-pg-"));
  try {
    execFileSync(process.execPath, [wrapper, "A", "status"]);
    const before = instance();
    const runs = actors.map(async (actor, index) => {
      try {
        await promisify(execFile)(process.execPath, [
          wrapper,
          actor,
          "run",
          process.execPath,
          import.meta.filename,
          dir,
          String(index),
        ]);
        return 0;
      } catch (error) {
        if (index === actors.length - 1 && error.code === 9) return 9;
        throw error;
      }
    });
    const all = Promise.allSettled(runs);
    for (let i = 0; i < 250 && readdirSync(dir).length < actors.length; i++) await delay(100);
    const databases = readdirSync(dir).map((f) => readFileSync(join(dir, f), "utf8"));
    writeFileSync(join(dir, "go"), "");
    const outcome = await all;
    for (const result of outcome) if (result.status === "rejected") throw result.reason;
    assert.equal(new Set(databases).size, actors.length);
    assert.equal(before, instance());
    for (const db of databases) {
      assert.equal(db.length, 41);
      assert(/^rakazo_[a-z0-9]+_[a-f0-9]+$/.test(db));
    }
    const query =
      "SELECT count(*) FROM pg_database WHERE left(datname,41) IN (" +
      databases.map((db) => "'" + db + "'").join(",") +
      ")";
    const psql = (sql) =>
      execFileSync(
        "docker",
        ["exec", "rakazo-always-on-pg", "psql", "-U", "rakazo", "-d", "postgres", "-tAc", sql],
        { encoding: "utf8" },
      ).trim();
    const retained = Number(psql(query));
    assert.equal(retained, 0);
    console.log(
      JSON.stringify(
        {
          node: process.version,
          platform: process.platform,
          arch: process.arch,
          postgres: psql("SHOW server_version"),
          sameContainer: true,
          actors,
          distinct: databases.length,
          isolatedRows: outcome.length,
          exit: outcome.map((r) => r.value),
          retained,
        },
        null,
        2,
      ),
    );
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

if (process.argv[2]) await probe(process.argv[2], Number(process.argv[3]));
else await main();
