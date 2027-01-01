#!/usr/bin/env node
import assert from "node:assert/strict";
import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { createRequire } from "node:module";
import { basename, dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { root } from "../plan.mjs";
import { migrationPrefix, prefixFile, temporaryDatabase, validateDatabase } from "./pg.mjs";

// Only a fresh, wrapper-owned database can supply the template. Never copy a test run.
const lifetime = 12 * 60 * 60 * 1000;
const marker = (fingerprint) => "always-on-clean-prefix-" + fingerprint;
const history = (directory, last) =>
  readdirSync(directory)
    .sort()
    .filter((n) => n !== "migration_lock.toml" && (!last || n <= last));
const boundaryOf = ({ last, count, fingerprint }) => ({ last, count, fingerprint });

// The only histories `refresh` may build again. A later migration is never part of a template.
export const approvedHistory = {
  ao: {
    last: "20270310000000_thread_reads_mute",
    count: 493,
    fingerprint: "f67c911d075257584057f45eb2990b5dae0d5c55809372f87b1fdb44302e0702",
  },
  billing: {
    last: "20270404000000_foreground_thread_terminal",
    count: 520,
    fingerprint: "55840b0d64d18f55387159ed35a6322818c98d6b255c479fc8589d9372e9c960",
  },
};

function readRecord(file) {
  const text = readFileSync(file, "utf8");
  const record = JSON.parse(text);
  assert(typeof record.id === "string" && /^\w+$/.test(record.id));
  assert(
    /^[a-f0-9]{64}$/.test(record.fingerprint) && Number.isSafeInteger(record.expires),
    "历史迁移模板记录不完整或已被改动",
  );
  return { text, record };
}

async function deployFromWorkspace(input) {
  const { fromWorkspace } = await import("../../../07-experiments/workspace.mjs");
  const { deployMigrations } = await fromWorkspace("@rakazo/db");
  return deployMigrations(input);
}

// Business rows never enter a template. An older history may lack some of these tables.
const businessTables = [
  "public.organization",
  "public.model_credit_accounts",
  "rakazo_private.rls_bypass_keys",
];

export function prefixController({
  dbPackageDir,
  prefixFile,
  url,
  fresh = false,
  now = Date.now,
  Client,
  deploy = deployFromWorkspace,
}) {
  const at = (id) => new URL("/" + id, url).href;
  const source = new URL(url).pathname.slice(1);
  const admin = new Client({ connectionString: new URL("/postgres", url).href });
  const drop = (id) => admin.query('DROP DATABASE "' + id + '"');

  // True for this controller's sealed template, false when it is gone, an error for anything else.
  async function sealed(record) {
    const { rows } = await admin.query(
      "SELECT datallowconn, shobj_description(oid, 'pg_database') AS tag, " +
        "(SELECT count(*)::int FROM pg_stat_activity WHERE datname = $1) AS clients " +
        "FROM pg_database WHERE datname = $1",
      [record.id],
    );
    if (!rows.length) return false;
    assert.deepEqual(
      rows[0],
      { datallowconn: false, tag: marker(record.fingerprint), clients: 0 },
      "模板 " + record.id + " 不是本控制器封存的数据库",
    );
    return true;
  }

  // A template no record points at is removed. Failing to remove it must not hide the cause.
  async function discard(id) {
    try {
      await drop(id);
    } catch (error) {
      console.error("未能删除未发布的模板", id, error.message);
    }
  }

  async function seal(record) {
    assert.equal(
      (await admin.query("SELECT 1 FROM pg_database WHERE datname = $1", [record.id])).rowCount,
      0,
    );
    await admin.query(
      'CREATE DATABASE "' + record.id + '" TEMPLATE "' + source + '" ALLOW_CONNECTIONS false',
    );
    try {
      await admin.query(
        'COMMENT ON DATABASE "' + record.id + '" IS ' + "'" + marker(record.fingerprint) + "'",
      );
      assert(await sealed(record));
    } catch (error) {
      await discard(record.id);
      throw error;
    }
  }

  async function build(migrationsDir, names) {
    const client = new Client({ connectionString: url });
    await client.connect();
    try {
      const { rows } = await client.query(
        "SELECT count(*)::int AS n FROM pg_tables WHERE schemaname='public'",
      );
      assert.equal(rows[0].n, 0, "模板来源必须是空库");
      await deploy({ migrationUrl: url, dbPackageDir, migrationsDir });
      const applied = await client.query(
        "SELECT migration_name FROM _prisma_migrations WHERE finished_at IS NOT NULL AND rolled_back_at IS NULL",
      );
      assert.deepEqual(
        applied.rows.map((row) => row.migration_name).sort(),
        names,
        "已执行的迁移与固定的历史目录不一致",
      );
      for (const table of businessTables) {
        if (!(await client.query("SELECT to_regclass($1) AS id", [table])).rows[0].id) continue;
        const result = await client.query(`SELECT NOT EXISTS (SELECT 1 FROM ${table}) AS empty`);
        assert.equal(result.rows[0].empty, true, "模板来源不能带业务数据");
      }
    } finally {
      await client.end();
    }
  }

  async function prepare() {
    assert(!existsSync(prefixFile), "已有历史迁移模板，请先清理");
    const directory = join(dbPackageDir, "prisma/migrations");
    const baseline = migrationPrefix(directory);
    assert(
      baseline && baseline.last < "20270311000000_goals",
      "请在不含委托迁移的主工作区准备历史模板",
    );
    await build(directory, history(directory));
    assert.deepEqual(migrationPrefix(directory), baseline);
    mkdirSync(dirname(prefixFile), { recursive: true });
    const record = {
      id: temporaryDatabase("PlanTemplate"),
      ...baseline,
      expires: now() + lifetime,
    };
    await seal(record);
    try {
      writeFileSync(prefixFile, JSON.stringify(record), { flag: "wx" });
    } catch (error) {
      await discard(record.id);
      throw error;
    }
    console.log("历史迁移模板已就绪", baseline.count);
  }

  // The published record, or null when this workspace has none. A damaged one is never replaced.
  function current() {
    try {
      return readRecord(prefixFile);
    } catch (error) {
      if (error.code === "ENOENT") return null;
      throw error;
    }
  }

  async function clear() {
    const { text, record } = current() ?? {};
    assert(record, "没有历史迁移模板可清理");
    validateDatabase(at(record.id), "PlanTemplate");
    if (await sealed(record)) await drop(record.id);
    // Only the record read above is removed, never one published since.
    assert.equal(readFileSync(prefixFile, "utf8"), text, "历史迁移模板记录已被其他操作更改");
    unlinkSync(prefixFile);
  }

  // A crash between sealing and publishing leaves `<record file>.<id>` beside the record. Only a
  // file that names itself, whose template is gone or provably this controller's, and that the
  // record does not point at is removed; anything else stays where it is.
  async function sweep(published) {
    const name = basename(prefixFile);
    for (const file of readdirSync(dirname(prefixFile))) {
      const id = file.slice(name.length + 1);
      if (!file.startsWith(name + ".") || id === published) continue;
      const path = join(dirname(prefixFile), file);
      try {
        const { record } = readRecord(path);
        assert.equal(record?.id, id, "临时文件不指向自己的模板");
        validateDatabase(at(id), "PlanTemplate");
        if (await sealed(record)) await drop(id);
      } catch (error) {
        console.error("保留历史迁移模板的临时文件", path, error.message);
        continue;
      }
      unlinkSync(path);
    }
  }

  // Rebuilds an expired template from its approved history, or builds it once for a workspace
  // that has no record yet. An existing record must be expired and match the approved history,
  // and it and its template stay in place until the new template is sealed.
  async function refresh(line) {
    const boundary = approvedHistory[line];
    assert(boundary, "refresh 后请写 ao 或 billing");
    assert(fresh, "刷新需要在 RAKAZO_BOARD_PG_FRESH=1 的运行内执行，来源必须是不含模板的空库");
    const previous = current();
    if (previous) {
      assert(previous.record.expires <= now(), "历史迁移模板仍在有效期内，不能刷新");
      assert.deepEqual(
        boundaryOf(previous.record),
        boundary,
        "上一记录不是已核准的 " + line + " 历史迁移模板",
      );
      validateDatabase(at(previous.record.id), "PlanTemplate");
      // The old template is only retired when it is provably this controller's.
      await sealed(previous.record);
    }
    const directory = join(dbPackageDir, "prisma/migrations");
    const unchanged = () =>
      assert.deepEqual(
        migrationPrefix(directory, boundary.last),
        boundary,
        "历史迁移目录与已核准的 " + line + " 范围不符，或含新增的延迟迁移",
      );
    unchanged();
    mkdirSync(dirname(prefixFile), { recursive: true });
    await sweep(previous?.record.id);
    const names = history(directory, boundary.last);
    const scratch = mkdtempSync(join(dirname(prefixFile), "prefix-history-"));
    const record = {
      id: temporaryDatabase("PlanTemplate"),
      ...boundary,
      expires: now() + lifetime,
    };
    const staged = prefixFile + "." + record.id;
    let stagedHere = false;
    let made = false;
    let published = false;
    try {
      // Only the approved history is deployed; later migrations keep running per database.
      const migrationsDir = join(scratch, "migrations");
      const wanted = new Set([...names, "migration_lock.toml"]);
      cpSync(directory, migrationsDir, {
        recursive: true,
        filter: (path) =>
          path === directory || wanted.has(path.slice(directory.length + 1).split("/")[0]),
      });
      assert.deepEqual(migrationPrefix(migrationsDir), boundary);
      await build(migrationsDir, names);
      unchanged();
      // Leave a recovery record even if the process stops inside seal().
      writeFileSync(staged, JSON.stringify(record), { flag: "wx" });
      stagedHere = true;
      await seal(record);
      made = true;
      // A concurrent refresh that published first keeps its record and template.
      assert.equal(current()?.text, previous?.text, "历史迁移模板记录已被其他刷新更改");
      renameSync(staged, prefixFile);
      published = true;
      if (previous && (await sealed(previous.record))) await drop(previous.record.id);
      console.log("历史迁移模板已刷新", boundary.count, { line, expires: record.expires });
    } catch (error) {
      if (made && !published) await discard(record.id);
      throw published
        ? new Error(
            "新记录已发布，但上一模板 " + previous.record.id + " 未能删除：" + error.message,
            {
              cause: error,
            },
          )
        : error;
    } finally {
      if (stagedHere && !published) rmSync(staged, { force: true });
      rmSync(scratch, { recursive: true, force: true });
    }
  }

  // Every operation holds this session lock to its end, so one runs at a time and a crash
  // releases it: a cleared or prepared record is never replaced underneath the other.
  const run = async (operation, ...args) => {
    await admin.connect();
    try {
      assert.equal(
        (await admin.query("SELECT pg_try_advisory_lock(20270310) AS taken")).rows[0].taken,
        true,
        "另一个刷新正在执行",
      );
      return await operation(...args);
    } finally {
      await admin.end();
    }
  };
  return {
    prepare: () => run(prepare),
    clear: () => run(clear),
    refresh: (line) => run(refresh, line),
  };
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const [operation, line] = process.argv.slice(2);
  const usage = { prepare: [undefined], clear: [undefined], refresh: Object.keys(approvedHistory) };
  assert(usage[operation]?.includes(line), "使用 prepare、clear 或 refresh ao|billing");
  const url = validateDatabase(process.env.CI_POSTGRES_URL, "PlanTemplate");
  const dbPackageDir = join(root, "packages/db");
  const { Client } = createRequire(join(dbPackageDir, "package.json"))("pg");
  const controller = prefixController({
    dbPackageDir,
    prefixFile,
    url,
    fresh: process.env.RAKAZO_BOARD_PG_FRESH === "1",
    Client,
  });
  await controller[operation](line);
}
