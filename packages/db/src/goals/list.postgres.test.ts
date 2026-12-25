import { randomUUID } from "node:crypto";
import { ClientError } from "@rakazo/core";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { PrismaClient } from "../database/client.js";
import { createDb } from "../database/client.js";
import { asSystem, runAsSystem, runAsTenant } from "../database/row-security.js";
import { IsolationError } from "../database/scope.js";
import type { GoalListFilter, GoalListPage } from "./list.js";
import { listGoals } from "./list.js";
import type { GoalSession } from "./scope.js";

const databaseUrl = process.env.DATABASE_URL;
const describePostgres = process.env.VERIFY_DATABASE && databaseUrl ? describe : describe.skip;

type Member = { userId: string; membershipId: string; threadId: string };
type Chat = { botId: string; threadId: string };

describePostgres("listGoals (PostgreSQL)", () => {
  const suffix = randomUUID();
  const organization = `goal-list-org-${suffix}`;
  const space = `goal-list-space-${suffix}`;
  const otherSpace = `goal-list-other-${suffix}`;
  const reason = "goal list test";
  const at = (minutes: number): Date =>
    new Date(Date.parse("2026-01-15T09:00:00Z") + minutes * 60_000);
  let db: ReturnType<typeof createDb>;
  let prisma: PrismaClient;
  let system: PrismaClient;
  let botId = "";
  let ada: Member;
  let bea: Member;
  let adaOther: Member;
  let cy: Member;
  let dee: Member;
  let otherBotId = "";
  const userIds: string[] = [];

  const addUser = async (name: string): Promise<Member> => {
    const userId = `goal-list-${name}-${suffix}`;
    userIds.push(userId);
    await system.user.create({
      data: { id: userId, name, email: `${userId}@example.test`, emailVerified: false },
    });
    await system.member.create({
      data: {
        id: randomUUID(),
        organizationId: organization,
        userId,
        role: "owner",
        createdAt: new Date(),
      },
    });
    return { userId, membershipId: "", threadId: "" };
  };

  // A member instance in a Space, with its private chat with the Space's planner.
  const join = async (member: Member, spaceId = space, chatBotId = botId): Promise<Member> => {
    const membership = await system.spaceMember.create({
      data: {
        id: randomUUID(),
        organizationId: organization,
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

  // A private chat of the member with a new bot, leaving the member's own chat alone.
  const newChat = async (member: Member): Promise<Chat> => {
    const bot = await system.bot.create({
      data: { spaceId: space, userId: member.userId, name: "List planner", color: "blue" },
    });
    const thread = await system.thread.create({
      data: {
        spaceId: space,
        userId: member.userId,
        memberBotId: bot.id,
        memberUserId: member.userId,
      },
    });
    return { botId: bot.id, threadId: thread.id };
  };

  const addGoal = async (
    member: Member,
    fixture: {
      id?: string;
      phase?: string;
      spaceId?: string;
      chat?: Chat;
      membershipId?: string;
      revision?: bigint;
    } = {},
  ): Promise<string> => {
    const id = fixture.id ?? randomUUID();
    const chat = fixture.chat ?? { botId, threadId: member.threadId };
    await system.goal.create({
      data: {
        id,
        spaceId: fixture.spaceId ?? space,
        ownerId: member.userId,
        membershipId: fixture.membershipId ?? member.membershipId,
        botId: chat.botId,
        threadId: chat.threadId,
        creationKey: `creation-key-${id}`,
        creationHash: `creation-hash-${id}`,
        instructionRef: `instruction-${id}`,
        policyRef: `policy-${id}`,
        phase: fixture.phase ?? "idle",
        revision: fixture.revision ?? 1n,
      },
    });
    return id;
  };

  const bump = (id: string, when: Date): Promise<unknown> =>
    system.goal.update({ where: { id }, data: { updatedAt: when } });

  const sessionOf = (member: { userId: string }, spaceId = space): GoalSession => ({
    userId: member.userId,
    spaceId,
  });

  // A list as a request runs it: inside the signed-in member's context and transaction.
  const listAs = (
    client: PrismaClient,
    session: GoalSession,
    filter: GoalListFilter,
    after: string | null,
    limit: number,
  ): Promise<GoalListPage> =>
    runAsTenant(session, () =>
      client.$transaction((tx) => listGoals(tx, session, filter, after, limit), {
        timeout: 20_000,
      }),
    );

  const systemListAs = (
    session: GoalSession,
    filter: GoalListFilter,
    after: string | null,
    limit: number,
  ): Promise<GoalListPage> =>
    runAsSystem(reason, () =>
      prisma.$transaction((tx) => listGoals(tx, session, filter, after, limit), {
        timeout: 20_000,
      }),
    );

  const idsOf = (page: GoalListPage): string[] => page.items.map((item) => item.id);

  // What a call refused with; a call that resolves at all fails the test.
  const refusalOf = async (work: Promise<unknown>, expected: "client" | "isolation") => {
    const outcome = await work.then(
      (value) => ({ refused: false as const, value }),
      (error: unknown) => ({ refused: true as const, error }),
    );
    if (!outcome.refused) {
      throw new Error(
        `expected the list to refuse but it resolved with ${JSON.stringify(outcome.value)}`,
      );
    }
    if (expected === "isolation") {
      expect(outcome.error).toBeInstanceOf(IsolationError);
      return;
    }
    expect(outcome.error).toBeInstanceOf(ClientError);
    if (!(outcome.error instanceof ClientError)) throw new Error("expected a ClientError");
    expect(outcome.error.kind).toBe("BAD_REQUEST");
  };

  beforeAll(async () => {
    db = createDb(databaseUrl!);
    prisma = db.prisma;
    system = asSystem(prisma, reason);
    const now = new Date();
    await system.organization.create({
      data: { id: organization, name: "Goal list", slug: organization, createdAt: now },
    });
    await system.space.create({ data: { id: space, organizationId: organization, name: "Goals" } });
    await system.space.create({
      data: { id: otherSpace, organizationId: organization, name: "Other" },
    });
    const adaUser = await addUser("ada");
    const beaUser = await addUser("bea");
    const cyUser = await addUser("cy");
    const deeUser = await addUser("dee");
    botId = (
      await system.bot.create({
        data: { spaceId: space, userId: adaUser.userId, name: "Planner", color: "blue" },
      })
    ).id;
    ada = await join(adaUser);
    bea = await join(beaUser);
    const otherBot = await system.bot.create({
      data: { spaceId: otherSpace, userId: adaUser.userId, name: "Other planner", color: "blue" },
    });
    otherBotId = otherBot.id;
    adaOther = await join(adaUser, otherSpace, otherBot.id);
    cy = await join(cyUser);
    dee = await join(deeUser);
  });

  afterAll(async () => {
    if (!prisma) return;
    try {
      await system.goal.deleteMany({ where: { spaceId: { in: [space, otherSpace] } } });
      await system.organization.deleteMany({ where: { id: organization } });
      await system.user.deleteMany({ where: { id: { in: userIds } } });
    } finally {
      await prisma.$disconnect();
      await db.pool.end();
    }
  });

  it("orders pending goals ahead of review, running and the rest across two stable pages", async () => {
    // The card's example: four goals updated at the same instant, listed two per page.
    const g1 = await addGoal(ada, { id: `goal-list-a-${suffix}` });
    const g2 = await addGoal(ada, { id: `goal-list-b-${suffix}`, phase: "waiting_input" });
    const g3 = await addGoal(ada, { id: `goal-list-z-${suffix}` });
    const g4 = await addGoal(ada, { id: `goal-list-m-${suffix}`, phase: "review" });
    for (const id of [g1, g2, g3, g4]) await bump(id, at(0));

    const page1 = await listAs(prisma, sessionOf(ada), "all", null, 2);
    expect(idsOf(page1)).toEqual([g2, g4]);
    expect(typeof page1.nextCursor).toBe("string");

    const page2 = await listAs(prisma, sessionOf(ada), "all", page1.nextCursor, 2);
    expect(idsOf(page2)).toEqual([g1, g3]);
    expect(page2.nextCursor).toBeNull();
    expect(new Set([...idsOf(page1), ...idsOf(page2)]).size).toBe(4);
  });

  it("breaks equal-standing ties by most recently updated first", async () => {
    const g3 = `goal-list-z-${suffix}`;
    await bump(g3, at(30));

    const page = await listAs(prisma, sessionOf(ada), "all", null, 50);
    expect(idsOf(page)).toEqual([
      `goal-list-b-${suffix}`,
      `goal-list-m-${suffix}`,
      g3,
      `goal-list-a-${suffix}`,
    ]);
    expect(page.nextCursor).toBeNull();
  });

  it("keeps taking only still-permitted rows off an old cursor after a revocation", async () => {
    const r1 = await addGoal(cy, { id: `goal-list-r1-${suffix}` });
    const r2 = await addGoal(cy, { id: `goal-list-r2-${suffix}` });
    const r3Chat = await newChat(cy);
    const r3 = await addGoal(cy, { id: `goal-list-r3-${suffix}`, chat: r3Chat });
    const r4 = await addGoal(cy, { id: `goal-list-r4-${suffix}` });
    await bump(r1, at(50));
    await bump(r2, at(40));
    await bump(r3, at(30));
    await bump(r4, at(20));

    const page1 = await listAs(prisma, sessionOf(cy), "all", null, 2);
    expect(idsOf(page1)).toEqual([r1, r2]);

    await system.thread.delete({ where: { id: r3Chat.threadId } });

    const page2 = await listAs(prisma, sessionOf(cy), "all", page1.nextCursor, 2);
    expect(idsOf(page2)).toEqual([r4]);
    expect(page2.nextCursor).toBeNull();

    const fresh = await listAs(prisma, sessionOf(cy), "all", null, 50);
    expect(idsOf(fresh)).toEqual([r1, r2, r4]);
  });

  it("hides a goal whose chat anchor no longer names its bot", async () => {
    const s1Chat = await newChat(dee);
    const s1 = await addGoal(dee, { id: `goal-list-s1-${suffix}`, chat: s1Chat });

    const before = await listAs(prisma, sessionOf(dee), "all", null, 10);
    expect(idsOf(before)).toEqual([s1]);

    const otherBot = await system.bot.create({
      data: { spaceId: space, userId: dee.userId, name: "Other planner", color: "blue" },
    });
    await system.thread.update({
      where: { id: s1Chat.threadId },
      data: { memberBotId: otherBot.id },
    });

    const after = await listAs(prisma, sessionOf(dee), "all", null, 10);
    expect(after).toEqual({ items: [], nextCursor: null });
  });

  it("refuses a cursor minted for another member or another Space", async () => {
    const adaCursor = (await listAs(prisma, sessionOf(ada), "all", null, 2)).nextCursor;
    expect(typeof adaCursor).toBe("string");

    await refusalOf(listAs(prisma, sessionOf(bea), "all", adaCursor, 2), "client");
    await refusalOf(listAs(prisma, sessionOf(ada, otherSpace), "all", adaCursor, 2), "client");
  });

  it("refuses a cursor reused with another filter and unknown filters", async () => {
    const adaCursor = (await listAs(prisma, sessionOf(ada), "all", null, 2)).nextCursor;

    await refusalOf(
      listAs(prisma, sessionOf(ada), "waiting" as GoalListFilter, adaCursor, 2),
      "client",
    );
    await refusalOf(listAs(prisma, sessionOf(ada), "waiting" as GoalListFilter, null, 2), "client");
  });

  it("refuses malformed cursors", async () => {
    await refusalOf(listAs(prisma, sessionOf(ada), "all", "not-a-cursor", 2), "client");
    await refusalOf(
      listAs(prisma, sessionOf(ada), "all", Buffer.from("[]").toString("base64url"), 2),
      "client",
    );
  });

  it("caps the page length and serves a one-row page", async () => {
    await refusalOf(listAs(prisma, sessionOf(ada), "all", null, 0), "client");
    await refusalOf(listAs(prisma, sessionOf(ada), "all", null, 101), "client");
    await refusalOf(listAs(prisma, sessionOf(ada), "all", null, 1.5), "client");
    await refusalOf(
      listAs(prisma, sessionOf(ada), "all", null, "2" as unknown as number),
      "client",
    );

    const page = await listAs(prisma, sessionOf(ada), "all", null, 1);
    expect(idsOf(page)).toEqual([`goal-list-b-${suffix}`]);
    expect(typeof page.nextCursor).toBe("string");
  });

  it("gives the owner the same page under tenant and system contexts without other members", async () => {
    const beaGoal = await addGoal(bea, { id: `goal-list-bea-${suffix}` });
    await bump(beaGoal, at(59));

    const expected = [
      `goal-list-b-${suffix}`,
      `goal-list-m-${suffix}`,
      `goal-list-z-${suffix}`,
      `goal-list-a-${suffix}`,
    ];
    const tenantPage = await listAs(prisma, sessionOf(ada), "all", null, 50);
    expect(idsOf(tenantPage)).toEqual(expected);
    const systemPage = await systemListAs(sessionOf(ada), "all", null, 50);
    expect(systemPage).toEqual(tenantPage);
    expect(idsOf(systemPage)).toEqual(expected);
  });

  it("refuses a caller whose own membership is gone, even under a system context", async () => {
    await system.spaceMember.delete({ where: { id: bea.membershipId } });

    await refusalOf(listAs(prisma, sessionOf(bea), "all", null, 10), "isolation");
    await refusalOf(systemListAs(sessionOf(bea), "all", null, 10), "isolation");
  });

  it("lists only the session's Space and an empty member gets an empty page", async () => {
    const otherGoal = await addGoal(ada, {
      id: `goal-list-os-${suffix}`,
      spaceId: otherSpace,
      chat: { botId: otherBotId, threadId: adaOther.threadId },
      membershipId: adaOther.membershipId,
    });

    const otherPage = await listAs(prisma, sessionOf(ada, otherSpace), "all", null, 50);
    expect(idsOf(otherPage)).toEqual([otherGoal]);

    const deePage = await listAs(prisma, sessionOf(dee), "all", null, 10);
    expect(deePage).toEqual({ items: [], nextCursor: null });
  });
});
