import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  symlinkSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { migrationPrefix, temporaryDatabase } from "./pg.mjs";
import { approvedHistory, prefixController } from "./pg-prefix.mjs";

const script = fileURLToPath(import.meta.url).replace(/\.test\.mjs$/, ".mjs");
const workspace = fileURLToPath(new URL("../../../../../packages/db/", import.meta.url));
const hour = 60 * 60 * 1000;
const databaseName = (url) => new URL(url).pathname.slice(1);
const seal = (fingerprint) => "always-on-clean-prefix-" + fingerprint;
const lines = Object.keys(approvedHistory);
// The repository's own history is the approved `billing` history plus the suffix the template leaves out.
const migrationNames = (dir) =>
  readdirSync(dir)
    .sort()
    .filter((n) => n !== "migration_lock.toml");
const historyAt = (last) =>
  migrationNames(join(workspace, "prisma/migrations")).filter((n) => n <= last);

const boundaryHistory = (line) => approvedHistory[line].last;
// A private view of the repository's migrations: symlinks plus the given edits, nothing copied.
// An edit replaces an entry, `null` removes it and a new name adds one.
function edited(t, edits) {
  const origin = join(workspace, "prisma/migrations");
  const migrations = join(temporary(t), "prisma/migrations");
  mkdirSync(migrations, { recursive: true });
  for (const name of readdirSync(origin)) {
    symlinkSync(join(origin, name), join(migrations, name));
    if (name in edits) unlinkSync(join(migrations, name));
  }
  for (const [name, sql] of Object.entries(edits)) {
    if (sql === null) continue;
    mkdirSync(join(migrations, name));
    writeFileSync(join(migrations, name, "migration.sql"), sql);
  }
  return dirname(dirname(migrations));
}
function temporary(t) {
  const dir = mkdtempSync(join(tmpdir(), "pg-prefix-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

// An expired template from an earlier run, its sealed database and an empty source database,
// backed by an in-memory PostgreSQL that answers the statements the controller issues.
function clientFor(state) {
  return class Client {
    constructor({ connectionString }) {
      this.name = databaseName(connectionString);
    }
    async connect() {}
    async end() {}
    async query(sql, params) {
      if (state.fail && sql.includes(state.fail)) {
        state.fail = "";
        throw new Error("injected failure");
      }
      if (sql.includes("pg_try_advisory_lock")) return { rows: [{ taken: !state.locked }] };
      if (sql.includes("FROM pg_database WHERE datname")) {
        const row = state.databases.get(params[0]);
        if (sql.startsWith("SELECT datallowconn"))
          return {
            rows: row ? [{ datallowconn: row.allow, tag: row.tag ?? null, clients: 0 }] : [],
          };
        return { rowCount: row ? 1 : 0 };
      }
      const match = /^CREATE DATABASE "(\w+)" TEMPLATE "(\w+)"(.*)$/.exec(sql);
      if (match) {
        if (state.beforeCreate) state.beforeCreate(match[1]);
        state.databases.set(match[1], {
          tables: state.databases.get(match[2]).tables,
          applied: [],
          allow: !match[3].includes("ALLOW_CONNECTIONS false"),
        });
        return { rowCount: 1 };
      }
      const comment = /^COMMENT ON DATABASE "(\w+)" IS '([^']+)'/.exec(sql);
      if (comment) {
        // `loseComment` imitates a marker that the server did not store.
        if (!state.loseComment) state.databases.get(comment[1]).tag = comment[2];
        return { rowCount: 1 };
      }
      const removal = /^DROP DATABASE "(\w+)"/.exec(sql);
      if (removal) {
        state.databases.delete(removal[1]);
        return { rowCount: 1 };
      }
      const current = state.databases.get(this.name);
      if (sql.includes("pg_tables")) return { rows: [{ n: current.tables }] };
      if (sql.includes("_prisma_migrations"))
        return { rows: current.applied.map((migration_name) => ({ migration_name })) };
      // `present` limits the business tables the deployed history has.
      if (sql.includes("to_regclass"))
        return { rows: [{ id: !current.present || current.present.includes(params[0]) }] };
      const check = /^SELECT NOT EXISTS \(SELECT 1 FROM (\w+\.\w+)\) AS empty$/.exec(sql);
      assert(check, "unexpected statement " + sql);
      // Like the server, a table the history does not have cannot be counted.
      assert(!current.present || current.present.includes(check[1]), "missing table " + check[1]);
      const occupied = current.rows && (!current.occupied || current.occupied === check[1]);
      return { rows: [{ empty: !occupied }] };
    }
  };
}

function harness(
  t,
  line,
  { record = {}, database = {}, fresh = true, dbPackageDir = workspace } = {},
) {
  const file = join(temporary(t), "always-on-pg-prefix.json");
  const boundary = approvedHistory[line];
  const previous = {
    id: temporaryDatabase("PlanTemplate"),
    ...boundary,
    expires: 1_800_000_000_000,
    ...record,
  };
  writeFileSync(file, JSON.stringify(previous));
  let clock = previous.expires + 1;
  const state = { databases: new Map(), deployed: [], fail: "", duringDeploy: null, extra: [] };
  state.databases.set(previous.id, { allow: false, tag: seal(boundary.fingerprint), ...database });
  const url = "postgres://rakazo:rakazo@127.0.0.1:5541/" + temporaryDatabase("PlanTemplate");
  state.databases.set(databaseName(url), { tables: 0, applied: [] });
  const Client = clientFor(state);
  async function deploy({ migrationUrl, migrationsDir }) {
    state.deployed.push({
      migrationsDir,
      names: migrationNames(migrationsDir),
      listing: readdirSync(migrationsDir).sort(),
    });
    if (state.duringDeploy) await state.duringDeploy();
    const source = state.databases.get(databaseName(migrationUrl));
    Object.assign(source, {
      tables: 1,
      applied: [...state.extra, ...migrationNames(migrationsDir)],
    });
  }
  const controller = prefixController({
    dbPackageDir,
    prefixFile: file,
    url,
    fresh,
    now: () => clock,
    Client,
    deploy,
  });
  return {
    file,
    line,
    previous,
    state,
    controller,
    source: databaseName(url),
    advance: (ms) => (clock += ms),
    snapshot: () => JSON.stringify([...state.databases]),
  };
}

// Nothing of the shared state may change when a refresh refuses or fails.
async function refuses(h, message, options = {}) {
  const before = h.snapshot();
  await assert.rejects(h.controller.refresh(options.line ?? h.line), RegExp(message));
  assert.equal(h.snapshot(), before, options.detail ?? "");
  assert.equal(readFileSync(h.file, "utf8"), JSON.stringify(h.previous), options.detail ?? "");
}

for (const line of lines) {
  const boundary = approvedHistory[line];

  test(`${line}: an expired template is rebuilt from the approved history on an empty database`, async (t) => {
    const h = harness(t, line);
    await h.controller.refresh(line);
    const record = JSON.parse(readFileSync(h.file, "utf8"));
    assert.deepEqual(Object.keys(record).sort(), ["count", "expires", "fingerprint", "id", "last"]);
    assert.deepEqual(
      { ...record, id: null, expires: null },
      { ...boundary, id: null, expires: null },
    );
    assert.notEqual(record.id, h.previous.id);
    assert.equal(record.expires, h.previous.expires + 1 + 12 * hour);
    assert.deepEqual(h.state.databases.get(record.id), {
      tables: 1,
      applied: [],
      allow: false,
      tag: seal(boundary.fingerprint),
    });
    assert.deepEqual([...h.state.databases.keys()].sort(), [record.id, h.source].sort());
    assert.equal(h.state.deployed.length, 1);
    const { migrationsDir, names: historyNames } = h.state.deployed[0];
    assert.deepEqual(historyNames, historyAt(boundary.last));
    assert.notEqual(migrationsDir, join(workspace, "prisma/migrations"));
    assert.equal(existsSync(join(migrationsDir, "..")), false, "the staging directory is removed");
  });

  test(`${line}: a valid, replaced or foreign record is refused`, async (t) => {
    let h = harness(t, line);
    h.advance(-2);
    await refuses(h, "有效期内");
    h = harness(t, line, { record: { fingerprint: "0".repeat(64) } });
    await refuses(h, "不是已核准的");
    h = harness(t, line, { record: { expires: 1.5 } });
    await refuses(h, /记录不完整/);
    h = harness(t, line, { record: { count: boundary.count + 1 } });
    await refuses(h, "不是已核准的");
    h = harness(t, line, { record: { id: temporaryDatabase("A") } });
    await refuses(h, /本人独立测试库/);
    h = harness(t, line, { database: { allow: true } });
    await refuses(h, "不是本控制器封存的数据库");
    h = harness(t, line, { database: { tag: seal("f".repeat(64)) } });
    await refuses(h, "不是本控制器封存的数据库");
    h = harness(t, line, { database: { tag: null } });
    await refuses(h, "不是本控制器封存的数据库");
    h = harness(t, line, { fresh: false });
    await refuses(h, "RAKAZO_BOARD_PG_FRESH");
    // Without the lock nothing is read, built or removed.
    h = harness(t, line);
    h.state.locked = true;
    await refuses(h, "另一个刷新正在执行");
    h = harness(t, line);
    h.state.locked = true;
    const before = h.snapshot();
    await assert.rejects(h.controller.clear(), /另一个刷新正在执行/);
    assert.equal(h.snapshot(), before);
    assert.equal(readFileSync(h.file, "utf8"), JSON.stringify(h.previous));
    // A damaged record is never replaced.
    h = harness(t, line);
    const damaged = JSON.stringify(h.previous).slice(0, 40);
    writeFileSync(h.file, damaged);
    const untouched = h.snapshot();
    await assert.rejects(h.controller.refresh(line), /JSON|Expected|Unexpected/);
    assert.equal(h.snapshot(), untouched);
    assert.equal(readFileSync(h.file, "utf8"), damaged);
    h = harness(t, line);
    h.state.locked = true;
    await refuses(h, "另一个刷新正在执行");
    h = harness(t, line);
    await assert.rejects(h.controller.refresh(), /ao 或 billing/);
    await assert.rejects(h.controller.refresh("goals"), /ao 或 billing/);
    // A record of the other line is not this line's history.
    h = harness(t, line, { record: approvedHistory[lines.find((other) => other !== line)] });
    await refuses(h, "不是已核准的");
  });

  test(`${line}: a changed history or a deferred migration stops the refresh before any work`, async (t) => {
    const first = historyAt(boundary.last)[0];
    for (const edits of [
      { [boundary.last]: null },
      { "20990101000000_late": "-- deferred\nSELECT 1;" },
      { [first]: "SELECT 1;\n-- edited" },
    ]) {
      const h = harness(t, line, { dbPackageDir: edited(t, edits) });
      h.state.deployed.length = 0;
      await assert.rejects(h.controller.refresh(line), /历史迁移目录与已核准的/);
      assert.equal(h.state.deployed.length, 0);
      assert.deepEqual([...h.state.databases.keys()].sort(), [h.previous.id, h.source].sort());
      assert.equal(readFileSync(h.file, "utf8"), JSON.stringify(h.previous));
    }
  });

  test(`${line}: the first template is built from the approved history without any record`, async (t) => {
    const h = harness(t, line);
    rmSync(dirname(h.file), { recursive: true });
    h.state.beforeCreate = (id) => {
      const staged = JSON.parse(readFileSync(h.file + "." + id, "utf8"));
      assert.equal(staged.id, id);
      assert.equal(staged.fingerprint, boundary.fingerprint);
    };
    await h.controller.refresh(line);
    const record = JSON.parse(readFileSync(h.file, "utf8"));
    assert.deepEqual(Object.keys(record).sort(), ["count", "expires", "fingerprint", "id", "last"]);
    assert.equal(h.state.deployed[0].names.length, boundary.count);
    assert.deepEqual(h.state.databases.get(record.id), {
      tables: 1,
      applied: [],
      allow: false,
      tag: seal(boundary.fingerprint),
    });
    // The record of the earlier run still names a sealed template this run never touched.
    assert.equal(h.state.databases.get(h.previous.id).tag, seal(boundary.fingerprint));
    assert.equal(readdirSync(join(h.file, "..")).length, 1, "no staging file is left");
  });

  test(`${line}: a failed build keeps the previous record and leaves no new template`, async (t) => {
    let h = harness(t, line);
    h.state.fail = 'TEMPLATE "' + h.source;
    await assert.rejects(h.controller.refresh(line), /injected failure/);
    assert.equal(readFileSync(h.file, "utf8"), JSON.stringify(h.previous));
    h = harness(t, line);
    h.state.fail = "COMMENT ON DATABASE";
    await assert.rejects(h.controller.refresh(line), /injected failure/);
    assert.deepEqual([...h.state.databases.keys()].sort(), [h.previous.id, h.source].sort());
    assert.equal(readFileSync(h.file, "utf8"), JSON.stringify(h.previous));
    h = harness(t, line);
    h.state.duringDeploy = () => {
      h.state.duringDeploy = null;
      throw new Error("migration failed");
    };
    await assert.rejects(h.controller.refresh(line), /migration failed/);
    assert.deepEqual([...h.state.databases.keys()], [h.previous.id, h.source]);
    assert.equal(readFileSync(h.file, "utf8"), JSON.stringify(h.previous));
    h = harness(t, line);
    h.state.extra = ["20260101000000_unknown"];
    await assert.rejects(h.controller.refresh(line), /固定的历史目录不一致/);
    assert.deepEqual([...h.state.databases.keys()], [h.previous.id, h.source]);
    assert.equal(readFileSync(h.file, "utf8"), JSON.stringify(h.previous));
    h = harness(t, line);
    h.state.loseComment = true;
    await assert.rejects(h.controller.refresh(line), /不是本控制器封存的数据库/);
    assert.deepEqual([...h.state.databases.keys()].sort(), [h.previous.id, h.source].sort());
    assert.equal(readFileSync(h.file, "utf8"), JSON.stringify(h.previous));
    h = harness(t, line);
    Object.assign(h.state.databases.get(h.source), { tables: 3 });
    h.state.deployed.length = 0;
    await refuses(h, "模板来源必须是空库", { detail: "and no migration runs" });
    assert.equal(h.state.deployed.length, 0);
    h = harness(t, line);
    Object.assign(h.state.databases.get(h.source), { rows: 2, occupied: "public.organization" });
    await assert.rejects(h.controller.refresh(line), /不能带业务数据/);
    assert.deepEqual([...h.state.databases.keys()], [h.previous.id, h.source]);
    assert.equal(readFileSync(h.file, "utf8"), JSON.stringify(h.previous));
  });
}

for (const line of lines) {
  test(`${line}: migrations after the approved history never enter the template`, async (t) => {
    const later = Array.from({ length: 20 }, (_, i) => "2099010100000" + i + "_later");
    const dir = edited(t, Object.fromEntries(later.map((name) => [name, "SELECT 1;"])));
    const h = harness(t, line, { dbPackageDir: dir });
    await h.controller.refresh(line);
    const deployed = h.state.deployed[0];
    assert.deepEqual(deployed.names, historyAt(boundaryHistory(line)));
    assert.deepEqual(
      deployed.listing,
      [...historyAt(boundaryHistory(line)), "migration_lock.toml"].sort(),
    );
  });
}

test("an unpublished staging file is removed with its own template, other files stay", async (t) => {
  const h = harness(t, "ao");
  const name = basename(h.file);
  const orphan = temporaryDatabase("PlanTemplate");
  const stale = join(h.file, "..", name + "." + orphan);
  h.state.databases.set(orphan, { allow: false, tag: seal(approvedHistory.ao.fingerprint) });
  writeFileSync(stale, JSON.stringify({ ...h.previous, id: orphan }));
  const foreign = join(h.file, "..", name + ".someone-elses");
  writeFileSync(foreign, "not a record");
  const stray = join(h.file, "..", name + "." + temporaryDatabase("PlanTemplate"));
  // The name and the content name different templates.
  writeFileSync(stray, JSON.stringify({ id: "postgres", fingerprint: "f".repeat(64) }));
  const notes = join(h.file, "..", name + ".notes.json");
  writeFileSync(notes, "{}");
  const unrelated = temporaryDatabase("A");
  const untouched = h.file + "." + unrelated;
  h.state.databases.set(unrelated, { allow: false, tag: seal(approvedHistory.ao.fingerprint) });
  writeFileSync(untouched, JSON.stringify({ ...h.previous, id: unrelated }));
  await h.controller.refresh("ao");
  assert.equal(h.state.databases.has(orphan), false, "its own sealed template is dropped");
  assert.equal(existsSync(stale), false);
  assert(h.state.databases.has(unrelated));
  for (const file of [foreign, stray, notes, untouched]) assert.equal(existsSync(file), true, file);
});

test("a staging file that names the published template is left alone", async (t) => {
  const h = harness(t, "ao");
  const kept = h.file + "." + h.previous.id;
  // It appears while the new template is being built, as a crash leftover would.
  h.state.duringDeploy = () =>
    writeFileSync(kept, JSON.stringify({ id: h.previous.id, ...approvedHistory.ao }));
  await h.controller.refresh("ao");
  assert.equal(existsSync(kept), true);
});

test("a staging file that names a template this controller did not seal is kept", async (t) => {
  const h = harness(t, "ao");
  const staged = h.file + "." + temporaryDatabase("PlanTemplate");
  writeFileSync(staged, JSON.stringify({ id: "postgres", fingerprint: "f".repeat(64) }));
  h.state.databases.set("postgres", { allow: true, tag: null });
  const original = console.error;
  console.error = () => {};
  t.after(() => (console.error = original));
  await h.controller.refresh("ao");
  assert.equal(existsSync(staged), true);
  assert.equal(h.state.databases.get("postgres").allow, true);
});

test("clear leaves a record published while it ran", async (t) => {
  const h = harness(t, "ao");
  const fresh = JSON.stringify({
    ...h.previous,
    id: temporaryDatabase("PlanTemplate"),
    expires: 9e15,
  });
  // `clear` checks the template, and a new record lands right after that check.
  const query = h.state.databases.get.bind(h.state.databases);
  let read = 0;
  h.state.databases.get = (id) => {
    if (++read === 1) writeFileSync(h.file, fresh);
    return query(id);
  };
  await assert.rejects(h.controller.clear(), /已被其他操作更改/);
  assert.equal(readFileSync(h.file, "utf8"), fresh);
});

test("clear without a record removes nothing", async (t) => {
  const h = harness(t, "ao");
  rmSync(h.file);
  await assert.rejects(h.controller.clear(), /没有历史迁移模板/);
  assert(h.state.databases.has(h.previous.id));
});

test("the previous template is retired only after the new record is in place", async (t) => {
  const h = harness(t, "ao");
  h.state.fail = "DROP DATABASE";
  await assert.rejects(h.controller.refresh("ao"), (error) => {
    assert.match(error.message, /新记录已发布.*未能删除/);
    return error.cause instanceof Error;
  });
  const record = JSON.parse(readFileSync(h.file, "utf8"));
  assert.notEqual(record.id, h.previous.id);
  assert.equal(h.state.databases.get(record.id)?.tag, seal(approvedHistory.ao.fingerprint));
  assert.ok(h.state.databases.has(h.previous.id), "an unverified template is never dropped");
});

test("a concurrent refresh that publishes first keeps its record and template", async (t) => {
  const h = harness(t, "ao");
  const other = JSON.stringify({ ...h.previous, id: temporaryDatabase("PlanTemplate") });
  h.state.duringDeploy = () => writeFileSync(h.file, other);
  await assert.rejects(h.controller.refresh("ao"), /已被其他刷新更改/);
  assert.equal(readFileSync(h.file, "utf8"), other);
  assert.deepEqual([...h.state.databases.keys()].sort(), [h.previous.id, h.source].sort());
  assert.deepEqual(readdirSync(dirname(h.file)), [basename(h.file)]);
});

test("refresh repeats only after the new template expires again and retires each predecessor", async (t) => {
  const h = harness(t, "ao");
  await h.controller.refresh("ao");
  const first = JSON.parse(readFileSync(h.file, "utf8"));
  // Each refresh runs in its own fresh wrapper database.
  Object.assign(h.state.databases.get(h.source), { tables: 0, applied: [] });
  assert.equal(readdirSync(join(h.file, "..")).length, 1, "no staging file is left");
  h.advance(12 * hour - 1);
  const before = h.snapshot();
  await assert.rejects(h.controller.refresh("ao"), /有效期内/);
  assert.equal(h.snapshot(), before, "a second run changes nothing");
  assert.equal(readFileSync(h.file, "utf8"), JSON.stringify(first));
  h.state.deployed.length = 0;
  h.advance(1);
  await h.controller.refresh("ao");
  const second = JSON.parse(readFileSync(h.file, "utf8"));
  assert.equal(second.expires, first.expires + 12 * hour);
  assert.deepEqual([...h.state.databases.keys()].sort(), [second.id, h.source].sort());
  assert.equal(h.state.deployed.length, 1);
  assert.deepEqual(h.state.deployed[0].names, historyAt(second.last));
});

test("clear drops only a sealed template that the record describes", async (t) => {
  let h = harness(t, "ao");
  await h.controller.clear();
  assert.deepEqual([...h.state.databases.keys()], [h.source]);
  assert.throws(() => readFileSync(h.file));
  h = harness(t, "ao", { database: { tag: "someone else's" } });
  await assert.rejects(h.controller.clear(), /不是本控制器封存的数据库/);
  assert.deepEqual([...h.state.databases.keys()], [h.previous.id, h.source]);
  h = harness(t, "ao", { record: { id: "postgres" } });
  await assert.rejects(h.controller.clear());
  assert.deepEqual([...h.state.databases.keys()], [h.previous.id, h.source]);
  assert.equal(readFileSync(h.file, "utf8"), JSON.stringify(h.previous));
  h = harness(t, "ao");
  h.state.databases.delete(h.previous.id);
  await h.controller.clear();
  assert.throws(() => readFileSync(h.file));
});

test("prepare still builds the whole history of a workspace without later migrations", async (t) => {
  const dir = temporary(t);
  const migrations = join(dir, "prisma/migrations");
  mkdirSync(migrations, { recursive: true });
  writeFileSync(join(migrations, "migration_lock.toml"), 'provider = "postgresql"\n');
  for (const name of ["0001_first", "0002_second"]) {
    mkdirSync(join(migrations, name));
    writeFileSync(join(migrations, name, "migration.sql"), "SELECT 1;");
  }
  const file = join(dir, "record.json");
  const url = "postgres://rakazo:rakazo@127.0.0.1:5541/" + temporaryDatabase("PlanTemplate");
  const deployed = [];
  const state = {
    databases: new Map([[databaseName(url), { tables: 0, applied: [] }]]),
    deployed: [],
    fail: "",
    duringDeploy: null,
    extra: [],
  };
  const controller = prefixController({
    dbPackageDir: dir,
    prefixFile: file,
    url,
    Client: clientFor(state),
    now: () => 5,
    async deploy({ migrationsDir }) {
      deployed.push(migrationsDir);
      state.databases.get(databaseName(url)).applied = migrationNames(migrationsDir);
    },
  });
  const workspaceTemplate = prefixController({
    dbPackageDir: workspace,
    prefixFile: file,
    url,
    Client: clientFor(state),
  });
  state.locked = true;
  await assert.rejects(controller.prepare(), /另一个刷新正在执行/);
  state.locked = false;
  await assert.rejects(workspaceTemplate.prepare(), /不含委托迁移的主工作区/);
  await controller.prepare();
  assert.deepEqual(deployed, [migrations]);
  const record = JSON.parse(readFileSync(file, "utf8"));
  assert.deepEqual(record, {
    id: record.id,
    last: "0002_second",
    count: 2,
    fingerprint: record.fingerprint,
    expires: 5 + 12 * hour,
  });
  assert.match(record.id, /^rakazo_x[a-f0-9]{12}_[a-f0-9]{20}$/);
  assert.equal(record.fingerprint, migrationPrefix(migrations).fingerprint);
  await assert.rejects(controller.prepare(), /已有历史迁移模板/);
  assert.equal(readFileSync(file, "utf8"), JSON.stringify(record));
  // A history that has none of the business tables yet, and one that has only some of them.
  const source = state.databases.get(databaseName(url));
  for (const present of [[], ["public.organization"]]) {
    rmSync(file);
    Object.assign(source, { tables: 0, applied: [], present });
    await controller.prepare();
    assert.match(JSON.parse(readFileSync(file, "utf8")).id, /^rakazo_x/);
  }
  rmSync(file);
  Object.assign(source, { tables: 0, applied: [], present: ["public.organization"], rows: 1 });
  await assert.rejects(controller.prepare(), /不能带业务数据/);
});

test("the command names its usage and refuses a missing wrapper database before connecting", () => {
  const env = { ...process.env, CI_POSTGRES_URL: "" };
  for (const [args, message] of [
    [[], /prepare、clear 或 refresh/],
    [["refresh"], /prepare、clear 或 refresh/],
    [["refresh", "goals"], /prepare、clear 或 refresh/],
    [["clear", "ao"], /prepare、clear 或 refresh/],
    [["refresh", "ao"], /数据库卡/],
    [["prepare"], /数据库卡/],
  ]) {
    const result = spawnSync(process.execPath, [script, ...args], { env, encoding: "utf8" });
    assert.equal(result.status, 1, args.join(" "));
    assert.match(result.stderr, message);
  }
});
