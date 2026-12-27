import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import type { Prisma, PrismaClient } from "../database/client.js";
import { createDb } from "../database/client.js";
import { isForeignKeyViolation, isUniqueViolation } from "../database/prisma-errors.js";
import {
  asSystem,
  drainUnscopedDatabaseAccess,
  ROW_SECURITY_MODELS,
  runAsSystem,
  runAsTenant,
} from "../database/row-security.js";

// Needs DATABASE_URL as the runtime login and DATABASE_MIGRATION_URL as the table owner,
// as `pnpm test:integration` provides after `pnpm db:migrate`.
const runtimeUrl = process.env.DATABASE_URL;
const migrationUrl = process.env.DATABASE_MIGRATION_URL;
const describePostgres =
  process.env.VERIFY_DATABASE && runtimeUrl && migrationUrl && runtimeUrl !== migrationUrl
    ? describe
    : describe.skip;

type Chat = { spaceId: string; botId: string; threadId: string; userId: string };
type Member = { userId: string; membershipId: string; threadId: string };

type ActionInput = {
  goalId: string;
  actionId: string;
  batchId: string;
  effectId?: string | null;
  requestHash?: string;
  intentRef?: string | null;
  grantEpoch?: bigint;
  connectionVersion?: bigint;
  expiresAt?: Date;
  waitMessageId?: string | null;
  state?: string;
  attempt?: bigint;
  receiptRef?: string | null;
};

type StoredAction = {
  actionId: string;
  batchId: string;
  effectId: string | null;
  requestHash: string;
  intentRef: string | null;
  grantEpoch: bigint;
  connectionVersion: bigint;
  expiresAt: Date;
  waitMessageId: string | null;
  state: string;
  attempt: bigint;
  receiptRef: string | null;
};

const EXPIRES = new Date("2026-01-15T12:00:00.000Z");
const INSERT_ACTION = `INSERT INTO "goal_actions"
  ("goalId", "actionId", "batchId", "effectId", "requestHash", "intentRef", "grantEpoch",
   "connectionVersion", "expiresAt", "waitMessageId", "state", "attempt", "receiptRef")
  VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13)`;

describePostgres("goal actions (PostgreSQL)", () => {
  const suffix = randomUUID();
  const organization = `goal-action-org-${suffix}`;
  const space = `goal-action-space-${suffix}`;
  const otherSpace = `goal-action-other-${suffix}`;
  const reason = "goal action test";
  let runtime: ReturnType<typeof createDb>;
  let owner: ReturnType<typeof createDb>;
  let prisma: PrismaClient;
  let system: PrismaClient;
  let ada: Member;
  let bea: Member;
  let awayMember: Member;
  let homeBotId = "";
  let awayBotId = "";
  let home: Chat;
  let beaChat: Chat;
  let away: Chat;
  const userIds: string[] = [];
  const tasks = new Map<string, string>();
  const goal = (name: string) => `goal-action-${name}-${suffix}`;
  const run = (name: string) => `goal-action-run-${name}-${suffix}`;
  const effect = (name: string) => `goal-action-effect-${name}-${suffix}`;
  const card = (goalId: string, name: string) => `${goalId}-msg-${name}`;

  const as = (member: Member) => ({ spaceId: space, userId: member.userId });
  const goalFor = (member: Member, id: string, chat: Chat) => ({
    id,
    spaceId: chat.spaceId,
    ownerId: member.userId,
    membershipId: member.membershipId,
    botId: chat.botId,
    threadId: chat.threadId,
    creationKey: `k-${id}`,
    creationHash: `hash-${id}`,
    instructionRef: `instruction-${id}`,
    policyRef: `policy-${id}`,
  });
  // One frozen action of a batch; a pending one waits on its own card by default.
  const action = (
    goalId: string,
    actionId: string,
    batchId: string,
    extra: Partial<ActionInput> = {},
  ): ActionInput => ({
    goalId,
    actionId,
    batchId,
    effectId: null,
    requestHash: `hash-${actionId}`,
    intentRef: `preview-${actionId}`,
    grantEpoch: 1n,
    connectionVersion: 3n,
    expiresAt: EXPIRES,
    waitMessageId: card(goalId, actionId),
    state: "pending",
    attempt: 0n,
    receiptRef: null,
    ...extra,
  });
  const params = (a: ActionInput) => [
    a.goalId,
    a.actionId,
    a.batchId,
    a.effectId ?? null,
    a.requestHash ?? `hash-${a.actionId}`,
    a.intentRef === undefined ? `preview-${a.actionId}` : a.intentRef,
    (a.grantEpoch ?? 1n).toString(),
    (a.connectionVersion ?? 3n).toString(),
    a.expiresAt ?? EXPIRES,
    a.waitMessageId === undefined ? card(a.goalId, a.actionId) : a.waitMessageId,
    a.state ?? "pending",
    (a.attempt ?? 0n).toString(),
    a.receiptRef ?? null,
  ];

  const addMember = async (name: string): Promise<{ userId: string }> => {
    const userId = `goal-action-${name}-${suffix}`;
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
  const addMembership = async (
    user: { userId: string },
    chat: { spaceId: string; botId: string },
  ): Promise<Member> => {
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
  const addBot = async (spaceId: string, userId: string, name: string) =>
    (
      await system.bot.create({
        data: { spaceId, userId, name, color: "blue" },
        select: { id: true },
      })
    ).id;
  const addGoal = async (name: string, chat: Chat = home, member: Member = ada) => {
    const id = goal(name);
    await system.goal.create({ data: goalFor(member, id, chat) });
    return id;
  };
  // One task per thread, shared by the runs of that thread.
  const taskOf = async (chat: Chat) => {
    let taskId = tasks.get(chat.threadId);
    if (!taskId) {
      taskId = (
        await system.task.create({
          data: {
            spaceId: chat.spaceId,
            botId: chat.botId,
            threadId: chat.threadId,
            userId: chat.userId,
            prompt: `Task in ${chat.threadId}`,
            status: "queued",
          },
          select: { id: true },
        })
      ).id;
      tasks.set(chat.threadId, taskId);
    }
    return taskId;
  };
  const addRun = async (name: string, chat: Chat = home, id = run(name)) => {
    await system.run.create({
      data: {
        id,
        spaceId: chat.spaceId,
        botId: chat.botId,
        threadId: chat.threadId,
        taskId: await taskOf(chat),
        userId: chat.userId,
        status: "queued",
        trigger: "user",
      },
    });
    return id;
  };
  const addBatch = async (goalId: string, batchId: string, runId: string | null) => {
    await system.goalBatch.create({
      data: { goalId, batchId, runId, generation: 1n, state: "open" },
    });
    return batchId;
  };
  // A real recorded external effect of a run: the only kind an action may bind.
  const addEffect = async (name: string, runId: string, spaceId = space) => {
    const id = effect(name);
    await system.externalEffect.create({
      data: {
        id,
        spaceId,
        runId,
        kind: "send",
        idempotencyKey: `idem-${name}-${suffix}`,
        status: "pending",
        request: { destination: "room-a" },
      },
    });
    return id;
  };

  const selected = `"actionId", "batchId", "effectId", "requestHash", "intentRef", "grantEpoch",
    "connectionVersion", "expiresAt", "waitMessageId", "state", "attempt", "receiptRef"`;
  // The stored rows, read from the table owner's connection on a second pool.
  const stored = (goalId: string) =>
    runAsSystem(reason, () =>
      owner.prisma.$queryRawUnsafe<StoredAction[]>(
        `SELECT ${selected} FROM "goal_actions" WHERE "goalId" = $1 ORDER BY "actionId"`,
        goalId,
      ),
    );
  const storedCount = (goalId: string) =>
    runAsSystem(reason, () =>
      owner.prisma.$queryRawUnsafe<Array<{ count: number }>>(
        `SELECT count(*)::int AS count FROM "goal_actions" WHERE "goalId" = $1`,
        goalId,
      ),
    ).then((rows) => rows[0]!.count);
  const storedCountAll = () =>
    runAsSystem(reason, () =>
      owner.prisma.$queryRawUnsafe<Array<{ count: number }>>(
        `SELECT count(*)::int AS count FROM "goal_actions"`,
      ),
    ).then((rows) => rows[0]!.count);
  // What a member's card answer finds: every action whose card is this one.
  const byCard = (waitMessageId: string) =>
    runAsSystem(reason, () =>
      owner.prisma.$queryRawUnsafe<Array<{ goalId: string; actionId: string }>>(
        `SELECT "goalId", "actionId" FROM "goal_actions" WHERE "waitMessageId" = $1 ORDER BY "actionId"`,
        waitMessageId,
      ),
    );
  const byEffect = (effectId: string) =>
    runAsSystem(reason, () =>
      owner.prisma.$queryRawUnsafe<Array<{ goalId: string; actionId: string }>>(
        `SELECT "goalId", "actionId" FROM "goal_actions" WHERE "effectId" = $1 ORDER BY "actionId"`,
        effectId,
      ),
    );

  const insert = (a: ActionInput) => system.$executeRaw`INSERT INTO "goal_actions"
    ("goalId", "actionId", "batchId", "effectId", "requestHash", "intentRef", "grantEpoch",
     "connectionVersion", "expiresAt", "waitMessageId", "state", "attempt", "receiptRef")
    VALUES (${a.goalId}, ${a.actionId}, ${a.batchId}, ${a.effectId ?? null},
      ${a.requestHash ?? `hash-${a.actionId}`},
      ${a.intentRef === undefined ? `preview-${a.actionId}` : a.intentRef},
      ${a.grantEpoch ?? 1n}, ${a.connectionVersion ?? 3n}, ${a.expiresAt ?? EXPIRES},
      ${a.waitMessageId === undefined ? card(a.goalId, a.actionId) : a.waitMessageId},
      ${a.state ?? "pending"}, ${a.attempt ?? 0n}, ${a.receiptRef ?? null})`;
  const update = (
    goalId: string,
    actionId: string,
    set: { state?: string; attempt?: bigint; effectId?: string | null; receiptRef?: string | null },
  ) => {
    const sets: string[] = [];
    const values: unknown[] = [];
    if (set.state !== undefined) {
      sets.push(`"state" = $${values.length + 1}`);
      values.push(set.state);
    }
    if (set.attempt !== undefined) {
      sets.push(`"attempt" = $${values.length + 1}`);
      values.push(set.attempt);
    }
    if (set.effectId !== undefined) {
      sets.push(`"effectId" = $${values.length + 1}`);
      values.push(set.effectId);
    }
    if (set.receiptRef !== undefined) {
      sets.push(`"receiptRef" = $${values.length + 1}`);
      values.push(set.receiptRef);
    }
    values.push(goalId, actionId);
    return system.$executeRawUnsafe(
      `UPDATE "goal_actions" SET ${sets.join(", ")} WHERE "goalId" = $${values.length - 1} AND "actionId" = $${values.length}`,
      ...values,
    );
  };

  // A raw statement reports its refusal as a SQLSTATE under the driver error, with its words.
  const databaseCause = (error: unknown) => {
    const raw = error as {
      meta?: {
        driverAdapterError?: {
          cause?: {
            originalCode?: string;
            originalMessage?: string;
            constraint?: { index?: string };
          };
        };
      };
    };
    return raw.meta?.driverAdapterError?.cause;
  };
  const databaseWords = (error: unknown) =>
    `${(error as { message?: string }).message ?? ""} ${databaseCause(error)?.originalMessage ?? ""}`;
  const rawRefused = (code: string, pattern: RegExp) => (error: unknown) =>
    databaseCause(error)?.originalCode === code && pattern.test(databaseWords(error));
  const uniqueRefused = (index: string) => (error: unknown) =>
    databaseCause(error)?.originalCode === "23505" &&
    (databaseCause(error)?.constraint?.index === index || databaseWords(error).includes(index));
  // Two connections of the table owner, one transaction each, for the concurrent inserts.
  const barrierClient = () => runAsSystem(reason, () => owner.pool.connect());
  // Wait until PostgreSQL itself shows a session blocked on `holder`'s backend, and return the
  // blocked backend's pid: evidence of the interleaving from the server, not from elapsed time.
  const waitForBlockedOn = async (holder: number, what: string): Promise<number> => {
    const monitor = await barrierClient();
    try {
      return await vi.waitFor(
        async () => {
          const { rows } = await monitor.query<{ pid: number }>(
            `SELECT pid FROM pg_stat_activity
             WHERE datname = current_database() AND wait_event_type = 'Lock'
               AND pg_blocking_pids(pid) @> ARRAY[$1::int]`,
            [holder],
          );
          if (rows.length !== 1)
            throw new Error(`waiting for ${what} to block on backend ${holder}`);
          return rows[0]!.pid;
        },
        { interval: 50, timeout: 20_000 },
      );
    } finally {
      monitor.release();
    }
  };

  beforeAll(async () => {
    runtime = createDb(runtimeUrl!);
    owner = createDb(migrationUrl!);
    prisma = runtime.prisma;
    system = asSystem(prisma);
    await system.organization.create({
      data: { id: organization, name: "Goal actions", slug: organization, createdAt: new Date() },
    });
    await system.space.create({
      data: { id: space, organizationId: organization, name: "Goals" },
    });
    await system.space.create({
      data: { id: otherSpace, organizationId: organization, name: "Other" },
    });
    const adaUser = await addMember("ada");
    const beaUser = await addMember("bea");
    homeBotId = await addBot(space, adaUser.userId, "Planner");
    awayBotId = await addBot(otherSpace, adaUser.userId, "Planner away");
    ada = await addMembership(adaUser, { spaceId: space, botId: homeBotId });
    bea = await addMembership(beaUser, { spaceId: space, botId: homeBotId });
    awayMember = await addMembership(adaUser, { spaceId: otherSpace, botId: awayBotId });
    home = { spaceId: space, botId: homeBotId, threadId: ada.threadId, userId: ada.userId };
    beaChat = { spaceId: space, botId: homeBotId, threadId: bea.threadId, userId: bea.userId };
    away = {
      spaceId: otherSpace,
      botId: awayBotId,
      threadId: awayMember.threadId,
      userId: ada.userId,
    };
  });

  afterAll(async () => {
    if (!prisma) return;
    try {
      await system.goal.deleteMany({ where: { spaceId: { in: [space, otherSpace] } } });
      await system.organization.deleteMany({ where: { id: organization } });
      await system.user.deleteMany({ where: { id: { in: userIds } } });
    } finally {
      await runtime.prisma.$disconnect();
      await runtime.pool.end();
      await owner.prisma.$disconnect();
      await owner.pool.end();
    }
  });

  it("binds two actions of one batch to their own cards and finds each again by its card", async () => {
    const goalId = await addGoal("bind");
    const batchId = await addBatch(goalId, "b1", await addRun("bind"));
    await insert(action(goalId, "a1", batchId));
    await insert(action(goalId, "a2", batchId, { requestHash: "h2", intentRef: "f2" }));

    expect(await stored(goalId)).toEqual([
      {
        actionId: "a1",
        batchId,
        effectId: null,
        requestHash: "hash-a1",
        intentRef: "preview-a1",
        grantEpoch: 1n,
        connectionVersion: 3n,
        expiresAt: EXPIRES,
        waitMessageId: card(goalId, "a1"),
        state: "pending",
        attempt: 0n,
        receiptRef: null,
      },
      {
        actionId: "a2",
        batchId,
        effectId: null,
        requestHash: "h2",
        intentRef: "f2",
        grantEpoch: 1n,
        connectionVersion: 3n,
        expiresAt: EXPIRES,
        waitMessageId: card(goalId, "a2"),
        state: "pending",
        attempt: 0n,
        receiptRef: null,
      },
    ]);
    // Each card names exactly one action, and the other card names the other.
    expect(await byCard(card(goalId, "a1"))).toEqual([{ goalId, actionId: "a1" }]);
    expect(await byCard(card(goalId, "a2"))).toEqual([{ goalId, actionId: "a2" }]);
  });

  it("finds a1 by its card, allows no effect before sending and requires a receipt once confirmed", async () => {
    const goalId = await addGoal("receipt");
    const batchId = await addBatch(goalId, "b1", await addRun("receipt"));
    const effectId = await addEffect("receipt", run("receipt"));
    await insert(action(goalId, "a1", batchId));

    // Before it is sent an action names no effect.
    expect((await stored(goalId))[0]).toMatchObject({ actionId: "a1", effectId: null });
    expect(await byCard(card(goalId, "a1"))).toEqual([{ goalId, actionId: "a1" }]);
    expect(await byEffect(effectId)).toEqual([]);

    // Confirming without a receipt is refused; the action stays pending.
    await expect(update(goalId, "a1", { state: "confirmed" })).rejects.toSatisfy(
      rawRefused("23514", /goal_actions_confirmed_check/),
    );
    expect((await stored(goalId))[0]).toMatchObject({ state: "pending", receiptRef: null });

    // Sending names the effect; confirming keeps the receipt it was sent with.
    await update(goalId, "a1", { state: "sending", attempt: 1n, effectId });
    expect((await stored(goalId))[0]).toMatchObject({
      state: "sending",
      attempt: 1n,
      effectId,
      receiptRef: null,
    });
    expect(await byEffect(effectId)).toEqual([{ goalId, actionId: "a1" }]);
    await expect(update(goalId, "a1", { state: "confirmed" })).rejects.toSatisfy(
      rawRefused("23514", /goal_actions_confirmed_check/),
    );
    await update(goalId, "a1", { state: "confirmed", receiptRef: "receipt-1" });
    expect((await stored(goalId))[0]).toMatchObject({
      state: "confirmed",
      effectId,
      receiptRef: "receipt-1",
    });
  });

  it("refuses a pending action without its card or without its preview, and writes nothing", async () => {
    const goalId = await addGoal("pending");
    const batchId = await addBatch(goalId, "b1", await addRun("pending"));

    await expect(
      insert(action(goalId, "no-card", batchId, { waitMessageId: null })),
    ).rejects.toSatisfy(rawRefused("23514", /goal_actions_pending_check/));
    await expect(
      insert(action(goalId, "no-preview", batchId, { intentRef: null })),
    ).rejects.toSatisfy(rawRefused("23514", /goal_actions_pending_check/));
    await expect(
      system.$executeRaw`INSERT INTO "goal_actions" ("goalId", "actionId", "batchId", "intentRef",
        "grantEpoch", "connectionVersion", "expiresAt", "waitMessageId", "state")
        VALUES (${goalId}, 'no-hash', ${batchId}, 'preview-no-hash', 1, 3, ${EXPIRES}, ${card(goalId, "no-hash")}, 'pending')`,
    ).rejects.toSatisfy(rawRefused("23502", /"requestHash"/));
    expect(await storedCount(goalId)).toBe(0);

    // The card and the preview are required of a pending action only: a decided one keeps neither.
    await insert(
      action(goalId, "decided", batchId, { state: "denied", waitMessageId: null, intentRef: null }),
    );
    expect(await stored(goalId)).toEqual([
      expect.objectContaining({
        actionId: "decided",
        state: "denied",
        waitMessageId: null,
        intentRef: null,
      }),
    ]);
  });

  it("refuses blank text in place of a card, a preview, an input digest or a receipt", async () => {
    const goalId = await addGoal("blank");
    const batchId = await addBatch(goalId, "b1", await addRun("blank"));
    const cases: Array<[string, Partial<ActionInput>, RegExp]> = [
      ["card-empty", { waitMessageId: "" }, /goal_actions_waitMessageId_check/],
      ["card-spaces", { waitMessageId: "   " }, /goal_actions_waitMessageId_check/],
      ["preview-blank", { intentRef: " " }, /goal_actions_intentRef_check/],
      ["digest-empty", { requestHash: "" }, /goal_actions_request_hash_check/],
      [
        "receipt-spaces",
        { state: "confirmed", receiptRef: "  ", waitMessageId: null, intentRef: null },
        /goal_actions_receiptRef_check/,
      ],
      [
        "receipt-empty-decided",
        { state: "denied", receiptRef: "", waitMessageId: null, intentRef: null },
        /goal_actions_receiptRef_check/,
      ],
    ];
    for (const [name, fields, pattern] of cases) {
      await expect(insert(action(goalId, name, batchId, fields)), name).rejects.toSatisfy(
        rawRefused("23514", pattern),
      );
    }
    expect(await storedCount(goalId)).toBe(0);
  });

  it("rolls back both writes of a failed pair and keeps the original card matched to one action", async () => {
    const goalId = await addGoal("rollback");
    const batchId = await addBatch(goalId, "b1", await addRun("rollback"));
    const effectId = await addEffect("rollback", run("rollback"));
    // The original action holds card msg-original and effect-rollback.
    await insert(
      action(goalId, "original", batchId, {
        effectId,
        waitMessageId: card(goalId, "original"),
      }),
    );

    const client = await barrierClient();
    try {
      // Fault one: the pair writes a second action with no card at all. The refusal rolls back
      // the first write of the pair too, so the original card still names one action.
      await client.query("BEGIN");
      await client.query(INSERT_ACTION, params(action(goalId, "pair-one", batchId)));
      await expect(
        client.query(
          INSERT_ACTION,
          params(action(goalId, "pair-two", batchId, { waitMessageId: null })),
        ),
      ).rejects.toMatchObject({ code: "23514", constraint: "goal_actions_pending_check" });
      await client.query("ROLLBACK");

      // Fault two: the pair re-binds the effect another action already holds. Again both writes
      // roll back and the effect stays with its first action.
      await client.query("BEGIN");
      await client.query(
        INSERT_ACTION,
        params(action(goalId, "pair-three", batchId, { waitMessageId: card(goalId, "three") })),
      );
      await expect(
        client.query(INSERT_ACTION, params(action(goalId, "pair-four", batchId, { effectId }))),
      ).rejects.toMatchObject({ code: "23505", constraint: "goal_actions_effectId_key" });
      await client.query("ROLLBACK");
    } finally {
      client.release(true);
    }

    expect(await stored(goalId)).toEqual([
      expect.objectContaining({ actionId: "original", effectId }),
    ]);
    expect(await byCard(card(goalId, "original"))).toEqual([{ goalId, actionId: "original" }]);
    expect(await byEffect(effectId)).toEqual([{ goalId, actionId: "original" }]);
  });

  it("refuses an effect of another goal, of another run of the same chat, or of no run at all", async () => {
    const goalId = await addGoal("mismatch");
    const otherGoal = await addGoal("mismatch-other");
    const otherMemberGoal = await addGoal("mismatch-bea", beaChat, bea);
    const firstRun = await addRun("mismatch-first");
    const batchId = await addBatch(goalId, "b1", firstRun);
    const otherRun = await addRun("mismatch-other");
    const otherBatch = await addBatch(otherGoal, "b1", otherRun);
    const beaRun = await addRun("mismatch-bea", beaChat);
    const beaBatch = await addBatch(otherMemberGoal, "b1", beaRun);
    const ownEffect = await addEffect("mismatch-own", firstRun);
    const otherEffect = await addEffect("mismatch-other", otherRun);
    const beaEffect = await addEffect("mismatch-bea", beaRun);
    // A second run of the same chat, never named by this goal's batch.
    const looseRun = await addRun("mismatch-loose");
    const looseEffect = await addEffect("mismatch-loose", looseRun);
    const unboundGoal = await addGoal("mismatch-unbound");
    const unboundBatch = await addBatch(unboundGoal, "b1", null);

    // An effect of another goal's run is refused, in the trigger's own words, and writes nothing.
    await expect(
      insert(action(goalId, "cross-goal", batchId, { effectId: otherEffect })),
    ).rejects.toSatisfy(rawRefused("23503", /own batch's run/));
    await expect(
      insert(action(goalId, "cross-member", batchId, { effectId: beaEffect })),
    ).rejects.toSatisfy(rawRefused("23503", /own batch's run/));
    await expect(
      insert(action(otherGoal, "cross-back", otherBatch, { effectId: ownEffect })),
    ).rejects.toSatisfy(rawRefused("23503", /own batch's run/));
    await expect(
      insert(action(otherMemberGoal, "cross-own", beaBatch, { effectId: ownEffect })),
    ).rejects.toSatisfy(rawRefused("23503", /own batch's run/));
    // A run of the same goal's chat that the batch does not name is refused just as well.
    await expect(
      insert(action(goalId, "other-run", batchId, { effectId: looseEffect })),
    ).rejects.toSatisfy(rawRefused("23503", /own batch's run/));
    // A batch with no run has no effect of its own to bind.
    await expect(
      insert(action(unboundGoal, "no-run", unboundBatch, { effectId: ownEffect })),
    ).rejects.toSatisfy(rawRefused("23503", /own batch's run/));
    // An effect id that exists nowhere is refused too.
    await expect(
      insert(action(goalId, "missing", batchId, { effectId: "no-such-effect" })),
    ).rejects.toSatisfy(rawRefused("23503", /own batch's run/));
    // A batch that is not the goal's own is refused by the trigger when an effect is named, and
    // by the composite key alone when none is.
    await expect(
      insert(action(goalId, "other-batch", "no-such-batch", { effectId: ownEffect })),
    ).rejects.toSatisfy(rawRefused("23503", /needs a batch of its own goal/));
    await expect(insert(action(goalId, "foreign-batch", "no-such-batch"))).rejects.toSatisfy(
      rawRefused("23503", /goal_actions_goalId_batchId_fkey/),
    );
    expect(await storedCount(goalId)).toBe(0);
    expect(await storedCount(otherGoal)).toBe(0);
    expect(await storedCount(otherMemberGoal)).toBe(0);
    expect(await storedCount(unboundGoal)).toBe(0);

    // The effect of the batch's own run binds, and reads back through a second connection.
    await insert(action(goalId, "own", batchId, { effectId: ownEffect }));
    expect(await stored(goalId)).toEqual([
      expect.objectContaining({ actionId: "own", effectId: ownEffect }),
    ]);
    expect(await byEffect(ownEffect)).toEqual([{ goalId, actionId: "own" }]);
  });

  it("refuses through UPDATE to bind an effect of another goal, of another run, or none at all", async () => {
    const goalId = await addGoal("rebind");
    const otherGoal = await addGoal("rebind-other");
    const firstRun = await addRun("rebind-first");
    const batchId = await addBatch(goalId, "b1", firstRun);
    const otherRun = await addRun("rebind-other");
    await addBatch(otherGoal, "b1", otherRun);
    const otherEffect = await addEffect("rebind-other", otherRun);
    const looseRun = await addRun("rebind-loose");
    const looseEffect = await addEffect("rebind-loose", looseRun);
    await insert(action(goalId, "rebind", batchId));
    const before = await stored(goalId);
    expect(before).toEqual([
      expect.objectContaining({ actionId: "rebind", effectId: null, state: "pending" }),
    ]);
    const bind = (effectId: string) =>
      system.$executeRaw`UPDATE "goal_actions" SET "effectId" = ${effectId}
        WHERE "goalId" = ${goalId} AND "actionId" = 'rebind'`;

    // An effect of another goal's run, an effect of another run of the same chat, and an id that
    // exists nowhere are each refused by the run trigger when the bind comes in through UPDATE.
    for (const effectId of [otherEffect, looseEffect, "no-such-effect"]) {
      await expect(bind(effectId)).rejects.toSatisfy(
        rawRefused("23503", /may bind only an effect of its own batch's run/),
      );
      expect(await stored(goalId)).toEqual(before);
      expect(await byEffect(effectId)).toEqual([]);
    }
  });

  it("refuses binding one effect to a second action and replaying an action id with other content", async () => {
    const goalId = await addGoal("replay");
    const batchId = await addBatch(goalId, "b1", await addRun("replay"));
    const effectId = await addEffect("replay", run("replay"));
    await insert(action(goalId, "a1", batchId, { effectId }));

    // The same external effect cannot be bound by a second action.
    await expect(insert(action(goalId, "a2", batchId, { effectId }))).rejects.toSatisfy(
      uniqueRefused("goal_actions_effectId_key"),
    );
    expect(await byEffect(effectId)).toEqual([{ goalId, actionId: "a1" }]);

    // Replaying the action id is refused on the key, with other content or with the same.
    await expect(
      insert(
        action(goalId, "a1", batchId, {
          requestHash: "replaced",
          waitMessageId: card(goalId, "again"),
        }),
      ),
    ).rejects.toSatisfy(uniqueRefused("goal_actions_pkey"));
    expect((await stored(goalId)).map((row) => row.actionId)).toEqual(["a1"]);
    expect(await stored(goalId)).toEqual([
      expect.objectContaining({
        actionId: "a1",
        requestHash: "hash-a1",
        waitMessageId: card(goalId, "a1"),
      }),
    ]);

    // An upsert that tries to replace the frozen content under the same action id is refused by
    // the freeze trigger, and leaves the action as written.
    await expect(
      system.$executeRaw`INSERT INTO "goal_actions"
        ("goalId", "actionId", "batchId", "effectId", "requestHash", "intentRef", "grantEpoch",
         "connectionVersion", "expiresAt", "waitMessageId", "state", "attempt", "receiptRef")
        VALUES (${goalId}, ${"a1"}, ${batchId}, ${null}, ${"swapped"}, ${"swapped"}, 2, 9,
          ${EXPIRES}, ${card(goalId, "swapped")}, ${"pending"}, 0, ${null})
        ON CONFLICT ("goalId", "actionId") DO UPDATE SET
          "requestHash" = EXCLUDED."requestHash", "intentRef" = EXCLUDED."intentRef"`,
    ).rejects.toSatisfy(rawRefused("P0001", /keeps the binding it was written with/));
    expect(await stored(goalId)).toEqual([
      expect.objectContaining({ actionId: "a1", requestHash: "hash-a1", intentRef: "preview-a1" }),
    ]);

    // A card names one action across the whole table: another goal's action cannot take it.
    const otherGoal = await addGoal("replay-other");
    const otherBatch = await addBatch(otherGoal, "b1", await addRun("replay-other"));
    await expect(
      insert(action(otherGoal, "a9", otherBatch, { waitMessageId: card(goalId, "a1") })),
    ).rejects.toSatisfy(uniqueRefused("goal_actions_waitMessageId_key"));
    expect(await byCard(card(goalId, "a1"))).toEqual([{ goalId, actionId: "a1" }]);
  });

  it("freezes the binding once written and lets only the outcome change", async () => {
    const goalId = await addGoal("frozen");
    const otherGoal = await addGoal("frozen-other");
    const firstRun = await addRun("frozen-first");
    const batchId = await addBatch(goalId, "b1", firstRun);
    // A batch of another goal under the same batchId: the composite key alone would let the
    // action move there.
    await addBatch(otherGoal, "b1", await addRun("frozen-other"));
    const firstEffect = await addEffect("frozen-first", firstRun);
    const secondEffect = await addEffect("frozen-second", firstRun);
    const thirdEffect = await addEffect("frozen-third", firstRun);
    await insert(action(goalId, "a1", batchId, { effectId: firstEffect }));

    const changes: Array<[string, string, unknown]> = [
      ["requestHash", "requestHash", "other-hash"],
      ["intentRef", "intentRef", "other-preview"],
      ["waitMessageId", "waitMessageId", card(goalId, "someone-else")],
      ["grantEpoch", "grantEpoch", 2],
      ["connectionVersion", "connectionVersion", 4],
      ["expiresAt", "expiresAt", new Date("2026-02-01T00:00:00.000Z")],
      ["batchId", "batchId", "another-batch"],
      ["actionId", "actionId", "another-action"],
      ["goalId", "goalId", otherGoal],
    ];
    for (const [name, column, value] of changes) {
      await expect(
        system.$executeRawUnsafe(
          `UPDATE "goal_actions" SET "${column}" = $1 WHERE "goalId" = $2 AND "actionId" = 'a1'`,
          value,
          goalId,
        ),
        name,
      ).rejects.toSatisfy(rawRefused("P0001", /keeps the binding it was written with/));
    }
    expect(await stored(goalId)).toEqual([
      expect.objectContaining({ actionId: "a1", effectId: firstEffect }),
    ]);
    expect(await stored(otherGoal)).toEqual([]);
    expect(await byEffect(firstEffect)).toEqual([{ goalId, actionId: "a1" }]);
    // The effect named cannot be swapped for another of the same run.
    await expect(
      system.$executeRaw`UPDATE "goal_actions" SET "effectId" = ${secondEffect} WHERE "goalId" = ${goalId} AND "actionId" = 'a1'`,
    ).rejects.toSatisfy(rawRefused("P0001", /keeps the binding it was written with/));
    expect(await byEffect(firstEffect)).toEqual([{ goalId, actionId: "a1" }]);
    expect(await byEffect(secondEffect)).toEqual([]);
    // Nor is the reference dropped while the effect exists: it clears only when the effect goes.
    await expect(
      system.$executeRaw`UPDATE "goal_actions" SET "effectId" = NULL WHERE "goalId" = ${goalId} AND "actionId" = 'a1'`,
    ).rejects.toSatisfy(rawRefused("P0001", /keeps the binding it was written with/));
    expect(await byEffect(firstEffect)).toEqual([{ goalId, actionId: "a1" }]);

    // What may change is how it ends: state, attempt, receipt; an unsent action takes its first effect.
    await insert(action(goalId, "a2", batchId));
    await update(goalId, "a2", {
      state: "sending",
      attempt: 2n,
      effectId: secondEffect,
      receiptRef: "receipt-2",
    });
    expect((await stored(goalId)).find((row) => row.actionId === "a2")).toMatchObject({
      state: "sending",
      attempt: 2n,
      effectId: secondEffect,
      receiptRef: "receipt-2",
    });

    // When the effect goes, only the reference is cleared; the binding and the receipt stay.
    await system.externalEffect.delete({ where: { id: firstEffect } });
    expect((await stored(goalId)).find((row) => row.actionId === "a1")).toMatchObject({
      effectId: null,
      requestHash: "hash-a1",
      intentRef: "preview-a1",
      waitMessageId: card(goalId, "a1"),
    });
    // The effect gone, a reference may be written again: the table keeps no history of one it no
    // longer holds.
    await update(goalId, "a1", { effectId: thirdEffect });
    expect(await byEffect(thirdEffect)).toEqual([{ goalId, actionId: "a1" }]);
  });

  it("freezes a binding that holds a null as firmly as one that does not", async () => {
    const goalId = await addGoal("frozen-null");
    const runId = await addRun("frozen-null");
    const batchId = await addBatch(goalId, "b1", runId);
    await insert(
      action(goalId, "decided", batchId, { state: "denied", waitMessageId: null, intentRef: null }),
    );
    // A card and a preview it never had cannot be given to it later, nor can its input change.
    for (const [name, column, value] of [
      ["waitMessageId", "waitMessageId", card(goalId, "late-card")],
      ["intentRef", "intentRef", "late-preview"],
      ["requestHash", "requestHash", "rewritten"],
    ] as const) {
      await expect(
        system.$executeRawUnsafe(
          `UPDATE "goal_actions" SET "${column}" = $1 WHERE "goalId" = $2 AND "actionId" = 'decided'`,
          value,
          goalId,
        ),
        name,
      ).rejects.toSatisfy(rawRefused("P0001", /keeps the binding it was written with/));
    }
    // Its outcome is still its own to change.
    const effectId = await addEffect("frozen-null", runId);
    await update(goalId, "decided", { state: "sending", effectId });
    await update(goalId, "decided", { state: "confirmed", receiptRef: "receipt-decided" });
    expect(await stored(goalId)).toEqual([
      expect.objectContaining({
        state: "confirmed",
        requestHash: "hash-decided",
        intentRef: null,
        waitMessageId: null,
        effectId,
        receiptRef: "receipt-decided",
      }),
    ]);
  });

  it("holds the state to its nine values, needs every required column and keeps a 64-bit epoch", async () => {
    const goalId = await addGoal("values");
    const batchId = await addBatch(goalId, "b1", await addRun("values"));
    await expect(
      insert(action(goalId, "bad-state", batchId, { state: "paused" })),
    ).rejects.toSatisfy(rawRefused("23514", /goal_actions_state_check/));
    await expect(
      insert(action(goalId, "bad-attempt", batchId, { attempt: -1n })),
    ).rejects.toSatisfy(rawRefused("23514", /goal_actions_attempt_check/));
    await expect(
      system.$executeRaw`INSERT INTO "goal_actions" ("goalId", "actionId", "batchId", "requestHash",
        "grantEpoch", "connectionVersion", "expiresAt") VALUES (${goalId}, 'no-state', ${batchId}, 'h', 1, 3, ${EXPIRES})`,
    ).rejects.toSatisfy(rawRefused("23502", /"state"/));

    for (const state of [
      "approved",
      "denied",
      "expired",
      "invalidated",
      "sending",
      "confirmed",
      "uncertain",
      "failed",
    ]) {
      await insert(
        action(goalId, `state-${state}`, batchId, {
          state,
          waitMessageId: null,
          intentRef: null,
          receiptRef: state === "confirmed" ? `receipt-${state}` : null,
          grantEpoch: 2n ** 40n,
          connectionVersion: 2n ** 40n + 1n,
        }),
      );
    }
    const rows = await stored(goalId);
    expect(rows.map((row) => row.state).sort()).toEqual(
      [
        "approved",
        "confirmed",
        "denied",
        "expired",
        "failed",
        "invalidated",
        "sending",
        "uncertain",
      ].sort(),
    );
    expect(
      rows.every((row) => row.grantEpoch === 2n ** 40n && row.connectionVersion === 2n ** 40n + 1n),
    ).toBe(true);
    expect(rows.every((row) => row.attempt === 0n)).toBe(true);

    // Written without an attempt count, an action starts at zero.
    await system.$executeRaw`INSERT INTO "goal_actions" ("goalId", "actionId", "batchId", "requestHash",
      "intentRef", "grantEpoch", "connectionVersion", "expiresAt", "waitMessageId", "state")
      VALUES (${goalId}, 'no-attempt', ${batchId}, 'h', 'preview-no-attempt', 1, 3, ${EXPIRES},
        ${card(goalId, "no-attempt")}, 'pending')`;
    expect((await stored(goalId)).find((row) => row.actionId === "no-attempt")).toMatchObject({
      attempt: 0n,
    });
  });

  it("lets only one of two simultaneous binds of an effect commit, refusing the other on the key", async () => {
    const goalId = await addGoal("race-effect");
    const batchId = await addBatch(goalId, "b1", await addRun("race-effect"));
    const effectId = await addEffect("race-effect", run("race-effect"));
    const a = await barrierClient();
    const b = await barrierClient();
    let aOpen = false;
    let bBusy = false;
    try {
      const aPid = (await a.query<{ pid: number }>("SELECT pg_backend_pid() AS pid")).rows[0]!.pid;
      await a.query("BEGIN");
      aOpen = true;
      await a.query(INSERT_ACTION, params(action(goalId, "first", batchId, { effectId })));
      const bPid = (await b.query<{ pid: number }>("SELECT pg_backend_pid() AS pid")).rows[0]!.pid;
      await b.query("BEGIN");
      const started = b
        .query(INSERT_ACTION, params(action(goalId, "second", batchId, { effectId })))
        .then(
          () => ({ ok: true as const }),
          (error: unknown) => ({ ok: false as const, error }),
        );
      bBusy = true;
      const blockedPid = await waitForBlockedOn(aPid, `the second bind of the effect (${bPid})`);
      expect(blockedPid).toBe(bPid);
      await a.query("COMMIT");
      aOpen = false;
      const result = await started;
      bBusy = false;
      await b.query("ROLLBACK").catch(() => undefined);
      const error = result.ok
        ? undefined
        : (result.error as { code?: string; constraint?: string });
      expect(result.ok).toBe(false);
      expect(error?.code).toBe("23505");
      expect(error?.constraint).toBe("goal_actions_effectId_key");
    } finally {
      if (aOpen) await a.query("ROLLBACK").catch(() => undefined);
      a.release();
      if (bBusy) b.release(true);
      else b.release();
    }
    expect(await stored(goalId)).toEqual([
      expect.objectContaining({ actionId: "first", effectId }),
    ]);
    expect(await byEffect(effectId)).toEqual([{ goalId, actionId: "first" }]);
  });

  it("waits out a writer of the batch's run or of the effect's run, then judges the committed run", async () => {
    // Each writer holds its change open while a bind names an effect of the run being replaced.
    // The bind has to wait for the writer and then judge the run it committed; the server shows
    // the bind blocked on the writer's backend.
    const bindWhile = async (
      name: string,
      change: (
        writer: Awaited<ReturnType<typeof barrierClient>>,
        ids: { goalId: string; batchId: string; effectId: string; secondRun: string },
      ) => Promise<unknown>,
    ) => {
      const goalId = await addGoal(`lock-${name}`);
      const firstRun = await addRun(`lock-${name}-first`);
      const secondRun = await addRun(`lock-${name}-second`);
      const batchId = await addBatch(goalId, "b1", firstRun);
      const effectId = await addEffect(`lock-${name}`, firstRun);
      const writer = await barrierClient();
      const binder = await barrierClient();
      let writerOpen = false;
      let binderBusy = false;
      try {
        const writerPid = (await writer.query<{ pid: number }>("SELECT pg_backend_pid() AS pid"))
          .rows[0]!.pid;
        await writer.query("BEGIN");
        writerOpen = true;
        await change(writer, { goalId, batchId, effectId, secondRun });
        const binderPid = (await binder.query<{ pid: number }>("SELECT pg_backend_pid() AS pid"))
          .rows[0]!.pid;
        await binder.query("BEGIN");
        const started = binder
          .query(INSERT_ACTION, params(action(goalId, "late", batchId, { effectId })))
          .then(
            () => ({ ok: true as const }),
            (error: unknown) => ({ ok: false as const, error }),
          );
        binderBusy = true;
        const blockedPid = await waitForBlockedOn(
          writerPid,
          `the bind of an effect while ${name} changes (${binderPid})`,
        );
        expect(blockedPid).toBe(binderPid);
        await writer.query("COMMIT");
        writerOpen = false;
        const result = await started;
        binderBusy = false;
        await binder.query("ROLLBACK").catch(() => undefined);
        const error = result.ok ? undefined : (result.error as { code?: string; message?: string });
        expect(result.ok).toBe(false);
        expect(error?.code).toBe("23503");
        expect(error?.message).toMatch(/own batch's run/);
        expect(await storedCount(goalId)).toBe(0);
      } finally {
        if (writerOpen) await writer.query("ROLLBACK").catch(() => undefined);
        writer.release();
        if (binderBusy) binder.release(true);
        else binder.release();
      }
    };

    await bindWhile("batch-run", (writer, { goalId, batchId, secondRun }) =>
      writer.query(
        `UPDATE "goal_batches" SET "runId" = $1 WHERE "goalId" = $2 AND "batchId" = $3`,
        [secondRun, goalId, batchId],
      ),
    );
    await bindWhile("effect-run", (writer, { effectId, secondRun }) =>
      writer.query(`UPDATE "external_effects" SET "runId" = $1 WHERE "id" = $2`, [
        secondRun,
        effectId,
      ]),
    );
  });

  it("lets a member read the actions of her own goals only, and writes none from the request role", async () => {
    const ownGoal = await addGoal("rls-own");
    const mateGoal = await addGoal("rls-mate", beaChat, bea);
    const awayGoal = await addGoal("rls-away", away, awayMember);
    const ownRun = await addRun("rls-own");
    const mateRun = await addRun("rls-mate", beaChat);
    await addBatch(ownGoal, "b1", ownRun);
    await addBatch(mateGoal, "b1", mateRun);
    await addBatch(awayGoal, "b1", null);
    await insert(action(ownGoal, "own", "b1"));
    await insert(action(mateGoal, "mate", "b1"));
    await insert(action(awayGoal, "away", "b1"));

    const visible = (tenant: { spaceId: string; userId: string }, goalId: string) =>
      runAsTenant(tenant, () =>
        prisma.$queryRawUnsafe<Array<{ actionId: string; state: string }>>(
          `SELECT "actionId", "state" FROM "goal_actions" WHERE "goalId" = $1 ORDER BY "actionId"`,
          goalId,
        ),
      );
    expect(await visible(as(ada), ownGoal)).toEqual([{ actionId: "own", state: "pending" }]);
    expect(await visible(as(bea), ownGoal)).toEqual([]);
    expect(await visible(as(bea), mateGoal)).toEqual([{ actionId: "mate", state: "pending" }]);
    // The same member in another Space of hers is another tenant to these actions.
    const elsewhere = { spaceId: otherSpace, userId: ada.userId };
    expect(await visible(elsewhere, awayGoal)).toEqual([{ actionId: "away", state: "pending" }]);
    expect(await visible(elsewhere, ownGoal)).toEqual([]);
    // A system context on the same login reads any goal's actions.
    expect(
      await runAsSystem(reason, () =>
        prisma.$queryRawUnsafe<Array<{ count: number }>>(
          `SELECT count(*)::int AS count FROM "goal_actions" WHERE "goalId" = $1`,
          ownGoal,
        ),
      ),
    ).toEqual([{ count: 1 }]);

    // The request role has no policy for a write: updates and deletes reach no row, and an
    // insert is refused by the row policy even with RETURNING absent.
    expect(
      await runAsTenant(
        as(ada),
        () =>
          prisma.$executeRaw`UPDATE "goal_actions" SET "state" = 'denied' WHERE "goalId" = ${ownGoal}`,
      ),
    ).toBe(0);
    expect(await runAsTenant(as(ada), () => prisma.$executeRaw`DELETE FROM "goal_actions"`)).toBe(
      0,
    );
    await expect(
      runAsTenant(
        as(ada),
        () => prisma.$executeRaw`INSERT INTO "goal_actions" ("goalId", "actionId", "batchId",
          "requestHash", "intentRef", "grantEpoch", "connectionVersion", "expiresAt", "waitMessageId", "state")
          VALUES (${ownGoal}, 'raw-tenant', 'b1', 'h', 'f', 1, 3, ${EXPIRES}, 'msg', 'pending')`,
      ),
    ).rejects.toThrow(/row-level security/);
    expect(await stored(ownGoal)).toEqual([
      expect.objectContaining({ actionId: "own", state: "pending" }),
    ]);

    // The ordinary role holds the four row commands and nothing that skips row policies.
    const [privileges] = await prisma.$queryRaw<Record<string, boolean>[]>`
      SELECT has_table_privilege(current_user, 'goal_actions', 'SELECT') AS "select",
             has_table_privilege(current_user, 'goal_actions', 'INSERT') AS "insert",
             has_table_privilege(current_user, 'goal_actions', 'UPDATE') AS "update",
             has_table_privilege(current_user, 'goal_actions', 'DELETE') AS "delete",
             has_table_privilege(current_user, 'goal_actions', 'TRUNCATE') AS "truncate",
             has_table_privilege(current_user, 'goal_actions', 'REFERENCES') AS "references",
             has_table_privilege(current_user, 'goal_actions', 'TRIGGER') AS "trigger"`;
    expect(privileges).toEqual({
      select: true,
      insert: true,
      update: true,
      delete: true,
      truncate: false,
      references: false,
      trigger: false,
    });

    // Without a context the same login sees nothing.
    expect(
      await prisma.$queryRawUnsafe<Array<{ count: number }>>(
        `SELECT count(*)::int AS count FROM "goal_actions"`,
      ),
    ).toEqual([{ count: 0 }]);
  });

  it("ignores a bypass that a tenant session turns on itself, without the key", async () => {
    const beaGoal = await addGoal("bypass-bea", beaChat, bea);
    await addBatch(beaGoal, "b1", await addRun("bypass-bea", beaChat));
    await insert(action(beaGoal, "first", "b1"));
    // What the tenant sees without any bypass flag, and what the owner sees: the flag with no key
    // must leave the tenant at exactly her own view.
    const tenantVisible = await runAsTenant(as(ada), () =>
      prisma.$queryRawUnsafe<Array<{ count: number }>>(
        `SELECT count(*)::int AS count FROM "goal_actions"`,
      ),
    ).then((rows) => rows[0]!.count);
    const total = await storedCountAll();
    expect(total).toBeGreaterThan(tenantVisible);
    const client = await runtime.pool.connect();
    try {
      for (const keyGuess of ["", "guess"]) {
        await client.query(
          "SELECT set_config('app.space_id', $1, false), set_config('app.user_id', $2, false), set_config('app.rls_bypass', 'on', false), set_config('app.rls_bypass_key', $3, false)",
          [space, ada.userId, keyGuess],
        );
        const visible = await client.query<{ count: number }>(
          `SELECT count(*)::int AS count FROM "goal_actions"`,
        );
        expect(visible.rows[0]!.count, keyGuess).toBe(tenantVisible);
        await expect(
          client.query(INSERT_ACTION, params(action(beaGoal, `bypass-${keyGuess}`, "b1"))),
          keyGuess,
        ).rejects.toThrow(/row-level security/);
      }
    } finally {
      client.release(true);
    }
  });

  it("takes its actions with its goal or its batch and clears the effect when the run goes", async () => {
    const goalId = await addGoal("cascade");
    const runId = await addRun("cascade");
    const batchId = await addBatch(goalId, "b1", runId);
    const effectId = await addEffect("cascade", runId);
    await insert(action(goalId, "a1", batchId, { effectId }));

    // The run going leaves the batch without it, the effect is gone and the action keeps its
    // binding with no effect to name.
    await system.run.delete({ where: { id: runId } });
    expect(await stored(goalId)).toEqual([
      expect.objectContaining({ actionId: "a1", effectId: null }),
    ]);
    expect((await stored(goalId))[0]).toMatchObject({
      requestHash: "hash-a1",
      waitMessageId: card(goalId, "a1"),
    });

    // The batch going takes its actions.
    await system.goalBatch.delete({ where: { goalId_batchId: { goalId, batchId } } });
    expect(await storedCount(goalId)).toBe(0);

    // So does the goal.
    const secondBatch = await addBatch(goalId, "b2", await addRun("cascade-second"));
    await insert(action(goalId, "a2", secondBatch));
    await system.goal.delete({ where: { id: goalId } });
    expect(await storedCount(goalId)).toBe(0);
  });

  it("holds its keys, indexes and policies, and registers the action triggers", async () => {
    const indexes = await owner.prisma.$queryRaw<Array<{ indexname: string; indexdef: string }>>`
      SELECT indexname, indexdef FROM pg_indexes
      WHERE schemaname = 'public' AND tablename = 'goal_actions' ORDER BY indexname`;
    expect(indexes.map((index) => index.indexname)).toEqual([
      "goal_actions_effectId_key",
      "goal_actions_pending_expiry_idx",
      "goal_actions_pkey",
      "goal_actions_waitMessageId_key",
    ]);
    const defs = Object.fromEntries(indexes.map((index) => [index.indexname, index.indexdef]));
    expect(defs.goal_actions_pkey).toMatch(
      /^CREATE UNIQUE INDEX .* ON public\.goal_actions USING btree \("goalId", "actionId"\)$/,
    );
    expect(defs.goal_actions_effectId_key).toMatch(
      /^CREATE UNIQUE INDEX .* ON public\.goal_actions USING btree \("effectId"\)$/,
    );
    expect(defs.goal_actions_waitMessageId_key).toMatch(
      /^CREATE UNIQUE INDEX .* ON public\.goal_actions USING btree \("waitMessageId"\)$/,
    );
    expect(defs.goal_actions_pending_expiry_idx).toMatch(
      /^CREATE INDEX .* ON public\.goal_actions USING btree \("expiresAt"\) WHERE \(state = 'pending'::text\)$/,
    );

    const keys = await owner.prisma.$queryRaw<Array<{ conname: string; def: string }>>`
      SELECT conname, pg_get_constraintdef(oid) AS def FROM pg_constraint
      WHERE conrelid = 'public.goal_actions'::regclass AND contype = 'f' ORDER BY conname`;
    expect(keys).toEqual([
      {
        conname: "goal_actions_effectId_fkey",
        def: 'FOREIGN KEY ("effectId") REFERENCES external_effects(id) ON UPDATE CASCADE ON DELETE SET NULL',
      },
      {
        conname: "goal_actions_goalId_batchId_fkey",
        def: 'FOREIGN KEY ("goalId", "batchId") REFERENCES goal_batches("goalId", "batchId") ON UPDATE CASCADE ON DELETE CASCADE',
      },
    ]);

    const policies = await owner.prisma.$queryRaw<
      Array<{ policyname: string; cmd: string; permissive: string }>
    >`
      SELECT policyname, cmd, permissive FROM pg_policies
      WHERE schemaname = 'public' AND tablename = 'goal_actions' ORDER BY policyname`;
    expect(policies).toEqual([
      { policyname: "goal_actions_read", cmd: "SELECT", permissive: "PERMISSIVE" },
      { policyname: "goal_actions_system", cmd: "ALL", permissive: "PERMISSIVE" },
    ]);
    const [rls] = await owner.prisma.$queryRaw<Array<{ relrowsecurity: boolean }>>`
      SELECT relrowsecurity FROM pg_class WHERE relname = 'goal_actions'`;
    expect(rls).toEqual({ relrowsecurity: true });

    const triggers = await owner.prisma.$queryRaw<Array<{ name: string; def: string }>>`
      SELECT t.tgname AS name, pg_get_triggerdef(t.oid) AS def
      FROM pg_trigger t JOIN pg_class c ON c.oid = t.tgrelid
      WHERE c.relname = 'goal_actions' AND NOT t.tgisinternal ORDER BY t.tgname`;
    expect(triggers.map((trigger) => trigger.name)).toEqual([
      "goal_action_binding_is_frozen",
      "goal_action_change",
      "goal_action_effect_in_batch_run",
    ]);
    const triggerDefs = Object.fromEntries(triggers.map((trigger) => [trigger.name, trigger.def]));
    expect(triggerDefs.goal_action_binding_is_frozen).toMatch(
      /^CREATE TRIGGER goal_action_binding_is_frozen BEFORE UPDATE ON public\.goal_actions FOR EACH ROW EXECUTE FUNCTION goal_action_binding_is_frozen\(\)$/,
    );
    expect(triggerDefs.goal_action_effect_in_batch_run).toMatch(
      /^CREATE TRIGGER goal_action_effect_in_batch_run BEFORE INSERT OR UPDATE OF "effectId", "goalId", "batchId" ON public\.goal_actions FOR EACH ROW EXECUTE FUNCTION goal_action_effect_in_batch_run\(\)$/,
    );
    // The effect lookup runs as the owner and searches only the catalogs, then the temporary
    // schema. The freeze lookup reads as its caller does, which is all a system context needs.
    const defining = await owner.prisma.$queryRawUnsafe<
      Array<{ name: string; definer: boolean; settings: string[] | null }>
    >(
      `SELECT p.proname AS name, p.prosecdef AS definer, p.proconfig AS settings
       FROM pg_proc p
       WHERE p.pronamespace = 'public'::regnamespace AND p.proname LIKE 'goal_action_%'
       ORDER BY p.proname`,
    );
    expect(defining).toEqual([
      { name: "goal_action_binding_is_frozen", definer: false, settings: null },
      {
        name: "goal_action_effect_in_batch_run",
        definer: true,
        settings: ["search_path=pg_catalog, pg_temp"],
      },
    ]);
    // A definer function runs from its trigger, which checks no EXECUTE: neither PUBLIC nor the
    // runtime login may call it directly.
    const publicExecute = await owner.prisma.$queryRawUnsafe<Array<{ allowed: boolean }>>(
      `SELECT has_function_privilege('public', 'public.goal_action_effect_in_batch_run()', 'EXECUTE') AS allowed`,
    );
    expect(publicExecute).toEqual([{ allowed: false }]);
    const runtimeExecute = await runtime.prisma.$queryRawUnsafe<Array<{ allowed: boolean }>>(
      `SELECT has_function_privilege(current_user, 'public.goal_action_effect_in_batch_run()', 'EXECUTE') AS allowed`,
    );
    expect(runtimeExecute).toEqual([{ allowed: false }]);
    // GoalAction is registered in ROW_SECURITY_MODELS with its Prisma model.
  });

  it("creates only goal_actions and its own objects in its migration", async () => {
    const sql = readFileSync(
      new URL("../../prisma/migrations/20270319000000_goal_actions/migration.sql", import.meta.url),
      "utf8",
    );
    // Comments may name other tables; only DDL counts.
    const code = sql.replace(/\/\*[\s\S]*?\*\//g, " ").replace(/--[^\n]*/g, " ");
    const target = String.raw`(?:(?:"?public"?\.)?)"?([A-Za-z_][\w]*)"?`;
    const tablesAfter = (pattern: RegExp) =>
      [...code.matchAll(pattern)].map((match) => match[1] as string);

    // Every table the migration creates, alters, indexes, policies, triggers or grants is the
    // new one; no existing table (goals, goal_batches, external_effects or another) gains anything.
    const created = tablesAfter(
      new RegExp(String.raw`\bCREATE\s+TABLE\s+(?:IF\s+NOT\s+EXISTS\s+)?${target}`, "gi"),
    );
    expect(created).toEqual(["goal_actions"]);
    const altered = tablesAfter(
      new RegExp(String.raw`\bALTER\s+TABLE\s+(?:IF\s+EXISTS\s+)?(?:ONLY\s+)?${target}`, "gi"),
    );
    expect(altered.length).toBeGreaterThan(0);
    expect(new Set(altered)).toEqual(new Set(["goal_actions"]));
    const indexed = tablesAfter(
      new RegExp(
        String.raw`\bCREATE\s+(?:UNIQUE\s+)?INDEX\s+(?:CONCURRENTLY\s+)?(?:IF\s+NOT\s+EXISTS\s+)?\S+\s+ON\s+${target}`,
        "gi",
      ),
    );
    expect(indexed.length).toBeGreaterThan(0);
    expect(new Set(indexed)).toEqual(new Set(["goal_actions"]));
    const policied = tablesAfter(
      new RegExp(String.raw`\bCREATE\s+POLICY\s+\S+\s+ON\s+${target}`, "gi"),
    );
    expect(policied.length).toBeGreaterThan(0);
    expect(new Set(policied)).toEqual(new Set(["goal_actions"]));
    const triggered = tablesAfter(
      new RegExp(
        String.raw`\bCREATE\s+(?:OR\s+REPLACE\s+)?TRIGGER\s+\S+\s+[\s\S]*?\bON\s+${target}`,
        "gi",
      ),
    );
    expect(triggered).toEqual(["goal_actions", "goal_actions"]);
    const granted = tablesAfter(
      new RegExp(String.raw`\bGRANT\s+[^;]*?\bON\s+(?:TABLE\s+)?${target}\s+TO\b`, "gi"),
    );
    expect(granted.length).toBeGreaterThan(0);
    expect(new Set(granted)).toEqual(new Set(["goal_actions"]));
    expect(
      tablesAfter(
        new RegExp(
          String.raw`\bALTER\s+(?:INDEX|FUNCTION|SEQUENCE|TYPE|VIEW|SCHEMA|ROLE)\s+${target}`,
          "gi",
        ),
      ),
    ).toEqual([]);

    // The only functions created are the new table's own; no object is dropped or rewritten and
    // no existing row is touched.
    const functions = tablesAfter(
      new RegExp(String.raw`\bCREATE\s+(?:OR\s+REPLACE\s+)?FUNCTION\s+${target}`, "gi"),
    );
    expect(functions).toEqual(["goal_action_effect_in_batch_run", "goal_action_binding_is_frozen"]);
    expect(code).not.toMatch(
      /\bDROP\s+(?:TABLE|INDEX|COLUMN|CONSTRAINT|POLICY|TRIGGER|FUNCTION|VIEW|TYPE)\b/i,
    );
    expect(code).not.toMatch(
      /\bINSERT\s+INTO\b|\bDELETE\s+FROM\b|\bUPDATE\s+"?[A-Za-z_]\w*"?\s+SET\b/i,
    );
    expect(code).not.toMatch(/\b(?:ADD|ALTER|DROP)\s+COLUMN\b|\bRENAME\b/i);

    // The pinned objects of the new table are all there.
    for (const name of [
      "goal_actions",
      "goal_actions_effectId_key",
      "goal_actions_waitMessageId_key",
      "goal_actions_pending_expiry_idx",
      "goal_actions_goalId_batchId_fkey",
      "goal_actions_effectId_fkey",
      "goal_actions_state_check",
      "goal_actions_pending_check",
      "goal_actions_confirmed_check",
      "goal_actions_attempt_check",
      "goal_actions_request_hash_check",
      "goal_actions_waitMessageId_check",
      "goal_actions_intentRef_check",
      "goal_actions_receiptRef_check",
      "goal_actions_system",
      "goal_actions_read",
      "goal_action_effect_in_batch_run",
      "goal_action_binding_is_frozen",
    ]) {
      expect(code, name).toMatch(new RegExp(String.raw`\b${name}\b`));
    }
  });

  // The tests below reach the table through the model; the ones above use raw SQL only, as the
  // model did not exist when they were written.

  // The same action as the model takes it: every column the raw builder fills, with its defaults.
  const createInput = (a: ActionInput): Prisma.GoalActionUncheckedCreateInput => ({
    goalId: a.goalId,
    actionId: a.actionId,
    batchId: a.batchId,
    effectId: a.effectId ?? null,
    requestHash: a.requestHash ?? `hash-${a.actionId}`,
    intentRef: a.intentRef === undefined ? `preview-${a.actionId}` : a.intentRef,
    grantEpoch: a.grantEpoch ?? 1n,
    connectionVersion: a.connectionVersion ?? 3n,
    expiresAt: a.expiresAt ?? EXPIRES,
    waitMessageId: a.waitMessageId === undefined ? card(a.goalId, a.actionId) : a.waitMessageId,
    state: a.state ?? "pending",
    attempt: a.attempt ?? 0n,
    receiptRef: a.receiptRef ?? null,
  });

  it("reaches the table through the model from a system context and reads its rows back by card, goal, batch and effect", async () => {
    const goalId = await addGoal("model-reach");
    const runId = await addRun("model-reach");
    const batchId = await addBatch(goalId, "b1", runId);
    const effectId = await addEffect("model-reach", runId);
    // A pending action names no effect until it is sent; a confirmed one carries its effect and
    // its receipt. The card and the preview are required only while an action waits.
    const pending = action(goalId, "a1", batchId);
    const confirmed = action(goalId, "a2", batchId, {
      effectId,
      intentRef: null,
      waitMessageId: null,
      state: "confirmed",
      attempt: 1n,
      receiptRef: "receipt-a2",
    });
    await system.goalAction.create({ data: createInput(pending) });
    await system.goalAction.create({ data: createInput(confirmed) });
    const realBatch = await runAsSystem(reason, () =>
      owner.prisma.goalBatch.findUniqueOrThrow({
        where: { goalId_batchId: { goalId, batchId } },
      }),
    );
    const realEffect = await runAsSystem(reason, () =>
      owner.prisma.externalEffect.findUniqueOrThrow({ where: { id: effectId } }),
    );

    // The table owner's second pool reads both committed rows in action order, each naming the
    // batch it belongs to and, once sent, the effect it binds.
    const rows = await runAsSystem(reason, () =>
      owner.prisma.goalAction.findMany({
        where: { goalId },
        orderBy: { actionId: "asc" },
        include: { batch: true, effect: true },
      }),
    );
    expect(rows).toEqual([
      { ...pending, batch: realBatch, effect: null },
      { ...confirmed, batch: realBatch, effect: realEffect },
    ]);
    // The card a member answers finds its pending action by the unique card key, with no effect
    // yet, and reads every column as it was written.
    expect(
      await runAsSystem(reason, () =>
        owner.prisma.goalAction.findUnique({ where: { waitMessageId: card(goalId, "a1") } }),
      ),
    ).toEqual(pending);
    // From the goal's side the actions read through its batches: the table has no key of its own
    // to the goal.
    expect(
      await system.goal.findUnique({
        where: { id: goalId },
        select: {
          batches: {
            select: {
              actions: {
                orderBy: { actionId: "asc" },
                select: { actionId: true, state: true, effectId: true, receiptRef: true },
              },
            },
          },
        },
      }),
    ).toEqual({
      batches: [
        {
          actions: [
            { actionId: "a1", state: "pending", effectId: null, receiptRef: null },
            { actionId: "a2", state: "confirmed", effectId, receiptRef: "receipt-a2" },
          ],
        },
      ],
    });
    // From the batch's side the same two actions read, and the bound effect reads back the one
    // action that names it.
    expect(
      await system.goalBatch.findUnique({
        where: { goalId_batchId: { goalId, batchId } },
        select: {
          actions: {
            orderBy: { actionId: "asc" },
            select: { actionId: true, state: true },
          },
        },
      }),
    ).toEqual({
      actions: [
        { actionId: "a1", state: "pending" },
        { actionId: "a2", state: "confirmed" },
      ],
    });
    expect(
      await system.externalEffect.findUnique({
        where: { id: effectId },
        select: {
          id: true,
          goalActions: {
            select: { goalId: true, actionId: true, state: true, effectId: true, receiptRef: true },
          },
        },
      }),
    ).toEqual({
      id: effectId,
      goalActions: [
        { goalId, actionId: "a2", state: "confirmed", effectId, receiptRef: "receipt-a2" },
      ],
    });
  });

  it("treats the model as a protected table: a read without a context reaches nothing and is logged", async () => {
    const goalId = await addGoal("model-unscoped");
    const runId = await addRun("model-unscoped");
    const batchId = await addBatch(goalId, "b1", runId);
    await system.goalAction.create({ data: createInput(action(goalId, "a1", batchId)) });
    expect(ROW_SECURITY_MODELS.has("GoalAction")).toBe(true);

    // No context reaches the stored row, and the call is logged for the run to fail on.
    expect(await prisma.goalAction.findMany({ where: { goalId } })).toEqual([]);
    expect(drainUnscopedDatabaseAccess()).toContainEqual(
      expect.stringMatching(/^GoalAction\.findMany\n/),
    );
  });

  it("maps the table's refusals through the model and leaves the stored rows as they were", async () => {
    const goalId = await addGoal("model-refusals");
    const other = await addGoal("model-refusals-other");
    const runId = await addRun("model-refusals");
    const otherRun = await addRun("model-refusals-other");
    const looseRun = await addRun("model-refusals-loose");
    const batchId = await addBatch(goalId, "b1", runId);
    await addBatch(other, "theirs", otherRun);
    const ownEffect = await addEffect("model-refusals-own", runId);
    const otherEffect = await addEffect("model-refusals-other", otherRun);
    const looseEffect = await addEffect("model-refusals-loose", looseRun);
    await system.goalAction.create({ data: createInput(action(goalId, "a1", batchId)) });
    await system.goalAction.create({ data: createInput(action(goalId, "a2", batchId)) });
    await system.goalAction.create({
      data: createInput(action(goalId, "a3", batchId, { effectId: ownEffect, state: "sending" })),
    });
    const before = await stored(goalId);

    // A pending action without its card or its preview, a state outside the nine, a confirmed
    // action without a receipt and a blank input digest are all refused by the table's checks.
    const refused: Array<[string, ActionInput, RegExp]> = [
      [
        "a pending action without its card",
        action(goalId, "no-card", batchId, { waitMessageId: null }),
        /violates check constraint "goal_actions_pending_check"/,
      ],
      [
        "a pending action without its preview",
        action(goalId, "no-preview", batchId, { intentRef: null }),
        /goal_actions_pending_check/,
      ],
      [
        "a state outside the nine",
        action(goalId, "bad-state", batchId, { state: "unknown" }),
        /violates check constraint "goal_actions_state_check"/,
      ],
      [
        "a confirmed action without a receipt",
        action(goalId, "no-receipt", batchId, { state: "confirmed", receiptRef: null }),
        /violates check constraint "goal_actions_confirmed_check"/,
      ],
      [
        "a blank input digest",
        action(goalId, "blank-hash", batchId, { requestHash: "   " }),
        /violates check constraint "goal_actions_request_hash_check"/,
      ],
    ];
    for (const [name, data, words] of refused) {
      await expect(system.goalAction.create({ data: createInput(data) }), name).rejects.toThrow(
        words,
      );
    }
    // A batch of another goal cannot carry an action: the composite key refuses it. One effect
    // belongs to one action and one card waits on one action.
    await expect(
      system.goalAction.create({ data: createInput(action(goalId, "other-batch", "theirs")) }),
    ).rejects.toSatisfy(isForeignKeyViolation);
    await expect(
      system.goalAction.create({
        data: createInput(action(goalId, "dup-effect", batchId, { effectId: ownEffect })),
      }),
    ).rejects.toSatisfy(isUniqueViolation);
    await expect(
      system.goalAction.create({
        data: createInput(
          action(goalId, "dup-card", batchId, { waitMessageId: card(goalId, "a2") }),
        ),
      }),
    ).rejects.toSatisfy(isUniqueViolation);
    // A system context reaches the row, and the freeze trigger still refuses a rewritten binding.
    await expect(
      system.goalAction.update({
        where: { goalId_actionId: { goalId, actionId: "a1" } },
        data: { requestHash: "rewritten" },
      }),
    ).rejects.toThrow(/keeps the binding it was written with/);
    // An action with no effect yet may bind only an effect of its own batch's run: the run
    // trigger refuses an effect of another run of the chat or of another goal's run.
    for (const [name, effectId] of [
      ["another run of the chat", looseEffect],
      ["another goal's run", otherEffect],
    ] as const) {
      await expect(
        system.goalAction.update({
          where: { goalId_actionId: { goalId, actionId: "a2" } },
          data: { effectId },
        }),
        name,
      ).rejects.toSatisfy(rawRefused("23503", /may bind only an effect of its own batch's run/));
    }
    expect(await stored(goalId)).toEqual(before);
  });

  it("lets the request role read her own goal's actions through the model and take no write", async () => {
    const ownGoal = await addGoal("model-rls-own");
    const mateGoal = await addGoal("model-rls-mate", beaChat, bea);
    const ownRun = await addRun("model-rls-own");
    const mateRun = await addRun("model-rls-mate", beaChat);
    await addBatch(ownGoal, "b1", ownRun);
    await addBatch(mateGoal, "b1", mateRun);
    await system.goalAction.create({ data: createInput(action(ownGoal, "a1", "b1")) });
    await system.goalAction.create({
      data: createInput(action(ownGoal, "a2", "b1", { requestHash: "hash-a2-own" })),
    });
    await system.goalAction.create({ data: createInput(action(mateGoal, "a1", "b1")) });
    const before = await stored(ownGoal);

    // A member reads the actions of her own goal through the model, and none of another
    // member's.
    const visible = (goalId: string) =>
      runAsTenant(as(ada), () =>
        prisma.goalAction.findMany({
          where: { goalId },
          orderBy: { actionId: "asc" },
          select: { actionId: true, state: true, requestHash: true },
        }),
      );
    expect(await visible(ownGoal)).toEqual([
      { actionId: "a1", state: "pending", requestHash: "hash-a1" },
      { actionId: "a2", state: "pending", requestHash: "hash-a2-own" },
    ]);
    expect(await visible(mateGoal)).toEqual([]);

    // The request role has no policy for a write: its insert is refused, and an update or a
    // delete reaches no row.
    await expect(
      runAsTenant(as(ada), () =>
        prisma.goalAction.create({ data: createInput(action(ownGoal, "a3", "b1")) }),
      ),
    ).rejects.toThrow(/violates row-level security/);
    await expect(
      runAsTenant(as(ada), () =>
        prisma.goalAction.updateMany({
          where: { goalId: ownGoal },
          data: { state: "denied" },
        }),
      ),
    ).resolves.toEqual({ count: 0 });
    await expect(
      runAsTenant(as(ada), () => prisma.goalAction.deleteMany({ where: { goalId: ownGoal } })),
    ).resolves.toEqual({ count: 0 });
    expect(await stored(ownGoal)).toEqual(before);
  });
});
