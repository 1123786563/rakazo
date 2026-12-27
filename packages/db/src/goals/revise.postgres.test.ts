import { randomBytes, randomUUID } from "node:crypto";
import { deferred } from "@rakazo/core/test-async";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import type { PrismaClient } from "../database/client.js";
import { createDb } from "../database/client.js";
import { asSystem, runAsSystem, runAsTenant } from "../database/row-security.js";
import { IsolationError } from "../database/scope.js";
import { contentEncryptionOf } from "../encryption/content-encryption.js";
import { LocalKeyProvider } from "../encryption/content-keys.js";
import type { SourceMode } from "./bind.js";
import { GoalSourceConflictError } from "./bind.js";
import { IdempotencyConflictError, StaleRevisionError } from "./journal.js";
import { listGoals } from "./list.js";
import { readGoal } from "./read.js";
import type { ReviseGoalCommand, ReviseResult } from "./revise.js";
import { reviseGoalIn } from "./revise.js";
import type { GoalSession } from "./scope.js";

// Needs DATABASE_URL as the runtime login and DATABASE_MIGRATION_URL as the table owner,
// as `pnpm test:integration` provides after `pnpm db:migrate`.
const runtimeUrl = process.env.DATABASE_URL;
const migrationUrl = process.env.DATABASE_MIGRATION_URL;
const describePostgres =
  process.env.VERIFY_DATABASE && runtimeUrl && migrationUrl && runtimeUrl !== migrationUrl
    ? describe
    : describe.skip;

type Member = { userId: string; membershipId: string; threadId: string };
type Chat = { spaceId: string; botId: string };
type ActionState =
  | "pending"
  | "approved"
  | "denied"
  | "expired"
  | "invalidated"
  | "sending"
  | "confirmed"
  | "uncertain"
  | "failed";
type ReceiptPayload = {
  changedSources: readonly string[];
};

const DUE = new Date("2027-01-15T09:00:00.000Z");
const EXPIRES = new Date("2027-02-01T00:00:00.000Z");
const bySourceId = (a: { sourceId: string }, b: { sourceId: string }) =>
  a.sourceId < b.sourceId ? -1 : a.sourceId > b.sourceId ? 1 : 0;

describePostgres("reviseGoalIn (PostgreSQL)", () => {
  const suffix = randomUUID();
  const organization = `goal-revise-org-${suffix}`;
  const space = `goal-revise-space-${suffix}`;
  const otherSpace = `goal-revise-other-${suffix}`;
  const reason = "goal revise test";
  let db: ReturnType<typeof createDb>;
  let owner: ReturnType<typeof createDb>;
  let reader: ReturnType<typeof createDb>;
  let prisma: PrismaClient;
  let system: PrismaClient;
  let botId = "";
  let otherBotId = "";
  let home: Chat;
  let away: Chat;
  let ada: Member;
  let bea: Member;
  const userIds: string[] = [];

  // A name inside this run, so every connection, goal and row is this test's own.
  const ref = (name: string) => `${name}-${suffix}`;

  const addUser = async (name: string): Promise<{ userId: string }> => {
    const userId = `goal-revise-${name}-${suffix}`;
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
    return { userId };
  };
  // A member instance in a Space, with its private chat with that Space's planner.
  const join = async (user: { userId: string }, chat: Chat): Promise<Member> => {
    const membership = await system.spaceMember.create({
      data: {
        id: randomUUID(),
        organizationId: organization,
        spaceId: chat.spaceId,
        userId: user.userId,
        role: "owner",
        createdAt: new Date(),
      },
    });
    const thread = await system.thread.create({
      data: {
        spaceId: chat.spaceId,
        userId: user.userId,
        memberBotId: chat.botId,
        memberUserId: user.userId,
      },
    });
    return { userId: user.userId, membershipId: membership.id, threadId: thread.id };
  };

  const goalId = (name: string) => `goal-revise-${name}-${suffix}`;
  const addGoal = async (name: string, member: Member = ada, chat: Chat = home) => {
    const id = goalId(name);
    await system.goal.create({
      data: {
        id,
        spaceId: chat.spaceId,
        ownerId: member.userId,
        membershipId: member.membershipId,
        botId: chat.botId,
        threadId: member.threadId,
        creationKey: `k-${id}`,
        creationHash: `hash-${id}`,
        instructionRef: `instruction-${id}`,
        policyRef: `policy-${id}`,
      },
    });
    return id;
  };
  const updateGoal = (goal: string, data: Record<string, unknown>) =>
    system.goal.update({ where: { id: goal }, data });

  const addConnection = (id: string, spaceId = space, userId = ada.userId) =>
    system.connection.create({
      data: {
        id,
        spaceId,
        userId,
        connectorId: "mail",
        provider: "imap",
        displayName: id,
        status: "connected",
      },
    });

  type SourceSeed = {
    bindingRef?: string;
    routineId?: string | null;
    mode?: SourceMode;
    epoch?: bigint;
    cursorVersion?: bigint;
    cursorRef?: string | null;
    enabled?: boolean;
  };
  const addSource = (goal: string, sourceId: string, extra: SourceSeed = {}) =>
    system.goalSource.create({
      data: {
        goalId: goal,
        sourceId,
        bindingRef: sourceId,
        routineId: null,
        mode: "append",
        epoch: 1n,
        cursorVersion: 0n,
        cursorRef: null,
        enabled: true,
        ...extra,
      },
    });
  const addTimer = (
    goal: string,
    timerId: string,
    state: "armed" | "fired" | "cancelled" = "armed",
    version = 1n,
  ) =>
    system.goalTimer.create({
      data: { goalId: goal, timerId, version, dueAt: DUE, zone: "UTC", state },
    });
  const addBatch = (goal: string, batchId: string, state = "open") =>
    system.goalBatch.create({
      data: { goalId: goal, batchId, runId: null, generation: 1n, state },
    });
  const addAction = (goal: string, batchId: string, actionId: string, state: ActionState) =>
    system.goalAction.create({
      data: {
        goalId: goal,
        actionId,
        batchId,
        effectId: null,
        requestHash: `request-${goal}-${actionId}`,
        intentRef: `preview-${goal}-${actionId}`,
        grantEpoch: 1n,
        connectionVersion: 1n,
        expiresAt: EXPIRES,
        waitMessageId: `${goal}-card-${actionId}`,
        state,
        attempt: 0n,
        receiptRef: state === "confirmed" ? `receipt-${goal}-${actionId}` : null,
      },
    });
  const addInbox = (goal: string, seq: bigint, sourceId: string, epoch = 1n) =>
    system.goalInbox.create({
      data: {
        goalId: goal,
        seq,
        sourceId,
        epoch,
        generation: 1n,
        eventKey: `event-${seq}`,
        kind: "message",
        payloadHash: `payload-${seq}`,
        state: "ready",
      },
    });

  // The stored rows, read from the table owner's pool on a second connection.
  const stored = (goal: string) =>
    runAsSystem(reason, async () => ({
      goal: await owner.prisma.goal.findUniqueOrThrow({
        where: { id: goal },
        select: {
          spaceId: true,
          ownerId: true,
          membershipId: true,
          botId: true,
          threadId: true,
          creationKey: true,
          creationHash: true,
          instructionRef: true,
          policyRef: true,
          endsAt: true,
          phase: true,
          revision: true,
          generation: true,
          grantEpoch: true,
          nextSeq: true,
          checkpointVersion: true,
          readVersion: true,
        },
      }),
      receipts: await owner.prisma.goalJournal.findMany({
        where: { goalId: goal },
        orderBy: [{ revision: "asc" }, { commandKey: "asc" }],
        select: {
          commandKey: true,
          revision: true,
          inputHash: true,
          actorKind: true,
          disposition: true,
          subjectRef: true,
        },
      }),
      sources: await owner.prisma.goalSource
        .findMany({
          where: { goalId: goal },
          select: {
            goalId: true,
            sourceId: true,
            bindingRef: true,
            routineId: true,
            epoch: true,
            mode: true,
            cursorVersion: true,
            cursorRef: true,
            enabled: true,
          },
        })
        .then((rows) => rows.sort(bySourceId)),
      timers: await owner.prisma.goalTimer.findMany({
        where: { goalId: goal },
        orderBy: { timerId: "asc" },
        select: { timerId: true, version: true, dueAt: true, zone: true, state: true },
      }),
      actions: await owner.prisma.goalAction.findMany({
        where: { goalId: goal },
        orderBy: { actionId: "asc" },
        select: {
          actionId: true,
          batchId: true,
          state: true,
          grantEpoch: true,
          waitMessageId: true,
          intentRef: true,
          attempt: true,
          receiptRef: true,
        },
      }),
      batches: await owner.prisma.goalBatch.findMany({
        where: { goalId: goal },
        orderBy: { batchId: "asc" },
        select: { batchId: true, generation: true, state: true, runId: true },
      }),
      inbox: await owner.prisma.goalInbox.findMany({
        where: { goalId: goal },
        orderBy: { seq: "asc" },
        select: { seq: true, sourceId: true, epoch: true, eventKey: true, state: true },
      }),
    }));

  const sessionOf = (member: Member, spaceId = space): GoalSession => ({
    userId: member.userId,
    spaceId,
  });
  const revise = (
    goal: string,
    commandId: string,
    expectedRevision: bigint,
    patch: unknown,
  ): ReviseGoalCommand =>
    ({ goalId: goal, commandId, expectedRevision, patch }) as ReviseGoalCommand;

  // A revise caught inside its transaction, so a refusal can be checked for zero writes after commit.
  const attemptAs = (session: GoalSession, value: unknown): Promise<unknown> =>
    runAsTenant(session, () =>
      prisma.$transaction(
        async (tx) => {
          try {
            return { result: await reviseGoalIn(tx, session, value as ReviseGoalCommand) };
          } catch (error) {
            return { error };
          }
        },
        { timeout: 20_000 },
      ),
    ).then((outcome) => ("error" in outcome ? outcome.error : outcome.result));
  const attempt = (member: Member, value: unknown) => attemptAs(sessionOf(member), value);
  const sendAs = (session: GoalSession, command: ReviseGoalCommand): Promise<ReviseResult> =>
    attemptAs(session, command) as Promise<ReviseResult>;
  const send = (member: Member, command: ReviseGoalCommand) => sendAs(sessionOf(member), command);
  const sendAsSystem = (session: GoalSession, value: unknown): Promise<unknown> =>
    runAsSystem(reason, () =>
      prisma.$transaction(
        async (tx) => {
          try {
            return { result: await reviseGoalIn(tx, session, value as ReviseGoalCommand) };
          } catch (error) {
            return { error };
          }
        },
        { timeout: 20_000 },
      ),
    ).then((outcome) => ("error" in outcome ? outcome.error : outcome.result));

  const receipt = (
    commandKey: string,
    revision: bigint,
    actorKind: string,
    payload: ReceiptPayload,
  ) => ({
    commandKey,
    revision,
    inputHash: expect.stringMatching(/^[0-9a-f]{64}$/),
    actorKind,
    disposition: "revise",
    subjectRef: JSON.stringify(payload),
  });

  beforeAll(async () => {
    const key = { id: "revise-title-test", key: randomBytes(32) };
    const options = { keyProvider: new LocalKeyProvider([key]), encryptContent: true };
    db = createDb(runtimeUrl!, options);
    reader = createDb(runtimeUrl!, options);
    owner = createDb(migrationUrl!);
    prisma = db.prisma;
    system = asSystem(prisma);
    await system.organization.create({
      data: { id: organization, name: "Goal revise", slug: organization, createdAt: new Date() },
    });
    await system.space.create({ data: { id: space, organizationId: organization, name: "Goals" } });
    await system.space.create({
      data: { id: otherSpace, organizationId: organization, name: "Other" },
    });
    const adaUser = await addUser("ada");
    const beaUser = await addUser("bea");
    botId = (
      await system.bot.create({
        data: { spaceId: space, userId: adaUser.userId, name: "Planner", color: "blue" },
      })
    ).id;
    otherBotId = (
      await system.bot.create({
        data: { spaceId: space, userId: adaUser.userId, name: "Other planner", color: "green" },
      })
    ).id;
    home = { spaceId: space, botId };
    away = { spaceId: otherSpace, botId: "" };
    away.botId = (
      await system.bot.create({
        data: { spaceId: otherSpace, userId: adaUser.userId, name: "Away planner", color: "blue" },
      })
    ).id;
    ada = await join(adaUser, home);
    bea = await join(beaUser, home);
    await join(adaUser, away);
  });

  afterAll(async () => {
    if (!prisma) return;
    try {
      await system.goal.deleteMany({ where: { spaceId: { in: [space, otherSpace] } } });
      await system.organization.deleteMany({ where: { id: organization } });
      await system.user.deleteMany({ where: { id: { in: userIds } } });
    } finally {
      await Promise.all([
        db.prisma.$disconnect(),
        db.pool.end(),
        reader.prisma.$disconnect(),
        reader.pool.end(),
        owner.prisma.$disconnect(),
        owner.pool.end(),
      ]);
    }
  });

  it("replaces p1 with p2 and clears the schedule at the next revision, raising both counters and invalidating approvals", async () => {
    const p1 = ref("rev1-p1");
    const p2 = ref("rev1-p2");
    await addConnection(p1);
    await addConnection(p2);
    const goal = await addGoal("rev1");
    const other = await addGoal("rev1-other", bea);
    await updateGoal(goal, {
      endsAt: new Date("2027-06-01T00:00:00.000Z"),
      nextSeq: 2n,
      checkpointVersion: 3n,
      readVersion: 1n,
    });
    await addSource(goal, p1, {
      mode: "snapshot",
      epoch: 1n,
      cursorVersion: 4n,
      cursorRef: "cursor-p1",
    });
    await addTimer(goal, p1, "armed", 3n);
    await addInbox(goal, 1n, p1, 1n);
    await addBatch(goal, "b1");
    const states: ActionState[] = [
      "pending",
      "approved",
      "denied",
      "expired",
      "invalidated",
      "sending",
      "confirmed",
      "uncertain",
      "failed",
    ];
    for (const state of states) await addAction(goal, "b1", `a-${state}`, state);
    const q1 = ref("rev1-q1");
    await addConnection(q1, space, bea.userId);
    await addSource(other, q1);
    await addTimer(other, q1, "armed");
    await addBatch(other, "b1");
    await addAction(other, "b1", "a-pending", "pending");
    await addInbox(other, 1n, q1);

    const before = await stored(goal);
    const otherBefore = await stored(other);
    expect(before.goal).toMatchObject({ revision: 1n, generation: 1n, grantEpoch: 1n });
    const k1 = randomUUID();
    expect(
      await send(
        ada,
        revise(goal, k1, 1n, {
          sourceSelections: [{ ref: p2, mode: "delta" }],
          schedule: null,
        }),
      ),
    ).toEqual({ code: "applied", revision: 2n, changedSources: [p1, p2] });

    const after = await stored(goal);
    expect(after.goal).toEqual({ ...before.goal, revision: 2n, generation: 2n, grantEpoch: 2n });
    expect(after.sources).toEqual([
      {
        goalId: goal,
        sourceId: p1,
        bindingRef: p1,
        routineId: null,
        epoch: 1n,
        mode: "snapshot",
        cursorVersion: 4n,
        cursorRef: "cursor-p1",
        enabled: false,
      },
      {
        goalId: goal,
        sourceId: p2,
        bindingRef: p2,
        routineId: null,
        epoch: 2n,
        mode: "delta",
        cursorVersion: 0n,
        cursorRef: null,
        enabled: true,
      },
    ]);
    expect(after.timers).toEqual([
      { timerId: p1, version: 3n, dueAt: DUE, zone: "UTC", state: "cancelled" },
    ]);
    expect(after.actions).toEqual(
      before.actions.map((action) =>
        action.state === "pending" || action.state === "approved"
          ? { ...action, state: "invalidated" }
          : action,
      ),
    );
    expect(after.actions.map((action) => [action.actionId, action.state])).toEqual([
      ["a-approved", "invalidated"],
      ["a-confirmed", "confirmed"],
      ["a-denied", "denied"],
      ["a-expired", "expired"],
      ["a-failed", "failed"],
      ["a-invalidated", "invalidated"],
      ["a-pending", "invalidated"],
      ["a-sending", "sending"],
      ["a-uncertain", "uncertain"],
    ]);
    expect(after.batches).toEqual(before.batches);
    expect(after.inbox).toEqual(before.inbox);
    expect(after.receipts).toEqual([receipt(k1, 2n, "member", { changedSources: [p1, p2] })]);
    // No other goal's sources, timers, actions, batches, events or receipts moved.
    expect(await stored(other)).toEqual(otherBefore);
    // Read back as the member under row-level security.
    expect(
      await runAsTenant(sessionOf(ada), () =>
        prisma.goal.findUniqueOrThrow({
          where: { id: goal },
          select: { revision: true, generation: true, grantEpoch: true },
        }),
      ),
    ).toEqual({ revision: 2n, generation: 2n, grantEpoch: 2n });
  });

  it("bumps only the revision and records the receipt for a display preference, leaving work, approvals and timers alone", async () => {
    const p1 = ref("rev2-p1");
    await addConnection(p1);
    const goal = await addGoal("rev2");
    await addSource(goal, p1, {
      epoch: 1n,
      mode: "append",
      cursorVersion: 2n,
      cursorRef: "cursor-rev2",
    });
    await addTimer(goal, p1, "armed", 2n);
    await addBatch(goal, "b1");
    await addAction(goal, "b1", "a-pending", "pending");
    await addAction(goal, "b1", "a-approved", "approved");
    await addInbox(goal, 1n, p1);
    const before = await stored(goal);

    const k1 = randomUUID();
    expect(
      await send(ada, revise(goal, k1, 1n, { display: { title: "Quarterly quotes" } })),
    ).toEqual({ code: "applied", revision: 2n, changedSources: [] });
    const after = await stored(goal);
    expect(after.goal).toEqual({ ...before.goal, revision: 2n });
    expect(after.sources).toEqual(before.sources);
    expect(after.timers).toEqual(before.timers);
    expect(after.actions).toEqual(before.actions);
    expect(after.batches).toEqual(before.batches);
    expect(after.inbox).toEqual(before.inbox);
    expect(after.receipts).toEqual([
      receipt(k1, 2n, "member", {
        changedSources: [],
      }),
    ]);

    const session = sessionOf(ada);
    const encryption = contentEncryptionOf(reader.prisma);
    const readTitle = async (title: string | null) => {
      const [detail, page] = await runAsTenant(session, () =>
        reader.prisma.$transaction(
          async (tx) =>
            [
              await readGoal(tx, session, goal, undefined, encryption),
              await listGoals(tx, session, "all", null, 100, encryption),
            ] as const,
        ),
      );
      expect(detail).toMatchObject({ unchanged: false, snapshot: { displayTitle: title } });
      expect(page.items.find((item) => item.id === goal)?.displayTitle).toBe(title);
    };
    await readTitle("Quarterly quotes");
    const sealed = await runAsSystem(reason, () =>
      owner.prisma.goal.findUniqueOrThrow({
        where: { id: goal },
        select: { displayTitleCiphertext: true },
      }),
    );
    expect(sealed.displayTitleCiphertext).toEqual(expect.any(String));
    expect(sealed.displayTitleCiphertext).not.toContain("Quarterly quotes");
    expect(
      JSON.stringify(after.receipts, (_, value) =>
        typeof value === "bigint" ? String(value) : value,
      ),
    ).not.toContain(sealed.displayTitleCiphertext!);

    const k2 = randomUUID();
    expect(await send(ada, revise(goal, k2, 2n, { display: { title: "Updated quotes" } }))).toEqual(
      {
        code: "applied",
        revision: 3n,
        changedSources: [],
      },
    );
    await readTitle("Updated quotes");
    const k3 = randomUUID();
    expect(await send(ada, revise(goal, k3, 3n, { display: {} }))).toEqual({
      code: "applied",
      revision: 4n,
      changedSources: [],
    });
    await readTitle("Updated quotes");
    const k4 = randomUUID();
    expect(await send(ada, revise(goal, k4, 4n, { display: { title: null } }))).toEqual({
      code: "applied",
      revision: 5n,
      changedSources: [],
    });
    await readTitle(null);
    expect(
      await send(ada, revise(goal, k1, 1n, { display: { title: "Quarterly quotes" } })),
    ).toEqual({
      code: "replayed",
      revision: 2n,
      changedSources: [],
    });
    await readTitle(null);
    const cleared = await stored(goal);
    expect(cleared.goal).toEqual({ ...before.goal, revision: 5n });
    expect(cleared.sources).toEqual(before.sources);
    expect(cleared.timers).toEqual(before.timers);
    expect(cleared.actions).toEqual(before.actions);
    expect(cleared.batches).toEqual(before.batches);
    expect(cleared.inbox).toEqual(before.inbox);
    expect(cleared.receipts).toEqual([
      receipt(k1, 2n, "member", {
        changedSources: [],
      }),
      receipt(k2, 3n, "member", { changedSources: [] }),
      receipt(k3, 4n, "member", { changedSources: [] }),
      receipt(k4, 5n, "member", { changedSources: [] }),
    ]);
  });

  it("cancels armed timers only when the schedule is explicitly cleared, keeping fired timers and kept sources' timers", async () => {
    const p1 = ref("rev3-p1");
    const p2 = ref("rev3-p2");
    const p3 = ref("rev3-p3");
    await Promise.all([addConnection(p1), addConnection(p2), addConnection(p3)]);
    const goal = await addGoal("rev3");
    await addSource(goal, p1);
    await addSource(goal, p2);
    await addSource(goal, p3);
    await addTimer(goal, p1, "armed", 2n);
    await addTimer(goal, p2, "fired", 2n);
    await addTimer(goal, p3, "cancelled", 2n);
    await addBatch(goal, "b1");
    await addAction(goal, "b1", "a-pending", "pending");

    // A display revise leaves the schedule out: every timer keeps its state.
    const k1 = randomUUID();
    expect(
      await send(ada, revise(goal, k1, 1n, { display: { title: "Still scheduled" } })),
    ).toEqual({ code: "applied", revision: 2n, changedSources: [] });
    const kept = await stored(goal);
    expect(kept.goal).toMatchObject({ revision: 2n, generation: 1n, grantEpoch: 1n });
    expect(kept.timers.map((timer) => [timer.timerId, timer.state])).toEqual([
      [p1, "armed"],
      [p2, "fired"],
      [p3, "cancelled"],
    ]);

    // An explicit null cancels every armed timer of the goal; fired and cancelled stay as they are.
    const k2 = randomUUID();
    expect(await send(ada, revise(goal, k2, 2n, { schedule: null }))).toEqual({
      code: "applied",
      revision: 3n,
      changedSources: [],
    });
    const cleared = await stored(goal);
    expect(cleared.goal).toEqual({ ...kept.goal, revision: 3n, generation: 2n });
    expect(cleared.timers.map((timer) => [timer.timerId, timer.state])).toEqual([
      [p1, "cancelled"],
      [p2, "fired"],
      [p3, "cancelled"],
    ]);
    expect(cleared.sources).toEqual(kept.sources);
    expect(cleared.actions).toEqual(kept.actions);
    expect(cleared.receipts.slice(1)).toEqual([receipt(k2, 3n, "member", { changedSources: [] })]);

    // Repeating the clear changes no plan once there are no armed timers.
    expect(await send(ada, revise(goal, randomUUID(), 3n, { schedule: null }))).toEqual({
      code: "applied",
      revision: 4n,
      changedSources: [],
    });
    expect((await stored(goal)).goal).toEqual({ ...cleared.goal, revision: 4n });

    // Removing a source leaves an omitted schedule alone and keeps the other source's cursor.
    const q1 = ref("rev3-q1");
    const q3 = ref("rev3-q3");
    await Promise.all([addConnection(q1), addConnection(q3)]);
    const other = await addGoal("rev3-kept");
    await addSource(other, q1, { epoch: 1n });
    await addSource(other, q3, { epoch: 1n, cursorVersion: 5n, cursorRef: "cursor-q3" });
    await addTimer(other, q1, "armed");
    await addTimer(other, q3, "armed");
    const k3 = randomUUID();
    expect(await send(ada, revise(other, k3, 1n, { sourceSelections: [q3] }))).toEqual({
      code: "applied",
      revision: 2n,
      changedSources: [q1],
    });
    const retained = await stored(other);
    expect(retained.goal).toMatchObject({ revision: 2n, generation: 2n, grantEpoch: 2n });
    expect(retained.timers.map((timer) => [timer.timerId, timer.state])).toEqual([
      [q1, "armed"],
      [q3, "armed"],
    ]);
    expect(retained.sources).toEqual([
      {
        goalId: other,
        sourceId: q1,
        bindingRef: q1,
        routineId: null,
        epoch: 1n,
        mode: "append",
        cursorVersion: 0n,
        cursorRef: null,
        enabled: false,
      },
      {
        goalId: other,
        sourceId: q3,
        bindingRef: q3,
        routineId: null,
        epoch: 1n,
        mode: "append",
        cursorVersion: 5n,
        cursorRef: "cursor-q3",
        enabled: true,
      },
    ]);
    expect(retained.receipts).toEqual([receipt(k3, 2n, "member", { changedSources: [q1] })]);
  });

  it("preserves bindings and approvals when the same sources are selected in another order", async () => {
    const p1 = ref("unchanged-p1");
    const p2 = ref("unchanged-p2");
    await Promise.all([addConnection(p1), addConnection(p2)]);
    const goal = await addGoal("unchanged");
    await addSource(goal, p1, { cursorVersion: 5n, cursorRef: "cursor-p1" });
    await addSource(goal, p2, { mode: "snapshot", epoch: 4n });
    await addBatch(goal, "b1");
    await addAction(goal, "b1", "a-approved", "approved");
    const before = await stored(goal);
    const key = randomUUID();
    expect(
      await send(
        ada,
        revise(goal, key, 1n, {
          sourceSelections: [{ ref: p2, mode: "snapshot" }, p1],
        }),
      ),
    ).toEqual({ code: "applied", revision: 2n, changedSources: [] });
    expect(await stored(goal)).toEqual({
      ...before,
      goal: { ...before.goal, revision: 2n },
      receipts: [receipt(key, 2n, "member", { changedSources: [] })],
    });
  });

  it("refuses a new command written against a revision behind or ahead of the goal and writes zero rows", async () => {
    const p1 = ref("rev4-p1");
    const p2 = ref("rev4-p2");
    await Promise.all([addConnection(p1), addConnection(p2)]);
    const goal = await addGoal("rev4");
    await addSource(goal, p1, { epoch: 1n, cursorVersion: 1n });
    await addTimer(goal, p1, "armed");
    await addBatch(goal, "b1");
    await addAction(goal, "b1", "a-pending", "pending");
    const k1 = randomUUID();
    await send(ada, revise(goal, k1, 1n, { display: { title: "Moved" } }));
    const before = await stored(goal);
    expect(before.goal).toMatchObject({ revision: 2n, generation: 1n, grantEpoch: 1n });

    // The same member, a new key, a semantic change written against the old revision.
    const behind = await attempt(
      ada,
      revise(goal, randomUUID(), 1n, {
        sourceSelections: [{ ref: p2, mode: "append" }],
        schedule: null,
      }),
    );
    expect(behind).toBeInstanceOf(StaleRevisionError);
    expect((behind as StaleRevisionError).code).toBe("stale");
    // One written against a version the goal has not reached is refused just the same.
    const ahead = await attempt(
      ada,
      revise(goal, randomUUID(), 3n, { display: { title: "Future" } }),
    );
    expect(ahead).toBeInstanceOf(StaleRevisionError);
    expect((ahead as StaleRevisionError).code).toBe("stale");
    expect(await stored(goal)).toEqual(before);
  });

  it("returns the first receipt for a replay of the same key and content without raising or binding again, even after the goal moved on", async () => {
    const p1 = ref("rev5-p1");
    const p3 = ref("rev5-p3");
    await Promise.all([addConnection(p1), addConnection(p3)]);
    const goal = await addGoal("rev5");
    await addSource(goal, p1, { epoch: 1n });
    const k1 = randomUUID();
    const command = revise(goal, k1, 1n, {
      sourceSelections: [
        { ref: p1, mode: "delta" },
        { ref: p3, mode: "append" },
      ],
      schedule: null,
    });
    expect(await send(ada, command)).toEqual({
      code: "applied",
      revision: 2n,
      changedSources: [p1, p3],
    });
    const after = await stored(goal);
    expect(after.goal).toMatchObject({ revision: 2n, generation: 2n, grantEpoch: 2n });
    expect(after.sources.map((source) => [source.sourceId, source.epoch, source.enabled])).toEqual([
      [p1, 2n, true],
      [p3, 2n, true],
    ]);

    // Same key and content written another way: the selections in the other order, the fields reordered.
    const rewritten = revise(goal, k1, 1n, {
      schedule: null,
      sourceSelections: [p3, { mode: "delta" as const, ref: p1 }],
    });
    expect(await send(ada, rewritten)).toEqual({
      code: "replayed",
      revision: 2n,
      changedSources: [p1, p3],
    });
    expect(await stored(goal)).toEqual(after);

    // After the goal moves on, the replay still returns the first receipt at its recorded revision.
    const k2 = randomUUID();
    expect(await send(ada, revise(goal, k2, 2n, { display: { title: "Later" } }))).toEqual({
      code: "applied",
      revision: 3n,
      changedSources: [],
    });
    const moved = await stored(goal);
    expect(moved.goal).toMatchObject({ revision: 3n, generation: 2n, grantEpoch: 2n });
    expect(moved.sources).toEqual(after.sources);
    expect(moved.timers).toEqual(after.timers);
    expect(moved.actions).toEqual(after.actions);
    expect(await send(ada, command)).toEqual({
      code: "replayed",
      revision: 2n,
      changedSources: [p1, p3],
    });
    expect(await stored(goal)).toEqual(moved);
  });

  it("refuses the same command key with another content and leaves the first receipt standing", async () => {
    const goal = await addGoal("rev6");
    const other = await addGoal("rev6-other", bea);
    const k1 = randomUUID();
    expect(await send(ada, revise(goal, k1, 1n, { display: { title: "One" } }))).toEqual({
      code: "applied",
      revision: 2n,
      changedSources: [],
    });
    const before = await stored(goal);
    const conflicts: Array<[string, ReviseGoalCommand]> = [
      ["another title", revise(goal, k1, 1n, { display: { title: "Other" } })],
      ["another field", revise(goal, k1, 1n, { schedule: null })],
      ["another revision", revise(goal, k1, 2n, { display: { title: "One" } })],
    ];
    for (const [label, value] of conflicts) {
      const conflict = await attempt(ada, value);
      expect(conflict, label).toBeInstanceOf(IdempotencyConflictError);
      expect((conflict as IdempotencyConflictError).code, label).toBe("idempotency_conflict");
      expect(await stored(goal), label).toEqual(before);
    }
    // A command key belongs to its goal: the same number on another goal is another command.
    expect(await send(bea, revise(other, k1, 1n, { display: { title: "Other goal" } }))).toEqual({
      code: "applied",
      revision: 2n,
      changedSources: [],
    });
    expect((await stored(other)).receipts).toEqual([
      receipt(k1, 2n, "member", { changedSources: [] }),
    ]);
  });

  it("refuses unknown, unsupported and malformed fields with a TypeError before writing anything", async () => {
    const p1 = ref("rev7-p1");
    await addConnection(p1);
    const goal = await addGoal("rev7");
    await addSource(goal, p1);
    await addTimer(goal, p1, "armed");
    await addBatch(goal, "b1");
    await addAction(goal, "b1", "a-pending", "pending");
    const before = await stored(goal);
    const key = () => randomUUID();
    const cases: Array<[string, unknown]> = [
      [
        "a caller-supplied owner",
        { ...revise(goal, key(), 1n, { schedule: null }), ownerId: ada.userId },
      ],
      ["an unknown patch field", revise(goal, key(), 1n, { colour: "red" })],
      ["an instruction change", revise(goal, key(), 1n, { instruction: "Track four quotes" })],
      ["a policy change", revise(goal, key(), 1n, { policy: { mode: "read" } })],
      [
        "a budget change",
        revise(goal, key(), 1n, { budget: { capMicros: "1000000", currency: "USD" } }),
      ],
      ["a schedule object", revise(goal, key(), 1n, { schedule: { zone: "UTC", at: "09:00" } })],
      ["a schedule text", revise(goal, key(), 1n, { schedule: "daily" })],
      ["an empty patch", revise(goal, key(), 1n, {})],
      [
        "a patch that only leaves fields out",
        revise(goal, key(), 1n, {
          instruction: undefined,
          schedule: undefined,
          display: undefined,
        }),
      ],
      ["a non-list source selection", revise(goal, key(), 1n, { sourceSelections: p1 })],
      ["a selection without an id", revise(goal, key(), 1n, { sourceSelections: [null] })],
      [
        "an unknown selection mode",
        revise(goal, key(), 1n, { sourceSelections: [{ ref: p1, mode: "push" }] }),
      ],
      [
        "a selection that names an owner",
        revise(goal, key(), 1n, {
          sourceSelections: [{ ref: p1, mode: "append", ownerId: ada.userId }],
        }),
      ],
      [
        "a repeated source",
        revise(goal, key(), 1n, {
          sourceSelections: [
            { ref: p1, mode: "append" },
            { ref: p1, mode: "delta" },
          ],
        }),
      ],
      [
        "a blank source id",
        revise(goal, key(), 1n, { sourceSelections: [{ ref: " ", mode: "append" }] }),
      ],
      [
        "a routine source whose connection is not text",
        revise(goal, key(), 1n, {
          sourceSelections: [{ ref: p1, mode: "append", connection: 5 }],
        }),
      ],
      ["a blank display title", revise(goal, key(), 1n, { display: { title: "  " } })],
      ["a number display title", revise(goal, key(), 1n, { display: { title: 5 } })],
      ["an unknown display field", revise(goal, key(), 1n, { display: { colour: "red" } })],
      ["a null display", revise(goal, key(), 1n, { display: null })],
      ["a list display", revise(goal, key(), 1n, { display: [] })],
      ["a null patch", revise(goal, key(), 1n, null)],
      ["a list patch", revise(goal, key(), 1n, [])],
      [
        "a number expectedRevision",
        revise(goal, key(), 1 as unknown as bigint, { display: { title: "T" } }),
      ],
      [
        "a text expectedRevision",
        revise(goal, key(), "1" as unknown as bigint, { display: { title: "T" } }),
      ],
      ["a blank command key", revise(goal, "", 1n, { display: { title: "T" } })],
      ["a missing goal id", revise("", key(), 1n, { display: { title: "T" } })],
      ["a command that is not an object", null],
    ];
    for (const [label, value] of cases) {
      const refusal = await attempt(ada, value);
      expect(refusal, label).toBeInstanceOf(TypeError);
    }
    expect(await stored(goal)).toEqual(before);
  });

  it("keeps a revise to the member's own goal in their Space, member instance and private chat", async () => {
    const goal = await addGoal("rev8");
    const k1 = randomUUID();
    await send(ada, revise(goal, k1, 1n, { display: { title: "Own" } }));
    const before = await stored(goal);

    const cases: Array<[string, GoalSession, string]> = [
      ["another member", sessionOf(bea), goal],
      ["another Space", sessionOf(ada, otherSpace), goal],
      ["a goal that does not exist", sessionOf(ada), goalId("nowhere")],
    ];
    for (const [label, session, target] of cases) {
      const refusal = await attemptAs(
        session,
        revise(target, randomUUID(), 2n, { display: { title: "Foreign" } }),
      );
      expect(refusal, label).toBeInstanceOf(IsolationError);
    }
    // Sending the member's own command key from another member gives none of its receipt back.
    expect(
      await attemptAs(sessionOf(bea), revise(goal, k1, 1n, { display: { title: "Own" } })),
    ).toBeInstanceOf(IsolationError);
    expect(await stored(goal)).toEqual(before);

    // A member who left the Space is no longer the member instance the goal names.
    const calUser = await addUser("cal");
    const cal = await join(calUser, home);
    const left = await addGoal("rev8-left", cal);
    await send(cal, revise(left, randomUUID(), 1n, { display: { title: "Before leaving" } }));
    const leftBefore = await stored(left);
    await system.spaceMember.delete({ where: { id: cal.membershipId } });
    expect(
      await attempt(cal, revise(left, randomUUID(), 2n, { display: { title: "After leaving" } })),
    ).toBeInstanceOf(IsolationError);
    expect(await attempt(cal, revise(left, randomUUID(), 1n, { schedule: null }))).toBeInstanceOf(
      IsolationError,
    );
    expect(await stored(left)).toEqual(leftBefore);

    // A member whose private chat now names another bot is not the chat the goal was started in.
    const deeUser = await addUser("dee");
    const dee = await join(deeUser, home);
    const switched = await addGoal("rev8-bot", dee);
    await send(dee, revise(switched, randomUUID(), 1n, { display: { title: "Right bot" } }));
    const switchedBefore = await stored(switched);
    await system.thread.update({
      where: { id: dee.threadId },
      data: { memberBotId: otherBotId },
    });
    expect(
      await attempt(dee, revise(switched, randomUUID(), 2n, { display: { title: "Wrong bot" } })),
    ).toBeInstanceOf(IsolationError);
    expect(await stored(switched)).toEqual(switchedBefore);

    // A bot that was deleted takes the chat binding with it and the goal is no longer theirs.
    const eveUser = await addUser("eve");
    const eveBot = await system.bot.create({
      data: { spaceId: space, userId: eveUser.userId, name: "Eve planner", color: "red" },
    });
    const eveChat = { spaceId: space, botId: eveBot.id };
    const eve = await join(eveUser, eveChat);
    const orphaned = await addGoal("rev8-orphan", eve, eveChat);
    await send(eve, revise(orphaned, randomUUID(), 1n, { display: { title: "Before deletion" } }));
    const orphanedBefore = await stored(orphaned);
    expect(orphanedBefore.goal.revision).toBe(2n);
    expect(orphanedBefore.receipts).toHaveLength(1);
    await system.bot.delete({ where: { id: eveBot.id } });
    expect(
      await attempt(eve, revise(orphaned, randomUUID(), 2n, { display: { title: "After" } })),
    ).toBeInstanceOf(IsolationError);
    const orphanedAfter = await stored(orphaned);
    // Deleting the bot took its private chat with it; the goal keeps its receipt and writes nothing.
    expect(orphanedAfter.goal.threadId).toBeNull();
    expect(orphanedAfter.goal).toMatchObject({ revision: 2n, generation: 1n, grantEpoch: 1n });
    expect(orphanedAfter.receipts).toEqual(orphanedBefore.receipts);
    expect(orphanedAfter.sources).toEqual(orphanedBefore.sources);
  });

  it("records a revise made in a system context as the system's and refuses a missing goal there too", async () => {
    const p1 = ref("rev9-p1");
    const p2 = ref("rev9-p2");
    await Promise.all([addConnection(p1), addConnection(p2)]);
    const goal = await addGoal("rev9");
    await addSource(goal, p1, { epoch: 1n });
    await addTimer(goal, p1, "armed");
    const k1 = randomUUID();
    const command = revise(goal, k1, 1n, {
      sourceSelections: [p2],
      schedule: null,
    });
    expect(await sendAsSystem(sessionOf(ada), command)).toEqual({
      code: "applied",
      revision: 2n,
      changedSources: [p1, p2],
    });
    const after = await stored(goal);
    expect(after.goal).toMatchObject({ revision: 2n, generation: 2n, grantEpoch: 2n });
    expect(after.timers.map((timer) => [timer.timerId, timer.state])).toEqual([[p1, "cancelled"]]);
    expect(after.receipts).toEqual([receipt(k1, 2n, "system", { changedSources: [p1, p2] })]);
    expect(
      await sendAsSystem(
        sessionOf(ada),
        revise(goalId("nowhere"), randomUUID(), 1n, { display: { title: "Missing" } }),
      ),
    ).toBeInstanceOf(IsolationError);
    // The replay in a system context hands back the same first receipt.
    expect(await sendAsSystem(sessionOf(ada), command)).toEqual({
      code: "replayed",
      revision: 2n,
      changedSources: [p1, p2],
    });
  });

  it("leaves neither the revise nor its receipt while the caller is open or after it rolls back", async () => {
    const p1 = ref("rev10-p1");
    const p2 = ref("rev10-p2");
    await Promise.all([addConnection(p1), addConnection(p2)]);
    const goal = await addGoal("rev10");
    await addSource(goal, p1, { epoch: 1n, cursorVersion: 2n });
    await addTimer(goal, p1, "armed");
    await addBatch(goal, "b1");
    await addAction(goal, "b1", "a-pending", "pending");
    const before = await stored(goal);
    const k1 = randomUUID();
    const command = revise(goal, k1, 1n, {
      sourceSelections: [{ ref: p2, mode: "delta" }],
      schedule: null,
    });
    const written = deferred<void>();
    const release = deferred<void>();
    const pending = runAsTenant(sessionOf(ada), () =>
      prisma.$transaction(
        async (tx) => {
          await reviseGoalIn(tx, sessionOf(ada), command);
          written.resolve();
          await release.promise;
          throw new Error("the caller failed after the revise was written");
        },
        { timeout: 20_000 },
      ),
    );
    pending.catch(() => undefined);
    await written.promise;
    // Another connection sees neither the revise nor its receipt while the caller is open.
    expect(await stored(goal)).toEqual(before);
    release.resolve();
    await expect(pending).rejects.toThrow("the caller failed after the revise was written");
    expect(await stored(goal)).toEqual(before);
    // After the rollback the same command applies once and then replays.
    expect(await send(ada, command)).toEqual({
      code: "applied",
      revision: 2n,
      changedSources: [p1, p2],
    });
    expect(await send(ada, command)).toEqual({
      code: "replayed",
      revision: 2n,
      changedSources: [p1, p2],
    });
    const after = await stored(goal);
    expect(after.goal).toEqual({ ...before.goal, revision: 2n, generation: 2n, grantEpoch: 2n });
    expect(after.timers.map((timer) => [timer.timerId, timer.state])).toEqual([[p1, "cancelled"]]);
    expect(after.actions.map((action) => [action.actionId, action.state])).toEqual([
      ["a-pending", "invalidated"],
    ]);
    expect(after.receipts).toEqual([receipt(k1, 2n, "member", { changedSources: [p1, p2] })]);
  });

  it("makes a second revise at the same revision wait for the first and then be refused", async () => {
    const goal = await addGoal("rev11");
    const first = randomUUID();
    const entered = deferred<number>();
    const release = deferred<void>();
    const holding = runAsSystem(reason, () =>
      prisma.$transaction(
        async (tx) => {
          const result = await reviseGoalIn(
            tx,
            sessionOf(ada),
            revise(goal, first, 1n, { display: { title: "First" } }),
          );
          const [backend] = await tx.$queryRaw<Array<{ pid: number }>>`
            SELECT pg_backend_pid() AS pid
          `;
          entered.resolve(backend!.pid);
          await release.promise;
          return result;
        },
        { timeout: 20_000 },
      ),
    );
    const holder = await entered.promise;
    const second = sendAsSystem(
      sessionOf(ada),
      revise(goal, randomUUID(), 1n, { display: { title: "Second" } }),
    );
    // PostgreSQL itself shows the second session waiting on the first one's lock.
    const monitor = await runAsSystem(reason, () => db.pool.connect());
    try {
      await vi.waitFor(
        async () => {
          const { rows } = await monitor.query<{ pid: number }>(
            `SELECT pid FROM pg_stat_activity
             WHERE datname = current_database() AND wait_event_type = 'Lock'
               AND pg_blocking_pids(pid) @> ARRAY[$1::int]`,
            [holder],
          );
          expect(rows.length).toBeGreaterThan(0);
        },
        { interval: 50, timeout: 20_000 },
      );
    } finally {
      monitor.release();
    }
    release.resolve();
    expect(await holding).toEqual({ code: "applied", revision: 2n, changedSources: [] });
    const outcome = await second;
    expect(outcome).toBeInstanceOf(StaleRevisionError);
    expect((outcome as StaleRevisionError).code).toBe("stale");
    const after = await stored(goal);
    expect(after.goal).toEqual({
      spaceId: space,
      ownerId: ada.userId,
      membershipId: ada.membershipId,
      botId,
      threadId: ada.threadId,
      creationKey: `k-${goal}`,
      creationHash: `hash-${goal}`,
      instructionRef: `instruction-${goal}`,
      policyRef: `policy-${goal}`,
      endsAt: null,
      phase: "idle",
      revision: 2n,
      generation: 1n,
      grantEpoch: 1n,
      nextSeq: 1n,
      checkpointVersion: 0n,
      readVersion: null,
    });
    expect(after.receipts).toEqual([receipt(first, 2n, "system", { changedSources: [] })]);
  });

  it("removes every source for an empty selection list and binds a removed source again after every binding the goal held", async () => {
    const p1 = ref("rev12-p1");
    const p2 = ref("rev12-p2");
    await Promise.all([addConnection(p1), addConnection(p2)]);
    const goal = await addGoal("rev12");
    await addSource(goal, p1, { epoch: 1n, cursorVersion: 3n });
    await addSource(goal, p2, { epoch: 2n, cursorVersion: 1n });
    await addTimer(goal, p1, "armed");
    await addTimer(goal, p2, "armed");
    await addInbox(goal, 1n, p1);
    await addBatch(goal, "b1");
    await addAction(goal, "b1", "a-approved", "approved");

    const k1 = randomUUID();
    expect(await send(ada, revise(goal, k1, 1n, { sourceSelections: [] }))).toEqual({
      code: "applied",
      revision: 2n,
      changedSources: [p1, p2],
    });
    const cleared = await stored(goal);
    expect(cleared.goal).toMatchObject({ revision: 2n, generation: 2n, grantEpoch: 2n });
    expect(
      cleared.sources.map((source) => [
        source.sourceId,
        source.epoch,
        source.cursorVersion,
        source.enabled,
      ]),
    ).toEqual([
      [p1, 1n, 3n, false],
      [p2, 2n, 1n, false],
    ]);
    expect(cleared.timers.map((timer) => [timer.timerId, timer.state])).toEqual([
      [p1, "armed"],
      [p2, "armed"],
    ]);
    expect(cleared.actions.map((action) => action.state)).toEqual(["invalidated"]);
    expect(cleared.inbox.map((event) => [event.sourceId, event.epoch])).toEqual([[p1, 1n]]);
    expect(cleared.receipts).toEqual([receipt(k1, 2n, "member", { changedSources: [p1, p2] })]);

    // A removed source that is selected again comes back enabled, at the next binding number after
    // every binding the goal held, with an empty cursor.
    const k2 = randomUUID();
    expect(
      await send(ada, revise(goal, k2, 2n, { sourceSelections: [{ ref: p1, mode: "snapshot" }] })),
    ).toEqual({ code: "applied", revision: 3n, changedSources: [p1] });
    const again = await stored(goal);
    expect(again.goal).toMatchObject({ revision: 3n, generation: 3n, grantEpoch: 3n });
    expect(again.sources).toEqual([
      {
        goalId: goal,
        sourceId: p1,
        bindingRef: p1,
        routineId: null,
        epoch: 3n,
        mode: "snapshot",
        cursorVersion: 0n,
        cursorRef: null,
        enabled: true,
      },
      {
        goalId: goal,
        sourceId: p2,
        bindingRef: p2,
        routineId: null,
        epoch: 2n,
        mode: "append",
        cursorVersion: 1n,
        cursorRef: null,
        enabled: false,
      },
    ]);
    expect(again.timers.map((timer) => [timer.timerId, timer.state])).toEqual([
      [p1, "armed"],
      [p2, "armed"],
    ]);
    expect(again.receipts).toEqual([
      receipt(k1, 2n, "member", { changedSources: [p1, p2] }),
      receipt(k2, 3n, "member", { changedSources: [p1] }),
    ]);
  });

  it("leaves nothing behind when a selection cannot be bound, even if the caller commits", async () => {
    const p1 = ref("rev13-p1");
    const far = ref("rev13-far");
    await addConnection(p1);
    await addConnection(far, otherSpace, ada.userId);
    const goal = await addGoal("rev13");
    const rival = await addGoal("rev13-rival", bea);
    await addSource(goal, p1, { epoch: 1n, cursorVersion: 2n });
    await addTimer(goal, p1, "armed");
    await addBatch(goal, "b1");
    await addAction(goal, "b1", "a-pending", "pending");
    const watch = (
      await system.routine.create({
        data: {
          spaceId: space,
          botId,
          userId: ada.userId,
          name: "Watch the inbox",
          prompt: "Prompt of watch",
          crons: [],
        },
        select: { id: true },
      })
    ).id;
    await addSource(rival, watch, { bindingRef: p1, routineId: watch });
    const before = await stored(goal);
    const rivalBefore = await stored(rival);

    // A connection of another Space is not this goal's to read.
    const elsewhere = await attempt(
      ada,
      revise(goal, randomUUID(), 1n, {
        sourceSelections: [{ ref: far, mode: "append" }],
        schedule: null,
      }),
    );
    expect(elsewhere).toBeInstanceOf(IsolationError);
    expect(await stored(goal)).toEqual(before);

    // A routine another goal's source holds is refused as a conflict.
    const taken = await attempt(
      ada,
      revise(goal, randomUUID(), 1n, {
        sourceSelections: [
          { ref: p1, mode: "append" },
          { ref: watch, mode: "delta", connection: p1 },
        ],
      }),
    );
    expect(taken).toBeInstanceOf(GoalSourceConflictError);
    expect(await stored(goal)).toEqual(before);
    expect(await stored(rival)).toEqual(rivalBefore);
  });
});
