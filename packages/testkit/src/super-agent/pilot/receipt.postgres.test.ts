import { createDb } from "@rakazo/db";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { prepareReceiptStore, savePart } from "./receipt.js";

const databaseUrl = process.env.DATABASE_URL;
const ownerUrl = process.env.DATABASE_MIGRATION_URL;
const describePostgres =
  process.env.VERIFY_DATABASE === "1" && databaseUrl && ownerUrl ? describe : describe.skip;

const sample = { key: '["t1",1,"A"]', part: ["A", "C"] };

type Row = { key: string; part: string[] };

describePostgres("pilot receipt (PostgreSQL)", () => {
  let owner: ReturnType<typeof createDb>;

  beforeAll(async () => {
    owner = createDb(ownerUrl!, { applicationName: "pilot-receipt-test" });
    await prepareReceiptStore(ownerUrl!);
  });

  afterAll(async () => {
    await owner.pool.query("DROP SCHEMA IF EXISTS pilot_receipt CASCADE");
    await owner.prisma.$disconnect();
    await owner.pool.end();
  });

  beforeEach(async () => {
    await owner.pool.query("DELETE FROM pilot_receipt.parts");
  });

  async function readRows(): Promise<Row[]> {
    const reader = createDb(databaseUrl!, { applicationName: "pilot-receipt-reader" });
    try {
      const result = await reader.pool.query<Row>(
        "SELECT key, part FROM pilot_receipt.parts ORDER BY key",
      );
      return result.rows;
    } finally {
      await reader.prisma.$disconnect();
      await reader.pool.end();
    }
  }

  it("inserts the sample once and reports the same part again as duplicate", async () => {
    expect(await readRows()).toEqual([]);
    expect(await savePart(sample.key, sample.part)).toBe("inserted");
    expect(await readRows()).toEqual([{ key: sample.key, part: sample.part }]);
    expect(await savePart(sample.key, [...sample.part])).toBe("duplicate");
    expect(await readRows()).toEqual([{ key: sample.key, part: sample.part }]);
  });

  it("reports a changed part under the same key as conflict and leaves the row unchanged", async () => {
    expect(await savePart(sample.key, sample.part)).toBe("inserted");
    const boundary = { key: sample.key, part: ["A", "D"] };
    expect(await savePart(boundary.key, boundary.part)).toBe("conflict");
    expect(await readRows()).toEqual([{ key: sample.key, part: sample.part }]);
  });

  it("keeps one row when two connections submit the same part at once", async () => {
    const results = await Promise.all([
      savePart(sample.key, sample.part),
      savePart(sample.key, sample.part),
    ]);
    expect(results.sort()).toEqual(["duplicate", "inserted"]);
    expect(await readRows()).toEqual([{ key: sample.key, part: sample.part }]);
  });

  it("leaves no row behind when the saving transaction fails at commit", async () => {
    const constraint = "pilot_receipt_rollback_probe";
    await owner.pool.query(
      `CREATE TABLE pilot_receipt.rollback_parent (key text PRIMARY KEY);
       ALTER TABLE pilot_receipt.parts ADD CONSTRAINT ${constraint}
       FOREIGN KEY (key) REFERENCES pilot_receipt.rollback_parent (key)
       DEFERRABLE INITIALLY DEFERRED`,
    );
    try {
      await expect(savePart("rollback", ["A"])).rejects.toThrow();
      expect(await readRows()).toEqual([]);
    } finally {
      await owner.pool.query(
        `ALTER TABLE pilot_receipt.parts DROP CONSTRAINT IF EXISTS ${constraint};
         DROP TABLE IF EXISTS pilot_receipt.rollback_parent`,
      );
    }
  });
});
