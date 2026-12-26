import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { pathToFileURL } from "node:url";
import pg from "pg";
import { deliveryKey } from "./delivery-key.ts";
import { goalJobKey } from "./goal-job-key.ts";
import { assertLeaseHeld, heldLeases, LeaseHeldError, withLease } from "./leases.ts";

const [helper, integration, outbox] = process.argv.slice(2);
const { validateDatabase } = await import(pathToFileURL(helper).href);
const url = validateDatabase(process.env.DATABASE_URL, "outbox-handoff-lab");
const pool = new pg.Pool({ connectionString: url });
const sql = (query, values = []) => pool.query(query, values);
const leaseClient = (db) => ({
  async $queryRaw(strings, ...values) {
    const statement = strings.map((part, index) => (index ? `$${index}${part}` : part)).join("");
    const result = await db.query(statement, values);
    return result.rows;
  },
});
const work = "outbox:fixture";
const key = ["g1", "rk1", "owner1", "inbox"];
const matches = '"goalId" = $1 AND "deliveryKey" = $2 AND "recipientKey" = $3 AND "channel" = $4';
const delivery = async () => (await sql(`SELECT * FROM goal_outbox WHERE ${matches}`, key)).rows[0];
const jobCount = async () => (await sql("SELECT count(*) FROM fixture_jobs")).rows[0].count;
const record = (name, value) =>
  process.stdout.write(
    `${JSON.stringify({ name, value }, (_, element) =>
      typeof element === "bigint" ? String(element) : element,
    )}\n`,
  );

try {
  const { server_version_num: version } = (await sql("SHOW server_version_num")).rows[0];
  record("inputs", { integration, outbox, postgresMajor: Math.trunc(Number(version) / 10000) });
  await sql(`CREATE TABLE goals(id text primary key, "readVersion" bigint, revision bigint NOT NULL DEFAULT 1, "checkpointVersion" bigint NOT NULL DEFAULT 0);
    CREATE TABLE goal_actions("goalId" text NOT NULL,"actionId" text NOT NULL, PRIMARY KEY("goalId","actionId"));
    CREATE FUNCTION app_rls_bypass() RETURNS boolean LANGUAGE sql STABLE AS $$ SELECT false $$;
    CREATE TABLE fixture_jobs(key text primary key, attempt bigint NOT NULL, due timestamptz NOT NULL);
    INSERT INTO goals VALUES ('g1', null, 17, 8), ('g2', null, 30, 21);`);
  for (const name of ["leases", "journal", "outbox"])
    await sql(await readFile(new URL(`./${name}.sql`, import.meta.url), "utf8"));
  await sql(`INSERT INTO goal_outbox ("goalId","deliveryKey","recipientKey","channel",generation,"grantEpoch","payloadHash","notBefore",state)
    VALUES ('g1','rk1','owner1','inbox',1,1,'digest-1',clock_timestamp(),'pending');`);

  await assert.rejects(
    sql(`UPDATE goal_outbox SET state = 'sending' WHERE ${matches}`, key),
    (error) => error.code === "23514" && error.constraint === "goal_outbox_sending_check",
  );
  record("sending_without_deadline", "23514");

  const processEntered = Promise.withResolvers();
  const startWrite = Promise.withResolvers();
  const firstCheckpoint = Promise.withResolvers();
  const releaseFirst = Promise.withResolvers();
  const run = withLease(leaseClient(pool), work, { ttlMs: 15000 }, async (lease) => {
    processEntered.resolve(lease.fence);
    await startWrite.promise;
    const tx = await pool.connect();
    try {
      await tx.query("BEGIN");
      await assertLeaseHeld(leaseClient(tx), lease);
      const row = (
        await tx.query(
          "UPDATE goal_outbox SET state = 'sending', attempt = attempt + 1, \"leaseUntil\" = clock_timestamp() + interval '1 minute' WHERE " +
            matches +
            " AND state = 'pending' RETURNING attempt, \"leaseUntil\"",
          key,
        )
      ).rows[0];
      await tx.query(
        "INSERT INTO fixture_jobs VALUES ('first', $1, $2::timestamptz + interval '30 seconds')",
        [row.attempt, row.leaseUntil],
      );
      firstCheckpoint.resolve({ fence: lease.fence, row });
      try {
        await releaseFirst.promise;
      } finally {
        await tx.query("COMMIT");
      }
      return lease.fence;
    } catch (error) {
      firstCheckpoint.reject(error);
      await tx.query("ROLLBACK");
      throw error;
    } finally {
      tx.release();
    }
  });
  try {
    const firstProcessFence = await processEntered.promise;
    assert.equal((await heldLeases(leaseClient(pool), [work])).size, 1);
    await assert.rejects(
      withLease(leaseClient(pool), work, { ttlMs: 15000 }, async () => {}),
      LeaseHeldError,
    );
    startWrite.resolve();
    const { fence, row } = await firstCheckpoint.promise;
    assert.equal(fence, firstProcessFence);
    assert.equal((await delivery()).state, "pending");
    assert.equal(await jobCount(), "0");
    assert.equal((await heldLeases(leaseClient(pool), [work])).size, 1);
    record("before_commit", {
      state: "pending",
      jobs: 0,
      processLease: "visible",
      overlap: "LeaseHeldError",
      fence,
      attemptHidden: row.attempt,
    });
  } finally {
    startWrite.resolve();
    releaseFirst.resolve();
  }
  const firstFence = await run;
  const persisted = await delivery();
  assert.equal(persisted.state, "sending");
  assert.equal(persisted.attempt, "1");
  assert.equal(await jobCount(), "1");
  assert.equal((await heldLeases(leaseClient(pool), [work])).size, 0);
  const secondFence = await withLease(
    leaseClient(pool),
    work,
    { ttlMs: 15000 },
    async (lease) => lease.fence,
  );
  assert(secondFence > firstFence);
  record("after_commit_and_callback", {
    state: persisted.state,
    attempt: persisted.attempt,
    deadlinePersisted: !!persisted.leaseUntil,
    jobs: 1,
    processLease: "released",
    firstFence,
    secondFence,
  });

  await assert.rejects(
    withLease(leaseClient(pool), work, { ttlMs: 15000 }, async (lease) => {
      const tx = await pool.connect();
      try {
        await tx.query("BEGIN");
        await assertLeaseHeld(leaseClient(tx), lease);
        await tx.query(
          `UPDATE goal_outbox SET state = 'uncertain', "leaseUntil" = NULL WHERE ${matches}`,
          key,
        );
        await tx.query("INSERT INTO fixture_jobs VALUES ('rolled-back', 2, clock_timestamp())");
        await tx.query("ROLLBACK");
        throw new Error("fixture rollback");
      } finally {
        tx.release();
      }
    }),
    /fixture rollback/,
  );
  assert.equal(await jobCount(), "1");
  assert.equal((await delivery()).state, "sending");
  assert.equal((await heldLeases(leaseClient(pool), [work])).size, 0);
  record("rolled_back_claim", { state: "sending", jobs: 1, processLease: "released" });

  // Control the server-side deadline in the fixture rather than waiting or racing timers.
  await sql(
    "UPDATE goal_outbox SET \"leaseUntil\" = clock_timestamp() - interval '1 millisecond' WHERE " +
      matches,
    key,
  );
  const expired = await sql(
    "UPDATE goal_outbox SET state = 'uncertain', \"leaseUntil\" = NULL WHERE " +
      matches +
      " AND attempt = 1 AND state = 'sending' AND \"leaseUntil\" <= clock_timestamp()",
    key,
  );
  assert.equal(expired.rowCount, 1);
  const replay = await sql(
    "UPDATE goal_outbox SET state = 'sending', attempt = 2, \"leaseUntil\" = clock_timestamp()+interval '1 minute' WHERE " +
      matches +
      " AND state IN ('pending','deferred')",
    key,
  );
  assert.equal(replay.rowCount, 0);
  const staleEvidence = await sql(
    "UPDATE goal_outbox SET state = 'confirmed', \"receiptRef\" = 'stale' WHERE " +
      matches +
      " AND state = 'uncertain' AND attempt = 0",
    key,
  );
  assert.equal(staleEvidence.rowCount, 0);
  const sameEvidence = await sql(
    "UPDATE goal_outbox SET state = 'confirmed', \"receiptRef\" = 'receipt-1' WHERE " +
      matches +
      " AND state = 'uncertain' AND attempt = 1",
    key,
  );
  assert.equal(sameEvidence.rowCount, 1);
  record("deadline_and_receipts", {
    expired: expired.rowCount,
    blindReplay: replay.rowCount,
    sameAttemptReceipt: sameEvidence.rowCount,
    staleReceipt: staleEvidence.rowCount,
    finalReceipt: (await delivery()).receiptRef,
  });

  await sql(`INSERT INTO goal_outbox ("goalId","deliveryKey","recipientKey","channel",generation,"grantEpoch","payloadHash","notBefore",state)
    VALUES ('g1','rk-race','owner1','inbox',1,1,'digest-2',clock_timestamp(),'pending');`);
  const contenders = ["left", "right"].map((name) =>
    sql(
      `WITH claim AS (
      UPDATE goal_outbox SET state = 'sending', attempt = attempt + 1, "leaseUntil" = clock_timestamp() + interval '1 minute'
      WHERE "goalId"='g1' AND "deliveryKey"='rk-race' AND "recipientKey"='owner1' AND channel='inbox' AND state='pending'
      RETURNING attempt, "leaseUntil"
    )
    INSERT INTO fixture_jobs (key, attempt, due)
      SELECT $1, attempt, "leaseUntil" + interval '30 seconds' FROM claim RETURNING key`,
      [name],
    ),
  );
  const winners = (await Promise.all(contenders)).map((result) => result.rowCount).sort();
  assert.deepEqual(winners, [0, 1]);
  assert.equal(
    (await sql("SELECT count(*) FROM fixture_jobs WHERE key IN ('left','right')")).rows[0].count,
    "1",
  );
  record("transaction_claim_race", { withoutProcessLease: true, winners, backupJobs: 1 });

  const journalPolicy = (
    await sql(
      "SELECT with_check FROM pg_policies WHERE tablename = 'goal_journal' AND policyname = 'goal_journal_append'",
    )
  ).rows[0].with_check;
  assert.match(journalPolicy, /g\.id = goal_journal\."goalId"/);
  const role = (
    await sql(`SELECT rolname FROM pg_roles
    WHERE rolname IN ('rakazo_app','pg_read_all_data') AND NOT rolsuper AND NOT rolbypassrls
    ORDER BY rolname = 'rakazo_app' DESC LIMIT 1`)
  ).rows[0].rolname;
  await sql(`GRANT SELECT ON goals TO ${role}`);
  if (role === "pg_read_all_data") await sql("GRANT INSERT ON goal_journal TO pg_read_all_data");
  const writer = await pool.connect();
  try {
    await writer.query(`SET ROLE ${role}`);
    await writer.query(`INSERT INTO goal_journal ("goalId","commandKey",revision,"inputHash","actorKind",disposition,"subjectRef")
      VALUES ('g2','synthetic-claim',99,'input','system','result_published','fiction');`);
  } finally {
    await writer.query("RESET ROLE");
    writer.release();
  }
  const noOutbox = (await sql("SELECT count(*) FROM goal_outbox WHERE \"goalId\" = 'g2'")).rows[0]
    .count;
  assert.equal(noOutbox, "0");
  record("journal_policy_fixture", {
    requestRole: role,
    publicationLikeRowAccepted: true,
    noOutbox: true,
    goalRevision: 30,
    checkpointVersion: 21,
  });

  await sql('ALTER TABLE goals ADD COLUMN "latestPublishedResultVersion" bigint');
  const tx = await pool.connect();
  try {
    await tx.query("BEGIN");
    await tx.query('UPDATE goals SET "latestPublishedResultVersion" = 2 WHERE id = $1', ["g2"]);
    assert.equal(
      (await sql('SELECT "latestPublishedResultVersion" FROM goals WHERE id = $1', ["g2"])).rows[0]
        .latestPublishedResultVersion,
      null,
    );
    await tx.query("COMMIT");
  } finally {
    tx.release();
  }
  const mark = (version) =>
    sql(
      'UPDATE goals SET "readVersion" = $2 WHERE id = $1 AND "latestPublishedResultVersion" >= $2 AND ("readVersion" IS NULL OR "readVersion" < $2)',
      ["g2", version],
    );
  const updates = [];
  for (const version of [3, 2, 1, 2]) updates.push((await mark(version)).rowCount);
  assert.deepEqual(updates, [0, 1, 0, 0]);
  assert.equal(
    (await sql('SELECT "readVersion" FROM goals WHERE id = $1', ["g2"])).rows[0].readVersion,
    "2",
  );
  record("publication_counter_control", {
    deliveryRows: 0,
    unpublishedInvisible: true,
    markVersions: [3, 2, 1, 2],
    updates,
    finalRead: "2",
  });

  assert.throws(
    () =>
      goalJobKey({
        stage: "delivery",
        workId: deliveryKey("g1", "2", "owner1", "inbox"),
        generation: "1",
      }),
    /work id/,
  );
  const firstJob = goalJobKey({ stage: "delivery", workId: "d_fixture", generation: "1" });
  const secondJob = goalJobKey({ stage: "delivery", workId: "d_fixture", generation: "2" });
  assert.notEqual(firstJob.key, secondJob.key);
  record("job_key_shape", { rawDeliveryKey: "rejected", distinctAttemptKeys: true });
} finally {
  await pool.end();
}
