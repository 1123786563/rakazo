import { randomUUID } from "node:crypto";
import { deferred } from "@rakazo/core/test-async";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { PrismaClient } from "../database/client.js";
import { createDb } from "../database/client.js";
import { asSystem, runAsSystem, runAsTenant } from "../database/row-security.js";
import { IsolationError } from "../database/scope.js";
import type { DecisionReceipt, RecordedDecision } from "./journal.js";
import { IdempotencyConflictError, recordDecisionIn, StaleRevisionError } from "./journal.js";
import type { GoalSession } from "./scope.js";

const databaseUrl = process.env.DATABASE_URL;
const describePostgres = process.env.VERIFY_DATABASE && databaseUrl ? describe : describe.skip;

type Member = { userId: string; membershipId: string; threadId: string };
type Chat = { botId: string; threadId: string };

describePostgres("recordDecisionIn (PostgreSQL)", () => {
  const suffix = randomUUID();
  const organization = `goal-journal-org-${suffix}`;
  const space = `goal-journal-space-${suffix}`;
  const otherSpace = `goal-journal-other-${suffix}`;
  const reason = "goal journal test";
  let db: ReturnType<typeof createDb>;
  let prisma: PrismaClient;
  let system: PrismaClient;
  let botId = "";
  let ada: Member;
  let bea: Member;
  const userIds: string[] = [];

  const addMember = async (name: string): Promise<Member> => {
    const userId = `goal-journal-${name}-${suffix}`;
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

  // A command as a request sends it: inside the signed-in member's context and transaction.
  const send = (
    member: Member,
    goalId: string,
    commandId: string,
    inputHash: string,
    receipt: DecisionReceipt,
  ): Promise<RecordedDecision> =>
    runAsTenant(sessionOf(member), () =>
      prisma.$transaction((tx) => recordDecisionIn(tx, goalId, commandId, inputHash, receipt), {
        timeout: 20_000,
      }),
    );

  const pause = (revision: bigint): DecisionReceipt => ({ phase: "paused", revision });
  const applied = (receipt: DecisionReceipt): RecordedDecision => ({ code: "applied", ...receipt });
  const replayed = (receipt: DecisionReceipt): RecordedDecision => ({
    code: "replayed",
    ...receipt,
  });

  // Reads on a second pool, so the read runs on a connection that ran no command.
  const stored = (goalId: string) => {
    const other = createDb(databaseUrl!);
    return runAsSystem(reason, async () => ({
      goal: await other.prisma.goal.findUniqueOrThrow({
        where: { id: goalId },
        select: { phase: true, revision: true },
      }),
      receipts: await other.prisma.goalJournal
        .findMany({
          where: { goalId },
          orderBy: { revision: "asc" },
          select: {
            commandKey: true,
            revision: true,
            inputHash: true,
            actorKind: true,
            disposition: true,
          },
        })
        .then((rows) =>
          rows.map((row) => [
            row.commandKey,
            row.revision,
            row.inputHash,
            row.actorKind,
            row.disposition,
          ]),
        ),
    })).finally(() => Promise.all([other.prisma.$disconnect(), other.pool.end()]));
  };

  // The same command, from a caller that catches the refusal and commits its transaction anyway.
  const sendAndKeep = (
    member: Member,
    goalId: string,
    commandId: string,
    inputHash: string,
    receipt: DecisionReceipt,
  ): Promise<RecordedDecision | unknown> =>
    runAsTenant(sessionOf(member), () =>
      prisma.$transaction(
        async (tx) => {
          try {
            return { decision: await recordDecisionIn(tx, goalId, commandId, inputHash, receipt) };
          } catch (error) {
            return { error };
          }
        },
        { timeout: 20_000 },
      ),
    ).then((outcome) => ("error" in outcome ? outcome.error : outcome.decision));

  beforeAll(async () => {
    db = createDb(databaseUrl!);
    prisma = db.prisma;
    system = asSystem(prisma);
    const now = new Date();
    await system.organization.create({
      data: { id: organization, name: "Goal journal", slug: organization, createdAt: now },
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

  it("hands back the first decision on a replay and leaves the goal at its later version", async () => {
    const goal = await system.goal.create({
      data: goalFor(ada, `goal-journal-replay-${suffix}`),
    });
    expect(await send(ada, goal.id, "k1", "h1", pause(2n))).toEqual(applied(pause(2n)));
    expect(await send(ada, goal.id, "k2", "h2", { phase: "idle", revision: 3n })).toEqual(
      applied({ phase: "idle", revision: 3n }),
    );
    // Sent again as it was written, from the version the client saw two versions ago.
    expect(await send(ada, goal.id, "k1", "h1", pause(2n))).toEqual(replayed(pause(2n)));
    // The same key and content carry the first decision, whatever receipt the caller passes now.
    expect(await send(ada, goal.id, "k1", "h1", { phase: "stopped", revision: 9n })).toEqual(
      replayed(pause(2n)),
    );
    expect(await stored(goal.id)).toEqual({
      goal: { phase: "idle", revision: 3n },
      receipts: [
        ["k1", 2n, "h1", "member", "paused"],
        ["k2", 3n, "h2", "member", "idle"],
      ],
    });
  });

  it("refuses a command key sent again with another content and leaves the goal alone", async () => {
    const goal = await system.goal.create({
      data: goalFor(ada, `goal-journal-conflict-${suffix}`),
    });
    await send(ada, goal.id, "k1", "h1", pause(2n));
    await send(ada, goal.id, "k2", "h2", { phase: "idle", revision: 3n });
    // The same number, now asking to stop. The caller catches the refusal and commits.
    const conflict = await sendAndKeep(ada, goal.id, "k1", "h-stop", {
      phase: "stopped",
      revision: 4n,
    });
    expect(conflict).toBeInstanceOf(IdempotencyConflictError);
    expect((conflict as IdempotencyConflictError).code).toBe("idempotency_conflict");
    // Replayed with its first content it still hands back only the first decision.
    expect(await send(ada, goal.id, "k1", "h1", pause(2n))).toEqual(replayed(pause(2n)));
    expect(await stored(goal.id)).toEqual({
      goal: { phase: "idle", revision: 3n },
      receipts: [
        ["k1", 2n, "h1", "member", "paused"],
        ["k2", 3n, "h2", "member", "idle"],
      ],
    });
  });

  it("refuses a new command that was written against a version the goal has left", async () => {
    const goal = await system.goal.create({
      data: goalFor(ada, `goal-journal-stale-${suffix}`),
    });
    await send(ada, goal.id, "k1", "h1", pause(2n));
    await send(ada, goal.id, "k2", "h2", { phase: "idle", revision: 3n });
    // A new number, written when the goal was at version 1 and arriving after two commands.
    const stale = await sendAndKeep(ada, goal.id, "k3", "h3", pause(2n));
    expect(stale).toBeInstanceOf(StaleRevisionError);
    expect((stale as StaleRevisionError).code).toBe("stale");
    // One that skipped a version is not written either.
    expect(
      await sendAndKeep(ada, goal.id, "k4", "h4", { phase: "stopped", revision: 5n }),
    ).toBeInstanceOf(StaleRevisionError);
    expect(await stored(goal.id)).toEqual({
      goal: { phase: "idle", revision: 3n },
      receipts: [
        ["k1", 2n, "h1", "member", "paused"],
        ["k2", 3n, "h2", "member", "idle"],
      ],
    });
  });

  it("leaves no receipt while the caller is open nor after it rolls back", async () => {
    const goal = await system.goal.create({
      data: goalFor(ada, `goal-journal-rollback-${suffix}`),
    });
    const written = deferred<void>();
    const release = deferred<void>();
    const pending = runAsTenant(sessionOf(ada), () =>
      prisma.$transaction(
        async (tx) => {
          await recordDecisionIn(tx, goal.id, "k1", "h1", pause(2n));
          written.resolve();
          await release.promise;
          throw new Error("the caller failed after the receipt was written");
        },
        { timeout: 20_000 },
      ),
    );
    pending.catch(() => undefined);
    await written.promise;
    // Another connection sees neither the receipt nor the goal change while the caller is open.
    expect((await stored(goal.id)).receipts).toEqual([]);
    release.resolve();
    await expect(pending).rejects.toThrow("the caller failed after the receipt was written");
    expect(await stored(goal.id)).toEqual({ goal: { phase: "idle", revision: 1n }, receipts: [] });

    // After the failure: two different commands commit, and the first replays.
    expect(await send(ada, goal.id, "k1", "h1", pause(2n))).toEqual(applied(pause(2n)));
    expect(await send(ada, goal.id, "k2", "h2", { phase: "idle", revision: 3n })).toEqual(
      applied({ phase: "idle", revision: 3n }),
    );
    expect(await send(ada, goal.id, "k1", "h1", pause(2n))).toEqual(replayed(pause(2n)));
    expect((await stored(goal.id)).receipts).toEqual([
      ["k1", 2n, "h1", "member", "paused"],
      ["k2", 3n, "h2", "member", "idle"],
    ]);
  });

  it("keeps a goal's receipts from everyone but the member it belongs to", async () => {
    // Another member of the Space, and the owner from another Space.
    const goal = await system.goal.create({
      data: goalFor(ada, `goal-journal-own-${suffix}`),
    });
    expect(await send(ada, goal.id, "k1", "h1", pause(2n))).toEqual(applied(pause(2n)));
    expect(await sendAndKeep(bea, goal.id, "k1", "h1", pause(2n))).toBeInstanceOf(IsolationError);
    expect(
      await runAsTenant(sessionOf(ada, otherSpace), () =>
        prisma
          .$transaction(
            async (tx) => {
              try {
                return { decision: await recordDecisionIn(tx, goal.id, "k1", "h1", pause(2n)) };
              } catch (error) {
                return { error };
              }
            },
            { timeout: 20_000 },
          )
          .then((outcome) => ("error" in outcome ? outcome.error : outcome.decision)),
      ),
    ).toBeInstanceOf(IsolationError);
    expect(await stored(goal.id)).toEqual({
      goal: { phase: "paused", revision: 2n },
      receipts: [["k1", 2n, "h1", "member", "paused"]],
    });

    // The owner loses the private chat the goal was started in: an old command gives nothing back.
    const chat = await newChat(ada);
    const unanchored = await system.goal.create({
      data: goalFor(ada, `goal-journal-unanchored-${suffix}`, chat),
    });
    await send(ada, unanchored.id, "k1", "h1", pause(2n));
    await system.thread.delete({ where: { id: chat.threadId } });
    expect(await sendAndKeep(ada, unanchored.id, "k1", "h1", pause(2n))).toBeInstanceOf(
      IsolationError,
    );
    expect(
      await sendAndKeep(ada, unanchored.id, "k2", "h2", { phase: "idle", revision: 3n }),
    ).toBeInstanceOf(IsolationError);

    // A member who left the Space is not the member instance the goal names.
    const calUser = await addMember("cal");
    const cal = { ...calUser, ...(await join(calUser)) };
    const left = await system.goal.create({
      data: goalFor(cal, `goal-journal-left-${suffix}`),
    });
    await send(cal, left.id, "k1", "h1", pause(2n));
    await system.spaceMember.delete({ where: { id: cal.membershipId } });
    expect(await sendAndKeep(cal, left.id, "k1", "h1", pause(2n))).toBeInstanceOf(IsolationError);
    expect(await stored(unanchored.id)).toEqual({
      goal: { phase: "paused", revision: 2n },
      receipts: [["k1", 2n, "h1", "member", "paused"]],
    });
    expect(await stored(left.id)).toEqual({
      goal: { phase: "paused", revision: 2n },
      receipts: [["k1", 2n, "h1", "member", "paused"]],
    });
  });

  it("records a key once when two requests with it arrive together", async () => {
    const goal = await system.goal.create({
      data: goalFor(ada, `goal-journal-race-${suffix}`),
    });
    const both = await Promise.all([
      send(ada, goal.id, "k1", "h1", pause(2n)),
      send(ada, goal.id, "k1", "h1", pause(2n)),
    ]);
    expect(both.map((one) => one.code).sort()).toEqual(["applied", "replayed"]);
    expect(both.map((one) => one.phase)).toEqual(["paused", "paused"]);
    expect(both.map((one) => one.revision)).toEqual([2n, 2n]);
    expect(await stored(goal.id)).toEqual({
      goal: { phase: "paused", revision: 2n },
      receipts: [["k1", 2n, "h1", "member", "paused"]],
    });
  });

  it("records a key once when two system writers reach it together", async () => {
    const goal = await system.goal.create({
      data: goalFor(ada, `goal-journal-system-race-${suffix}`),
    });
    const write = () =>
      runAsSystem(reason, () =>
        prisma.$transaction((tx) => recordDecisionIn(tx, goal.id, "k1", "h1", pause(2n))),
      );
    const both = await Promise.all([write(), write()]);
    expect(both.map((one) => one.code).sort()).toEqual(["applied", "replayed"]);
    expect(await stored(goal.id)).toEqual({
      goal: { phase: "paused", revision: 2n },
      receipts: [["k1", 2n, "h1", "system", "paused"]],
    });
  });

  it("refuses a goal that does not exist, from a member and from the system", async () => {
    const missing = `goal-journal-missing-${suffix}`;
    expect(await sendAndKeep(ada, missing, "k1", "h1", pause(2n))).toBeInstanceOf(IsolationError);
    const found = await runAsSystem(reason, () =>
      prisma
        .$transaction(async (tx) => {
          try {
            return { decision: await recordDecisionIn(tx, missing, "k1", "h1", pause(2n)) };
          } catch (error) {
            return { error };
          }
        })
        .then((outcome) => ("error" in outcome ? outcome.error : outcome.decision)),
    );
    expect(found).toBeInstanceOf(IsolationError);
  });

  it("records for a system context without a member, named as the system", async () => {
    const goal = await system.goal.create({
      data: goalFor(ada, `goal-journal-system-${suffix}`),
    });
    const recorded = await runAsSystem(reason, () =>
      prisma.$transaction((tx) => recordDecisionIn(tx, goal.id, "k1", "h1", pause(2n))),
    );
    expect(recorded).toEqual(applied(pause(2n)));
    expect(await stored(goal.id)).toEqual({
      goal: { phase: "paused", revision: 2n },
      receipts: [["k1", 2n, "h1", "system", "paused"]],
    });
  });
});
