import { createDb } from "@rakazo/db";

type SavePartResult = "inserted" | "duplicate" | "conflict";

const schema = "pilot_receipt";

/**
 * Create the pilot's own receipt relation in the isolated database. Like the
 * handoff experiment, it stays outside the product schema and the runtime
 * login gets only the columns it needs.
 */
export async function prepareReceiptStore(ownerUrl: string): Promise<void> {
  const db = createDb(ownerUrl, { applicationName: "pilot-receipt-store" });
  try {
    await db.pool.query(`
      CREATE SCHEMA IF NOT EXISTS ${schema};
      CREATE TABLE IF NOT EXISTS ${schema}.parts (
        key text PRIMARY KEY,
        part jsonb NOT NULL
      );
      GRANT USAGE ON SCHEMA ${schema} TO rakazo_app;
      GRANT SELECT, INSERT ON ${schema}.parts TO rakazo_app;
    `);
  } finally {
    await db.prisma.$disconnect();
    await db.pool.end();
  }
}

/** Save one receipt part once; a repeated key either repeats the same part or conflicts. */
export async function savePart(key: string, part: string[]): Promise<SavePartResult> {
  const databaseUrl = process.env.DATABASE_URL;
  if (!databaseUrl) throw new Error("DATABASE_URL is required to save a pilot receipt");
  const payload = JSON.stringify(part);
  const db = createDb(databaseUrl, { applicationName: "pilot-receipt" });
  try {
    const client = await db.pool.connect();
    try {
      await client.query("BEGIN");
      try {
        const inserted = await client.query(
          `INSERT INTO ${schema}.parts (key, part) VALUES ($1, $2::jsonb)
           ON CONFLICT (key) DO NOTHING RETURNING key`,
          [key, payload],
        );
        if (inserted.rowCount === 1) {
          await client.query("COMMIT");
          return "inserted";
        }
        const existing = await client.query<{ same: boolean }>(
          `SELECT part = $2::jsonb AS same FROM ${schema}.parts WHERE key = $1`,
          [key, payload],
        );
        const row = existing.rows[0];
        if (!row) throw new Error("saved pilot receipt disappeared");
        await client.query("COMMIT");
        return row.same ? "duplicate" : "conflict";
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
