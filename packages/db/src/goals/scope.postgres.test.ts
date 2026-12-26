import { randomUUID } from "node:crypto";
import { deferred } from "@rakazo/core/test-async";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import type { PrismaClient } from "../database/client.js";
import { createDb } from "../database/client.js";
import { asSystem, runAsSystem, runAsTenant } from "../database/row-security.js";
import { IsolationError } from "../database/scope.js";
import { SpaceDeletionInProgressError, SpacePausedError } from "../spaces/spaces.js";
import type { GoalScope, GoalSession } from "./scope.js";
import { requireGoalScope } from "./scope.js";

const databaseUrl = process.env.DATABASE_URL;
const describePostgres = process.env.VERIFY_DATABASE && databaseUrl ? describe : describe.skip;

/** One deadline for every poll of a barrier, inside the transactions' 20s budget. */
const BARRIER_POLL_BUDGET_MS = 4_000;

type Member = { userId: string; membershipId: string; threadId: string };
type Chat = { botId: string; threadId: string };

describePostgres("requireGoalScope (PostgreSQL)", () => {
  const suffix = randomUUID();
  const organization = `goal-scope-org-${suffix}`;
  const space = `goal-scope-space-${suffix}`;
  const otherSpace = `goal-scope-other-${suffix}`;
  const reason = "goal scope test";
  let db: ReturnType<typeof createDb>;
  let prisma: PrismaClient;
  let system: PrismaClient;
  let botId = "";
  let ada: Member;
  let bea: Member;
  const userIds: string[] = [];

  const addMember = async (name: string): Promise<Member> => {
    const userId = `goal-scope-${name}-${suffix}`;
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
  const join = async (member: Member, spaceId = space, chatBotId = botId) => {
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
    return { membershipId: membership.id, threadId: thread.id };
  };

  // A private chat of the member with a new bot.
  const newChat = async (member: Member): Promise<Chat> => {
    const bot = await system.bot.create({
      data: { spaceId: space, userId: member.userId, name: "Planner to go", color: "blue" },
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

  const sessionOf = (member: Member, spaceId = space): GoalSession => ({
    userId: member.userId,
    spaceId,
  });

  const goalFor = (member: Member, id: string, chat?: Chat) => ({
    id,
    spaceId: space,
    ownerId: member.userId,
    membershipId: member.membershipId,
    botId: chat?.botId ?? botId,
    threadId: chat?.threadId ?? member.threadId,
    creationKey: `k-${id}`,
    creationHash: `hash-${id}`,
    instructionRef: `instruction-${id}`,
    policyRef: `policy-${id}`,
  });

  // The check as a request runs it, inside the signed-in member's context and transaction.
  const check = (session: GoalSession, goalId: string): Promise<GoalScope> =>
    runAsTenant(session, () =>
      prisma.$transaction((tx) => requireGoalScope(tx, session, goalId), { timeout: 20_000 }),
    );

  // The same check where row-level security is bypassed, so only its own comparisons decide.
  const checkAsSystem = (session: GoalSession, goalId: string): Promise<GoalScope> =>
    runAsSystem(reason, () =>
      prisma.$transaction((tx) => requireGoalScope(tx, session, goalId), { timeout: 20_000 }),
    );

  // Reads on a second pool, so the read runs on a connection that ran no check.
  const readElsewhere = <T>(read: (client: PrismaClient) => Promise<T>): Promise<T> => {
    const other = createDb(databaseUrl!);
    return runAsSystem(reason, () => read(other.prisma)).finally(() =>
      Promise.all([other.prisma.$disconnect(), other.pool.end()]),
    );
  };

  // A raw client whose session keeps the system settings, so it can lock protected rows.
  const barrierClient = (what: string) =>
    runAsSystem(`test barrier: ${what}`, () => db.pool.connect());

  // Keeps a rejection from going unhandled while the test waits on a barrier.
  const track = <T>(work: Promise<T>): Promise<T> => {
    work.catch(() => undefined);
    return work;
  };

  // Waits until PostgreSQL itself shows a session waiting for a lock `holder` holds.
  const waitForBlockedOn = async (holder: number, what: string, deadline: number) => {
    const monitor = await db.pool.connect();
    try {
      await vi.waitFor(
        async () => {
          const { rows } = await monitor.query(
            "SELECT pid FROM pg_stat_activity WHERE wait_event_type = 'Lock' AND pg_blocking_pids(pid) @> ARRAY[$1::int]",
            [holder],
          );
          if (!rows[0]) {
            throw new Error(`timed out waiting for ${what} to block on backend ${holder}`);
          }
        },
        { interval: 100, timeout: Math.max(0, deadline - performance.now()) },
      );
    } finally {
      monitor.release();
    }
  };

  beforeAll(async () => {
    db = createDb(databaseUrl!);
    prisma = db.prisma;
    system = asSystem(prisma);
    const now = new Date();
    await system.organization.create({
      data: { id: organization, name: "Goal scope", slug: organization, createdAt: now },
    });
    await system.space.create({ data: { id: space, organizationId: organization, name: "Goals" } });
    await system.space.create({
      data: { id: otherSpace, organizationId: organization, name: "Other" },
    });
    const adaUser = await addMember("ada");
    const beaUser = await addMember("bea");
    botId = (
      await system.bot.create({
        data: { spaceId: space, userId: adaUser.userId, name: "Planner", color: "blue" },
      })
    ).id;
    ada = { ...adaUser, ...(await join(adaUser)) };
    bea = { ...beaUser, ...(await join(beaUser)) };
    const otherBot = await system.bot.create({
      data: { spaceId: otherSpace, userId: ada.userId, name: "Other planner", color: "blue" },
    });
    await join(ada, otherSpace, otherBot.id);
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

  it("gives a member the trusted scope of their own goal, the same on a second check", async () => {
    const goal = await system.goal.create({ data: goalFor(ada, `goal-scope-own-${suffix}`) });
    const session = sessionOf(ada);
    const expected: GoalScope = {
      goalId: goal.id,
      memberId: ada.membershipId,
      threadId: ada.threadId,
      botId,
    };

    const scope = await runAsTenant(session, () =>
      prisma.$transaction(async (tx) => {
        const first = await requireGoalScope(tx, session, goal.id);
        expect(await requireGoalScope(tx, session, goal.id)).toEqual(first);
        return first;
      }),
    );
    expect(scope).toEqual(expected);
    expect(await checkAsSystem(session, goal.id)).toEqual(expected);
  });

  it("answers one not-found for every goal that is not the session's own", async () => {
    const own = await system.goal.create({ data: goalFor(ada, `goal-scope-ada-${suffix}`) });
    const foreign = await system.goal.create({ data: goalFor(bea, `goal-scope-bea-${suffix}`) });
    const outsider = await addMember("outsider");
    const cases: Array<[string, GoalSession, string]> = [
      ["another member's goal", sessionOf(bea), own.id],
      ["another Space", sessionOf(ada, otherSpace), own.id],
      ["an unknown id", sessionOf(ada), `goal-scope-missing-${suffix}`],
      ["an empty identity", { spaceId: space, userId: "" }, own.id],
      ["someone outside the Space", sessionOf(outsider), own.id],
      [
        "the owner named in the request",
        { ...sessionOf(bea), ownerId: ada.userId } as GoalSession,
        own.id,
      ],
    ];
    const failures: Error[] = [];
    for (const [label, session, goalId] of cases) {
      const failure: unknown = await check(session, goalId).catch((error: unknown) => error);
      expect(failure, label).toBeInstanceOf(IsolationError);
      failures.push(failure as Error);
    }
    expect(new Set(failures.map((failure) => failure.message))).toEqual(
      new Set(["Resource not found"]),
    );
    // Without row-level security the check alone still refuses the other member.
    await expect(checkAsSystem(sessionOf(bea), own.id)).rejects.toBeInstanceOf(IsolationError);

    // None of the refused checks touched either goal.
    expect(
      await readElsewhere((client) =>
        client.goal.findMany({
          where: { id: { in: [own.id, foreign.id] } },
          select: { id: true, ownerId: true, membershipId: true, threadId: true, botId: true },
          orderBy: { id: "asc" },
        }),
      ),
    ).toEqual([
      {
        id: own.id,
        ownerId: ada.userId,
        membershipId: ada.membershipId,
        threadId: ada.threadId,
        botId,
      },
      {
        id: foreign.id,
        ownerId: bea.userId,
        membershipId: bea.membershipId,
        threadId: bea.threadId,
        botId,
      },
    ]);
  });

  it("refuses a Space that takes no new work while paused or being deleted", async () => {
    const goal = await system.goal.create({ data: goalFor(ada, `goal-scope-space-${suffix}`) });
    const session = sessionOf(ada);
    expect(await check(session, goal.id)).toMatchObject({ goalId: goal.id });

    await system.space.update({ where: { id: space }, data: { pausedAt: new Date() } });
    try {
      await expect(check(session, goal.id)).rejects.toBeInstanceOf(SpacePausedError);
    } finally {
      await system.space.update({ where: { id: space }, data: { pausedAt: null } });
    }
    await system.space.update({ where: { id: space }, data: { deletingAt: new Date() } });
    try {
      await expect(check(session, goal.id)).rejects.toBeInstanceOf(SpaceDeletionInProgressError);
    } finally {
      await system.space.update({ where: { id: space }, data: { deletingAt: null } });
    }
    expect(await check(session, goal.id)).toMatchObject({ goalId: goal.id });
  });

  it("refuses a goal once its chat is gone or names another bot", async () => {
    const chat = await newChat(ada);
    const chatGoal = await system.goal.create({
      data: goalFor(ada, `goal-scope-chat-${suffix}`, chat),
    });
    expect(await checkAsSystem(sessionOf(ada), chatGoal.id)).toMatchObject({
      threadId: chat.threadId,
      botId: chat.botId,
    });
    await runAsTenant(sessionOf(ada), () => prisma.thread.delete({ where: { id: chat.threadId } }));
    await expect(checkAsSystem(sessionOf(ada), chatGoal.id)).rejects.toBeInstanceOf(IsolationError);

    const siblingBot = await system.bot.create({
      data: { spaceId: space, userId: ada.userId, name: "Another planner", color: "blue" },
    });
    const mismatched = await system.goal.create({
      data: { ...goalFor(ada, `goal-scope-bot-${suffix}`), botId: siblingBot.id },
    });
    await expect(checkAsSystem(sessionOf(ada), mismatched.id)).rejects.toBeInstanceOf(
      IsolationError,
    );

    // The rows are kept; only the scope check refuses them.
    const kept = await runAsSystem(reason, () =>
      prisma.goal.findMany({
        where: { id: { in: [chatGoal.id, mismatched.id] } },
        select: { id: true, threadId: true, botId: true },
        orderBy: { id: "asc" },
      }),
    );
    expect(kept).toEqual([
      { id: mismatched.id, threadId: ada.threadId, botId: siblingBot.id },
      { id: chatGoal.id, threadId: null, botId: chat.botId },
    ]);
  });

  it("waits for the member lock and finds nothing once that member has left and rejoined", async () => {
    const danaUser = await addMember("dana");
    const dana: Member = { ...danaUser, ...(await join(danaUser)) };
    const goal = await system.goal.create({ data: goalFor(dana, `goal-scope-wait-${suffix}`) });
    const session = sessionOf(dana);
    const holder = await barrierClient("member lock");
    try {
      await holder.query("BEGIN");
      await holder.query(
        'SELECT "id" FROM "space_members" WHERE "spaceId" = $1 AND "userId" = $2 FOR UPDATE',
        [space, dana.userId],
      );
      const { rows: own } = await holder.query<{ pid: number }>("SELECT pg_backend_pid() AS pid");
      const reading = track(check(session, goal.id));
      await waitForBlockedOn(
        own[0]!.pid,
        "the scope check",
        performance.now() + BARRIER_POLL_BUDGET_MS,
      );

      // Dana leaves and rejoins in the transaction that holds her member row.
      await holder.query('DELETE FROM "space_members" WHERE "spaceId" = $1 AND "userId" = $2', [
        space,
        dana.userId,
      ]);
      await holder.query(
        `INSERT INTO "space_members" ("id", "organizationId", "spaceId", "userId", "role", "createdAt")
         VALUES ($1, $2, $3, $4, 'owner', now())`,
        [randomUUID(), organization, space, dana.userId],
      );
      await holder.query("COMMIT");
      await expect(reading).rejects.toBeInstanceOf(IsolationError);
    } finally {
      await holder.query("ROLLBACK").catch(() => undefined);
      holder.release();
    }

    // The same account is back in the Space on a new member instance, and still finds nothing,
    // with or without row-level security.
    await expect(check(session, goal.id)).rejects.toBeInstanceOf(IsolationError);
    await expect(checkAsSystem(session, goal.id)).rejects.toBeInstanceOf(IsolationError);
  });

  it("waits for the chat lock and finds nothing once the chat is gone", async () => {
    const chat = await newChat(ada);
    const goal = await system.goal.create({
      data: goalFor(ada, `goal-scope-chat-lock-${suffix}`, chat),
    });
    const holder = await barrierClient("chat lock");
    try {
      await holder.query("BEGIN");
      await holder.query("SELECT id FROM threads WHERE id = $1 FOR UPDATE", [chat.threadId]);
      const { rows: own } = await holder.query<{ pid: number }>("SELECT pg_backend_pid() AS pid");
      const reading = track(check(sessionOf(ada), goal.id));
      await waitForBlockedOn(
        own[0]!.pid,
        "the scope check",
        performance.now() + BARRIER_POLL_BUDGET_MS,
      );

      await holder.query("DELETE FROM threads WHERE id = $1", [chat.threadId]);
      await holder.query("COMMIT");
      await expect(reading).rejects.toBeInstanceOf(IsolationError);
    } finally {
      await holder.query("ROLLBACK").catch(() => undefined);
      holder.release();
    }
  });

  it("keeps the chat it checked locked until the transaction ends", async () => {
    const chat = await newChat(ada);
    const goal = await system.goal.create({
      data: goalFor(ada, `goal-scope-lock-${suffix}`, chat),
    });
    const session = sessionOf(ada);
    const entered = deferred<{ scope: GoalScope; pid: number }>();
    const release = deferred();
    const transaction = track(
      runAsTenant(session, () =>
        prisma.$transaction(
          async (tx) => {
            const scope = await requireGoalScope(tx, session, goal.id);
            const [own] = await tx.$queryRaw<Array<{ pid: number }>>`
              SELECT pg_backend_pid() AS pid
            `;
            entered.resolve({ scope, pid: own!.pid });
            await release.promise;
            return scope;
          },
          { timeout: 20_000 },
        ),
      ),
    );
    const { scope, pid } = await entered.promise;
    expect(scope).toEqual({
      goalId: goal.id,
      memberId: ada.membershipId,
      threadId: chat.threadId,
      botId: chat.botId,
    });

    // Another connection cannot remove the chat while the transaction that checked it is open.
    const deletion = track(
      runAsTenant(session, () => prisma.thread.delete({ where: { id: chat.threadId } })),
    );
    await waitForBlockedOn(pid, "the chat removal", performance.now() + BARRIER_POLL_BUDGET_MS);
    release.resolve();
    await transaction;
    await deletion;

    await expect(check(session, goal.id)).rejects.toBeInstanceOf(IsolationError);
  });
});
