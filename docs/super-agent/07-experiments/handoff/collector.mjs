import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
import { validateDatabase } from "../../always-on/plan/agents/pg.mjs";

const { Client } = createRequire(new URL("../../../../packages/db/package.json", import.meta.url))(
  "pg",
);
const script = fileURLToPath(import.meta.url);
async function transaction(url, fn) {
  const client = new Client({
    connectionString: validateDatabase(url, "A"),
    connectionTimeoutMillis: 5000,
  });
  await client.connect();
  try {
    await client.query("BEGIN");
    await client.query("SET LOCAL lock_timeout = '5s'");
    const value = await fn(client);
    await client.query("COMMIT");
    return value;
  } catch (e) {
    await client.query("ROLLBACK");
    throw e;
  } finally {
    await client.end();
  }
}
async function receive({ reader, rows, revision, crash }) {
  assert(["Alpha", "Beta"].includes(reader));
  assert(Array.isArray(rows) && rows.length >= 1 && rows.length <= 2);
  const result = await transaction(process.env.DATABASE_URL, async (db) => {
    const current = await db.query(
      "select revision, joined from handoff_lab.plan where task='report' for update",
    );
    const plan = current.rows[0];
    if (revision !== plan.revision) return { kind: "stale" };
    const saved = await db.query(
      "insert into handoff_lab.parts(task,revision,reader,part) values('report',$1,$2,$3::jsonb) on conflict do nothing returning reader",
      [revision, reader, JSON.stringify(rows)],
    );
    if (!saved.rowCount) {
      const existing = await db.query(
        "select part=$3::jsonb as same from handoff_lab.parts where task='report' and revision=$1 and reader=$2",
        [revision, reader, JSON.stringify(rows)],
      );
      return { kind: existing.rows[0].same ? "duplicate" : "conflict" };
    }
    const { rows: parts } = await db.query(
      "select reader,part from handoff_lab.parts where task='report' and revision=$1 order by reader",
      [revision],
    );
    if (parts.length < 2) return { kind: "waiting" };
    const cas = await db.query(
      "update handoff_lab.plan set joined=true where task='report' and revision=$1 and joined=false returning task",
      [revision],
    );
    assert.equal(cas.rowCount, 1);
    return { kind: "joined", values: parts.flatMap((v) => v.part) };
  });
  if (crash) {
    assert.equal(result.kind, "waiting");
    process.kill(process.pid, "SIGKILL");
  }
  return result;
}
if (process.argv[1] === script) {
  let data = "";
  for await (const buf of process.stdin) data += buf;
  process.stdout.write(JSON.stringify(await receive(JSON.parse(data))));
}
function run(input) {
  return new Promise((resolve, reject) => {
    const proc = spawn(process.execPath, [script], {
      env: { PATH: process.env.PATH, DATABASE_URL: process.env.DATABASE_URL, NODE_ENV: "test" },
      stdio: ["pipe", "pipe", "pipe"],
      timeout: 25000,
    });
    let out = "",
      err = "";
    proc.stdout.on("data", (b) => (out += b));
    proc.stderr.on("data", (b) => (err += b));
    proc.once("error", reject);
    proc.once("close", (code, signal) => {
      if (signal === "SIGKILL" && input.crash && out === "") return resolve({ kind: "killed" });
      if (code !== 0)
        return reject(
          Error(
            "collector " +
              (signal || code) +
              " " +
              err.split("\n").filter((v) => v.startsWith("error:") && !v.includes("://"))[0],
          ),
        );
      try {
        resolve(JSON.parse(out));
      } catch (error) {
        reject(error);
      }
    });
    proc.stdin.end(JSON.stringify(input));
  });
}
export async function durableJoin(log) {
  await transaction(process.env.DATABASE_MIGRATION_URL, (db) =>
    db.query(`
 CREATE SCHEMA handoff_lab;
 CREATE TABLE handoff_lab.plan(
 task text primary key, revision integer not null, joined boolean not null default false,unique(task,revision));
 CREATE TABLE handoff_lab.parts(
 task text,revision integer,reader text check(reader in ('Alpha','Beta')),part jsonb not null,
 primary key(task,revision,reader),foreign key(task,revision) references handoff_lab.plan(task,revision));
 INSERT INTO handoff_lab.plan(task,revision) values('report',1);
 GRANT USAGE ON SCHEMA handoff_lab TO rakazo_app;
 GRANT SELECT, UPDATE(joined) ON handoff_lab.plan TO rakazo_app;
 GRANT SELECT, INSERT ON handoff_lab.parts TO rakazo_app;
 `),
  );
  const state = {};
  log.collector = state;
  // This promise only serializes the injected crash. The database owns every accepted row.
  let before = Promise.resolve();
  let first = true;
  async function accept(reader, rows) {
    const input = { reader, rows, revision: 1 };
    if (first) {
      first = false;
      state.first = reader;
      state.interrupt = (await run({ ...input, crash: true })).kind;
      state.replay = (await run(input)).kind;
      state.mismatch = (await run({ ...input, rows: [{ source: "unexpected" }] })).kind;
      state.obsolete = (await run({ ...input, revision: 0 })).kind;
      assert.deepEqual(
        [state.interrupt, state.replay, state.mismatch, state.obsolete],
        ["killed", "duplicate", "conflict", "stale"],
      );
      return null;
    }
    const pair = await Promise.all([run(input), run(input)]);
    state.competition = pair.map((x) => x.kind).sort();
    assert.deepEqual(state.competition, ["duplicate", "joined"]);
    const row = await transaction(
      process.env.DATABASE_URL,
      async (db) =>
        (
          await db.query(
            "SELECT count(*)::int AS records, bool_and(joined) AS joined FROM handoff_lab.plan JOIN handoff_lab.parts USING(task,revision)",
          )
        ).rows[0],
    );
    state.committed = row;
    assert.deepEqual(row, { records: 2, joined: true });
    return pair.find((x) => x.kind === "joined").values;
  }
  return (reader, rows) => {
    const next = before.then(() => accept(reader, rows));
    before = next.then(
      () => undefined,
      () => undefined,
    );
    return next;
  };
}
