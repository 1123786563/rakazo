import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";

const [file, key, digest, reportPath, inject] = process.argv.slice(2);
assert.equal(createHash("sha256").update(readFileSync(reportPath)).digest("hex"), digest);
const db = new DatabaseSync(file);
db.exec(
  "PRAGMA synchronous=FULL; CREATE TABLE IF NOT EXISTS received (id TEXT PRIMARY KEY, digest TEXT NOT NULL); CREATE TABLE IF NOT EXISTS requests (id TEXT NOT NULL)",
);
db.prepare("INSERT INTO requests VALUES (?)").run(key);
db.prepare("INSERT INTO received VALUES (?,?) ON CONFLICT DO NOTHING").run(key, digest);
const row = db.prepare("SELECT digest FROM received WHERE id=?").get(key);
assert.equal(row.digest, digest);
db.close();
if (inject === "crash") process.kill(process.pid, "SIGKILL");
else process.stdout.write(row.digest);
