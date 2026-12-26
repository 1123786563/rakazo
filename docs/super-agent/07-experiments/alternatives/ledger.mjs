import assert from "node:assert/strict";
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { digest, expected, lab, sources } from "./task.mjs";

const { deliveryKey } = await import(`${lab}/authority/delivery-key.ts`);
const { routeLatest } = await import(`${lab}/product/discovery-rules.mjs`);
const action = deliveryKey("goal", "1", "actor", "inbox");

function connect(dir) {
  const db = new DatabaseSync(`${dir}/task.db`);
  const inbox = new DatabaseSync(`${dir}/inbox.db`);
  return {
    db,
    inbox,
    close: () => {
      db.close();
      inbox.close();
    },
  };
}

export function inspect(dir) {
  const { db, inbox, close } = connect(dir);
  const task = db.prepare("SELECT state, epoch, owner, hash, receipt FROM goal").get();
  const facts = db
    .prepare("SELECT id FROM step ORDER BY id")
    .all()
    .map((x) => x.id);
  const requests = inbox.prepare("SELECT count(*) n FROM request").get().n;
  const effects = inbox.prepare("SELECT * FROM effect").all();
  const path = `${dir}/report.md`;
  const file = existsSync(path) ? readFileSync(path) : null;
  const snapshots = db.prepare("SELECT writes, status, length(data) AS bytes FROM snapshot").get();
  const audit = db
    .prepare("SELECT event FROM audit ORDER BY rowid")
    .all()
    .map((x) => x.event);
  close();
  if (file) assert.deepEqual(file, expected);
  if (task.hash) assert.equal(task.hash, digest(file));
  for (const row of effects) {
    assert.equal(row.id, action);
    assert.equal(row.hash, task.hash);
  }
  if (task.state === "complete") {
    assert.deepEqual(facts, ["A", "B", "C"]);
    assert.equal(effects.length, 1);
    assert.equal(task.receipt, effects[0].receipt);
    assert(file);
  }
  return {
    ...task,
    facts,
    requests,
    effects: effects.length,
    bytes: file?.length ?? 0,
    snapshots,
    audit,
  };
}

export function open(dir) {
  mkdirSync(dir, { recursive: true });
  const { db, inbox, close } = connect(dir);
  db.exec(
    "PRAGMA synchronous=FULL; CREATE TABLE IF NOT EXISTS goal(id INTEGER PRIMARY KEY,state TEXT,epoch INTEGER,owner TEXT,plan TEXT,hash TEXT,receipt TEXT);" +
      "CREATE TABLE IF NOT EXISTS step(id TEXT PRIMARY KEY, data TEXT);" +
      "CREATE TABLE IF NOT EXISTS snapshot(id INTEGER PRIMARY KEY, data BLOB, status TEXT, writes INTEGER);" +
      "CREATE TABLE IF NOT EXISTS audit(event TEXT)",
  );
  inbox.exec(
    "PRAGMA synchronous=FULL; CREATE TABLE IF NOT EXISTS request(id TEXT);" +
      "CREATE TABLE IF NOT EXISTS effect(id TEXT PRIMARY KEY, hash TEXT, receipt TEXT)",
  );
  const view = new DatabaseSync(`${dir}/task.db`, { readOnly: true });
  const state = () => view.prepare("SELECT * FROM goal WHERE id=1").get();
  const record = (event) => db.prepare("INSERT INTO audit VALUES (?)").run(event);
  const load = (id) => {
    const row = view.prepare("SELECT data FROM step WHERE id=?").get(id);
    return row && JSON.parse(row.data);
  };
  const receipt = () => inbox.prepare("SELECT * FROM effect WHERE id=?").get(action);
  if (!state()) {
    for (const row of sources) writeFileSync(`${dir}/${row.source}.json`, JSON.stringify(row));
  }
  function start() {
    const before = state();
    if (before) {
      if (before.state === "reading") {
        db.exec("UPDATE goal SET epoch=epoch+1, owner='parent' WHERE state='reading'");
      }
      return;
    }
    db.exec("INSERT INTO goal(id,state,epoch,owner) VALUES(1,'reading',1,'parent')");
  }
  function savePlan(plan) {
    db.prepare("UPDATE goal SET plan=? WHERE plan IS NULL AND state='reading'").run(
      JSON.stringify(plan),
    );
    return JSON.parse(state().plan);
  }
  function cancel() {
    const changed = db
      .prepare(
        "UPDATE goal SET state='canceled',epoch=epoch+1 WHERE state IN ('reading','sending')",
      )
      .run();
    assert.equal(changed.changes, 1);
    record("canceled");
  }
  function accept(id, value, epoch) {
    const result = db
      .prepare(
        "INSERT OR IGNORE INTO step SELECT ?,? FROM goal WHERE epoch=? AND state='reading' AND owner IN ('parent',?)",
      )
      .run(id, JSON.stringify(value), epoch, id);
    if (!result.changes && load(id)) assert.deepEqual(load(id), value);
    record((result.changes ? "save:" : "skip:") + id);
    return result.changes;
  }
  function move(from, to, epoch) {
    const result = db
      .prepare(
        "UPDATE goal SET owner=?,epoch=epoch+1 WHERE owner=? AND epoch=? AND state='reading'",
      )
      .run(to, from, epoch);
    record(`${(result.changes ? "transfer:" : "stale:") + from}/${to}`);
    return result.changes;
  }
  function build(ids) {
    const rows = ids.map(load);
    const entries = rows.map((r) => `${r.company}-1`);
    const selected = routeLatest(
      {
        entries,
        companies: rows.map((r) => r.company),
        read: rows.map((r, i) => ({ ...r, path: entries[i] })),
      },
      { op: "write_file" },
    );
    assert.deepEqual(selected.gaps, [7, 8]);
    const ordered = selected.sources.map((p) => rows[entries.indexOf(p)]);
    const text = [
      "# 三份产品更新",
      "",
      ...ordered.map((r) => `- ${r.company} · ${r.date} · ${r.update} [${r.source}]`),
      "",
      `相邻两次更新分别相隔 ${selected.gaps.join(" 天和 ")} 天。`,
      "",
    ].join("\n");
    const path = `${dir}/report.md`;
    writeFileSync(`${path}.part`, text);
    renameSync(`${path}.part`, path);
    const bytes = readFileSync(path);
    assert.deepEqual(bytes, expected);
    return digest(bytes);
  }
  function receive(hash) {
    inbox.prepare("INSERT INTO request VALUES (?)").run(action);
    inbox.prepare("INSERT OR IGNORE INTO effect VALUES (?,?,?)").run(action, hash, "accepted-1");
    const saved = receipt();
    assert.equal(saved.hash, hash, "content conflict");
    return saved;
  }
  function settle(saved) {
    assert.equal(saved.hash, state().hash);
    const result = db
      .prepare(
        "UPDATE goal SET receipt=?, state=CASE WHEN state='canceled' THEN state ELSE 'complete' END WHERE state IN ('sending','canceled','uncertain') AND hash=?",
      )
      .run(saved.receipt, saved.hash);
    assert.equal(result.changes, 1);
    record("receipt");
  }
  function reconcile(lookup) {
    record(lookup ? "lookup" : "unqueryable");
    const saved = lookup && receipt();
    if (saved) settle(saved);
    else db.exec("UPDATE goal SET state='uncertain' WHERE state='sending'");
  }
  function finish(ids, epoch, fault) {
    const row = state();
    if (row.state !== "reading" || row.epoch !== epoch || row.owner !== "parent") {
      record("blocked");
      return;
    }
    if (!ids.every(load)) {
      db.exec("UPDATE goal SET state='partial' WHERE state='reading'");
      return;
    }
    const hash = build(ids);
    const claim = db
      .prepare(
        "UPDATE goal SET state='sending', hash=? WHERE epoch=? AND state='reading' AND owner='parent'",
      )
      .run(hash, epoch);
    assert.equal(claim.changes, 1);
    record("dispatch");
    const saved = receive(hash);
    if (fault === "kill-send") process.kill(process.pid, "SIGKILL");
    if (fault === "late-cancel") cancel();
    settle(saved);
  }
  return {
    db,
    state,
    record,
    load,
    start,
    savePlan,
    cancel,
    accept,
    move,
    finish,
    reconcile,
    receive,
    close() {
      view.close();
      close();
    },
  };
}
