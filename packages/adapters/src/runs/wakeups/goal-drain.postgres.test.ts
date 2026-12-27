import { randomUUID } from "node:crypto";
import type { AgentRuntimeEvent, RealtimeFanout } from "@rakazo/adapter-kit";
import { deferred } from "@rakazo/core/test-async";
import {
  asSystem,
  checkpointIn,
  createDb,
  createThreadEvents,
  loadRunTurnCheckpoint,
} from "@rakazo/db";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { createGoalBackups } from "../../goals/backup.js";
import { InMemoryRealtimeFanout } from "../../notifications/realtime.js";
import type { RunComputerUseState, RunContext, RunLeaseState } from "../assembly/run-context.js";
import { settleRunningHelpers } from "../assembly/run-context.js";
import type { ExecutorDeps } from "../executor/executor-deps.js";
import { claimRun, finishRunAttempt, handBackRunBetweenSteps } from "../lifecycle/run-lifecycle.js";
import { createReplyState } from "../lifecycle/run-progress.js";
import { consumeRunEvents } from "../turn/run-turn.js";
import { serializeTurnCheckpoint } from "../turn/turn-checkpoint.js";
import type { GoalDrainCheckpoint, GoalDrainClaim } from "./run-wakeup.js";
import { createGoalDrain, RunJobPublisher, RunStarter } from "./run-wakeup.js";
import { GraphileJobPublisher } from "./wakeup.js";

const url = process.env.DATABASE_URL;
const describePostgres = process.env.VERIFY_DATABASE === "1" && url ? describe : describe.skip;
const p1 = { stepKey: "p1", artifactRef: "result-1", digest: "digest-1" };
const p2 = { stepKey: "p2", artifactRef: "result-2", digest: "digest-2" };

describePostgres("draining a goal run (PostgreSQL)", () => {
  const writer = createDb(url!);
  const reader = createDb(url!);
  const system = asSystem(writer.prisma);
  const read = asSystem(reader.prisma);
  const jobs = new GraphileJobPublisher(writer.pool);
  const drainGoal = createGoalDrain(writer.prisma, jobs);
  const organizationId = randomUUID();
  const spaceId = randomUUID();
  const userId = randomUUID();
  const membershipId = randomUUID();
  let botId: string;
  let threadId: string;
  const backupKeys = new Set<string>();
  const wakeKeys = new Set<string>();

  beforeAll(async () => {
    const createdAt = new Date();
    await system.organization.create({
      data: { id: organizationId, slug: organizationId, name: "Goal drain", createdAt },
    });
    await system.space.create({ data: { id: spaceId, organizationId, name: "Goal drain" } });
    await system.user.create({
      data: { id: userId, name: "Owner", email: `${userId}@example.test`, emailVerified: false },
    });
    const member = { organizationId, userId, role: "owner", createdAt };
    await system.member.create({ data: { id: randomUUID(), ...member } });
    await system.spaceMember.create({ data: { id: membershipId, spaceId, ...member } });
    ({ id: botId } = await system.bot.create({
      data: { spaceId, userId, name: "Planner", color: "blue" },
    }));
    ({ id: threadId } = await system.thread.create({
      data: { spaceId, userId, memberBotId: botId, memberUserId: userId },
    }));
  });

  afterEach(async () => {
    for (const key of [...backupKeys, ...wakeKeys]) await jobs.cancel(key);
    backupKeys.clear();
    wakeKeys.clear();
  });

  afterAll(async () => {
    try {
      await system.goal.deleteMany({ where: { spaceId } });
      await system.organization.deleteMany({ where: { id: organizationId } });
      await system.user.deleteMany({ where: { id: userId } });
    } finally {
      await jobs.close();
      await Promise.all(
        [writer, reader].map(async (db) => {
          await db.prisma.$disconnect();
          await db.pool.end();
        }),
      );
    }
  });

  async function fixture() {
    const goalId = randomUUID();
    const batchId = randomUUID();
    const generation = 2n;
    await system.goal.create({
      data: {
        id: goalId,
        spaceId,
        ownerId: userId,
        membershipId,
        botId,
        threadId,
        creationKey: goalId,
        creationHash: "fixture",
        instructionRef: "instruction",
        policyRef: "policy",
        generation,
        phase: "running",
      },
    });
    const owner = { userId, spaceId, botId, threadId };
    const task = await system.task.create({
      data: { ...owner, prompt: "fixture", status: "queued" },
    });
    const [{ now }] = await system.$queryRaw<[{ now: Date }]>`
      SELECT clock_timestamp() AT TIME ZONE 'UTC' AS "now"
    `;
    const run = await system.run.create({
      data: {
        ...owner,
        taskId: task.id,
        trigger: "goal",
        status: "running",
        leaseFence: 4,
        leaseOwner: "old",
        leaseExpiresAt: new Date(now.getTime() + 300_000),
      },
    });
    await system.goalBatch.create({
      data: { goalId, batchId, runId: run.id, generation, state: "open" },
    });
    const attempt = await system.attempt.create({
      data: { runId: run.id, fence: 4, status: "running" },
    });
    wakeKeys.add(`run:${run.id}`);
    const key = await system.$transaction((tx) =>
      createGoalBackups(jobs, () => now).coverIn(tx, "attempt", run.id, "2", 300, 30),
    );
    backupKeys.add(key);
    const claim: GoalDrainClaim = {
      goalId,
      batchId,
      generation,
      runId: run.id,
      holder: "old",
      leaseFence: 4,
    };
    return { claim, key, attemptId: attempt.id };
  }

  async function state({ claim }: Awaited<ReturnType<typeof fixture>>) {
    return {
      run: await read.run.findUniqueOrThrow({ where: { id: claim.runId } }),
      goal: await read.goal.findUniqueOrThrow({ where: { id: claim.goalId } }),
      batch: await read.goalBatch.findUniqueOrThrow({
        where: { goalId_batchId: { goalId: claim.goalId, batchId: claim.batchId } },
      }),
      checkpoints: await read.goalCheckpoint.findMany({
        where: { goalId: claim.goalId },
        orderBy: { version: "asc" },
      }),
      attempts: await read.attempt.findMany({
        where: { runId: claim.runId },
        orderBy: { fence: "asc" },
      }),
      backups: (
        await reader.pool.query<{ key: string; run_at: Date; attempts: number }>(
          "SELECT key, run_at, attempts FROM graphile_worker._private_jobs WHERE key LIKE $1 ORDER BY id",
          [`%${claim.runId}%`],
        )
      ).rows,
    };
  }

  const save = (claim: GoalDrainClaim, version: bigint, receipt: typeof p1) =>
    system.$transaction((tx) => checkpointIn(tx, claim, claim.leaseFence, version, receipt));

  const take = (
    prisma: typeof writer.prisma,
    run: Awaited<ReturnType<typeof state>>["run"],
    claim: GoalDrainClaim,
    owner: string,
  ) =>
    claimRun({ prisma, jobs } as unknown as ExecutorDeps, run, owner, {
      batchId: claim.batchId,
      generation: claim.generation.toString(),
    });

  const activeLease = (): RunLeaseState => ({
    valid: true,
    completed: false,
    retainComputer: false,
    renewedAt: 0,
    handedBack: false,
  });

  /**
   * A stopping worker ends its run here, after its turn stopped and its shutdown signal fired.
   * Returns the run's lease fields as they stood when the cleanup settled the run's helpers.
   */
  async function stopWorker(
    run: { id: string; trigger: string },
    attempt: { id: string; workerId: string; fence: number },
    depsOfRun: { prisma?: unknown; jobs?: unknown } = {},
    lease: RunLeaseState = activeLease(),
  ) {
    const shutdown = new AbortController();
    shutdown.abort();
    const computerUse: RunComputerUseState = {
      reason: "none",
      tool: undefined,
      screenRelease: undefined,
    };
    const settledAt: Array<{ leaseOwner: string | null; leaseFence: number }> = [];
    const deps = { prisma: system, jobs, ...depsOfRun, shutdownSignal: shutdown.signal };
    await finishRunAttempt(
      deps as unknown as ExecutorDeps,
      { id: run.id, botId, threadId, trigger: run.trigger },
      attempt,
      { lease, computerUse, computerLease: null },
      {
        endRunConnectorState: () => undefined,
        settleHelpers: async () => {
          settledAt.push(
            await read.run.findUniqueOrThrow({
              where: { id: run.id },
              select: { leaseOwner: true, leaseFence: true },
            }),
          );
        },
      },
    );
    // No renewal that starts from here may extend a lease the shutdown is handing back.
    expect(lease.completed).toBe(true);
    return settledAt;
  }

  /** A running turn of a person, held by "old" at fence 4 like the goal run of `fixture`. */
  async function ordinaryRun() {
    const task = await system.task.create({
      data: { userId, spaceId, botId, threadId, prompt: "fixture", status: "queued" },
    });
    const run = await system.run.create({
      data: {
        userId,
        spaceId,
        botId,
        threadId,
        taskId: task.id,
        trigger: "user",
        status: "running",
        leaseFence: 4,
        leaseOwner: "old",
        leaseExpiresAt: new Date(Date.now() + 300_000),
      },
    });
    const attempt = await system.attempt.create({
      data: { runId: run.id, fence: 4, status: "running" },
    });
    wakeKeys.add(`run:${run.id}`);
    return { run, attempt };
  }

  const leaseNow = (runId: string) =>
    read.run.findUniqueOrThrow({
      where: { id: runId },
      select: { leaseOwner: true, leaseFence: true },
    });

  const wakes = async (runId: string) =>
    (
      await reader.pool.query<{ run_at: Date }>(
        "SELECT run_at FROM graphile_worker._private_jobs WHERE key = $1",
        [`run:${runId}`],
      )
    ).rows;

  it.each([true, false])(
    "hands off once and resumes at p2 (save on drain: %s)",
    async (onDrain) => {
      const scene = await fixture();
      const { claim, key } = scene;
      const businessReads: string[] = [];
      const performRead = (receipt: typeof p1) => {
        businessReads.push(receipt.stepKey);
        return receipt;
      };
      const receipt = performRead(p1);
      if (!onDrain) await save(claim, 0n, receipt);
      const checkpoint: GoalDrainCheckpoint = {
        expectedVersion: onDrain ? 0n : 1n,
        receipt: onDrain ? receipt : null,
      };
      expect(await drainGoal(claim, checkpoint)).toBe("released");

      const released = await state(scene);
      const [{ now }] = await read.$queryRaw<[{ now: Date }]>`
        SELECT clock_timestamp() AT TIME ZONE 'UTC' AS "now"
      `;
      expect(released.run).toMatchObject({
        status: "queued",
        leaseOwner: null,
        leaseExpiresAt: null,
        leaseFence: 5,
        wakeAt: expect.any(Date),
      });
      expect(released.run.wakeAt!.getTime()).toBeLessThanOrEqual(now.getTime());
      expect(released.goal).toMatchObject({
        phase: "running",
        generation: 2n,
        checkpointVersion: 1n,
      });
      expect(released.batch).toMatchObject({ state: "open", generation: 2n });
      expect(released.backups).toEqual([{ key, run_at: released.run.wakeAt, attempts: 0 }]);
      await expect(save(claim, 1n, p2)).rejects.toMatchObject({ name: "CheckpointLeaseLostError" });
      expect(await state(scene)).toEqual(released);

      const [a, b] = await Promise.all([
        take(system, released.run, claim, "new-a"),
        take(read, released.run, claim, "new-b"),
      ]);
      expect([a, b].filter(Boolean)).toHaveLength(1);
      const winner = (a ?? b)!;
      expect(winner.fence).toBeGreaterThan(5);
      const resumed = await state(scene);
      expect(resumed.attempts).toMatchObject([{ fence: 4, status: "interrupted" }]);
      expect(resumed.checkpoints).toMatchObject([{ stepKey: "p1", version: 1n }]);
      const completed = new Set(resumed.checkpoints.map(({ stepKey }) => stepKey));
      const newClaim = { ...claim, holder: a ? "new-a" : "new-b", leaseFence: winner.fence };
      for (const step of [p1, p2]) {
        if (!completed.has(step.stepKey)) {
          await read.$transaction((tx) =>
            checkpointIn(
              tx,
              newClaim,
              newClaim.leaseFence,
              resumed.goal.checkpointVersion,
              performRead(step),
            ),
          );
        }
      }
      expect(businessReads).toEqual(["p1", "p2"]);
      const finished = await state(scene);
      expect(finished.goal.checkpointVersion).toBe(2n);
      expect(finished.checkpoints.map(({ stepKey, version }) => ({ stepKey, version }))).toEqual([
        { stepKey: "p1", version: 1n },
        { stepKey: "p2", version: 2n },
      ]);
    },
  );

  it("keeps the old backup when the last save fails and fences out the late callback on takeover", async () => {
    const scene = await fixture();
    const { claim } = scene;
    await save(claim, 0n, p1);
    const before = await state(scene);
    const lateCallback = () => save(claim, 1n, p2);
    expect(
      await drainGoal(claim, {
        expectedVersion: 1n,
        receipt: { ...p1, digest: "conflicting-result" },
      }),
    ).toBe("protected");
    expect(before.backups).toHaveLength(1);
    expect(await state(scene)).toEqual(before);

    // Move the fixture's lease to the past without waiting for a production lease length.
    await system.run.update({
      where: { id: claim.runId },
      data: { leaseExpiresAt: new Date(0) },
    });
    const expired = await state(scene);
    // Reuse the same holder so the fence alone distinguishes the late callback.
    expect(await take(read, expired.run, claim, claim.holder)).toMatchObject({ fence: 5 });
    const taken = await state(scene);
    await expect(lateCallback()).rejects.toMatchObject({ name: "CheckpointLeaseLostError" });
    expect(await state(scene)).toEqual(taken);
    expect(taken.goal.checkpointVersion).toBe(1n);
  });

  it("rolls back the checkpoint, release and backup if publishing the backup fails", async () => {
    const scene = await fixture();
    const before = await state(scene);
    let reachedBackup = false;
    const failDrain = createGoalDrain(writer.prisma, {
      cancelIn: jobs.cancelIn.bind(jobs),
      async enqueueIn(tx, job) {
        await jobs.enqueueIn(tx, job);
        reachedBackup = true;
        throw new Error("Injected failure after backup write");
      },
    });
    expect(await failDrain(scene.claim, { expectedVersion: 0n, receipt: p1 })).toBe("protected");
    expect(reachedBackup).toBe(true);
    expect(await state(scene)).toEqual(before);
  });

  it.each([
    "fence",
    "owner",
    "generation",
    "batch state",
    "goal waiting",
    "run waiting_input",
    "run waiting_takeover",
    "expired lease",
    "stale version",
  ])("leaves all writes untouched on %s", async (mismatch) => {
    const scene = await fixture();
    const claim = { ...scene.claim };
    if (mismatch === "fence") claim.leaseFence++;
    if (mismatch === "owner") claim.holder = "other";
    if (mismatch === "generation") claim.generation++;
    if (mismatch === "batch state") {
      await system.goalBatch.update({
        where: { goalId_batchId: { goalId: claim.goalId, batchId: claim.batchId } },
        data: { state: "closed" },
      });
    }
    if (mismatch === "goal waiting") {
      await system.goal.update({ where: { id: claim.goalId }, data: { phase: "waiting_input" } });
    }
    if (mismatch.startsWith("run waiting")) {
      await system.run.update({
        where: { id: claim.runId },
        data: { status: mismatch.slice(4) },
      });
    }
    if (mismatch === "expired lease") {
      await system.run.update({
        where: { id: claim.runId },
        data: { leaseExpiresAt: new Date(0) },
      });
    }
    const before = await state(scene);
    expect(
      await drainGoal(claim, {
        expectedVersion: mismatch === "stale version" ? 1n : 0n,
        receipt: mismatch === "stale version" ? null : p1,
      }),
    ).toBe("protected");
    expect(await state(scene)).toEqual(before);
  });

  it("hands a goal run back through the drain when its worker stops, and wakes another worker", async () => {
    const scene = await fixture();
    const { claim, key, attemptId } = scene;
    await save(claim, 0n, p1);
    // The production publisher hands a woken run to its starter; this stopping starter hands it on.
    const published: Array<[string, unknown]> = [];
    const shutdown = new AbortController();
    shutdown.abort();
    const realtime = {
      publish: async (topic: string, payload: unknown) => {
        published.push([topic, payload]);
      },
    } as unknown as RealtimeFanout;
    const starter = new RunStarter(realtime, { signal: shutdown.signal });
    const publisher = new RunJobPublisher(system, jobs, starter);
    const settledAt = await stopWorker(
      { id: claim.runId, trigger: "goal" },
      { id: attemptId, workerId: "old", fence: 4 },
      { jobs: publisher },
    );
    // The run's helpers settled while this worker still held the fence the release replaced.
    expect(settledAt).toEqual([{ leaseOwner: "old", leaseFence: 4 }]);
    const stopped = await state(scene);
    const [{ now }] = await read.$queryRaw<[{ now: Date }]>`
      SELECT clock_timestamp() AT TIME ZONE 'UTC' AS "now"
    `;
    expect(stopped.run).toMatchObject({
      status: "queued",
      leaseOwner: null,
      leaseExpiresAt: null,
      leaseFence: 5,
      wakeAt: expect.any(Date),
    });
    expect(stopped.run.wakeAt!.getTime()).toBeLessThanOrEqual(now.getTime());
    expect(stopped.goal).toMatchObject({
      phase: "running",
      generation: 2n,
      checkpointVersion: 1n,
    });
    expect(stopped.batch).toMatchObject({ state: "open", generation: 2n });
    expect(stopped.checkpoints).toMatchObject([{ stepKey: "p1", version: 1n }]);
    // The same key now falls due at the release instant, so the backup takes over at once.
    expect(stopped.backups.filter((row) => row.key.startsWith("goal.job:"))).toEqual([
      { key, run_at: stopped.run.wakeAt, attempts: 0 },
    ]);
    expect(stopped.attempts).toMatchObject([{ fence: 4, status: "interrupted" }]);
    await vi.waitFor(() => expect(published).toEqual([["runs:ready", claim.runId]]));
    await expect(save(claim, 1n, p2)).rejects.toMatchObject({ name: "CheckpointLeaseLostError" });
    expect(await state(scene)).toEqual(stopped);

    const [a, b] = await Promise.all([
      take(system, stopped.run, claim, "new-a"),
      take(read, stopped.run, claim, "new-b"),
    ]);
    expect([a, b].filter(Boolean)).toHaveLength(1);
    expect((a ?? b)!.fence).toBeGreaterThan(5);
  });

  it("keeps the lease and the earlier backup when the handoff fails, until the lease ends", async () => {
    const scene = await fixture();
    const { claim, attemptId } = scene;
    await save(claim, 0n, p1);
    const before = await state(scene);
    let wrote = false;
    const failing = {
      cancelIn: jobs.cancelIn.bind(jobs),
      async enqueueIn(
        tx: Parameters<typeof jobs.enqueueIn>[0],
        job: Parameters<typeof jobs.enqueueIn>[1],
      ) {
        await jobs.enqueueIn(tx, job);
        wrote = true;
        throw new Error("Injected failure after the backup write");
      },
    };
    await stopWorker(
      { id: claim.runId, trigger: "goal" },
      { id: attemptId, workerId: "old", fence: 4 },
      { jobs: failing },
    );
    expect(wrote).toBe(true);
    const { attempts, ...kept } = await state(scene);
    const { attempts: beforeAttempts, ...beforeKept } = before;
    expect(kept).toEqual(beforeKept);
    expect(attempts).toMatchObject([{ fence: 4, status: "interrupted" }]);
    expect(await wakes(claim.runId)).toEqual([]);
    // Nothing is open to take before the lease ends.
    expect(
      await take(read, kept.run as Awaited<ReturnType<typeof state>>["run"], claim, "new-a"),
    ).toBeUndefined();

    // Move the fixture's lease to the past without waiting for a production lease length.
    await system.run.update({
      where: { id: claim.runId },
      data: { leaseExpiresAt: new Date(0) },
    });
    const expired = await state(scene);
    expect(await take(read, expired.run, claim, claim.holder)).toMatchObject({ fence: 5 });
    const taken = await state(scene);
    await expect(save(claim, 1n, p2)).rejects.toMatchObject({ name: "CheckpointLeaseLostError" });
    expect(await state(scene)).toEqual(taken);
  });

  it("keeps the lease when a write lands after the safe point was read", async () => {
    const scene = await fixture();
    const { claim, key, attemptId } = scene;
    await save(claim, 0n, p1);
    // A write still in flight commits between the safe-point read and the drain's locks.
    const racing = new Proxy(system, {
      get(target, property, receiver) {
        if (property !== "goal") return Reflect.get(target, property, receiver);
        const goal = Reflect.get(target, property, receiver) as typeof target.goal;
        return {
          ...goal,
          async findUnique(args: Parameters<typeof goal.findUnique>[0]) {
            const found = await goal.findUnique(args);
            await save(claim, 1n, p2);
            return found;
          },
        };
      },
    });
    await stopWorker(
      { id: claim.runId, trigger: "goal" },
      { id: attemptId, workerId: "old", fence: 4 },
      { prisma: racing },
    );
    const protectedRun = await state(scene);
    expect(protectedRun.run).toMatchObject({
      status: "running",
      leaseOwner: "old",
      leaseFence: 4,
    });
    expect(protectedRun.goal).toMatchObject({ checkpointVersion: 2n });
    expect(protectedRun.checkpoints).toMatchObject([
      { stepKey: "p1", version: 1n },
      { stepKey: "p2", version: 2n },
    ]);
    expect(protectedRun.backups).toHaveLength(1);
    expect(protectedRun.backups[0]).toMatchObject({ key, attempts: 0 });
    expect(await wakes(claim.runId)).toEqual([]);
    expect(await take(read, protectedRun.run, claim, "new-a")).toBeUndefined();

    await system.run.update({
      where: { id: claim.runId },
      data: { leaseExpiresAt: new Date(0) },
    });
    const expired = await state(scene);
    expect(await take(read, expired.run, claim, "new-a")).toMatchObject({ fence: 5 });
    await expect(
      save(claim, 2n, { stepKey: "p3", artifactRef: "result-3", digest: "digest-3" }),
    ).rejects.toMatchObject({ name: "CheckpointLeaseLostError" });
    expect((await state(scene)).goal.checkpointVersion).toBe(2n);
  });

  it("leaves a goal run whose lease already ended as it is", async () => {
    const scene = await fixture();
    const { claim, attemptId } = scene;
    await system.run.update({
      where: { id: claim.runId },
      data: { leaseExpiresAt: new Date(0) },
    });
    const before = await state(scene);
    await stopWorker(
      { id: claim.runId, trigger: "goal" },
      { id: attemptId, workerId: "old", fence: 4 },
    );
    const { attempts, ...kept } = await state(scene);
    const { attempts: beforeAttempts, ...beforeKept } = before;
    expect(kept).toEqual(beforeKept);
    expect(attempts).toMatchObject([{ fence: 4, status: "interrupted" }]);
    expect(await wakes(claim.runId)).toEqual([]);
    expect(await take(read, before.run, claim, "new-a")).toMatchObject({ fence: 5 });
  });

  it("still requeues an ordinary run when its worker stops", async () => {
    const { run, attempt } = await ordinaryRun();
    const settledAt = await stopWorker(
      { id: run.id, trigger: "user" },
      { id: attempt.id, workerId: "old", fence: 4 },
    );
    // The ordinary order is kept: the run is queued first, and its helpers settle after.
    expect(settledAt).toEqual([{ leaseOwner: null, leaseFence: 4 }]);
    const queued = await read.run.findUniqueOrThrow({ where: { id: run.id } });
    expect(queued).toMatchObject({
      status: "queued",
      leaseOwner: null,
      leaseExpiresAt: null,
      leaseFence: 4,
      wakeAt: expect.any(Date),
    });
    expect(await wakes(run.id)).toHaveLength(1);
    expect(await read.attempt.findMany({ where: { runId: run.id } })).toMatchObject([
      { fence: 4, status: "interrupted" },
    ]);
  });

  function countGoalReads() {
    const reads = { goal: 0, goalBatch: 0 };
    const prisma = new Proxy(system, {
      get(target, property, receiver) {
        if (property !== "goal" && property !== "goalBatch")
          return Reflect.get(target, property, receiver);
        const delegate = target[property];
        return new Proxy(delegate, {
          get(target, method, receiver) {
            if (method !== "findUnique") return Reflect.get(target, method, receiver);
            return (...args: unknown[]) => {
              reads[property]++;
              return Reflect.apply(target.findUnique, target, args);
            };
          },
        });
      },
    });
    return { prisma, reads };
  }

  const turnCheckpoint = serializeTurnCheckpoint({
    version: 1,
    provider: "openrouter",
    model: "openai/gpt-4o",
    systemPrompt: "",
    pendingToolCallId: "",
    messages: [
      {
        role: "toolResult",
        toolCallId: "step-1",
        toolName: "list_files",
        content: [],
        isError: false,
        timestamp: 0,
      },
    ],
  });

  async function yieldGoalTurn(
    scene: Awaited<ReturnType<typeof fixture>>,
    publisher: Pick<GraphileJobPublisher, "enqueueIn" | "cancelIn"> = jobs,
  ) {
    const { claim, attemptId } = scene;
    const run = await read.run.findUniqueOrThrow({ where: { id: claim.runId } });
    const realtime = new InMemoryRealtimeFanout();
    const deps = {
      prisma: system,
      jobs: publisher,
      events: createThreadEvents(system, realtime),
      realtime,
      stoppingSignal: AbortSignal.abort(),
    } as unknown as ExecutorDeps;
    const lease = activeLease();
    const runningHelpers = new Map();
    const settledAt: Array<Awaited<ReturnType<typeof state>>> = [];
    const checkpointsAtSettle: Array<string | undefined> = [];
    const ctx = {
      deps,
      run,
      runId: run.id,
      workerId: claim.holder,
      fence: claim.leaseFence,
      bot: { id: run.botId },
      thread: { id: run.threadId },
      attempt: { id: attemptId },
      state: {
        reply: await createReplyState(deps, run, []),
        approval: { pausePending: false },
        effects: { occurrences: [] },
        lease,
        runningHelpers,
      },
      settleRunningHelpers: async () => {
        settledAt.push(await state(scene));
        checkpointsAtSettle.push(await loadRunTurnCheckpoint(read, run));
        await settleRunningHelpers(deps, run, runningHelpers);
      },
      abortController: new AbortController(),
      toolAbortController: new AbortController(),
      computer: {
        lazy: { ready: undefined },
        stored: { id: "unused" },
        checkpoint: {
          hasLocalChanges: () => false,
          pendingTarget: () => undefined,
          flush: async () => false,
        },
      },
      tools: {},
      source: {},
      secrets: [],
    } as unknown as RunContext;
    const answer = deferred<boolean>();
    const received = vi.fn(answer.resolve);
    async function* events(): AsyncIterable<AgentRuntimeEvent> {
      yield { type: "yielded", checkpoint: turnCheckpoint, retryAt: undefined, answer: received };
    }
    const ended = await consumeRunEvents(ctx, events());
    expect(received).toHaveBeenCalledTimes(1);
    return { ended, answer: await answer.promise, lease, settledAt, checkpointsAtSettle };
  }

  it("saves the turn and hands off a goal run through the yielded event", async () => {
    const scene = await fixture();
    const { claim, key } = scene;
    await save(claim, 0n, p1);

    const result = await yieldGoalTurn(scene);

    expect(result).toMatchObject({ ended: true, answer: true, lease: { handedBack: true } });
    expect(result.settledAt).toHaveLength(1);
    expect(result.settledAt[0]?.run).toMatchObject({ leaseOwner: "old", leaseFence: 4 });
    const stopped = await state(scene);
    expect(stopped.run).toMatchObject({
      status: "queued",
      leaseOwner: null,
      leaseExpiresAt: null,
      leaseFence: 5,
      wakeAt: expect.any(Date),
    });
    // Resumable turns live in the runtime checkpoint effect, separate from the Run marker.
    const saved = await loadRunTurnCheckpoint(read, stopped.run);
    expect(saved).toEqual(expect.any(String));
    expect(JSON.parse(saved!)).toMatchObject(JSON.parse(turnCheckpoint));
    expect(result.checkpointsAtSettle).toEqual([saved]);
    expect(stopped.backups.filter((row) => row.key.startsWith("goal.job:"))).toEqual([
      { key, run_at: stopped.run.wakeAt, attempts: 0 },
    ]);
    expect(await wakes(claim.runId)).toHaveLength(1);
    await expect(save(claim, 1n, p2)).rejects.toMatchObject({ name: "CheckpointLeaseLostError" });
  });

  it("continues after a protected yield and hands off at hard shutdown", async () => {
    const scene = await fixture();
    const { claim, attemptId } = scene;
    await save(claim, 0n, p1);
    const before = await state(scene);
    const failing = {
      cancelIn: jobs.cancelIn.bind(jobs),
      async enqueueIn() {
        throw new Error("Injected backup publish failure");
      },
    };

    const result = await yieldGoalTurn(scene, failing);

    expect(result).toMatchObject({ ended: false, answer: false, lease: { handedBack: false } });
    expect(result.settledAt).toHaveLength(1);
    const protectedState = await state(scene);
    expect(protectedState).toEqual(result.settledAt[0]);
    // Saving the turn takes the fenced Run lock and updates its timestamp before attempting drain.
    expect(protectedState).toEqual({
      ...before,
      run: { ...before.run, updatedAt: protectedState.run.updatedAt },
    });
    expect(await wakes(claim.runId)).toEqual([]);

    await stopWorker(
      protectedState.run,
      { id: attemptId, workerId: claim.holder, fence: claim.leaseFence },
      {},
      result.lease,
    );

    expect((await state(scene)).run).toMatchObject({
      status: "queued",
      leaseOwner: null,
      leaseExpiresAt: null,
      leaseFence: 5,
    });
    expect(await wakes(claim.runId)).toHaveLength(1);
  });

  it("skips a second goal handoff at hard shutdown after a successful yield", async () => {
    const scene = await fixture();
    const { claim, attemptId } = scene;
    await save(claim, 0n, p1);
    const result = await yieldGoalTurn(scene);
    expect(result).toMatchObject({ ended: true, answer: true, lease: { handedBack: true } });
    const before = await state(scene);
    const { prisma, reads } = countGoalReads();

    await stopWorker(
      before.run,
      { id: attemptId, workerId: claim.holder, fence: claim.leaseFence },
      { prisma },
      result.lease,
    );

    expect(reads).toEqual({ goal: 0, goalBatch: 0 });
    expect(await state(scene)).toEqual({
      ...before,
      attempts: [
        {
          ...before.attempts[0],
          id: attemptId,
          status: "interrupted",
          finishedAt: expect.any(Date),
        },
      ],
    });
  });

  it("hands a goal run back through the drain between steps of its turn", async () => {
    const scene = await fixture();
    const { claim, key } = scene;
    await save(claim, 0n, p1);
    const settledAt: Array<{ leaseOwner: string | null; leaseFence: number }> = [];
    const handedBack = await handBackRunBetweenSteps(
      { prisma: system, jobs } as unknown as ExecutorDeps,
      { id: claim.runId, trigger: "goal" },
      "old",
      4,
      undefined,
      undefined,
      async () => {
        settledAt.push(await leaseNow(claim.runId));
      },
    );
    expect(handedBack).toBe(true);
    // Helpers settle while the old fence still holds, before the release raises it.
    expect(settledAt).toEqual([{ leaseOwner: "old", leaseFence: 4 }]);
    const stopped = await state(scene);
    expect(stopped.run).toMatchObject({
      status: "queued",
      leaseOwner: null,
      leaseExpiresAt: null,
      leaseFence: 5,
      wakeAt: expect.any(Date),
    });
    expect(stopped.backups.filter((row) => row.key.startsWith("goal.job:"))).toEqual([
      { key, run_at: stopped.run.wakeAt, attempts: 0 },
    ]);
    expect(await wakes(claim.runId)).toHaveLength(1);
    await expect(save(claim, 1n, p2)).rejects.toMatchObject({ name: "CheckpointLeaseLostError" });
  });

  it("requeues a goal run at its retry time without the drain", async () => {
    const scene = await fixture();
    const { claim } = scene;
    const retryAt = new Date(Date.now() + 60_000);
    const bot = await system.bot.findUniqueOrThrow({
      where: { id: botId },
      select: {
        id: true,
        spaceId: true,
        modelProvider: true,
        modelId: true,
        modelCredentialId: true,
      },
    });
    const { prisma, reads } = countGoalReads();
    const events = createThreadEvents(system, new InMemoryRealtimeFanout());
    let settled = false;
    const handedBack = await handBackRunBetweenSteps(
      { prisma, jobs, events } as unknown as ExecutorDeps,
      { id: claim.runId, trigger: "goal" },
      "old",
      4,
      retryAt,
      { threadId, bot },
      async () => {
        settled = true;
      },
    );
    expect(handedBack).toBe(true);
    expect(settled).toBe(false);
    expect(reads).toEqual({ goal: 0, goalBatch: 0 });
    const queued = (await state(scene)).run;
    expect(queued).toMatchObject({
      status: "queued",
      leaseOwner: null,
      leaseExpiresAt: null,
      leaseFence: 4,
      checkpoint: "quota",
    });
    expect(queued.wakeAt).toEqual(retryAt);
    const progress = await read.event.findMany({
      where: { threadId, runId: claim.runId, type: "thread.progress" },
    });
    expect(progress).toMatchObject([{ payload: { quotaRetryAt: retryAt.getTime() } }]);
  });

  it("requeues an ordinary run between steps at once", async () => {
    const { run } = await ordinaryRun();
    let settled = false;
    const handedBack = await handBackRunBetweenSteps(
      { prisma: system, jobs } as unknown as ExecutorDeps,
      { id: run.id, trigger: "user" },
      "old",
      4,
      undefined,
      undefined,
      async () => {
        settled = true;
      },
    );
    expect(handedBack).toBe(true);
    expect(settled).toBe(false);
    const queued = await read.run.findUniqueOrThrow({ where: { id: run.id } });
    expect(queued).toMatchObject({
      status: "queued",
      leaseOwner: null,
      leaseExpiresAt: null,
      leaseFence: 4,
      wakeAt: expect.any(Date),
    });
    expect(await wakes(run.id)).toHaveLength(1);
  });

  it("keeps the lease between steps when the drain cannot confirm the safe point", async () => {
    const scene = await fixture();
    const { claim } = scene;
    await save(claim, 0n, p1);
    const before = await state(scene);
    let settled = false;
    const failing = {
      cancelIn: jobs.cancelIn.bind(jobs),
      async enqueueIn() {
        throw new Error("Injected failure after the backup write");
      },
    };
    const handedBack = await handBackRunBetweenSteps(
      { prisma: system, jobs: failing } as unknown as ExecutorDeps,
      { id: claim.runId, trigger: "goal" },
      "old",
      4,
      undefined,
      undefined,
      async () => {
        settled = true;
      },
    );
    expect(handedBack).toBe(false);
    expect(settled).toBe(true);
    expect(await state(scene)).toEqual(before);
    expect(await wakes(claim.runId)).toEqual([]);
  });
});
