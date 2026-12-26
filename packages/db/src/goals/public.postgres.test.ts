import { randomUUID } from "node:crypto";
import { normalizeCreateGoal } from "@rakazo/contracts";
import { ClientError } from "@rakazo/core";
import {
  advanceCursorIn,
  bindSourceIn,
  createGoalDb,
  lockGoalForWork,
  openBatchIn,
  receiveIn,
} from "@rakazo/db";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { PrismaClient } from "../database/client.js";
import { createDb } from "../database/client.js";
import { asSystem, runAsSystem } from "../database/row-security.js";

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

  it("exposes exactly six goal methods and preserves the existing root helpers", () => {
    expect(Object.keys(goals).sort()).toEqual([
      "command",
      "create",
      "get",
      "history",
      "list",
      "revise",
    ]);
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
    expect(await goals.revise(scope, revise)).toEqual({ revision: 3n, changedSources: [] });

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
});
