import { randomBytes, randomUUID } from "node:crypto";
import { goalJobKey } from "@rakazo/adapter-kit";
import { normalizeCreateGoal } from "@rakazo/contracts";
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
import { createGoalTimers, FollowUpWakes } from "./timer.js";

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

  function trackBackup(
    { goalId, timerId }: { goalId: string; timerId: string },
    generation: string,
  ) {
    keys.add(goalJobKey({ stage: "timer", workId: `${goalId}/${timerId}`, generation }).key);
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

  it.each(["keep", "refresh"] as const)(
    "applies pause once and fences timer wakes when the continuation chooses to %s",
    async (strategy) => {
      const scope = { spaceId, userId };
      const intent = normalizeCreateGoal(
        {
          commandId: randomUUID(),
          botId,
          threadId,
          instruction: "Watch for a supplier quote",
          sourceSelections: [bindingRef],
          policySelection: { mode: "read" },
          budgetSelection: { capMicros: "0", currency: "USD" },
          schedule: { zone: "UTC", at: "09:00" },
        },
        [],
      );
      const now = () => new Date("2026-01-16T08:00:00.000Z");
      const activation = createGoalActivation(publisher, new FollowUpWakes({ due: vi.fn() }), now);
      const timers = createGoalTimers(publisher, now);
      const { goals } = createGoalDb(db.prisma);
      const { goal, wake } = await runAsTenant(scope, () =>
        db.prisma.$transaction(async (tx) => {
          const goal = await goals.createIn(tx, scope, intent);
          const timer = { goalId: goal.id, timerId: bindingRef, zone: "UTC" };
          trackBackup(timer, "1");
          const wake = await runAsSystemInTransaction(tx, "arm the validated test timer", () =>
            activation.armInitialGoalIn(tx, timer, firstAt),
          );
          return { goal, wake };
        }),
      );
      const { goalId, timerId } = wake;
      const where = { goalId_timerId: { goalId, timerId } };
      const readTimer = () => observed.goalTimer.findUniqueOrThrow({ where });
      const readAuthority = () =>
        observed.goalSource.findUniqueOrThrow({
          where: { goalId_sourceId: { goalId, sourceId: timerId } },
          select: { epoch: true, bindingRef: true, goal: { select: { grantEpoch: true } } },
        });
      const firstAuthority = await readAuthority();
      const readEffects = async () => ({
        timer: await observed.$queryRaw`
          SELECT *, xmin::text AS "rowVersion" FROM goal_timers
          WHERE "goalId" = ${goalId} AND "timerId" = ${timerId}
        `,
        batches: await observed.goalBatch.findMany({
          where: { goalId },
          orderBy: { batchId: "asc" },
        }),
        runs: await observed.run.findMany({ where: { spaceId }, orderBy: { id: "asc" } }),
      });
      const fire = (wake: FollowUpWake) =>
        system.$transaction((tx) => timers.fireIn(tx, wake, wake.version, wake.scheduledFor));

      type Continuation = NonNullable<Parameters<typeof createGoalDb<FollowUpWake | undefined>>[1]>;
      const afterControlIn = vi.fn<Continuation["afterControlIn"]>(async (tx, change, [active]) => {
        if (
          strategy !== "refresh" ||
          change.kind !== "command" ||
          change.op === "stop" ||
          !active
        ) {
          return undefined;
        }
        const { goalId, timerId, zone, version, scheduledFor } = active;
        const timer = { goalId, timerId, zone };
        trackBackup(timer, String(BigInt(version) + 1n));
        return runAsSystemInTransaction(tx, "refresh the validated test timer", () =>
          timers.armFollowUpIn(tx, timer, version, scheduledFor),
        );
      });
      const controlled = createGoalDb(db.prisma, { afterControlIn }).goals;
      const pause = {
        goalId,
        commandId: randomUUID(),
        expectedRevision: goal.revision,
        op: "pause",
      } as const;
      const paused = await controlled.command(scope, pause);
      expect(paused.receipt.code).toBe("applied");
      expect(afterControlIn).toHaveBeenCalledExactlyOnceWith(
        expect.anything(),
        expect.objectContaining({ kind: "command", op: "pause", goalId }),
        [{ ...wake, zone: "UTC" }],
      );
      const authority = await readAuthority();
      expect(authority).toEqual({
        ...firstAuthority,
        goal: { grantEpoch: firstAuthority.goal.grantEpoch + 1n },
      });
      const beforeFire = await readEffects();
      expect(await fire(wake)).toBe("stale");
      expect(await readEffects()).toEqual(beforeFire);
      const replay = await controlled.command(scope, pause);
      expect(replay.receipt.code).toBe("replayed");
      expect(replay).not.toHaveProperty("continued");
      expect(afterControlIn).toHaveBeenCalledTimes(1);
      expect(await readEffects()).toEqual(beforeFire);

      let revision = paused.receipt.revision;
      if (strategy === "refresh") {
        const refreshed = { ...wake, version: "2" };
        expect(paused.continued).toEqual(refreshed);
        expect(await readTimer()).toMatchObject({
          state: "armed",
          version: 2n,
          dueAt: firstAt,
          sourceEpoch: authority.epoch,
          grantEpoch: authority.goal.grantEpoch,
          bindingRef: authority.bindingRef,
        });
        expect(await fire(refreshed)).toBe("stale");
        expect(await readEffects()).toEqual(beforeFire);
        const resumed = await controlled.command(scope, {
          goalId,
          commandId: randomUUID(),
          expectedRevision: revision,
          op: "resume",
        });
        expect(resumed.receipt.code).toBe("applied");
        const resumedWake = { ...wake, version: "3" };
        expect(resumed.continued).toEqual(resumedWake);
        expect(resumed.wake).toMatchObject({ goalId, generation: expect.any(BigInt) });
        keys.add(
          goalJobKey({
            stage: "attempt",
            workId: goalId,
            generation: String(resumed.wake!.generation),
          }).key,
        );
        expect(await fire(resumedWake)).toBe("accepted");
        expect(await readTimer()).toMatchObject({ version: 3n, state: "fired" });
        revision = resumed.receipt.revision;
      }

      const stopped = await controlled.command(scope, {
        goalId,
        commandId: randomUUID(),
        expectedRevision: revision,
        op: "stop",
      });
      expect(stopped.receipt.code).toBe("applied");
      expect(afterControlIn).toHaveBeenLastCalledWith(
        expect.anything(),
        expect.objectContaining({ kind: "command", op: "stop", goalId }),
        [],
      );
      if (strategy === "keep") {
        expect(await readTimer()).toMatchObject({ version: 1n, state: "cancelled" });
      }
    },
  );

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
