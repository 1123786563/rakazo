import { randomUUID } from "node:crypto";
import { ClientError } from "@rakazo/core";
import { deferred } from "@rakazo/core/test-async";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import type { Prisma, PrismaClient } from "../database/client.js";
import { createDb } from "../database/client.js";
import { asSystem, runAsSystemInTransaction, runAsTenant } from "../database/row-security.js";
import { IsolationError } from "../database/scope.js";
import type { FinalizeRunInput } from "../threads/events.js";
import {
  appendEventInTransaction,
  finalizeGoalRun,
  finalizeRun as finalizeThreadRun,
} from "../threads/events.js";
import { RunHistoryWriteError } from "../threads/messages.js";
import type { StepReceipt } from "./checkpoint.js";
import {
  CheckpointConflictError,
  CheckpointLeaseLostError,
  checkpointIn,
  InvalidCheckpointError,
  InvalidReceiptError,
  StaleCheckpointError,
} from "./checkpoint.js";
import type { ClosedBatch, FinishFence } from "./finish.js";
import { finalizeRun } from "./finish.js";
import { recordDecisionIn } from "./journal.js";
import type { OpenBatch } from "./open-batch.js";
import { openBatchIn } from "./open-batch.js";
import { receiveIn } from "./receive.js";

// Needs DATABASE_URL as the runtime login and DATABASE_MIGRATION_URL as the table owner,
// as `pnpm test:integration` provides after `pnpm db:migrate`.
const runtimeUrl = process.env.DATABASE_URL;
const migrationUrl = process.env.DATABASE_MIGRATION_URL;
const describePostgres =
  process.env.VERIFY_DATABASE && runtimeUrl && migrationUrl && runtimeUrl !== migrationUrl
    ? describe
    : describe.skip;

type RunOverrides = {
  status?: string;
  leaseOwner?: string | null;
  leaseFence?: number;
  leaseExpiresAt?: Date | null;
};

type Staged = { goalId: string; batch: OpenBatch; attemptId: string };

describePostgres("finalizeRun closing a batch (PostgreSQL)", () => {
  const suffix = randomUUID();
  const organization = `goal-finish-org-${suffix}`;
  const space = `goal-finish-space-${suffix}`;
  let runtime: ReturnType<typeof createDb>;
  let owner: ReturnType<typeof createDb>;
  let system: PrismaClient;
  let inspect: PrismaClient;
  let userId = "";
  let membershipId = "";
  let botId = "";
  let threadId = "";
  let connectionId = "";

  const goalIdOf = (name: string) => `goal-finish-goal-${name}-${suffix}`;
  const liveLease = () => new Date(Date.now() + 300_000);
  const receiptOf = (stepKey: string, artifactRef: string, digest: string): StepReceipt => ({
    stepKey,
    artifactRef,
    digest,
  });

  const addGoal = async (name: string, generation = 1n) => {
    const id = goalIdOf(name);
    await system.goal.create({
      data: {
        id,
        spaceId: space,
        ownerId: userId,
        membershipId,
        botId,
        threadId,
        creationKey: `k-${id}`,
        creationHash: `hash-${id}`,
        instructionRef: `instruction-${id}`,
        policyRef: `policy-${id}`,
        generation,
      },
    });
    return id;
  };

  const addSource = (goalId: string) =>
    system.goalSource.create({
      data: {
        goalId,
        sourceId: "feed",
        bindingRef: connectionId,
        routineId: null,
        mode: "append",
        epoch: 1n,
        enabled: true,
      },
    });

  const deliver = (goalId: string, eventKey: string) =>
    system.$transaction((tx) =>
      receiveIn(
        tx,
        { goalId, sourceId: "feed", epoch: "1" },
        {
          goalId,
          sourceId: "feed",
          sourceEpoch: "1",
          eventKey,
          kind: "change",
          receivedAt: "2026-01-15T09:00:00.000Z",
          payloadRef: `ref-${eventKey}`,
          payloadHash: `h-${eventKey}`,
          stream: { mode: "append" },
        },
      ),
    );
  const delivered = async (goalId: string, eventKey: string) => {
    const result = await deliver(goalId, eventKey);
    if (result.code !== "accepted") {
      throw new Error(`expected ${eventKey} to be accepted, got ${result.code}`);
    }
    return result.seq;
  };

  const openedBatch = async (goalId: string, generation = 1n) => {
    const result = await system.$transaction((tx) => openBatchIn(tx, goalId, String(generation)));
    if (result.code !== "batch") {
      throw new Error(`expected a batch, the goal answered ${result.reason}`);
    }
    return result;
  };

  // A goal with one real open batch of e1 and e2, claimed by w1 at fence 4, and e3 arrived later.
  const stage = async (
    name: string,
    options: { claim?: RunOverrides; generation?: bigint } = {},
  ): Promise<Staged> => {
    const goalId = await addGoal(name, options.generation);
    await addSource(goalId);
    for (const key of ["e1", "e2"]) await delivered(goalId, key);
    const batch = await openedBatch(goalId, options.generation);
    await system.run.update({
      where: { id: batch.runId },
      data: {
        status: "running",
        leaseOwner: "w1",
        leaseFence: 4,
        leaseExpiresAt: liveLease(),
        ...options.claim,
      },
    });
    await system.goal.update({ where: { id: goalId }, data: { phase: "running" } });
    const attempt = await system.attempt.create({
      data: { runId: batch.runId, fence: options.claim?.leaseFence ?? 4, status: "running" },
      select: { id: true },
    });
    await delivered(goalId, "e3");
    return { goalId, batch, attemptId: attempt.id };
  };

  const fenceOf = (
    goalId: string,
    batch: OpenBatch,
    overrides: Partial<FinishFence> = {},
  ): FinishFence => ({
    goalId,
    batchId: batch.batchId,
    runId: batch.runId,
    holder: "w1",
    leaseFence: 4,
    ...overrides,
  });

  const finalize = (fence: FinishFence, receipt: StepReceipt) =>
    system.$transaction((tx) => finalizeRun(tx, fence, receipt));

  // The caller's own terminal transaction around a finish: the Run, Attempt and Task end and
  // run.completed is appended to the thread, as events.ts writes them.
  const finishWithTerminalWrites = async (
    tx: Prisma.TransactionClient,
    { goalId, batch, attemptId }: Staged,
    receipt: StepReceipt,
  ) => {
    const fence = fenceOf(goalId, batch);
    const closed = await finalizeRun(tx, fence, receipt);
    const run = await tx.run.updateMany({
      where: {
        id: fence.runId,
        status: "running",
        leaseOwner: fence.holder,
        leaseFence: fence.leaseFence,
      },
      data: { status: "completed", leaseOwner: null, leaseExpiresAt: null },
    });
    expect(run.count).toBe(1);
    const attempt = await tx.attempt.updateMany({
      where: { id: attemptId, runId: fence.runId, fence: fence.leaseFence, status: "running" },
      data: { status: "completed", finishedAt: new Date() },
    });
    expect(attempt.count).toBe(1);
    const task = await tx.task.updateMany({
      where: { id: batch.taskId, status: "queued" },
      data: { status: "completed" },
    });
    expect(task.count).toBe(1);
    const event = await appendEventInTransaction(tx, {
      spaceId: space,
      threadId,
      botId,
      type: "run.completed",
      runId: fence.runId,
      payload: {},
    });
    return { closed, event };
  };

  // Read committed state through the table owner's separate pool.
  const storedCheckpoints = (goalId: string) =>
    inspect.goalCheckpoint.findMany({
      where: { goalId },
      orderBy: { version: "asc" },
    });
  const goalState = (goalId: string) =>
    inspect.goal.findUniqueOrThrow({
      where: { id: goalId },
      select: { phase: true, checkpointVersion: true, generation: true, resultVersion: true },
    });
  const batchState = (goalId: string, batchId: string) =>
    inspect.goalBatch.findUniqueOrThrow({
      where: { goalId_batchId: { goalId, batchId } },
      select: { state: true, generation: true, runId: true },
    });
  const inboxState = (goalId: string) =>
    inspect.goalInbox.findMany({
      where: { goalId },
      orderBy: { seq: "asc" },
      select: { seq: true, state: true, batchId: true },
    });
  const taskState = (taskId: string) =>
    inspect.task.findUniqueOrThrow({
      where: { id: taskId },
      select: { status: true, prompt: true },
    });
  const runState = (runId: string) =>
    inspect.run.findUniqueOrThrow({
      where: { id: runId },
      select: {
        status: true,
        leaseOwner: true,
        leaseFence: true,
        leaseExpiresAt: true,
        taskId: true,
      },
    });
  const attemptState = (attemptId: string) =>
    inspect.attempt.findUniqueOrThrow({
      where: { id: attemptId },
      select: { status: true, fence: true, finishedAt: true },
    });
  const completedEvents = (runId: string) =>
    inspect.event.findMany({
      where: { threadId, runId, type: "run.completed" },
      select: { spaceId: true, threadId: true, botId: true, runId: true },
    });

  // Nothing a refused finish wrote: no checkpoint or version, the batch as left, the batch's
  // events still attached, the later arrival still ready, the task queued and no finish event.
  const expectUntouched = async (
    staged: Staged,
    expected: {
      batchState?: string;
      runStatus?: string;
      taskStatus?: string;
      generation?: bigint;
      phase?: string;
    } = {},
  ) => {
    expect(await storedCheckpoints(staged.goalId)).toEqual([]);
    expect(await goalState(staged.goalId)).toEqual({
      phase: expected.phase ?? "running",
      resultVersion: 0n,
      checkpointVersion: 0n,
      generation: expected.generation ?? 1n,
    });
    expect(await batchState(staged.goalId, staged.batch.batchId)).toMatchObject({
      state: expected.batchState ?? "open",
    });
    expect(await inboxState(staged.goalId)).toEqual([
      { seq: 1n, state: "attached", batchId: staged.batch.batchId },
      { seq: 2n, state: "attached", batchId: staged.batch.batchId },
      { seq: 3n, state: "ready", batchId: null },
    ]);
    expect((await taskState(staged.batch.taskId)).status).toBe(expected.taskStatus ?? "queued");
    expect((await runState(staged.batch.runId)).status).toBe(expected.runStatus ?? "running");
    expect(await completedEvents(staged.batch.runId)).toEqual([]);
  };

  const expectRefusal = async (
    call: Promise<unknown>,
    type: new (...args: never[]) => Error,
    kind: string,
    code: string,
    label = type.name,
  ) => {
    const error = await call.then(
      () => {
        throw new Error(`Expected refusal: ${label}`);
      },
      (e: unknown) => e,
    );
    expect(error, label).toBeInstanceOf(type);
    expect(error, label).toMatchObject({ kind, code });
  };

  const transactionOptions = { maxWait: 10_000, timeout: 25_000 };
  // The holder commits only once PostgreSQL shows this exact finisher waiting for its lock.
  const contend = async <T>(
    hold: (tx: Prisma.TransactionClient) => Promise<T>,
    fence: FinishFence,
    receipt: StepReceipt,
    whileBlocked?: (tx: Prisma.TransactionClient) => Promise<void>,
  ) => {
    const waiting = deferred<number>();
    let rival: Promise<PromiseSettledResult<ClosedBatch>> | undefined;
    const first = await system.$transaction(async (tx) => {
      const result = await hold(tx);
      const second = inspect.$transaction(async (other) => {
        await other.$executeRaw`SET LOCAL lock_timeout = '15s'`;
        await other.$executeRaw`SET LOCAL statement_timeout = '20s'`;
        const [backend] = await other.$queryRaw<[{ pid: number }]>`SELECT pg_backend_pid() AS pid`;
        waiting.resolve(backend.pid);
        return finalizeRun(other, fence, receipt);
      }, transactionOptions);
      rival = second.then(
        (value) => ({ status: "fulfilled" as const, value }),
        (reason: unknown) => {
          waiting.reject(reason);
          return { status: "rejected" as const, reason };
        },
      );
      const pid = await waiting.promise;
      await vi.waitFor(
        async () => {
          const [blocked] = await tx.$queryRaw<[{ waiting: boolean }]>`
          SELECT pg_backend_pid() = ANY(pg_blocking_pids(${pid}::int)) AS waiting`;
          expect(blocked.waiting).toBe(true);
        },
        { timeout: 10_000, interval: 50 },
      );
      await whileBlocked?.(tx);
      return result;
    }, transactionOptions);
    if (!rival) throw new Error("The second transaction never started");
    const outcome = await rival;
    return { first, outcome };
  };

  const expectClosed = async ({ goalId, batch }: Staged, closed: ClosedBatch, version = 1n) => {
    expect(closed).toEqual({
      goalId,
      batchId: batch.batchId,
      runId: batch.runId,
      state: "closed",
      checkpointVersion: version,
      applied: [1n, 2n],
      resultVersion: 1n,
    });
    await expectPublished({ goalId, batch }, version);
  };

  const expectPublished = async (
    { goalId, batch }: Pick<Staged, "goalId" | "batch">,
    version = 1n,
  ) => {
    expect(await batchState(goalId, batch.batchId)).toEqual({
      state: "closed",
      generation: batch.generation,
      runId: batch.runId,
    });
    expect(await inboxState(goalId)).toEqual([
      { seq: 1n, state: "applied", batchId: batch.batchId },
      { seq: 2n, state: "applied", batchId: batch.batchId },
      { seq: 3n, state: "ready", batchId: null },
    ]);
    expect(await goalState(goalId)).toEqual({
      phase: "idle",
      resultVersion: 1n,
      checkpointVersion: version,
      generation: batch.generation,
    });
  };

  const resultReceipt = receiptOf("p1@2", "f1", "h1");
  const savedResult = ({ goalId, batch }: Pick<Staged, "goalId" | "batch">, version = 1n) => ({
    goalId,
    version,
    generation: batch.generation,
    batchId: batch.batchId,
    stepKey: "p1@2",
    schemaVersion: 1,
    progress: { artifactRef: "f1", digest: "h1" },
    createdAt: expect.any(Date),
  });

  beforeAll(async () => {
    runtime = createDb(runtimeUrl!);
    owner = createDb(migrationUrl!);
    system = asSystem(runtime.prisma);
    inspect = asSystem(owner.prisma, "test readback");
    userId = `goal-finish-user-${suffix}`;
    await system.organization.create({
      data: {
        id: organization,
        name: "Goal finish",
        slug: organization,
        createdAt: new Date(),
      },
    });
    await system.space.create({
      data: { id: space, organizationId: organization, name: "Goal finish" },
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
        createdAt: new Date(),
      },
    });
    const membership = await system.spaceMember.create({
      data: {
        id: randomUUID(),
        organizationId: organization,
        spaceId: space,
        userId,
        role: "owner",
        createdAt: new Date(),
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
      })
    ).id;
    connectionId = (
      await system.connection.create({
        data: {
          spaceId: space,
          userId,
          connectorId: "mail",
          provider: "imap",
          displayName: "Feed",
          status: "connected",
        },
        select: { id: true },
      })
    ).id;
  });

  afterAll(async () => {
    if (!system) return;
    try {
      await system.goal.deleteMany({ where: { spaceId: space } });
      await system.organization.deleteMany({ where: { id: organization } });
      await system.user.deleteMany({ where: { id: userId } });
    } finally {
      await runtime.prisma.$disconnect();
      await runtime.pool.end();
      await owner.prisma.$disconnect();
      await owner.pool.end();
    }
  });

  describe("finalizing through thread history", () => {
    const inputFor = ({ batch, attemptId }: Staged) =>
      ({
        spaceId: space,
        threadId,
        botId,
        runId: batch.runId,
        taskId: batch.taskId,
        attemptId,
        leaseOwner: "w1",
        leaseFence: 4,
        outcome: "completed",
        blocks: [],
      }) satisfies FinalizeRunInput;

    const finishThread = (input: FinalizeRunInput) =>
      runAsTenant({ spaceId: space, userId }, () => finalizeThreadRun(runtime.prisma, input));

    const stageThread = async (name: string) => {
      const staged = await stage(name);
      await system.task.update({ where: { id: staged.batch.taskId }, data: { status: "running" } });
      return staged;
    };

    const terminalEvents = (runId: string) =>
      inspect.event.findMany({
        where: { runId, type: { in: ["run.completed", "run.failed"] } },
        select: { type: true },
      });

    const expectTerminal = async (
      { runId, taskId, attemptId }: Pick<FinalizeRunInput, "runId" | "taskId" | "attemptId">,
      status: FinalizeRunInput["outcome"],
    ) => {
      expect(await inspect.run.findUniqueOrThrow({ where: { id: runId } })).toMatchObject({
        status,
        leaseOwner: null,
        leaseExpiresAt: null,
        completedAt: expect.any(Date),
      });
      expect(await attemptState(attemptId)).toMatchObject({ status, finishedAt: expect.any(Date) });
      expect(await taskState(taskId)).toMatchObject({ status });
      expect(await terminalEvents(runId)).toEqual([{ type: `run.${status}` }]);
    };

    const expectThreadUntouched = async (
      staged: Staged,
      input: Pick<FinalizeRunInput, "runId">,
      before: Awaited<ReturnType<typeof runState>>,
      phase = "running",
    ) => {
      await expectUntouched(staged, { phase, taskStatus: "running" });
      expect(await runState(staged.batch.runId)).toEqual(before);
      expect(await inspect.run.findUniqueOrThrow({ where: { id: input.runId } })).toMatchObject({
        completedAt: null,
      });
      expect(await attemptState(staged.attemptId)).toEqual({
        status: "running",
        fence: 4,
        finishedAt: null,
      });
      expect(await terminalEvents(input.runId)).toEqual([]);
    };

    const expectThreadRefusal = async (
      staged: Staged,
      input: FinalizeRunInput,
      error: new (...args: never[]) => Error,
      phase = "running",
    ) => {
      const before = await runState(staged.batch.runId);
      expect(before).toMatchObject({ status: "running", leaseOwner: expect.any(String) });
      expect(before.leaseExpiresAt).toBeInstanceOf(Date);

      await expect(finishThread(input)).rejects.toBeInstanceOf(error);
      await expectThreadUntouched(staged, input, before, phase);
    };

    it("commits the run terminal state and the claimed goal result together", async () => {
      const staged = await stageThread("t6-completed");
      const input = { ...inputFor(staged), goalReceipt: resultReceipt };
      expect(await goalState(staged.goalId)).toMatchObject({ phase: "running", resultVersion: 0n });

      expect(await finishThread(input)).not.toBe(false);

      await expectTerminal(input, "completed");
      await expectPublished(staged);
      expect(await storedCheckpoints(staged.goalId)).toEqual([savedResult(staged)]);
    });

    const unchangedFor = (staged: Staged) => ({
      goalId: staged.goalId,
      batchId: staged.batch.batchId,
      runId: staged.batch.runId,
      generation: "1",
      memberId: membershipId,
      attemptId: staged.attemptId,
      holder: "w1",
      fence: 4,
    });

    it("confirms an unchanged batch once without publishing a result", async () => {
      const staged = await stageThread("t6-unchanged");
      await system.goal.update({
        where: { id: staged.goalId },
        data: { resultVersion: { increment: 1 } },
      });
      await system.$transaction((tx) =>
        checkpointIn(tx, fenceOf(staged.goalId, staged.batch), 4, 0n, resultReceipt),
      );
      const before = await storedCheckpoints(staged.goalId);
      const onGoalClosedIn = vi.fn();
      const input = { ...inputFor(staged), goalUnchanged: unchangedFor(staged), onGoalClosedIn };

      expect(await finishThread(input)).toEqual({ continuationRunId: null });
      expect(await finishThread(input)).toBe(false);
      await expectTerminal(input, "completed");
      expect(onGoalClosedIn).toHaveBeenCalledExactlyOnceWith(expect.anything(), {
        goalId: staged.goalId,
        batchId: staged.batch.batchId,
        runId: staged.batch.runId,
        state: "closed",
        applied: [1n, 2n],
        checkpointVersion: 1n,
        resultVersion: 1n,
      });
      expect(await goalState(staged.goalId)).toMatchObject({
        phase: "idle",
        checkpointVersion: 1n,
        resultVersion: 1n,
      });
      expect(await storedCheckpoints(staged.goalId)).toEqual(before);
      expect((await batchState(staged.goalId, staged.batch.batchId)).state).toBe("closed");
      expect((await inboxState(staged.goalId)).map(({ state }) => state)).toEqual([
        "applied",
        "applied",
        "ready",
      ]);
      expect(
        await inspect.event.findMany({
          where: { runId: input.runId, type: { in: ["thread.message.created", "run.completed"] } },
          select: { type: true, payload: true },
        }),
      ).toEqual([
        { type: "run.completed", payload: expect.objectContaining({ explicitSilence: true }) },
      ]);
    });

    it.each([
      "goalId",
      "batchId",
      "runId",
      "generation",
      "memberId",
      "attemptId",
      "holder",
      "fence",
    ] as const)("rejects unchanged for a stale %s", async (key) => {
      const staged = await stageThread(`t6-unchanged-${key}`);
      const input = inputFor(staged);
      await expectThreadRefusal(
        staged,
        {
          ...input,
          goalUnchanged: { ...unchangedFor(staged), [key]: key === "fence" ? 3 : "stale" },
        },
        StaleCheckpointError,
      );
    });

    it("rejects unchanged from the old worker after the run's fence advances", async () => {
      const staged = await stageThread("t6-unchanged-taken-over");
      const input = { ...inputFor(staged), goalUnchanged: unchangedFor(staged) };
      await system.run.update({
        where: { id: input.runId },
        data: { leaseOwner: "w2", leaseFence: 5 },
      });
      await expectThreadRefusal(staged, input, CheckpointLeaseLostError);
    });

    it("keeps an unchanged batch recoverable when its transactional follow-up fails", async () => {
      const staged = await stageThread("t6-unchanged-rollback");
      await expectThreadRefusal(
        staged,
        {
          ...inputFor(staged),
          goalUnchanged: unchangedFor(staged),
          onGoalClosedIn: async () => {
            throw new Error("follow-up failed");
          },
        },
        Error,
      );
    });

    it("hands the closed batch to onGoalClosedIn inside the transaction, before the run ends", async () => {
      const staged = await stageThread("t6-on-closed");
      const seen: ClosedBatch[] = [];
      const input = {
        ...inputFor(staged),
        goalReceipt: resultReceipt,
        onGoalClosedIn: async (tx: Prisma.TransactionClient, closed: ClosedBatch) => {
          seen.push(closed);
          await runAsSystemInTransaction(tx, "read what the hook can see", async () => {
            expect(
              await tx.goal.findUniqueOrThrow({
                where: { id: staged.goalId },
                select: { phase: true, resultVersion: true },
              }),
            ).toEqual({ phase: "idle", resultVersion: 1n });
            expect(
              await tx.run.findUniqueOrThrow({
                where: { id: staged.batch.runId },
                select: { status: true, leaseOwner: true },
              }),
            ).toEqual({ status: "running", leaseOwner: "w1" });
          });
        },
      } satisfies FinalizeRunInput;

      expect(await finishThread(input)).not.toBe(false);

      expect(seen).toEqual([
        {
          goalId: staged.goalId,
          batchId: staged.batch.batchId,
          runId: staged.batch.runId,
          state: "closed",
          checkpointVersion: 1n,
          applied: [1n, 2n],
          resultVersion: 1n,
        },
      ]);
      await expectTerminal(input, "completed");
      await expectPublished(staged);
      expect(await storedCheckpoints(staged.goalId)).toEqual([savedResult(staged)]);
    });

    it("rolls the whole finish back when onGoalClosedIn throws", async () => {
      const staged = await stageThread("t6-on-closed-throws");
      const before = await runState(staged.batch.runId);
      expect(before).toMatchObject({ status: "running", leaseOwner: expect.any(String) });
      const fault = new Error("the closed batch was not accepted");
      const seen: ClosedBatch[] = [];
      const input = {
        ...inputFor(staged),
        goalReceipt: resultReceipt,
        onGoalClosedIn: async (_tx: Prisma.TransactionClient, closed: ClosedBatch) => {
          seen.push(closed);
          throw fault;
        },
      } satisfies FinalizeRunInput;

      const refused = await finishThread(input).then(
        () => undefined,
        (error: unknown) => error,
      );
      expect(refused).toBe(fault);
      expect(seen).toHaveLength(1);
      await expectThreadUntouched(staged, input, before);
    });

    it("refuses a paused Space's goal run before it waits on the thread", async () => {
      const staged = await stageThread("t6-space-paused");
      const before = await runState(staged.batch.runId);
      const input = { ...inputFor(staged), goalReceipt: resultReceipt };
      await system.space.update({ where: { id: space }, data: { pausedAt: new Date() } });
      try {
        await inspect.$transaction(async (tx) => {
          await tx.$queryRaw`SELECT id FROM threads WHERE id = ${threadId} FOR UPDATE`;
          // With the thread held, a finish that refused only after locking it would wait here.
          await expect(finishThread(input)).rejects.toBeInstanceOf(IsolationError);
        }, transactionOptions);
        await expectThreadUntouched(staged, input, before);
      } finally {
        await system.space.update({ where: { id: space }, data: { pausedAt: null } });
      }
    });

    it("takes the Space work lock before the thread lock when a goal receipt is present", async () => {
      const staged = await stageThread("t6-space-lock-first");
      const input = { ...inputFor(staged), goalReceipt: resultReceipt };
      const fault = new Error("release the holder");
      let finish:
        | Promise<{ ok: true; value: unknown } | { ok: false; reason: unknown }>
        | undefined;
      await expect(
        inspect.$transaction(async (tx) => {
          await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${space}, 0))`;
          await tx.$queryRaw`SELECT id FROM threads WHERE id = ${threadId} FOR UPDATE`;
          const [holder] = await tx.$queryRaw<[{ pid: number }]>`SELECT pg_backend_pid() AS pid`;
          const waiting = deferred<number>();
          finish = finishThread(input).then(
            (value) => ({ ok: true as const, value }),
            (reason: unknown) => ({ ok: false as const, reason }),
          );
          await vi.waitFor(
            async () => {
              const [waiter] = await tx.$queryRaw<Array<{ pid: number }>>`
                SELECT l.pid FROM pg_locks l
                WHERE NOT l.granted AND l.locktype = 'advisory'
                  AND ${holder.pid}::int = ANY(pg_blocking_pids(l.pid))
              `;
              expect(waiter).toBeDefined();
              if (!waiter) throw new Error("The finisher is not waiting for the Space lock");
              waiting.resolve(waiter.pid);
            },
            { timeout: 10_000, interval: 50 },
          );
          const waiterPid = await waiting.promise;
          // The only lock it waits for is the Space work lock: it has not reached the thread.
          const [asked] = await tx.$queryRaw<[{ locktypes: string[] }]>`
            SELECT array_agg(DISTINCT locktype::text) AS locktypes FROM pg_locks
            WHERE pid = ${waiterPid}::int AND NOT granted
          `;
          expect(asked.locktypes).toEqual(["advisory"]);
          throw fault;
        }, transactionOptions),
      ).rejects.toBe(fault);
      if (!finish) throw new Error("The finisher never started");
      const outcome = await finish;
      if (!outcome.ok) throw outcome.reason;
      expect(outcome.value).not.toBe(false);
      await expectTerminal(input, "completed");
      await expectPublished(staged);
    });

    it("rejects a paused goal without committing any terminal writes", async () => {
      const staged = await stageThread("t6-paused");
      await system.goal.update({ where: { id: staged.goalId }, data: { phase: "paused" } });
      await expectThreadRefusal(
        staged,
        { ...inputFor(staged), goalReceipt: resultReceipt },
        StaleCheckpointError,
        "paused",
      );
    });

    it.each([
      { label: "old fence", lease: { leaseOwner: "w2", leaseFence: 5 } },
      { label: "expired lease", lease: { leaseExpiresAt: new Date(0) } },
    ])("rejects an $label without committing any terminal writes", async ({ label, lease }) => {
      const staged = await stageThread(`t6-${label.replaceAll(" ", "-")}`);
      await system.run.update({ where: { id: staged.batch.runId }, data: lease });
      await expectThreadRefusal(
        staged,
        { ...inputFor(staged), goalReceipt: resultReceipt },
        CheckpointLeaseLostError,
      );
    });

    it("rolls back the goal result when the run update matches no task", async () => {
      const staged = await stageThread("t6-wrong-task");
      await expectThreadRefusal(
        staged,
        { ...inputFor(staged), taskId: randomUUID(), goalReceipt: resultReceipt },
        RunHistoryWriteError,
      );
    });

    it("rolls back the goal result and run update when the attempt is absent", async () => {
      const staged = await stageThread("t6-missing-attempt");
      await expectThreadRefusal(
        staged,
        { ...inputFor(staged), attemptId: randomUUID(), goalReceipt: resultReceipt },
        Error,
      );
    });

    it("returns false on replay and keeps one result and one completion event", async () => {
      const staged = await stageThread("t6-replay");
      const input = { ...inputFor(staged), goalReceipt: resultReceipt };
      expect(await finishThread(input)).not.toBe(false);

      expect(await finishThread(input)).toBe(false);

      await expectTerminal(input, "completed");
      await expectPublished(staged);
      expect(await storedCheckpoints(staged.goalId)).toEqual([savedResult(staged)]);
    });

    it("rejects a completed goal run without a receipt", async () => {
      const staged = await stageThread("t6-missing-receipt");
      await expectThreadRefusal(staged, inputFor(staged), InvalidReceiptError);
    });

    it("records run failure and leaves the goal batch open for recovery", async () => {
      const staged = await stageThread("t6-failed");
      const onGoalClosedIn = vi.fn();
      const input = {
        ...inputFor(staged),
        outcome: "failed",
        error: "Step failed",
        goalReceipt: resultReceipt,
        onGoalClosedIn,
      } satisfies FinalizeRunInput;

      expect(await finishThread(input)).not.toBe(false);

      expect(onGoalClosedIn).not.toHaveBeenCalled();
      await expectTerminal(input, "failed");
      await expectUntouched(staged, { runStatus: "failed", taskStatus: "failed" });
    });

    // A run that no goal started: same chat, bot, task and lease as a goal's coordinator run.
    const stageOrdinaryRun = async (name: string) => {
      const scope = { spaceId: space, threadId, botId };
      const task = await system.task.create({
        data: { ...scope, userId, status: "running", prompt: `Ordinary task ${name}` },
      });
      const run = await system.run.create({
        data: {
          ...scope,
          userId,
          taskId: task.id,
          status: "running",
          trigger: "user",
          leaseOwner: "w1",
          leaseFence: 4,
          leaseExpiresAt: liveLease(),
        },
      });
      const attempt = await system.attempt.create({
        data: { runId: run.id, fence: 4, status: "running" },
      });
      return {
        ...scope,
        runId: run.id,
        taskId: task.id,
        attemptId: attempt.id,
        leaseOwner: "w1",
        leaseFence: 4,
        outcome: "completed" as const,
        blocks: [],
      };
    };

    it("completes a non-goal run without a goal receipt or a read of goal batches", async () => {
      const onGoalClosedIn = vi.fn();
      const input = {
        ...(await stageOrdinaryRun("plain")),
        onGoalClosedIn,
      } satisfies FinalizeRunInput;

      await inspect.$transaction(async (tx) => {
        await tx.$executeRaw`LOCK TABLE goal_batches IN ACCESS EXCLUSIVE MODE`;
        // The table is held: a finish that read goal batches here would wait for the holder.
        expect(await finishThread(input)).not.toBe(false);
      }, transactionOptions);

      expect(onGoalClosedIn).not.toHaveBeenCalled();
      await expectTerminal(input, "completed");
    });

    it("ignores a goal receipt on a run that no goal started", async () => {
      const onGoalClosedIn = vi.fn();
      const input = {
        ...(await stageOrdinaryRun("receipt")),
        goalReceipt: resultReceipt,
        onGoalClosedIn,
      } satisfies FinalizeRunInput;

      expect(await finishThread(input)).not.toBe(false);

      expect(onGoalClosedIn).not.toHaveBeenCalled();
      await expectTerminal(input, "completed");
      expect(await inspect.goalBatch.count({ where: { runId: input.runId } })).toBe(0);
    });

    it("exports the goal finisher under a separate name", () => {
      expect(finalizeGoalRun).toBe(finalizeRun);
      expect(finalizeGoalRun).not.toBe(finalizeThreadRun);
    });
  });

  describe("closing a batch", () => {
    it("closes a batch whose batchId differs from its runId", async () => {
      const goalId = await addGoal("distinct-batch-id");
      await addSource(goalId);
      for (const key of ["e1", "e2"]) await delivered(goalId, key);
      const task = await system.task.create({
        data: { spaceId: space, botId, threadId, userId, prompt: "Finish goal", status: "queued" },
      });
      const run = await system.run.create({
        data: {
          spaceId: space,
          botId,
          threadId,
          userId,
          taskId: task.id,
          status: "running",
          trigger: "goal",
          leaseOwner: "w1",
          leaseFence: 4,
          leaseExpiresAt: liveLease(),
        },
      });
      const batchId = "b-other";
      const batch: OpenBatch = {
        code: "batch",
        batchId,
        runId: run.id,
        taskId: task.id,
        generation: 1n,
        events: [1n, 2n],
      };
      await system.$transaction(async (tx) => {
        await tx.goalBatch.create({
          data: { goalId, batchId, runId: run.id, generation: batch.generation, state: "open" },
        });
        await tx.goalInbox.updateMany({
          where: { goalId, seq: { in: [...batch.events] }, state: "ready" },
          data: { state: "attached", batchId },
        });
        await tx.goal.update({ where: { id: goalId }, data: { phase: "running" } });
      });

      expect(batchId).not.toBe(run.id);
      const closed = await finalize(fenceOf(goalId, batch), resultReceipt);
      expect(closed).toMatchObject({ batchId, runId: run.id, applied: [1n, 2n] });
      expect(await storedCheckpoints(goalId)).toEqual([savedResult({ goalId, batch })]);
      expect(await batchState(goalId, batchId)).toMatchObject({ state: "closed" });
      expect(await goalState(goalId)).toMatchObject({ phase: "idle", resultVersion: 1n });
    });

    it("closes the batch with its result and confirms its events while keeping later arrivals ready", async () => {
      const staged = await stage("positive");
      const finished = await system.$transaction((tx) =>
        finishWithTerminalWrites(tx, staged, resultReceipt),
      );
      await expectClosed(staged, finished.closed);
      expect(finished.event).toMatchObject({
        spaceId: space,
        threadId,
        botId,
        runId: staged.batch.runId,
        type: "run.completed",
      });

      // One run.completed event, one result checkpoint and the two confirmed events, read back on
      // another connection.
      expect(await completedEvents(staged.batch.runId)).toEqual([
        { spaceId: space, threadId, botId, runId: staged.batch.runId },
      ]);
      const rows = await storedCheckpoints(staged.goalId);
      expect(rows).toEqual([savedResult(staged)]);
      expect(await taskState(staged.batch.taskId)).toEqual({
        status: "completed",
        prompt: `goal:${staged.goalId}`,
      });
      expect(await attemptState(staged.attemptId)).toEqual({
        status: "completed",
        fence: 4,
        finishedAt: expect.any(Date),
      });
      expect(await runState(staged.batch.runId)).toEqual({
        status: "completed",
        leaseOwner: null,
        leaseFence: 4,
        leaseExpiresAt: null,
        taskId: staged.batch.taskId,
      });

      // The next batch opens on e3 alone.
      const next = await openedBatch(staged.goalId);
      expect(next).toMatchObject({ code: "batch", generation: 1n, events: [3n] });
      expect(next.batchId).not.toBe(staged.batch.batchId);
      expect(await inboxState(staged.goalId)).toEqual([
        { seq: 1n, state: "applied", batchId: staged.batch.batchId },
        { seq: 2n, state: "applied", batchId: staged.batch.batchId },
        { seq: 3n, state: "attached", batchId: next.batchId },
      ]);
      expect(await goalState(staged.goalId)).toEqual({
        phase: "ready",
        resultVersion: 1n,
        checkpointVersion: 1n,
        generation: 1n,
      });
      expect(await storedCheckpoints(staged.goalId)).toEqual(rows);
      expect((await batchState(staged.goalId, next.batchId)).state).toBe("open");
      expect(await taskState(next.taskId)).toEqual({
        status: "queued",
        prompt: `goal:${staged.goalId}`,
      });
      expect((await runState(next.runId)).status).toBe("queued");
    });

    it("builds the result checkpoint on a step saved earlier with checkpointIn", async () => {
      const staged = await stage("checkpoint-step", { generation: 7n });
      const fence = fenceOf(staged.goalId, staged.batch);
      expect(
        await system.$transaction((tx) =>
          checkpointIn(tx, fence, 4, 0n, receiptOf("p0@1", "f0", "h0")),
        ),
      ).toBe(1n);
      const previous = await storedCheckpoints(staged.goalId);
      expect(previous).toHaveLength(1);
      await expectClosed(staged, await finalize(fence, resultReceipt), 2n);
      expect(await storedCheckpoints(staged.goalId)).toEqual([
        ...previous,
        savedResult(staged, 2n),
      ]);
    });

    it("leaves the run, attempt, task and history to the caller", async () => {
      const staged = await stage("caller-owned");
      const fence = fenceOf(staged.goalId, staged.batch);
      const callerState = async () => ({
        run: await runState(fence.runId),
        attempt: await attemptState(staged.attemptId),
        task: await taskState(staged.batch.taskId),
        events: await inspect.event.findMany({ where: { threadId, runId: fence.runId } }),
      });
      const before = await callerState();
      await expectClosed(staged, await finalize(fence, resultReceipt));
      expect(await callerState()).toEqual(before);
    });

    it("confirms only the attached events of this batch", async () => {
      // A different goal can use the same batch id. Within this goal, the first attachment is
      // older, a held event splits the current batch, and the last arrival is still ready.
      const goalId = await addGoal("members");
      await addSource(goalId);
      await delivered(goalId, "e1");
      await system.goalBatch.create({
        data: { goalId, batchId: "old-batch", generation: 1n, state: "closed" },
      });
      await system.goalInbox.update({
        where: { goalId_seq: { goalId, seq: 1n } },
        data: { state: "attached", batchId: "old-batch" },
      });
      for (let i = 2; i <= 10; i++) await delivered(goalId, `e${i}`);
      const batch = await openedBatch(goalId);
      await system.goalInbox.update({
        where: { goalId_seq: { goalId, seq: 3n } },
        data: { state: "held" },
      });
      // Rewriting seq 2 puts it after 10 in a heap scan. Arrival order is numeric.
      await system.goalInbox.update({
        where: { goalId_seq: { goalId, seq: 2n } },
        data: { state: "attached" },
      });
      await delivered(goalId, "e11");
      await system.run.update({
        where: { id: batch.runId },
        data: { status: "running", leaseOwner: "w1", leaseFence: 4, leaseExpiresAt: liveLease() },
      });
      await system.goal.update({ where: { id: goalId }, data: { phase: "running" } });
      const other = await stage("other-members");
      await system.goalBatch.update({
        where: { goalId_batchId: { goalId: other.goalId, batchId: other.batch.batchId } },
        data: { batchId: batch.batchId },
      });
      const otherInbox = await inboxState(other.goalId);
      const applied = [2n, 4n, 5n, 6n, 7n, 8n, 9n, 10n];
      const closed = await finalize(fenceOf(goalId, batch), resultReceipt);
      expect(closed.applied).toEqual(applied);
      expect(await inboxState(goalId)).toEqual([
        { seq: 1n, state: "attached", batchId: "old-batch" },
        { seq: 2n, state: "applied", batchId: batch.batchId },
        { seq: 3n, state: "held", batchId: batch.batchId },
        ...applied.slice(1).map((seq) => ({ seq, state: "applied", batchId: batch.batchId })),
        { seq: 11n, state: "ready", batchId: null },
      ]);
      expect(await inboxState(other.goalId)).toEqual(otherInbox);
      expect(await batchState(other.goalId, batch.batchId)).toEqual({
        state: "open",
        generation: 1n,
        runId: other.batch.runId,
      });
      expect(await batchState(goalId, "old-batch")).toEqual({
        state: "closed",
        generation: 1n,
        runId: null,
      });
    });

    it("reuses the saved version when the batch finishes a step saved earlier with the same content", async () => {
      const staged = await stage("replay-same-batch");
      const fence = fenceOf(staged.goalId, staged.batch);
      expect(await system.$transaction((tx) => checkpointIn(tx, fence, 4, 0n, resultReceipt))).toBe(
        1n,
      );
      const before = await storedCheckpoints(staged.goalId);
      await expectRefusal(
        finalize({ ...fence, leaseFence: 3 }, resultReceipt),
        CheckpointLeaseLostError,
        "CONFLICT",
        "lease_lost",
      );
      expect((await batchState(staged.goalId, staged.batch.batchId)).state).toBe("open");
      await expectClosed(staged, await finalize(fence, resultReceipt));
      expect(await storedCheckpoints(staged.goalId)).toEqual(before);
      expect((await openedBatch(staged.goalId)).events).toEqual([3n]);
    });

    it("closes a later batch on a step result already saved by an earlier batch", async () => {
      const first = await stage("replay-earlier-batch");
      const receipt = receiptOf("p1@2", "f1", "h1");
      expect(await finalize(fenceOf(first.goalId, first.batch), receipt)).toMatchObject({
        checkpointVersion: 1n,
        applied: [1n, 2n],
        resultVersion: 1n,
      });

      const second = await openedBatch(first.goalId);
      expect(second.events).toEqual([3n]);
      await system.run.update({
        where: { id: second.runId },
        data: { status: "running", leaseOwner: "w2", leaseFence: 7, leaseExpiresAt: liveLease() },
      });
      await system.goal.update({ where: { id: first.goalId }, data: { phase: "running" } });
      const fence = fenceOf(first.goalId, second, { holder: "w2", leaseFence: 7 });
      expect(
        await system.$transaction((tx) =>
          checkpointIn(tx, fence, 7, 1n, receiptOf("new", "f2", "h2")),
        ),
      ).toBe(2n);
      const previous = await storedCheckpoints(first.goalId);
      expect(previous).toHaveLength(2);
      expect(await finalize(fence, receipt)).toEqual({
        goalId: first.goalId,
        batchId: second.batchId,
        runId: second.runId,
        state: "closed",
        checkpointVersion: 1n,
        applied: [3n],
        resultVersion: 2n,
      });
      expect(await storedCheckpoints(first.goalId)).toEqual(previous);
      expect(await goalState(first.goalId)).toEqual({
        phase: "idle",
        resultVersion: 2n,
        checkpointVersion: 2n,
        generation: 1n,
      });
      expect(await inboxState(first.goalId)).toEqual([
        { seq: 1n, state: "applied", batchId: first.batch.batchId },
        { seq: 2n, state: "applied", batchId: first.batch.batchId },
        { seq: 3n, state: "applied", batchId: second.batchId },
      ]);
      expect((await batchState(first.goalId, first.batch.batchId)).state).toBe("closed");
      expect((await batchState(first.goalId, second.batchId)).state).toBe("closed");
    });

    it("refuses a different result for a saved step and keeps the batch open", async () => {
      const first = await stage("conflict");
      const saved = receiptOf("p1@2", "f1", "h1");
      expect(await finalize(fenceOf(first.goalId, first.batch), saved)).toMatchObject({
        checkpointVersion: 1n,
      });

      const second = await openedBatch(first.goalId);
      expect(second.events).toEqual([3n]);
      await system.run.update({
        where: { id: second.runId },
        data: { status: "running", leaseOwner: "w1", leaseFence: 4, leaseExpiresAt: liveLease() },
      });
      await system.goal.update({ where: { id: first.goalId }, data: { phase: "running" } });
      const fence = fenceOf(first.goalId, second);
      const before = await storedCheckpoints(first.goalId);
      for (const [label, other] of [
        ["another digest", receiptOf("p1@2", "f1", "h2")],
        ["another reference", receiptOf("p1@2", "f2", "h1")],
      ] as const) {
        // Commit the caller's transaction even after refusal to expose any premature writes.
        await system.$transaction((tx) =>
          expectRefusal(
            finalizeRun(tx, fence, other),
            CheckpointConflictError,
            "CONFLICT",
            "idempotency_conflict",
            label,
          ),
        );
        expect(await storedCheckpoints(first.goalId)).toEqual(before);
        expect(await goalState(first.goalId)).toEqual({
          phase: "running",
          resultVersion: 1n,
          checkpointVersion: 1n,
          generation: 1n,
        });
        expect(await batchState(first.goalId, second.batchId)).toEqual({
          state: "open",
          generation: 1n,
          runId: second.runId,
        });
        expect(await inboxState(first.goalId)).toEqual([
          { seq: 1n, state: "applied", batchId: first.batch.batchId },
          { seq: 2n, state: "applied", batchId: first.batch.batchId },
          { seq: 3n, state: "attached", batchId: second.batchId },
        ]);
      }
    });
  });

  describe("the finish fence", () => {
    it("refuses a write made with the old fence after the run's lease fence moves", async () => {
      const staged = await stage("old-fence");
      const fence = fenceOf(staged.goalId, staged.batch);
      // Fault control: the run moves to fence 5 under another holder; the old worker writes.
      await system.run.update({
        where: { id: staged.batch.runId },
        data: { leaseOwner: "w2", leaseFence: 5 },
      });
      await expectRefusal(
        finalize(fence, receiptOf("p1@2", "f1", "h1")),
        CheckpointLeaseLostError,
        "CONFLICT",
        "lease_lost",
        "old fence after the lease moved",
      );
      await expectUntouched(staged);

      // The holder of the new fence closes the batch.
      const closed = await finalize(
        { ...fence, holder: "w2", leaseFence: 5 },
        receiptOf("p1@2", "f1", "h1"),
      );
      expect(closed).toEqual({
        goalId: staged.goalId,
        batchId: staged.batch.batchId,
        runId: staged.batch.runId,
        state: "closed",
        checkpointVersion: 1n,
        applied: [1n, 2n],
        resultVersion: 1n,
      });
      expect(await storedCheckpoints(staged.goalId)).toHaveLength(1);
    });

    it("refuses a write from another holder or with a fence the run never issued", async () => {
      const held = await stage("other-holder");
      const fence = fenceOf(held.goalId, held.batch);
      for (const [label, wrong] of [
        ["another holder with the live fence", { ...fence, holder: "w2" }],
        ["a fence above the run's fence", { ...fence, leaseFence: 5 }],
        ["a fence below the run's fence", { ...fence, leaseFence: 1 }],
        ["the largest safe fence", { ...fence, leaseFence: Number.MAX_SAFE_INTEGER }],
      ] as const) {
        await expectRefusal(
          finalize(wrong, receiptOf("p1@2", "f1", "h1")),
          CheckpointLeaseLostError,
          "CONFLICT",
          "lease_lost",
          label,
        );
        await expectUntouched(held);
      }

      // The run moved to another owner while keeping the fence: the old holder is refused.
      const moved = await stage("owner-moved");
      await system.run.update({ where: { id: moved.batch.runId }, data: { leaseOwner: "w2" } });
      await expectRefusal(
        finalize(fenceOf(moved.goalId, moved.batch), receiptOf("p1@2", "f1", "h1")),
        CheckpointLeaseLostError,
        "CONFLICT",
        "lease_lost",
        "another owner on the run",
      );
      await expectUntouched(moved);
    });

    it("refuses the old credential once a lease takeover in flight commits", async () => {
      const staged = await stage("takeover-in-flight");
      const fence = fenceOf(staged.goalId, staged.batch);
      const { outcome } = await contend(
        (tx) =>
          tx.run.update({ where: { id: fence.runId }, data: { leaseOwner: "w2", leaseFence: 5 } }),
        fence,
        resultReceipt,
      );
      expect(outcome).toMatchObject({
        status: "rejected",
        reason: { kind: "CONFLICT", code: "lease_lost" },
      });
      if (outcome.status === "rejected")
        expect(outcome.reason).toBeInstanceOf(CheckpointLeaseLostError);
      expect(await runState(fence.runId)).toMatchObject({ leaseOwner: "w2", leaseFence: 5 });
      await expectUntouched(staged);
    });

    it("refuses a write once the lease has expired or has no expiry", async () => {
      const expired = await stage("expired", {
        claim: { leaseExpiresAt: new Date(Date.now() - 60_000) },
      });
      await expectRefusal(
        finalize(fenceOf(expired.goalId, expired.batch), receiptOf("p1@2", "f1", "h1")),
        CheckpointLeaseLostError,
        "CONFLICT",
        "lease_lost",
        "expired lease",
      );
      await expectUntouched(expired);

      const absent = await stage("absent-lease", { claim: { leaseExpiresAt: null } });
      await expectRefusal(
        finalize(fenceOf(absent.goalId, absent.batch), receiptOf("p1@2", "f1", "h1")),
        CheckpointLeaseLostError,
        "CONFLICT",
        "lease_lost",
        "absent lease expiry",
      );
      await expectUntouched(absent);
    });

    it("refuses a lease that expired after the caller's transaction began", async () => {
      const staged = await stage("transaction-clock");
      const fence = fenceOf(staged.goalId, staged.batch);
      await expectRefusal(
        system.$transaction(async (tx) => {
          // Pick an expiry between the transaction's start and the next statement, without sleeping.
          await tx.$executeRaw`UPDATE runs SET "leaseExpiresAt" = (transaction_timestamp() AT TIME ZONE 'UTC') + interval '2 milliseconds' WHERE id=${fence.runId}`;
          await vi.waitFor(async () => {
            const [row] = await tx.$queryRaw<
              [{ expired: boolean }]
            >`SELECT "leaseExpiresAt" <= (clock_timestamp() AT TIME ZONE 'UTC') AS expired FROM runs WHERE id=${fence.runId}`;
            expect(row.expired).toBe(true);
          });
          return finalizeRun(tx, fence, resultReceipt);
        }),
        CheckpointLeaseLostError,
        "CONFLICT",
        "lease_lost",
      );
      await expectUntouched(staged);
    });

    it("reads the lease expiry in UTC whatever the session's time zone is", async () => {
      const live = await stage("zone-live");
      const expired = await stage("zone-expired", {
        claim: { leaseExpiresAt: new Date(Date.now() - 60_000) },
      });
      const inZone = <T>(zone: string, call: (tx: Prisma.TransactionClient) => Promise<T>) =>
        system.$transaction(async (tx) => {
          await tx.$queryRaw`SELECT set_config('TimeZone', ${zone}, true)`;
          return call(tx);
        });
      const closed = await inZone("Asia/Shanghai", (tx) =>
        finalizeRun(tx, fenceOf(live.goalId, live.batch), receiptOf("p1@2", "f1", "h1")),
      );
      expect(closed.checkpointVersion).toBe(1n);
      await expectRefusal(
        inZone("America/Los_Angeles", (tx) =>
          finalizeRun(tx, fenceOf(expired.goalId, expired.batch), receiptOf("p1@2", "f1", "h1")),
        ),
        CheckpointLeaseLostError,
        "CONFLICT",
        "lease_lost",
        "expired lease in another session zone",
      );
      await expectUntouched(expired);
    });

    it("refuses missing, closed or aborted batches and mismatched generations or runs", async () => {
      const receipt = receiptOf("p1@2", "f1", "h1");
      const refuse = async (
        label: string,
        staged: Staged,
        fence: FinishFence,
        expected: { batchState?: string; generation?: bigint } = {},
      ) => {
        await expectRefusal(
          finalize(fence, receipt),
          StaleCheckpointError,
          "CONFLICT",
          "stale",
          label,
        );
        await expectUntouched(staged, expected);
      };

      const missing = await stage("stale-missing-batch");
      await refuse(
        "a batch the goal does not have",
        missing,
        fenceOf(missing.goalId, missing.batch, { batchId: `missing-${suffix}` }),
      );

      const closed = await stage("stale-closed-batch");
      await system.goalBatch.update({
        where: { goalId_batchId: { goalId: closed.goalId, batchId: closed.batch.batchId } },
        data: { state: "closed" },
      });
      await refuse("a closed batch", closed, fenceOf(closed.goalId, closed.batch), {
        batchState: "closed",
      });

      const aborted = await stage("stale-aborted-batch");
      await system.goalBatch.update({
        where: { goalId_batchId: { goalId: aborted.goalId, batchId: aborted.batch.batchId } },
        data: { state: "aborted" },
      });
      await refuse("an aborted batch", aborted, fenceOf(aborted.goalId, aborted.batch), {
        batchState: "aborted",
      });

      const movedGeneration = await stage("stale-generation");
      await system.goal.update({
        where: { id: movedGeneration.goalId },
        data: { generation: { increment: 1n } },
      });
      await refuse(
        "a goal in a later generation",
        movedGeneration,
        fenceOf(movedGeneration.goalId, movedGeneration.batch),
        { generation: 2n },
      );

      const movedBatchGeneration = await stage("stale-batch-generation");
      await system.goalBatch.update({
        where: {
          goalId_batchId: {
            goalId: movedBatchGeneration.goalId,
            batchId: movedBatchGeneration.batch.batchId,
          },
        },
        data: { generation: 2n },
      });
      await refuse(
        "a batch of another generation",
        movedBatchGeneration,
        fenceOf(movedBatchGeneration.goalId, movedBatchGeneration.batch),
      );

      const otherRun = await stage("stale-run-id");
      await refuse(
        "a fence naming another run",
        otherRun,
        fenceOf(otherRun.goalId, otherRun.batch, { runId: `other-run-${suffix}` }),
      );

      const withoutRun = await stage("stale-without-run");
      await system.goalBatch.update({
        where: { goalId_batchId: { goalId: withoutRun.goalId, batchId: withoutRun.batch.batchId } },
        data: { runId: null },
      });
      await refuse(
        "a batch without a run",
        withoutRun,
        fenceOf(withoutRun.goalId, withoutRun.batch),
      );

      const mine = await stage("stale-other-goal");
      const theirs = await stage("stale-other-goal-batch");
      await refuse(
        "a batch of another goal",
        mine,
        fenceOf(mine.goalId, mine.batch, {
          batchId: theirs.batch.batchId,
          runId: theirs.batch.runId,
        }),
      );
    });

    it("refuses a stale batch before it looks at an expired lease", async () => {
      const expired = { leaseExpiresAt: new Date(Date.now() - 60_000) };
      const closed = await stage("stale-before-lease-closed", { claim: expired });
      await system.goalBatch.update({
        where: { goalId_batchId: { goalId: closed.goalId, batchId: closed.batch.batchId } },
        data: { state: "closed" },
      });
      await expectRefusal(
        finalize(fenceOf(closed.goalId, closed.batch), receiptOf("p1@2", "f1", "h1")),
        StaleCheckpointError,
        "CONFLICT",
        "stale",
        "a closed batch with an expired lease",
      );
      await expectUntouched(closed, { batchState: "closed" });

      const moved = await stage("stale-before-lease-generation", { claim: expired });
      await system.goalBatch.update({
        where: { goalId_batchId: { goalId: moved.goalId, batchId: moved.batch.batchId } },
        data: { generation: 2n },
      });
      await expectRefusal(
        finalize(fenceOf(moved.goalId, moved.batch), receiptOf("p1@2", "f1", "h1")),
        StaleCheckpointError,
        "CONFLICT",
        "stale",
        "a batch of another generation with an expired lease",
      );
      await expectUntouched(moved);
    });

    it("keeps a pause recorded while the batch was open, and closes only after the goal is claimed again", async () => {
      const staged = await stage("paused-before-finish");
      const decide = (commandId: string, phase: string, revision: bigint) =>
        system.$transaction((tx) =>
          recordDecisionIn(tx, staged.goalId, commandId, `hash-${commandId}`, { phase, revision }),
        );
      await expect(decide("pause", "paused", 2n)).resolves.toEqual({
        code: "applied",
        phase: "paused",
        revision: 2n,
      });
      await expectRefusal(
        finalize(fenceOf(staged.goalId, staged.batch), resultReceipt),
        StaleCheckpointError,
        "CONFLICT",
        "stale",
        "a goal paused while its batch was open",
      );
      await expectUntouched(staged, { phase: "paused" });

      await expect(decide("resume", "ready", 3n)).resolves.toMatchObject({
        code: "applied",
        phase: "ready",
      });
      await expect(
        finalize(fenceOf(staged.goalId, staged.batch), resultReceipt),
      ).rejects.toBeInstanceOf(StaleCheckpointError);
      await expectUntouched(staged, { phase: "ready" });

      await system.goal.update({ where: { id: staged.goalId }, data: { phase: "running" } });
      await expectClosed(
        staged,
        await finalize(fenceOf(staged.goalId, staged.batch), resultReceipt),
      );
    });

    it("refuses runs that are not running or have no lease owner", async () => {
      for (const [label, status] of [
        ["a queued run", "queued"],
        ["a cancelled run", "cancelled"],
        ["a completed run", "completed"],
      ] as const) {
        const staged = await stage(`run-${status}`, { claim: { status } });
        await expectRefusal(
          finalize(fenceOf(staged.goalId, staged.batch), receiptOf("p1@2", "f1", "h1")),
          CheckpointLeaseLostError,
          "CONFLICT",
          "lease_lost",
          label,
        );
        await expectUntouched(staged, { runStatus: status });
      }

      const unowned = await stage("run-unowned", { claim: { leaseOwner: null } });
      await expectRefusal(
        finalize(fenceOf(unowned.goalId, unowned.batch), receiptOf("p1@2", "f1", "h1")),
        CheckpointLeaseLostError,
        "CONFLICT",
        "lease_lost",
        "a run without an owner",
      );
      await expectUntouched(unowned);
    });

    it("refuses an unknown goal as not found", async () => {
      for (const length of [1, 256]) {
        await expectRefusal(
          finalize(
            {
              goalId: "g".repeat(length),
              batchId: "b".repeat(length),
              runId: "r".repeat(length),
              holder: "h".repeat(length),
              leaseFence: 1,
            },
            resultReceipt,
          ),
          ClientError,
          "NOT_FOUND",
          "not_found",
        );
      }
    });
  });

  describe("validating the finish fence and receipt", () => {
    it("saves the receipt as it was validated, even if the caller changes it meanwhile", async () => {
      const staged = await stage("mutable-receipt");
      const fence = fenceOf(staged.goalId, staged.batch);
      const receipt = { stepKey: "p1@2", artifactRef: "f1", digest: "h1" };
      await system.$transaction(async (tx) => {
        const call = finalizeRun(tx, fence, receipt);
        receipt.digest = "";
        receipt.stepKey = "other";
        receipt.artifactRef = "";
        await call;
      });

      expect(await storedCheckpoints(staged.goalId)).toEqual([savedResult(staged)]);
    });

    it("refuses malformed fence arguments before reading any row", async () => {
      const staged = await stage("malformed-fence");
      const good = fenceOf(staged.goalId, staged.batch);
      const unknownGoal = `missing-${suffix}`;
      const malformed: Array<[string, unknown]> = [
        ["null instead of a fence", null],
        ["an array instead of a fence", [good]],
        ["a string instead of a fence", "goal:batch:run:w1:4"],
        [
          "a missing goal id",
          { batchId: good.batchId, runId: good.runId, holder: good.holder, leaseFence: 4 },
        ],
        [
          "a missing run id",
          { goalId: good.goalId, batchId: good.batchId, holder: good.holder, leaseFence: 4 },
        ],
        [
          "a missing fence number",
          { goalId: good.goalId, batchId: good.batchId, runId: good.runId, holder: good.holder },
        ],
        ["a blank goal id", { ...good, goalId: "" }],
        ["a blank batch id", { ...good, batchId: "" }],
        ["a blank run id", { ...good, runId: "" }],
        ["a blank holder", { ...good, holder: "" }],
        ["whitespace in the goal id", { ...good, goalId: "g g" }],
        ["whitespace in the batch id", { ...good, batchId: "b\t1" }],
        ["a newline in the run id", { ...good, runId: "r\n1" }],
        ["whitespace in the holder", { ...good, holder: "w 1" }],
        ["a control character in the holder", { ...good, holder: "w\u00011" }],
        ["a numeric goal id", { ...good, goalId: 7 }],
        ["a numeric batch id", { ...good, batchId: 7 }],
        ["a numeric run id", { ...good, runId: 7 }],
        ["a numeric holder", { ...good, holder: 7 }],
        ["a goal id longer than 256", { ...good, goalId: "g".repeat(257) }],
        ["a batch id longer than 256", { ...good, batchId: "b".repeat(257) }],
        ["a run id longer than 256", { ...good, runId: "r".repeat(257) }],
        ["a holder longer than 256", { ...good, holder: "h".repeat(257) }],
        ["zero as the fence number", { ...good, leaseFence: 0 }],
        ["a negative fence", { ...good, leaseFence: -1 }],
        ["a fractional fence", { ...good, leaseFence: 1.5 }],
        ["a NaN fence", { ...good, leaseFence: Number.NaN }],
        ["an infinite fence", { ...good, leaseFence: Number.POSITIVE_INFINITY }],
        ["a string fence", { ...good, leaseFence: "4" }],
        ["an unsafe fence", { ...good, leaseFence: Number.MAX_SAFE_INTEGER + 1 }],
        [
          "a malformed fence on an unknown goal",
          {
            goalId: unknownGoal,
            batchId: "",
            runId: good.runId,
            holder: good.holder,
            leaseFence: 4,
          },
        ],
      ];
      for (const [label, fence] of malformed) {
        await expectRefusal(
          finalize(fence as FinishFence, receiptOf("p1@2", "f1", "h1")),
          InvalidCheckpointError,
          "BAD_REQUEST",
          "invalid_checkpoint",
          label,
        );
      }
      await expectUntouched(staged);
    });

    it("refuses a description or other malformed receipt as a credential", async () => {
      const staged = await stage("malformed-receipt");
      const fence = fenceOf(staged.goalId, staged.batch);
      const unknownFence: FinishFence = {
        goalId: `missing-${suffix}`,
        batchId: "b1",
        runId: "r1",
        holder: "w1",
        leaseFence: 4,
      };
      const malformed: Array<[string, unknown]> = [
        [
          "a description instead of a receipt",
          { stepKey: "p1@2", note: "the model finished the step" },
        ],
        [
          "prose in the digest",
          { stepKey: "p1@2", artifactRef: "f1", digest: "the model finished the step" },
        ],
        ["a missing step key", { artifactRef: "f1", digest: "h1" }],
        ["a control character", { ...resultReceipt, artifactRef: "a\u007fb" }],
        [
          "a hidden extra key",
          Object.defineProperty({ ...resultReceipt }, "note", { value: "extra" }),
        ],
        ["a non-string step key", { ...resultReceipt, stepKey: 5 }],
        ["a non-string reference", { ...resultReceipt, artifactRef: 5 }],
        ["a missing digest", { stepKey: "p1@2", artifactRef: "f1" }],
        ["a missing artifact reference", { stepKey: "p1@2", digest: "h1" }],
        ["an extra key", { stepKey: "p1@2", artifactRef: "f1", digest: "h1", description: "done" }],
        ["a blank step key", { stepKey: "", artifactRef: "f1", digest: "h1" }],
        ["a blank artifact reference", { stepKey: "p1@2", artifactRef: "", digest: "h1" }],
        ["a blank digest", { stepKey: "p1@2", artifactRef: "f1", digest: "" }],
        [
          "inline content as the reference",
          { stepKey: "p1@2", artifactRef: "x".repeat(10_000), digest: "h1" },
        ],
        ["a string instead of an object", "p1@2:f1:h1"],
        ["null instead of an object", null],
        ["an array instead of an object", ["p1@2", "f1", "h1"]],
        ["a non-string digest", { stepKey: "p1@2", artifactRef: "f1", digest: 7 }],
        ["whitespace in the step key", { stepKey: "p 1", artifactRef: "f1", digest: "h1" }],
        ["a newline in the digest", { stepKey: "p1@2", artifactRef: "f1", digest: "h1\n" }],
        [
          "a tab in the artifact reference",
          { stepKey: "p1@2", artifactRef: "f\tr1", digest: "h1" },
        ],
      ];
      for (const [label, receipt] of malformed) {
        await expectRefusal(
          finalize(fence, receipt as StepReceipt),
          InvalidReceiptError,
          "BAD_REQUEST",
          "invalid_receipt",
          label,
        );
      }
      // A malformed receipt is refused before the goal is looked up as well.
      await expectRefusal(
        finalize(unknownFence, { stepKey: "p1@2", note: "no" } as unknown as StepReceipt),
        InvalidReceiptError,
        "BAD_REQUEST",
        "invalid_receipt",
        "a malformed receipt on an unknown goal",
      );
      await expectUntouched(staged);
    });

    it("accepts tokens at their length limits and refuses one character more", async () => {
      const longHolder = "h".repeat(256);
      const longest = await stage("long-tokens", {
        claim: { leaseOwner: longHolder, leaseFence: 1 },
      });
      const closed = await finalize(
        fenceOf(longest.goalId, longest.batch, { holder: longHolder, leaseFence: 1 }),
        receiptOf("s".repeat(256), "r".repeat(512), "d".repeat(128)),
      );
      expect(closed).toEqual({
        goalId: longest.goalId,
        batchId: longest.batch.batchId,
        runId: longest.batch.runId,
        state: "closed",
        checkpointVersion: 1n,
        applied: [1n, 2n],
        resultVersion: 1n,
      });
      expect(await storedCheckpoints(longest.goalId)).toEqual([
        {
          goalId: longest.goalId,
          version: 1n,
          generation: 1n,
          batchId: longest.batch.batchId,
          stepKey: "s".repeat(256),
          schemaVersion: 1,
          progress: { artifactRef: "r".repeat(512), digest: "d".repeat(128) },
          createdAt: expect.any(Date),
        },
      ]);

      const shortest = await stage("short-tokens", {
        claim: { leaseOwner: "w", leaseFence: 1 },
      });
      expect(
        await finalize(
          fenceOf(shortest.goalId, shortest.batch, { holder: "w", leaseFence: 1 }),
          receiptOf("s", "r", "d"),
        ),
      ).toEqual({
        goalId: shortest.goalId,
        batchId: shortest.batch.batchId,
        runId: shortest.batch.runId,
        state: "closed",
        checkpointVersion: 1n,
        applied: [1n, 2n],
        resultVersion: 1n,
      });

      const overlong = await stage("overlong-tokens");
      const fence = fenceOf(overlong.goalId, overlong.batch);
      for (const [label, receipt] of [
        ["a step key of 257", receiptOf("s".repeat(257), "r".repeat(512), "d".repeat(128))],
        [
          "an artifact reference of 513",
          receiptOf("s".repeat(256), "r".repeat(513), "d".repeat(128)),
        ],
        ["a digest of 129", receiptOf("s".repeat(256), "r".repeat(512), "d".repeat(129))],
      ] as const) {
        await expectRefusal(
          finalize(fence, receipt),
          InvalidReceiptError,
          "BAD_REQUEST",
          "invalid_receipt",
          label,
        );
      }
      await expectUntouched(overlong);
    });
  });

  describe("transaction outcomes", () => {
    it("refuses the same fence and receipt again once the batch is closed, changing nothing", async () => {
      const staged = await stage("closed-replay");
      const fence = fenceOf(staged.goalId, staged.batch);
      const closed = await finalize(fence, resultReceipt);
      await expectClosed(staged, closed);
      const checkpoints = await storedCheckpoints(staged.goalId);
      expect(checkpoints).toEqual([savedResult(staged)]);

      await expect(finalize(fence, resultReceipt)).rejects.toBeInstanceOf(StaleCheckpointError);

      await expectClosed(staged, closed);
      expect(await storedCheckpoints(staged.goalId)).toEqual(checkpoints);
    });

    it("leaves no result, confirmation or close behind when the transaction rolls back", async () => {
      const staged = await stage("rollback");
      const before = await runState(staged.batch.runId);
      const fault = new Error("roll back the finish");
      await expect(
        system.$transaction(async (tx) => {
          await finishWithTerminalWrites(tx, staged, resultReceipt);
          throw fault;
        }),
      ).rejects.toBe(fault);
      await expectUntouched(staged);
      expect(await runState(staged.batch.runId)).toEqual(before);
      expect(await attemptState(staged.attemptId)).toEqual({
        status: "running",
        fence: 4,
        finishedAt: null,
      });

      const finished = await system.$transaction((tx) =>
        finishWithTerminalWrites(tx, staged, resultReceipt),
      );
      await expectClosed(staged, finished.closed);
      expect(await storedCheckpoints(staged.goalId)).toEqual([savedResult(staged)]);
      expect((await taskState(staged.batch.taskId)).status).toBe("completed");
      expect(await completedEvents(staged.batch.runId)).toHaveLength(1);
    });

    it("lets one finisher close the batch and refuses the rival as stale", async () => {
      const staged = await stage("race");
      const fence = fenceOf(staged.goalId, staged.batch);
      const { first, outcome } = await contend(
        (tx) => finalizeRun(tx, fence, resultReceipt),
        fence,
        receiptOf("p2@2", "f2", "h2"),
      );
      await expectClosed(staged, first);
      expect(outcome).toMatchObject({
        status: "rejected",
        reason: { kind: "CONFLICT", code: "stale" },
      });
      if (outcome.status === "rejected")
        expect(outcome.reason).toBeInstanceOf(StaleCheckpointError);
      expect(await storedCheckpoints(staged.goalId)).toEqual([savedResult(staged)]);
    });

    it("holds the goal exclusively before waiting for the batch and leaves the run free", async () => {
      const staged = await stage("wait-batch");
      const fence = fenceOf(staged.goalId, staged.batch);
      const { outcome } = await contend(
        (tx) => tx.$queryRaw`SELECT "batchId" FROM goal_batches WHERE "goalId"=${fence.goalId}
          AND "batchId"=${fence.batchId} FOR NO KEY UPDATE`,
        fence,
        resultReceipt,
        async (tx) => {
          expect(
            await tx.$queryRaw`SELECT id FROM goals WHERE id=${fence.goalId} FOR KEY SHARE SKIP LOCKED`,
          ).toEqual([]);
          expect(
            await tx.$queryRaw`SELECT id FROM runs WHERE id=${fence.runId} FOR UPDATE SKIP LOCKED`,
          ).toEqual([{ id: fence.runId }]);
        },
      );
      if (outcome.status === "rejected") throw outcome.reason;
      await expectClosed(staged, outcome.value);
    });

    it("shares the batch with readers but excludes writers while waiting for the run", async () => {
      const staged = await stage("wait-run");
      const fence = fenceOf(staged.goalId, staged.batch);
      const { outcome } = await contend(
        (tx) => tx.$queryRaw`SELECT id FROM runs WHERE id=${fence.runId} FOR KEY SHARE`,
        fence,
        resultReceipt,
        async (tx) => {
          expect(
            await tx.$queryRaw`SELECT "batchId" FROM goal_batches WHERE "goalId"=${fence.goalId}
            AND "batchId"=${fence.batchId} FOR SHARE SKIP LOCKED`,
          ).toEqual([{ batchId: fence.batchId }]);
          expect(
            await tx.$queryRaw`SELECT "batchId" FROM goal_batches WHERE "goalId"=${fence.goalId}
            AND "batchId"=${fence.batchId} FOR NO KEY UPDATE SKIP LOCKED`,
          ).toEqual([]);
        },
      );
      if (outcome.status === "rejected") throw outcome.reason;
      await expectClosed(staged, outcome.value);
    });
  });

  describe("lease expiry while waiting for the run", () => {
    it("rejects a lease that expires while waiting for a lock-only holder", async () => {
      const staged = await stage("lease-wait");
      const fence = fenceOf(staged.goalId, staged.batch);

      // Commit the expiry first. Updating the row in the holder would force a fresh row check.
      await system.$transaction(
        (tx) => tx.$executeRaw`
          UPDATE runs SET "leaseExpiresAt" = (clock_timestamp() AT TIME ZONE 'UTC') + interval '4 seconds'
          WHERE id = ${fence.runId}
        `,
      );
      const { outcome } = await contend(
        (tx) => tx.$queryRaw`SELECT id FROM runs WHERE id = ${fence.runId} FOR UPDATE`,
        fence,
        resultReceipt,
        async (tx) => {
          const leaseLive = async () => {
            const [row] = await tx.$queryRaw<[{ live: boolean }]>`
              SELECT "leaseExpiresAt" > (clock_timestamp() AT TIME ZONE 'UTC') AS live
              FROM runs WHERE id = ${fence.runId}
            `;
            return row.live;
          };
          // An already expired lease would also pass with a clock read before the lock wait.
          expect(await leaseLive()).toBe(true);
          await vi.waitFor(
            async () => {
              expect(await leaseLive()).toBe(false);
            },
            { timeout: 8_000, interval: 100 },
          );
        },
      );
      expect(outcome).toMatchObject({
        status: "rejected",
        reason: { kind: "CONFLICT", code: "lease_lost" },
      });
      if (outcome.status === "rejected")
        expect(outcome.reason).toBeInstanceOf(CheckpointLeaseLostError);
      await expectUntouched(staged);
    });
  });
});
