import { randomUUID } from "node:crypto";
import { goalJobKey } from "@rakazo/adapter-kit";
import { deferred } from "@rakazo/core/test-async";
import type { Prisma, PrismaClient } from "@rakazo/db";
import {
  asSystem,
  CheckpointLeaseLostError,
  createDb,
  createThreadEvents,
  finalizeRun,
  provisionMessagingIdentity,
  runAsSystem,
  runAsTenant,
} from "@rakazo/db";
import {
  persistPrivateGoalDraftIn,
  preparePrivateGoalDraftKeys,
  readPrivateGoalDraft,
} from "@rakazo/db/goal-private-draft";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { GraphileJobPublisher } from "../wakeups/wakeup.js";
import type { GoalTrialDeps } from "./run-attempt.js";
import { claimRunAttempt, findContinuableRun, startAttempt } from "./run-attempt.js";

const url = process.env.DATABASE_URL;
const describePostgres = process.env.VERIFY_DATABASE === "1" && url ? describe : describe.skip;

describePostgres("goal Run attempt registration (PostgreSQL)", () => {
  const address = `goal-attempt-${randomUUID()}@rakazo.test`;
  let writer: ReturnType<typeof createDb>;
  let reader: ReturnType<typeof createDb>;
  let system: PrismaClient;
  let readback: PrismaClient;
  let identity: { userId: string; spaceId: string; botId: string; threadId: string };
  let deps: GoalTrialDeps;
  const read = vi.fn(async () => ({ quoteMicros: "12345" }));
  let membershipId: string;
  const backupKeys = new Set<string>();

  beforeAll(async () => {
    writer = createDb(url!, { encryptContent: true });
    // Reads go through their own connection, never one that took part in a write.
    reader = createDb(url!, { poolMax: 1 });
    system = asSystem(writer.prisma);
    readback = asSystem(reader.prisma);
    const { userId, spaceId, botId } = await runAsSystem("goal attempt fixture", () =>
      provisionMessagingIdentity(writer.prisma, { provider: "email", address }),
    );
    const thread = await system.thread.create({
      data: { spaceId, userId, memberBotId: botId, memberUserId: userId },
    });
    const member = await system.spaceMember.findUniqueOrThrow({
      where: { spaceId_userId: { spaceId, userId } },
      select: { id: true },
    });
    identity = { userId, spaceId, botId, threadId: thread.id };
    membershipId = member.id;
    deps = {
      prisma: system,
      events: createThreadEvents(system),
      jobs: new GraphileJobPublisher(writer.pool),
      goalTrial: { spaceId, producer: 1, api: 1, worker: 1, allowedTools: ["read"], read },
    } as unknown as GoalTrialDeps;
  });

  afterAll(async () => {
    try {
      for (const key of backupKeys) await deps.jobs.cancel(key);
      if (identity) {
        await system.messagingIdentity.deleteMany({ where: { address } });
        await system.organization.deleteMany({ where: { id: identity.spaceId } });
        await system.user.deleteMany({ where: { id: identity.userId } });
      }
    } finally {
      await reader?.prisma.$disconnect();
      await reader?.pool.end();
      await writer?.prisma.$disconnect();
      await writer?.pool.end();
    }
  });

  async function runWithLease(
    overrides: Partial<
      Pick<
        Prisma.RunUncheckedCreateInput,
        "status" | "leaseOwner" | "leaseFence" | "leaseExpiresAt"
      >
    > = {},
  ) {
    const task = await system.task.create({
      data: { ...identity, prompt: "goal work", status: "running" },
    });
    return system.run.create({
      data: {
        ...identity,
        taskId: task.id,
        trigger: "goal",
        status: "leased",
        leaseOwner: "replacement",
        leaseFence: 5,
        leaseExpiresAt: new Date(Date.now() + 60_000),
        ...overrides,
      },
    });
  }

  const attempts = (runId: string) =>
    readback.attempt.findMany({ where: { runId }, orderBy: { fence: "asc" } });

  const runRow = (runId: string) => readback.run.findUniqueOrThrow({ where: { id: runId } });

  // The database clock read as a UTC wall time, so it does not depend on a session time zone.
  const databaseNow = async () => {
    const [row] = await readback.$queryRaw<[{ now: Date }]>`
      SELECT clock_timestamp() AT TIME ZONE 'UTC' AS now
    `;
    return row.now;
  };

  const currentLease = { workerId: "replacement", fence: 5 };
  const previousLease = { workerId: "old", fence: 4 };

  const seedOldAttempt = (runId: string) =>
    system.attempt.create({ data: { runId, fence: previousLease.fence, status: "running" } });

  async function bindGoal(runId: string, policyRef = "read") {
    const { spaceId, userId, botId, threadId } = identity;
    const goal = await system.goal.create({
      data: {
        id: randomUUID(),
        spaceId,
        ownerId: userId,
        membershipId,
        botId,
        threadId,
        creationKey: runId,
        creationHash: "fixture",
        instructionRef: "fixture",
        policyRef,
        phase: "running",
      },
    });
    await system.goalBatch.create({
      data: {
        goalId: goal.id,
        batchId: "b1",
        generation: goal.generation,
        state: "open",
        runId: runId,
      },
    });
    // A real batch opens only over an event of one enabled source on a connected connection.
    const connection = await system.connection.create({
      data: {
        spaceId,
        userId,
        connectorId: "mail",
        provider: "imap",
        displayName: "Inbox",
        status: "connected",
      },
    });
    const sourceId = randomUUID();
    await system.goalSource.create({
      data: { goalId: goal.id, sourceId, bindingRef: connection.id, mode: "append" },
    });
    await system.goalInbox.create({
      data: {
        goalId: goal.id,
        seq: 1n,
        sourceId,
        epoch: 1n,
        generation: goal.generation,
        eventKey: "k1",
        kind: "change",
        payloadHash: "h1",
        state: "attached",
        batchId: "b1",
      },
    });
    backupKeys.add(
      goalJobKey({
        stage: "attempt",
        workId: runId,
        generation: goal.generation.toString(),
      }).key,
    );
    return goal;
  }

  it("seals one real C10 receipt after production claims and replays after takeover", async () => {
    const run = await runWithLease({
      status: "queued",
      leaseOwner: null,
      leaseFence: 0,
      leaseExpiresAt: null,
    });
    const goal = await bindGoal(run.id);
    const tenant = { userId: identity.userId, spaceId: identity.spaceId };
    const prepared = await preparePrivateGoalDraftKeys(writer.contentKeys, tenant.spaceId);
    const draft = {
      stepKey: "seal-first",
      draftDigest: "fixture-proof",
      content: "bounded result",
    };
    async function claim(workerId: string) {
      const candidate = await findContinuableRun(deps, () => {}, run.id);
      if (!candidate) throw new Error("Expected a runnable goal");
      const result = await claimRunAttempt(deps, candidate, workerId);
      if (!result || result.setupFailure) throw new Error("Expected a goal attempt");
      return {
        goalId: goal.id,
        batchId: "b1",
        runId: run.id,
        attemptId: result.attempt.id,
        generation: goal.generation,
        grantEpoch: goal.grantEpoch,
        holder: workerId,
        fence: result.fence,
      };
    }
    const write = (lease: Awaited<ReturnType<typeof claim>>) =>
      runAsTenant(tenant, () =>
        writer.prisma.$transaction((tx) =>
          persistPrivateGoalDraftIn(tx, lease, 0n, draft, prepared),
        ),
      );
    const old = await claim("first-draft-worker");
    const first = await write(old);
    await system.run.update({ where: { id: run.id }, data: { leaseExpiresAt: new Date(0) } });
    const next = await claim("second-draft-worker");
    expect(next.fence).toBe(old.fence + 1);
    await expect(write(old)).rejects.toBeInstanceOf(CheckpointLeaseLostError);
    await expect(write(next)).resolves.toEqual(first);
    expect(await readback.goalPrivateDraft.count({ where: { goalId: goal.id } })).toBe(1);
    expect(await readback.goalCheckpoint.count({ where: { goalId: goal.id } })).toBe(1);
    await expect(
      runAsTenant(tenant, () =>
        readPrivateGoalDraft(reader.prisma, reader.contentKeys, tenant, {
          goalId: goal.id,
          ref: first.receipt.artifactRef,
        }),
      ),
    ).resolves.toBe(draft.content);
  });

  it("recovers a leased goal Run through the executor entry and rejects a late completion", async () => {
    const run = await runWithLease({
      leaseOwner: previousLease.workerId,
      leaseFence: previousLease.fence,
      leaseExpiresAt: new Date(0),
    });
    const old = await seedOldAttempt(run.id);
    await bindGoal(run.id);
    const continuable = await findContinuableRun(deps, () => {}, run.id);
    expect(continuable).toBeDefined();

    const claim = await claimRunAttempt(deps, continuable!, currentLease.workerId);
    expect(claim).toMatchObject({ runId: run.id, fence: 5 });
    const recovered = await runRow(run.id);
    expect(recovered).toMatchObject({
      id: run.id,
      taskId: run.taskId,
      status: "running",
      leaseOwner: currentLease.workerId,
      leaseFence: 5,
    });
    expect(await readback.run.count({ where: { taskId: run.taskId } })).toBe(1);
    const registered = await attempts(run.id);
    expect(registered).toMatchObject([
      { id: old.id, fence: 4, status: "interrupted", finishedAt: expect.any(Date) },
      { id: claim?.attempt.id, fence: 5, status: "running", finishedAt: null },
    ]);

    // A late completion cannot replace the current lease or finish a different attempt.
    // The Run still owns its open goal batch, so a completion carries its step's receipt: the
    // finish inside the completion is what refuses a lease the Run no longer holds.
    const completion = {
      ...identity,
      runId: run.id,
      taskId: run.taskId,
      attemptId: claim!.attempt.id,
      leaseOwner: currentLease.workerId,
      leaseFence: currentLease.fence,
      outcome: "completed" as const,
      blocks: [],
    };
    const attested = {
      ...completion,
      goalReceipt: { stepKey: "read:1", artifactRef: "artifact:goal-attempt", digest: "digest-1" },
    };
    const taskBefore = await readback.task.findUniqueOrThrow({ where: { id: run.taskId } });
    const expectUntouched = async () => {
      // Read on the connection that wrote none of it.
      expect(await runRow(run.id)).toEqual(recovered);
      expect(await attempts(run.id)).toEqual(registered);
      expect(await readback.task.findUniqueOrThrow({ where: { id: run.taskId } })).toEqual(
        taskBefore,
      );
    };
    const oldLease = {
      attemptId: old.id,
      leaseOwner: previousLease.workerId,
      leaseFence: previousLease.fence,
    };
    await expect(finalizeRun(system, { ...completion, ...oldLease })).resolves.toBe(false);
    await expectUntouched();
    await expect(
      finalizeRun(system, { ...completion, leaseOwner: previousLease.workerId }),
    ).resolves.toBe(false);
    await expectUntouched();
    await expect(finalizeRun(system, { ...attested, ...oldLease })).rejects.toBeInstanceOf(
      CheckpointLeaseLostError,
    );
    await expectUntouched();
    await expect(
      finalizeRun(system, { ...attested, leaseOwner: previousLease.workerId }),
    ).rejects.toBeInstanceOf(CheckpointLeaseLostError);
    await expectUntouched();
    await expect(finalizeRun(system, { ...attested, attemptId: old.id })).rejects.toThrow(
      "Active run attempt was not available to finalize",
    );
    await expectUntouched();

    expect(await finalizeRun(system, attested)).toBeTruthy();
    expect(await readback.goalBatch.findUnique({ where: { runId: run.id } })).toMatchObject({
      state: "closed",
    });
    const ended = await runRow(run.id);
    expect(ended).toMatchObject({
      status: "completed",
      completedAt: expect.any(Date),
      leaseOwner: null,
      leaseExpiresAt: null,
      startedAt: recovered.startedAt,
    });
    const endedAttempts = await attempts(run.id);
    expect(endedAttempts).toEqual([
      registered[0],
      { ...registered[1], status: "completed", finishedAt: expect.any(Date) },
    ]);

    // A worker still holding the earlier snapshot cannot take the finished Run over.
    expect(await findContinuableRun(deps, () => {}, run.id)).toBeUndefined();
    expect(await claimRunAttempt(deps, continuable!, "late-worker")).toBeUndefined();
    expect(await startAttempt(system, run.id, currentLease)).toBeUndefined();
    expect(await runRow(run.id)).toEqual(ended);
    expect(await attempts(run.id)).toEqual(endedAttempts);
  });

  it.each([false, true])(
    "refuses an expired claim after setup (setup failure: %s)",
    async (failed) => {
      const run = await runWithLease({
        status: "queued",
        leaseOwner: null,
        leaseFence: 0,
        leaseExpiresAt: null,
      });
      await bindGoal(run.id);
      const continuable = await findContinuableRun(deps, () => {}, run.id);
      expect(continuable).toBeDefined();

      let expired: Awaited<ReturnType<typeof runRow>> | undefined;
      const setup = {
        ...deps,
        events: {
          ...deps.events,
          publishSpaceChange: async () => {
            expired = await system.run.update({
              where: { id: run.id },
              data: { leaseExpiresAt: new Date(0) },
            });
            if (failed) throw new Error("setup failure");
          },
        },
      };
      expect(await claimRunAttempt(setup, continuable!, currentLease.workerId)).toBeUndefined();
      // The refused registration changes nothing: not the lease, not the first start.
      expect(expired).toMatchObject({
        status: "running",
        leaseFence: 1,
        leaseOwner: currentLease.workerId,
        leaseExpiresAt: new Date(0),
        startedAt: null,
      });
      expect(await attempts(run.id)).toEqual([]);
      expect(await runRow(run.id)).toEqual(expired);
    },
  );

  it("records a failed setup under a live lease without starting the Run, then starts it once", async () => {
    const run = await runWithLease({
      status: "queued",
      leaseOwner: null,
      leaseFence: 0,
      leaseExpiresAt: null,
    });
    await bindGoal(run.id);
    const continuable = await findContinuableRun(deps, () => {}, run.id);
    const error = new Error("setup failure");
    const setup = {
      ...deps,
      events: {
        ...deps.events,
        publishSpaceChange: async () => {
          throw error;
        },
      },
    };

    const failed = await claimRunAttempt(setup, continuable!, currentLease.workerId);

    expect(failed?.setupFailure?.error).toBe(error);
    const recorded = await attempts(run.id);
    expect(recorded).toEqual([
      {
        id: failed?.attempt.id,
        runId: run.id,
        fence: 1,
        status: "running",
        error: null,
        startedAt: expect.any(Date),
        finishedAt: null,
      },
    ]);
    // The failed setup opened an attempt for its record; the Run has not started yet.
    expect(await runRow(run.id)).toEqual({
      ...run,
      status: "running",
      leaseOwner: currentLease.workerId,
      leaseFence: 1,
      leaseExpiresAt: expect.any(Date),
      updatedAt: expect.any(Date),
    });

    // The retry puts the Run back in the queue; the next claim is the start that really begins.
    await system.run.update({
      where: { id: run.id },
      data: { status: "queued", leaseOwner: null, leaseExpiresAt: null },
    });
    const again = await findContinuableRun(deps, () => {}, run.id);
    const before = await databaseNow();
    const started = await claimRunAttempt(deps, again!, "second-worker");
    const after = await databaseNow();

    expect(started?.fence).toBe(2);
    const resumed = await runRow(run.id);
    expect(resumed).toMatchObject({
      status: "running",
      leaseOwner: "second-worker",
      leaseFence: 2,
    });
    expect(resumed.startedAt!.getTime()).toBeGreaterThanOrEqual(before.getTime() - 1);
    expect(resumed.startedAt!.getTime()).toBeLessThanOrEqual(after.getTime() + 1);
    const listed = await attempts(run.id);
    expect(listed).toMatchObject([
      { ...recorded[0], status: "interrupted", finishedAt: expect.any(Date) },
      {
        id: started?.attempt.id,
        runId: run.id,
        fence: 2,
        status: "running",
        error: null,
        startedAt: resumed.startedAt,
        finishedAt: null,
      },
    ]);
    // The claim that fences an expired lease out retires the old attempt at its own database
    // time, which is not later than the start the registration records for the Run.
    expect(listed[0]!.finishedAt!.getTime()).toBeGreaterThanOrEqual(before.getTime() - 1);
    expect(listed[0]!.finishedAt!.getTime()).toBeLessThanOrEqual(resumed.startedAt!.getTime());
  });

  it("keeps the private reader scoped and never falls back from a refused trial", async () => {
    const run = await runWithLease({ leaseExpiresAt: new Date(0) });
    await bindGoal(run.id);
    const { goalTrial, ...withoutTrial } = deps;
    const readOnlyGoal = {
      spaceId: identity.spaceId,
      select: vi.fn(async () => null),
      settle: vi.fn(async () => {}),
    };
    const legacy = { ...withoutTrial, readOnlyGoal };
    const lookup = (config: GoalTrialDeps) => findContinuableRun(config, () => {}, run.id);
    await expect(lookup(legacy)).resolves.toMatchObject({ id: run.id });
    await expect(
      lookup({ ...legacy, readOnlyGoal: { ...readOnlyGoal, spaceId: randomUUID() } }),
    ).resolves.toBeUndefined();
    await expect(
      lookup({ ...legacy, goalTrial: { ...goalTrial!, worker: 0 } }),
    ).resolves.toBeUndefined();
    await expect(
      lookup({ ...legacy, goalClaim: { runId: run.id, batchId: "other", generation: "1" } }),
    ).resolves.toBeUndefined();
    await system.goalSource.updateMany({
      where: { goal: { batches: { some: { runId: run.id } } } },
      data: { enabled: false },
    });
    await expect(lookup(legacy)).resolves.toBeUndefined();
    expect(readOnlyGoal.select).not.toHaveBeenCalled();
    expect(readOnlyGoal.settle).not.toHaveBeenCalled();
    expect(await runRow(run.id)).toEqual(run);
    expect(await attempts(run.id)).toEqual([]);
  });

  it.each([
    { reason: "missing trial" },
    { reason: "different space", trialOverrides: { spaceId: randomUUID() } },
    { reason: "old worker", trialOverrides: { worker: 0 } },
    { reason: "extra tool", trialOverrides: { allowedTools: ["read", "write"] } },
    { reason: "different policy", trialOverrides: {}, policyRef: "fixture" },
  ])("does not claim an expired goal Run with $reason", async ({ trialOverrides, policyRef }) => {
    const run = await runWithLease({
      leaseOwner: previousLease.workerId,
      leaseFence: previousLease.fence,
      leaseExpiresAt: new Date(0),
    });
    await seedOldAttempt(run.id);
    await bindGoal(run.id, policyRef);
    const before = await runRow(run.id);
    const attemptsBefore = await attempts(run.id);
    const readCallsBefore = read.mock.calls.length;
    const { goalTrial, ...withoutTrial } = deps;
    const candidateDeps = trialOverrides
      ? { ...withoutTrial, goalTrial: { ...goalTrial!, ...trialOverrides } }
      : withoutTrial;

    expect(await findContinuableRun(candidateDeps, () => {}, run.id)).toBeUndefined();
    expect(await runRow(run.id)).toEqual(before);
    expect(await attempts(run.id)).toEqual(attemptsBefore);
    expect(read).toHaveBeenCalledTimes(readCallsBefore);
  });

  it("interrupts older attempts when registering a committed, current lease", async () => {
    const run = await runWithLease();
    const old = await seedOldAttempt(run.id);

    const current = await startAttempt(system, run.id, currentLease);

    expect(await attempts(run.id)).toMatchObject([
      { id: old.id, fence: 4, status: "interrupted", finishedAt: expect.any(Date) },
      { id: current?.id, runId: run.id, fence: 5, status: "running" },
    ]);
    expect(await runRow(run.id)).toMatchObject({
      status: "running",
      leaseFence: 5,
      startedAt: current?.startedAt,
    });
  });

  it("keeps finished attempts, the first start and the lease when it resumes a Run", async () => {
    const run = await runWithLease();
    const startedAt = new Date(1_000);
    await system.run.update({
      where: { id: run.id },
      data: { startedAt, computerUseStartedAt: new Date(2_000) },
    });
    const finished = await system.attempt.create({
      data: {
        runId: run.id,
        fence: 3,
        status: "completed",
        startedAt,
        finishedAt: new Date(2_000),
      },
    });
    const old = await seedOldAttempt(run.id);

    const next = await startAttempt(system, run.id, currentLease);

    expect(next).toMatchObject({ runId: run.id, fence: 5, status: "running", finishedAt: null });
    expect(await attempts(run.id)).toEqual([
      finished,
      { ...old, status: "interrupted", finishedAt: next?.startedAt },
      next,
    ]);
    // Only the still-running older attempt is interrupted. The first start stays, the
    // computer-use clock of the earlier attempt is cleared, and the lease is neither moved
    // nor extended.
    expect(await runRow(run.id)).toEqual({
      ...run,
      status: "running",
      startedAt,
      updatedAt: expect.any(Date),
    });
  });

  it("returns the same running attempt to every call under one lease, and nothing once it ended", async () => {
    const run = await runWithLease();
    const old = await seedOldAttempt(run.id);
    const contender = createDb(url!, { poolMax: 1 });
    try {
      const [first, second] = await Promise.all([
        startAttempt(system, run.id, currentLease),
        startAttempt(asSystem(contender.prisma), run.id, currentLease),
      ]);
      const rows = await attempts(run.id);

      // Whichever call took the lock second found the row the first one committed.
      expect([first?.id, second?.id]).toEqual([rows[1]?.id, rows[1]?.id]);
      expect(rows).toEqual([
        { ...old, status: "interrupted", finishedAt: rows[1]?.startedAt },
        rows[1],
      ]);
      const registered = await runRow(run.id);
      expect(await startAttempt(system, run.id, currentLease)).toEqual(rows[1]);
      // The record of a failed setup finds the same row and leaves it as it is.
      expect(await startAttempt(system, run.id, { ...currentLease, started: false })).toEqual(
        rows[1],
      );
      expect(await attempts(run.id)).toEqual(rows);
      expect(await runRow(run.id)).toEqual(registered);

      // An attempt that already ended under this lease does not start again.
      const ended = await system.attempt.update({
        where: { id: rows[1]!.id },
        data: { status: "interrupted", finishedAt: new Date() },
      });
      expect(await startAttempt(system, run.id, currentLease)).toBeUndefined();
      expect(await attempts(run.id)).toEqual([rows[0], ended]);
      expect(await runRow(run.id)).toEqual(registered);
    } finally {
      await contender.prisma.$disconnect();
      await contender.pool.end();
    }
  });

  it("writes the registration times in UTC whatever the session time zone is", async () => {
    const zoneUrl = new URL(url!);
    zoneUrl.searchParams.set("options", "-c TimeZone=Asia/Shanghai");
    const zoneDb = createDb(zoneUrl.href, { poolMax: 1 });
    try {
      const zone = asSystem(zoneDb.prisma);
      const [session] = await zone.$queryRaw<[{ zone: string }]>`
        SELECT current_setting('TimeZone') AS zone
      `;
      expect(session.zone).toBe("Asia/Shanghai");
      const run = await runWithLease();
      const old = await seedOldAttempt(run.id);

      const before = await databaseNow();
      const current = await startAttempt(zone, run.id, currentLease);
      const after = await databaseNow();

      const stored = await runRow(run.id);
      const rows = await attempts(run.id);
      const written = [
        current?.startedAt,
        stored.startedAt,
        rows.find((row) => row.id === old.id)?.finishedAt,
        rows.find((row) => row.fence === currentLease.fence)?.startedAt,
      ];
      expect(written).toHaveLength(4);
      for (const time of written) {
        expect(time).toBeInstanceOf(Date);
        expect(time!.getTime()).toBeGreaterThanOrEqual(before.getTime() - 1);
        expect(time!.getTime()).toBeLessThanOrEqual(after.getTime() + 1);
      }
    } finally {
      await zoneDb.prisma.$disconnect();
      await zoneDb.pool.end();
    }
  });

  it("rejects a completed Run, a stale fence and a mismatched owner", async () => {
    const completed = await runWithLease({ status: "completed" });
    const run = await runWithLease();
    const old = await seedOldAttempt(run.id);

    expect(await startAttempt(system, completed.id, currentLease)).toBeUndefined();
    expect(
      await startAttempt(system, run.id, { ...currentLease, fence: previousLease.fence }),
    ).toBeUndefined();
    expect(
      await startAttempt(system, run.id, { ...currentLease, workerId: previousLease.workerId }),
    ).toBeUndefined();
    expect(await attempts(completed.id)).toEqual([]);
    expect(await runRow(completed.id)).toEqual(completed);
    expect(await attempts(run.id)).toEqual([old]);
    expect(await runRow(run.id)).toEqual(run);
  });

  it("leaves no trace when the attempt cannot be inserted inside the registration", async () => {
    const run = await runWithLease();
    const old = await seedOldAttempt(run.id);
    // Only the owner may add a trigger, and only this Run's new attempt trips it.
    const owner = createDb(process.env.DATABASE_MIGRATION_URL!, { poolMax: 1 });
    try {
      await owner.prisma.$executeRawUnsafe(`
        CREATE FUNCTION goal_attempt_probe() RETURNS trigger AS $$
        BEGIN
          RAISE EXCEPTION 'the attempt insert is refused';
        END $$ LANGUAGE plpgsql
      `);
      // A utility statement takes no bound parameters, so the keys are written in as literals.
      await owner.prisma.$executeRawUnsafe(
        `CREATE TRIGGER goal_attempt_probe BEFORE INSERT ON attempts FOR EACH ROW
         WHEN (NEW."runId" = '${run.id}' AND NEW."fence" = ${currentLease.fence})
         EXECUTE FUNCTION goal_attempt_probe()`,
      );

      await expect(startAttempt(system, run.id, currentLease)).rejects.toThrow(
        "the attempt insert is refused",
      );

      // The interrupted older attempt and the started Run rolled back with it.
      expect(await attempts(run.id)).toEqual([old]);
      expect(await runRow(run.id)).toEqual(run);
    } finally {
      await owner.prisma.$executeRawUnsafe("DROP TRIGGER IF EXISTS goal_attempt_probe ON attempts");
      await owner.prisma.$executeRawUnsafe("DROP FUNCTION IF EXISTS goal_attempt_probe()");
      await owner.prisma.$disconnect();
      await owner.pool.end();
    }
  });

  it("checks the database clock after waiting for the Run lock", async () => {
    const run = await runWithLease();
    const old = await seedOldAttempt(run.id);
    const locked = deferred<void>();
    let expired: Date | undefined;
    const holder = system.$transaction(
      async (tx) => {
        const [lock] = await tx.$queryRaw<[{ pid: number }]>`
          SELECT pg_backend_pid() AS pid FROM runs WHERE id = ${run.id} FOR NO KEY UPDATE
        `;
        const live = async () => {
          const [row] = await tx.$queryRaw<[{ live: boolean }]>`
            SELECT "leaseExpiresAt" > (clock_timestamp() AT TIME ZONE 'UTC') AS live
            FROM runs WHERE id = ${run.id}
          `;
          return row.live;
        };
        locked.resolve();
        // The registration is blocked on this row now. The lease runs out while it waits.
        await vi.waitFor(
          async () => {
            const [row] = await tx.$queryRaw<[{ waiting: boolean }]>`
            SELECT EXISTS (SELECT 1 FROM pg_stat_activity
                           WHERE ${lock.pid} = ANY(pg_blocking_pids(pid))) AS waiting
          `;
            expect(row.waiting).toBe(true);
          },
          { timeout: 10_000, interval: 20 },
        );
        expect(await live()).toBe(true);
        const [held] = await tx.$queryRaw<[{ leaseExpiresAt: Date }]>`
          UPDATE runs SET "leaseExpiresAt" = (clock_timestamp() AT TIME ZONE 'UTC') + INTERVAL '20 milliseconds'
          WHERE id = ${run.id}
          RETURNING "leaseExpiresAt"
        `;
        expired = held.leaseExpiresAt;
        await vi.waitFor(async () => expect(await live()).toBe(false), {
          timeout: 4_000,
          interval: 10,
        });
      },
      { timeout: 30_000 },
    );
    await Promise.race([locked.promise, holder]);

    // Both sides settle before anything is judged, so one failing cannot leave the other waiting.
    const [released, registered] = await Promise.allSettled([
      holder,
      startAttempt(system, run.id, currentLease),
    ]);

    expect(released.status).toBe("fulfilled");
    expect(registered.status).toBe("fulfilled");
    if (registered.status === "fulfilled") expect(registered.value).toBeUndefined();
    expect(await attempts(run.id)).toEqual([old]);
    // The refused registration leaves the Run exactly as the lock holder made it.
    expect(await runRow(run.id)).toEqual({ ...run, leaseExpiresAt: expired });
  });
});
