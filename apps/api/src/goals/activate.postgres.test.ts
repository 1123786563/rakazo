import { randomBytes, randomUUID } from "node:crypto";
import { goalJobKey } from "@rakazo/adapter-kit";
import type { FollowUpWake } from "@rakazo/adapters";
import { createGoalActivation, GraphileJobPublisher } from "@rakazo/adapters";
import { normalizeCreateGoal } from "@rakazo/contracts";
import { ClientError } from "@rakazo/core";
import type { Prisma } from "@rakazo/db";
import { asSystem, createDb, createGoalDb, LocalKeyProvider, runAsTenant } from "@rakazo/db";
import { unwrapJobPayload } from "@rakazo/logging";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { createActivateGoal, trialControlPort, trialCreatePort } from "./create.js";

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

  function activation({ failBackup = false } = {}) {
    const backupError = new Error("First backup failed after enqueue");
    let clock = firstAt.getTime() - 60_000;
    const now = () => {
      const instant = new Date(clock);
      clock += 1_000;
      return instant;
    };
    const registered = vi.fn<(wake: FollowUpWake) => void>();
    const wakes = { register: registered };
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
    const createIn = vi.fn(goals.createIn);
    const armInitialGoalIn = vi.fn(adapter.armInitialGoalIn);
    const activateGoalIn = createActivateGoal({ createIn }, { armInitialGoalIn });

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
      registered,
    };
  }

  it("commits the three bindings, first instant and same-generation backup before scheduling", async () => {
    const input = draft();
    const harness = activation();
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
        sourceEpoch: 1n,
        grantEpoch: 1n,
        bindingRef: goal!.sources.find((source) => source.sourceId === timerId)!.bindingRef,
        snapshotVersion: 1n,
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
    await harness.adapter.registerGoalActivation(result.wake!, async () => undefined);
    expect(harness.registered).not.toHaveBeenCalled();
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
    expect((await counts()).runs).toBe(0);
  });

  it("keeps the original registration when the same command requests another first time or grant", async () => {
    const input = draft();
    const harness = activation();
    const original = await harness.activate(input);
    for (const changed of [
      { ...input, firstAt: new Date(input.firstAt.getTime() + 60_000) },
      { ...input, grantRef: "another-grant" },
    ]) {
      await expect(harness.activate(changed)).rejects.toMatchObject({ kind: "CONFLICT" });
    }
    expect(await harness.activate(input)).toEqual(original);
    expect(harness.armInitialGoalIn).toHaveBeenCalledTimes(1);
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
      expect(await readActivation(input.intent.commandId)).toEqual(before);
      expect(await readBackup(key)).toEqual([]);
    },
  );

  it("replays concurrent activation with one goal, one timer and one backup", async () => {
    const input = draft();
    const before = await counts();
    const previousKeys = new Set(backupKeys);
    const harness = activation();
    const results = await Promise.all([harness.activate(input), harness.activate(input)]);
    const [goal] = await readActivation(input.intent.commandId);
    expect(goal).toBeDefined();
    expect(results.map((result) => result.goal.id)).toEqual([goal!.id, goal!.id]);
    expect(results[0].wake).toEqual(results[1].wake);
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

  it.each(["resume", "rebind", "stop", "rollback"] as const)(
    "keeps the original appointment and its backup consistent on %s",
    async (mode) => {
      const scheduledFor = new Date(Date.now() + 3_600_000);
      const { goal, wake } = await activation().activate({ ...draft(), firstAt: scheduledFor });
      if (!wake) throw new Error("Expected the initial appointment");
      const { goalId, timerId } = wake;
      const key = (generation: string) =>
        goalJobKey({ stage: "timer", workId: `${goalId}/${timerId}`, generation }).key;
      backupKeys.add(key("2"));
      const register = vi.fn<(wake: FollowUpWake) => void>();
      const failure = new Error("backup unavailable");
      const controls = trialControlPort(
        writer.prisma,
        {
          cancelIn: publisher.cancelIn.bind(publisher),
          async enqueueIn(tx, job) {
            await publisher.enqueueIn(tx, job);
            if (mode === "rollback") throw failure;
          },
        },
        { authorize: async () => null, register },
      );
      const { receipt } = await controls.command(scope, {
        goalId,
        expectedRevision: goal.revision,
        commandId: randomUUID(),
        op: mode === "stop" ? "stop" : "pause",
      });
      expect(await readBackup(key("1"))).toEqual([]);
      const saved = async () =>
        observed.goalTimer.findUniqueOrThrow({ where: { goalId_timerId: { goalId, timerId } } });
      if (mode === "stop") {
        expect((await saved()).state).toBe("cancelled");
        expect(register).not.toHaveBeenCalled();
        return;
      }
      if (mode === "rebind") {
        await system.goalSource.update({
          where: { goalId_sourceId: { goalId, sourceId: timerId } },
          data: { epoch: { increment: 1n } },
        });
      }
      const resume = {
        goalId,
        expectedRevision: receipt.revision,
        commandId: randomUUID(),
        op: "resume",
      } as const;
      if (mode === "rollback") {
        await expect(controls.command(scope, resume)).rejects.toBe(failure);
        expect(await observed.goal.findUnique({ where: { id: goalId } })).toMatchObject({
          phase: "paused",
          revision: receipt.revision,
        });
      } else {
        await controls.command(scope, resume);
        await controls.command(scope, resume);
      }
      if (mode === "resume") {
        expect(await saved()).toMatchObject({
          version: 2n,
          grantEpoch: 3n,
          sourceEpoch: 1n,
          dueAt: scheduledFor,
        });
        expect(await readBackup(key("2"))).toHaveLength(1);
        expect(register).toHaveBeenCalledExactlyOnceWith({ ...wake, version: "2" });
      } else {
        expect((await saved()).version).toBe(1n);
        expect(await readBackup(key("2"))).toEqual([]);
        expect(register).not.toHaveBeenCalled();
      }
    },
  );

  it("requires a current explicitly provisioned offline payer before positive activation", async () => {
    const { intent: draftIntent, grantRef } = draft();
    const intent = { ...draftIntent, budgetSelection: { capMicros: "10", currency: "USD" } };
    const register = vi.fn<(wake: FollowUpWake) => void>();
    const scheduledFor = new Date(Date.now() + 3600000);
    const grant = {
      grantRef,
      firstAt: scheduledFor,
      budget: { mode: "offline" as const, permitVersion: 7n, payerRef: spaceId },
    };
    const create = (authorization: typeof grant | null) =>
      trialCreatePort(writer.prisma, publisher, { authorize: async () => authorization, register });
    const denied = async (authorization: typeof grant | null, kind: string) => {
      await expect(create(authorization)(scope, intent)).rejects.toMatchObject({ kind });
      expect(await readActivation(intent.commandId)).toEqual([]);
      expect(register).not.toHaveBeenCalled();
    };

    await denied(null, "FORBIDDEN");
    await denied(grant, "NOT_FOUND");
    const admin = createDb(process.env.DATABASE_MIGRATION_URL!);
    try {
      await admin.prisma.$executeRaw`
        INSERT INTO goal_draft_permits
          (space_id, member_id, thread_id, bot_id, sources, currency, cap_micros,
           expires_at, version, trial_cap_micros)
        VALUES (${spaceId}, ${membershipId}, ${threadId}, ${botId}, ${connectionIds}::text[],
          'USD', 0, clock_timestamp() + interval '1 hour', 6, 10)
      `;
      await denied({ ...grant, budget: { ...grant.budget, permitVersion: 6n } }, "NOT_FOUND");
      await admin.prisma.$executeRaw`
        UPDATE goal_draft_permits SET version = 7, offline_payer_ref = ${spaceId}
        WHERE space_id = ${spaceId} AND member_id = ${membershipId} AND thread_id = ${threadId}
      `;
    } finally {
      await admin.prisma.$disconnect();
      await admin.pool.end();
    }
    await denied({ ...grant, budget: { ...grant.budget, payerRef: randomUUID() } }, "NOT_FOUND");
    await denied({ ...grant, budget: { ...grant.budget, permitVersion: 6n } }, "NOT_FOUND");

    const goal = await create(grant)(scope, intent);
    const [wake] = register.mock.calls[0]!;
    const { key } = goalJobKey({
      stage: "timer",
      workId: `${goal.id}/${wake.timerId}`,
      generation: "1",
    });
    backupKeys.add(key);
    expect(register).toHaveBeenCalledExactlyOnceWith({
      goalId: goal.id,
      timerId: wake.timerId,
      version: "1",
      scheduledFor,
    });
    expect(await readBackup(key)).toHaveLength(1);
    const [stored] = await readActivation(intent.commandId);
    expect(stored).toMatchObject({
      id: goal.id,
      draftTrialCapMicros: 10n,
      draftTrialCurrency: "USD",
    });
    expect(
      stored?.journals.find(({ commandKey }) => commandKey === `activate:${intent.commandId}`),
    ).toMatchObject({ subjectRef: JSON.stringify([grantRef, "offline", "7", spaceId]) });
    expect(await observed.goalBudgetWindow.count({ where: { goalId: goal.id } })).toBe(0);
    expect(await observed.goalOutbox.count({ where: { goalId: goal.id } })).toBe(0);
  });

  it("registers the committed trial wake and emits one member-only signal", async () => {
    const { intent, grantRef } = draft();
    const register = vi.fn<(wake: FollowUpWake) => void>();
    const firstAt = new Date(Date.now() + 3600000);
    const listener = await reader.pool.connect();
    const messages: string[] = [];
    listener.on("notification", ({ payload }) => {
      if (!payload) return;
      const event = JSON.parse(payload);
      if (event.topic === `goal-changes:${spaceId}:${membershipId}`) messages.push(event.payload);
    });
    try {
      await listener.query("LISTEN rakazo_events");
      const create = trialCreatePort(writer.prisma, publisher, {
        authorize: async () => ({ firstAt, grantRef }),
        register,
      });
      const goal = await create(scope, intent);
      const timerId = register.mock.calls[0]?.[0].timerId;
      expect(register).toHaveBeenCalledExactlyOnceWith({
        goalId: goal.id,
        timerId,
        version: "1",
        scheduledFor: firstAt,
      });
      const { key } = goalJobKey({
        stage: "timer",
        workId: `${goal.id}/${timerId}`,
        generation: "1",
      });
      backupKeys.add(key);
      expect(await readBackup(key)).toHaveLength(1);
      await listener.query("SELECT 1");
      expect(messages).toEqual([JSON.stringify({ type: "goals" })]);
    } finally {
      listener.release(true);
    }
  });
});
