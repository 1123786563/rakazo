import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { claim, deliver, finish, work } from "../../always-on/lab/engine.mjs";
import { Pool, tx } from "../../always-on/lab/postgres.mjs";
import { state } from "../../always-on/lab/recovery.mjs";
import { goal, one, seed } from "../../always-on/lab/seed.mjs";
import { privateUrl } from "./database.mjs";
import { policy, prepare } from "./policies.mjs";
import { decide, identity, instant, kill, sink } from "./sink.mjs";

function readAction(pool, id) {
  return one(
    pool,
    "SELECT batch_id AS run, action_id AS key, request_hash AS digest, state, receipt_ref AS proof FROM ao.actions WHERE goal_id=$1",
    [id],
  );
}
async function takeover(pool, id, fence) {
  const { run } = await readAction(pool, id);
  const job = { id, run, fence };
  assert.equal(await claim(pool, job), null);
  const expired = await pool.query(
    `UPDATE runs SET "leaseExpiresAt"=clock_timestamp()-interval '1 second'
   WHERE id=$1 AND "leaseFence"=$2 AND status='running'`,
    [run, fence],
  );
  assert.equal(expired.rowCount, 1);
  const lease = await claim(pool, job);
  assert.equal(lease.fence, fence + 1);
  return await work(pool, lease);
}
async function markReceived(pool, lease, prior, cut) {
  return tx(pool, async (db) => {
    const valid = await one(
      db,
      `SELECT id FROM runs WHERE id=$1 AND "leaseFence"=$2 AND "leaseOwner"=$3
    AND "leaseExpiresAt">clock_timestamp() AND status='running' FOR UPDATE`,
      [lease.run, lease.fence, lease.worker],
    );
    assert(valid);
    const row = await db.query(
      `UPDATE ao.actions SET state='confirmed',receipt_ref='sink:1'
    WHERE goal_id=$1 AND action_id=$2 AND batch_id=$3 AND request_hash=$4 AND state='sending'`,
      [lease.id, prior.key, lease.run, prior.digest],
    );
    assert.equal(row.rowCount, 1);
    if (cut) kill();
  });
}
async function second([id, path, folder, mode]) {
  const pool = new Pool({ connectionString: privateUrl(), max: 1 });
  const api = await policy(folder);
  const lease = await takeover(pool, id, 1);
  const prior = await readAction(pool, id);
  const s = sink(path);
  assert.equal(decide(api, s, "lookup", prior), "done");
  s.close();
  await markReceived(pool, lease, prior, mode === "precommit");
  if (mode === "postcommit") kill();
  assert.equal(mode, "finalizing");
  await finish(pool, lease, { precommit: kill });
  throw Error("second kill missed");
}
function crash(script, args) {
  const child = spawnSync(
    process.execPath,
    [fileURLToPath(new URL(script, import.meta.url)), ...args],
    {
      env: { PATH: process.env.PATH, TZ: "UTC", DATABASE_URL: privateUrl() },
      encoding: "utf8",
      timeout: 20000,
    },
  );
  assert(!child.error);
  assert.equal(
    child.signal,
    "SIGKILL",
    child.stderr.replaceAll(privateUrl(), "[lab]").slice(0, 240),
  );
  return child.signal;
}
export async function twice(h) {
  const dir = mkdtempSync(join(process.argv[3], "twice-"));
  const folder = join(dir, "policy");
  const { manifest } = await prepare(folder);
  const api = await policy(folder);
  const actor = await seed(h.pool),
    trials = [];
  for (let round = 1; round <= 3; round++)
    for (const mode of ["precommit", "postcommit", "finalizing"]) {
      const id = await goal(h.pool, actor);
      const path = mkdtempSync(join(dir, "case-"));
      const first = crash("paired.mjs", [id, path, folder, "lookup", "after"]);
      const second = crash("twice.mjs", [id, path, folder, mode]);
      const prior = await readAction(h.pool, id);
      const before = await state(h.pool, id);
      assert(before.fence === 2 && before.terminal === 0 && before.backups === 1);
      assert.equal(prior.state, mode === "precommit" ? "sending" : "confirmed");
      const lease = await takeover(h.pool, id, 2);
      const s = sink(path);
      const active = identity(api);
      assert(prior.key === active.key && prior.digest === active.digest);
      if (prior.state === "confirmed") {
        assert.equal(prior.proof, "sink:1");
        assert.equal(
          api.chooseEffectRecovery(
            { state: "confirmed", receipt: "confirmed" },
            { lookup: false, readPermitted: false, writePermitted: false, dedupUntil: null },
            instant,
          ),
          "done",
        );
      } else {
        assert.equal(prior.proof, null);
        assert.equal(decide(api, s, "lookup", prior), "done");
        await markReceived(h.pool, lease, prior, false);
      }
      const report = s.report();
      s.close();
      const settled = await finish(h.pool, lease);
      assert.equal(await deliver(h.pool, settled.delivery), 1);
      const after = await state(h.pool, id);
      const final = await readAction(h.pool, id);
      assert.equal(final.state, "confirmed");
      assert(
        after.fence === 3 &&
          after.observations === 1 &&
          after.accepted === 1 &&
          after.terminal === 1 &&
          after.backups === 0,
      );
      assert(
        report.posts === 1 &&
          report.effects === 1 &&
          report.lookups === (mode === "precommit" ? 2 : 1),
      );
      trials.push({ round, mode, first, second, receipt: prior.state, before, after, ...report });
    }
  return { manifest, trials };
}
if (import.meta.main) await second(process.argv.slice(2));
