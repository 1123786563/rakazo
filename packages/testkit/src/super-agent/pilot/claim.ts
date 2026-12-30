import { createDb } from "@rakazo/db";
import { canJoin } from "./join.js";
import { resultKey } from "./result-key.js";

const schema = "pilot_claim";
/** The two reader paths whose results every version of a pilot task waits for. */
const paths = ["a", "b"];

/**
 * Create the pilot's claim relation in the isolated database. It holds one row per task with the
 * current revision and whether that revision's join right was granted. The runtime login reads
 * the row and can only change `joined`.
 */
export async function prepareClaimStore(ownerUrl: string): Promise<void> {
  const db = createDb(ownerUrl, { applicationName: "pilot-claim-store" });
  try {
    await db.pool.query(`
      CREATE SCHEMA IF NOT EXISTS ${schema};
      CREATE TABLE IF NOT EXISTS ${schema}.plan (
        task text PRIMARY KEY,
        revision integer NOT NULL,
        joined boolean NOT NULL DEFAULT false
      );
      GRANT USAGE ON SCHEMA ${schema} TO rakazo_app;
      GRANT SELECT, UPDATE (joined) ON ${schema}.plan TO rakazo_app;
    `);
  } finally {
    await db.prisma.$disconnect();
    await db.pool.end();
  }
}

/**
 * Take the single right to join one task version. The task's row is locked first, the two
 * receipts that `savePart` saved are read again under that lock, and only the update that turns
 * an unclaimed row grants the right. A missing path or a version that is not the task's current
 * revision returns false and changes nothing.
 */
export async function claim(task: string, version: number): Promise<boolean> {
  const expected = paths.map((step) => resultKey({ task, revision: version, step }));
  const databaseUrl = process.env.DATABASE_URL;
  if (!databaseUrl) throw new Error("DATABASE_URL is required to claim a pilot join");
  const db = createDb(databaseUrl, { applicationName: "pilot-claim" });
  try {
    const client = await db.pool.connect();
    try {
      await client.query("BEGIN");
      try {
        const plan = await client.query<{ revision: number }>(
          `SELECT revision FROM ${schema}.plan WHERE task = $1 FOR UPDATE`,
          [task],
        );
        if (plan.rows[0]?.revision !== version) {
          await client.query("ROLLBACK");
          return false;
        }
        const receipts = await client.query<{ key: string }>(
          "SELECT key FROM pilot_receipt.parts WHERE key = ANY($1::text[])",
          [expected],
        );
        const arrived = receipts.rows.map((row) => row.key);
        if (!canJoin(expected, arrived)) {
          await client.query("ROLLBACK");
          return false;
        }
        const granted = await client.query(
          `UPDATE ${schema}.plan SET joined = true WHERE task = $1 AND joined = false`,
          [task],
        );
        await client.query("COMMIT");
        return granted.rowCount === 1;
      } catch (error) {
        await client.query("ROLLBACK").catch(() => undefined);
        throw error;
      }
    } finally {
      client.release();
    }
  } finally {
    await db.prisma.$disconnect();
    await db.pool.end();
  }
}
