import { randomBytes, randomUUID } from "node:crypto";
import { goalJobKey } from "@rakazo/adapter-kit";
import { normalizeCreateGoal } from "@rakazo/contracts";
import { deferred } from "@rakazo/core/test-async";
import type { Prisma } from "@rakazo/db";
import {
  asSystem,
  createDb,
  createGoalDb,
  LocalKeyProvider,
  runAsSystemInTransaction,
  runAsTenant,
} from "@rakazo/db";
import { unwrapJobPayload } from "@rakazo/logging";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { GraphileJobPublisher } from "../runs/wakeups/wakeup.js";
import { createGoalActivation } from "./activate.js";
import type { FollowUpWake } from "./timer.js";
import { createGoalTimers, FollowUpTimerConflictError, FollowUpWakes } from "./timer.js";

const firstAt = new Date("2026-01-16T09:00:00.123Z");
const databaseUrl = process.env.DATABASE_URL;
const describePostgres =
  process.env.VERIFY_DATABASE === "1" && databaseUrl ? describe : describe.skip;

describePostgres("goal activation adapter (PostgreSQL)", () => {
  const db = createDb(databaseUrl!, {
    encryptContent: true,
    keyProvider: new LocalKeyProvider([{ id: "activation-test", key: randomBytes(32) }]),
  });
  const observer = createDb(databaseUrl!);
  const system = asSystem(db.prisma);
  const observed = asSystem(observer.prisma);
  const publisher = new GraphileJobPublisher(db.pool);
  const organizationId = randomUUID();
  const spaceId = randomUUID();
  const userId = randomUUID();
  const membershipId = randomUUID();
  const scope = { spaceId, userId };
  const { goals } = createGoalDb(db.prisma);
  const keys = new Set<string>();
  let botId: string;
  let threadId: string;
  let bindingRef: string;

  beforeAll(async () => {
    await system.organization.create({
      data: { id: organizationId, name: "Activation", slug: organizationId, createdAt: firstAt },
    });
    await system.space.create({ data: { id: spaceId, organizationId, name: "Goals" } });
    await system.user.create({
      data: { id: userId, name: "Ada", email: `${userId}@example.test` },
    });
    await system.member.create({
      data: { id: randomUUID(), organizationId, userId, role: "owner", createdAt: firstAt },
    });
    await system.spaceMember.create({
      data: {
        id: membershipId,
        organizationId,
        spaceId,
        userId,
        role: "owner",
        createdAt: firstAt,
      },
    });
    botId = (await system.bot.create({ data: { spaceId, userId, name: "Planner", color: "blue" } }))
      .id;
    threadId = (
      await system.thread.create({
        data: { spaceId, userId, memberBotId: botId, memberUserId: userId },
      })
    ).id;
    bindingRef = (
      await system.connection.create({
        data: {
          spaceId,
          userId,
          connectorId: "mail",
          provider: "imap",
          displayName: "Inbox",
          status: "connected",
        },
      })
    ).id;
  });

  afterAll(async () => {
    try {
      for (const key of keys) await publisher.cancel(key);
      await system.goal.deleteMany({ where: { spaceId } });
      await system.organization.deleteMany({ where: { id: organizationId } });
      await system.user.deleteMany({ where: { id: userId } });
    } finally {
      await publisher.close();
      await db.prisma.$disconnect();
      await observer.prisma.$disconnect();
      await db.pool.end();
      await observer.pool.end();
    }
  });

  async function newTimer() {
    const goalId = randomUUID();
    const timerId = "once";
    await system.goal.create({
      data: {
        id: goalId,
        spaceId,
        ownerId: userId,
        membershipId,
        botId,
        threadId,
        creationKey: goalId,
        creationHash: goalId,
        instructionRef: "fixture-instruction",
        policyRef: "read",
        sources: { create: { sourceId: timerId, bindingRef, mode: "append" } },
      },
    });
    const job = goalJobKey({ stage: "timer", workId: `${goalId}/${timerId}`, generation: "1" });
    keys.add(job.key);
    return { timer: { goalId, timerId, zone: "UTC" }, job };
  }

  async function readJobs(key: string) {
    const { rows } = await observer.pool.query<{
      key: string;
      identifier: string;
      runAt: Date;
      payload: unknown;
    }>(
      `select j.key, t.identifier, j.run_at as "runAt", j.payload
       from graphile_worker._private_jobs j
       join graphile_worker._private_tasks t on t.id = j.task_id
       where j.key = $1`,
      [key],
    );
    return rows.map((row) => ({ ...row, payload: unwrapJobPayload(row.payload).payload }));
  }

  it("commits one timer and one same-generation backup using one clock snapshot", async () => {
    const { timer, job } = await newTimer();
    let clock = Date.parse("2026-01-16T08:00:00.000Z");
    const now = vi.fn(() => {
      const snapshot = new Date(clock);
      clock += 5_000;
      return snapshot;
    });
    const wakes = new FollowUpWakes({ due: vi.fn() });
    const activation = createGoalActivation(publisher, wakes, now);
    const wake = await system.$transaction((tx) => activation.armInitialGoalIn(tx, timer, firstAt));
    expect(wake).toEqual({
      goalId: timer.goalId,
      timerId: timer.timerId,
      version: "1",
      scheduledFor: firstAt,
    });
    expect(now).toHaveBeenCalledTimes(1);
    const rows = await observed.goalTimer.findMany({ where: { goalId: timer.goalId } });
    expect(rows).toMatchObject([{ ...timer, version: 1n, dueAt: firstAt, state: "armed" }]);
    expect(await readJobs(job.key)).toEqual([
      {
        key: job.key,
        identifier: "goal.recover",
        runAt: new Date(firstAt.getTime() + 30_000),
        payload: job.payload,
      },
    ]);
  });

  it("rolls back the timer and backup when enqueue throws after writing the job", async () => {
    const { timer, job } = await newTimer();
    const failed = new Error("backup write interrupted");
    const activation = createGoalActivation(
      {
        async enqueueIn(tx, input) {
          await publisher.enqueueIn(tx, input);
          throw failed;
        },
        cancelIn: publisher.cancelIn.bind(publisher),
      },
      new FollowUpWakes({ due: vi.fn() }),
    );
    await expect(
      system.$transaction((tx) => activation.armInitialGoalIn(tx, timer, firstAt)),
    ).rejects.toBe(failed);
    expect(await observed.goalTimer.count({ where: { goalId: timer.goalId } })).toBe(0);
    expect(await readJobs(job.key)).toEqual([]);
  });

  const beforeFirstAt = () => new Date(firstAt.getTime() - 60_000);

  function draft() {
    return normalizeCreateGoal(
      {
        commandId: randomUUID(),
        botId,
        threadId,
        instruction: "Watch the inbox",
        sourceSelections: [bindingRef],
        policySelection: { mode: "read" },
        budgetSelection: { capMicros: "0", currency: "USD" },
        schedule: { zone: "UTC", at: "09:00" },
      },
      [],
    );
  }

  function backupFor(goalId: string, version: string) {
    const job = goalJobKey({
      stage: "timer",
      workId: `${goalId}/${bindingRef}`,
      generation: version,
    });
    keys.add(job.key);
    return {
      ...job,
      identifier: "goal.recover",
      runAt: new Date(firstAt.getTime() + 30_000),
    };
  }

  function tenantTransaction<T>(work: (tx: Prisma.TransactionClient) => Promise<T>) {
    return runAsTenant(scope, () => db.prisma.$transaction(work));
  }

  async function createAndArm(
    tx: Prisma.TransactionClient,
    intent: ReturnType<typeof draft>,
    activation: ReturnType<typeof createGoalActivation>,
  ) {
    const goal = await goals.createIn(tx, scope, intent);
    backupFor(goal.id, "1");
    const wake = await runAsSystemInTransaction(tx, "arm the validated goal timer", () =>
      activation.armInitialGoalIn(
        tx,
        { goalId: goal.id, timerId: bindingRef, zone: "UTC" },
        firstAt,
      ),
    );
    return { goal, wake };
  }

  function readCreated(commandId: string) {
    return observed.goal.findMany({
      where: { spaceId, ownerId: userId, creationKey: commandId },
      include: { sources: { include: { timer: true } } },
    });
  }

  function expectCreated(rows: Awaited<ReturnType<typeof readCreated>>, goalId: string) {
    expect(rows).toMatchObject([
      {
        id: goalId,
        membershipId,
        sources: [
          {
            bindingRef,
            timer: {
              goalId,
              timerId: bindingRef,
              zone: "UTC",
              version: 1n,
              dueAt: firstAt,
              state: "armed",
            },
          },
        ],
      },
    ]);
  }

  it("commits the member goal, source, real initial timer and keyed backup together", async () => {
    const intent = draft();
    const activation = createGoalActivation(publisher, { register: vi.fn() }, beforeFirstAt);
    const { goal, wake } = await tenantTransaction((tx) => createAndArm(tx, intent, activation));
    expect(wake).toEqual({
      goalId: goal.id,
      timerId: bindingRef,
      version: "1",
      scheduledFor: firstAt,
    });
    expectCreated(await readCreated(intent.commandId), goal.id);
    const backup = backupFor(goal.id, "1");
    expect(await readJobs(backup.key)).toEqual([backup]);
  });

  it("rolls back the member goal, source, real initial timer and backup after enqueue", async () => {
    const intent = draft();
    const failure = new Error("backup write interrupted");
    const enqueueIn = vi.fn<GraphileJobPublisher["enqueueIn"]>(async (tx, input) => {
      await publisher.enqueueIn(tx, input);
      throw failure;
    });
    const activation = createGoalActivation(
      { enqueueIn, cancelIn: publisher.cancelIn.bind(publisher) },
      { register: vi.fn() },
      beforeFirstAt,
    );
    const before = new Set(keys);
    await expect(tenantTransaction((tx) => createAndArm(tx, intent, activation))).rejects.toBe(
      failure,
    );
    expect(await readCreated(intent.commandId)).toEqual([]);
    const [key] = [...keys].filter((candidate) => !before.has(candidate));
    expect(enqueueIn).toHaveBeenCalledOnce();
    expect(enqueueIn.mock.calls[0]?.[1].replaceKey).toBe(key);
    expect(await readJobs(key!)).toEqual([]);
  });

  it("rejects the second real arm when both member transactions saw an absent creation key", async () => {
    const intent = draft();
    const bothRead = deferred<void>();
    let readers = 0;
    const activation = createGoalActivation(publisher, { register: vi.fn() }, beforeFirstAt);
    const attempt = () =>
      tenantTransaction(async (tx) => {
        const old = await tx.goal.findUnique({
          where: {
            spaceId_ownerId_creationKey: {
              spaceId,
              ownerId: userId,
              creationKey: intent.commandId,
            },
          },
        });
        expect(old).toBeNull();
        readers += 1;
        if (readers === 2) bothRead.resolve();
        await bothRead.promise;
        return createAndArm(tx, intent, activation);
      });
    const results = await Promise.allSettled([attempt(), attempt()]);
    const committed = results.filter((result) => result.status === "fulfilled");
    const rejected = results.filter((result) => result.status === "rejected");
    expect(committed).toHaveLength(1);
    expect(rejected).toHaveLength(1);
    expect(rejected[0]?.reason).toBeInstanceOf(FollowUpTimerConflictError);
    expect(rejected[0]?.reason).toMatchObject({ kind: "CONFLICT" });
    const goalId = committed[0]!.value.goal.id;
    expectCreated(await readCreated(intent.commandId), goalId);
    const backup = backupFor(goalId, "1");
    expect(await readJobs(backup.key)).toEqual([backup]);
  });

  it("rearms the real timer in the pause continuation and cancels it on stop", async () => {
    const activation = createGoalActivation(publisher, { register: vi.fn() }, beforeFirstAt);
    const { goal, wake } = await tenantTransaction((tx) => createAndArm(tx, draft(), activation));
    const goalId = goal.id;
    const initialBackup = backupFor(goalId, "1");
    expect(await readJobs(initialBackup.key)).toEqual([initialBackup]);
    const enqueueIn = vi.fn(publisher.enqueueIn.bind(publisher));
    const timers = createGoalTimers(
      { enqueueIn, cancelIn: publisher.cancelIn.bind(publisher) },
      beforeFirstAt,
    );
    type Continuation = NonNullable<Parameters<typeof createGoalDb<FollowUpWake | undefined>>[1]>;
    const afterControlIn = vi.fn<Continuation["afterControlIn"]>(async (tx, _change, [timer]) => {
      if (!timer) return undefined;
      const { goalId, timerId, zone, version, scheduledFor } = timer;
      return runAsSystemInTransaction(tx, "rearm the paused goal timer", () =>
        timers.armFollowUpIn(tx, { goalId, timerId, zone }, version, scheduledFor),
      );
    });
    const controlled = createGoalDb(db.prisma, { afterControlIn }).goals;
    const pause = {
      goalId,
      commandId: randomUUID(),
      expectedRevision: goal.revision,
      op: "pause",
    } as const;
    const applied = await controlled.command(scope, pause);
    expect(applied.receipt.code).toBe("applied");
    expect(applied.continued).toEqual({ ...wake, version: "2" });
    expect(afterControlIn).toHaveBeenCalledExactlyOnceWith(
      expect.anything(),
      expect.objectContaining({ kind: "command", op: "pause", goalId }),
      [{ ...wake, zone: "UTC" }],
    );
    const where = { goalId_timerId: { goalId, timerId: bindingRef } };
    expect(await observed.goalTimer.findUnique({ where })).toMatchObject({
      version: 2n,
      dueAt: firstAt,
      state: "armed",
    });
    const nextBackup = backupFor(goalId, "2");
    expect(await readJobs(nextBackup.key)).toEqual([nextBackup]);
    expect(await readJobs(initialBackup.key)).toEqual([]);
    const replay = await controlled.command(scope, pause);
    expect(replay.receipt.code).toBe("replayed");
    expect(replay).not.toHaveProperty("continued");
    expect(afterControlIn).toHaveBeenCalledOnce();
    const stopped = await controlled.command(scope, {
      goalId,
      commandId: randomUUID(),
      expectedRevision: applied.receipt.revision,
      op: "stop",
    });
    expect(stopped.receipt.code).toBe("applied");
    expect(afterControlIn).toHaveBeenCalledTimes(2);
    expect(afterControlIn).toHaveBeenNthCalledWith(
      2,
      expect.anything(),
      expect.objectContaining({ kind: "command", op: "stop", goalId }),
      [],
    );
    expect(enqueueIn).toHaveBeenCalledOnce();
    expect(await observed.goalTimer.findUnique({ where })).toMatchObject({ state: "cancelled" });
  });
});

describe("goal activation registration", () => {
  const wake = { goalId: "goal", timerId: "source", version: "1", scheduledFor: firstAt };

  function registration() {
    const due = vi.fn();
    const setTimer = vi.fn<(fire: () => void, delay: number) => ReturnType<typeof setTimeout>>();
    const clearTimer = vi.fn<typeof clearTimeout>();
    const wakes = new FollowUpWakes({ due, setTimer, clearTimer, now: () => firstAt });
    const activation = createGoalActivation({ enqueueIn: vi.fn(), cancelIn: vi.fn() }, wakes);
    return { activation, setTimer, due };
  }

  it("registers between two matching reads and returns the fresh result", async () => {
    const { activation, setTimer } = registration();
    const fresh = { ...wake, scheduledFor: new Date(firstAt) };
    const read = vi
      .fn<() => Promise<typeof wake>>()
      .mockImplementationOnce(async () => {
        expect(setTimer).not.toHaveBeenCalled();
        return fresh;
      })
      .mockImplementationOnce(async () => {
        expect(setTimer).toHaveBeenCalledOnce();
        return fresh;
      });
    expect(await activation.registerGoalActivation(wake, read)).toBe(fresh);
    expect(read.mock.calls).toEqual([[wake], [wake]]);
  });

  it.each([
    ["missing", undefined],
    ["other goal", { ...wake, goalId: "other" }],
    ["other timer", { ...wake, timerId: "other" }],
    ["other version", { ...wake, version: "2" }],
    ["one millisecond later", { ...wake, scheduledFor: new Date(firstAt.getTime() + 1) }],
  ])("does not set an alarm when the first read is %s", async (_name, initial) => {
    const { activation, setTimer } = registration();
    const read = vi.fn(async () => initial);
    expect(await activation.registerGoalActivation(wake, read)).toBeUndefined();
    expect(read).toHaveBeenCalledExactlyOnceWith(wake);
    expect(setTimer).not.toHaveBeenCalled();
  });

  it("returns no registration but leaves the pending callback if the second read differs", async () => {
    const { activation, setTimer, due } = registration();
    const read = vi
      .fn<() => Promise<typeof wake>>()
      .mockResolvedValueOnce(wake)
      .mockResolvedValueOnce({ ...wake, version: "2" });
    expect(await activation.registerGoalActivation(wake, read)).toBeUndefined();
    expect(read).toHaveBeenCalledTimes(2);
    expect(setTimer).toHaveBeenCalledOnce();
    const callback = setTimer.mock.calls[0]![0];
    callback();
    expect(due).toHaveBeenCalledExactlyOnceWith(
      { goalId: wake.goalId, timerId: wake.timerId },
      wake.version,
      firstAt,
    );
  });
});
