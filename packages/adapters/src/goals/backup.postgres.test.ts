import type { GoalJobPayload, GoalJobStage } from "@rakazo/adapter-kit";
import { goalJobKey } from "@rakazo/adapter-kit";
import { asSystem, createDb } from "@rakazo/db";
import { unwrapJobPayload } from "@rakazo/logging";
import { Pool } from "pg";
import { afterAll, afterEach, beforeEach, describe, expect, it } from "vitest";
import { GraphileJobPublisher } from "../runs/wakeups/wakeup.js";
import { createGoalBackups } from "./backup.js";

const databaseUrl = process.env.DATABASE_URL;
const describePostgres = process.env.VERIFY_DATABASE && databaseUrl ? describe : describe.skip;

type BackupRow = {
  key: string;
  identifier: string;
  queueName: string | null;
  payload: GoalJobPayload;
  runAt: Date;
  attempts: number;
  lastError: string | null;
};

const SCENE = {
  stage: "attempt" as GoalJobStage,
  workId: "r1",
  generation: "3",
  claimedAt: new Date("2026-01-15T09:00:00.000Z"),
  dueAt: new Date("2026-01-15T09:05:30.000Z"),
  timeout: 300,
  margin: 30,
};

const at = (text: string) => new Date(text);

describePostgres("goal backup inside a business transaction", () => {
  const db = createDb(databaseUrl!);
  const system = asSystem(db.prisma);
  const writerPool = new Pool({ connectionString: databaseUrl, max: 4 });
  const reader = new Pool({ connectionString: databaseUrl, max: 2 });
  const publisher = new GraphileJobPublisher(writerPool);
  const created = new Set<string>();
  let clock: Date = SCENE.claimedAt;
  const backups = createGoalBackups(publisher, () => clock);

  beforeEach(() => {
    clock = SCENE.claimedAt;
  });

  /** The key of one backup, remembered so the test that names it removes it afterwards. */
  function key(stage: GoalJobStage, workId: string, generation: string): string {
    const built = goalJobKey({ stage, workId, generation }).key;
    created.add(built);
    return built;
  }

  async function rowsByKey(backupKey: string): Promise<BackupRow[]> {
    const result = await reader.query<{
      key: string;
      identifier: string;
      queue_name: string | null;
      payload: unknown;
      run_at: Date;
      attempts: number;
      last_error: string | null;
    }>(
      `select j.key, t.identifier, q.queue_name, j.payload, j.run_at, j.attempts, j.last_error
       from graphile_worker._private_jobs j
       join graphile_worker._private_tasks t on t.id = j.task_id
       left join graphile_worker._private_job_queues q on q.id = j.job_queue_id
       where j.key = $1 order by j.id`,
      [backupKey],
    );
    return result.rows.map((row) => ({
      key: row.key,
      identifier: row.identifier,
      queueName: row.queue_name,
      payload: unwrapJobPayload(row.payload).payload as GoalJobPayload,
      runAt: new Date(row.run_at),
      attempts: row.attempts,
      lastError: row.last_error,
    }));
  }

  async function queueCounts(): Promise<{ total: number; runContinue: number }> {
    const result = await reader.query<{ total: string; run_continue: string }>(
      `select count(*)::text as total,
              count(*) filter (where t.identifier = 'run.continue')::text as run_continue
       from graphile_worker._private_jobs j
       join graphile_worker._private_tasks t on t.id = j.task_id`,
    );
    const row = result.rows[0]!;
    return { total: Number(row.total), runContinue: Number(row.run_continue) };
  }

  /** Marks a stored job as having failed `attempts` times, as a worker that crashed would leave it. */
  async function failAttempts(backupKey: string, attempts: "some" | "all"): Promise<void> {
    await reader.query(
      attempts === "all"
        ? "update graphile_worker._private_jobs set attempts = max_attempts, last_error = 'gave up' where key = $1"
        : "update graphile_worker._private_jobs set attempts = 2, last_error = 'earlier failure' where key = $1",
      [backupKey],
    );
  }

  afterEach(async () => {
    const mine = [...created];
    created.clear();
    for (const backupKey of mine) await publisher.cancel(backupKey);
  });

  afterAll(async () => {
    await publisher.close();
    await reader.end();
    await writerPool.end();
    await db.prisma.$disconnect();
    await db.pool.end();
  });

  it("registers the scene's backup at timeout plus margin on the default queue and reads it back after commit", async () => {
    const returned = await system.$transaction((tx) =>
      backups.coverIn(tx, SCENE.stage, SCENE.workId, SCENE.generation, SCENE.timeout, SCENE.margin),
    );
    created.add(returned);
    expect(returned).toBe('goal.job:["attempt","r1","3"]');
    expect(await rowsByKey(returned)).toEqual([
      {
        key: returned,
        identifier: "goal.recover",
        queueName: null,
        payload: { version: 1, stage: "attempt", workId: "r1", generation: "3" },
        runAt: SCENE.dueAt,
        attempts: 0,
        lastError: null,
      },
    ]);
  });

  it("dedupes by stage and generation and refreshes a retrying row when covered again", async () => {
    const work = "r-dedupe";
    const keyA = key("attempt", work, "3");
    const keyB = key("attempt", work, "4");
    const keyTimer = key("timer", work, "3");
    await system.$transaction(async (tx) => {
      await backups.coverIn(tx, "attempt", work, "3", 300, 30);
      await backups.coverIn(tx, "attempt", work, "4", 300, 30);
      await backups.coverIn(tx, "timer", work, "3", 60, 5);
    });
    await failAttempts(keyA, "some");
    clock = at("2026-01-15T09:04:00.000Z");
    await system.$transaction(async (tx) => {
      await backups.coverIn(tx, "attempt", work, "3", 600, 30);
    });
    expect(await rowsByKey(keyA)).toEqual([
      {
        key: keyA,
        identifier: "goal.recover",
        queueName: null,
        payload: { version: 1, stage: "attempt", workId: work, generation: "3" },
        runAt: at("2026-01-15T09:14:30.000Z"),
        attempts: 0,
        lastError: null,
      },
    ]);
    expect(await rowsByKey(keyB)).toMatchObject([{ runAt: SCENE.dueAt, attempts: 0 }]);
    expect(await rowsByKey(keyTimer)).toMatchObject([{ runAt: at("2026-01-15T09:01:05.000Z") }]);
  });

  it("moves only the named stage and generation's backup to the current time on a known unexecuted failure", async () => {
    const work = "r-expire";
    const keyA = key("attempt", work, "3");
    const keyB = key("attempt", work, "4");
    const keyTimer = key("timer", work, "3");
    await system.$transaction(async (tx) => {
      await backups.coverIn(tx, "attempt", work, "3", 300, 30);
      await backups.coverIn(tx, "attempt", work, "4", 300, 30);
      await backups.coverIn(tx, "timer", work, "3", 300, 30);
    });
    const failureAt = at("2026-01-15T09:02:10.000Z");
    clock = failureAt;
    await system.$transaction(async (tx) => {
      await backups.dueNowIn(tx, "attempt", work, "3");
    });
    expect(await rowsByKey(keyA)).toEqual([
      {
        key: keyA,
        identifier: "goal.recover",
        queueName: null,
        payload: { version: 1, stage: "attempt", workId: work, generation: "3" },
        runAt: failureAt,
        attempts: 0,
        lastError: null,
      },
    ]);
    expect(await rowsByKey(keyB)).toMatchObject([{ runAt: SCENE.dueAt }]);
    expect(await rowsByKey(keyTimer)).toMatchObject([{ runAt: SCENE.dueAt }]);

    // Another stage's backup is brought due by its own name, leaving the attempt's alone.
    clock = at("2026-01-15T09:03:00.000Z");
    await system.$transaction(async (tx) => {
      await backups.dueNowIn(tx, "timer", work, "3");
    });
    expect(await rowsByKey(keyTimer)).toMatchObject([
      {
        runAt: at("2026-01-15T09:03:00.000Z"),
        payload: { version: 1, stage: "timer", workId: work, generation: "3" },
      },
    ]);
    expect(await rowsByKey(keyA)).toMatchObject([{ runAt: failureAt }]);
  });

  it("measures the due time from the clock, with zero or partly elapsed timeouts", async () => {
    const work = "r-clock";
    const keyZero = key("timer", work, "1");
    const keyElapsed = key("timer", work, "2");
    // A lease already partly elapsed: what is left of its timeout plus the margin.
    await system.$transaction(async (tx) => {
      await backups.coverIn(tx, "timer", work, "1", 0, 30);
      await backups.coverIn(tx, "timer", work, "2", -10, 30);
    });
    expect(await rowsByKey(keyZero)).toMatchObject([{ runAt: at("2026-01-15T09:00:30.000Z") }]);
    expect(await rowsByKey(keyElapsed)).toMatchObject([{ runAt: at("2026-01-15T09:00:20.000Z") }]);

    // The early expiry takes its instant from the same clock.
    clock = at("2026-01-15T09:00:40.000Z");
    await system.$transaction(async (tx) => {
      await backups.dueNowIn(tx, "timer", work, "1");
    });
    expect(await rowsByKey(keyZero)).toMatchObject([{ runAt: at("2026-01-15T09:00:40.000Z") }]);
  });

  it("re-covers an exhausted row so the backup can run again", async () => {
    const work = "r-exhausted";
    const keyA = key("delivery", work, "3");
    await system.$transaction(async (tx) => {
      await backups.coverIn(tx, "delivery", work, "3", 300, 30);
    });
    await failAttempts(keyA, "all");
    clock = at("2026-01-15T09:10:00.000Z");
    await system.$transaction(async (tx) => {
      await backups.coverIn(tx, "delivery", work, "3", 300, 30);
    });
    expect(await rowsByKey(keyA)).toMatchObject([
      { attempts: 0, lastError: null, runAt: at("2026-01-15T09:15:30.000Z") },
    ]);
    expect(await rowsByKey(keyA)).toHaveLength(1);
  });

  it("removes only the named stage and generation's backup when it ends", async () => {
    const work = "r-release";
    const keyA = key("attempt", work, "3");
    const keyB = key("attempt", work, "4");
    const keyTimer = key("timer", work, "3");
    await system.$transaction(async (tx) => {
      await backups.coverIn(tx, "attempt", work, "3", 300, 30);
      await backups.coverIn(tx, "attempt", work, "4", 600, 30);
      await backups.coverIn(tx, "timer", work, "3", 300, 30);
    });
    await system.$transaction(async (tx) => {
      await backups.releaseIn(tx, "attempt", work, "3");
    });
    expect(await rowsByKey(keyA)).toEqual([]);
    expect(await rowsByKey(keyB)).toMatchObject([{ runAt: at("2026-01-15T09:10:30.000Z") }]);
    expect(await rowsByKey(keyTimer)).toMatchObject([{ runAt: SCENE.dueAt }]);

    // Another stage's generation 3, an already released key, and an exhausted row.
    await failAttempts(keyB, "all");
    await system.$transaction(async (tx) => {
      await backups.releaseIn(tx, "timer", work, "3");
      await backups.releaseIn(tx, "attempt", work, "3");
      await backups.releaseIn(tx, "attempt", work, "4");
    });
    expect(await rowsByKey(keyTimer)).toEqual([]);
    expect(await rowsByKey(keyB)).toEqual([]);
  });

  it("leaves zero new queue rows when the outer business transaction throws, checked from another connection", async () => {
    const work = "r-rollback";
    const keyA = key("attempt", work, "3");
    const keyB = key("attempt", work, "4");
    await system.$transaction(async (tx) => {
      await backups.coverIn(tx, "attempt", work, "3", 300, 30);
    });
    const before = await queueCounts();
    const failing = system.$transaction(async (tx) => {
      await backups.coverIn(tx, "attempt", work, "4", 300, 30);
      throw new Error("business rollback after registering a backup");
    });
    await expect(failing).rejects.toThrow("business rollback after registering a backup");
    expect(await rowsByKey(keyB)).toEqual([]);
    expect(await queueCounts()).toEqual(before);
    expect(await rowsByKey(keyA)).toHaveLength(1);

    // Rollback also undoes a deletion or an early expiry that never committed.
    clock = at("2026-01-15T09:01:00.000Z");
    const failingCleanup = system.$transaction(async (tx) => {
      await backups.releaseIn(tx, "attempt", work, "3");
      await backups.dueNowIn(tx, "attempt", work, "3");
      throw new Error("business rollback after cleanup");
    });
    await expect(failingCleanup).rejects.toThrow("business rollback after cleanup");
    expect(await rowsByKey(keyA)).toMatchObject([{ runAt: SCENE.dueAt }]);
  });

  it("never enqueues run.continue and enqueues only goal.recover rows", async () => {
    const work = "r-continue";
    const keyA = key("attempt", work, "3");
    const before = await queueCounts();
    clock = at("2026-01-15T09:00:45.000Z");
    await system.$transaction(async (tx) => {
      await backups.coverIn(tx, "attempt", work, "3", 300, 30);
      await backups.dueNowIn(tx, "attempt", work, "3");
    });
    const after = await queueCounts();
    expect(after.total).toBe(before.total + 1);
    expect(after.runContinue).toBe(before.runContinue);
    expect(await rowsByKey(keyA)).toMatchObject([
      { identifier: "goal.recover", queueName: null, runAt: at("2026-01-15T09:00:45.000Z") },
    ]);
  });

  it("refuses durations that are not finite seconds and a broken clock without writing anything", async () => {
    const work = "r-refuse";
    const keyA = key("attempt", work, "3");
    const before = await queueCounts();
    // Caught inside the transaction: a refusal before enqueue still leaves nothing to commit.
    await system.$transaction(async (tx) => {
      for (const timeout of [Number.NaN, Number.POSITIVE_INFINITY, Number.MAX_VALUE]) {
        await expect(backups.coverIn(tx, "attempt", work, "3", timeout, 30)).rejects.toThrow(
          TypeError,
        );
      }
      for (const margin of [Number.NaN, Number.POSITIVE_INFINITY, Number.MAX_VALUE]) {
        await expect(backups.coverIn(tx, "attempt", work, "3", 300, margin)).rejects.toThrow(
          TypeError,
        );
      }
      await expect(
        backups.coverIn(tx, "attempt", work, "3", "300" as unknown as number, 30),
      ).rejects.toThrow(TypeError);
      clock = at("nope");
      await expect(backups.coverIn(tx, "attempt", work, "3", 300, 30)).rejects.toThrow(TypeError);
      await expect(backups.dueNowIn(tx, "attempt", work, "3")).rejects.toThrow(TypeError);
      clock = SCENE.claimedAt;
    });
    expect(await queueCounts()).toEqual(before);
    expect(await rowsByKey(keyA)).toEqual([]);
  });

  it("rejects a malformed stage, work id or generation before any row is written", async () => {
    const work = "r-tuple";
    const keyA = key("attempt", work, "3");
    const before = await queueCounts();
    const badStage = "hourly" as GoalJobStage;
    await system.$transaction(async (tx) => {
      await expect(backups.coverIn(tx, badStage, work, "3", 300, 30)).rejects.toThrow(TypeError);
      await expect(backups.dueNowIn(tx, "attempt", "not an id", "3")).rejects.toThrow(TypeError);
      await expect(backups.releaseIn(tx, "attempt", work, "0")).rejects.toThrow(TypeError);
    });
    expect(await queueCounts()).toEqual(before);
    expect(await rowsByKey(keyA)).toEqual([]);
  });
});
