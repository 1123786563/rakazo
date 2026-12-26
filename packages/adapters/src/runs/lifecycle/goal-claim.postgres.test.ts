import { randomUUID } from "node:crypto";
import type { GoalJobPayload } from "@rakazo/adapter-kit";
import { goalJobKey } from "@rakazo/adapter-kit";
import type { Deferred } from "@rakazo/core/test-async";
import { deferred } from "@rakazo/core/test-async";
import type { Prisma } from "@rakazo/db";
import { asSystem, createDb } from "@rakazo/db";
import { unwrapJobPayload } from "@rakazo/logging";
import { Pool } from "pg";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { createGoalBackups } from "../../goals/backup.js";
import type { ExecutorDeps } from "../executor/executor-deps.js";
import { GraphileJobPublisher } from "../wakeups/wakeup.js";
import type { GoalRunClaim } from "./run-lifecycle.js";
import { claimRun } from "./run-lifecycle.js";

const databaseUrl = process.env.DATABASE_URL;
const describePostgres =
  process.env.VERIFY_DATABASE === "1" && databaseUrl ? describe : describe.skip;

const GENERATION = 2n;
const PRIOR_FENCE = 4;
const LEASE_MS = 300_000;
const MARGIN_MS = 30_000;
const PRIOR_BACKUP_BASE = new Date("2099-01-01T00:00:00.000Z");

type ClaimableRun = Parameters<typeof claimRun>[1];
type BackupRow = {
  key: string;
  payload: GoalJobPayload;
  runAt: Date;
  attempts: number;
  lastError: string | null;
};
type Owner = { userId: string; membershipId: string; threadId: string };
type Scene = {
  who: Owner;
  goalId: string;
  taskId: string;
  batchId: string;
  run: ClaimableRun;
  attemptId: string;
  generation: bigint;
  batchGeneration: bigint;
  key: string;
};
type SceneOptions = {
  phase?: string;
  generation?: bigint;
  batchGeneration?: bigint;
  endsAt?: Date | null;
  batch?: boolean;
  batchState?: string;
  protection?: boolean;
  trigger?: string;
  run?: { status?: string; wakeAt?: Date | null; startedAt?: Date | null };
};

/** Every run column a caller reads, and every run column a refused claim must leave unchanged. */
const RUN_FIELDS = {
  id: true,
  spaceId: true,
  botId: true,
  threadId: true,
  trigger: true,
  clientNonce: true,
  status: true,
  checkpoint: true,
  leaseFence: true,
  leaseOwner: true,
  leaseExpiresAt: true,
  error: true,
  wakeAt: true,
  startedAt: true,
  lateSince: true,
  createdAt: true,
} as const;

describePostgres("claiming a goal run validates the goal and its open batch (PostgreSQL)", () => {
  const suffix = randomUUID();
  const organization = `goal-claim-org-${suffix}`;
  const space = `goal-claim-space-${suffix}`;
  const otherSpace = `goal-claim-other-${suffix}`;
  const db = createDb(databaseUrl!);
  const system = asSystem(db.prisma);
  const reader = createDb(databaseUrl!);
  const readerSystem = asSystem(reader.prisma);
  const writerPool = new Pool({ connectionString: databaseUrl, max: 4 });
  const publisher = new GraphileJobPublisher(writerPool);
  const clients: Array<ReturnType<typeof createDb>> = [];
  const created = new Set<string>();
  const userIds: string[] = [];
  let botId = "";
  let otherBotId = "";

  function clientOf(lane: number) {
    const existing = clients[lane];
    if (existing) return existing;
    const fresh = createDb(databaseUrl!);
    clients[lane] = fresh;
    return fresh;
  }

  /** One of eight independent connections, each claiming through its own ExecutorDeps. */
  const depsAt = (lane: number) =>
    ({ prisma: asSystem(clientOf(lane).prisma), jobs: publisher }) as unknown as ExecutorDeps;

  const claimOf = (scene: Scene, generation = scene.batchGeneration.toString()): GoalRunClaim => ({
    batchId: scene.batchId,
    generation,
  });

  async function member(name: string): Promise<Owner> {
    const userId = `goal-claim-${name}-${suffix}`;
    userIds.push(userId);
    await system.user.create({
      data: { id: userId, name, email: `${userId}@example.test`, emailVerified: false },
    });
    const at = new Date();
    const memberRow = { organizationId: organization, userId, role: "owner", createdAt: at };
    await system.member.create({ data: { id: randomUUID(), ...memberRow } });
    const membership = await system.spaceMember.create({
      data: { id: randomUUID(), spaceId: space, ...memberRow },
    });
    const thread = await system.thread.create({
      data: { spaceId: space, userId, memberBotId: botId, memberUserId: userId },
    });
    return { userId, membershipId: membership.id, threadId: thread.id };
  }

  /** One goal (ready unless asked otherwise), its queued goal run in an open batch, an attempt at fence 4 and its batch-open protection. */
  async function scene(name: string, options: SceneOptions = {}): Promise<Scene> {
    const who = await member(name);
    const generation = options.generation ?? GENERATION;
    const batchGeneration = options.batchGeneration ?? generation;
    const goalId = `goal-claim-${name}-${suffix}`;
    await system.goal.create({
      data: {
        id: goalId,
        spaceId: space,
        ownerId: who.userId,
        membershipId: who.membershipId,
        botId,
        threadId: who.threadId,
        creationKey: `k-${goalId}`,
        creationHash: `hash-${goalId}`,
        instructionRef: `instruction-${goalId}`,
        policyRef: `policy-${goalId}`,
        generation,
        phase: options.phase ?? "ready",
        endsAt: options.endsAt ?? null,
      },
    });
    const owner = { spaceId: space, botId, threadId: who.threadId, userId: who.userId };
    const task = await system.task.create({
      data: { ...owner, prompt: `goal:${goalId}`, status: "queued" },
    });
    const run = await system.run.create({
      data: {
        ...owner,
        taskId: task.id,
        trigger: options.trigger ?? "goal",
        status: options.run?.status ?? "queued",
        wakeAt: options.run?.wakeAt ?? null,
        startedAt: options.run?.startedAt ?? null,
        leaseFence: PRIOR_FENCE,
      },
    });
    if (options.batch !== false) {
      await system.goalBatch.create({
        data: {
          goalId,
          batchId: run.id,
          runId: run.id,
          generation: batchGeneration,
          state: options.batchState ?? "open",
        },
      });
    }
    const attempt = await system.attempt.create({
      data: { runId: run.id, fence: PRIOR_FENCE, status: "running" },
    });
    const generationText = batchGeneration.toString();
    const key = goalJobKey({ stage: "attempt", workId: run.id, generation: generationText }).key;
    created.add(key);
    if (options.protection !== false) await protect(run.id, generationText);
    return {
      who,
      goalId,
      taskId: task.id,
      batchId: run.id,
      run,
      attemptId: attempt.id,
      generation,
      batchGeneration,
      key,
    };
  }

  async function protect(runId: string, generation: string) {
    const key = await system.$transaction((tx) =>
      createGoalBackups(publisher, () => PRIOR_BACKUP_BASE).coverIn(
        tx,
        "attempt",
        runId,
        generation,
        300,
        30,
      ),
    );
    created.add(key);
    await system.$executeRaw`UPDATE graphile_worker._private_jobs
      SET attempts = 2, last_error = 'earlier failure' WHERE key = ${key}`;
    return key;
  }

  /** The run row as a caller reads it before claiming. */
  async function snapshotOf(runId: string): Promise<ClaimableRun> {
    return readerSystem.run.findUniqueOrThrow({ where: { id: runId }, select: RUN_FIELDS });
  }

  async function dbNow(): Promise<Date> {
    const result = await reader.pool.query<{ now: Date }>("select clock_timestamp() as now");
    return new Date(result.rows[0]!.now);
  }

  async function clockAt(tx: Prisma.TransactionClient): Promise<Date> {
    const [row] = await tx.$queryRaw<[{ now: Date }]>`SELECT clock_timestamp() AS "now"`;
    return new Date(row.now);
  }

  /** Polls the database clock on `tx` until it passes `instant`; never a sleep as evidence. */
  async function waitPast(tx: Prisma.TransactionClient, instant: Date): Promise<Date> {
    let latest = instant;
    await vi.waitFor(
      async () => {
        latest = await clockAt(tx);
        expect(latest.getTime()).toBeGreaterThan(instant.getTime());
      },
      { timeout: 5_000, interval: 50 },
    );
    return latest;
  }

  /** Every `goal.recover` row of one work id, read back on the reader connection. */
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

  /** Everything a refused or rolled-back claim must leave as it was. */
  async function stateOf(runId: string, goalId: string) {
    return {
      run: await readerSystem.run.findUniqueOrThrow({ where: { id: runId }, select: RUN_FIELDS }),
      goal: await readerSystem.goal.findUniqueOrThrow({
        where: { id: goalId },
        select: { phase: true, generation: true },
      }),
      batches: await readerSystem.goalBatch.findMany({
        where: { goalId },
        orderBy: { batchId: "asc" },
        select: { batchId: true, runId: true, generation: true, state: true },
      }),
      attempts: await readerSystem.attempt.findMany({
        where: { runId },
        orderBy: [{ fence: "asc" }, { id: "asc" }],
        select: { id: true, fence: true, status: true, finishedAt: true },
      }),
      recoveries: await recoveriesOf(runId),
    };
  }

  /** The single `goal.recover` row a successful claim at `leaseExpiresAt` leaves for the scene's run. */
  function protection(s: Scene, leaseExpiresAt: Date): BackupRow[] {
    return [
      {
        key: s.key,
        payload: {
          version: 1,
          stage: "attempt",
          workId: s.run.id,
          generation: s.batchGeneration.toString(),
        },
        runAt: new Date(leaseExpiresAt.getTime() + MARGIN_MS),
        attempts: 0,
        lastError: null,
      },
    ];
  }

  /** A claim that must lose and leave the run, goal, batches, attempts and backups as they were. */
  async function refused(
    s: Scene,
    how: { claim?: GoalRunClaim | null; run?: ClaimableRun; lane?: number; owner?: string } = {},
  ): Promise<void> {
    const before = await stateOf(s.run.id, s.goalId);
    const claim = how.claim === undefined ? claimOf(s) : how.claim;
    const run = how.run ?? s.run;
    const lane = how.lane ?? 0;
    const owner = how.owner ?? "worker-a";
    const answer =
      claim === null
        ? await claimRun(depsAt(lane), run, owner)
        : await claimRun(depsAt(lane), run, owner, claim);
    expect(answer).toBeUndefined();
    expect(await stateOf(s.run.id, s.goalId)).toEqual(before);
  }

  /** Gives the run a live lease of `owner` that ends `seconds` after the database clock. */
  async function holdLease(runId: string, owner: string, seconds: number): Promise<Date> {
    await system.$executeRaw`UPDATE runs SET status = 'running', "leaseOwner" = ${owner},
      "leaseExpiresAt" = (clock_timestamp() AT TIME ZONE 'UTC') + make_interval(secs => ${seconds}::int)
      WHERE id = ${runId}`;
    const stored = await readerSystem.run.findUniqueOrThrow({
      where: { id: runId },
      select: { leaseExpiresAt: true },
    });
    return stored.leaseExpiresAt!;
  }

  /** Takes the lock `hold` takes; commits `then` once the claim has been seen waiting on it. */
  const holdUntilWaitedFor = (
    started: Deferred,
    hold: (tx: Prisma.TransactionClient) => Promise<unknown>,
    then: (tx: Prisma.TransactionClient, blockedAt: Date) => Promise<unknown> = async () =>
      undefined,
  ) =>
    system.$transaction(
      async (tx) => {
        await hold(tx);
        started.resolve();
        const blockedAt = await vi.waitFor(
          async () => {
            const [blocked] = await tx.$queryRaw<Array<{ since: Date }>>`
              SELECT waitstart AS since FROM pg_locks
              WHERE NOT granted AND waitstart IS NOT NULL
                AND pg_backend_pid() = ANY(pg_blocking_pids(pid))`;
            expect(blocked).toBeDefined();
            return blocked!.since;
          },
          { timeout: 5_000, interval: 50 },
        );
        await then(tx, blockedAt);
      },
      { timeout: 15_000 },
    );

  beforeAll(async () => {
    await system.organization.create({
      data: { id: organization, name: "Goal claim", slug: organization, createdAt: new Date() },
    });
    await system.space.create({ data: { id: space, organizationId: organization, name: "Goals" } });
    await system.space.create({
      data: { id: otherSpace, organizationId: organization, name: "Elsewhere" },
    });
    const founderId = `goal-claim-founder-${suffix}`;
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
    const makeBot = async (name: string, color: string) =>
      (
        await system.bot.create({
          data: { spaceId: space, userId: founderId, name, color },
          select: { id: true },
        })
      ).id;
    botId = await makeBot("Planner", "blue");
    otherBotId = await makeBot("Second", "red");
  });

  afterEach(async () => {
    const mine = [...created];
    created.clear();
    for (const key of mine) await publisher.cancel(key);
  });

  afterAll(async () => {
    await publisher.close();
    await reader.prisma.$disconnect();
    await reader.pool.end();
    for (const client of clients) {
      await client.prisma.$disconnect();
      await client.pool.end();
    }
    await writerPool.end();
    try {
      await system.goal.deleteMany({ where: { spaceId: space } });
      await system.organization.deleteMany({ where: { id: organization } });
      await system.user.deleteMany({ where: { id: { in: userIds } } });
    } finally {
      await db.prisma.$disconnect();
      await db.pool.end();
    }
  });

  it("lets exactly one of eight concurrent claims take fence 5 with its backup, marks the goal running and interrupts the old attempt", async () => {
    const s = await scene("eight-claims");
    const workers = Array.from({ length: 8 }, (_, lane) => depsAt(lane));
    await Promise.all(workers.map(({ prisma }) => prisma.$queryRaw`SELECT 1`));
    const beforeClaim = await dbNow();
    const gate = deferred();
    const claims = workers.map(async (deps, lane) => {
      await gate.promise;
      return { lane, lease: await claimRun(deps, s.run, `worker-${lane}`, claimOf(s)) };
    });
    gate.resolve();
    const answers = await Promise.all(claims);
    const afterClaim = await dbNow();
    const winners = answers.filter((answer) => answer.lease !== undefined);
    expect(winners).toHaveLength(1);
    const { lane, lease } = winners[0]!;
    expect(s.key).toBe(`goal.job:${JSON.stringify(["attempt", s.run.id, "2"])}`);
    expect(lease).toEqual({
      fence: 5,
      current: { startedAt: null, lateSince: null },
      backupKey: s.key,
    });
    const stored = await stateOf(s.run.id, s.goalId);
    expect(stored.run).toMatchObject({
      status: "running",
      leaseOwner: `worker-${lane}`,
      leaseFence: 5,
      checkpoint: null,
      error: null,
      wakeAt: null,
    });
    const leaseExpiresAt = stored.run.leaseExpiresAt!;
    expect(leaseExpiresAt.getTime()).toBeGreaterThanOrEqual(beforeClaim.getTime() + LEASE_MS);
    expect(leaseExpiresAt.getTime()).toBeLessThanOrEqual(afterClaim.getTime() + LEASE_MS);
    expect(stored.goal.phase).toBe("running");
    expect(stored.attempts).toEqual([
      { id: s.attemptId, fence: PRIOR_FENCE, status: "interrupted", finishedAt: expect.any(Date) },
    ]);
    const finishedAt = stored.attempts[0]!.finishedAt!;
    expect(finishedAt.getTime()).toBeGreaterThanOrEqual(beforeClaim.getTime());
    expect(finishedAt.getTime()).toBeLessThanOrEqual(afterClaim.getTime());
    expect(stored.recoveries).toEqual(protection(s, leaseExpiresAt));
  });

  it("refuses a repeat claim while the lease is live, for another owner and the same one, touching nothing", async () => {
    const s = await scene("live-lease");
    expect((await claimRun(depsAt(0), s.run, "worker-a", claimOf(s)))?.fence).toBe(5);
    await system.$executeRawUnsafe(
      "update graphile_worker._private_jobs set attempts = 2, last_error = 'retrying' where key = $1",
      s.key,
    );
    const live = await snapshotOf(s.run.id);
    await refused(s, { run: live, claim: claimOf(s), owner: "worker-b" });
    await refused(s, { run: live, claim: claimOf(s), owner: "worker-a" });
  });

  it.each(["running", "leased"])(
    "takes over an expired %s lease with fence 6, replaces the backup and interrupts only the fenced-out running attempt",
    async (status) => {
      const s = await scene(`expired-lease-${status}`);
      const foreignKey = await protect(s.run.id, "1");
      const foreign = (await recoveriesOf(s.run.id)).find((job) => job.key === foreignKey);
      expect(foreign).toMatchObject({ attempts: 2, lastError: "earlier failure" });
      expect((await claimRun(depsAt(0), s.run, "worker-a", claimOf(s)))?.fence).toBe(5);
      await system.$executeRawUnsafe(
        "update graphile_worker._private_jobs set attempts = 2, last_error = 'retrying' where key = $1",
        s.key,
      );
      const liveAttempt = await system.attempt.create({
        data: { runId: s.run.id, fence: 5, status: "running" },
      });
      const sameFence = await system.attempt.create({
        data: { runId: s.run.id, fence: 6, status: "running" },
      });
      const finished = await system.attempt.create({
        data: { runId: s.run.id, fence: 3, status: "completed", finishedAt: await dbNow() },
      });
      await system.run.update({
        where: { id: s.run.id },
        data: { status, leaseExpiresAt: new Date((await dbNow()).getTime() - 60_000) },
      });
      const expired = await snapshotOf(s.run.id);
      const beforeClaim = await dbNow();
      const lease = await claimRun(depsAt(1), expired, "worker-b", claimOf(s));
      const afterClaim = await dbNow();
      expect(lease).toEqual({
        fence: 6,
        current: { startedAt: null, lateSince: null },
        backupKey: s.key,
      });
      const stored = await stateOf(s.run.id, s.goalId);
      expect(stored.run).toMatchObject({
        status: "running",
        leaseOwner: "worker-b",
        leaseFence: 6,
      });
      const leaseExpiresAt = stored.run.leaseExpiresAt!;
      expect(leaseExpiresAt.getTime()).toBeGreaterThanOrEqual(beforeClaim.getTime() + LEASE_MS);
      expect(leaseExpiresAt.getTime()).toBeLessThanOrEqual(afterClaim.getTime() + LEASE_MS);
      expect(stored.goal.phase).toBe("running");
      expect(stored.attempts).toEqual([
        { id: finished.id, fence: 3, status: "completed", finishedAt: finished.finishedAt },
        {
          id: s.attemptId,
          fence: PRIOR_FENCE,
          status: "interrupted",
          finishedAt: expect.any(Date),
        },
        { id: liveAttempt.id, fence: 5, status: "interrupted", finishedAt: expect.any(Date) },
        { id: sameFence.id, fence: 6, status: "running", finishedAt: null },
      ]);
      expect(stored.recoveries).toEqual([foreign, ...protection(s, leaseExpiresAt)]);
    },
  );

  it.each(["idle", "waiting_input", "waiting_resource", "paused", "budget", "review", "stopped"])(
    "refuses a goal in phase %s, leaving its run, attempts and backup as they were",
    async (phase) => {
      await refused(await scene(`phase-${phase}`, { phase }));
    },
  );

  it("refuses a goal paused and re-delegated to generation 3 under its generation-2 open batch", async () => {
    await refused(
      await scene("paused-raised", { phase: "paused", generation: 3n, batchGeneration: 2n }),
    );
  });

  it("refuses a claim naming a batch other than the run's open one", async () => {
    const s = await scene("other-batch");
    const closedBatch = `closed-${suffix}`;
    await system.goalBatch.create({
      data: {
        goalId: s.goalId,
        batchId: closedBatch,
        runId: null,
        generation: s.generation,
        state: "closed",
      },
    });
    await refused(s, { claim: { batchId: closedBatch, generation: "2" } });
  });

  it("refuses a claim whose open batch is closed", async () => {
    await refused(await scene("closed-batch", { batchState: "closed" }));
  });

  it("refuses a claim carrying generation 1 against a generation-2 batch, writing no generation-1 protection", async () => {
    const s = await scene("older-generation");
    created.add(goalJobKey({ stage: "attempt", workId: s.run.id, generation: "1" }).key);
    await refused(s, { claim: { batchId: s.batchId, generation: "1" } });
  });

  it("refuses an open batch left at generation 2 when the goal has moved to generation 3", async () => {
    await refused(await scene("stale-batch", { generation: 3n, batchGeneration: 2n }));
  });

  it("refuses run r1 claiming through the batch of run r2 and touches neither run", async () => {
    const r1 = await scene("batch-owner-r1");
    const r2 = await scene("batch-owner-r2");
    const before2 = await stateOf(r2.run.id, r2.goalId);
    await refused(r1, { claim: claimOf(r2) });
    expect(await stateOf(r2.run.id, r2.goalId)).toEqual(before2);
  });

  it("claims a goal whose grant ends later and refuses one whose grant ended, leaving it as it was", async () => {
    const open = await scene("grant-open", { endsAt: new Date(Date.now() + 3_600_000) });
    expect((await claimRun(depsAt(0), open.run, "worker-a", claimOf(open)))?.fence).toBe(5);
    await refused(await scene("grant-ended", { endsAt: new Date(Date.now() - 60_000) }), {
      lane: 1,
    });
  });

  it.each(["thread", "bot", "space"] as const)(
    "refuses a run moved to another %s than the goal's anchor",
    async (moved) => {
      const s = await scene(`moved-${moved}`);
      const beforeMove = await snapshotOf(s.run.id);
      if (moved === "thread") {
        const other = await member("other-chat");
        await system.run.update({ where: { id: s.run.id }, data: { threadId: other.threadId } });
      } else if (moved === "bot") {
        await system.run.update({ where: { id: s.run.id }, data: { botId: otherBotId } });
      } else {
        await system.run.update({ where: { id: s.run.id }, data: { spaceId: otherSpace } });
      }
      await refused(s, { run: beforeMove });
      await refused(s, { run: await snapshotOf(s.run.id) });
    },
  );

  it("refuses a goal whose anchor is no longer its bot's private chat", async () => {
    const s = await scene("anchor-gone");
    await system.goal.update({ where: { id: s.goalId }, data: { botId: otherBotId } });
    await refused(s);
  });

  it("refuses a goal run whose batch row is gone, claimed with or without a goal claim", async () => {
    const s = await scene("batch-deleted", { batch: false });
    await refused(s, { claim: null });
    await refused(s, { claim: claimOf(s) });
  });

  it("rolls the claim back when registering the backup fails and rejects with that error", async () => {
    const s = await scene("backup-failure", { protection: false });
    const failure = new Error("the job queue is down");
    const broken = {
      prisma: asSystem(clientOf(0).prisma),
      jobs: {
        enqueueIn: async () => {
          throw failure;
        },
      },
    } as unknown as ExecutorDeps;
    const before = await stateOf(s.run.id, s.goalId);
    await expect(claimRun(broken, s.run, "worker-a", claimOf(s))).rejects.toBe(failure);
    const stored = await stateOf(s.run.id, s.goalId);
    expect(stored).toEqual(before);
    expect(stored.run).toMatchObject({
      status: "queued",
      leaseOwner: null,
      leaseFence: PRIOR_FENCE,
    });
    expect(stored.goal.phase).toBe("ready");
    expect(stored.recoveries).toEqual([]);
  });

  it.each(["user", "routine"])(
    "claims an ordinary %s run as before, and refuses it when given a goal claim",
    async (trigger) => {
      const s = await scene(`ordinary-${trigger}`, {
        trigger,
        batch: false,
        protection: false,
        phase: "idle",
      });
      await refused(s, { claim: claimOf(s) });
      const lease = await claimRun(depsAt(1), s.run, "worker-a");
      expect(lease).toEqual({ fence: 5, current: { startedAt: null, lateSince: null } });
      const stored = await stateOf(s.run.id, s.goalId);
      expect(stored.run).toMatchObject({
        status: "running",
        leaseOwner: "worker-a",
        leaseFence: 5,
      });
      expect(stored.goal.phase).toBe("idle");
      expect(stored.recoveries).toEqual([]);
    },
  );

  it("guards a goal run claimed without a goal claim: a paused goal refuses, a ready generation-3 goal claims its own backup", async () => {
    await refused(await scene("no-claim-paused", { phase: "paused" }), { claim: null });
    const ready = await scene("no-claim-ready", { generation: 3n });
    const lease = await claimRun(depsAt(1), ready.run, "worker-b");
    expect(lease).toEqual({
      fence: 5,
      current: { startedAt: null, lateSince: null },
      backupKey: ready.key,
    });
    expect(ready.key).toBe(`goal.job:${JSON.stringify(["attempt", ready.run.id, "3"])}`);
    const stored = await stateOf(ready.run.id, ready.goalId);
    expect(stored.goal.phase).toBe("running");
    expect(stored.recoveries).toEqual(protection(ready, stored.run.leaseExpiresAt!));
  });

  it("does not wake a goal run waiting for input on a passed wake time, while an ordinary run still claims", async () => {
    const wakeAt = new Date(Date.now() - 60_000);
    await refused(
      await scene("goal-waiting-input", {
        phase: "running",
        run: { status: "waiting_input", wakeAt },
      }),
    );
    const startedAt = new Date("2026-01-15T09:00:00.000Z");
    const ordinary = await scene("ordinary-waiting-input", {
      trigger: "user",
      batch: false,
      protection: false,
      phase: "idle",
      run: { status: "waiting_input", wakeAt, startedAt },
    });
    const lease = await claimRun(depsAt(1), ordinary.run, "worker-a");
    expect(lease).toEqual({ fence: 5, current: { startedAt, lateSince: null } });
    const stored = await stateOf(ordinary.run.id, ordinary.goalId);
    expect(stored.run).toMatchObject({ status: "running", leaseOwner: "worker-a", leaseFence: 5 });
    expect(stored.recoveries).toEqual([]);
  });

  it("leaves a goal run waiting for takeover alone even when its wake time has passed", async () => {
    await refused(
      await scene("waiting-takeover", {
        phase: "running",
        run: { status: "waiting_takeover", wakeAt: new Date(0) },
      }),
    );
  });

  it("claims a queued goal run only when its scheduled wake is due", async () => {
    const s = await scene("scheduled", {
      run: { wakeAt: new Date((await dbNow()).getTime() + LEASE_MS) },
    });
    await refused(s);
    const due = await system.run.update({ where: { id: s.run.id }, data: { wakeAt: new Date(0) } });
    expect((await claimRun(depsAt(0), due, "worker-a", claimOf(s)))?.fence).toBe(5);
    const stored = await stateOf(s.run.id, s.goalId);
    expect(stored.run).toMatchObject({ leaseOwner: "worker-a", leaseFence: 5, wakeAt: null });
    expect(stored.recoveries).toEqual(protection(s, stored.run.leaseExpiresAt!));
  });

  it("refuses a malformed goal claim with a TypeError before touching the database", async () => {
    const s = await scene("malformed-claim");
    const noDatabase = {
      prisma: {
        $transaction: () => {
          throw new Error("the claim opened a transaction before validating its goal claim");
        },
      },
    } as unknown as ExecutorDeps;
    const generationMessage = "A goal run claim's generation is whole digits from 1";
    const cases: Array<[GoalRunClaim, string]> = [
      [{ batchId: "", generation: "2" }, "A goal run claim needs a batch id"],
      [{ batchId: s.batchId, generation: "0" }, generationMessage],
      [{ batchId: s.batchId, generation: "01" }, generationMessage],
      [{ batchId: s.batchId, generation: "1x" }, generationMessage],
      [{ batchId: s.batchId, generation: "" }, generationMessage],
      [{ batchId: s.batchId, generation: "9223372036854775808" }, generationMessage],
    ];
    for (const [claim, message] of cases) {
      const error = await claimRun(noDatabase, s.run, "worker", claim).catch(
        (reason: unknown) => reason,
      );
      expect(error).toBeInstanceOf(TypeError);
      expect((error as TypeError).message).toBe(message);
    }
    const before = await stateOf(s.run.id, s.goalId);
    await claimRun(depsAt(0), s.run, "worker", { batchId: s.batchId, generation: "0" }).catch(
      () => undefined,
    );
    expect(await stateOf(s.run.id, s.goalId)).toEqual(before);
  });

  it("claims with the database time read after the run row lock when it waits across its lease expiry", async () => {
    const s = await scene("run-lock-expiry");
    const expiry = await holdLease(s.run.id, "worker-a", 2);
    const due = await snapshotOf(s.run.id);
    const started = deferred();
    let beforeUnlock = new Date(0);
    const holder = holdUntilWaitedFor(
      started,
      (tx) => tx.$queryRaw`SELECT "id" FROM "runs" WHERE "id" = ${s.run.id} FOR UPDATE`,
      async (tx, blockedAt) => {
        expect(blockedAt.getTime()).toBeLessThan(expiry.getTime());
        beforeUnlock = await waitPast(tx, expiry);
      },
    );
    await started.promise;
    const claim = claimRun(depsAt(0), due, "worker-b", claimOf(s));
    const [, lease] = await Promise.all([holder, claim]);
    const after = await dbNow();
    expect(lease).toEqual({
      fence: 5,
      current: { startedAt: null, lateSince: null },
      backupKey: s.key,
    });
    const stored = await stateOf(s.run.id, s.goalId);
    expect(stored.run).toMatchObject({ status: "running", leaseOwner: "worker-b", leaseFence: 5 });
    const leaseExpiresAt = stored.run.leaseExpiresAt!;
    expect(leaseExpiresAt.getTime()).toBeGreaterThan(expiry.getTime() + LEASE_MS);
    expect(leaseExpiresAt.getTime()).toBeGreaterThanOrEqual(beforeUnlock.getTime() + LEASE_MS);
    expect(leaseExpiresAt.getTime()).toBeLessThanOrEqual(after.getTime() + LEASE_MS);
    expect(stored.goal.phase).toBe("running");
    expect(stored.attempts).toEqual([
      {
        id: s.attemptId,
        fence: PRIOR_FENCE,
        status: "interrupted",
        finishedAt: new Date(leaseExpiresAt.getTime() - LEASE_MS),
      },
    ]);
    expect(stored.recoveries).toEqual(protection(s, leaseExpiresAt));
  });

  it("refuses a claim that waited on the run row while another connection renewed the lease, keeping fence 4 and the owner", async () => {
    const s = await scene("run-lock-renewed");
    const expiry = await holdLease(s.run.id, "worker-a", 2);
    const due = await snapshotOf(s.run.id);
    const started = deferred();
    const before = await stateOf(s.run.id, s.goalId);
    let renewed: Date | null = null;
    const holder = holdUntilWaitedFor(
      started,
      (tx) => tx.$queryRaw`SELECT "id" FROM "runs" WHERE "id" = ${s.run.id} FOR UPDATE`,
      async (tx, blockedAt) => {
        expect(blockedAt.getTime()).toBeLessThan(expiry.getTime());
        const now = await waitPast(tx, expiry);
        renewed = new Date(now.getTime() + LEASE_MS);
        await tx.run.update({ where: { id: s.run.id }, data: { leaseExpiresAt: renewed } });
      },
    );
    await started.promise;
    const claim = claimRun(depsAt(0), due, "worker-b", claimOf(s));
    const [, lease] = await Promise.all([holder, claim]);
    expect(lease).toBeUndefined();
    const stored = await stateOf(s.run.id, s.goalId);
    expect(stored.run).toMatchObject({
      status: "running",
      leaseOwner: "worker-a",
      leaseFence: PRIOR_FENCE,
    });
    expect(stored).toEqual({ ...before, run: { ...before.run, leaseExpiresAt: renewed } });
  });

  it("refuses a claim whose run snapshot no longer matches the row, writing nothing although the goal, batch and time allow it", async () => {
    const s = await scene("stale-run-snapshot");
    const expiry = await holdLease(s.run.id, "worker-a", 0);
    const stale = { ...(await snapshotOf(s.run.id)), leaseFence: PRIOR_FENCE - 1 };
    await vi.waitFor(
      async () => expect((await dbNow()).getTime()).toBeGreaterThan(expiry.getTime()),
      { timeout: 5_000, interval: 50 },
    );
    await refused(s, { run: stale, owner: "worker-b" });
  });

  it.each(["pause", "close-batch", "rebind-batch"] as const)(
    "refuses a claim that waited while another connection committed a %s, leaving the fence unchanged",
    async (change) => {
      const s = await scene(`lock-wait-${change}`);
      const started = deferred();
      let expected: { phase: string; batchRunId: string; batchState: string };
      let holder: Promise<unknown>;
      if (change === "pause") {
        holder = holdUntilWaitedFor(started, (tx) =>
          tx.goal.update({ where: { id: s.goalId }, data: { phase: "paused" } }),
        );
        expected = { phase: "paused", batchRunId: s.run.id, batchState: "open" };
      } else if (change === "close-batch") {
        holder = holdUntilWaitedFor(started, (tx) =>
          tx.goalBatch.update({
            where: { goalId_batchId: { goalId: s.goalId, batchId: s.batchId } },
            data: { state: "closed" },
          }),
        );
        expected = { phase: "ready", batchRunId: s.run.id, batchState: "closed" };
      } else {
        const other = await system.run.create({
          data: {
            spaceId: space,
            botId,
            threadId: s.who.threadId,
            taskId: s.taskId,
            userId: s.who.userId,
            trigger: "goal",
            status: "queued",
            leaseFence: 0,
          },
        });
        holder = holdUntilWaitedFor(
          started,
          (tx) => tx.$queryRaw`SELECT "id" FROM "goals" WHERE "id" = ${s.goalId} FOR UPDATE`,
          (tx) =>
            tx.goalBatch.update({
              where: { goalId_batchId: { goalId: s.goalId, batchId: s.batchId } },
              data: { runId: other.id },
            }),
        );
        expected = { phase: "ready", batchRunId: other.id, batchState: "open" };
      }
      await started.promise;
      const before = await stateOf(s.run.id, s.goalId);
      const claim = claimRun(depsAt(0), s.run, "worker-a", claimOf(s));
      const [, lease] = await Promise.all([holder, claim]);
      expect(lease).toBeUndefined();
      const stored = await stateOf(s.run.id, s.goalId);
      expect(stored.run).toEqual(before.run);
      expect(stored.attempts).toEqual(before.attempts);
      expect(stored.recoveries).toEqual(before.recoveries);
      expect(stored.goal.phase).toBe(expected.phase);
      expect(stored.batches).toEqual([
        {
          batchId: s.batchId,
          runId: expected.batchRunId,
          generation: s.batchGeneration,
          state: expected.batchState,
        },
      ]);
    },
  );
});
