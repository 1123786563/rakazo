import { randomUUID } from "node:crypto";
import type { GoalJobPayload } from "@rakazo/adapter-kit";
import { goalJobKey } from "@rakazo/adapter-kit";
import type { Prisma } from "@rakazo/db";
import { asSystem, createDb, runAsSystem } from "@rakazo/db";
import { getLogger, unwrapJobPayload } from "@rakazo/logging";
import { Pool } from "pg";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { createGoalBackups } from "../../goals/backup.js";
import type { ExecutorDeps } from "../executor/executor-deps.js";
import { GraphileJobPublisher } from "../wakeups/wakeup.js";
import { claimRun, renewRunLease } from "./run-lifecycle.js";

const databaseUrl = process.env.DATABASE_URL;
const describePostgres =
  process.env.VERIFY_DATABASE === "1" && databaseUrl ? describe : describe.skip;

const GENERATION = 2n;
const FENCE = 4;
const OWNER = "worker-a";
const MARGIN_MS = 30_000;
const PRIOR_BACKUP_BASE = new Date("2099-01-01T00:00:00.000Z");

type BackupRow = {
  key: string;
  payload: GoalJobPayload;
  runAt: Date;
  attempts: number;
  lastError: string | null;
};
type Scene = { goalId: string | null; runId: string; key: string | null };
type SceneOptions = { batch?: boolean; trigger?: string; status?: string };

describePostgres("renewing a goal run's lease moves its protection (PostgreSQL)", () => {
  const suffix = randomUUID();
  const organization = `goal-renew-org-${suffix}`;
  const space = `goal-renew-space-${suffix}`;
  const db = createDb(databaseUrl!);
  const system = asSystem(db.prisma);
  const reader = createDb(databaseUrl!);
  const readerSystem = asSystem(reader.prisma);
  const writerPool = new Pool({ connectionString: databaseUrl, max: 4 });
  const publisher = new GraphileJobPublisher(writerPool);
  const created = new Set<string>();
  const userIds: string[] = [];
  let botId = "";

  /** The worker's own dependencies: the system context on one connection and the job publisher. */
  const depsOf = (jobs: unknown = publisher) =>
    ({ prisma: asSystem(db.prisma), jobs }) as unknown as ExecutorDeps;

  /**
   * A member with a chat and a run she leases to `OWNER` at `FENCE`. Unless asked for an
   * ordinary run, the run belongs to an open batch of her goal and is guarded by a protection
   * an earlier worker left a failure on.
   */
  async function scene(name: string, options: SceneOptions = {}): Promise<Scene> {
    const userId = `goal-renew-${name}-${suffix}`;
    userIds.push(userId);
    await system.user.create({
      data: { id: userId, name, email: `${userId}@example.test`, emailVerified: false },
    });
    const member = { organizationId: organization, userId, role: "owner", createdAt: new Date() };
    await system.member.create({ data: { id: randomUUID(), ...member } });
    const membership = await system.spaceMember.create({
      data: { id: randomUUID(), spaceId: space, ...member },
    });
    const thread = await system.thread.create({
      data: { spaceId: space, userId, memberBotId: botId, memberUserId: userId },
    });
    const goalId = `goal-renew-${name}-${suffix}`;
    const owner = { spaceId: space, botId, threadId: thread.id, userId };
    if (options.batch !== false) {
      await system.goal.create({
        data: {
          id: goalId,
          spaceId: space,
          ownerId: userId,
          membershipId: membership.id,
          botId,
          threadId: thread.id,
          creationKey: `k-${goalId}`,
          creationHash: `hash-${goalId}`,
          instructionRef: `instruction-${goalId}`,
          policyRef: `policy-${goalId}`,
          generation: GENERATION,
          phase: "running",
        },
      });
    }
    const task = await system.task.create({ data: { ...owner, prompt: name, status: "running" } });
    const run = await system.run.create({
      data: {
        ...owner,
        taskId: task.id,
        trigger: options.trigger ?? "goal",
        status: options.status ?? "running",
        leaseOwner: OWNER,
        leaseFence: FENCE,
        leaseExpiresAt: new Date(Date.now() + 60_000),
      },
    });
    await system.attempt.create({ data: { runId: run.id, fence: FENCE, status: "running" } });
    if (options.batch === false) return { goalId: null, runId: run.id, key: null };
    await system.goalBatch.create({
      data: { goalId, batchId: run.id, runId: run.id, generation: GENERATION, state: "open" },
    });
    const key = goalJobKey({ stage: "attempt", workId: run.id, generation: "2" }).key;
    created.add(key);
    await system.$transaction((tx) =>
      createGoalBackups(publisher, () => PRIOR_BACKUP_BASE).coverIn(
        tx,
        "attempt",
        run.id,
        "2",
        300,
        30,
      ),
    );
    await system.$executeRaw`UPDATE graphile_worker._private_jobs
      SET attempts = 2, last_error = 'earlier failure' WHERE key = ${key}`;
    return { goalId, runId: run.id, key };
  }

  const dbNow = async (): Promise<Date> =>
    new Date(
      (await reader.pool.query<{ now: Date }>("select clock_timestamp() as now")).rows[0]!.now,
    );

  const leaseOf = (runId: string) =>
    readerSystem.run.findUniqueOrThrow({
      where: { id: runId },
      select: {
        status: true,
        leaseOwner: true,
        leaseFence: true,
        leaseExpiresAt: true,
      },
    });

  /** Every `goal.recover` row of one work id, read on the reader connection. */
  async function recoveriesOf(workId: string): Promise<BackupRow[]> {
    const result = await reader.pool.query<{
      key: string;
      payload: unknown;
      run_at: Date;
      attempts: number;
      last_error: string | null;
    }>(
      `select j.key, j.payload, j.run_at, j.attempts, j.last_error
       from graphile_worker._private_jobs j
       join graphile_worker._private_tasks t on t.id = j.task_id
       where t.identifier = 'goal.recover'
       order by j.key`,
    );
    return result.rows
      .filter((row) => (unwrapJobPayload(row.payload).payload as GoalJobPayload).workId === workId)
      .map((row) => ({
        key: row.key,
        payload: unwrapJobPayload(row.payload).payload as GoalJobPayload,
        runAt: new Date(row.run_at),
        attempts: row.attempts,
        lastError: row.last_error,
      }));
  }

  /** The lease and the protection, as another connection reads them. */
  const stateOf = async (s: Scene) => ({
    run: await leaseOf(s.runId),
    recoveries: await recoveriesOf(s.runId),
  });

  /** Resolves once a session waits for the lock on a run row. */
  const untilARenewalWaits = () =>
    vi.waitFor(async () => {
      const waiting = await reader.pool.query<{ n: number }>(
        `select count(*)::int as n from pg_stat_activity
         where wait_event_type = 'Lock' and query like '%FROM "runs"%'`,
      );
      expect(waiting.rows[0]!.n).toBeGreaterThan(0);
    });

  beforeAll(async () => {
    await system.organization.create({
      data: { id: organization, name: "Goal renew", slug: organization, createdAt: new Date() },
    });
    await system.space.create({ data: { id: space, organizationId: organization, name: "Goals" } });
    const founderId = `goal-renew-founder-${suffix}`;
    userIds.push(founderId);
    await system.user.create({
      data: {
        id: founderId,
        name: "Founder",
        email: `${founderId}@example.test`,
        emailVerified: false,
      },
    });
    await system.member.create({
      data: {
        id: randomUUID(),
        organizationId: organization,
        userId: founderId,
        role: "owner",
        createdAt: new Date(),
      },
    });
    botId = (
      await system.bot.create({
        data: { spaceId: space, userId: founderId, name: "Planner", color: "blue" },
        select: { id: true },
      })
    ).id;
  });

  afterEach(async () => {
    vi.restoreAllMocks();
    const mine = [...created];
    created.clear();
    for (const key of mine) await publisher.cancel(key);
  });

  afterAll(async () => {
    await publisher.close();
    await reader.prisma.$disconnect();
    await reader.pool.end();
    try {
      await system.goal.deleteMany({ where: { spaceId: space } });
      await system.organization.deleteMany({ where: { id: organization } });
      await system.user.deleteMany({ where: { id: { in: userIds } } });
    } finally {
      await db.prisma.$disconnect();
      await db.pool.end();
      await writerPool.end();
    }
  });

  it("moves a goal run's protection with each renewal, a margin after the new lease", async () => {
    const s = await scene("twice");
    for (const leaseSeconds of [420, 540]) {
      const before = await dbNow();
      expect(await renewRunLease(depsOf(), s.runId, OWNER, FENCE, leaseSeconds)).toBe(true);
      const after = await dbNow();
      const { leaseExpiresAt } = await leaseOf(s.runId);
      expect(leaseExpiresAt!.getTime()).toBeGreaterThanOrEqual(
        before.getTime() + leaseSeconds * 1000,
      );
      expect(leaseExpiresAt!.getTime()).toBeLessThanOrEqual(after.getTime() + leaseSeconds * 1000);
      // Read on another connection: the protection is due a margin after the lease, which is at
      // least 450 then 570 seconds after each renewal began.
      const due = new Date(leaseExpiresAt!.getTime() + MARGIN_MS);
      expect(due.getTime() - before.getTime()).toBeGreaterThanOrEqual((leaseSeconds + 30) * 1000);
      expect(await recoveriesOf(s.runId)).toEqual([
        {
          key: s.key,
          payload: { version: 1, stage: "attempt", workId: s.runId, generation: "2" },
          runAt: due,
          attempts: 0,
          lastError: null,
        },
      ]);
    }
  });

  it("keeps a five-minute lease and a thirty-second margin when the caller names neither", async () => {
    const s = await scene("defaults");
    const before = await dbNow();
    expect(await renewRunLease(depsOf(), s.runId, OWNER, FENCE)).toBe(true);
    const after = await dbNow();
    const { leaseExpiresAt } = await leaseOf(s.runId);
    // Five minutes from a database clock read between the two readings.
    expect(leaseExpiresAt!.getTime() - before.getTime()).toBeGreaterThanOrEqual(300_000);
    expect(leaseExpiresAt!.getTime() - after.getTime()).toBeLessThanOrEqual(300_000);
    expect((await recoveriesOf(s.runId))[0]!.runAt.getTime()).toBe(
      leaseExpiresAt!.getTime() + MARGIN_MS,
    );
  });

  it("renews nothing for a worker that no longer holds the lease", async () => {
    const otherOwner = await scene("other-owner");
    const keptFromOther = await stateOf(otherOwner);
    expect(await renewRunLease(depsOf(), otherOwner.runId, "worker-b", FENCE, 420)).toBe(false);
    expect(await stateOf(otherOwner)).toEqual(keptFromOther);

    const oldFence = await scene("old-fence");
    const keptFromFence = await stateOf(oldFence);
    expect(await renewRunLease(depsOf(), oldFence.runId, OWNER, FENCE - 1, 420)).toBe(false);
    expect(await stateOf(oldFence)).toEqual(keptFromFence);

    const waiting = await scene("waiting", { status: "waiting_input" });
    const keptFromWaiting = await stateOf(waiting);
    expect(await renewRunLease(depsOf(), waiting.runId, OWNER, FENCE, 420)).toBe(false);
    expect(await stateOf(waiting)).toEqual(keptFromWaiting);
  });

  it("stops the old worker's renewal once another worker holds the lease", async () => {
    const s = await scene("taken-over");
    const log = vi.spyOn(getLogger(), "info");
    // The lease runs out and another worker claims the run under a new fence.
    await system.$executeRaw`UPDATE runs
      SET "leaseExpiresAt" = clock_timestamp() - interval '1 second' WHERE id = ${s.runId}`;
    const run = await readerSystem.run.findUniqueOrThrow({ where: { id: s.runId } });
    expect(
      (await claimRun(depsOf(), run, "worker-b", { batchId: s.runId, generation: "2" }))?.fence,
    ).toBe(FENCE + 1);
    const kept = await stateOf(s);
    expect(await renewRunLease(depsOf(), s.runId, OWNER, FENCE, 420)).toBe(false);
    expect(await stateOf(s)).toEqual(kept);
    expect((await leaseOf(s.runId)).leaseOwner).toBe("worker-b");
    expect(log).toHaveBeenCalledWith("goal.runtime", {
      stage: "takeover",
      version: 1,
      outcome: "granted",
    });
    expect(log).toHaveBeenCalledWith("goal.runtime", {
      stage: "cover",
      version: 1,
      outcome: "covered",
    });
    expect(log).toHaveBeenCalledWith("goal.runtime", {
      stage: "write",
      version: 1,
      outcome: "stale",
    });
  });

  it.each(["lease", "deadline", "generation", "batch"] as const)(
    "leaves the backup alone after the %s expires",
    async (cause) => {
      const sceneOfRun = await scene(`expired-${cause}`);
      const { runId, goalId } = sceneOfRun;
      if (cause === "lease")
        await system.run.update({ where: { id: runId }, data: { leaseExpiresAt: new Date(0) } });
      if (cause === "deadline")
        await system.goal.update({ where: { id: goalId! }, data: { endsAt: new Date(0) } });
      if (cause === "generation")
        await system.goal.update({
          where: { id: goalId! },
          data: { generation: { increment: 1n } },
        });
      if (cause === "batch")
        await system.goalBatch.update({ where: { runId }, data: { state: "aborted" } });
      const before = await stateOf(sceneOfRun);
      expect(await renewRunLease(depsOf(), { id: runId, trigger: "goal" }, OWNER, FENCE)).toBe(
        false,
      );
      expect(await stateOf(sceneOfRun)).toEqual(before);
    },
  );

  it("counts a lease from the moment its row lock is taken, not from before the wait", async () => {
    const s = await scene("lock-wait");
    const holder = await runAsSystem("hold a run row while its renewal waits", () =>
      db.pool.connect(),
    );
    try {
      await holder.query("BEGIN");
      await holder.query(`SELECT "id" FROM "runs" WHERE "id" = $1 FOR UPDATE`, [s.runId]);
      const renewal = renewRunLease(depsOf(), s.runId, OWNER, FENCE, 420);
      await untilARenewalWaits();
      // A moment the renewal has been waiting for, measured while the row is still held.
      await reader.pool.query("select pg_sleep(0.05)");
      const held = await dbNow();
      await holder.query("COMMIT");
      expect(await renewal).toBe(true);
      const { leaseExpiresAt } = await leaseOf(s.runId);
      expect(leaseExpiresAt!.getTime()).toBeGreaterThanOrEqual(held.getTime() + 420_000);
      expect((await recoveriesOf(s.runId))[0]!.runAt.getTime()).toBe(
        leaseExpiresAt!.getTime() + MARGIN_MS,
      );
    } finally {
      holder.release();
    }
  });

  it("renews nothing when a takeover finishes while the renewal waits for the row", async () => {
    const s = await scene("overtaken-waiting");
    const kept = { run: await leaseOf(s.runId), recoveries: await recoveriesOf(s.runId) };
    const holder = await runAsSystem("take a run over while its renewal waits", () =>
      db.pool.connect(),
    );
    try {
      await holder.query("BEGIN");
      await holder.query(
        `UPDATE "runs" SET "leaseOwner" = 'worker-b', "leaseFence" = $2 WHERE "id" = $1`,
        [s.runId, FENCE + 1],
      );
      const renewal = renewRunLease(depsOf(), s.runId, OWNER, FENCE, 420);
      await untilARenewalWaits();
      await holder.query("COMMIT");
      expect(await renewal).toBe(false);
    } finally {
      holder.release();
    }
    // The lease moved only as the takeover left it; the protection did not move at all.
    expect(await leaseOf(s.runId)).toEqual({
      ...kept.run,
      leaseOwner: "worker-b",
      leaseFence: FENCE + 1,
    });
    expect(await recoveriesOf(s.runId)).toEqual(kept.recoveries);
  });

  it("takes the renewal back when its protection cannot be written", async () => {
    const s = await scene("failed-protection");
    expect(await renewRunLease(depsOf(), s.runId, OWNER, FENCE)).toBe(true);
    const kept = await stateOf(s);
    // The backup row is written and then its writer fails: both writes must come back.
    const broken = depsOf({
      enqueueIn: async (
        tx: Prisma.TransactionClient,
        job: Parameters<typeof publisher.enqueueIn>[1],
      ) => {
        await publisher.enqueueIn(tx, job);
        throw new Error("backup failed after the write");
      },
      cancelIn: (tx: Prisma.TransactionClient, key: string) => publisher.cancelIn(tx, key),
    });
    await expect(renewRunLease(broken, s.runId, OWNER, FENCE, 540)).rejects.toThrow(
      "backup failed after the write",
    );
    expect(await stateOf(s)).toEqual(kept);
  });

  it("renews an ordinary run's lease with no protection and no job publisher", async () => {
    const s = await scene("ordinary", { batch: false, trigger: "user" });
    const before = await dbNow();
    expect(
      await renewRunLease({ prisma: asSystem(db.prisma) } as never, s.runId, OWNER, FENCE),
    ).toBe(true);
    expect((await leaseOf(s.runId)).leaseExpiresAt!.getTime()).toBeGreaterThanOrEqual(
      before.getTime() + 300_000,
    );
    expect(await recoveriesOf(s.runId)).toEqual([]);
  });

  it("changes only the lease and the protection", async () => {
    const s = await scene("untouched");
    const goalId = s.goalId!;
    const goalBefore = await readerSystem.goal.findUniqueOrThrow({ where: { id: goalId } });
    const attemptsBefore = await readerSystem.attempt.findMany({ where: { runId: s.runId } });
    const batchesBefore = await readerSystem.goalBatch.findMany({ where: { goalId } });

    expect(await renewRunLease(depsOf(), s.runId, OWNER, FENCE, 420)).toBe(true);

    expect(await readerSystem.goal.findUniqueOrThrow({ where: { id: goalId } })).toEqual(
      goalBefore,
    );
    expect(await readerSystem.attempt.findMany({ where: { runId: s.runId } })).toEqual(
      attemptsBefore,
    );
    expect(await readerSystem.goalBatch.findMany({ where: { goalId } })).toEqual(batchesBefore);
    expect((await leaseOf(s.runId)).leaseOwner).toBe(OWNER);
    expect((await leaseOf(s.runId)).leaseFence).toBe(FENCE);
  });
});
