import { randomUUID } from "node:crypto";
import type { GoalJobPayload, GoalJobStage, JobPublisher } from "@rakazo/adapter-kit";
import { goalJobKey } from "@rakazo/adapter-kit";
import { deferred } from "@rakazo/core/test-async";
import type { Prisma } from "@rakazo/db";
import { asSystem, createDb } from "@rakazo/db";
import { unwrapJobPayload } from "@rakazo/logging";
import { Pool } from "pg";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import type { ExecutorDeps } from "../runs/executor/executor-deps.js";
import { claimRun } from "../runs/lifecycle/run-lifecycle.js";
import { GraphileJobPublisher } from "../runs/wakeups/wakeup.js";
import { createGoalBackups } from "./backup.js";
import type { GoalRecoveryDeps, GoalRecoveryOutcome } from "./recover.js";
import { createGoalRecovery } from "./recover.js";

const databaseUrl = process.env.DATABASE_URL;
const describePostgres = process.env.VERIFY_DATABASE && databaseUrl ? describe : describe.skip;

const at = (text: string) => new Date(text);
const T0 = at("2026-01-15T08:59:00.000Z");
const LEASE_UNTIL = at("2026-01-15T09:05:00.000Z");
const EARLY = at("2026-01-15T09:04:00.000Z");
const DUE = at("2026-01-15T09:06:00.000Z");
const dueWithMargin = (instant: Date) => new Date(instant.getTime() + 30_000);
const REGISTERED_AT = dueWithMargin(new Date(T0.getTime() + 300_000));

type BackupRow = {
  key: string;
  identifier: string;
  queueName: string | null;
  payload: GoalJobPayload;
  runAt: Date;
  attempts: number;
  lastError: string | null;
};
type RunOptions = {
  status?: string;
  wakeAt?: Date | null;
  leaseOwner?: string | null;
  leaseFence?: number;
  leaseExpiresAt?: Date | null;
};
type SceneOptions = {
  phase?: string;
  generation?: bigint;
  batchGeneration?: bigint;
  batchState?: string;
  endsAt?: Date | null;
  run?: RunOptions;
};
type Recovery = ReturnType<typeof createGoalRecovery>;
type Jobs = Pick<JobPublisher, "enqueueIn" | "cancelIn">;

const WORKING: RunOptions = {
  status: "running",
  leaseOwner: "w1",
  leaseFence: 1,
  leaseExpiresAt: LEASE_UNTIL,
};

function backupRow(
  stage: GoalJobStage,
  workId: string,
  generation: string,
  runAt: Date,
  attempts = 0,
  lastError: string | null = null,
): BackupRow {
  const { key, payload } = goalJobKey({ stage, workId, generation });
  return { key, identifier: "goal.recover", queueName: null, payload, runAt, attempts, lastError };
}

const registeredRow = (workId: string, generation: string, failed = false): BackupRow =>
  backupRow(
    "attempt",
    workId,
    generation,
    REGISTERED_AT,
    failed ? 2 : 0,
    failed ? "earlier failure" : null,
  );

const rearmedRow = (workId: string, generation: string, until: Date): BackupRow =>
  backupRow("attempt", workId, generation, dueWithMargin(until));

describePostgres("goal attempt recovery (PostgreSQL)", () => {
  const suffix = randomUUID();
  const organization = `recover-org-${suffix}`;
  const space = `recover-space-${suffix}`;
  const userId = `recover-user-${suffix}`;
  const db = createDb(databaseUrl!);
  const readDb = createDb(databaseUrl!);
  const system = asSystem(db.prisma);
  const readback = asSystem(readDb.prisma);
  const writerPool = new Pool({ connectionString: databaseUrl, max: 4 });
  const reader = new Pool({ connectionString: databaseUrl, max: 2 });
  const publisher = new GraphileJobPublisher(writerPool);
  const created = new Set<string>();
  let membershipId = "";
  let botId = "";
  let threadId = "";
  const backups = createGoalBackups(publisher, () => T0);
  const recoveryDeps: GoalRecoveryDeps = { prisma: db.prisma, jobs: publisher };
  const recovery = createGoalRecovery(recoveryDeps);

  const recoverAt = (workId: string, generation: string, dbNow: Date, tools: Recovery = recovery) =>
    tools.recover("attempt", workId, generation, dbNow);

  function keyOf(stage: GoalJobStage, workId: string, generation: string): string {
    const { key } = goalJobKey({ stage, workId, generation });
    created.add(key);
    return key;
  }

  async function cover(
    stage: GoalJobStage,
    workId: string,
    generation: string,
    timeout = 300,
  ): Promise<string> {
    const key = keyOf(stage, workId, generation);
    await system.$transaction((tx) => backups.coverIn(tx, stage, workId, generation, timeout, 30));
    return key;
  }

  async function coverFailed(
    stage: GoalJobStage,
    workId: string,
    generation: string,
    timeout = 300,
  ): Promise<string> {
    const key = await cover(stage, workId, generation, timeout);
    await reader.query(
      "update graphile_worker._private_jobs set attempts = 2, last_error = 'earlier failure' where key = $1",
      [key],
    );
    return key;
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

  const stored = async (goalId: string, runId: string) => ({
    goal: await readback.goal.findUniqueOrThrow({
      where: { id: goalId },
      select: { phase: true, generation: true, checkpointVersion: true },
    }),
    batch: await readback.goalBatch.findFirstOrThrow({
      where: { runId },
      select: { goalId: true, batchId: true, generation: true, state: true, checkpoints: true },
    }),
    run: await readback.run.findUniqueOrThrow({
      where: { id: runId },
      select: {
        attempts: true,
        status: true,
        leaseOwner: true,
        leaseFence: true,
        leaseExpiresAt: true,
        wakeAt: true,
      },
    }),
  });

  async function addGoal(
    name: string,
    options: { phase?: string; generation?: bigint; endsAt?: Date | null },
  ) {
    const goalId = `recover-goal-${name}-${suffix}`;
    await system.goal.create({
      data: {
        id: goalId,
        spaceId: space,
        ownerId: userId,
        membershipId,
        botId,
        threadId,
        creationKey: `k-${goalId}`,
        creationHash: `hash-${goalId}`,
        instructionRef: `instruction-${goalId}`,
        policyRef: `policy-${goalId}`,
        phase: options.phase ?? "ready",
        generation: options.generation ?? 2n,
        endsAt: options.endsAt ?? null,
      },
    });
    return goalId;
  }

  async function addRun(
    goalId: string,
    name: string,
    options: { batchGeneration?: bigint; batchState?: string; run?: RunOptions } = {},
  ) {
    const runId = `recover-run-${name}-${suffix}`;
    const task = await system.task.create({
      data: {
        spaceId: space,
        botId,
        threadId,
        userId,
        prompt: "Task in the goal thread",
        status: "queued",
      },
    });
    await system.run.create({
      data: {
        id: runId,
        spaceId: space,
        botId,
        threadId,
        userId,
        status: "queued",
        trigger: "goal",
        leaseFence: 0,
        ...options.run,
        taskId: task.id,
      },
    });
    await system.goalBatch.create({
      data: {
        goalId,
        batchId: runId,
        runId,
        generation: options.batchGeneration ?? 2n,
        state: options.batchState ?? "open",
      },
    });
    return runId;
  }

  async function scene(name: string, options: SceneOptions = {}) {
    const goalId = await addGoal(name, options);
    const runId = await addRun(goalId, name, {
      batchGeneration: options.batchGeneration ?? options.generation ?? 2n,
      batchState: options.batchState,
      run: options.run,
    });
    return { goalId, runId };
  }

  type Prepared = Awaited<ReturnType<typeof prepared>>;

  async function prepared(name: string, options: SceneOptions = {}, generation = "2") {
    const { goalId, runId } = await scene(name, options);
    if (options.run?.status === "running") {
      await system.attempt.create({ data: { runId, fence: 1, status: "running" } });
      await system.goalCheckpoint.create({
        data: {
          goalId,
          batchId: runId,
          version: 1n,
          generation: options.batchGeneration ?? options.generation ?? 2n,
          stepKey: "step1",
          progress: { artifactRef: "a1", digest: "h1" },
        },
      });
      await system.goal.update({ where: { id: goalId }, data: { checkpointVersion: 1n } });
    }
    const key = await coverFailed("attempt", runId, generation);
    const before = await stored(goalId, runId);
    return { goalId, runId, key, row: registeredRow(runId, generation, true), before };
  }

  // `before` is the stored state recovery must leave alone: a scene changed on purpose is read
  // again after the change.
  async function expectCleared(current: Prepared, label = "", before = current.before) {
    expect(await rowsByKey(current.key), label).toEqual([]);
    expect(await stored(current.goalId, current.runId), label).toEqual(before);
  }

  async function expectKept(current: Prepared, label = "") {
    expect(await rowsByKey(current.key), label).toEqual([current.row]);
    expect(await stored(current.goalId, current.runId), label).toEqual(current.before);
  }

  async function blockedRecover(
    hold: (tx: Prisma.TransactionClient) => Promise<unknown>,
    meanwhile: (tx: Prisma.TransactionClient) => Promise<unknown>,
    start: () => Promise<GoalRecoveryOutcome>,
  ): Promise<GoalRecoveryOutcome> {
    const held = deferred<number>();
    const holder = system.$transaction(
      async (tx) => {
        await hold(tx);
        const [self] = await tx.$queryRaw<[{ pid: number }]>`SELECT pg_backend_pid() AS pid`;
        held.resolve(self.pid);
        await vi.waitFor(
          async () => {
            const [blocked] = await tx.$queryRaw<[{ waiting: boolean }]>`
              SELECT EXISTS (
                SELECT 1 FROM pg_stat_activity WHERE ${self.pid} = ANY(pg_blocking_pids(pid))
              ) AS waiting`;
            expect(blocked.waiting).toBe(true);
          },
          { timeout: 10_000, interval: 50 },
        );
        await meanwhile(tx);
      },
      { timeout: 20_000 },
    );
    holder.catch((error) => held.reject(error));
    await held.promise;
    const [outcome] = await Promise.all([start(), holder]);
    return outcome;
  }

  async function locksHeldOn(ids: { goalId: string; runId: string }) {
    return readback.$transaction(async (tx) => ({
      goal:
        (
          await tx.$queryRaw<
            unknown[]
          >`SELECT id FROM goals WHERE id = ${ids.goalId} FOR NO KEY UPDATE SKIP LOCKED`
        ).length === 0,
      batch:
        (
          await tx.$queryRaw<
            unknown[]
          >`SELECT "goalId" FROM goal_batches WHERE "runId" = ${ids.runId} FOR NO KEY UPDATE SKIP LOCKED`
        ).length === 0,
      run:
        (
          await tx.$queryRaw<
            unknown[]
          >`SELECT id FROM runs WHERE id = ${ids.runId} FOR NO KEY UPDATE SKIP LOCKED`
        ).length === 0,
    }));
  }

  beforeAll(async () => {
    await system.organization.create({
      data: { id: organization, name: "Goal recovery", slug: organization, createdAt: T0 },
    });
    await system.space.create({
      data: { id: space, organizationId: organization, name: "Recovery" },
    });
    await system.user.create({
      data: { id: userId, name: "Ada", email: `${userId}@example.test`, emailVerified: false },
    });
    await system.member.create({
      data: {
        id: randomUUID(),
        organizationId: organization,
        userId,
        role: "owner",
        createdAt: T0,
      },
    });
    const membership = await system.spaceMember.create({
      data: {
        id: randomUUID(),
        organizationId: organization,
        spaceId: space,
        userId,
        role: "owner",
        createdAt: T0,
      },
    });
    membershipId = membership.id;
    botId = (
      await system.bot.create({
        data: { spaceId: space, userId, name: "Planner", color: "blue" },
        select: { id: true },
      })
    ).id;
    threadId = (
      await system.thread.create({
        data: { spaceId: space, userId, memberBotId: botId, memberUserId: userId },
        select: { id: true },
      })
    ).id;
  });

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
    await readDb.prisma.$disconnect();
    await readDb.pool.end();
  });

  it("rearms a protection that arrives while the lease or wake time is still in the future", async () => {
    for (const run of [
      WORKING,
      { ...WORKING, status: "leased" },
      { status: "queued", wakeAt: LEASE_UNTIL },
    ]) {
      const current = await prepared(`early-${run.status}`, { run });
      expect(await recoverAt(current.runId, "2", EARLY), run.status).toBe("rearm");
      expect(await rowsByKey(current.key)).toEqual([rearmedRow(current.runId, "2", LEASE_UNTIL)]);
      expect(await stored(current.goalId, current.runId)).toEqual(current.before);
    }
  });

  it("hands due work to the caller without touching the run or its key", async () => {
    const due: Array<[string, SceneOptions]> = [
      ["running", { run: WORKING }],
      ["leased", { run: { ...WORKING, status: "leased" } }],
      ["queued", {}],
      ["lease-ends-now", { run: { ...WORKING, leaseExpiresAt: DUE } }],
      ["wake-due-now", { run: { wakeAt: DUE } }],
      ["goal-running", { phase: "running", run: WORKING }],
    ];
    for (const [name, options] of due) {
      const current = await prepared(`due-${name}`, options);
      expect(await recoverAt(current.runId, "2", DUE), name).toBe("claim");
      await expectKept(current, name);
    }
  });

  it("never claims due work while the goal is paused or otherwise not taking a turn", async () => {
    let takeovers = 0;
    const phases = ["paused", "idle", "waiting_resource", "budget", "review"];
    const due: Array<[string, SceneOptions]> = [
      ...phases.map(
        (phase) => [`blocked-${phase}`, { phase, run: WORKING }] as [string, SceneOptions],
      ),
      ["blocked-queued", { phase: "paused" }],
      [
        "paused-lease-without-expiry",
        { phase: "paused", run: { ...WORKING, status: "leased", leaseExpiresAt: null } },
      ],
    ];
    for (const [name, options] of due) {
      const current = await prepared(name, options);
      const outcome = await recoverAt(current.runId, "2", DUE);
      if (outcome === "claim") takeovers += 1;
      expect(outcome, name).toBe("obsolete");
      await expectCleared(current, name);
    }
    expect(takeovers).toBe(0);
  });

  it("keeps a future protection while the claim flow refuses the work, then clears it once due", async () => {
    const otherBotId = (
      await system.bot.create({
        data: { spaceId: space, userId, name: "Another planner", color: "blue" },
        select: { id: true },
      })
    ).id;
    const otherSpace = `recover-space-other-${suffix}`;
    await system.space.create({
      data: { id: otherSpace, organizationId: organization, name: "Elsewhere" },
    });
    const otherThreadId = (
      await system.thread.create({
        data: { spaceId: space, userId, memberBotId: otherBotId, memberUserId: userId },
        select: { id: true },
      })
    ).id;
    // A bot with no chat for this member: the goal's chat moves to it and loses its anchor.
    const goneBotId = (
      await system.bot.create({
        data: { spaceId: space, userId, name: "Away planner", color: "green" },
        select: { id: true },
      })
    ).id;
    type Ids = { goalId: string; runId: string };
    const blockers: Array<[string, (ids: Ids) => Promise<void>, () => Promise<void>]> = [
      [
        "goal-paused",
        async ({ goalId }) => {
          await system.goal.update({ where: { id: goalId }, data: { phase: "paused" } });
        },
        async () => {},
      ],
      [
        "grant-ended",
        async ({ goalId }) => {
          await system.goal.update({ where: { id: goalId }, data: { endsAt: T0 } });
        },
        async () => {},
      ],
      [
        "bot-moved",
        async ({ goalId }) => {
          await system.goal.update({ where: { id: goalId }, data: { botId: null } });
        },
        async () => {},
      ],
      [
        "thread-moved",
        async ({ goalId }) => {
          await system.goal.update({ where: { id: goalId }, data: { threadId: otherThreadId } });
        },
        async () => {},
      ],
      [
        "run-thread-moved",
        async ({ runId }) => {
          await system.run.update({ where: { id: runId }, data: { threadId: otherThreadId } });
        },
        async () => {},
      ],
      [
        "space-moved",
        async ({ runId }) => {
          await system.run.update({ where: { id: runId }, data: { spaceId: otherSpace } });
        },
        async () => {},
      ],
      [
        "space-paused",
        async () => {
          await system.space.update({ where: { id: space }, data: { pausedAt: new Date() } });
        },
        async () => {
          await system.space.update({ where: { id: space }, data: { pausedAt: null } });
        },
      ],
      [
        "anchor-gone",
        async () => {
          await system.thread.update({
            where: { id: threadId },
            data: { memberBotId: goneBotId },
          });
        },
        async () => {
          await system.thread.update({ where: { id: threadId }, data: { memberBotId: botId } });
        },
      ],
    ];
    const shapes: Array<[string, SceneOptions]> = [
      ["queued", { run: { wakeAt: LEASE_UNTIL } }],
      ["leased", { run: { ...WORKING, status: "leased", leaseOwner: "w0" } }],
      ["running", { run: WORKING }],
    ];
    const deps = { prisma: system, jobs: publisher } as unknown as ExecutorDeps;
    for (const [blocker, apply, revert] of blockers) {
      for (const [shape, options] of shapes) {
        const current = await prepared(`${blocker}-${shape}`, options);
        await apply(current);
        const blocked = await stored(current.goalId, current.runId);
        try {
          const label = `${blocker}/${shape}`;
          // Before the instant it protects, the protection stays where it is and a real claim
          // has nothing to take.
          expect(await recoverAt(current.runId, "2", EARLY), label).toBe("rearm");
          expect(await rowsByKey(current.key), label).toEqual([
            rearmedRow(current.runId, "2", LEASE_UNTIL),
          ]);
          const early = await readback.run.findUniqueOrThrow({ where: { id: current.runId } });
          expect(await claimRun(deps, early, "taker"), label).toBeUndefined();
          // Once due, nobody may take the work and the key is cleared.
          expect(await recoverAt(current.runId, "2", DUE), label).toBe("obsolete");
          await expectCleared(current, label, blocked);
          const run = await readback.run.findUniqueOrThrow({ where: { id: current.runId } });
          expect(await claimRun(deps, run, "taker"), label).toBeUndefined();
        } finally {
          await revert();
        }
      }
    }

    // With no blocker the same early and due instants keep the protection, then hand it over to
    // a real claimant.
    const open = await prepared("no-blocker-queued", { run: { wakeAt: LEASE_UNTIL } });
    expect(await recoverAt(open.runId, "2", EARLY)).toBe("rearm");
    expect(await recoverAt(open.runId, "2", DUE)).toBe("claim");
    expect(await rowsByKey(open.key)).toEqual([rearmedRow(open.runId, "2", LEASE_UNTIL)]);
    expect(await stored(open.goalId, open.runId)).toEqual(open.before);
    const run = await readback.run.findUniqueOrThrow({ where: { id: open.runId } });
    expect(await claimRun(deps, run, "taker")).toBeDefined();
  });

  it("hands off work whose grant remains live by the database clock", async () => {
    const {
      rows: [clock],
    } = await reader.query<{ now: Date }>("SELECT clock_timestamp() AS now");
    const now = clock!.now;
    const current = await prepared("live-grant", {
      endsAt: new Date(now.getTime() + 60 * 60 * 1000),
    });
    const deps = { prisma: system, jobs: publisher } as unknown as ExecutorDeps;
    const run = await readback.run.findUniqueOrThrow({ where: { id: current.runId } });

    expect(await recoverAt(current.runId, "2", now)).toBe("claim");
    const lease = await claimRun(deps, run, "taker", {
      batchId: current.runId,
      generation: "2",
    });
    expect(lease?.fence).toBe(run.leaseFence + 1);
  });

  it("never revives stale or ended work when a future instant is still ahead", async () => {
    const stale: Array<[string, SceneOptions]> = [
      ["stale-goal-generation", { generation: 3n, run: { wakeAt: LEASE_UNTIL } }],
      ["stale-batch-generation", { batchGeneration: 3n, run: WORKING }],
      ["stopped-goal", { phase: "stopped", run: { ...WORKING, wakeAt: LEASE_UNTIL } }],
      ["closed-batch", { batchState: "closed", run: { ...WORKING, wakeAt: LEASE_UNTIL } }],
      ["terminal-run", { run: { status: "completed", wakeAt: LEASE_UNTIL } }],
      [
        "lease-without-expiry",
        { run: { status: "leased", leaseExpiresAt: null, wakeAt: LEASE_UNTIL } },
      ],
    ];
    for (const [name, options] of stale) {
      const current = await prepared(name, options);
      expect(await recoverAt(current.runId, "2", EARLY), name).toBe("obsolete");
      await expectCleared(current, name);
    }
  });

  it("lets exactly one taker continue expired work and rearms the new lease", async () => {
    const current = await prepared("claim-once", { run: { ...WORKING, leaseOwner: "w0" } });
    const { goalId, runId } = current;
    expect(await recoverAt(runId, "2", DUE)).toBe("claim");
    await expectKept(current);

    const run = await readback.run.findUniqueOrThrow({ where: { id: runId } });
    const deps = { prisma: system, jobs: publisher } as unknown as ExecutorDeps;
    vi.setSystemTime(DUE);
    const results = await Promise.all([
      claimRun(deps, run, "taker-a"),
      claimRun(deps, run, "taker-b"),
    ]).finally(() => vi.useRealTimers());
    const leases = results.filter((lease) => lease !== undefined);
    expect(leases).toHaveLength(1);
    expect(leases[0]?.fence).toBe(run.leaseFence + 1);
    expect(results.filter((lease) => lease === undefined)).toHaveLength(1);

    const taken = await stored(goalId, runId);
    expect(taken.run.status).toBe("running");
    expect(["taker-a", "taker-b"]).toContain(taken.run.leaseOwner);
    // The goal claim publishes the takeover: the goal moves from ready to running.
    expect(taken.goal).toEqual({ ...current.before.goal, phase: "running" });
    expect(taken.batch).toEqual(current.before.batch);
    expect(taken.run.leaseFence).toBe(run.leaseFence + 1);
    expect(taken.run.attempts).toMatchObject([
      { fence: 1, status: "interrupted", finishedAt: expect.any(Date) },
    ]);

    // A late backup arriving while that lease is live protects until it expires plus the margin.
    const leaseExpiresAt = taken.run.leaseExpiresAt!;
    expect(leaseExpiresAt.getTime()).toBeGreaterThan(DUE.getTime());
    // The claim itself covered the new lease until it expires plus the margin.
    expect(await rowsByKey(current.key)).toEqual([rearmedRow(runId, "2", leaseExpiresAt)]);
    expect(await recoverAt(runId, "2", new Date(leaseExpiresAt.getTime() - 60_000))).toBe("rearm");
    expect(await rowsByKey(current.key)).toEqual([rearmedRow(runId, "2", leaseExpiresAt)]);
    expect(await stored(goalId, runId)).toEqual(taken);
  });

  it("clears the key of a leased run without a lease expiry, which the claim flow never takes", async () => {
    for (const status of ["leased", "running"]) {
      const current = await prepared(`no-expiry-${status}`, {
        run: { ...WORKING, status, leaseExpiresAt: null },
      });
      expect(await recoverAt(current.runId, "2", DUE), status).toBe("obsolete");
      await expectCleared(current, status);

      const run = await readback.run.findUniqueOrThrow({ where: { id: current.runId } });
      const deps = { prisma: system, jobs: publisher } as unknown as ExecutorDeps;
      vi.setSystemTime(DUE);
      const lease = await claimRun(deps, run, "taker").finally(() => vi.useRealTimers());
      expect(lease, status).toBeUndefined();
      expect(await stored(current.goalId, current.runId), status).toEqual(current.before);
    }
  });

  it("never claims waiting work: a future deadline or lease is protected, a person's wait clears the key", async () => {
    let takeovers = 0;
    const input = { status: "waiting_input" };
    const takeover = { status: "waiting_takeover" };
    const waits: Array<[string, SceneOptions, Date, GoalRecoveryOutcome]> = [
      ["person", { phase: "waiting_input", run: input }, DUE, "obsolete"],
      ["input", { phase: "running", run: input }, DUE, "obsolete"],
      ["takeover", { phase: "running", run: takeover }, DUE, "obsolete"],
      ["goal", { phase: "waiting_input" }, DUE, "obsolete"],
      ["deadline", { run: { ...input, wakeAt: LEASE_UNTIL } }, EARLY, "rearm"],
      ["due", { run: { ...input, wakeAt: DUE } }, DUE, "obsolete"],
      ["past", { run: { ...input, wakeAt: LEASE_UNTIL } }, DUE, "obsolete"],
      ["lease", { run: { ...WORKING, ...takeover } }, EARLY, "rearm"],
      ["expired", { run: { ...WORKING, ...takeover } }, DUE, "obsolete"],
      ["goal-lease", { phase: "waiting_input", run: WORKING }, EARLY, "rearm"],
      ["goal-expired", { phase: "waiting_input", run: WORKING }, DUE, "obsolete"],
    ];
    for (const [name, options, now, expected] of waits) {
      const current = await prepared(`wait-${name}`, options);
      const outcome = await recoverAt(current.runId, "2", now);
      if (outcome === "claim") takeovers += 1;
      expect(outcome, name).toBe(expected);
      if (expected === "obsolete") await expectCleared(current, name);
      else {
        expect(await rowsByKey(current.key), name).toEqual([
          rearmedRow(current.runId, "2", LEASE_UNTIL),
        ]);
        expect(await stored(current.goalId, current.runId), name).toEqual(current.before);
      }
    }
    expect(takeovers).toBe(0);
  });

  it("rearms a waiting goal at its future wake time after the running lease expires", async () => {
    const wakeAt = at("2026-01-15T09:08:00.000Z");
    const current = await prepared("waiting-goal-future-wake", {
      phase: "waiting_input",
      run: { ...WORKING, wakeAt },
    });
    expect(await recoverAt(current.runId, "2", DUE)).toBe("rearm");
    expect(await rowsByKey(current.key)).toEqual([rearmedRow(current.runId, "2", wakeAt)]);
    expect(await stored(current.goalId, current.runId)).toEqual(current.before);
  });

  it("clears only the requested generation's key when its batch is missing", async () => {
    const workId = `recover-orphan-${suffix}`;
    const key = await coverFailed("attempt", workId, "2");
    const otherKey = await coverFailed("attempt", workId, "3");

    expect(await recoverAt(workId, "2", DUE)).toBe("obsolete");
    expect(await rowsByKey(key)).toEqual([]);
    expect(await rowsByKey(otherKey)).toEqual([registeredRow(workId, "3", true)]);
  });

  it("clears only its own key when the run, the batch or the goal has ended", async () => {
    const endings: Array<[string, SceneOptions]> = [
      ["completed", { run: { status: "completed" } }],
      ["failed", { run: { status: "failed" } }],
      ["cancelled", { run: { status: "cancelled" } }],
      // An ended run stays obsolete even when its goal waits with a wake time still ahead.
      ["waits", { phase: "waiting_input", run: { status: "cancelled", wakeAt: LEASE_UNTIL } }],
      ["closed", { batchState: "closed" }],
      ["aborted", { batchState: "aborted" }],
      ["stopped", { phase: "stopped", run: WORKING }],
    ];
    for (const [name, options] of endings) {
      const current = await prepared(`end-${name}`, options);
      const otherKey = await coverFailed("attempt", current.runId, "3");
      expect(await recoverAt(current.runId, "2", EARLY), name).toBe("obsolete");
      await expectCleared(current, name);
      expect(await rowsByKey(otherKey), name).toEqual([registeredRow(current.runId, "3", true)]);
    }
  });

  it("clears only the stale generation's key and leaves the current generation's protection alone", async () => {
    // Job generation 1 while goal and batch are at 2.
    const older = await prepared("stale-job", { run: WORKING }, "1");
    const currentKey = await coverFailed("attempt", older.runId, "2");
    expect(await recoverAt(older.runId, "1", EARLY)).toBe("obsolete");
    await expectCleared(older);
    expect(await rowsByKey(currentKey)).toEqual([registeredRow(older.runId, "2", true)]);

    // Job generation 2 while the goal has moved to 3; generation 3 runs its own batch.
    const moved = await prepared("stale-goal", {
      generation: 3n,
      batchGeneration: 2n,
      run: WORKING,
    });
    const nextRunId = await addRun(moved.goalId, "stale-goal-next", {
      batchGeneration: 3n,
      batchState: "closed",
      run: { status: "completed" },
    });
    const nextKey = await coverFailed("attempt", nextRunId, "3");
    expect(await recoverAt(moved.runId, "2", EARLY)).toBe("obsolete");
    await expectCleared(moved);
    expect(await rowsByKey(nextKey)).toEqual([registeredRow(nextRunId, "3", true)]);

    // A batch still at generation 1 under a goal and job at 2.
    const lagging = await prepared("stale-batch", { batchGeneration: 1n, run: WORKING });
    expect(await recoverAt(lagging.runId, "2", EARLY)).toBe("obsolete");
    await expectCleared(lagging);
  });

  it("keeps the new generation's protection when the old generation's job ends late", async () => {
    const old = await prepared(
      "late-gen3",
      {
        phase: "stopped",
        generation: 4n,
        batchGeneration: 3n,
        batchState: "closed",
        run: { status: "completed" },
      },
      "3",
    );
    const nextRunId = await addRun(old.goalId, "late-gen3-next", {
      batchGeneration: 4n,
      batchState: "closed",
      run: { status: "completed" },
    });
    const nextKey = keyOf("attempt", nextRunId, "4");
    // While the gen-3 job's key is cancelled, the gen-4 protection is committed from another connection.
    const racing: Jobs = {
      enqueueIn: (tx, job) => publisher.enqueueIn(tx, job),
      cancelIn: async (tx, key) => {
        await system.$transaction((other) =>
          backups.coverIn(other, "attempt", nextRunId, "4", 300, 30),
        );
        await publisher.cancelIn(tx, key);
      },
    };
    const late = createGoalRecovery({ prisma: db.prisma, jobs: racing });
    expect(await recoverAt(old.runId, "3", DUE, late)).toBe("obsolete");
    await expectCleared(old);
    expect(await rowsByKey(nextKey)).toEqual([registeredRow(nextRunId, "4")]);
  });

  it("rolls back a failed key write so the key and the stored rows stay as they were", async () => {
    const failing = (fail: "enqueueIn" | "cancelIn"): Jobs => ({
      enqueueIn: async (tx, job) => {
        await publisher.enqueueIn(tx, job);
        if (fail === "enqueueIn") throw new Error("queue write failed");
      },
      cancelIn: async (tx, key) => {
        await publisher.cancelIn(tx, key);
        if (fail === "cancelIn") throw new Error("queue write failed");
      },
    });
    const failingWith = (fail: "enqueueIn" | "cancelIn") =>
      createGoalRecovery({ prisma: db.prisma, jobs: failing(fail) });

    // A rearm that fails after replacing the row: the old due time and attempts survive.
    const renew = await scene("rollback-rearm", { run: WORKING });
    const kept = await coverFailed("attempt", renew.runId, "2", 600);
    const renewBefore = await stored(renew.goalId, renew.runId);
    const bare = await scene("rollback-bare", { run: WORKING });
    const bareBefore = await stored(bare.goalId, bare.runId);
    const bareKey = keyOf("attempt", bare.runId, "2");
    await expect(recoverAt(renew.runId, "2", EARLY, failingWith("enqueueIn"))).rejects.toThrow(
      "queue write failed",
    );
    await expect(recoverAt(bare.runId, "2", EARLY, failingWith("enqueueIn"))).rejects.toThrow(
      "queue write failed",
    );
    expect(await rowsByKey(kept)).toEqual([
      backupRow("attempt", renew.runId, "2", at("2026-01-15T09:09:30.000Z"), 2, "earlier failure"),
    ]);
    expect(await rowsByKey(bareKey)).toEqual([]);
    expect(await stored(bare.goalId, bare.runId)).toEqual(bareBefore);
    expect(await stored(renew.goalId, renew.runId)).toEqual(renewBefore);

    // A cancel that fails after deleting the row: the key row is still there.
    const ending = await prepared("rollback-cancel", { run: { status: "completed" } });
    await expect(recoverAt(ending.runId, "2", DUE, failingWith("cancelIn"))).rejects.toThrow(
      "queue write failed",
    );
    await expectKept(ending);
  });

  it("decides on the state committed while it waited for the goal lock", async () => {
    const current = await prepared("lock-wait", { run: WORKING });
    const outcome = await blockedRecover(
      (tx) => tx.$queryRaw`SELECT "id" FROM "goals" WHERE "id" = ${current.goalId} FOR UPDATE`,
      (tx) =>
        tx.$queryRaw`UPDATE "goals" SET "phase" = 'paused', "generation" = "generation" + 1 WHERE "id" = ${current.goalId}`,
      () => recoverAt(current.runId, "2", EARLY),
    );
    expect(outcome).toBe("obsolete");
    // The key was cleared, not rearmed from the state read before the lock.
    expect(await rowsByKey(current.key)).toEqual([]);
    expect(await stored(current.goalId, current.runId)).toEqual({
      goal: { ...current.before.goal, phase: "paused", generation: 3n },
      batch: current.before.batch,
      run: current.before.run,
    });
  });

  function recoveryWithQueryHook(
    query: (sql: string, execute: () => Promise<unknown>) => Promise<unknown>,
  ): Recovery {
    const prisma = {
      $transaction: (callback: (tx: Prisma.TransactionClient) => Promise<unknown>) =>
        db.prisma.$transaction((tx) =>
          callback(
            new Proxy(tx, {
              get(target, property, receiver) {
                if (property !== "$queryRaw") return Reflect.get(target, property, receiver);
                return (raw: TemplateStringsArray | Prisma.Sql, ...values: unknown[]) =>
                  query("sql" in raw ? raw.sql : (raw[0] ?? ""), () =>
                    target.$queryRaw(raw, ...values),
                  );
              },
            }),
          ),
        ),
    } as unknown as GoalRecoveryDeps["prisma"];
    return createGoalRecovery({ prisma, jobs: publisher });
  }

  it("clears only the requested key when the goal disappears after the batch lookup", async () => {
    const current = await prepared("goal-deleted", { run: WORKING });
    const nextKey = await cover("attempt", current.runId, "3");
    const nextRows = await rowsByKey(nextKey);
    expect(nextRows).toEqual([registeredRow(current.runId, "3")]);

    let deleted = false;
    const recovery = recoveryWithQueryHook(async (sql, execute) => {
      const result = await execute();
      if (!deleted && sql.includes('FROM "goal_batches"')) {
        expect(result).toEqual([{ goalId: current.goalId }]);
        await readback.goal.delete({ where: { id: current.goalId } });
        deleted = true;
      }
      return result;
    });

    expect(await recoverAt(current.runId, "2", EARLY, recovery)).toBe("obsolete");
    expect(deleted).toBe(true);
    expect(await rowsByKey(current.key)).toEqual([]);
    expect(await rowsByKey(nextKey)).toEqual(nextRows);
    expect(await readback.goal.findUnique({ where: { id: current.goalId } })).toBeNull();

    const run = await readback.run.findUniqueOrThrow({ where: { id: current.runId } });
    const deps = { prisma: system, jobs: publisher } as unknown as ExecutorDeps;
    expect(
      await claimRun(deps, run, "deleted", { batchId: current.runId, generation: "2" }),
    ).toBeFalsy();
  });

  it.each([
    ...["queued", "leased", "running"].flatMap((status) =>
      ["control", "early", "due"].map((timing) => ({ field: "bot", status, timing })),
    ),
    ...["space", "member"].flatMap((field) =>
      ["early", "due"].map((timing) => ({ field, status: "running", timing })),
    ),
  ])(
    "rechecks the locked chat's $field for $status work ($timing)",
    async ({ field, status, timing }) => {
      const deps = { prisma: system, jobs: publisher } as unknown as ExecutorDeps;
      const runOptions =
        status === "queued" ? { status, wakeAt: LEASE_UNTIL } : { ...WORKING, status };
      const current = await prepared(`identity-${field}-${status}-${timing}`, { run: runOptions });
      const nextKey = await cover("attempt", current.runId, "3");
      const goalUpdate: Prisma.GoalUncheckedUpdateInput = {};
      const runUpdate: Prisma.RunUncheckedUpdateInput = {};
      if (field === "bot" && timing !== "control") {
        const other = await system.bot.create({
          data: { spaceId: space, userId, name: "Other bot", color: "blue" },
        });
        goalUpdate.botId = runUpdate.botId = other.id;
      } else if (field === "space") {
        const other = await system.space.create({
          data: { id: randomUUID(), organizationId: organization, name: "Other Space" },
        });
        goalUpdate.spaceId = runUpdate.spaceId = other.id;
      } else if (field === "member") {
        const id = randomUUID();
        await system.user.create({
          data: { id, name: "Other member", email: `${id}@example.test`, emailVerified: false },
        });
        await system.member.create({
          data: {
            id: randomUUID(),
            organizationId: organization,
            userId: id,
            role: "member",
            createdAt: T0,
          },
        });
        const other = await system.spaceMember.create({
          data: {
            id: randomUUID(),
            organizationId: organization,
            spaceId: space,
            userId: id,
            createdAt: T0,
          },
        });
        goalUpdate.ownerId = id;
        goalUpdate.membershipId = other.id;
      }

      let sawAnchor = false;
      const hooked = recoveryWithQueryHook(async (sql, execute) => {
        const result = await execute();
        if (!sawAnchor && sql.includes('SELECT t."id", t."memberBotId"')) {
          sawAnchor = true;
          expect(result).toEqual([{ id: threadId, botId }]);
          if (timing !== "control") {
            await readback.$transaction(async (tx) => {
              await tx.goal.update({ where: { id: current.goalId }, data: goalUpdate });
              if (field !== "member") {
                await tx.run.update({ where: { id: current.runId }, data: runUpdate });
              }
            });
          }
        }
        return result;
      });

      // Space and owner drift are rejected by the write trigger. Inject the inconsistent
      // binding in this test database while leaving the foreign keys in force.
      const owner =
        field === "bot"
          ? null
          : new Pool({
              connectionString: process.env.DATABASE_MIGRATION_URL ?? databaseUrl,
              max: 1,
            });
      const now = timing === "early" ? EARLY : DUE;
      const outcome = await (async () => {
        try {
          await owner?.query("ALTER TABLE goals DISABLE TRIGGER goal_binding_belongs_to_owner");
          try {
            return await recoverAt(current.runId, "2", now, hooked);
          } finally {
            await owner?.query("ALTER TABLE goals ENABLE TRIGGER goal_binding_belongs_to_owner");
          }
        } finally {
          await owner?.end();
        }
      })();
      expect(sawAnchor).toBe(true);
      const currentRows = await rowsByKey(current.key);
      const run = await readback.run.findUniqueOrThrow({ where: { id: current.runId } });
      const lease = await claimRun(deps, run, "taker", {
        batchId: current.runId,
        generation: "2",
      });

      if (timing === "control") {
        expect(lease?.fence).toBe(run.leaseFence + 1);
        expect(outcome).toBe("claim");
        expect(currentRows).toEqual([current.row]);
      } else {
        expect(lease).toBeUndefined();
        if (timing === "early") {
          expect(outcome).toBe("rearm");
          expect(currentRows).toEqual([rearmedRow(current.runId, "2", LEASE_UNTIL)]);
          expect(await rowsByKey(nextKey)).toEqual([registeredRow(current.runId, "3")]);
          expect(await recoverAt(current.runId, "2", DUE)).toBe("obsolete");
          expect(await rowsByKey(current.key)).toEqual([]);
        } else {
          expect(outcome).toBe("obsolete");
          expect(currentRows).toEqual([]);
        }
      }
      expect(await rowsByKey(nextKey)).toEqual([registeredRow(current.runId, "3")]);
    },
  );

  // Each row may be re-bound alone or together, to the same member's chat with another bot.
  it.each([
    { moved: "both", timing: "due", now: DUE, expected: "obsolete" },
    { moved: "both", timing: "early", now: EARLY, expected: "rearm" },
    { moved: "goal", timing: "due", now: DUE, expected: "obsolete" },
    { moved: "goal", timing: "early", now: EARLY, expected: "rearm" },
    { moved: "run", timing: "due", now: DUE, expected: "obsolete" },
    { moved: "run", timing: "early", now: EARLY, expected: "rearm" },
  ])(
    "returns $expected when the $moved row moves after locking the old chat ($timing)",
    async ({ moved, timing, now, expected }) => {
      const current = await prepared(`anchor-race-${moved}-${timing}`, { run: WORKING });
      const nextKey = await cover("attempt", current.runId, "3");
      const nextRows = await rowsByKey(nextKey);
      expect(nextRows).toEqual([registeredRow(current.runId, "3")]);

      const otherBot = await system.bot.create({
        data: { spaceId: space, userId, name: "Other bot", color: "blue" },
      });
      const otherChat = await system.thread.create({
        data: { spaceId: space, userId, memberUserId: userId, memberBotId: otherBot.id },
      });
      let movedOnce = false;
      const recovery = recoveryWithQueryHook(async (sql, execute) => {
        const result = await execute();
        if (!movedOnce && sql.includes('SELECT t."id", t."memberBotId"')) {
          movedOnce = true;
          expect(result).toEqual([{ id: threadId, botId }]);
          const count = await readback.$transaction((tx) => {
            if (moved === "goal") {
              return tx.$executeRaw`
                UPDATE goals SET "threadId" = ${otherChat.id} WHERE id = ${current.goalId}
              `;
            }
            if (moved === "run") {
              return tx.$executeRaw`
                UPDATE runs SET "threadId" = ${otherChat.id} WHERE id = ${current.runId}
              `;
            }
            return tx.$executeRaw`
              WITH moved AS (
                UPDATE goals SET "threadId" = ${otherChat.id}
                WHERE id = ${current.goalId} RETURNING id
              )
              UPDATE runs SET "threadId" = ${otherChat.id}
              FROM moved WHERE runs.id = ${current.runId}
            `;
          });
          expect(count).toBe(1);
        }
        return result;
      });

      const outcome = await recoverAt(current.runId, "2", now, recovery);
      const run = await readback.run.findUniqueOrThrow({ where: { id: current.runId } });
      expect(run.threadId).toBe(moved === "goal" ? threadId : otherChat.id);
      expect(await rowsByKey(nextKey)).toEqual(nextRows);
      if (timing === "due") {
        const deps = { prisma: system, jobs: publisher } as unknown as ExecutorDeps;
        expect(
          await claimRun(deps, run, "taker", { batchId: current.runId, generation: "2" }),
        ).toBeUndefined();
      }
      expect(outcome).toBe(expected);
      expect(await rowsByKey(current.key)).toEqual(
        timing === "early" ? [rearmedRow(current.runId, "2", LEASE_UNTIL)] : [],
      );
    },
  );

  it("propagates an unexpected goal lookup error and preserves protection", async () => {
    const current = await prepared("goal-lookup-error", { run: WORKING });
    const error = new Error("database unavailable");
    const recovery = recoveryWithQueryHook(async (sql, execute) => {
      if (sql.includes('SELECT "spaceId" FROM "goals"')) throw error;
      return execute();
    });

    await expect(recoverAt(current.runId, "2", EARLY, recovery)).rejects.toBe(error);
    await expectKept(current);
  });

  it("takes share locks on the goal, then the batch, then the run before deciding", async () => {
    // While it waits for the run, the recovery already holds the goal and batch rows.
    const first = await prepared("lock-run", { run: WORKING });
    const shared = createGoalRecovery({
      prisma: db.prisma,
      jobs: {
        cancelIn: (tx, key) => publisher.cancelIn(tx, key),
        enqueueIn: async (tx, job) => {
          expect(await locksHeldOn(first)).toEqual({ goal: true, batch: true, run: true });
          // Each row must still admit another shared reader.
          const rows = await readback.$queryRaw<unknown[]>`
            SELECT r.id FROM goals g JOIN goal_batches b ON g.id = b."goalId"
            JOIN runs r ON r.id = b."runId" WHERE r.id = ${first.runId} FOR SHARE SKIP LOCKED`;
          expect(rows).toHaveLength(1);
          await publisher.enqueueIn(tx, job);
        },
      },
    });
    expect(
      await blockedRecover(
        (tx) => tx.$queryRaw`SELECT "id" FROM "runs" WHERE "id" = ${first.runId} FOR UPDATE`,
        async () => {
          expect(await locksHeldOn(first)).toMatchObject({ goal: true, batch: true });
        },
        () => recoverAt(first.runId, "2", EARLY, shared),
      ),
    ).toBe("rearm");
    expect(await locksHeldOn(first)).toEqual({ goal: false, batch: false, run: false });

    // While it waits for the batch, it already holds the goal and has not reached the run.
    const second = await prepared("lock-batch", { run: WORKING });
    expect(
      await blockedRecover(
        (tx) =>
          tx.$queryRaw`SELECT "goalId" FROM "goal_batches" WHERE "runId" = ${second.runId} FOR UPDATE`,
        async () => {
          expect(await locksHeldOn(second)).toMatchObject({ goal: true, run: false });
        },
        () => recoverAt(second.runId, "2", EARLY),
      ),
    ).toBe("rearm");
  });

  it("refuses another stage, a bad generation and an invalid database time before reading or writing", async () => {
    const current = await prepared("validate");
    const { runId } = current;
    const timer = await coverFailed("timer", "g1/t1", "3");
    const delivery = await coverFailed("delivery", "d1", "3");
    const before = await Promise.all([rowsByKey(timer), rowsByKey(delivery)]);
    let connections = 0;
    const onAcquire = () => {
      connections += 1;
    };
    db.pool.on("acquire", onAcquire);
    try {
      for (const [stage, id] of [
        ["timer", "g1/t1"],
        ["delivery", "d1"],
      ] as const) {
        await expect(recovery.recover(stage, id, "3", EARLY)).rejects.toThrow(
          new TypeError("Only the attempt stage is recovered here"),
        );
      }
      for (const bad of ["0", "x", "9223372036854775808"]) {
        await expect(recoverAt(runId, bad, EARLY)).rejects.toThrow(TypeError);
      }
      for (const bad of [new Date(Number.NaN), "now" as unknown as Date]) {
        await expect(recoverAt(runId, "2", bad)).rejects.toThrow(
          new TypeError("A goal recovery needs a valid database time"),
        );
      }
      await expect(recovery.recover("timer", "g1/t1", "0", EARLY)).rejects.toThrow(
        new TypeError(
          "A goal job generation is a non-zero decimal string within a signed 64-bit integer",
        ),
      );
      await expect(recovery.recover("timer", "g1/t1", "3", new Date(Number.NaN))).rejects.toThrow(
        new TypeError("Only the attempt stage is recovered here"),
      );
      expect(connections).toBe(0);
    } finally {
      db.pool.off("acquire", onAcquire);
    }
    await expectKept(current);
    expect(await Promise.all([rowsByKey(timer), rowsByKey(delivery)])).toEqual(before);
  });
});
