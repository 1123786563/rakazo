import { createHash, randomUUID } from "node:crypto";
import type { BackgroundJob } from "@rakazo/adapter-kit";
import { routineJobKey, routineWakeupJob } from "@rakazo/adapter-kit";
import { nextRoutineRunDateAcross } from "@rakazo/core";
import type { PrismaClient } from "@rakazo/db";
import {
  appendEvent,
  asSystem,
  createDb,
  IsolationError,
  provisionMessagingIdentity,
  receiveIn,
  runAsSystem,
  runAsTenant,
} from "@rakazo/db";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { isGoalWatch } from "../../routines/goal-watch.js";
import { createRunExecutor } from "../executor/executor.js";
import type { RoutineGoalWake } from "./run-routines.js";

const url = process.env.DATABASE_URL;
const describePostgres = process.env.VERIFY_DATABASE === "1" && url ? describe : describe.skip;
const scheduledFor = "2026-01-15T09:00:00Z";
const scheduledAt = new Date(scheduledFor);
const daily = ["0 9 * * *"];
const accepted = { code: "accepted", seq: 1n, state: "ready", start: true };

describePostgres("routine delivery to goal inboxes (PostgreSQL)", () => {
  let db: ReturnType<typeof createDb>;
  let reader: ReturnType<typeof createDb>;
  let system: PrismaClient;
  let read: PrismaClient;
  const spaces: string[] = [];
  const users: string[] = [];
  const addresses: string[] = [];

  beforeAll(() => {
    db = createDb(url!);
    reader = createDb(url!);
    system = asSystem(db.prisma);
    read = asSystem(reader.prisma);
  });
  beforeEach(() => {
    vi.spyOn(Date, "now").mockReturnValue(scheduledAt.getTime());
  });
  afterEach(() => {
    vi.restoreAllMocks();
  });
  afterAll(async () => {
    try {
      await system.goal.deleteMany({ where: { spaceId: { in: spaces } } });
      await system.routine.deleteMany({ where: { spaceId: { in: spaces } } });
      await system.messagingIdentity.deleteMany({ where: { address: { in: addresses } } });
      await system.organization.deleteMany({ where: { id: { in: spaces } } });
      await system.user.deleteMany({ where: { id: { in: users } } });
    } finally {
      for (const client of [db, reader]) {
        await client.prisma.$disconnect();
        await client.pool.end();
      }
    }
  });

  async function fixture(
    options: {
      unbound?: boolean;
      tenant?: boolean;
      id?: string;
      crons?: string[];
      enqueueError?: Error;
    } = {},
  ) {
    // Each case owns its Space so even a Task left without a Run is visible.
    const address = `goal-routine-${randomUUID()}@rakazo.test`;
    const { spaceId, userId, botId, threadId } = await runAsSystem("goal routine fixture", () =>
      provisionMessagingIdentity(db.prisma, { provider: "email", address }),
    );
    spaces.push(spaceId);
    users.push(userId);
    addresses.push(address);
    const member = await system.spaceMember.findFirstOrThrow({ where: { spaceId, userId } });
    const chat = await system.thread.create({
      data: { spaceId, userId, memberUserId: userId, memberBotId: botId },
    });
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
    async function addGoal() {
      const goalId = randomUUID();
      await system.goal.create({
        data: {
          id: goalId,
          spaceId,
          ownerId: userId,
          membershipId: member.id,
          botId,
          threadId: chat.id,
          creationKey: goalId,
          creationHash: `hash-${goalId}`,
          instructionRef: `instruction-${goalId}`,
          policyRef: `policy-${goalId}`,
        },
      });
      return goalId;
    }
    async function addRoutine(bound: boolean, id: string = randomUUID(), crons = daily) {
      const goalId = await addGoal();
      await system.routine.create({
        data: {
          id,
          spaceId,
          userId,
          botId,
          threadId,
          name: "Report",
          prompt: "Check reports",
          crons,
          timezone: "UTC",
          active: true,
          nextRunAt: scheduledAt,
        },
      });
      if (bound) {
        await system.goalSource.create({
          data: {
            goalId,
            sourceId: id,
            routineId: id,
            bindingRef: connection.id,
            epoch: 2n,
            mode: "append",
            enabled: true,
          },
        });
      }
      return { goalId, routineId: id };
    }
    const { goalId, routineId } = await addRoutine(!options.unbound, options.id, options.crons);
    const enqueued: BackgroundJob[] = [];
    const cancelled: string[] = [];
    const signals: string[] = [];
    let enqueueError = options.enqueueError;
    const executor = createRunExecutor({
      prisma: options.tenant ? db.prisma : system,
      jobs: {
        enqueue: async (job: BackgroundJob) => {
          enqueued.push(job);
        },
        enqueueIn: async (_tx: unknown, job: BackgroundJob) => {
          if (enqueueError) {
            const error = enqueueError;
            enqueueError = undefined;
            throw error;
          }
          enqueued.push(job);
        },
        cancel: async (key: string) => {
          cancelled.push(key);
        },
        close: async () => undefined,
      },
      events: {
        append: (input: Parameters<typeof appendEvent>[1]) => {
          signals.push(input.type);
          return appendEvent(system, input);
        },
        notify: async () => {
          signals.push("notify");
        },
        publishSpaceChange: async () => {
          signals.push("space");
        },
      },
    } as unknown as Parameters<typeof createRunExecutor>[0]);
    const nextRunAt = nextRoutineRunDateAcross(daily, scheduledAt, new Date(Date.now()), "UTC");
    if (!nextRunAt) throw new Error("Missing next daily occurrence");
    const stored = async () => ({
      routine: await read.routine.findUniqueOrThrow({ where: { id: routineId } }),
      inbox: await read.goalInbox.findMany({ where: { goalId } }),
      runs: await read.run.findMany({
        where: { spaceId },
        select: { routineId: true, trigger: true, taskId: true },
      }),
      tasks: await read.task.findMany({ where: { spaceId }, select: { id: true } }),
    });
    const wake = () => executor.wakeRoutine(routineId, scheduledFor);
    return {
      goalId,
      routineId,
      membershipId: member.id,
      addGoal,
      addRoutine,
      stored,
      nextRunAt,
      enqueued,
      cancelled,
      signals,
      wake: options.tenant ? () => runAsTenant({ spaceId, userId }, wake) : wake,
    };
  }

  it("stores the scheduled instant once and schedules only the next calendar wake", async () => {
    const { goalId, routineId, wake, stored, nextRunAt, enqueued, cancelled, signals } =
      await fixture();
    const result: RoutineGoalWake | undefined = await wake();
    const eventKey = `routine-timer:${routineId}:2026-01-15T09:00:00.000Z`;
    const payloadHash = createHash("sha256").update(eventKey).digest("hex");
    expect(nextRunAt).toEqual(new Date("2026-01-16T09:00:00Z"));
    expect(await stored()).toMatchObject({
      routine: { nextRunAt, active: true },
      inbox: [
        {
          goalId,
          sourceId: routineId,
          epoch: 2n,
          seq: 1n,
          generation: 1n,
          eventKey,
          kind: "scheduled",
          state: "ready",
          sourceVersion: null,
          inputRef: null,
          payloadHash,
          receivedAt: expect.any(Date),
        },
      ],
      runs: [],
      tasks: [],
    });
    expect(result).toMatchObject({ nextRunAt, receipt: { ...accepted, payloadHash } });
    expect(enqueued).toEqual([expect.objectContaining(routineWakeupJob(routineId, nextRunAt))]);
    expect({ cancelled, signals }).toEqual({ cancelled: [], signals: [] });
  });

  it("replays the same occurrence across two rewinds and ignores a stale wake after advancement", async () => {
    const { routineId, wake, stored, nextRunAt, enqueued, cancelled, signals } = await fixture();
    const receipts = [await wake()];
    for (let i = 0; i < 2; i++) {
      await system.routine.update({ where: { id: routineId }, data: { nextRunAt: scheduledAt } });
      receipts.push(await wake());
    }
    const replay = { nextRunAt, receipt: { code: "replayed", seq: 1n, start: false } };
    expect(receipts).toMatchObject([{ nextRunAt, receipt: accepted }, replay, replay]);
    const before = await stored();
    expect(before).toMatchObject({
      routine: { nextRunAt },
      inbox: [{ seq: 1n, state: "ready" }],
      runs: [],
      tasks: [],
    });
    await expect(wake()).resolves.toBeUndefined();
    expect(await stored()).toEqual(before);
    expect(enqueued).toEqual(
      Array.from({ length: 3 }, () =>
        expect.objectContaining(routineWakeupJob(routineId, nextRunAt)),
      ),
    );
    expect({ cancelled, signals }).toEqual({ cancelled: [], signals: [] });
  });

  it("delivers from the routine owner's tenant without creating an ordinary Task or Run", async () => {
    const { wake, stored, nextRunAt, routineId } = await fixture({ tenant: true });
    expect(await isGoalWatch(reader.prisma, routineId)).toBe(true);
    const result: RoutineGoalWake | undefined = await wake();
    expect(await stored()).toMatchObject({
      routine: { nextRunAt },
      inbox: [{ sourceId: routineId, state: "ready" }],
      runs: [],
      tasks: [],
    });
    expect(result).toMatchObject({ nextRunAt, receipt: accepted });
  });

  for (const binding of ["absent", "disabled"] as const) {
    it(`creates one ordinary Task and Run when the binding is ${binding}`, async () => {
      const { wake, stored, routineId, nextRunAt, enqueued } = await fixture({
        unbound: binding === "absent",
      });
      if (binding === "disabled") {
        await system.goalSource.update({ where: { routineId }, data: { enabled: false } });
      }
      expect(await isGoalWatch(reader.prisma, routineId)).toBe(false);
      const result = await wake();
      const state = await stored();
      expect(state).toMatchObject({
        routine: { nextRunAt },
        inbox: [],
        runs: [{ routineId, trigger: "routine" }],
      });
      expect(state.tasks).toEqual([{ id: state.runs[0]?.taskId }]);
      expect(enqueued).toContainEqual(routineWakeupJob(routineId, nextRunAt));
      expect(result).toBeUndefined();
    });
  }

  async function expectRollback(
    { wake, stored, enqueued, cancelled, signals }: Awaited<ReturnType<typeof fixture>>,
    error: typeof IsolationError | Error,
  ) {
    await expect(wake()).rejects.toThrow(error);
    expect(await stored()).toMatchObject({
      routine: { nextRunAt: scheduledAt, lastRunAt: null, active: true },
      inbox: [],
      runs: [],
      tasks: [],
    });
    expect({ enqueued, cancelled, signals }).toEqual({ enqueued: [], cancelled: [], signals: [] });
  }

  it("rejects an enabled binding after its owner leaves the Space without advancing or firing", async () => {
    const test = await fixture();
    await system.spaceMember.delete({ where: { id: test.membershipId } });
    await expectRollback(test, IsolationError);
  });

  it("rejects an enabled binding after the routine moves to another owner without advancing or firing", async () => {
    const test = await fixture();
    const otherUserId = randomUUID();
    users.push(otherUserId);
    await system.user.create({
      data: {
        id: otherUserId,
        name: "Other member",
        email: `${otherUserId}@example.test`,
        emailVerified: false,
      },
    });
    // The routine now belongs to another member while its binding still names the former
    // owner's private goal.
    await system.routine.update({
      where: { id: test.routineId },
      data: { userId: otherUserId },
    });
    await expectRollback(test, IsolationError);
  });

  it("rolls back a bound occurrence when its source is not an append stream", async () => {
    const test = await fixture();
    await system.goalSource.update({
      where: { routineId: test.routineId },
      data: { mode: "delta" },
    });
    await expectRollback(
      test,
      new Error("A goal source that holds a routine must be an append source"),
    );
  });

  it("rolls back the routine claim without publishing when the event key is too long", async () => {
    const test = await fixture({ id: "r".repeat(180) });
    await expectRollback(test, new TypeError("An event key is at most 192 bytes"));
  });

  it("allows only one concurrent wake to deliver and schedule the next occurrence", async () => {
    const { wake, stored, routineId, nextRunAt, enqueued } = await fixture();
    const results = await Promise.all([wake(), wake()]);
    expect(await stored()).toMatchObject({
      routine: { nextRunAt },
      inbox: [{ seq: 1n, sourceId: routineId }],
      runs: [],
      tasks: [],
    });
    expect(results).toContain(undefined);
    expect(results).toContainEqual(
      expect.objectContaining({ nextRunAt, receipt: expect.objectContaining(accepted) }),
    );
    expect(enqueued).toEqual([expect.objectContaining(routineWakeupJob(routineId, nextRunAt))]);
  });

  it("retries as an ordinary wake when the binding moves away while the claim waits for the goal", async () => {
    const test = await fixture();
    const { goalId, routineId, nextRunAt } = test;
    const { routineId: movedTo } = await test.addRoutine(false);
    const holder = createDb(url!);
    let waking: Promise<RoutineGoalWake | undefined> = Promise.resolve(undefined);
    try {
      await asSystem(holder.prisma).$transaction(async (tx) => {
        const locked = await tx.$queryRaw<{ id: string }[]>`
          SELECT "id" FROM "goals" WHERE "id" = ${goalId} FOR UPDATE
        `;
        expect(locked[0]?.id).toBe(goalId);
        waking = test.wake();
        waking.catch(() => undefined);
        // The claim has read the binding without a lock and now waits for the goal row.
        await vi.waitFor(
          async () => {
            const waiting = await read.$queryRaw<{ count: bigint }[]>`
              SELECT count(*) AS "count" FROM "pg_stat_activity"
              WHERE "datname" = current_database() AND "wait_event_type" = 'Lock'
            `;
            expect(waiting[0]?.count).toBe(1n);
          },
          { timeout: 10_000 },
        );
        await tx.goalSource.update({ where: { routineId }, data: { routineId: movedTo } });
      });
    } finally {
      await holder.prisma.$disconnect();
      await holder.pool.end();
    }
    await expect(waking).resolves.toBeUndefined();
    const state = await test.stored();
    expect(state).toMatchObject({
      routine: { nextRunAt },
      inbox: [],
      runs: [{ routineId, trigger: "routine" }],
    });
    expect(state.tasks).toEqual([{ id: state.runs[0]?.taskId }]);
    expect(test.enqueued).toContainEqual(routineWakeupJob(routineId, nextRunAt));
    expect(
      await system.goalSource.findUnique({
        where: { goalId_sourceId: { goalId, sourceId: routineId } },
      }),
    ).toMatchObject({ routineId: movedTo });
  });

  it("preserves the binding and existing inbox of another goal in the same Space", async () => {
    const { wake, addRoutine, stored } = await fixture();
    const { goalId, routineId: sourceId } = await addRoutine(true);
    await system.$transaction((tx) =>
      receiveIn(
        tx,
        { goalId, sourceId, epoch: "2" },
        {
          goalId,
          sourceId,
          sourceEpoch: "2",
          eventKey: "earlier",
          kind: "scheduled",
          receivedAt: scheduledFor,
          payloadHash: "earlier",
          payloadRef: null,
          stream: { mode: "append" },
        },
      ),
    );
    const other = () =>
      read.goal.findUniqueOrThrow({
        where: { id: goalId },
        include: { sources: true, inbox: true },
      });
    const before = await other();
    expect(before).toMatchObject({ sources: [{ sourceId }], inbox: [{ eventKey: "earlier" }] });
    await wake();
    expect(await other()).toEqual(before);
    expect((await stored()).inbox).toHaveLength(1);
  });

  it("rolls back the claim when transactional wake registration fails and delivers on retry", async () => {
    const error = new Error("Wake registration failed");
    const test = await fixture({ enqueueError: error });
    await expectRollback(test, error);

    const { nextRunAt, routineId } = test;
    await expect(test.wake()).resolves.toMatchObject({ nextRunAt, receipt: accepted });
    expect(await test.stored()).toMatchObject({
      routine: { nextRunAt, lastRunAt: expect.any(Date) },
      inbox: [{ seq: 1n, sourceId: routineId }],
      runs: [],
      tasks: [],
    });
    expect(test.enqueued).toEqual([
      expect.objectContaining(routineWakeupJob(routineId, nextRunAt)),
    ]);
  });

  it("retries as an ordinary wake when the binding is repointed while the claim waits for the goal", async () => {
    const test = await fixture();
    const { goalId, routineId, nextRunAt } = test;
    const newGoalId = await test.addGoal();
    let waking: Promise<RoutineGoalWake | undefined> = Promise.resolve(undefined);
    try {
      await read.$transaction(
        async (tx) => {
          const locked = await tx.$queryRaw<{ id: string; pid: number }[]>`
          SELECT "id", pg_backend_pid() AS pid FROM "goals" WHERE "id" = ${goalId} FOR UPDATE
        `;
          const row = locked[0];
          if (!row) throw new Error("Missing goal to lock");
          waking = test.wake();
          waking.catch(() => undefined);
          await vi.waitFor(
            async () => {
              const waiting = await system.$queryRaw<{ pid: number }[]>`
              SELECT pid FROM pg_stat_activity
              WHERE datname = current_database() AND wait_event_type = 'Lock'
                AND ${row.pid}::int = ANY(pg_blocking_pids(pid))
            `;
              expect(waiting).toHaveLength(1);
            },
            { timeout: 10_000 },
          );
          await tx.goalSource.update({ where: { routineId }, data: { goalId: newGoalId } });
        },
        { timeout: 15_000 },
      );
      await expect(waking).resolves.toBeUndefined();
    } finally {
      await waking.catch(() => undefined);
    }
    const state = await test.stored();
    expect(state).toMatchObject({
      routine: { nextRunAt },
      inbox: [],
      runs: [{ routineId, trigger: "routine" }],
    });
    expect(state.tasks).toEqual([{ id: state.runs[0]?.taskId }]);
    expect(await read.goalInbox.count({ where: { goalId: newGoalId } })).toBe(0);
    const routineWakes = test.enqueued.filter((job) => job.name === "routine.wakeup");
    expect(routineWakes).toEqual([routineWakeupJob(routineId, nextRunAt)]);
  });

  it("accepts a bound one-shot once, deactivates it and cancels the wakeup", async () => {
    const { wake, stored, routineId, enqueued, cancelled } = await fixture({ crons: ["@once"] });
    const result = await wake();
    expect(await stored()).toMatchObject({
      routine: { nextRunAt: null, active: false },
      inbox: [{ state: "ready" }],
      runs: [],
      tasks: [],
    });
    expect(result).toMatchObject({ nextRunAt: null, receipt: accepted });
    expect(enqueued).toEqual([]);
    expect(cancelled).toEqual([routineJobKey(routineId)]);
  });
});
