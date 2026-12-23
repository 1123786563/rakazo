// Run with Node 24+. Only synthetic events in a temporary database.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";

const [, script, path, mode, point] = process.argv;
if (path) {
  const db = new DatabaseSync(path);
  function crash(at) {
    if (point === at) process.kill(process.pid, "SIGKILL");
  }
  db.exec("BEGIN; INSERT OR IGNORE INTO inbox VALUES (1,0)");
  if (mode === "atomic") db.exec("INSERT INTO backup VALUES (1)");
  db.exec("COMMIT");
  crash("accepted");
  if (mode === "split") db.exec("INSERT INTO backup VALUES (1)");
  db.exec("BEGIN; INSERT INTO result VALUES (1)");
  crash("mid-write");
  db.exec("INSERT INTO outbox VALUES (1); UPDATE inbox SET done=1; COMMIT");
  crash("before-cleanup");
} else {
  const dir = mkdtempSync(join(tmpdir(), "inbox-"));
  try {
    for (const variant of ["split", "atomic"]) {
      for (const at of ["accepted", "mid-write", "before-cleanup"]) {
        const file = join(dir, variant + at);
        let db = new DatabaseSync(file);
        db.exec(
          "CREATE TABLE inbox(id INTEGER PRIMARY KEY, done INTEGER); CREATE TABLE backup(id INTEGER PRIMARY KEY); CREATE TABLE result(id INTEGER PRIMARY KEY); CREATE TABLE outbox(id INTEGER PRIMARY KEY)",
        );
        db.close();
        const child = spawnSync(process.execPath, [script, file, variant, at]);
        assert.equal(child.signal, "SIGKILL", String(child.stderr));
        db = new DatabaseSync(file);
        // Simulate backup delivery twice. No periodic scan.
        for (let i = 0; i < 2; i++) {
          db.exec("BEGIN IMMEDIATE");
          if (db.prepare("SELECT id FROM backup JOIN inbox USING(id) WHERE done=0").get()) {
            db.exec(
              "INSERT INTO result VALUES (1); INSERT INTO outbox VALUES (1); UPDATE inbox SET done=1",
            );
          }
          db.exec("COMMIT");
        }
        const counts = ["inbox WHERE done=1", "result", "outbox"].map(
          (table) => db.prepare("SELECT count(*) AS n FROM " + table).get().n,
        );
        console.log(variant, at, counts);
        assert.deepEqual(counts, Array(3).fill(variant === "split" && at === "accepted" ? 0 : 1));
        db.close();
      }
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}
