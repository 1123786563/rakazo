import { randomBytes, randomUUID } from "node:crypto";
import { goalJobKey } from "@rakazo/adapter-kit";
import { GraphileJobPublisher } from "@rakazo/adapters";
import { normalizeCreateGoal } from "@rakazo/contracts";
import { ClientError } from "@rakazo/core";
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
import { createGoalActivation } from "../../../../packages/adapters/src/goals/activate.js";
import { FollowUpWakes } from "../../../../packages/adapters/src/goals/timer.js";
import { createActivateGoal } from "./create.js";

const databaseUrl = process.env.DATABASE_URL;
const describePostgres =
  process.env.VERIFY_DATABASE === "1" && databaseUrl ? describe : describe.skip;

const firstAt = new Date("2026-01-15T09:00:00.000Z");
const backupAt = new Date("2026-01-15T09:00:30.000Z");

describePostgres("confirmed goal activation (PostgreSQL)", () => {
  const writer = createDb(databaseUrl!, {
    encryptContent: true,
    keyProvider: new LocalKeyProvider([{ id: "activation-test", key: randomBytes(32) }]),
  });
  const { goals } = createGoalDb(writer.prisma);
  const reader = createDb(databaseUrl!);
  const system = asSystem(writer.prisma);
  const observed = asSystem(reader.prisma);
  const publisher = new GraphileJobPublisher(writer.pool);
  const organizationId = randomUUID();
  const spaceId = randomUUID();
  const userId = randomUUID();
  const membershipId = randomUUID();
  const scope = { spaceId, userId };
  const connectionIds: string[] = [];
  const backupKeys = new Set<string>();
  let botId: string;
  let threadId: string;

  beforeAll(async () => {
    await system.organization.create({
      data: {
        id: organizationId,
        name: "Activation test",
        slug: organizationId,
        createdAt: firstAt,
      },
    });
    await system.space.create({ data: { id: spaceId, organizationId, name: "Goals" } });
    await system.user.create({
      data: { id: userId, name: "Planner owner", email: `${userId}@example.test` },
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
    const bot = await system.bot.create({
      data: { spaceId, userId, name: "Planner", color: "blue" },
    });
    botId = bot.id;
    const thread = await system.thread.create({
      data: { spaceId, userId, memberBotId: botId, memberUserId: userId },
    });
    threadId = thread.id;
    for (const displayName of ["Quote one", "Quote two", "Quote three"]) {
      const connection = await system.connection.create({
        data: {
          spaceId,
          userId,
          connectorId: "mail",
          provider: "imap",
          displayName,
          status: "connected",
        },
      });
      connectionIds.push(connection.id);
    }
  });

  afterAll(async () => {
    try {
      for (const key of backupKeys) await publisher.cancel(key);
      await system.goal.deleteMany({ where: { spaceId } });
      await system.organization.deleteMany({ where: { id: organizationId } });
      await system.user.deleteMany({ where: { id: userId } });
    } finally {
      await Promise.all([writer.prisma.$disconnect(), reader.prisma.$disconnect()]);
      await Promise.all([writer.pool.end(), reader.pool.end()]);
    }
  });

  function draft() {
    const intent = normalizeCreateGoal(
      {
        commandId: randomUUID(),
        botId,
        threadId,
        instruction: "Watch three supplier quotes",
        sourceSelections: connectionIds,
        policySelection: { mode: "read" },
        budgetSelection: { capMicros: "0", currency: "USD" },
        schedule: { zone: "UTC", at: "09:00" },
      },
      [],
    );
    return { scope, intent, firstAt, grantRef: `test-read-grant-${membershipId}` };
  }

  function transaction<T>(work: (tx: Prisma.TransactionClient) => Promise<T>): Promise<T> {
    return runAsTenant(scope, () => writer.prisma.$transaction(work));
  }

  async function readActivation(commandId: string) {
    return observed.goal.findMany({
      where: { spaceId, ownerId: userId, creationKey: commandId },
      include: {
        sources: { include: { timer: true } },
        journals: { orderBy: { commandKey: "asc" } },
      },
    });
  }

  async function readBackup(key: string) {
    const { rows } = await reader.pool.query<{
      identifier: string;
      key: string;
      runAt: Date;
      payload: unknown;
    }>(
      `select t.identifier, j.key, j.run_at as "runAt", j.payload
       from graphile_worker._private_jobs j
       join graphile_worker._private_tasks t on t.id = j.task_id
       where j.key = $1`,
      [key],
    );
    return rows.map((row) => ({ ...row, payload: unwrapJobPayload(row.payload).payload }));
  }

  async function counts() {
    const own = { goal: { spaceId } };
    const [goals, bindings, receipts, timers, runs] = await Promise.all([
      observed.goal.count({ where: { spaceId } }),
      observed.goalSource.count({ where: own }),
      observed.goalJournal.count({ where: own }),
      observed.goalTimer.count({ where: { source: own } }),
      observed.run.count({ where: { spaceId } }),
    ]);
    return { goals, bindings, receipts, timers, runs };
  }

  function activation({
    failBackup = false,
    afterLookup,
  }: {
    failBackup?: boolean;
    afterLookup?: (exists: boolean) => Promise<void>;
  } = {}) {
    const backupError = new Error("First backup failed after enqueue");
    const reachedDue = vi.fn();
    const now = () => new Date("2026-01-15T08:59:00.000Z");
    const wakes = new FollowUpWakes({ due: reachedDue });
    const registered = vi.spyOn(wakes, "register");
    const enqueueIn = vi.fn<GraphileJobPublisher["enqueueIn"]>(async (tx, input) => {
      if (input.replaceKey) backupKeys.add(input.replaceKey);
      await publisher.enqueueIn(tx, input);
      if (failBackup) throw backupError;
    });
    const adapter = createGoalActivation(
      { enqueueIn, cancelIn: publisher.cancelIn.bind(publisher) },
      wakes,
      now,
    );
    const createIn = vi.fn<Parameters<typeof createActivateGoal>[0]["createIn"]>(
      async (tx, caller, intent) => {
        const old = await tx.goal.findUnique({
          where: {
            spaceId_ownerId_creationKey: {
              spaceId: caller.spaceId,
              ownerId: caller.userId,
              creationKey: intent.commandId,
            },
          },
          select: { grantEpoch: true },
        });
        await afterLookup?.(old !== null);
        const goal = await goals.createIn(tx, caller, intent);
        if (!old) return { goal, created: true };

        const armed = await tx.goalTimer.findFirst({
          where: { goalId: goal.id, state: "armed" },
          orderBy: [{ dueAt: "asc" }, { timerId: "asc" }],
        });
        // Stop leaves the cancelled row and its due instant available for comparison.
        const timer =
          armed ??
          (await tx.goalTimer.findFirstOrThrow({
            where: { goalId: goal.id },
            orderBy: [{ dueAt: "asc" }, { timerId: "asc" }],
          }));
        const receipt = await tx.goalJournal.findFirstOrThrow({
          where: { goalId: goal.id, subjectRef: { not: null } },
        });
        if (!receipt.subjectRef) throw new Error("Missing fixture grant");
        return {
          goal,
          created: false,
          registration: {
            firstAt: timer.dueAt,
            grantRef: receipt.subjectRef,
            wake:
              armed?.version === 1n && old.grantEpoch === 1n
                ? {
                    goalId: goal.id,
                    timerId: armed.timerId,
                    version: "1",
                    scheduledFor: armed.dueAt,
                  }
                : null,
          },
        };
      },
    );
    // The baseline has no grant store. Append a separate receipt alongside the real create receipt.
    const recordGrantIn = vi.fn<Parameters<typeof createActivateGoal>[0]["recordGrantIn"]>(
      async (tx, { intent, grantRef }, goal) => {
        await tx.goalJournal.create({
          data: {
            goalId: goal.id,
            commandKey: randomUUID(),
            revision: goal.revision,
            inputHash: intent.commandId,
            actorKind: "member",
            disposition: "applied",
            subjectRef: grantRef,
          },
        });
      },
    );
    const armInitialGoalIn = vi.fn<Parameters<typeof createActivateGoal>[0]["armInitialGoalIn"]>(
      (tx, timer, dueAt) =>
        runAsSystemInTransaction(tx, "arm the validated activation timer", () =>
          adapter.armInitialGoalIn(tx, timer, dueAt),
        ),
    );
    const activateGoalIn = createActivateGoal({ createIn, recordGrantIn, armInitialGoalIn });

    const activate = (
      input: ReturnType<typeof draft>,
      enabled: Parameters<typeof activateGoalIn>[2] = ["read"],
    ) => transaction((tx) => activateGoalIn(tx, input, enabled));

    return {
      activate,
      adapter,
      armInitialGoalIn,
      backupError,
      createIn,
      enqueueIn,
      reachedDue,
      recordGrantIn,
      registered,
      wakes,
    };
  }

  it("commits the three bindings, first instant and same-generation backup before scheduling", async () => {
    const input = draft();
    const harness = activation();
    vi.useFakeTimers({ toFake: ["Date", "setTimeout", "clearTimeout"] });
    vi.setSystemTime(new Date("2026-01-15T08:59:00.000Z"));
    try {
      const result = await harness.activate(input);
      const timerId = [...connectionIds].sort()[0];
      expect(result.wake).toEqual({
        goalId: result.goal.id,
        timerId,
        version: "1",
        scheduledFor: firstAt,
      });
      expect(harness.registered).not.toHaveBeenCalled();
      const rows = await readActivation(input.intent.commandId);
      expect(rows).toHaveLength(1);
      const [goal] = rows;
      expect(goal).toMatchObject({ id: result.goal.id, membershipId, threadId, grantEpoch: 1n });
      expect(goal!.sources.map((source) => source.bindingRef).sort()).toEqual(
        [...connectionIds].sort(),
      );
      expect(goal!.creationHash).toMatch(/^[a-f0-9]{64}$/);
      expect(goal!.instructionRef).not.toContain(input.intent.instruction);
      expect(goal!.journals).toHaveLength(2);
      expect(goal!.journals).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            commandKey: input.intent.commandId,
            inputHash: goal!.creationHash,
          }),
          expect.objectContaining({ subjectRef: input.grantRef }),
        ]),
      );
      expect(goal!.sources.flatMap(({ timer }) => (timer ? [timer] : []))).toEqual([
        {
          goalId: result.goal.id,
          timerId,
          version: 1n,
          dueAt: firstAt,
          zone: "UTC",
          state: "armed",
        },
      ]);
      const { key, payload } = goalJobKey({
        stage: "timer",
        workId: `${result.goal.id}/${timerId}`,
        generation: "1",
      });
      expect(await readBackup(key)).toEqual([
        { key, payload, runAt: backupAt, identifier: "goal.recover" },
      ]);
      await harness.adapter.registerGoalActivation(result.wake!, async (wake) => {
        const timer = await observed.goalTimer.findUnique({
          where: { goalId_timerId: { goalId: wake.goalId, timerId: wake.timerId } },
        });
        if (timer?.state !== "armed") return undefined;
        return {
          goalId: timer.goalId,
          timerId: timer.timerId,
          version: String(timer.version),
          scheduledFor: timer.dueAt,
        };
      });
      expect(harness.registered).toHaveBeenCalledExactlyOnceWith(result.wake);
      await vi.advanceTimersByTimeAsync(59_999);
      expect(harness.reachedDue).not.toHaveBeenCalled();
      expect((await counts()).runs).toBe(0);
      await vi.advanceTimersByTimeAsync(1);
      expect(harness.reachedDue).toHaveBeenCalledTimes(1);
    } finally {
      harness.wakes.dispose();
      vi.useRealTimers();
    }
  });

  it("rolls back the whole activation when the first backup fails after enqueue", async () => {
    const input = draft();
    const harness = activation({ failBackup: true });
    const before = await counts();
    const previousKeys = new Set(backupKeys);
    await expect(harness.activate(input)).rejects.toBe(harness.backupError);
    expect(await counts()).toEqual(before);
    expect(await readActivation(input.intent.commandId)).toEqual([]);
    const failedKeys = [...backupKeys].filter((key) => !previousKeys.has(key));
    expect(failedKeys).toHaveLength(1);
    expect(await readBackup(failedKeys[0]!)).toEqual([]);
    expect(harness.registered).not.toHaveBeenCalled();
  });

  it("refuses activation before any write when the server withdraws read capability", async () => {
    const input = draft();
    const harness = activation();
    const before = await counts();
    const previousKeys = new Set(backupKeys);
    const error = await harness.activate(input, []).catch((failure: unknown) => failure);
    expect(error).toBeInstanceOf(ClientError);
    expect(error).toMatchObject({ kind: "FORBIDDEN", code: "goal_activation_disabled" });
    expect(harness.createIn).not.toHaveBeenCalled();
    expect(harness.recordGrantIn).not.toHaveBeenCalled();
    expect(harness.armInitialGoalIn).not.toHaveBeenCalled();
    expect(harness.registered).not.toHaveBeenCalled();
    expect(await counts()).toEqual(before);
    expect(await readActivation(input.intent.commandId)).toEqual([]);
    expect(backupKeys).toEqual(previousKeys);
  });

  it("returns the same armed wake without rewriting the timer, journal or missing backup", async () => {
    const input = draft();
    const harness = activation();
    const first = await harness.activate(input);
    const { goalId, timerId, version } = first.wake!;
    const { key } = goalJobKey({
      stage: "timer",
      workId: `${goalId}/${timerId}`,
      generation: version,
    });
    await publisher.cancel(key);

    // GoalTimer has no updatedAt at this base. A new tuple version detects even an identical update.
    const timerSnapshot = () => observed.$queryRaw`
      SELECT version, "dueAt", xmin::text AS "rowVersion"
      FROM goal_timers WHERE "goalId" = ${goalId} AND "timerId" = ${timerId}
    `;
    const beforeTimer = await timerSnapshot();
    expect(beforeTimer).toHaveLength(1);
    const before = await readActivation(input.intent.commandId);
    expect(await harness.activate(input)).toEqual(first);
    expect(await timerSnapshot()).toEqual(beforeTimer);
    expect(await readActivation(input.intent.commandId)).toEqual(before);
    expect(await readBackup(key)).toEqual([]);
    expect(harness.enqueueIn).toHaveBeenCalledTimes(1);
    expect(harness.armInitialGoalIn).toHaveBeenCalledTimes(1);
    expect(harness.recordGrantIn).toHaveBeenCalledTimes(1);
  });

  it.each(["stopped", "fired", "revoked"] as const)(
    "does not rearm a %s registration when the same draft is replayed",
    async (status) => {
      const input = draft();
      const harness = activation();
      const first = await harness.activate(input);
      const { goalId, timerId, version } = first.wake!;
      const { key } = goalJobKey({
        stage: "timer",
        workId: `${goalId}/${timerId}`,
        generation: version,
      });
      const timer = { goalId_timerId: { goalId, timerId } };
      if (status === "stopped") {
        const result = await goals.command(scope, {
          goalId,
          commandId: randomUUID(),
          expectedRevision: first.goal.revision,
          op: "stop",
        });
        expect(result.receipt.code).toBe("applied");
        expect(await observed.goalTimer.findUnique({ where: timer })).toMatchObject({
          state: "cancelled",
        });
      } else if (status === "revoked") {
        await system.goal.update({
          where: { id: goalId },
          data: { grantEpoch: { increment: 1 } },
        });
      } else {
        await system.goalTimer.update({ where: timer, data: { state: "fired" } });
      }
      await publisher.cancel(key);
      const before = await readActivation(input.intent.commandId);
      const replay = await harness.activate(input);
      expect(replay.goal.id).toBe(goalId);
      expect(replay.wake).toBeNull();
      expect(harness.armInitialGoalIn).toHaveBeenCalledTimes(1);
      expect(harness.recordGrantIn).toHaveBeenCalledTimes(1);
      expect(await readActivation(input.intent.commandId)).toEqual(before);
      expect(await readBackup(key)).toEqual([]);
    },
  );

  it("leaves one goal, one timer and one backup when two transactions both observe an absent key", async () => {
    const input = draft();
    const before = await counts();
    const previousKeys = new Set(backupKeys);
    const bothRead = deferred<void>();
    let readers = 0;
    const harness = activation({
      async afterLookup(exists) {
        expect(exists).toBe(false);
        readers += 1;
        if (readers === 2) bothRead.resolve();
        await bothRead.promise;
      },
    });
    const results = await Promise.allSettled([harness.activate(input), harness.activate(input)]);
    const [goal] = await readActivation(input.intent.commandId);
    expect(goal).toBeDefined();
    expect(results.some(({ status }) => status === "fulfilled")).toBe(true);
    for (const result of results) {
      if (result.status === "fulfilled") {
        expect(result.value.goal.id).toBe(goal!.id);
      } else {
        expect(result.reason).toMatchObject({ kind: "CONFLICT" });
      }
    }
    expect(await counts()).toEqual({
      ...before,
      goals: before.goals + 1,
      bindings: before.bindings + connectionIds.length,
      timers: before.timers + 1,
      receipts: before.receipts + 2,
    });
    const { key } = goalJobKey({
      stage: "timer",
      workId: `${goal!.id}/${[...connectionIds].sort()[0]}`,
      generation: "1",
    });
    expect([...backupKeys].filter((candidate) => !previousKeys.has(candidate))).toEqual([key]);
    expect(await readBackup(key)).toHaveLength(1);
  });

  it("passes the armed timer to pause and revise continuations only on the first application", async () => {
    const first = await activation().activate(draft());
    const { id: goalId, revision } = first.goal;
    const afterControlIn = vi.fn(() => Promise.resolve(first.wake));
    const refreshAfterCommit = vi.fn();
    const controlled = createGoalDb(writer.prisma, { afterControlIn, refreshAfterCommit }).goals;
    const pause = {
      goalId,
      commandId: randomUUID(),
      expectedRevision: revision,
      op: "pause",
    } as const;
    const appliedPause = await controlled.command(scope, pause);
    expect(appliedPause).toMatchObject({ receipt: { code: "applied" }, continued: first.wake });
    const replayedPause = await controlled.command(scope, pause);
    expect(replayedPause).toMatchObject({ receipt: { code: "replayed" } });
    expect(replayedPause).not.toHaveProperty("continued");
    const revise = {
      goalId,
      commandId: randomUUID(),
      expectedRevision: appliedPause.receipt.revision,
      patch: { display: { title: "Compare supplier quotes" } },
    };
    expect(await controlled.revise(scope, revise)).toMatchObject({
      code: "applied",
      continued: first.wake,
    });
    const replayedRevise = await controlled.revise(scope, revise);
    expect(replayedRevise).toMatchObject({ code: "replayed" });
    expect(replayedRevise).not.toHaveProperty("continued");
    expect(afterControlIn).toHaveBeenCalledTimes(2);
    expect(afterControlIn).toHaveBeenNthCalledWith(
      1,
      expect.anything(),
      expect.objectContaining({ kind: "command", op: "pause", goalId }),
      [{ ...first.wake, zone: "UTC" }],
    );
    expect(afterControlIn).toHaveBeenNthCalledWith(
      2,
      expect.anything(),
      expect.objectContaining({ kind: "revise", goalId, changedSources: [] }),
      [{ ...first.wake, zone: "UTC" }],
    );
    expect(refreshAfterCommit).toHaveBeenCalledTimes(2);
    expect(refreshAfterCommit).toHaveBeenNthCalledWith(
      1,
      expect.objectContaining({ kind: "command", op: "pause", goalId }),
      first.wake,
    );
    expect(refreshAfterCommit).toHaveBeenNthCalledWith(
      2,
      expect.objectContaining({ kind: "revise", goalId }),
      first.wake,
    );
  });
});
