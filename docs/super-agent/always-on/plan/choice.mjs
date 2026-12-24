import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { isMainThread, parentPort, Worker, workerData } from "node:worker_threads";
import { next as available, openLedger } from "./ledger.mjs";
import { hash, loadPlan, read, simulate } from "./plan.mjs";

const N = 5;
if (!isMainThread) {
  const { file, barrier, tx, id } = workerData;
  const db = new DatabaseSync(file);
  db.exec("PRAGMA busy_timeout=5000");
  const free = () => !db.prepare("select * from board where card='A01'").get();
  const seen = !tx && free();
  if (Atomics.add(barrier, 0, 1) + 1 === N) Atomics.notify(barrier, 0);
  else {
    let v = Atomics.load(barrier, 0);
    while (v < N) {
      assert.notEqual(Atomics.wait(barrier, 0, v, 10000), "timed-out");
      v = Atomics.load(barrier, 0);
    }
  }
  if (tx) db.exec("BEGIN IMMEDIATE");
  const win = tx ? free() : seen;
  if (win) db.prepare("insert or replace into board values ('A01', ?)").run(id);
  if (tx) db.exec("COMMIT");
  db.close();
  parentPort.postMessage(win ? 1 : 0);
} else {
  const dir = mkdtempSync(join(tmpdir(), "claim-"));
  try {
    const rows = [];
    for (let round = 1; round <= 5; round++)
      for (const tx of round % 2 ? [false, true] : [true, false]) {
        const file = join(dir, round + "-" + tx);
        const db = new DatabaseSync(file);
        db.exec("create table board(card text primary key, owner integer)");
        const barrier = new Int32Array(new SharedArrayBuffer(4));
        const votes = await Promise.all(
          Array.from(
            { length: N },
            (_, id) =>
              new Promise((res, rej) => {
                const w = new Worker(new URL(import.meta.url), {
                  workerData: { file, tx, barrier, id },
                });
                w.on("message", res);
                w.on("error", rej);
              }),
          ),
        );
        const success = votes.reduce((a, b) => a + b, 0);
        const saved = db.prepare("select * from board").all();
        rows.push({ round, tx, votes, saved });
        assert.equal(saved.length, 1);
        assert.equal(success, tx ? 1 : N);
        db.close();
      }
    const deps = { A01: [], A02: ["B01"], A03: ["A01"], B01: [] };
    const lane = ["A01", "A02", "A03"];
    const done = new Set(["A01"]);
    const first = () => lane.find((id) => !done.has(id));
    const ready = (id) => deps[id].every((k) => done.has(k));
    const control = ready(first()) ? first() : null;
    const next = () => lane.find((id) => !done.has(id) && ready(id));
    const candidate = next();
    done.add("A03");
    done.add("B01");
    const catchUp = next();
    assert.deepEqual([control, candidate, catchUp], [null, "A03", "A02"]);
    const base = loadPlan();
    const ledger = openLedger(base, ":memory:");
    const claim = ledger.apply({ op: "claim", id: "A01", actor: "A", rev: 0 });
    const fixed = ledger.members();
    ledger.joinMember("F", ["A"]);
    const { id } = ledger.add(JSON.parse(read("addition-example.json")));
    const expanded = ledger.plan();
    const scale = {
      previousMembers: fixed.size,
      fixedAllowsF: fixed.has("F"),
      registeredAllowsF: available(expanded, ledger.state(), "F", ledger.members()).ready.includes(
        id,
      ),
      fullPlanMatches: base.stamp === hash(JSON.stringify(expanded.cards.map((c) => c.text))),
      claimedSpecMatches: claim.cardHash === hash(expanded.map.get("A01").text),
      unchangedHistory: ledger.history("A01").length === 1,
    };
    assert(!scale.fixedAllowsF && scale.registeredAllowsF);
    assert(!scale.fullPlanMatches && scale.claimedSpecMatches && scale.unchangedHistory);
    ledger.close();
    const dbVersion = new DatabaseSync(":memory:");
    const sqlite = dbVersion.prepare("select sqlite_version() as v").get().v;
    dbVersion.close();
    console.log(
      JSON.stringify(
        {
          node: process.version,
          os: process.platform,
          arch: process.arch,
          sqlite,
          scale,
          schedule: {
            plan: base.stamp,
            numeric: simulate(base, "id").length,
            priority: base.waves.length,
          },
          rows,
          skip: { deps, control, candidate, catchUp },
        },
        null,
        2,
      ),
    );
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}
