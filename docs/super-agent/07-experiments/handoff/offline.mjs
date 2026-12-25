import assert from "node:assert/strict";
import { fork } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { once } from "node:events";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { fileURLToPath } from "node:url";

const binary = createRequire(resolve("apps/desktop/package.json"))("electron");
const dir = mkdtempSync(join(tmpdir(), "desktop-resource-"));
const local = join(dir, "source.txt");
const db = new DatabaseSync(join(dir, "checkpoint.db"));
const facts = [];
const hash = (text) => createHash("sha256").update(text).digest("hex");
const initial = "合成工作区资料 1",
  changed = "合成工作区资料 2";
const set = (phase) => {
  db.prepare("update step set phase=? where id=1").run(phase);
  facts.push(phase);
};
const state = () => db.prepare("select * from step").get();
async function start() {
  const key = randomUUID();
  const child = fork(fileURLToPath(new URL("device-main.cjs", import.meta.url)), [], {
    execPath: binary,
    env: { HOME: process.env.HOME, PATH: process.env.PATH, LAB_PROFILE: dir, LAB_KEY: key },
    stdio: ["ignore", "ignore", "inherit", "ipc"],
  });
  const [port] = await Promise.race([
    once(child, "message"),
    once(child, "exit").then(() => {
      throw Error("desktop unavailable");
    }),
  ]);
  return {
    key,
    read: (auth = key) =>
      fetch("http://127.0.0.1:" + port + "/read", {
        method: "POST",
        headers: { authorization: auth, "if-match": state().version },
        signal: AbortSignal.timeout(3000),
      }),
    async quit() {
      const done = once(child, "exit");
      child.send("quit");
      await done;
    },
  };
}
let active;
try {
  db.exec("create table step(id integer primary key,phase text,version text,receipt text)");
  db.prepare("insert into step values(1,'ready',?,null)").run(hash(initial));
  writeFileSync(local, initial);
  active = await start();
  const old = active;
  const first = await old.read();
  assert.equal(await first.text(), initial);
  await old.quit();
  active = null;
  await assert.rejects(old.read(), (e) => e.cause?.code === "ECONNREFUSED");
  set("waiting_resource");
  assert.equal(state().receipt, null);
  writeFileSync(local, changed);
  active = await start();
  const denied = await active.read(old.key);
  assert.equal(denied.status, 403);
  const mismatch = await active.read();
  assert.equal(mismatch.status, 412);
  set("waiting_input");
  db.prepare("update step set version=? where id=1 and phase='waiting_input'").run(hash(changed));
  set("running");
  const latest = await active.read();
  assert.equal(latest.status, 200);
  const bytes = await latest.text();
  assert.equal(bytes, changed);
  const finish = db.prepare(
    "update step set phase='completed',receipt=? where id=1 and phase='running' and receipt is null and version=?",
  );
  const commits = [1, 2].map(() => finish.run(hash(bytes), hash(bytes)).changes);
  assert.deepEqual(commits, [1, 0]);
  facts.push(state().phase);
  console.log(
    JSON.stringify(
      {
        facts,
        offline: "ECONNREFUSED",
        oldGrant: denied.status,
        staleVersion: mismatch.status,
        reacquired: latest.status,
        commits,
        receipt: state().receipt,
      },
      null,
      2,
    ),
  );
} finally {
  if (active) await active.quit();
  db.close();
  rmSync(dir, { recursive: true, force: true });
}
