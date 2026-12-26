import { randomUUID } from "node:crypto";
import { deferred } from "@rakazo/core/test-async";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import type { PrismaClient } from "../database/client.js";
import { createDb } from "../database/client.js";
import { asSystem, runAsSystem, runAsTenant } from "../database/row-security.js";
import { IsolationError } from "../database/scope.js";
import type { ControlGoalCommand, ControlResult } from "./control.js";
import { controlGoalIn, InvalidTransitionError } from "./control.js";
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
  let connectionId = "";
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
  ): ControlGoalCommand => ({ goalId, commandId, expectedRevision, op: "pause" });

  const resumeCommand = (
    goalId: string,
    commandId: string,
    expectedRevision: bigint,
  ): ControlGoalCommand => ({ goalId, commandId, expectedRevision, op: "resume" });

  const stopCommand = (
    goalId: string,
    commandId: string,
    expectedRevision: bigint,
  ): ControlGoalCommand => ({ goalId, commandId, expectedRevision, op: "stop" });

  // One action of a batch of the goal, in the state given. A pending one waits on its own card
  // and a confirmed one carries a receipt, as the table demands.
  const addActions = async (goalId: string, states: string[]) => {
    await system.goalBatch.create({
      data: { goalId, batchId: "b1", generation: 1n, state: "closed" },
    });
    for (const [index, state] of states.entries()) {
      const actionId = `a${index + 1}`;
      await system.goalAction.create({
        data: {
          goalId,
          actionId,
          batchId: "b1",
          requestHash: `hash-${actionId}`,
          intentRef: state === "pending" ? `preview-${actionId}` : null,
          grantEpoch: 1n,
          connectionVersion: 1n,
          expiresAt: new Date("2026-02-01T00:00:00.000Z"),
          waitMessageId: state === "pending" ? `${goalId}-msg-${actionId}` : null,
          state,
          receiptRef: state === "confirmed" ? `receipt-${actionId}` : null,
        },
      });
    }
  };

  // Timers of a goal, each on its own source, in the state given.
  const addTimers = async (
    goalId: string,
    timers: Array<{ timerId: string; version?: bigint; state: string }>,
  ) => {
    for (const timer of timers) {
      await system.goalSource.create({
        data: { goalId, sourceId: timer.timerId, bindingRef: connectionId, mode: "append" },
      });
      await system.goalTimer.create({
        data: {
          goalId,
          timerId: timer.timerId,
          version: timer.version ?? 1n,
          dueAt: new Date("2026-03-01T00:00:00.000Z"),
          zone: "UTC",
          state: timer.state,
        },
      });
    }
  };

  // Deliveries of a goal as an outbox sweep would have staged them: one row per result, recipient
  // and channel. A row on the external channel names the action that authorized it.
  const addDeliveries = async (
    goalId: string,
    rows: Array<{
      deliveryKey: string;
      recipientKey?: string;
      channel?: string;
      state: string;
      actionId?: string | null;
      attempt?: bigint;
      leaseUntil?: Date | null;
      receiptRef?: string | null;
      generation?: bigint;
      grantEpoch?: bigint;
    }>,
  ) => {
    for (const row of rows) {
      await system.$executeRaw`
        INSERT INTO "goal_outbox"
          ("goalId", "deliveryKey", "recipientKey", "channel", "generation", "grantEpoch",
           "actionId", "bodyRef", "payloadHash", "notBefore", "state", "attempt", "leaseUntil",
           "receiptRef")
        VALUES (${goalId}, ${row.deliveryKey}, ${row.recipientKey ?? "owner"},
          ${row.channel ?? "app"}, ${row.generation ?? 3n}, ${row.grantEpoch ?? 3n},
          ${row.actionId ?? null}, ${`body-${row.deliveryKey}`},
          ${`payload-${row.deliveryKey}`}, ${new Date("2026-02-01T00:00:00.000Z")},
          ${row.state}, ${row.attempt ?? 0n}, ${row.leaseUntil ?? null},
          ${row.receiptRef ?? null})`;
    }
  };

  // The resume scene as the card states it: the goal in the given phase at version 2, as after
  // one pause, with as many actions of unknown outcome as the fixture says.
  const scene = async (
    member: Member,
    name: string,
    fixture: { phase: string; uncertain: number },
    bot = botId,
  ) => {
    const goalId = `goal-control-${name}-${suffix}`;
    await system.goal.create({
      data: {
        ...goalFor(member, goalId),
        botId: bot,
        phase: fixture.phase,
        revision: 2n,
        generation: 2n,
        grantEpoch: 2n,
      },
    });
    if (fixture.uncertain > 0)
      await addActions(
        goalId,
        Array.from({ length: fixture.uncertain }, () => "uncertain"),
      );
    return goalId;
  };

  // A control command as a request sends it: inside the signed-in member's context and transaction.
  const sendAs = (session: GoalSession, command: ControlGoalCommand): Promise<ControlResult> =>
    runAsTenant(session, () =>
      prisma.$transaction((tx) => controlGoalIn(tx, session, command), { timeout: 20_000 }),
    );
  const send = (member: Member, command: ControlGoalCommand) => sendAs(sessionOf(member), command);

  // The same command, from a caller that catches the refusal and commits its transaction anyway.
  const sendAndKeepAs = (
    session: GoalSession,
    command: ControlGoalCommand,
  ): Promise<ControlResult | unknown> =>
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
  const sendAndKeep = (member: Member, command: ControlGoalCommand) =>
    sendAndKeepAs(sessionOf(member), command);

  // How many scheduling intents a list of outcomes hands back. A refusal hands back none.
  const scheduled = (...outcomes: unknown[]) =>
    outcomes.filter((outcome) => Reflect.has(outcome as object, "wake")).length;

  // Reads on a second pool, so the read runs on a connection that ran no command.
  const onOtherPool = <T>(read: (other: PrismaClient) => Promise<T>): Promise<T> => {
    const other = createDb(databaseUrl!);
    return runAsSystem(reason, () => read(other.prisma)).finally(() =>
      Promise.all([other.prisma.$disconnect(), other.pool.end()]),
    );
  };
  const storedOn = (other: PrismaClient, goalId: string) => ({
    goal: other.goal.findUniqueOrThrow({
      where: { id: goalId },
      select: { phase: true, revision: true, generation: true, grantEpoch: true },
    }),
    receipts: other.goalJournal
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
  });
  const stored = async (goalId: string) =>
    onOtherPool(async (other) => {
      const { goal, receipts } = storedOn(other, goalId);
      return { goal: await goal, receipts: await receipts };
    });
  const actionsOf = (goalId: string) =>
    onOtherPool((other) =>
      other.goalAction.findMany({
        where: { goalId },
        orderBy: { actionId: "asc" },
        select: { actionId: true, state: true },
      }),
    );
  const timersOf = (goalId: string) =>
    onOtherPool((other) =>
      other.goalTimer.findMany({
        where: { goalId },
        orderBy: { timerId: "asc" },
        select: { timerId: true, version: true, state: true },
      }),
    );
  const deliveriesOn = (other: PrismaClient, goalId: string) =>
    other.$queryRaw<
      Array<{
        deliveryKey: string;
        recipientKey: string;
        channel: string;
        generation: bigint;
        grantEpoch: bigint;
        actionId: string | null;
        bodyRef: string | null;
        payloadHash: string;
        notBefore: Date;
        state: string;
        attempt: bigint;
        leaseUntil: Date | null;
        receiptRef: string | null;
      }>
    >`SELECT "deliveryKey", "recipientKey", "channel", "generation", "grantEpoch",
      "actionId", "bodyRef", "payloadHash", "notBefore", "state", "attempt", "leaseUntil",
      "receiptRef"
    FROM "goal_outbox" WHERE "goalId" = ${goalId}
    ORDER BY "deliveryKey", "recipientKey", "channel"`;
  const deliveriesOf = (goalId: string) => onOtherPool((other) => deliveriesOn(other, goalId));
  // Everything a stop may touch, read on one connection that ran no command.
  const snapshot = (goalId: string) =>
    onOtherPool(async (other) => {
      const { goal, receipts } = storedOn(other, goalId);
      return {
        goal: { goal: await goal, receipts: await receipts },
        actions: await other.goalAction.findMany({
          where: { goalId },
          orderBy: { actionId: "asc" },
          select: { actionId: true, state: true },
        }),
        timers: await other.goalTimer.findMany({
          where: { goalId },
          orderBy: { timerId: "asc" },
          select: { timerId: true, version: true, state: true },
        }),
        deliveries: await deliveriesOn(other, goalId),
      };
    });

  // Whether a promise is still waiting to end, be that well or badly.
  const stillWaiting = (settled: Promise<unknown>) =>
    Promise.race([
      settled.then(
        () => "settled",
        () => "settled",
      ),
      new Promise<string>((resolve) => setTimeout(() => resolve("waiting"), 300)),
    ]);

  // How many other connections of this database wait for a lock.
  const lockWaiters = () =>
    runAsSystem(reason, () =>
      db.pool
        .query<{ waiting: number }>(
          `SELECT count(*)::int AS waiting FROM pg_stat_activity
           WHERE datname = current_database() AND pid <> pg_backend_pid()
             AND wait_event_type = 'Lock'`,
        )
        .then((result) => result.rows[0]!.waiting),
    );

  // A command's outcome: the receipt it left, and the one wake a resume hands back.
  const applied = { receipt: { code: "applied", phase: "paused", revision: 2n } };
  const replayed = { receipt: { code: "replayed", phase: "paused", revision: 2n } };
  const pausedAt2 = { phase: "paused", revision: 2n, generation: 2n, grantEpoch: 2n };
  const receipt = (commandId: string, actorKind: string, revision = 2n, disposition = "paused") => [
    commandId,
    revision,
    expect.stringMatching(/^[0-9a-f]{64}$/),
    actorKind,
    disposition,
  ];
  const resumed = (goalId: string) => ({
    receipt: { code: "applied", phase: "idle", revision: 3n },
    wake: { goalId, generation: 3n },
  });
  const reviewed = {
    receipt: { code: "applied", phase: "review", revision: 3n },
    review: "uncertain_effect",
  };
  // A stop hands back its receipt and nothing else: no wake and no review.
  const stoppedAt = (revision: bigint) => ({
    receipt: { code: "applied", phase: "stopped", revision },
  });
  const stopReplay = (revision: bigint) => ({
    receipt: { code: "replayed", phase: "stopped", revision },
  });
  const idleAt3 = { phase: "idle", revision: 3n, generation: 3n, grantEpoch: 3n };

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
    // A connection of the Space, so a goal source can bind to it: a timer names a source.
    connectionId = (
      await system.connection.create({
        data: {
          id: randomUUID(),
          spaceId: space,
          userId: ada.userId,
          connectorId: "mail",
          provider: "imap",
          displayName: "Inbox",
          status: "connected",
        },
        select: { id: true },
      })
    ).id;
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
    // Later commands move the goal past the pause.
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
      receipt: { code: "applied", phase: "paused", revision: 3n },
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
    expect(both.map((one) => one.receipt.code).sort()).toEqual(["applied", "replayed"]);
    expect(both.map((one) => one.receipt.phase)).toEqual(["paused", "paused"]);
    expect(both.map((one) => one.receipt.revision)).toEqual([2n, 2n]);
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

  it("resumes a paused goal at its next revision, raises generation and grant epoch once, and hands back one wake intent", async () => {
    const goal = await system.goal.create({
      data: goalFor(ada, `goal-control-resume-${suffix}`),
    });
    const pause = pauseCommand(goal.id, randomUUID(), 1n);
    expect(await send(ada, pause)).toEqual(applied);

    const k2 = randomUUID();
    expect(await send(ada, resumeCommand(goal.id, k2, 2n))).toEqual(resumed(goal.id));
    const after = {
      goal: idleAt3,
      receipts: [receipt(pause.commandId, "member"), receipt(k2, "member", 3n, "idle")],
    };
    // Read back from a connection that ran no command, and as the member under row-level security.
    expect(await stored(goal.id)).toEqual(after);
    expect(
      await runAsTenant(sessionOf(ada), () =>
        prisma.goal.findUnique({
          where: { id: goal.id },
          select: { phase: true, revision: true, generation: true, grantEpoch: true },
        }),
      ),
    ).toEqual(idleAt3);

    // The same command again returns the first receipt and raises nothing a second time.
    const again = await send(ada, resumeCommand(goal.id, k2, 2n));
    expect(again).toEqual({ receipt: { code: "replayed", phase: "idle", revision: 3n } });
    // Another resume written against version 2 arrives after the goal moved to version 3, and
    // one written against a version the goal has not reached is refused just the same.
    const behind = await sendAndKeep(ada, resumeCommand(goal.id, randomUUID(), 2n));
    expect(behind).toBeInstanceOf(StaleRevisionError);
    const ahead = await sendAndKeep(ada, resumeCommand(goal.id, randomUUID(), 4n));
    expect(ahead).toBeInstanceOf(StaleRevisionError);
    // The pause's key sent again as a resume is another content under a recorded key.
    const conflict = await sendAndKeep(ada, resumeCommand(goal.id, pause.commandId, 1n));
    expect(conflict).toBeInstanceOf(IdempotencyConflictError);
    // One wake was given in all: the one the applying call handed back.
    expect(scheduled(again, behind, ahead, conflict)).toBe(0);
    expect(await stored(goal.id)).toEqual(after);

    // The old resume command replayed after the goal stopped hands back its receipt and revives nothing.
    await system.goal.update({
      where: { id: goal.id },
      data: { phase: "stopped", revision: 4n },
    });
    const late = await send(ada, resumeCommand(goal.id, k2, 2n));
    expect(late).toEqual({ receipt: { code: "replayed", phase: "idle", revision: 3n } });
    expect(scheduled(late)).toBe(0);
    expect((await stored(goal.id)).goal).toEqual({
      phase: "stopped",
      revision: 4n,
      generation: 3n,
      grantEpoch: 3n,
    });
  });

  it("refuses a resume on a goal that has stopped and on one that was never paused, and writes nothing", async () => {
    const untouched = {
      goal: { phase: "stopped", revision: 2n, generation: 2n, grantEpoch: 2n },
      receipts: [],
    };
    const stopped = await scene(ada, "resume-stopped", { phase: "stopped", uncertain: 0 });
    const late = await sendAndKeep(ada, resumeCommand(stopped, randomUUID(), 2n));
    expect(late).toBeInstanceOf(InvalidTransitionError);
    expect((late as InvalidTransitionError).code).toBe("invalid_transition");
    expect((late as InvalidTransitionError).message).toBe("The goal is stopped and cannot resume.");
    expect(await stored(stopped)).toEqual(untouched);

    // Only a paused goal resumes. Every other phase refuses the same way, whatever is pending.
    const refusals: unknown[] = [late];
    for (const phase of OPEN_PHASES) {
      const goal = await scene(ada, `resume-${phase}`, { phase, uncertain: 0 });
      const refusal = await sendAndKeep(ada, resumeCommand(goal, randomUUID(), 2n));
      expect(refusal, phase).toBeInstanceOf(InvalidTransitionError);
      expect((refusal as InvalidTransitionError).code, phase).toBe("invalid_transition");
      expect(await stored(goal), phase).toEqual({
        goal: { phase, revision: 2n, generation: 2n, grantEpoch: 2n },
        receipts: [],
      });
      refusals.push(refusal);
    }
    expect(scheduled(...refusals)).toBe(0);
  });

  it("leaves a resume that finds an effect of unknown outcome in review, names the reason and wakes nothing", async () => {
    const goal = await scene(ada, "resume-unknown", { phase: "paused", uncertain: 1 });
    const k1 = randomUUID();
    // A request that claims nothing is pending is not believed: only the database says.
    const claiming = { ...resumeCommand(goal, k1, 2n), uncertain: 0 };
    const outcome = await send(ada, claiming);
    expect(outcome).toEqual(reviewed);
    expect(await stored(goal)).toEqual({
      goal: { phase: "review", revision: 3n, generation: 3n, grantEpoch: 3n },
      receipts: [receipt(k1, "member", 3n, "review")],
    });
    // The unknown action stays as it was, and nothing was started beside it.
    expect(await actionsOf(goal)).toEqual([{ actionId: "a1", state: "uncertain" }]);

    // The same command again replays the review receipt and changes nothing.
    const again = await send(ada, resumeCommand(goal, k1, 2n));
    expect(again).toEqual({ receipt: { code: "replayed", phase: "review", revision: 3n } });
    expect(scheduled(outcome, again)).toBe(0);
  });

  it.each(["sending", "uncertain"])(
    "holds a resume while an external delivery is %s even if the action is still approved",
    async (state) => {
      const goalId = await scene(ada, "outbound-" + state, { phase: "paused", uncertain: 0 });
      await addActions(goalId, ["approved"]);
      await addDeliveries(goalId, [
        {
          deliveryKey: "outbound",
          channel: "external",
          actionId: "a1",
          state,
          attempt: 1n,
          leaseUntil: state === "sending" ? new Date("2040-01-01T00:00:00Z") : null,
        },
      ]);
      const before = await deliveriesOf(goalId);
      expect(await send(ada, resumeCommand(goalId, randomUUID(), 2n))).toEqual(reviewed);
      expect(await deliveriesOf(goalId)).toEqual(before);
    },
  );

  it("resumes past actions whose outcome is known, and holds the resume while one is still being sent", async () => {
    // Waiting on its card, approved but not sent, refused, past its deadline, withdrawn,
    // confirmed, and known not to have happened.
    const known = [
      "pending",
      "approved",
      "denied",
      "expired",
      "invalidated",
      "confirmed",
      "failed",
    ];
    for (const state of known) {
      const goal = await scene(ada, `resume-known-${state}`, { phase: "paused", uncertain: 0 });
      await addActions(goal, [state]);
      expect(await send(ada, resumeCommand(goal, randomUUID(), 2n)), state).toEqual(resumed(goal));
    }
    // An action still being sent may already have happened, settled or not.
    const sending = await scene(ada, "resume-sending", { phase: "paused", uncertain: 0 });
    await addActions(sending, ["approved", "sending", "failed"]);
    expect(await send(ada, resumeCommand(sending, randomUUID(), 2n))).toEqual(reviewed);
    expect(await actionsOf(sending)).toEqual([
      { actionId: "a1", state: "approved" },
      { actionId: "a2", state: "sending" },
      { actionId: "a3", state: "failed" },
    ]);
  });

  it("control: one unknown effect returns the review reason and a stopped goal is refused, and neither schedules anything", async () => {
    const goal = await scene(ada, "resume-control", { phase: "paused", uncertain: 0 });
    // The fixture's uncertain count, set to 1.
    await addActions(goal, ["uncertain"]);
    const first = await send(ada, resumeCommand(goal, randomUUID(), 2n));
    // The goal, set to stopped.
    await system.goal.update({ where: { id: goal }, data: { phase: "stopped" } });
    const second = await sendAndKeep(ada, resumeCommand(goal, randomUUID(), 3n));
    const record = [
      `${first.receipt.phase}/${first.review} scheduled ${scheduled(first)}`,
      `${second instanceof InvalidTransitionError ? second.code : "not refused"} scheduled ${scheduled(second)}`,
    ];
    expect(record).toEqual([
      "review/uncertain_effect scheduled 0",
      "invalid_transition scheduled 0",
    ]);
  });

  it("resumes once when two requests carrying one command key arrive together, and hands out one wake", async () => {
    const goal = await scene(ada, "resume-race", { phase: "paused", uncertain: 0 });
    const command = resumeCommand(goal, randomUUID(), 2n);
    const both = await Promise.all([send(ada, command), send(ada, command)]);
    expect(both.map((one) => one.receipt.code).sort()).toEqual(["applied", "replayed"]);
    expect(scheduled(...both)).toBe(1);
    expect(await stored(goal)).toEqual({
      goal: idleAt3,
      receipts: [receipt(command.commandId, "member", 3n, "idle")],
    });
  });

  it("reviews the actions as they are when a waiting resume takes the goal row", async () => {
    const goal = await scene(ada, "resume-held", { phase: "paused", uncertain: 0 });
    await addActions(goal, ["approved"]);
    const command = resumeCommand(goal, randomUUID(), 2n);
    const holder = createDb(databaseUrl!);
    // Two warm connections, so the held one does not leave the holder waiting for a fresh one.
    const connect = () => runAsSystem(reason, () => holder.pool.connect());
    const hold = await connect();
    (await connect()).release();
    try {
      await hold.query("BEGIN");
      await hold.query(`SELECT "id" FROM "goals" WHERE "id" = $1 FOR UPDATE`, [goal]);
      const waiting = sendAndKeep(ada, command);
      await vi.waitFor(async () => expect(await lockWaiters()).toBe(1), {
        interval: 100,
        timeout: 4_000,
        message: "the resume never waited for the held goal row",
      });
      // While the resume waits, the approved action is sent and the answer is lost.
      await hold.query(`UPDATE "goal_actions" SET "state" = 'uncertain' WHERE "goalId" = $1`, [
        goal,
      ]);
      await hold.query("COMMIT");
      expect(await waiting).toEqual(reviewed);
      expect(await stored(goal)).toEqual({
        goal: { phase: "review", revision: 3n, generation: 3n, grantEpoch: 3n },
        receipts: [receipt(command.commandId, "member", 3n, "review")],
      });
    } finally {
      hold.release();
      await holder.pool.end();
    }
  });

  it("waits for a shared holder of the goal row and reviews the actions as they are once it gets the row", async () => {
    const goal = await scene(ada, "resume-shared", { phase: "paused", uncertain: 0 });
    await addActions(goal, ["approved"]);
    const command = resumeCommand(goal, randomUUID(), 2n);
    const holder = createDb(databaseUrl!);
    // Two warm connections, so the held one does not leave the holder waiting for a fresh one.
    const connect = () => runAsSystem(reason, () => holder.pool.connect());
    const hold = await connect();
    (await connect()).release();
    try {
      await hold.query("BEGIN");
      await hold.query(`SELECT "id" FROM "goals" WHERE "id" = $1 FOR SHARE`, [goal]);
      // A system caller takes no scope lock: the goal row alone orders it, and a command that
      // only shared the row could read the actions under this holder and decide on them.
      const waiting = runAsSystem(reason, () =>
        prisma.$transaction((tx) => controlGoalIn(tx, sessionOf(ada), command), {
          timeout: 20_000,
        }),
      );
      await vi.waitFor(async () => expect(await lockWaiters()).toBe(1), {
        interval: 100,
        timeout: 4_000,
        message: "the resume never waited for the shared holder of the goal row",
      });
      // While the resume waits, the approved action is sent and the answer is lost.
      await hold.query(`UPDATE "goal_actions" SET "state" = 'uncertain' WHERE "goalId" = $1`, [
        goal,
      ]);
      await hold.query("COMMIT");
      expect(await waiting).toEqual(reviewed);
      expect(await stored(goal)).toEqual({
        goal: { phase: "review", revision: 3n, generation: 3n, grantEpoch: 3n },
        receipts: [receipt(command.commandId, "system", 3n, "review")],
      });
    } finally {
      hold.release();
      await holder.pool.end();
    }
  });

  it("leaves neither the resume, its receipt nor its new generation while the caller is open or after it rolls back", async () => {
    const goal = await scene(ada, "resume-rollback", { phase: "paused", uncertain: 0 });
    const k1 = randomUUID();
    const written = deferred<void>();
    const release = deferred<void>();
    // The wake comes back inside the caller's transaction, and says nothing until that commits.
    const pending = runAsTenant(sessionOf(ada), () =>
      prisma.$transaction(
        async (tx) => {
          const outcome = await controlGoalIn(tx, sessionOf(ada), resumeCommand(goal, k1, 2n));
          written.resolve();
          expect(outcome.wake).toEqual({ goalId: goal, generation: 3n });
          await release.promise;
          throw new Error("the caller failed after the resume was written");
        },
        { timeout: 20_000 },
      ),
    );
    pending.catch(() => undefined);
    await written.promise;
    // Another connection sees the goal as paused with no receipt while the caller is open.
    const untouched = { goal: pausedAt2, receipts: [] };
    expect(await stored(goal)).toEqual(untouched);
    release.resolve();
    await expect(pending).rejects.toThrow("the caller failed after the resume was written");
    expect(await stored(goal)).toEqual(untouched);
    // After the rollback the same command applies once, with one wake, and then replays.
    expect(await send(ada, resumeCommand(goal, k1, 2n))).toEqual(resumed(goal));
    expect(scheduled(await send(ada, resumeCommand(goal, k1, 2n)))).toBe(0);
    expect((await stored(goal)).receipts).toEqual([receipt(k1, "member", 3n, "idle")]);
  });

  it("lets a resume through only to the member instance, private chat and bot the goal names, as they are now", async () => {
    const goal = await scene(ada, "resume-own", { phase: "paused", uncertain: 0 });
    // Another member of the Space, the owner from another Space and a goal that does not exist.
    const outsiders = [
      await sendAndKeep(bea, resumeCommand(goal, randomUUID(), 2n)),
      await sendAndKeepAs(sessionOf(ada, otherSpace), resumeCommand(goal, randomUUID(), 2n)),
      await sendAndKeepAs(
        sessionOf(ada, otherSpace),
        resumeCommand(`goal-control-missing-${suffix}`, randomUUID(), 2n),
      ),
    ];
    for (const refusal of outsiders) expect(refusal).toBeInstanceOf(IsolationError);
    const paused = { goal: pausedAt2, receipts: [] };
    expect(await stored(goal)).toEqual(paused);

    // A member who left the Space is no longer the member instance the goal names, and
    // rejoining makes a new instance the goal does not name either.
    const debUser = await addMember("deb");
    const deb = { ...debUser, ...(await join(debUser)) };
    const left = await scene(deb, "resume-left", { phase: "paused", uncertain: 0 });
    await system.spaceMember.delete({ where: { id: deb.membershipId } });
    const refusals: unknown[] = [...outsiders];
    refusals.push(await sendAndKeep(deb, resumeCommand(left, randomUUID(), 2n)));
    // Rejoining the Space makes a new member instance, which the goal does not name.
    const again = await system.spaceMember.create({
      data: {
        id: randomUUID(),
        organizationId: organization,
        spaceId: space,
        userId: debUser.userId,
        role: "owner",
        createdAt: new Date(),
      },
    });
    refusals.push(
      await sendAndKeep({ ...deb, membershipId: again.id }, resumeCommand(left, randomUUID(), 2n)),
    );
    expect(await stored(left)).toEqual(paused);

    // A private chat that now names another bot, and a bot that is gone.
    const planner = (member: Member) =>
      system.bot.create({
        data: { spaceId: space, userId: member.userId, name: "Planner", color: "blue" },
        select: { id: true },
      });
    const eveUser = await addMember("eve");
    const eveBot = (await planner(eveUser)).id;
    const eve = { ...eveUser, ...(await join(eveUser, space, eveBot)) };
    const rechat = await scene(eve, "resume-rechat", { phase: "paused", uncertain: 0 }, eveBot);
    await system.thread.update({
      where: { id: eve.threadId },
      data: { memberBotId: (await planner(eveUser)).id },
    });
    refusals.push(await sendAndKeep(eve, resumeCommand(rechat, randomUUID(), 2n)));
    expect(await stored(rechat)).toEqual(paused);

    const fayUser = await addMember("fay");
    const fayBot = (await planner(fayUser)).id;
    const fay = { ...fayUser, ...(await join(fayUser, space, fayBot)) };
    const unbot = await scene(fay, "resume-unbot", { phase: "paused", uncertain: 0 }, fayBot);
    await system.bot.delete({ where: { id: fayBot } });
    refusals.push(await sendAndKeep(fay, resumeCommand(unbot, randomUUID(), 2n)));
    expect(await stored(unbot)).toEqual(paused);

    for (const refusal of refusals.slice(outsiders.length))
      expect(refusal).toBeInstanceOf(IsolationError);
    expect(scheduled(...refusals)).toBe(0);
  });

  it("refuses an operation it does not know as malformed input, and writes nothing", async () => {
    const goal = await scene(ada, "resume-bad-op", { phase: "paused", uncertain: 0 });
    const restart = {
      ...resumeCommand(goal, randomUUID(), 2n),
      op: "restart",
    } as unknown as ControlGoalCommand;
    const refusal = await sendAndKeep(ada, restart);
    expect(refusal).toBeInstanceOf(TypeError);
    expect(await stored(goal)).toEqual({ goal: pausedAt2, receipts: [] });
    expect(scheduled(refusal)).toBe(0);
  });

  it("resumes in a system context as the system, and reviews an unknown effect just the same", async () => {
    const inSystem = (goalId: string) =>
      runAsSystem(reason, () =>
        prisma.$transaction((tx) =>
          controlGoalIn(tx, sessionOf(ada), resumeCommand(goalId, randomUUID(), 2n)),
        ),
      );
    const goal = await scene(ada, "resume-system", { phase: "paused", uncertain: 0 });
    const k1 = randomUUID();
    expect(
      await runAsSystem(reason, () =>
        prisma.$transaction((tx) => controlGoalIn(tx, sessionOf(ada), resumeCommand(goal, k1, 2n))),
      ),
    ).toEqual(resumed(goal));
    expect(await stored(goal)).toEqual({
      goal: idleAt3,
      receipts: [receipt(k1, "system", 3n, "idle")],
    });
    const unknown = await scene(ada, "resume-system-unknown", { phase: "paused", uncertain: 1 });
    expect(await inSystem(unknown)).toEqual(reviewed);
  });

  it("stops a goal at its next revision, raises generation and grant epoch once, and ends only what has not started", async () => {
    const goal = await system.goal.create({
      data: {
        ...goalFor(ada, `goal-control-stop-${suffix}`),
        phase: "running",
        revision: 3n,
        generation: 3n,
        grantEpoch: 3n,
      },
    });
    // The goal at work: an action in every state, a timer in every state, and a delivery in
    // every state but accepted.
    await addActions(goal.id, [
      "pending",
      "approved",
      "denied",
      "expired",
      "invalidated",
      "sending",
      "confirmed",
      "uncertain",
      "failed",
    ]);
    await addTimers(goal.id, [
      { timerId: "t1-armed", state: "armed" },
      { timerId: "t2-fired", state: "fired" },
      { timerId: "t3-cancelled", state: "cancelled" },
    ]);
    await addDeliveries(goal.id, [
      { deliveryKey: "d1-pending", state: "pending" },
      {
        deliveryKey: "d2-sending",
        channel: "external",
        actionId: "a6",
        state: "sending",
        attempt: 2n,
        leaseUntil: new Date("2026-02-01T00:05:00.000Z"),
      },
      { deliveryKey: "d3-deferred", state: "deferred" },
      { deliveryKey: "d4-uncertain", state: "uncertain" },
      { deliveryKey: "d5-confirmed", state: "confirmed", receiptRef: "receipt-d5" },
      { deliveryKey: "d6-cancelled", state: "cancelled" },
      { deliveryKey: "d7-failed", state: "failed" },
    ]);
    // A receipt recorded before the stop: the stop appends one of its own and rewrites none.
    const earlier = randomUUID();
    await system.goalJournal.create({
      data: {
        goalId: goal.id,
        commandKey: earlier,
        revision: 2n,
        inputHash: "0".repeat(64),
        actorKind: "member",
        disposition: "paused",
      },
    });
    const before = await snapshot(goal.id);
    // Another goal's unanswered card, armed timer and pending delivery are not this goal's.
    const other = await system.goal.create({
      data: { ...goalFor(bea, `goal-control-stop-other-${suffix}`), phase: "running" },
    });
    await addActions(other.id, ["pending"]);
    await addTimers(other.id, [{ timerId: "t1", state: "armed" }]);
    await addDeliveries(other.id, [{ deliveryKey: "d1", state: "pending" }]);
    const otherBefore = await snapshot(other.id);

    // What the request says is pending or reserved is not believed: the database decides.
    const k1 = randomUUID();
    const claiming = {
      ...stopCommand(goal.id, k1, 3n),
      deliveries: ["pending", "sending"],
      reservations: ["unknown"],
    } as unknown as ControlGoalCommand;
    // The result is the receipt only: no wake and no review.
    expect(await send(ada, claiming)).toEqual(stoppedAt(4n));

    const after = {
      goal: { phase: "stopped", revision: 4n, generation: 4n, grantEpoch: 4n },
      receipts: [
        [earlier, 2n, "0".repeat(64), "member", "paused"],
        receipt(k1, "member", 4n, "stopped"),
      ],
    };
    // Read back from a connection that ran no command, and as the member under row-level security.
    expect(await stored(goal.id)).toEqual(after);
    expect(
      await runAsTenant(sessionOf(ada), () =>
        prisma.goal.findUnique({
          where: { id: goal.id },
          select: { phase: true, revision: true, generation: true, grantEpoch: true },
        }),
      ),
    ).toEqual(after.goal);
    expect(
      await runAsTenant(sessionOf(bea), () => prisma.goal.count({ where: { id: goal.id } })),
    ).toBe(0);

    // Unanswered cards and actions approved but not sent are invalidated; an action already
    // being sent, settled or of unknown outcome stays exactly as it was.
    expect(await actionsOf(goal.id)).toEqual([
      { actionId: "a1", state: "invalidated" },
      { actionId: "a2", state: "invalidated" },
      { actionId: "a3", state: "denied" },
      { actionId: "a4", state: "expired" },
      { actionId: "a5", state: "invalidated" },
      { actionId: "a6", state: "sending" },
      { actionId: "a7", state: "confirmed" },
      { actionId: "a8", state: "uncertain" },
      { actionId: "a9", state: "failed" },
    ]);
    // A future timer is cancelled; one that already fired or was cancelled is left alone.
    expect(await timersOf(goal.id)).toEqual([
      { timerId: "t1-armed", version: 1n, state: "cancelled" },
      { timerId: "t2-fired", version: 1n, state: "fired" },
      { timerId: "t3-cancelled", version: 1n, state: "cancelled" },
    ]);
    // Deliveries not yet dispatched are cancelled. The delivery being sent keeps its attempt
    // and its lease for reconciliation, and every other row keeps every column it had.
    const cancelled = new Set(["d1-pending", "d3-deferred"]);
    expect(await deliveriesOf(goal.id)).toEqual(
      before.deliveries.map((row) =>
        cancelled.has(row.deliveryKey) ? { ...row, state: "cancelled" } : row,
      ),
    );
    expect(await snapshot(other.id)).toEqual(otherBefore);

    // The same command again returns the first receipt and raises nothing a second time.
    const ended = await snapshot(goal.id);
    expect(await send(ada, stopCommand(goal.id, k1, 3n))).toEqual(stopReplay(4n));
    expect(await snapshot(goal.id)).toEqual(ended);

    // The key sent with another content is refused: the same stop at another version, and a
    // pause. A new key at the version the goal has stopped on is an invalid transition, while
    // one written against the version it left or one it has not reached is stale first.
    const conflicts = [
      await sendAndKeep(ada, stopCommand(goal.id, k1, 4n)),
      await sendAndKeep(ada, pauseCommand(goal.id, k1, 3n)),
    ];
    for (const conflict of conflicts) expect(conflict).toBeInstanceOf(IdempotencyConflictError);
    const late = await sendAndKeep(ada, stopCommand(goal.id, randomUUID(), 4n));
    expect(late).toBeInstanceOf(InvalidTransitionError);
    expect((late as InvalidTransitionError).code).toBe("invalid_transition");
    expect((late as InvalidTransitionError).message).toBe("The goal is stopped and cannot stop.");
    const stale = [
      await sendAndKeep(ada, stopCommand(goal.id, randomUUID(), 3n)),
      await sendAndKeep(ada, stopCommand(goal.id, randomUUID(), 5n)),
    ];
    for (const refusal of stale) expect(refusal).toBeInstanceOf(StaleRevisionError);
    expect(await snapshot(goal.id)).toEqual(ended);
    expect(scheduled(...conflicts, late, ...stale)).toBe(0);
  });

  it("stops from every phase that is not stopped, a paused goal included", async () => {
    for (const phase of [...OPEN_PHASES, "paused"]) {
      const goal = await system.goal.create({
        data: { ...goalFor(ada, `goal-control-stop-${phase}-${suffix}`), phase },
      });
      const k1 = randomUUID();
      expect(await send(ada, stopCommand(goal.id, k1, 1n)), phase).toEqual(stoppedAt(2n));
      expect(await stored(goal.id), phase).toEqual({
        goal: { phase: "stopped", revision: 2n, generation: 2n, grantEpoch: 2n },
        receipts: [receipt(k1, "member", 2n, "stopped")],
      });
    }
  });

  it("refuses a stop on a goal that has stopped, and writes nothing", async () => {
    const goal = await scene(ada, "stop-stopped", { phase: "stopped", uncertain: 0 });
    await addActions(goal, ["pending"]);
    await addTimers(goal, [{ timerId: "t1", state: "armed" }]);
    await addDeliveries(goal, [{ deliveryKey: "d1", state: "pending" }]);
    const before = await snapshot(goal);
    const refusal = await sendAndKeep(ada, stopCommand(goal, randomUUID(), 2n));
    expect(refusal).toBeInstanceOf(InvalidTransitionError);
    expect((refusal as InvalidTransitionError).code).toBe("invalid_transition");
    expect((refusal as InvalidTransitionError).message).toBe(
      "The goal is stopped and cannot stop.",
    );
    // A stop that never was recorded leaves every row of the stopped goal alone.
    expect(await snapshot(goal)).toEqual(before);
    expect(scheduled(refusal)).toBe(0);
  });

  it("refuses a stop written against a version the goal has left or has not reached, and writes nothing", async () => {
    const goal = await scene(ada, "stop-stale", { phase: "idle", uncertain: 0 });
    await addActions(goal, ["pending"]);
    await addDeliveries(goal, [{ deliveryKey: "d1", state: "pending" }]);
    const before = await snapshot(goal);
    const behind = await sendAndKeep(ada, stopCommand(goal, randomUUID(), 1n));
    expect(behind).toBeInstanceOf(StaleRevisionError);
    expect((behind as StaleRevisionError).code).toBe("stale");
    const ahead = await sendAndKeep(ada, stopCommand(goal, randomUUID(), 3n));
    expect(ahead).toBeInstanceOf(StaleRevisionError);
    expect(await snapshot(goal)).toEqual(before);
    expect(scheduled(behind, ahead)).toBe(0);
  });

  it("stops once when two requests carrying one command key arrive together", async () => {
    const goal = await system.goal.create({
      data: goalFor(ada, `goal-control-stop-race-${suffix}`),
    });
    await addActions(goal.id, ["pending"]);
    await addDeliveries(goal.id, [{ deliveryKey: "d1", state: "pending" }]);
    const command = stopCommand(goal.id, randomUUID(), 1n);
    const both = await Promise.all([send(ada, command), send(ada, command)]);
    expect(both.map((one) => one.receipt.code).sort()).toEqual(["applied", "replayed"]);
    expect(both.map((one) => one.receipt.phase)).toEqual(["stopped", "stopped"]);
    expect(both.map((one) => one.receipt.revision)).toEqual([2n, 2n]);
    expect(await stored(goal.id)).toEqual({
      goal: { phase: "stopped", revision: 2n, generation: 2n, grantEpoch: 2n },
      receipts: [receipt(command.commandId, "member", 2n, "stopped")],
    });
    expect(await actionsOf(goal.id)).toEqual([{ actionId: "a1", state: "invalidated" }]);
    expect((await deliveriesOf(goal.id)).map((row) => row.state)).toEqual(["cancelled"]);
    expect(scheduled(...both)).toBe(0);
  });

  it("keeps an old approval, an old timer and a resume from reviving a goal that has stopped", async () => {
    const goal = await system.goal.create({
      data: { ...goalFor(ada, `goal-control-replay-${suffix}`), phase: "running" },
    });
    await addActions(goal.id, ["pending", "approved", "sending"]);
    await addTimers(goal.id, [{ timerId: "t1", state: "armed" }]);
    await addDeliveries(goal.id, [
      { deliveryKey: "d1-pending", state: "pending" },
      {
        deliveryKey: "d2-sending",
        channel: "external",
        actionId: "a3",
        state: "sending",
        leaseUntil: new Date("2026-02-01T00:05:00.000Z"),
      },
    ]);
    const k1 = randomUUID();
    expect(await send(ada, stopCommand(goal.id, k1, 1n))).toEqual(stoppedAt(2n));
    const ended = await snapshot(goal.id);

    // A goal still at work, to show the guarded statements below do move a row when they may.
    const live = await system.goal.create({
      data: { ...goalFor(ada, `goal-control-live-${suffix}`), phase: "running" },
    });
    await addActions(live.id, ["pending"]);
    await addTimers(live.id, [{ timerId: "t1", state: "armed" }]);

    // An answer to an old card arrives late: the approval moves an action only while the goal
    // is not stopped.
    const approve = (goalId: string) => system.$executeRaw`
      UPDATE "goal_actions" SET "state" = 'approved'
      WHERE "goalId" = ${goalId} AND "actionId" = 'a1' AND "state" = 'pending'
        AND EXISTS (
          SELECT 1 FROM "goals" g WHERE g."id" = ${goalId} AND g."phase" <> 'stopped')`;
    expect(await approve(goal.id)).toBe(0);
    expect(await approve(live.id)).toBe(1);

    // The clock reaches an old version of a timer: it fires only while the goal is not stopped.
    const fire = (goalId: string) => system.$executeRaw`
      UPDATE "goal_timers" SET "state" = 'fired'
      WHERE "goalId" = ${goalId} AND "timerId" = 't1' AND "state" = 'armed' AND "version" = 1
        AND EXISTS (
          SELECT 1 FROM "goals" g WHERE g."id" = ${goalId} AND g."phase" <> 'stopped')`;
    expect(await fire(goal.id)).toBe(0);
    expect(await fire(live.id)).toBe(1);

    // A resume written against the version the stop left, and one written before the stop.
    const resume = await sendAndKeep(ada, resumeCommand(goal.id, randomUUID(), 2n));
    expect(resume).toBeInstanceOf(InvalidTransitionError);
    const offline = await sendAndKeep(ada, resumeCommand(goal.id, randomUUID(), 1n));
    expect(offline).toBeInstanceOf(StaleRevisionError);

    // None of that moved a row: the action table, the timers and the deliveries are as the stop
    // left them.
    expect(await snapshot(goal.id)).toEqual(ended);
    // The original stop replayed hands back the same receipt and changes nothing.
    expect(await send(ada, stopCommand(goal.id, k1, 1n))).toEqual(stopReplay(2n));
    expect(await snapshot(goal.id)).toEqual(ended);
    expect(scheduled(resume, offline)).toBe(0);
  });

  it("leaves neither the stop, its receipt nor what it ends while the caller is open or after it rolls back", async () => {
    const goal = await system.goal.create({
      data: { ...goalFor(ada, `goal-control-stop-rollback-${suffix}`), phase: "running" },
    });
    await addActions(goal.id, ["pending", "approved"]);
    await addTimers(goal.id, [{ timerId: "t1", state: "armed" }]);
    await addDeliveries(goal.id, [
      { deliveryKey: "d1-pending", state: "pending" },
      {
        deliveryKey: "d2-sending",
        channel: "external",
        actionId: "a2",
        state: "sending",
        leaseUntil: new Date("2026-02-01T00:05:00.000Z"),
      },
      { deliveryKey: "d3-deferred", state: "deferred" },
    ]);
    const untouched = await snapshot(goal.id);
    const k1 = randomUUID();
    const written = deferred<void>();
    const release = deferred<void>();
    const pending = runAsTenant(sessionOf(ada), () =>
      prisma.$transaction(
        async (tx) => {
          const outcome = await controlGoalIn(tx, sessionOf(ada), stopCommand(goal.id, k1, 1n));
          written.resolve();
          expect(outcome).toEqual(stoppedAt(2n));
          await release.promise;
          throw new Error("the caller failed after the stop was written");
        },
        { timeout: 20_000 },
      ),
    );
    pending.catch(() => undefined);
    await written.promise;
    // Another connection sees the goal still at work, with no receipt, while the caller is open.
    expect(await snapshot(goal.id)).toEqual(untouched);
    release.resolve();
    await expect(pending).rejects.toThrow("the caller failed after the stop was written");
    expect(await snapshot(goal.id)).toEqual(untouched);
    // After the rollback the same command applies once and then replays.
    expect(await send(ada, stopCommand(goal.id, k1, 1n))).toEqual(stoppedAt(2n));
    expect(await send(ada, stopCommand(goal.id, k1, 1n))).toEqual(stopReplay(2n));
    expect((await stored(goal.id)).receipts).toEqual([receipt(k1, "member", 2n, "stopped")]);
    expect(await actionsOf(goal.id)).toEqual([
      { actionId: "a1", state: "invalidated" },
      { actionId: "a2", state: "invalidated" },
    ]);
  });

  it("lets a stop through only to the member instance, private chat and bot the goal names, as they are now", async () => {
    const goal = await system.goal.create({
      data: { ...goalFor(ada, `goal-control-stop-own-${suffix}`), phase: "running" },
    });
    await addActions(goal.id, ["pending"]);
    await addTimers(goal.id, [{ timerId: "t1", state: "armed" }]);
    await addDeliveries(goal.id, [{ deliveryKey: "d1", state: "pending" }]);
    const before = await snapshot(goal.id);
    // Another member of the Space, the owner from another Space and a goal that does not exist.
    const outsiders = [
      await sendAndKeep(bea, stopCommand(goal.id, randomUUID(), 1n)),
      await sendAndKeepAs(sessionOf(ada, otherSpace), stopCommand(goal.id, randomUUID(), 1n)),
      await sendAndKeepAs(
        sessionOf(ada, otherSpace),
        stopCommand(`goal-control-missing-${suffix}`, randomUUID(), 1n),
      ),
    ];
    for (const refusal of outsiders) expect(refusal).toBeInstanceOf(IsolationError);
    expect(await snapshot(goal.id)).toEqual(before);

    // A member who left the Space is no longer the member instance the goal names.
    const gilUser = await addMember("gil");
    const gil = { ...gilUser, ...(await join(gilUser)) };
    const left = await system.goal.create({
      data: { ...goalFor(gil, `goal-control-stop-left-${suffix}`), phase: "running" },
    });
    await addActions(left.id, ["pending"]);
    await addTimers(left.id, [{ timerId: "t1", state: "armed" }]);
    const leftBefore = await snapshot(left.id);
    await system.spaceMember.delete({ where: { id: gil.membershipId } });
    const refusals: unknown[] = [...outsiders];
    refusals.push(await sendAndKeep(gil, stopCommand(left.id, randomUUID(), 1n)));
    expect(await snapshot(left.id)).toEqual(leftBefore);

    // A private chat that now names another bot, and a bot that is gone.
    const planner = (member: Member) =>
      system.bot.create({
        data: { spaceId: space, userId: member.userId, name: "Planner", color: "blue" },
        select: { id: true },
      });
    const halUser = await addMember("hal");
    const halBot = (await planner(halUser)).id;
    const hal = { ...halUser, ...(await join(halUser, space, halBot)) };
    const rechat = await system.goal.create({
      data: { ...goalFor(hal, `goal-control-rechat-${suffix}`), botId: halBot, phase: "running" },
    });
    await addActions(rechat.id, ["pending"]);
    const rechatBefore = await snapshot(rechat.id);
    await system.thread.update({
      where: { id: hal.threadId },
      data: { memberBotId: (await planner(halUser)).id },
    });
    refusals.push(await sendAndKeep(hal, stopCommand(rechat.id, randomUUID(), 1n)));
    expect(await snapshot(rechat.id)).toEqual(rechatBefore);

    const idaUser = await addMember("ida");
    const idaBot = (await planner(idaUser)).id;
    const ida = { ...idaUser, ...(await join(idaUser, space, idaBot)) };
    const unbot = await system.goal.create({
      data: { ...goalFor(ida, `goal-control-unbot-${suffix}`), botId: idaBot, phase: "running" },
    });
    await addActions(unbot.id, ["pending"]);
    const unbotBefore = await snapshot(unbot.id);
    await system.bot.delete({ where: { id: idaBot } });
    refusals.push(await sendAndKeep(ida, stopCommand(unbot.id, randomUUID(), 1n)));
    expect(await snapshot(unbot.id)).toEqual(unbotBefore);

    for (const refusal of refusals.slice(outsiders.length))
      expect(refusal).toBeInstanceOf(IsolationError);
    expect(scheduled(...refusals)).toBe(0);
  });

  it("records a stop made in a system context as the system's", async () => {
    const goal = await system.goal.create({
      data: { ...goalFor(ada, `goal-control-stop-system-${suffix}`), phase: "running" },
    });
    await addActions(goal.id, ["pending"]);
    await addDeliveries(goal.id, [{ deliveryKey: "d1", state: "pending" }]);
    const k1 = randomUUID();
    const decision = await runAsSystem(reason, () =>
      prisma.$transaction((tx) => controlGoalIn(tx, sessionOf(ada), stopCommand(goal.id, k1, 1n))),
    );
    expect(decision).toEqual(stoppedAt(2n));
    expect(await snapshot(goal.id)).toEqual({
      goal: {
        goal: { phase: "stopped", revision: 2n, generation: 2n, grantEpoch: 2n },
        receipts: [receipt(k1, "system", 2n, "stopped")],
      },
      actions: [{ actionId: "a1", state: "invalidated" }],
      timers: [],
      deliveries: [
        {
          deliveryKey: "d1",
          recipientKey: "owner",
          channel: "app",
          generation: 3n,
          grantEpoch: 3n,
          actionId: null,
          bodyRef: "body-d1",
          payloadHash: "payload-d1",
          notBefore: new Date("2026-02-01T00:00:00.000Z"),
          state: "cancelled",
          attempt: 0n,
          leaseUntil: null,
          receiptRef: null,
        },
      ],
    });

    // A stopped goal and one that does not exist are refused there as well.
    const refused = (goalId: string, expectedRevision: bigint) =>
      runAsSystem(reason, () =>
        prisma
          .$transaction(async (tx) => {
            try {
              return {
                decision: await controlGoalIn(
                  tx,
                  sessionOf(ada),
                  stopCommand(goalId, randomUUID(), expectedRevision),
                ),
              };
            } catch (error) {
              return { error };
            }
          })
          .then((outcome) => ("error" in outcome ? outcome.error : outcome.decision)),
      );
    expect(await refused(goal.id, 2n)).toBeInstanceOf(InvalidTransitionError);
    expect(await refused(`goal-control-nowhere-${suffix}`, 1n)).toBeInstanceOf(IsolationError);
  });
});
