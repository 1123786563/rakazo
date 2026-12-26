import { randomUUID } from "node:crypto";
import { goalJobKey } from "@rakazo/adapter-kit";
import { asSystem, createDb } from "@rakazo/db";
import { unwrapJobPayload } from "@rakazo/logging";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { GraphileJobPublisher } from "../runs/wakeups/wakeup.js";
import { createGoalActivation } from "./activate.js";
import { FollowUpWakes } from "./timer.js";

const firstAt = new Date("2026-01-16T09:00:00.123Z");
const databaseUrl = process.env.DATABASE_URL;
const describePostgres =
  process.env.VERIFY_DATABASE === "1" && databaseUrl ? describe : describe.skip;

describePostgres("goal activation adapter (PostgreSQL)", () => {
  const db = createDb(databaseUrl!);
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
