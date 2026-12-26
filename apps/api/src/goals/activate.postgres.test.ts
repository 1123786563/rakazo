import { randomUUID } from "node:crypto";
import { goalJobKey } from "@rakazo/adapter-kit";
import { GraphileJobPublisher } from "@rakazo/adapters";
import { normalizeCreateGoal } from "@rakazo/contracts";
import { ClientError } from "@rakazo/core";
import type { Prisma } from "@rakazo/db";
import { asSystem, createDb, runAsSystem } from "@rakazo/db";
import { unwrapJobPayload } from "@rakazo/logging";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { createActivateGoal } from "./create.js";

const databaseUrl = process.env.DATABASE_URL;
const describePostgres =
  process.env.VERIFY_DATABASE === "1" && databaseUrl ? describe : describe.skip;

const firstAt = new Date("2026-01-15T09:00:00.000Z");
const backupAt = new Date("2026-01-15T09:00:30.000Z");

describePostgres("confirmed goal activation (PostgreSQL)", () => {
  const writer = createDb(databaseUrl!);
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
    return runAsSystem("goal activation fixture writer", () => writer.prisma.$transaction(work));
  }

  async function readActivation(commandId: string) {
    return observed.goal.findMany({
      where: { spaceId, ownerId: userId, creationKey: commandId },
      include: { sources: { include: { timer: true } }, journals: true },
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

  function activation({ failBackup = false } = {}) {
    const backupError = new Error("First backup failed after enqueue");
    const registered = vi.fn();
    const reachedDue = vi.fn();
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
          include: { sources: true, journals: true },
        });
        if (old) {
          const timer = await tx.goalTimer.findFirstOrThrow({ where: { goalId: old.id } });
          const receipt = old.journals.find(({ commandKey }) => commandKey === intent.commandId);
          if (!receipt?.subjectRef) throw new Error("Missing fixture grant");
          return {
            goal: { ...old, sources: old.sources.map((source) => ({ ...source, mode: "append" })) },
            created: false,
            registration: {
              firstAt: timer.dueAt,
              grantRef: receipt.subjectRef,
              wake:
                timer.state === "armed" && timer.version === 1n && old.grantEpoch === 1n
                  ? {
                      goalId: old.id,
                      timerId: timer.timerId,
                      version: timer.version.toString(),
                      scheduledFor: timer.dueAt,
                    }
                  : null,
            },
          };
        }
        const goal = await tx.goal.create({
          data: {
            id: randomUUID(),
            spaceId: caller.spaceId,
            ownerId: caller.userId,
            membershipId,
            botId: intent.botId,
            threadId: intent.threadId,
            creationKey: intent.commandId,
            creationHash: intent.commandId,
            instructionRef: "fixture-instruction",
            policyRef: "read",
            sources: {
              create: intent.sourceSelections.map((ref) => ({
                sourceId: ref,
                bindingRef: ref,
                mode: "append",
              })),
            },
          },
          include: { sources: true },
        });
        return {
          goal: { ...goal, sources: goal.sources.map((source) => ({ ...source, mode: "append" })) },
          created: true,
        };
      },
    );
    // Temporary same-transaction grant fixture. The test stores its reference on the receipt.
    const recordGrantIn = vi.fn<Parameters<typeof createActivateGoal>[0]["recordGrantIn"]>(
      async (tx, { intent, grantRef }, goal) => {
        await tx.goalJournal.create({
          data: {
            goalId: goal.id,
            commandKey: intent.commandId,
            revision: goal.revision,
            inputHash: intent.commandId,
            actorKind: "member",
            disposition: "applied",
            subjectRef: grantRef,
          },
        });
      },
    );
    // The adapter has no public entry at this base. The narrow arm fixture writes a real
    // timer and sends the real Graphile publisher through the transaction it receives.
    const armInitialGoalIn = vi.fn<Parameters<typeof createActivateGoal>[0]["armInitialGoalIn"]>(
      async (tx, timer, dueAt) => {
        await tx.goalTimer.create({
          data: { ...timer, dueAt, version: 1n, state: "armed" },
        });
        const { key, payload } = goalJobKey({
          stage: "timer",
          workId: `${timer.goalId}/${timer.timerId}`,
          generation: "1",
        });
        backupKeys.add(key);
        await publisher.enqueueIn(tx, {
          name: "goal.recover",
          payload,
          replaceKey: key,
          availableAt: new Date(dueAt.getTime() + 30_000),
        });
        if (failBackup) throw backupError;
        return { goalId: timer.goalId, timerId: timer.timerId, version: "1", scheduledFor: dueAt };
      },
    );
    const activateGoalIn = createActivateGoal({ createIn, recordGrantIn, armInitialGoalIn });

    async function activate(
      input: ReturnType<typeof draft>,
      enabled: Parameters<typeof activateGoalIn>[2] = ["read"],
    ) {
      const result = await transaction((tx) => activateGoalIn(tx, input, enabled));
      if (result.wake) {
        registered(result.wake);
        setTimeout(reachedDue, result.wake.scheduledFor.getTime() - Date.now());
      }
      return result;
    }

    return {
      activate,
      armInitialGoalIn,
      backupError,
      createIn,
      reachedDue,
      recordGrantIn,
      registered,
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
      expect(harness.registered).toHaveBeenCalledExactlyOnceWith(result.wake);
      const rows = await readActivation(input.intent.commandId);
      expect(rows).toHaveLength(1);
      const [goal] = rows;
      expect(goal).toMatchObject({ id: result.goal.id, membershipId, threadId, grantEpoch: 1n });
      expect(goal!.sources.map((source) => source.bindingRef).sort()).toEqual(
        [...connectionIds].sort(),
      );
      expect(goal!.journals).toEqual([
        expect.objectContaining({ commandKey: input.intent.commandId, subjectRef: input.grantRef }),
      ]);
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
      await vi.advanceTimersByTimeAsync(59_999);
      expect(harness.reachedDue).not.toHaveBeenCalled();
      expect((await counts()).runs).toBe(0);
      await vi.advanceTimersByTimeAsync(1);
      expect(harness.reachedDue).toHaveBeenCalledTimes(1);
    } finally {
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

  it.each(["cancelled", "fired", "revoked"] as const)(
    "does not rearm a %s registration when the same draft is replayed",
    async (status) => {
      const input = draft();
      const harness = activation();
      vi.useFakeTimers({ toFake: ["Date", "setTimeout", "clearTimeout"] });
      vi.setSystemTime(new Date("2026-01-15T08:59:00.000Z"));
      try {
        const first = await harness.activate(input);
        expect(first.wake).not.toBeNull();
        const { goalId, timerId, version } = first.wake!;
        const key = goalJobKey({
          stage: "timer",
          workId: `${goalId}/${timerId}`,
          generation: version,
        }).key;
        const timer = { goalId_timerId: { goalId, timerId } };
        if (status === "revoked") {
          await system.goal.update({
            where: { id: goalId },
            data: { grantEpoch: { increment: 1 } },
          });
        } else {
          await system.goalTimer.update({ where: timer, data: { state: status } });
        }
        await publisher.cancel(key);
        const before = await readActivation(input.intent.commandId);
        const replay = await harness.activate(input);
        expect(replay.goal.id).toBe(goalId);
        expect(replay.wake).toBeNull();
        expect(harness.armInitialGoalIn).toHaveBeenCalledTimes(1);
        expect(harness.recordGrantIn).toHaveBeenCalledTimes(1);
        expect(harness.registered).toHaveBeenCalledTimes(1);
        expect(await readActivation(input.intent.commandId)).toEqual(before);
        expect(await readBackup(key)).toEqual([]);
      } finally {
        vi.useRealTimers();
      }
    },
  );
});
