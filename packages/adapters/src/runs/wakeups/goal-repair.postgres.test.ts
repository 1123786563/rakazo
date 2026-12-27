import { randomUUID } from "node:crypto";
import type { BackgroundJob, JobTransaction } from "@rakazo/adapter-kit";
import { goalJobKey, runJobKey } from "@rakazo/adapter-kit";
import { asSystem, createDb, runAsSystem } from "@rakazo/db";
import { createRecoveryGapReader } from "@rakazo/db/goal-recovery-gaps";
import {
  createLogger,
  createTestSink,
  getLogger,
  installLogger,
  unwrapJobPayload,
} from "@rakazo/logging";
import { Pool } from "pg";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { createGoalBackups } from "../../goals/backup.js";
import type { MissingCoverCandidate } from "./job-reconciler.js";
import { createJobReconciler } from "./job-reconciler.js";
import { GraphileJobPublisher } from "./wakeup.js";

const databaseUrl = process.env.DATABASE_URL;
const describePostgres = process.env.VERIFY_DATABASE && databaseUrl ? describe : describe.skip;

type Scene = { candidate: MissingCoverCandidate; runId: string; key: string };

describePostgres("repairing missing goal attempt cover", () => {
  const db = createDb(databaseUrl!, { poolMax: 5 });
  const system = asSystem(db.prisma);
  const reader = createDb(databaseUrl!, { poolMax: 2 });
  const observer = asSystem(reader.prisma);
  const writer = new Pool({ connectionString: databaseUrl, max: 2 });
  const publisher = new GraphileJobPublisher(writer);
  const { repairMissingCover } = createJobReconciler({ prisma: system, jobs: publisher });
  const keys = new Set<string>();
  const organizationId = randomUUID();
  const spaceId = randomUUID();
  const userId = randomUUID();
  const membershipId = randomUUID();
  const botId = randomUUID();
  const threadId = randomUUID();
  const chat = { spaceId, userId, botId, threadId };

  beforeAll(async () => {
    const createdAt = new Date();
    await system.organization.create({
      data: { id: organizationId, name: "Repair", slug: organizationId, createdAt },
    });
    await system.space.create({ data: { id: spaceId, organizationId, name: "Repair" } });
    await system.user.create({
      data: { id: userId, name: "Owner", email: `${userId}@example.test`, emailVerified: false },
    });
    const owner = { organizationId, userId, role: "owner", createdAt };
    await system.member.create({ data: { id: randomUUID(), ...owner } });
    await system.spaceMember.create({ data: { id: membershipId, spaceId, ...owner } });
    await system.bot.create({
      data: { id: botId, spaceId, userId, name: "Planner", color: "blue" },
    });
    await system.thread.create({
      data: { id: threadId, spaceId, userId, memberBotId: botId, memberUserId: userId },
    });
  });

  afterEach(async () => {
    for (const key of keys) await publisher.cancel(key);
    keys.clear();
    await system.goal.deleteMany({ where: { spaceId } });
    await system.task.deleteMany({ where: { spaceId } });
  });

  afterAll(async () => {
    try {
      await system.organization.deleteMany({ where: { id: organizationId } });
      await system.user.deleteMany({ where: { id: userId } });
    } finally {
      await publisher.close();
      await writer.end();
      for (const client of [reader, db]) {
        await client.prisma.$disconnect();
        await client.pool.end();
      }
    }
  });

  function candidateFor(goal: string, runId: string, generation = "3"): Scene {
    const { key } = goalJobKey({ stage: "attempt", workId: runId, generation });
    keys.add(key);
    keys.add(runJobKey(runId));
    return { candidate: { goal, stage: "attempt", generation, batchId: runId, runId }, runId, key };
  }

  async function scene({
    phase = "running",
    generation = 3n,
    state = "open",
    batchGeneration = generation,
    status = "queued",
    wakeAt = null,
    leaseExpiresAt = null,
    trigger = "goal",
    endsAt = null,
  }: {
    phase?: string;
    generation?: bigint;
    state?: string;
    batchGeneration?: bigint;
    status?: string;
    wakeAt?: Date | null;
    leaseExpiresAt?: Date | null;
    trigger?: string;
    endsAt?: Date | null;
  } = {}): Promise<Scene> {
    const goal = randomUUID();
    const runId = randomUUID();
    await system.$transaction(async (tx) => {
      await tx.goal.create({
        data: {
          id: goal,
          spaceId,
          ownerId: userId,
          membershipId,
          botId,
          threadId,
          creationKey: goal,
          creationHash: "hash",
          instructionRef: "instruction",
          policyRef: "policy",
          phase,
          generation,
          endsAt,
        },
      });
      const task = await tx.task.create({
        data: { ...chat, prompt: "Repair fixture", status: "queued" },
      });
      await tx.run.create({
        data: {
          ...chat,
          id: runId,
          taskId: task.id,
          trigger,
          status,
          wakeAt,
          leaseExpiresAt,
          ...(leaseExpiresAt ? { leaseOwner: "fixture", leaseFence: 1 } : {}),
        },
      });
      await tx.goalBatch.create({
        data: { goalId: goal, batchId: runId, runId, generation: batchGeneration, state },
      });
    });
    return candidateFor(goal, runId);
  }

  async function work() {
    return {
      goals: await observer.goal.findMany({ where: { spaceId }, orderBy: { id: "asc" } }),
      batches: await observer.goalBatch.findMany({
        where: { goal: { spaceId } },
        orderBy: { goalId: "asc" },
      }),
      runs: await observer.run.findMany({ where: { spaceId }, orderBy: { id: "asc" } }),
    };
  }

  async function jobs() {
    const result = await reader.pool.query<{
      key: string | null;
      identifier: string;
      queue: string | null;
      payload: unknown;
      runAt: Date;
      attempts: number;
      lockedAt: Date | null;
    }>(`SELECT j.key, t.identifier, q.queue_name AS queue, j.payload, j.run_at AS "runAt",
               j.attempts, j.locked_at AS "lockedAt"
        FROM graphile_worker._private_jobs j
        JOIN graphile_worker._private_tasks t ON t.id = j.task_id
        LEFT JOIN graphile_worker._private_job_queues q ON q.id = j.job_queue_id
        ORDER BY j.id`);
    return result.rows.map((row) => ({
      ...row,
      payload: unwrapJobPayload(row.payload).payload,
      runAt: new Date(row.runAt),
    }));
  }

  async function now() {
    const result = await reader.pool.query<{ now: Date }>("SELECT clock_timestamp() AS now");
    return result.rows[0]!.now.getTime();
  }

  async function snapshot() {
    return { work: await work(), jobs: await jobs() };
  }

  function expectCover(rows: Awaited<ReturnType<typeof jobs>>, { candidate, key, runId }: Scene) {
    const covers = rows.filter((row) => row.key === key);
    expect(covers).toEqual([
      {
        key,
        identifier: "goal.recover",
        queue: null,
        attempts: 0,
        lockedAt: null,
        payload: { version: 1, stage: "attempt", workId: runId, generation: candidate.generation },
        runAt: expect.any(Date),
      },
    ]);
    return covers[0]!.runAt.getTime();
  }

  it("replaces a deleted cover once, due on the database clock, without waking or changing work", async () => {
    const gap = await scene();
    const backups = createGoalBackups(publisher);
    await system.$transaction((tx) => backups.coverIn(tx, "attempt", gap.runId, "3", 300, 30));
    await publisher.cancel(gap.key);
    const before = await snapshot();
    expect(before.jobs.some((row) => row.key === gap.key)).toBe(false);
    const start = await now();
    vi.useFakeTimers({ toFake: ["Date"], now: start + 86_400_000 });
    try {
      await expect(repairMissingCover(gap.candidate)).resolves.toBe("repaired");
    } finally {
      vi.useRealTimers();
    }
    const end = await now();
    const after = await snapshot();
    const due = expectCover(after.jobs, gap);
    expect(due).toBeGreaterThanOrEqual(start);
    expect(due).toBeLessThanOrEqual(end);
    expect(after.jobs.filter((row) => row.key !== gap.key)).toEqual(before.jobs);
    expect(after.work).toEqual(before.work);
    await expect(repairMissingCover(gap.candidate)).resolves.toBe("skipped");
    expect(await snapshot()).toEqual(after);
  });

  it.each([false, true])("preserves an existing retry, locked = %s", async (locked) => {
    const gap = await scene();
    await system.$transaction((tx) =>
      createGoalBackups(publisher).coverIn(tx, "attempt", gap.runId, "3", 300, 30),
    );
    await reader.pool.query(
      `UPDATE graphile_worker._private_jobs SET attempts = 2,
       locked_at = CASE WHEN $2 THEN clock_timestamp() END,
       locked_by = CASE WHEN $2 THEN 'fixture' END WHERE key = $1`,
      [gap.key, locked],
    );
    try {
      const before = await snapshot();
      expect(before.jobs.find((row) => row.key === gap.key)).toMatchObject({
        attempts: 2,
        lockedAt: locked ? expect.any(Date) : null,
      });
      await expect(repairMissingCover(gap.candidate)).resolves.toBe("skipped");
      expect(await snapshot()).toEqual(before);
    } finally {
      if (locked) {
        await reader.pool.query(
          "UPDATE graphile_worker._private_jobs SET locked_at = null, locked_by = null WHERE key = $1",
          [gap.key],
        );
      }
    }
  });

  const future = new Date("2100-01-01T00:00:00Z");
  it.each([
    { phase: "paused", generation: 4n },
    { phase: "paused" },
    { phase: "stopped" },
    { phase: "waiting_input" },
    { generation: 4n },
    { batchGeneration: 2n },
    { state: "closed" },
    { status: "waiting_input" },
    { status: "waiting_takeover" },
    { wakeAt: future },
    { status: "running", leaseExpiresAt: future },
    { status: "leased", leaseExpiresAt: future },
    { status: "completed" },
    { endsAt: new Date(0) },
    { trigger: "user" },
  ])("skips without writes for %o", async (conditions) => {
    const { candidate } = await scene(conditions);
    const before = await snapshot();
    await expect(repairMissingCover(candidate)).resolves.toBe("skipped");
    expect(await snapshot()).toEqual(before);
  });

  // Start repairs behind a real writer. A second waiter can queue behind the first tuple lock.
  async function race(gap: Scene, action: "pause" | "reopen" | "expire" | { threadId: string }) {
    const count = action === "reopen" ? 2 : 1;
    const pending: ReturnType<typeof repairMissingCover>[] = [];
    let releaseTime = 0;
    try {
      await system.$transaction(
        async (tx) => {
          const [holder] = await tx.$queryRaw<[{ pid: number }]>`
          SELECT pg_backend_pid() AS pid FROM goals WHERE id = ${gap.candidate.goal} FOR UPDATE`;
          for (let i = 0; i < count; i++) pending.push(repairMissingCover(gap.candidate));
          await vi.waitFor(
            async () => {
              const blocked = await reader.pool.query(
                `WITH RECURSIVE chain(pid) AS (
               SELECT $1::int
               UNION
               SELECT a.pid FROM pg_stat_activity a JOIN chain c ON c.pid = ANY(pg_blocking_pids(a.pid))
             ) SELECT pid FROM chain WHERE pid <> $1`,
                [holder.pid],
              );
              expect(blocked.rowCount).toBe(count);
            },
            { timeout: 5000, interval: 50 },
          );
          if (typeof action === "object") {
            await tx.run.update({ where: { id: gap.runId }, data: action });
          } else if (action === "expire") {
            await tx.goal.update({
              where: { id: gap.candidate.goal },
              data: { endsAt: new Date(0) },
            });
          } else {
            await tx.goal.update({
              where: { id: gap.candidate.goal },
              data:
                action === "pause"
                  ? { phase: "paused", generation: { increment: 1n } }
                  : { phase: "ready" },
            });
            if (action === "reopen") {
              await tx.goalBatch.update({
                where: { runId: gap.runId },
                data: { generation: BigInt(gap.candidate.generation) },
              });
            }
          }
          releaseTime = await now();
        },
        { timeout: 15_000 },
      );
    } finally {
      await Promise.allSettled(pending);
    }
    return { results: await Promise.all(pending), releaseTime };
  }

  const scan = createRecoveryGapReader(system);
  const gaps = () => runAsSystem("observe missing goal covers", async () => (await scan()).refs);

  async function scannedGap() {
    const gap = await scene();
    const refs = await gaps();
    expect(refs).toEqual([expect.objectContaining(gap.candidate)]);
    return { ...gap, candidate: refs[0]! };
  }

  it("repairs a missing cover once across two reconciliation passes without waking the run", async () => {
    const gap = await scannedGap();
    const before = await snapshot();
    async function reconcile() {
      const reconciler = createJobReconciler({ prisma: system, jobs: publisher });
      try {
        await reconciler.reconcileOnce();
      } finally {
        await reconciler.stop();
      }
    }
    await reconcile();
    const after = await snapshot();
    expectCover(after.jobs, gap);
    expect(after.jobs.filter((job) => job.key !== gap.key)).toEqual(before.jobs);
    expect(after.work).toEqual(before.work);
    expect(await gaps()).toEqual([]);
    await reconcile();
    expect(await snapshot()).toEqual(after);
  });

  const replacementBot = () =>
    system.bot.create({ data: { spaceId, userId, name: "Replacement", color: "blue" } });

  async function replacementThread() {
    const other = await replacementBot();
    const thread = await system.thread.create({
      data: { spaceId, userId, memberUserId: userId, memberBotId: other.id },
    });
    return { threadId: thread.id };
  }

  it.each(["pause", "expire", "rebind"] as const)(
    "skips a scanned gap when the holder changes the goal or run before repair (%s)",
    async (action) => {
      const gap = await scannedGap();
      const before = await jobs();
      const change = action === "rebind" ? await replacementThread() : action;
      const { results } = await race(gap, change);
      expect(results).toEqual(["skipped"]);
      if (action === "pause") {
        expect((await work()).goals).toMatchObject([{ phase: "paused", generation: 4n }]);
      }
      expect(await jobs()).toEqual(before);
      expect(await gaps()).toEqual([]);
    },
  );

  it("does not repair a scanned gap when its private chat no longer belongs to the goal bot", async () => {
    const gap = await scannedGap();
    const replacement = await replacementBot();
    const before = await jobs();
    try {
      await system.thread.update({
        where: { id: threadId },
        data: { memberBotId: replacement.id },
      });
      await expect(repairMissingCover(gap.candidate)).resolves.toBe("skipped");
      expect(await jobs()).toEqual(before);
    } finally {
      await system.thread.update({ where: { id: threadId }, data: { memberBotId: botId } });
    }
  });

  it("leaves one current key when two repairs wait for reopening", async () => {
    const paused = await scene({ phase: "paused", generation: 4n, batchGeneration: 3n });
    const gap = candidateFor(paused.candidate.goal, paused.runId, "4");
    const before = await jobs();
    const { results, releaseTime } = await race(gap, "reopen");
    expect(results.sort()).toEqual(["repaired", "skipped"]);
    const after = await jobs();
    expect(expectCover(after, gap)).toBeGreaterThanOrEqual(releaseTime);
    expect(after.filter((row) => row.key !== gap.key)).toEqual(before);
  });

  it("does not transfer a stale candidate to a different batch or run", async () => {
    const { candidate } = await scene();
    const before = await snapshot();
    await expect(repairMissingCover({ ...candidate, batchId: randomUUID() })).resolves.toBe(
      "skipped",
    );
    await expect(repairMissingCover({ ...candidate, runId: randomUUID() })).resolves.toBe(
      "skipped",
    );
    expect(await snapshot()).toEqual(before);
  });

  it("replaces an exhausted backup without starting the attempt", async () => {
    const gap = await scene();
    await system.$transaction((tx) =>
      createGoalBackups(publisher).coverIn(tx, "attempt", gap.runId, "3", 300, 30),
    );
    await reader.pool.query(
      "UPDATE graphile_worker._private_jobs SET attempts = max_attempts WHERE key = $1",
      [gap.key],
    );
    const before = await work();
    await expect(repairMissingCover(gap.candidate)).resolves.toBe("repaired");
    expectCover(await jobs(), gap);
    expect(await work()).toEqual(before);
  });

  class FailingPublisher extends GraphileJobPublisher {
    constructor(private readonly failedKey: string) {
      super(writer);
    }

    override async enqueueIn(tx: JobTransaction, job: BackgroundJob) {
      await super.enqueueIn(tx, job);
      if (job.replaceKey === this.failedKey) throw new Error("failure after adding cover");
    }
  }

  it("rejects and rolls back a real job insert when publishing throws", async () => {
    const gap = await scene();
    const before = await snapshot();
    const jobs = new FailingPublisher(gap.key);
    try {
      const reconciler = createJobReconciler({ prisma: system, jobs });
      await expect(reconciler.repairMissingCover(gap.candidate)).rejects.toThrow(
        "failure after adding cover",
      );
      expect(await snapshot()).toEqual(before);
    } finally {
      await jobs.close();
    }
  });

  it("scans once, reports a failed insert and repairs the next expired attempt", async () => {
    const first = await scene();
    const next = await scene({ status: "running", leaseExpiresAt: new Date(0) });
    const publisher = new FailingPublisher(first.key);
    const reconciler = createJobReconciler({ prisma: system, jobs: publisher });
    const previous = getLogger();
    const sink = createTestSink();
    installLogger(createLogger({ service: "test", sinks: [sink] }));
    try {
      await reconciler.reconcileOnce();
    } finally {
      await reconciler.stop();
      installLogger(previous);
      await publisher.close();
    }
    expect(
      sink.events.some(
        (event) => event.level === "error" && event.error?.message === "failure after adding cover",
      ),
    ).toBe(true);
    const rows = await jobs();
    expect(rows.some((row) => row.key === first.key)).toBe(false);
    expectCover(rows, next);
    expect(rows.every((row) => row.identifier === "goal.recover")).toBe(true);
  });

  it("keeps normal run recovery outside goal attempts", async () => {
    const gap = await scene({ trigger: "user" });
    const reconciler = createJobReconciler({ prisma: system, jobs: publisher });
    try {
      await reconciler.reconcileOnce();
    } finally {
      await reconciler.stop();
    }

    const rows = await jobs();
    expect(rows.find((row) => row.key === runJobKey(gap.runId))?.identifier).toBe("run.continue");
    expect(rows.some((row) => row.key === gap.key)).toBe(false);
  });

  it("refuses malformed candidates and skips other stages before taking a database connection", async () => {
    const { candidate } = await scene();
    const before = await snapshot();
    const acquire = vi.fn();
    db.pool.on("acquire", acquire);
    try {
      for (const invalid of [{ goal: "" }, { generation: "0" }, { generation: "x" }]) {
        await expect(repairMissingCover({ ...candidate, ...invalid })).rejects.toThrow(TypeError);
      }
      for (const stage of ["timer", "delivery"] as const) {
        await expect(repairMissingCover({ ...candidate, stage })).resolves.toBe("skipped");
      }
      expect(acquire).not.toHaveBeenCalled();
    } finally {
      db.pool.off("acquire", acquire);
    }
    expect(await snapshot()).toEqual(before);
  });
});
