import { createDb } from "@rakazo/db";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { claim, prepareClaimStore } from "./claim.js";
import { prepareReceiptStore, savePart } from "./receipt.js";
import { resultKey } from "./result-key.js";

const databaseUrl = process.env.DATABASE_URL;
const ownerUrl = process.env.DATABASE_MIGRATION_URL;
const describePostgres =
  process.env.VERIFY_DATABASE === "1" && databaseUrl && ownerUrl ? describe : describe.skip;

// The card sample, and a boundary copy that only moves the version past the plan's revision.
const sample = { task: "report", version: 1 };
const boundary = { ...sample, version: 2 };

// Reader a covers A and C, reader b covers B.
const parts: Record<string, string[]> = { a: ["A", "C"], b: ["B"] };
const receipt = (version: number, step: string) =>
  resultKey({ task: sample.task, revision: version, step });
const save = (version: number, step: string) => savePart(receipt(version, step), parts[step]!);

type Plan = { revision: number; joined: boolean };
type Grant = { task: string; revision: number };

describePostgres("pilot claim (PostgreSQL)", () => {
  let owner: ReturnType<typeof createDb>;

  beforeAll(async () => {
    owner = createDb(ownerUrl!, { applicationName: "pilot-claim-test" });
    await prepareReceiptStore(ownerUrl!);
    await prepareClaimStore(ownerUrl!);
    // Database-side count of the updates that granted the right, independent of what claim returns.
    await owner.pool.query(`
      CREATE TABLE pilot_claim.grants (task text NOT NULL, revision integer NOT NULL);
      GRANT INSERT ON pilot_claim.grants TO rakazo_app;
      CREATE FUNCTION pilot_claim.record_grant() RETURNS trigger LANGUAGE plpgsql AS $$
        BEGIN INSERT INTO pilot_claim.grants VALUES (NEW.task, NEW.revision); RETURN NEW; END
      $$;
      CREATE TRIGGER record_grant AFTER UPDATE ON pilot_claim.plan
        FOR EACH ROW WHEN (NEW.joined) EXECUTE FUNCTION pilot_claim.record_grant();
    `);
  });

  afterAll(async () => {
    await owner.pool.query("DROP SCHEMA IF EXISTS pilot_claim CASCADE");
    await owner.pool.query("DROP SCHEMA IF EXISTS pilot_receipt CASCADE");
    await owner.prisma.$disconnect();
    await owner.pool.end();
  });

  beforeEach(async () => {
    await owner.pool.query(
      "DELETE FROM pilot_receipt.parts; DELETE FROM pilot_claim.plan; DELETE FROM pilot_claim.grants",
    );
  });

  async function seed(revision: number): Promise<void> {
    await owner.pool.query(
      `INSERT INTO pilot_claim.plan (task, revision) VALUES ($1, $2)
       ON CONFLICT (task) DO UPDATE SET revision = EXCLUDED.revision, joined = false`,
      [sample.task, revision],
    );
  }

  async function saveBoth(version: number): Promise<void> {
    await save(version, "a");
    await save(version, "b");
  }

  /** A fresh runtime connection reads the committed plan. */
  async function readPlan(): Promise<Plan | undefined> {
    const reader = createDb(databaseUrl!, { applicationName: "pilot-claim-reader" });
    try {
      const result = await reader.pool.query<Plan>(
        "SELECT revision, joined FROM pilot_claim.plan WHERE task = $1",
        [sample.task],
      );
      return result.rows[0];
    } finally {
      await reader.prisma.$disconnect();
      await reader.pool.end();
    }
  }

  async function grants(): Promise<Grant[]> {
    const result = await owner.pool.query<Grant>(
      "SELECT task, revision FROM pilot_claim.grants ORDER BY revision",
    );
    return result.rows;
  }

  /** Runs `during` while another transaction holds the plan row, then releases it. */
  async function whileLocked(
    during: (holder: { query: typeof owner.pool.query }) => Promise<void>,
  ): Promise<void> {
    const holder = await owner.pool.connect();
    try {
      await holder.query("BEGIN");
      await holder.query("SELECT joined FROM pilot_claim.plan WHERE task = $1 FOR UPDATE", [
        sample.task,
      ]);
      await during(holder);
    } finally {
      await holder.query("ROLLBACK").catch(() => undefined);
      holder.release();
    }
  }

  /** Waits until `count` claim connections are blocked on a lock. */
  async function waitForClaims(count: number): Promise<void> {
    const waiting = async () => {
      const result = await owner.pool.query<{ waiting: number }>(
        `SELECT count(*)::int AS waiting FROM pg_stat_activity
         WHERE datname = current_database() AND application_name = 'pilot-claim'
           AND wait_event_type = 'Lock'`,
      );
      expect(result.rows[0]!.waiting).toBe(count);
    };
    await vi.waitFor(waiting, { timeout: 10_000 });
  }

  it("grants the join right to one of two connections that both hold the last receipt", async () => {
    await seed(sample.version);
    await saveBoth(sample.version);
    expect(await readPlan()).toEqual({ revision: sample.version, joined: false });
    expect(await grants()).toEqual([]);

    // Both connections start on the already locked row, so neither can finish first.
    let racing: Promise<boolean[]> | undefined;
    await whileLocked(async () => {
      const pair = Promise.all([
        claim(sample.task, sample.version),
        claim(sample.task, sample.version),
      ]).then((results) => results.sort());
      // A failure raised while the holder is still locked must not go unhandled.
      pair.catch(() => undefined);
      racing = pair;
      await waitForClaims(2);
    });
    // One update matched the unclaimed row; the other matched nothing.
    expect(await racing).toEqual([false, true]);
    expect(await grants()).toEqual([{ task: sample.task, revision: sample.version }]);
    expect(await readPlan()).toEqual({ revision: sample.version, joined: true });
    expect(await claim(sample.task, sample.version)).toBe(false);
    expect(await grants()).toEqual([{ task: sample.task, revision: sample.version }]);
  });

  it("returns false while either receipt is missing and spends nothing", async () => {
    await seed(sample.version);
    expect(await claim(sample.task, sample.version)).toBe(false);
    await save(sample.version, "a");
    expect(await claim(sample.task, sample.version)).toBe(false);
    // A replay of the same receipt is still one path.
    expect(await save(sample.version, "a")).toBe("duplicate");
    expect(await claim(sample.task, sample.version)).toBe(false);
    await owner.pool.query("DELETE FROM pilot_receipt.parts");
    await save(sample.version, "b");
    expect(await claim(sample.task, sample.version)).toBe(false);
    expect(await readPlan()).toEqual({ revision: sample.version, joined: false });
    expect(await grants()).toEqual([]);

    // The refusals left the right intact for the round that completes both paths.
    await save(sample.version, "a");
    expect(await claim(sample.task, sample.version)).toBe(true);
    expect(await grants()).toEqual([{ task: sample.task, revision: sample.version }]);
  });

  it("returns false when the claimed version is not the plan's current revision", async () => {
    await seed(sample.version);
    await saveBoth(sample.version);
    expect(await claim(boundary.task, boundary.version)).toBe(false);
    expect(await readPlan()).toEqual({ revision: sample.version, joined: false });
    expect(await grants()).toEqual([]);
    expect(await claim(sample.task, sample.version)).toBe(true);

    // The plan moved on; the completed receipts of the old version grant nothing.
    await seed(boundary.version);
    expect(await claim(sample.task, sample.version)).toBe(false);
    expect(await readPlan()).toEqual({ revision: boundary.version, joined: false });
    expect(await grants()).toEqual([{ task: sample.task, revision: sample.version }]);
  });

  it("returns false when the plan moves to a new revision while the claim waits", async () => {
    await seed(sample.version);
    await saveBoth(sample.version);
    let waiting: Promise<boolean> | undefined;
    await whileLocked(async (holder) => {
      waiting = claim(sample.task, sample.version);
      // A failure raised while the holder is still locked must not go unhandled.
      waiting.catch(() => undefined);
      await waitForClaims(1);
      await holder.query(
        "UPDATE pilot_claim.plan SET revision = $1, joined = false WHERE task = $2",
        [boundary.version, sample.task],
      );
      await holder.query("COMMIT");
    });
    expect(await waiting).toBe(false);
    expect(await readPlan()).toEqual({ revision: boundary.version, joined: false });
    expect(await grants()).toEqual([]);
  });

  it("signals no success and leaves nothing behind when the commit fails", async () => {
    await seed(sample.version);
    await saveBoth(sample.version);
    await owner.pool.query(`
      CREATE FUNCTION pilot_claim.refuse_join() RETURNS trigger LANGUAGE plpgsql AS $$
        BEGIN RAISE EXCEPTION 'join refused at commit'; END
      $$;
      CREATE CONSTRAINT TRIGGER refuse_join AFTER UPDATE ON pilot_claim.plan
        DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION pilot_claim.refuse_join();
    `);
    try {
      await expect(claim(sample.task, sample.version)).rejects.toThrow("join refused at commit");
      expect(await readPlan()).toEqual({ revision: sample.version, joined: false });
      expect(await grants()).toEqual([]);
    } finally {
      await owner.pool.query(
        "DROP TRIGGER refuse_join ON pilot_claim.plan; DROP FUNCTION pilot_claim.refuse_join()",
      );
    }
    expect(await claim(sample.task, sample.version)).toBe(true);
    expect(await grants()).toEqual([{ task: sample.task, revision: sample.version }]);
  });
});
