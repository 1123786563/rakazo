import { randomUUID } from "node:crypto";
import * as goalQueries from "@rakazo/db/goal-queries";
import { listGoals, readGoal, readGoalHistory } from "@rakazo/db/goal-queries";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { Prisma, PrismaClient } from "../database/client.js";
import { createDb } from "../database/client.js";
import { asSystem, runAsSystem, runAsTenant } from "../database/row-security.js";
import { IsolationError } from "../database/scope.js";
import type { GoalHistoryPage } from "./history.js";
import { readGoalHistory as sourceHistory } from "./history.js";
import type { DecisionReceipt } from "./journal.js";
import { recordDecisionIn } from "./journal.js";
import type { GoalListPage } from "./list.js";
import { listGoals as sourceList } from "./list.js";
import type { GoalRead } from "./read.js";
import { hasPendingGoalApproval as sourcePendingApproval, readGoal as sourceRead } from "./read.js";
import type { GoalSession } from "./scope.js";

const databaseUrl = process.env.DATABASE_URL;
const describePostgres = process.env.VERIFY_DATABASE && databaseUrl ? describe : describe.skip;

type Member = { userId: string; membershipId: string; threadId: string };

describePostgres("@rakazo/db/goal-queries (PostgreSQL)", () => {
  const suffix = randomUUID();
  const organization = `goal-entry-org-${suffix}`;
  const otherOrganization = `goal-entry-other-org-${suffix}`;
  const space = `goal-entry-space-${suffix}`;
  const otherSpace = `goal-entry-other-space-${suffix}`;
  const reason = "goal query entry test";
  let db: ReturnType<typeof createDb>;
  let readDb: ReturnType<typeof createDb>;
  let prisma: PrismaClient;
  let system: PrismaClient;
  let botId = "";
  let ada: Member;
  let bea: Member;
  let zoe: Member;
  const userIds: string[] = [];

  const addUser = async (name: string, organizationId: string): Promise<Member> => {
    const userId = `goal-entry-${name}-${suffix}`;
    userIds.push(userId);
    await system.user.create({
      data: { id: userId, name, email: `${userId}@example.test`, emailVerified: false },
    });
    await system.member.create({
      data: { id: randomUUID(), organizationId, userId, role: "owner", createdAt: new Date() },
    });
    return { userId, membershipId: "", threadId: "" };
  };

  // A member instance in a Space, with its private chat with that Space's planner.
  const join = async (
    member: Member,
    organizationId: string,
    spaceId: string,
    chatBotId: string,
  ): Promise<Member> => {
    const membership = await system.spaceMember.create({
      data: {
        id: randomUUID(),
        organizationId,
        spaceId,
        userId: member.userId,
        role: "owner",
        createdAt: new Date(),
      },
    });
    const thread = await system.thread.create({
      data: { spaceId, userId: member.userId, memberBotId: chatBotId, memberUserId: member.userId },
    });
    return { userId: member.userId, membershipId: membership.id, threadId: thread.id };
  };

  const addGoal = async (member: Member): Promise<string> => {
    const id = randomUUID();
    await system.goal.create({
      data: {
        id,
        spaceId: space,
        ownerId: member.userId,
        membershipId: member.membershipId,
        botId,
        threadId: member.threadId,
        creationKey: `creation-key-${id}`,
        creationHash: `creation-hash-${id}`,
        instructionRef: `instruction-${id}`,
        policyRef: `policy-${id}`,
        phase: "idle",
        revision: 1n,
      },
    });
    return id;
  };

  const sessionOf = (member: Member, spaceId = space): GoalSession => ({
    userId: member.userId,
    spaceId,
  });

  // A request's read: inside the signed-in member's context, on the reader connection.
  const inTenant = <T>(
    session: GoalSession,
    work: (tx: Prisma.TransactionClient) => Promise<T>,
  ): Promise<T> =>
    runAsTenant(session, () => readDb.prisma.$transaction((tx) => work(tx), { timeout: 20_000 }));

  // A decision as a system writer records it and commits, on the writer connection.
  const recordSystem = (
    goalId: string,
    commandId: string,
    inputHash: string,
    receipt: DecisionReceipt,
  ): Promise<unknown> =>
    runAsSystem(reason, () =>
      prisma.$transaction((tx) => recordDecisionIn(tx, goalId, commandId, inputHash, receipt), {
        timeout: 20_000,
      }),
    );

  // The error a read refused with; a read that resolves fails the test instead.
  const refusalOf = (work: Promise<unknown>): Promise<unknown> =>
    work.then(
      (value) => {
        throw new Error(`expected a refusal but the read resolved with ${String(value)}`);
      },
      (error: unknown) => error,
    );

  // All a caller can tell a refusal by: its class name and its message.
  const wordingOf = (error: unknown): string =>
    error instanceof Error ? `${error.name}: ${error.message}` : String(error);

  beforeAll(async () => {
    db = createDb(databaseUrl!);
    prisma = db.prisma;
    system = asSystem(prisma, reason);
    readDb = createDb(databaseUrl!);
    const now = new Date();
    await system.organization.create({
      data: { id: organization, name: "Goal entry", slug: organization, createdAt: now },
    });
    await system.organization.create({
      data: {
        id: otherOrganization,
        name: "Other tenant",
        slug: otherOrganization,
        createdAt: now,
      },
    });
    await system.space.create({ data: { id: space, organizationId: organization, name: "Goals" } });
    await system.space.create({
      data: { id: otherSpace, organizationId: otherOrganization, name: "Other goals" },
    });
    const adaUser = await addUser("ada", organization);
    const beaUser = await addUser("bea", organization);
    const zoeUser = await addUser("zoe", otherOrganization);
    botId = (
      await system.bot.create({
        data: { spaceId: space, userId: adaUser.userId, name: "Planner", color: "blue" },
      })
    ).id;
    ada = await join(adaUser, organization, space, botId);
    bea = await join(beaUser, organization, space, botId);
    const otherBot = await system.bot.create({
      data: { spaceId: otherSpace, userId: zoeUser.userId, name: "Other planner", color: "blue" },
    });
    zoe = await join(zoeUser, otherOrganization, otherSpace, otherBot.id);
  });

  afterAll(async () => {
    if (!prisma) return;
    try {
      await system.goal.deleteMany({ where: { spaceId: { in: [space, otherSpace] } } });
      await system.organization.deleteMany({
        where: { id: { in: [organization, otherOrganization] } },
      });
      await system.user.deleteMany({ where: { id: { in: userIds } } });
    } finally {
      await readDb.prisma.$disconnect();
      await readDb.pool.end();
      await prisma.$disconnect();
      await db.pool.end();
    }
  });

  it("exposes only the public goal query functions", () => {
    expect(Object.keys(goalQueries).sort()).toEqual([
      "hasPendingGoalApproval",
      "listGoals",
      "readGoal",
      "readGoalHistory",
    ]);
    expect(goalQueries.hasPendingGoalApproval).toBe(sourcePendingApproval);
    expect(readGoal).toBe(sourceRead);
    expect(listGoals).toBe(sourceList);
    expect(readGoalHistory).toBe(sourceHistory);
  });

  it("lets the owner read their goal, list and history as the source does", async () => {
    const goalId = await addGoal(ada);
    // The decision is written and committed on the writer connection; the reads run on another.
    await recordSystem(goalId, `cmd-pause-${suffix}`, `raw-pause-${suffix}`, {
      phase: "paused",
      revision: 2n,
    });

    const session = sessionOf(ada);
    const answers = await inTenant(session, async (tx) => {
      const goal: GoalRead = await readGoal(tx, session, goalId);
      const list: GoalListPage = await listGoals(tx, session, "all", null, 10);
      const history: GoalHistoryPage = await readGoalHistory(tx, session, goalId, null, 10);
      expect(goal).toEqual(await sourceRead(tx, session, goalId));
      expect(list).toEqual(await sourceList(tx, session, "all", null, 10));
      expect(history).toEqual(await sourceHistory(tx, session, goalId, null, 10));
      return { goal, list, history };
    });

    expect(answers.goal).toMatchObject({
      unchanged: false,
      snapshot: { id: goalId, revision: 2n, phase: "paused" },
    });
    expect(answers.list.items.map((item) => item.id)).toContain(goalId);
    expect(answers.history.rows.map((row) => row.revision)).toEqual([2n]);
  });

  it("refuses everyone but the owner alike, whether or not the goal exists", async () => {
    const goalId = await addGoal(ada);
    const missing = randomUUID();
    const readers: readonly [string, GoalSession][] = [
      ["another tenant in their own Space", sessionOf(zoe, otherSpace)],
      ["another member of the goal's Space", sessionOf(bea)],
      ["another tenant in the goal's Space", sessionOf(zoe)],
    ];

    for (const [reader, session] of readers) {
      const refusals = await inTenant(session, async (tx) => [
        await refusalOf(readGoal(tx, session, goalId)),
        await refusalOf(readGoal(tx, session, missing)),
        await refusalOf(readGoalHistory(tx, session, goalId, null, 10)),
        await refusalOf(readGoalHistory(tx, session, missing, null, 10)),
      ]);
      for (const error of refusals) {
        expect(error, reader).toBeInstanceOf(IsolationError);
        expect(wordingOf(error), reader).toBe("IsolationError: Resource not found");
      }
    }
  });

  it("lists the owner's goal for the owner alone", async () => {
    const goalId = await addGoal(ada);
    const owner = sessionOf(ada);
    const own = await inTenant(owner, (tx) => listGoals(tx, owner, "all", null, 10));
    expect(own.items.map((item) => item.id)).toContain(goalId);

    const others: readonly [string, GoalSession][] = [
      ["another tenant in their own Space", sessionOf(zoe, otherSpace)],
      ["another member of the goal's Space", sessionOf(bea)],
    ];
    for (const [reader, session] of others) {
      const page = await inTenant(session, (tx) => listGoals(tx, session, "all", null, 10));
      expect(page, reader).toEqual({ items: [], nextCursor: null });
    }

    // With no member instance in the Space there is no list at all.
    const outsider = sessionOf(zoe);
    const refusal = await inTenant(outsider, (tx) =>
      refusalOf(listGoals(tx, outsider, "all", null, 10)),
    );
    expect(refusal).toBeInstanceOf(IsolationError);
  });

  it("leaves nothing behind when a read's transaction fails", async () => {
    const goalId = await addGoal(ada);
    const session = sessionOf(ada);
    const stored = async () => {
      const goal = await system.goal.findUniqueOrThrow({
        where: { id: goalId },
        select: { revision: true, phase: true },
      });
      const journal = await system.goalJournal.count({ where: { goalId } });
      return { revision: goal.revision, phase: goal.phase, journal };
    };
    const before = { revision: 1n, phase: "idle", journal: 0 };
    expect(await stored()).toEqual(before);

    const failure = await inTenant(session, async (tx) => {
      await readGoal(tx, session, goalId);
      await listGoals(tx, session, "all", null, 10);
      await readGoalHistory(tx, session, goalId, null, 10);
      throw new Error("the request fails after its reads");
    }).then(
      () => null,
      (error: unknown) => error,
    );
    expect(failure).toBeInstanceOf(Error);
    expect((failure as Error).message).toBe("the request fails after its reads");
    expect(await stored()).toEqual(before);
  });
});
