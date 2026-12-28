import { randomUUID } from "node:crypto";
import { normalizeCreateGoal } from "@rakazo/contracts";
import { ClientError } from "@rakazo/core";
import type { CheckpointBatch, StepReceipt } from "@rakazo/db";
import {
  advanceCursorIn,
  bindSourceIn,
  CheckpointLeaseLostError,
  checkpointIn,
  createGoalDb,
  lockGoalForWork,
  openBatchIn,
  receiveIn,
} from "@rakazo/db";
import { afterAll, beforeAll, describe, expect, expectTypeOf, it, vi } from "vitest";
import type { PrismaClient } from "../database/client.js";
import { createDb } from "../database/client.js";
import { asSystem, runAsSystem, runAsTenant } from "../database/row-security.js";

import type { AppliedGoalChange, GoalControlContinuation, GoalTimerWake } from "./index.js";

const databaseUrl = process.env.DATABASE_URL;
const describePostgres =
  process.env.VERIFY_DATABASE === "1" && databaseUrl ? describe : describe.skip;
type ExpectedClientError = {
  kind?: ClientError["kind"];
  code?: string;
  message?: string;
};
const notFound: ExpectedClientError = {
  kind: "NOT_FOUND",
  code: "NOT_FOUND",
  message: "Goal not found.",
};

async function expectClientError(result: Promise<unknown>, error: ExpectedClientError) {
  await expect(result).rejects.toBeInstanceOf(ClientError);
  await expect(result).rejects.toMatchObject(error);
}

describePostgres("@rakazo/db goal entry (PostgreSQL)", () => {
  let writer: ReturnType<typeof createDb>;
  let reader: ReturnType<typeof createDb>;
  let goals: ReturnType<typeof createGoalDb>["goals"];
  let readGoals: ReturnType<typeof createGoalDb>["goals"];
  let setup: PrismaClient;
  let inspect: PrismaClient;
  const fixtures: Array<{ organizationId: string; userId: string; spaceId: string }> = [];

  beforeAll(() => {
    writer = createDb(databaseUrl!, { encryptContent: true });
    reader = createDb(databaseUrl!);
    goals = createGoalDb(writer.prisma).goals;
    readGoals = createGoalDb(reader.prisma).goals;
    setup = asSystem(writer.prisma);
    inspect = asSystem(reader.prisma);
  });

  afterAll(async () => {
    try {
      for (const { organizationId, userId, spaceId } of fixtures) {
        await setup.goal.deleteMany({ where: { spaceId } });
        await setup.organization.deleteMany({ where: { id: organizationId } });
        await setup.user.deleteMany({ where: { id: userId } });
      }
    } finally {
      for (const connection of [reader, writer]) {
        if (!connection) continue;
        await connection.prisma.$disconnect();
        await connection.pool.end();
      }
    }
  });

  async function fixture() {
    const organizationId = randomUUID();
    const userId = randomUUID();
    const spaceId = randomUUID();
    const foreignSpaceId = randomUUID();
    const now = new Date();
    fixtures.push({ organizationId, userId, spaceId });
    await setup.organization.create({
      data: { id: organizationId, slug: organizationId, name: "Goal entry", createdAt: now },
    });
    await setup.user.create({
      data: {
        id: userId,
        name: "Planner owner",
        email: `${userId}@example.test`,
        emailVerified: false,
      },
    });
    await setup.member.create({
      data: { id: randomUUID(), organizationId, userId, role: "owner", createdAt: now },
    });
    const memberData = { organizationId, userId, role: "owner", createdAt: now };
    for (const id of [spaceId, foreignSpaceId]) {
      await setup.space.create({ data: { id, organizationId, name: "Goals" } });
      await setup.spaceMember.create({ data: { id: randomUUID(), spaceId: id, ...memberData } });
    }
    const bot = await setup.bot.create({
      data: { spaceId, userId, name: "Planner", color: "blue" },
    });
    const chat = await setup.thread.create({
      data: { spaceId, userId, memberBotId: bot.id, memberUserId: userId },
    });
    const addSource = (id: string) =>
      setup.connection.create({
        data: {
          spaceId: id,
          userId,
          connectorId: "mail",
          provider: "imap",
          displayName: "Inbox",
          status: "connected",
        },
      });
    const source = await addSource(spaceId);
    const foreignSource = await addSource(foreignSpaceId);
    const intent = normalizeCreateGoal(
      {
        commandId: randomUUID(),
        botId: bot.id,
        threadId: chat.id,
        instruction: "Track the studio refit quotes",
        sourceSelections: [source.id],
        policySelection: { mode: "read" },
        budgetSelection: { capMicros: "10", currency: "USD" },
        schedule: { zone: "UTC", at: "09:00" },
      },
      [],
    );
    return {
      scope: { spaceId, userId },
      foreign: { spaceId: foreignSpaceId, userId },
      foreignSource: foreignSource.id,
      intent,
      addLocalSource: () => addSource(spaceId),
    };
  }

  it("creates an idle goal and exposes its snapshot and creation receipt after commit", async () => {
    const { scope, intent } = await fixture();
    const created = await runAsSystem("test ambient system context", () =>
      goals.create(scope, intent),
    );
    expect(created).toMatchObject({ id: expect.any(String), revision: 1n, phase: "idle" });

    const goalId = created.id;
    expect(await readGoals.get(scope, { goalId })).toEqual({
      unchanged: false,
      snapshot: {
        id: goalId,
        revision: 1n,
        phase: "idle",
        displayTitle: null,
        sources: [
          { sourceId: intent.sourceSelections[0], mode: "append", epoch: 1n, enabled: true },
        ],
      },
    });
    expect(await readGoals.history(scope, { goalId, limit: 10 })).toEqual({
      rows: [expect.objectContaining({ revision: 1n, order: 1, op: "idle", actor: "member" })],
      nextCursor: null,
    });
  });

  it("replays the same creation key with one goal and one creation receipt", async () => {
    const { scope, intent } = await fixture();
    const first = await goals.create(scope, intent);
    expect(await goals.create(scope, intent)).toEqual(first);

    expect(await inspect.goal.count({ where: { spaceId: scope.spaceId } })).toBe(1);
    expect(await readGoals.history(scope, { goalId: first.id, limit: 10 })).toEqual({
      rows: [expect.objectContaining({ revision: 1n, op: "idle", actor: "member" })],
      nextCursor: null,
    });
  });

  it("returns the same not-found error for a goal in another Space and a missing goal on get", async () => {
    const { scope, foreign, intent } = await fixture();
    const { id } = await goals.create(scope, intent);

    await expectClientError(readGoals.get(foreign, { goalId: id }), notFound);
    await expectClientError(readGoals.get(foreign, { goalId: randomUUID() }), notFound);
  });

  it("returns the same not-found error for foreign and missing history", async () => {
    const { scope, foreign, intent } = await fixture();
    const { id } = await goals.create(scope, intent);

    await expectClientError(readGoals.history(foreign, { goalId: id, limit: 10 }), notFound);
    await expectClientError(
      readGoals.history(foreign, { goalId: randomUUID(), limit: 10 }),
      notFound,
    );
  });

  it("rejects extra role fields in commands and scopes without changing the goal or journal", async () => {
    const { scope, foreign, intent } = await fixture();
    const { id } = await goals.create(scope, intent);
    const pause = {
      goalId: id,
      commandId: randomUUID(),
      expectedRevision: 1n,
      op: "pause",
    } as const;
    const forged = { ...pause, system: true };

    await expectClientError(goals.command(foreign, forged), { kind: "BAD_REQUEST" });
    await expectClientError(goals.command(scope, forged), { kind: "BAD_REQUEST" });
    const forgedScope = { ...scope, kind: "system" };
    await expectClientError(goals.command(forgedScope, pause), { kind: "BAD_REQUEST" });

    expect(
      await inspect.goal.findUnique({
        where: { id },
        select: { revision: true, phase: true, _count: { select: { journals: true } } },
      }),
    ).toEqual({ revision: 1n, phase: "idle", _count: { journals: 1 } });
  });

  it("requires a session and checks membership before returning an unchanged revision", async () => {
    const { scope, intent } = await fixture();
    const { id } = await goals.create(scope, intent);
    const input = { goalId: id, knownRevision: 1n };
    await expectClientError(readGoals.get({ userId: "", spaceId: "" }, input), {
      kind: "UNAUTHORIZED",
    });
    expect(await readGoals.get(scope, input)).toEqual({ unchanged: true, revision: 1n });
    await setup.spaceMember.deleteMany({ where: scope });
    expect(await inspect.goal.count({ where: { id } })).toBe(1);

    await expectClientError(readGoals.get(scope, input), notFound);
  });

  it("rolls back the goal, bindings and receipt when a later source bind fails", async () => {
    const { scope, foreignSource, intent } = await fixture();
    await expectClientError(
      goals.create(scope, {
        ...intent,
        sourceSelections: [...intent.sourceSelections, foreignSource],
      }),
      notFound,
    );

    const goal = { spaceId: scope.spaceId };
    expect(
      await Promise.all([
        inspect.goal.count({ where: goal }),
        inspect.goalSource.count({ where: { goal } }),
        inspect.goalJournal.count({ where: { goal } }),
      ]),
    ).toEqual([0, 0, 0]);
  });

  it("exposes exactly seven goal methods and preserves the existing root helpers", () => {
    const db = createGoalDb(writer.prisma);
    for (const entry of [db, db.goals]) {
      expect("checkpointIn" in entry, "checkpointIn must stay server-only").toBe(false);
      expect("CheckpointLeaseLostError" in entry).toBe(false);
    }
    expect(Reflect.ownKeys(db)).toEqual(["goals"]);
    expect(Reflect.ownKeys(db.goals).sort()).toEqual([
      "command",
      "create",
      "createIn",
      "get",
      "history",
      "list",
      "revise",
    ]);
    expect(checkpointIn).toBeTypeOf("function");
    expectTypeOf<Parameters<typeof checkpointIn>[1]>().toEqualTypeOf<CheckpointBatch>();
    expectTypeOf<Parameters<typeof checkpointIn>[4]>().toEqualTypeOf<StepReceipt>();
    const leaseLost = new CheckpointLeaseLostError();
    expect(leaseLost).toBeInstanceOf(ClientError);
    expect(leaseLost).toMatchObject({
      kind: "CONFLICT",
      code: "lease_lost",
      name: "CheckpointLeaseLostError",
    });
    for (const helper of [advanceCursorIn, bindSourceIn, lockGoalForWork, openBatchIn, receiveIn]) {
      expect(helper).toBeTypeOf("function");
    }
  });

  it("lists, pauses, revises and pages history through the public entry and rejects malformed input", async () => {
    const { scope, intent } = await fixture();
    const { id: goalId } = await goals.create(scope, intent);
    const pause = { goalId, commandId: randomUUID(), expectedRevision: 1n, op: "pause" } as const;
    const revise = {
      goalId,
      commandId: randomUUID(),
      expectedRevision: 2n,
      patch: { display: { title: "Refit quotes" } },
    };

    expect(await readGoals.list(scope, { limit: 10 })).toEqual({
      items: [expect.objectContaining({ id: goalId, revision: 1n, phase: "idle" })],
      nextCursor: null,
    });
    await expectClientError(
      goals.command(scope, { ...pause, op: "start" } as unknown as typeof pause),
      { kind: "BAD_REQUEST" },
    );
    await expectClientError(
      readGoals.list(scope, { limit: 10, filter: "paused" } as unknown as Parameters<
        typeof goals.list
      >[1]),
      { kind: "BAD_REQUEST" },
    );
    await expectClientError(
      goals.command(scope, { ...pause, expectedRevision: 1 } as unknown as typeof pause),
      { kind: "BAD_REQUEST" },
    );
    await expectClientError(
      readGoals.list({ userId: scope.userId } as typeof scope, { limit: 10 }),
      {
        kind: "UNAUTHORIZED",
      },
    );

    expect(await goals.command(scope, pause)).toEqual({
      receipt: { code: "applied", revision: 2n, phase: "paused" },
    });
    const malformed = { ...revise, patch: { ...revise.patch, instruction: "Rewrite the goal" } };
    await expectClientError(goals.revise(scope, malformed), { kind: "BAD_REQUEST" });
    expect(await goals.revise(scope, revise)).toEqual({
      code: "applied",
      revision: 3n,
      changedSources: [],
    });

    expect(await readGoals.get(scope, { goalId })).toMatchObject({
      unchanged: false,
      snapshot: { displayTitle: "Refit quotes" },
    });
    expect(await readGoals.list(scope, { limit: 10 })).toMatchObject({
      items: [{ id: goalId, displayTitle: "Refit quotes" }],
    });

    const first = await readGoals.history(scope, { goalId, limit: 1 });
    expect(first.rows).toEqual([expect.objectContaining({ revision: 1n, op: "idle" })]);
    expect(first.nextCursor).toEqual({ revision: 1n, commandKey: intent.commandId });
    const next = await readGoals.history(scope, { goalId, after: first.nextCursor, limit: 2 });
    expect(next).toEqual({
      rows: [
        expect.objectContaining({ revision: 2n, order: 2, op: "paused", actor: "member" }),
        expect.objectContaining({ revision: 3n, order: 3, op: "revise", actor: "member" }),
      ],
      nextCursor: null,
    });
  });

  function armTimer(goalId: string, timerId: string, dueAt: Date, state = "armed") {
    return setup.goalTimer.create({
      data: { goalId, timerId, dueAt, state, version: 1n, zone: "UTC" },
    });
  }

  it("continues a pause with armed timers in due order and refreshes only after commit", async () => {
    const { scope, intent, addLocalSource } = await fixture();
    const extra = await Promise.all(Array.from({ length: 3 }, addLocalSource));
    const orderedIds = [intent.sourceSelections[0]!, ...extra.map(({ id }) => id)].sort();
    const later = orderedIds[0]!;
    const first = orderedIds[1]!;
    const second = orderedIds[2]!;
    const fired = orderedIds[3]!;
    const { id: goalId } = await goals.create(scope, {
      ...intent,
      sourceSelections: orderedIds,
    });
    const soon = new Date("2030-01-01T00:00:00Z");
    const late = new Date("2030-01-02T00:00:00Z");
    await armTimer(goalId, second, soon);
    await armTimer(goalId, later, late);
    await armTimer(goalId, first, soon);
    await armTimer(goalId, fired, soon, "fired");
    const other = await goals.create(scope, { ...intent, commandId: randomUUID() });
    await armTimer(other.id, intent.sourceSelections[0]!, soon);

    const pause = { goalId, commandId: randomUUID(), expectedRevision: 1n, op: "pause" } as const;
    const continued = { refreshed: goalId };
    const afterControlIn = vi.fn<GoalControlContinuation<typeof continued>["afterControlIn"]>(
      async () => continued,
    );
    const refreshAfterCommit = vi.fn<
      NonNullable<GoalControlContinuation<typeof continued>["refreshAfterCommit"]>
    >(async () => {
      expect(await inspect.goal.findUniqueOrThrow({ where: { id: goalId } })).toMatchObject({
        phase: "paused",
        revision: 2n,
      });
    });
    const port = createGoalDb(writer.prisma, { afterControlIn, refreshAfterCommit }).goals;
    const receipt = { code: "applied", revision: 2n, phase: "paused" };
    const result = await port.command(scope, pause);
    expect(result).toEqual({ receipt, continued });
    expect(result.continued).toBe(continued);
    expect(afterControlIn).toHaveBeenCalledExactlyOnceWith(
      expect.anything(),
      { kind: "command", goalId, commandId: pause.commandId, op: "pause", receipt },
      [
        { goalId, timerId: first, zone: "UTC", version: "1", scheduledFor: soon },
        { goalId, timerId: second, zone: "UTC", version: "1", scheduledFor: soon },
        { goalId, timerId: later, zone: "UTC", version: "1", scheduledFor: late },
      ],
    );
    expect(refreshAfterCommit).toHaveBeenCalledExactlyOnceWith(
      { kind: "command", goalId, commandId: pause.commandId, op: "pause", receipt },
      continued,
    );
    expect(refreshAfterCommit.mock.calls[0]?.[0]).toBe(afterControlIn.mock.calls[0]?.[1]);
    expect(refreshAfterCommit.mock.calls[0]?.[1]).toBe(continued);

    expect(await port.command(scope, pause)).toEqual({ receipt: { ...receipt, code: "replayed" } });
    await expect(port.command(scope, { ...pause, commandId: randomUUID() })).rejects.toMatchObject({
      code: "stale",
    });
    await expect(
      port.command(scope, { ...pause, commandId: randomUUID(), expectedRevision: 2n }),
    ).rejects.toBeInstanceOf(ClientError);
    expect(afterControlIn).toHaveBeenCalledTimes(1);
    expect(refreshAfterCommit).toHaveBeenCalledTimes(1);
  });

  it("continues display and source revisions once with the remaining armed timers", async () => {
    const { scope, intent, addLocalSource } = await fixture();
    const previous = intent.sourceSelections[0]!;
    const { id: next } = await addLocalSource();
    const { id: goalId } = await goals.create(scope, intent);
    const scheduledFor = new Date("2030-01-01T00:00:00Z");
    await armTimer(goalId, previous, scheduledFor);
    const display = {
      goalId,
      commandId: randomUUID(),
      expectedRevision: 1n,
      patch: { display: { title: "New title" } },
    };
    const replace = {
      goalId,
      commandId: randomUUID(),
      expectedRevision: 2n,
      patch: { sourceSelections: [next], schedule: null },
    } as const;
    const afterControlIn = vi.fn(async () => undefined);
    const refreshAfterCommit = vi.fn(async () => {});
    const port = createGoalDb(writer.prisma, { afterControlIn, refreshAfterCommit }).goals;
    expect(await port.revise(scope, display)).toStrictEqual({
      code: "applied",
      revision: 2n,
      changedSources: [],
      continued: undefined,
    });
    const changedSources = [previous, next].sort();
    expect(await port.revise(scope, replace)).toStrictEqual({
      code: "applied",
      revision: 3n,
      changedSources,
      continued: undefined,
    });
    expect(await port.revise(scope, replace)).toStrictEqual({
      code: "replayed",
      revision: 3n,
      changedSources,
    });
    expect(afterControlIn).toHaveBeenNthCalledWith(
      1,
      expect.anything(),
      { kind: "revise", goalId, commandId: display.commandId, revision: 2n, changedSources: [] },
      [{ goalId, timerId: previous, zone: "UTC", version: "1", scheduledFor }],
    );
    expect(afterControlIn).toHaveBeenNthCalledWith(
      2,
      expect.anything(),
      { kind: "revise", goalId, commandId: replace.commandId, revision: 3n, changedSources },
      [],
    );
    expect(afterControlIn).toHaveBeenCalledTimes(2);
    expect(refreshAfterCommit).toHaveBeenCalledTimes(2);
  });

  it("rolls a revision back with its journal, sources and timers when the continuation throws", async () => {
    const { scope, intent, addLocalSource } = await fixture();
    const { id: next } = await addLocalSource();
    const { id: goalId } = await goals.create(scope, intent);
    await armTimer(goalId, intent.sourceSelections[0]!, new Date("2030-01-01T00:00:00Z"));
    const snapshot = () =>
      Promise.all([
        inspect.goal.findUniqueOrThrow({ where: { id: goalId } }),
        inspect.goalJournal.findMany({ where: { goalId }, orderBy: { revision: "asc" } }),
        inspect.goalSource.findMany({ where: { goalId }, orderBy: { sourceId: "asc" } }),
        inspect.goalTimer.findMany({ where: { goalId }, orderBy: { timerId: "asc" } }),
      ]);
    const before = await snapshot();
    const failure = new Error("continuation failed");
    const refreshAfterCommit = vi.fn(async () => {});
    const port = createGoalDb(writer.prisma, {
      async afterControlIn(tx, change: AppliedGoalChange, activeTimers: readonly GoalTimerWake[]) {
        expect(change.kind).toBe("revise");
        expect(activeTimers).toEqual([]);
        expect(await tx.goal.findUniqueOrThrow({ where: { id: goalId } })).toMatchObject({
          revision: 2n,
        });
        throw failure;
      },
      refreshAfterCommit,
    }).goals;
    await expect(
      port.revise(scope, {
        goalId,
        commandId: randomUUID(),
        expectedRevision: 1n,
        patch: { sourceSelections: [next], schedule: null },
      }),
    ).rejects.toBe(failure);
    expect(await snapshot()).toEqual(before);
    expect(refreshAfterCommit).not.toHaveBeenCalled();
  });

  it("passes no armed timers after stop and preserves the commit if refresh throws", async () => {
    const { scope, intent } = await fixture();
    const { id: goalId } = await goals.create(scope, intent);
    const timerId = intent.sourceSelections[0]!;
    await armTimer(goalId, timerId, new Date("2030-01-01T00:00:00Z"));
    const stop = { goalId, commandId: randomUUID(), expectedRevision: 1n, op: "stop" } as const;
    const afterControlIn = vi.fn(async () => "stopped");
    const failure = new TypeError("refresh failed after commit");
    const refreshAfterCommit = vi.fn(async () => {
      throw failure;
    });
    const port = createGoalDb(writer.prisma, { afterControlIn, refreshAfterCommit }).goals;

    await expect(port.command(scope, stop)).rejects.toBe(failure);
    expect(afterControlIn).toHaveBeenCalledExactlyOnceWith(
      expect.anything(),
      expect.objectContaining({ op: "stop" }),
      [],
    );
    expect(
      await inspect.goalTimer.findUniqueOrThrow({
        where: { goalId_timerId: { goalId, timerId } },
      }),
    ).toMatchObject({ state: "cancelled" });
    expect(await port.command(scope, stop)).toStrictEqual({
      receipt: { code: "replayed", revision: 2n, phase: "stopped" },
    });
    expect(refreshAfterCommit).toHaveBeenCalledTimes(1);
  });

  it("creates and replays in the caller's tenant transaction and rolls back with it", async () => {
    const { scope, intent, foreign, foreignSource } = await fixture();
    await expectClientError(
      setup.$transaction((tx) => goals.createIn(tx, scope, intent)),
      notFound,
    );
    await expectClientError(
      runAsTenant(foreign, () =>
        writer.prisma.$transaction((tx) => goals.createIn(tx, scope, intent)),
      ),
      notFound,
    );
    const failure = new Error("caller rolled back");
    const createInTenant = (input = intent) =>
      runAsTenant(scope, () =>
        writer.prisma.$transaction((tx) => goals.createIn(tx, scope, input)),
      );
    await expectClientError(
      createInTenant({ ...intent, sourceSelections: [foreignSource] }),
      notFound,
    );
    await expect(
      runAsTenant(scope, () =>
        writer.prisma.$transaction(async (tx) => {
          const created = await goals.createIn(tx, scope, intent);
          expect(await tx.goalSource.count({ where: { goalId: created.id } })).toBe(1);
          throw failure;
        }),
      ),
    ).rejects.toBe(failure);
    const goal = { spaceId: scope.spaceId };
    expect(await inspect.goal.count({ where: goal })).toBe(0);
    expect(await inspect.goalSource.count({ where: { goal } })).toBe(0);

    const created = await createInTenant();
    expect(await createInTenant()).toEqual(created);
    expect(await inspect.goal.count({ where: goal })).toBe(1);
  });
});
