import { randomUUID } from "node:crypto";
import { deferred } from "@rakazo/core/test-async";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { PrismaClient } from "../database/client.js";
import { createDb } from "../database/client.js";
import { asSystem, runAsSystem, runAsTenant } from "../database/row-security.js";
import { IsolationError } from "../database/scope.js";
import type { PauseGoalCommand } from "./control.js";
import { controlGoalIn, InvalidTransitionError } from "./control.js";
import type { RecordedDecision } from "./journal.js";
import { IdempotencyConflictError, StaleRevisionError } from "./journal.js";
import type { GoalSession } from "./scope.js";

const databaseUrl = process.env.DATABASE_URL;
const describePostgres = process.env.VERIFY_DATABASE && databaseUrl ? describe : describe.skip;

type Member = { userId: string; membershipId: string; threadId: string };

/** The phases a goal can be paused from, and the two it cannot. */
const OPEN_PHASES = [
  "idle",
  "ready",
  "running",
  "waiting_input",
  "waiting_resource",
  "budget",
  "review",
];

describePostgres("controlGoalIn (PostgreSQL)", () => {
  const suffix = randomUUID();
  const organization = `goal-control-org-${suffix}`;
  const space = `goal-control-space-${suffix}`;
  const otherSpace = `goal-control-other-${suffix}`;
  const reason = "goal control test";
  let db: ReturnType<typeof createDb>;
  let prisma: PrismaClient;
  let system: PrismaClient;
  let botId = "";
  let ada: Member;
  let bea: Member;
  const userIds: string[] = [];

  const addMember = async (name: string): Promise<Member> => {
    const userId = `goal-control-${name}-${suffix}`;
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

  // A member instance in a Space, with its private chat with that Space's planner.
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

  const sessionOf = (member: Member, spaceId = space): GoalSession => ({
    userId: member.userId,
    spaceId,
  });

  const goalFor = (member: Member, id: string) => ({
    id,
    spaceId: space,
    ownerId: member.userId,
    membershipId: member.membershipId,
    botId,
    threadId: member.threadId,
    creationKey: `k-${id}`,
    creationHash: `hash-${id}`,
    instructionRef: `instruction-${id}`,
    policyRef: `policy-${id}`,
  });

  const pauseCommand = (
    goalId: string,
    commandId: string,
    expectedRevision: bigint,
  ): PauseGoalCommand => ({ goalId, commandId, expectedRevision, op: "pause" });

  // A control command as a request sends it: inside the signed-in member's context and transaction.
  const sendAs = (session: GoalSession, command: PauseGoalCommand): Promise<RecordedDecision> =>
    runAsTenant(session, () =>
      prisma.$transaction((tx) => controlGoalIn(tx, session, command), { timeout: 20_000 }),
    );
  const send = (member: Member, command: PauseGoalCommand) => sendAs(sessionOf(member), command);

  // The same command, from a caller that catches the refusal and commits its transaction anyway.
  const sendAndKeepAs = (
    session: GoalSession,
    command: PauseGoalCommand,
  ): Promise<RecordedDecision | unknown> =>
    runAsTenant(session, () =>
      prisma.$transaction(
        async (tx) => {
          try {
            return { decision: await controlGoalIn(tx, session, command) };
          } catch (error) {
            return { error };
          }
        },
        { timeout: 20_000 },
      ),
    ).then((outcome) => ("error" in outcome ? outcome.error : outcome.decision));
  const sendAndKeep = (member: Member, command: PauseGoalCommand) =>
    sendAndKeepAs(sessionOf(member), command);

  // Reads on a second pool, so the read runs on a connection that ran no command.
  const stored = (goalId: string) => {
    const other = createDb(databaseUrl!);
    return runAsSystem(reason, async () => ({
      goal: await other.prisma.goal.findUniqueOrThrow({
        where: { id: goalId },
        select: { phase: true, revision: true, generation: true, grantEpoch: true },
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

  // Whether a promise is still waiting to end, be that well or badly.
  const stillWaiting = (settled: Promise<unknown>) =>
    Promise.race([
      settled.then(
        () => "settled",
        () => "settled",
      ),
      new Promise<string>((resolve) => setTimeout(() => resolve("waiting"), 300)),
    ]);

  const applied = { code: "applied", phase: "paused", revision: 2n };
  const replayed = { code: "replayed", phase: "paused", revision: 2n };
  const pausedAt2 = { phase: "paused", revision: 2n, generation: 2n, grantEpoch: 2n };
  const receipt = (commandId: string, actorKind: string, revision = 2n) => [
    commandId,
    revision,
    expect.stringMatching(/^[0-9a-f]{64}$/),
    actorKind,
    "paused",
  ];

  beforeAll(async () => {
    db = createDb(databaseUrl!);
    prisma = db.prisma;
    system = asSystem(prisma);
    const now = new Date();
    await system.organization.create({
      data: { id: organization, name: "Goal control", slug: organization, createdAt: now },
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

  it("pauses a goal at its next revision, raises generation and grant epoch once, and records the pause", async () => {
    const goal = await system.goal.create({
      data: goalFor(ada, `goal-control-pause-${suffix}`),
    });
    const k1 = randomUUID();
    expect(await send(ada, pauseCommand(goal.id, k1, 1n))).toEqual(applied);

    // Read back from a connection that ran no command, and as the member under row-level security.
    const after = await stored(goal.id);
    expect(after).toEqual({ goal: pausedAt2, receipts: [receipt(k1, "member")] });
    expect(
      await runAsTenant(sessionOf(ada), () =>
        prisma.goal.findUnique({
          where: { id: goal.id },
          select: { phase: true, revision: true, generation: true, grantEpoch: true },
        }),
      ),
    ).toEqual(pausedAt2);
    expect(
      await runAsTenant(sessionOf(bea), () => prisma.goal.count({ where: { id: goal.id } })),
    ).toBe(0);

    // The same command again returns the first receipt and raises nothing a second time.
    expect(await send(ada, pauseCommand(goal.id, k1, 1n))).toEqual(replayed);
    expect(await stored(goal.id)).toEqual(after);
  });

  it("pauses from every phase that is neither paused nor stopped", async () => {
    for (const phase of OPEN_PHASES) {
      const goal = await system.goal.create({
        data: { ...goalFor(ada, `goal-control-${phase}-${suffix}`), phase },
      });
      const k1 = randomUUID();
      expect(await send(ada, pauseCommand(goal.id, k1, 1n)), phase).toEqual(applied);
      expect(await stored(goal.id), phase).toEqual({
        goal: pausedAt2,
        receipts: [receipt(k1, "member")],
      });
    }
  });

  it("refuses a pause on a goal that is already paused or has stopped, and writes nothing", async () => {
    const paused = await system.goal.create({
      data: goalFor(ada, `goal-control-twice-${suffix}`),
    });
    const k1 = randomUUID();
    await send(ada, pauseCommand(paused.id, k1, 1n));
    const again = await sendAndKeep(ada, pauseCommand(paused.id, randomUUID(), 2n));
    expect(again).toBeInstanceOf(InvalidTransitionError);
    expect((again as InvalidTransitionError).code).toBe("invalid_transition");
    expect(await stored(paused.id)).toEqual({
      goal: pausedAt2,
      receipts: [receipt(k1, "member")],
    });

    const stopped = await system.goal.create({
      data: {
        ...goalFor(ada, `goal-control-stopped-${suffix}`),
        phase: "stopped",
        revision: 4n,
        generation: 3n,
        grantEpoch: 3n,
      },
    });
    const late = await sendAndKeep(ada, pauseCommand(stopped.id, randomUUID(), 4n));
    expect(late).toBeInstanceOf(InvalidTransitionError);
    expect((late as InvalidTransitionError).code).toBe("invalid_transition");
    expect(await stored(stopped.id)).toEqual({
      goal: { phase: "stopped", revision: 4n, generation: 3n, grantEpoch: 3n },
      receipts: [],
    });
  });

  it("refuses a new command written against a version the goal has left or has not reached", async () => {
    const goal = await system.goal.create({
      data: goalFor(ada, `goal-control-stale-${suffix}`),
    });
    const k1 = randomUUID();
    await send(ada, pauseCommand(goal.id, k1, 1n));
    const before = await stored(goal.id);

    // Another pause written at version 1 arrives after the goal moved to version 2.
    const behind = await sendAndKeep(ada, pauseCommand(goal.id, randomUUID(), 1n));
    expect(behind).toBeInstanceOf(StaleRevisionError);
    expect((behind as StaleRevisionError).code).toBe("stale");
    // One written against a version the goal has not reached is refused just the same.
    const ahead = await sendAndKeep(ada, pauseCommand(goal.id, randomUUID(), 3n));
    expect(ahead).toBeInstanceOf(StaleRevisionError);
    expect(await stored(goal.id)).toEqual(before);
  });

  it("hands back the first pause receipt on a replay even after the goal has moved on", async () => {
    const goal = await system.goal.create({
      data: goalFor(ada, `goal-control-moved-${suffix}`),
    });
    const k1 = randomUUID();
    await send(ada, pauseCommand(goal.id, k1, 1n));
    // Later commands move the goal past the pause; a resume comes with its own card.
    await system.goal.update({ where: { id: goal.id }, data: { phase: "idle", revision: 3n } });
    expect(await send(ada, pauseCommand(goal.id, k1, 1n))).toEqual(replayed);
    expect(await stored(goal.id)).toEqual({
      goal: { phase: "idle", revision: 3n, generation: 2n, grantEpoch: 2n },
      receipts: [receipt(k1, "member")],
    });
  });

  it("pauses a goal that has already moved at its next revision and the generation after its own", async () => {
    const goal = await system.goal.create({
      data: {
        ...goalFor(ada, `goal-control-later-${suffix}`),
        revision: 2n,
        generation: 5n,
        grantEpoch: 4n,
      },
    });
    const k1 = randomUUID();
    expect(await send(ada, pauseCommand(goal.id, k1, 2n))).toEqual({
      code: "applied",
      phase: "paused",
      revision: 3n,
    });
    expect(await stored(goal.id)).toEqual({
      goal: { phase: "paused", revision: 3n, generation: 6n, grantEpoch: 5n },
      receipts: [receipt(k1, "member", 3n)],
    });
  });

  it("refuses a command key sent again with another content, while another goal may use the same key", async () => {
    const goal = await system.goal.create({
      data: goalFor(ada, `goal-control-conflict-${suffix}`),
    });
    const k1 = randomUUID();
    await send(ada, pauseCommand(goal.id, k1, 1n));
    const before = await stored(goal.id);
    // The same number, now naming another version: another content under a key already recorded.
    const conflict = await sendAndKeep(ada, pauseCommand(goal.id, k1, 2n));
    expect(conflict).toBeInstanceOf(IdempotencyConflictError);
    expect((conflict as IdempotencyConflictError).code).toBe("idempotency_conflict");
    expect(await stored(goal.id)).toEqual(before);

    // A command key belongs to its goal: the same number on another goal is another command.
    const other = await system.goal.create({
      data: goalFor(bea, `goal-control-other-${suffix}`),
    });
    expect(await send(bea, pauseCommand(other.id, k1, 1n))).toEqual(applied);
  });

  it("leaves neither the pause nor its receipt while the caller is open or after it rolls back", async () => {
    const goal = await system.goal.create({
      data: goalFor(ada, `goal-control-rollback-${suffix}`),
    });
    const k1 = randomUUID();
    const written = deferred<void>();
    const release = deferred<void>();
    const pending = runAsTenant(sessionOf(ada), () =>
      prisma.$transaction(
        async (tx) => {
          await controlGoalIn(tx, sessionOf(ada), pauseCommand(goal.id, k1, 1n));
          written.resolve();
          await release.promise;
          throw new Error("the caller failed after the pause was written");
        },
        { timeout: 20_000 },
      ),
    );
    pending.catch(() => undefined);
    await written.promise;
    // Another connection sees neither the pause nor the receipt while the caller is open.
    const untouched = {
      goal: { phase: "idle", revision: 1n, generation: 1n, grantEpoch: 1n },
      receipts: [],
    };
    expect(await stored(goal.id)).toEqual(untouched);
    release.resolve();
    await expect(pending).rejects.toThrow("the caller failed after the pause was written");
    expect(await stored(goal.id)).toEqual(untouched);
    // After the rollback the same command applies once and then replays.
    expect(await send(ada, pauseCommand(goal.id, k1, 1n))).toEqual(applied);
    expect(await send(ada, pauseCommand(goal.id, k1, 1n))).toEqual(replayed);
    expect((await stored(goal.id)).receipts).toEqual([receipt(k1, "member")]);
  });

  it("keeps the pause and its receipt from everyone but the member it belongs to", async () => {
    const goal = await system.goal.create({
      data: goalFor(ada, `goal-control-own-${suffix}`),
    });
    const k1 = randomUUID();
    await send(ada, pauseCommand(goal.id, k1, 1n));
    const before = await stored(goal.id);

    // Another member of the Space, the owner from another Space and a goal that does not exist.
    for (const [session, goalId] of [
      [sessionOf(bea), goal.id],
      [sessionOf(ada, otherSpace), goal.id],
      [sessionOf(ada), `goal-control-missing-${suffix}`],
    ] as const) {
      const refusal = await sendAndKeepAs(session, pauseCommand(goalId, randomUUID(), 1n));
      expect(refusal).toBeInstanceOf(IsolationError);
    }
    // Sending the member's own command key from another member gives none of its receipt back.
    expect(await sendAndKeep(bea, pauseCommand(goal.id, k1, 1n))).toBeInstanceOf(IsolationError);
    expect(await stored(goal.id)).toEqual(before);

    // A member who left the Space is not the member instance the goal names.
    const calUser = await addMember("cal");
    const cal = { ...calUser, ...(await join(calUser)) };
    const left = await system.goal.create({
      data: goalFor(cal, `goal-control-left-${suffix}`),
    });
    const k2 = randomUUID();
    expect(await send(cal, pauseCommand(left.id, k2, 1n))).toEqual(applied);
    await system.spaceMember.delete({ where: { id: cal.membershipId } });
    expect(await sendAndKeep(cal, pauseCommand(left.id, randomUUID(), 2n))).toBeInstanceOf(
      IsolationError,
    );
    expect(await stored(left.id)).toEqual({
      goal: pausedAt2,
      receipts: [receipt(k2, "member")],
    });
  });

  it("records a pause made in a system context as the system's", async () => {
    const goal = await system.goal.create({
      data: goalFor(ada, `goal-control-system-${suffix}`),
    });
    const k1 = randomUUID();
    const decision = await runAsSystem(reason, () =>
      prisma.$transaction((tx) => controlGoalIn(tx, sessionOf(ada), pauseCommand(goal.id, k1, 1n))),
    );
    expect(decision).toEqual(applied);
    expect(await stored(goal.id)).toEqual({
      goal: pausedAt2,
      receipts: [receipt(k1, "system")],
    });

    // A goal that does not exist and one that has stopped are refused there as well.
    const refused = (goalId: string, expectedRevision: bigint) =>
      runAsSystem(reason, () =>
        prisma
          .$transaction(async (tx) => {
            try {
              return {
                decision: await controlGoalIn(
                  tx,
                  sessionOf(ada),
                  pauseCommand(goalId, randomUUID(), expectedRevision),
                ),
              };
            } catch (error) {
              return { error };
            }
          })
          .then((outcome) => ("error" in outcome ? outcome.error : outcome.decision)),
      );
    expect(await refused(`goal-control-nowhere-${suffix}`, 1n)).toBeInstanceOf(IsolationError);
    const stopped = await system.goal.create({
      data: { ...goalFor(ada, `goal-control-system-stopped-${suffix}`), phase: "stopped" },
    });
    expect(await refused(stopped.id, 1n)).toBeInstanceOf(InvalidTransitionError);
    expect((await stored(goal.id)).goal).toEqual(pausedAt2);
  });

  it("makes a second pause at the same revision wait for the first and then be refused", async () => {
    const goal = await system.goal.create({
      data: goalFor(ada, `goal-control-wait-${suffix}`),
    });
    const first = pauseCommand(goal.id, randomUUID(), 1n);
    const entered = deferred<void>();
    const release = deferred<void>();
    const holding = expect(
      runAsTenant(sessionOf(ada), () =>
        prisma.$transaction(
          async (tx) => {
            const decision = await controlGoalIn(tx, sessionOf(ada), first);
            entered.resolve();
            await release.promise;
            return decision;
          },
          { timeout: 20_000 },
        ),
      ),
    ).resolves.toEqual(applied);
    await entered.promise;
    const second = sendAndKeep(ada, pauseCommand(goal.id, randomUUID(), 1n));
    expect(await stillWaiting(second)).toBe("waiting");
    release.resolve();
    await holding;
    const outcome = await second;
    expect(outcome).toBeInstanceOf(StaleRevisionError);
    expect(await stored(goal.id)).toEqual({
      goal: pausedAt2,
      receipts: [receipt(first.commandId, "member")],
    });
  });

  it("pauses once when two requests carrying one command key arrive together", async () => {
    const goal = await system.goal.create({
      data: goalFor(ada, `goal-control-race-${suffix}`),
    });
    const command = pauseCommand(goal.id, randomUUID(), 1n);
    const both = await Promise.all([send(ada, command), send(ada, command)]);
    expect(both.map((one) => one.code).sort()).toEqual(["applied", "replayed"]);
    expect(both.map((one) => one.phase)).toEqual(["paused", "paused"]);
    expect(both.map((one) => one.revision)).toEqual([2n, 2n]);
    expect(await stored(goal.id)).toEqual({
      goal: pausedAt2,
      receipts: [receipt(command.commandId, "member")],
    });
  });

  it("leaves an old-generation executor's commit touching no row and the pause receipt the only one", async () => {
    const goal = await system.goal.create({
      data: goalFor(ada, `goal-control-old-${suffix}`),
    });
    const k1 = randomUUID();
    await send(ada, pauseCommand(goal.id, k1, 1n));
    const before = await stored(goal.id);

    // An executor that entered at generation 1 and grant epoch 1 submits its work naming what
    // it entered under; the batch and action tables arrive with later cards, and the goal row
    // is where those numbers live today.
    const commit = (goalId: string, generation: bigint, grantEpoch: bigint) => system.$executeRaw`
      UPDATE "goals" SET "phase" = 'ready', "revision" = "revision" + 1
      WHERE "id" = ${goalId} AND "generation" = ${generation} AND "grantEpoch" = ${grantEpoch}`;
    expect(await commit(goal.id, 1n, 1n)).toBe(0);
    expect(await commit(goal.id, 1n, 2n)).toBe(0);
    expect(await commit(goal.id, 2n, 1n)).toBe(0);
    expect(await stored(goal.id)).toEqual(before);

    // The same guarded statement reaches a goal whose generation and grant epoch are still 1.
    const fresh = await system.goal.create({
      data: goalFor(ada, `goal-control-fresh-${suffix}`),
    });
    expect(await commit(fresh.id, 1n, 1n)).toBe(1);
    expect((await stored(fresh.id)).goal).toEqual({
      phase: "ready",
      revision: 2n,
      generation: 1n,
      grantEpoch: 1n,
    });
  });
});
