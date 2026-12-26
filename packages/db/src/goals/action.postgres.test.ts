import { randomUUID } from "node:crypto";
import { ClientError } from "@rakazo/core";
import { goalActionRequestDigest } from "@rakazo/core/node/goal-action-key";
import { deferred } from "@rakazo/core/test-async";
import type { PoolClient } from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { Prisma, PrismaClient } from "../database/client.js";
import { createDb } from "../database/client.js";
import { asSystem, runAsSystem, runAsTenant } from "../database/row-security.js";
import { IsolationError } from "../database/scope.js";
import type { GoalActionEffect, GoalActionIntent } from "./action.js";
import {
  GoalActionConflictError,
  GoalActionExpiredError,
  GoalActionInvalidError,
  stageGoalActionIn,
} from "./action.js";

const databaseUrl = process.env.DATABASE_URL;
const describePostgres = process.env.VERIFY_DATABASE && databaseUrl ? describe : describe.skip;

type Chat = { spaceId: string; botId: string; threadId: string; userId: string };
type Member = { userId: string; membershipId: string; threadId: string };
type Session = { spaceId: string; userId: string };
type Outcome = { id: string } | { error: unknown };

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

// The request an effect sends, and the digest of it that a frozen intent carries.
const REQUEST = { destination: "room-a", args: { units: 1 } };
const OTHER_REQUEST = { destination: "room-b", args: { units: 2 } };
const HASH = goalActionRequestDigest(REQUEST);
const OTHER_HASH = goalActionRequestDigest(OTHER_REQUEST);
const LIVE = new Date("2100-01-15T12:00:00.000Z");
const LATER = new Date("2100-02-15T12:00:00.000Z");
const PAST = new Date("2000-01-15T12:00:00.000Z");

const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

/** The refusal code an outcome carries, when it is a refusal. */
const refusal = (outcome: Outcome) =>
  "error" in outcome ? (outcome.error as { code?: unknown }).code : undefined;

describePostgres("stageGoalActionIn (PostgreSQL)", () => {
  const suffix = randomUUID();
  const organization = `goal-stage-org-${suffix}`;
  const space = `goal-stage-space-${suffix}`;
  const otherSpace = `goal-stage-other-${suffix}`;
  const reason = "goal action staging test";
  let runtime: ReturnType<typeof createDb>;
  let prisma: PrismaClient;
  let system: PrismaClient;
  let ada: Member;
  let bea: Member;
  let home: Chat;
  const userIds: string[] = [];
  const tasks = new Map<string, string>();
  const goal = (name: string) => `goal-stage-${name}-${suffix}`;
  const run = (name: string) => `goal-stage-run-${name}-${suffix}`;
  const effect = (name: string) => `goal-stage-effect-${name}-${suffix}`;

  const addUser = async (name: string) => {
    const userId = `goal-stage-${name}-${suffix}`;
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
    return userId;
  };
  // A member instance in the Space, with its private chat with the Space's planner.
  const join = async (userId: string, chat: { spaceId: string; botId: string }) => {
    const membership = await system.spaceMember.create({
      data: {
        id: randomUUID(),
        organizationId: organization,
        spaceId: chat.spaceId,
        userId,
        role: "owner",
        createdAt: new Date(),
      },
    });
    const thread = await system.thread.create({
      data: { spaceId: chat.spaceId, userId, memberBotId: chat.botId, memberUserId: userId },
    });
    return { userId, membershipId: membership.id, threadId: thread.id };
  };

  // A member's own chat with the Space's planner.
  const chatOf = (member: Member): Chat => ({
    spaceId: space,
    botId: home.botId,
    threadId: member.threadId,
    userId: member.userId,
  });
  const addGoal = async (name: string, member: Member = ada, chat: Chat = chatOf(member)) => {
    const id = goal(name);
    await system.goal.create({
      data: {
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
      },
    });
    return id;
  };
  // One task per thread, shared by the runs of that thread.
  const addRun = async (name: string, chat: Chat = home) => {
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
    const id = run(name);
    await system.run.create({
      data: {
        id,
        spaceId: chat.spaceId,
        botId: chat.botId,
        threadId: chat.threadId,
        taskId,
        userId: chat.userId,
        status: "queued",
        trigger: "user",
      },
    });
    return id;
  };
  const addBatch = (
    goalId: string,
    batchId: string,
    runId: string | null,
    state: "open" | "closed" = "open",
  ) => system.goalBatch.create({ data: { goalId, batchId, runId, generation: 1n, state } });
  const addEffect = (name: string, runId: string, request: Prisma.InputJsonValue = REQUEST) =>
    system.externalEffect.create({
      data: {
        id: effect(name),
        spaceId: space,
        runId,
        kind: "send",
        idempotencyKey: `idem-${name}-${suffix}`,
        status: "pending",
        request,
      },
      select: { id: true },
    });

  const intentOf = (
    goalId: string,
    batchId: string,
    actionId: string,
    changes: Partial<GoalActionIntent> = {},
  ): GoalActionIntent => ({
    goalId,
    batchId,
    actionId,
    requestHash: HASH,
    policyVersion: 2n,
    connectionVersion: 3n,
    expiresAt: LIVE,
    ...changes,
  });
  const effectOf = (effectId: string): GoalActionEffect => ({ effectId });
  const sessionOf = (member: Member, spaceId = space): Session => ({
    spaceId,
    userId: member.userId,
  });
  // What a request or a job does: one call in its own transaction, the refusal or the id back.
  const stageAs = (session: Session | undefined, intent: GoalActionIntent, effectId: string) => {
    const call = () =>
      prisma.$transaction((tx) => stageGoalActionIn(tx, intent, effectOf(effectId)), {
        timeout: 20_000,
      });
    return (session ? runAsTenant(session, call) : runAsSystem(reason, call)).then(
      (id): Outcome => ({ id }),
      (error: unknown): Outcome => ({ error }),
    );
  };
  const stage = (intent: GoalActionIntent, effectId: string) =>
    stageAs(undefined, intent, effectId);

  // One open transaction under the system context: it reports when `work` is done, or has
  // failed, and ends as `end` does once released.
  const openUntilReleased = (
    work: (tx: Prisma.TransactionClient) => Promise<unknown>,
    end: (tx: Prisma.TransactionClient, worked: unknown) => Promise<unknown> = async (
      _tx,
      worked,
    ) => worked,
  ) => {
    const done = deferred<void>();
    const release = deferred<void>();
    const pending = runAsSystem(reason, () =>
      prisma.$transaction(
        async (tx) => {
          try {
            const worked = await work(tx);
            done.resolve();
            await release.promise;
            return await end(tx, worked);
          } finally {
            // A failed `work` ends the transaction: nobody is left waiting for `done`.
            done.resolve();
          }
        },
        { timeout: 20_000 },
      ),
    );
    pending.catch(() => undefined);
    return { done: done.promise, release: () => release.resolve(), pending };
  };

  // Whether a row is still held by an open call: a probe on its own connection under the
  // system bypass asks for the row and must not wait for it.
  const lockedNow = async (sql: string, values: string[]): Promise<boolean> => {
    const client: PoolClient = await runAsSystem(reason, () => runtime.pool.connect());
    try {
      const result = await client.query(sql, values);
      // A probe that sees no row would pass every time: the row must be there.
      expect(result.rowCount).toBe(1);
      return false;
    } catch (error) {
      if ((error as { code?: string }).code === "55P03") return true;
      throw error;
    } finally {
      client.release();
    }
  };

  const databaseClock = async () => {
    const [row] = await system.$queryRaw<Array<{ now: Date }>>`
      SELECT clock_timestamp() AS "now"
    `;
    if (!row) throw new Error("the database returned no clock");
    return row.now;
  };

  // Whether `work` has settled within `ms`, without leaving a timer behind.
  const settlesWithin = async <T>(work: Promise<T>, ms: number): Promise<T | "waiting"> => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const timeout = new Promise<"waiting">((resolve) => {
      timer = setTimeout(() => resolve("waiting"), ms);
    });
    try {
      return await Promise.race([work, timeout]);
    } finally {
      clearTimeout(timer);
    }
  };

  // Waits until another session of this database waits on a lock, so the second attempt is
  // known to be blocked rather than merely started.
  const untilOneWaits = async () => {
    const deadline = Date.now() + 5_000;
    for (;;) {
      const [row] = await system.$queryRaw<Array<{ waiting: number }>>`
        SELECT count(*)::int AS "waiting" FROM pg_stat_activity
        WHERE "datname" = current_database() AND "wait_event_type" = 'Lock'
          AND "pid" <> pg_backend_pid()
      `;
      if ((row?.waiting ?? 0) > 0) return;
      if (Date.now() >= deadline) throw new Error("the second attempt never waited for the goal");
      await sleep(25);
    }
  };

  // The stored actions, read from a second pool on a connection that ran no command.
  const stored = async (goalId: string): Promise<StoredAction[]> => {
    const other = createDb(databaseUrl!);
    return runAsSystem(reason, () =>
      other.prisma.goalAction.findMany({
        where: { goalId },
        orderBy: { actionId: "asc" },
        select: {
          actionId: true,
          batchId: true,
          effectId: true,
          requestHash: true,
          intentRef: true,
          grantEpoch: true,
          connectionVersion: true,
          expiresAt: true,
          waitMessageId: true,
          state: true,
          attempt: true,
          receiptRef: true,
        },
      }),
    ).finally(() => Promise.all([other.prisma.$disconnect(), other.pool.end()]));
  };

  beforeAll(async () => {
    runtime = createDb(databaseUrl!);
    prisma = runtime.prisma;
    system = asSystem(prisma);
    const now = new Date();
    await system.organization.create({
      data: { id: organization, name: "Goal staging", slug: organization, createdAt: now },
    });
    await system.space.create({ data: { id: space, organizationId: organization, name: "Goals" } });
    await system.space.create({
      data: { id: otherSpace, organizationId: organization, name: "Other" },
    });
    const adaUser = await addUser("ada");
    const beaUser = await addUser("bea");
    const botId = (
      await system.bot.create({
        data: { spaceId: space, userId: adaUser, name: "Planner", color: "blue" },
        select: { id: true },
      })
    ).id;
    ada = await join(adaUser, { spaceId: space, botId });
    bea = await join(beaUser, { spaceId: space, botId });
    const otherBot = (
      await system.bot.create({
        data: { spaceId: otherSpace, userId: adaUser, name: "Other planner", color: "blue" },
        select: { id: true },
      })
    ).id;
    await join(adaUser, { spaceId: otherSpace, botId: otherBot });
    home = { spaceId: space, botId, threadId: ada.threadId, userId: ada.userId };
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
    }
  });

  it("stages an authorized action once and reads the same record back on every later attempt", async () => {
    const goalId = await addGoal("once");
    const batchId = "b1";
    await addBatch(goalId, batchId, await addRun("once"));
    const e1 = (await addEffect("once", run("once"))).id;

    expect(await stage(intentOf(goalId, batchId, "a1", { intentRef: "frozen:a1" }), e1)).toEqual({
      id: "a1",
    });
    // The next attempt, from the system and from the owner's own request, finds the first write.
    expect(await stage(intentOf(goalId, batchId, "a1", { intentRef: "frozen:a1" }), e1)).toEqual({
      id: "a1",
    });
    expect(
      await stageAs(
        sessionOf(ada),
        intentOf(goalId, batchId, "a1", { intentRef: "frozen:a1" }),
        e1,
      ),
    ).toEqual({ id: "a1" });
    expect(await stored(goalId)).toEqual([
      {
        actionId: "a1",
        batchId,
        effectId: e1,
        requestHash: HASH,
        intentRef: "frozen:a1",
        grantEpoch: 2n,
        connectionVersion: 3n,
        expiresAt: LIVE,
        waitMessageId: null,
        // Authorized already: nothing waits on a card, and nothing has been sent.
        state: "approved",
        attempt: 0n,
        receiptRef: null,
      },
    ]);
  });

  it("keeps the first intent when the same action number comes with other content", async () => {
    const goalId = await addGoal("same-number");
    const first = "b1";
    await addBatch(goalId, first, await addRun("same-1"));
    const other = "b2";
    await addBatch(goalId, other, null, "closed");
    const e1 = (await addEffect("same-1", run("same-1"))).id;
    const e2 = (await addEffect("same-2", run("same-1"))).id;
    const firstIntent = intentOf(goalId, first, "a1");
    expect(await stage(firstIntent, e1)).toEqual({ id: "a1" });
    const before = await stored(goalId);

    for (const [name, changes, effectId] of [
      ["another request digest", { requestHash: OTHER_HASH }, e1],
      ["a higher policy version", { policyVersion: 3n }, e1],
      ["a lower policy version", { policyVersion: 1n }, e1],
      ["a higher connection version", { connectionVersion: 4n }, e1],
      ["a lower connection version", { connectionVersion: 1n }, e1],
      ["another deadline", { expiresAt: LATER }, e1],
      ["a deadline a millisecond later", { expiresAt: new Date(LIVE.getTime() + 1) }, e1],
      ["a deadline a millisecond earlier", { expiresAt: new Date(LIVE.getTime() - 1) }, e1],
      ["a deadline already past", { expiresAt: PAST }, e1],
      ["another batch", { batchId: other }, e1],
      ["another reference", { intentRef: "frozen:other" }, e1],
      ["another effect of the same run", {}, e2],
    ] as const) {
      const outcome = await stage(intentOf(goalId, first, "a1", changes), effectId);
      expect(outcome, name).toEqual({ error: expect.any(GoalActionConflictError) });
      expect(refusal(outcome), name).toBe("idempotency_conflict");
    }
    expect(await stored(goalId)).toEqual(before);
    // Sent again exactly as it was written, it still hands back the first action.
    expect(await stage(firstIntent, e1)).toEqual({ id: "a1" });
    expect(await stored(goalId)).toEqual(before);
  });

  it("refuses a frozen request that is not the request the effect sends", async () => {
    const goalId = await addGoal("digest");
    const batchId = "b1";
    await addBatch(goalId, batchId, await addRun("digest"));
    const e1 = (await addEffect("digest-1", run("digest"))).id;
    const e2 = (await addEffect("digest-2", run("digest"), OTHER_REQUEST)).id;
    const e3 = (await addEffect("digest-3", run("digest"), "not an object")).id;
    const list = [REQUEST];
    const e4 = (await addEffect("digest-4", run("digest"), list)).id;

    // The digest names one request and the effect carries another: nothing is staged.
    expect(await stage(intentOf(goalId, batchId, "a1"), e2)).toEqual({
      error: expect.any(GoalActionConflictError),
    });
    expect(await stage(intentOf(goalId, batchId, "a2", { requestHash: OTHER_HASH }), e1)).toEqual({
      error: expect.any(GoalActionConflictError),
    });
    expect(await stage(intentOf(goalId, batchId, "a3"), e3)).toEqual({
      error: expect.any(GoalActionConflictError),
    });
    // A request that is not an object is never the frozen request, even when its digest matches.
    expect(
      await stage(
        intentOf(goalId, batchId, "a4", {
          requestHash: goalActionRequestDigest(list as never),
        }),
        e4,
      ),
    ).toEqual({ error: expect.any(GoalActionConflictError) });
    expect(await stored(goalId)).toEqual([]);

    // Staged while both agreed, it is refused once the effect no longer sends the frozen request.
    expect(await stage(intentOf(goalId, batchId, "a1"), e1)).toEqual({ id: "a1" });
    await system.externalEffect.update({ where: { id: e1 }, data: { request: OTHER_REQUEST } });
    const outcome = await stage(intentOf(goalId, batchId, "a1"), e1);
    expect(outcome).toEqual({ error: expect.any(GoalActionConflictError) });
    expect(refusal(outcome)).toBe("idempotency_conflict");
    // Another digest does not replace the one the first write froze either.
    expect(await stage(intentOf(goalId, batchId, "a1", { requestHash: OTHER_HASH }), e1)).toEqual({
      error: expect.any(GoalActionConflictError),
    });
    expect(
      (await stored(goalId)).map((row) => [row.actionId, row.requestHash, row.effectId]),
    ).toEqual([["a1", HASH, e1]]);
  });

  it("refuses an effect that is not of the goal's own batch run and leaves every record as it was", async () => {
    const mine = await addGoal("owner");
    const theirs = await addGoal("other", bea);
    const own = "b1";
    const ownRun = await addRun("owner");
    const otherRun = await addRun("other", chatOf(bea));
    await addBatch(mine, own, ownRun);
    await addBatch(theirs, "t1", otherRun);
    const bound = (await addEffect("owner-1", ownRun)).id;
    const free = (await addEffect("owner-2", ownRun)).id;
    const otherEffect = (await addEffect("other", otherRun)).id;
    expect(await stage(intentOf(mine, own, "a1"), bound)).toEqual({ id: "a1" });
    const before = await stored(mine);

    // The first goal's effects, one already named by its action and one not; a number nothing
    // carries. None of them is the second goal's to name.
    for (const effectId of [bound, free, effect("missing")]) {
      expect(await stage(intentOf(theirs, "t1", "a9"), effectId), effectId).toEqual({
        error: expect.any(IsolationError),
      });
    }
    // A batch of another goal, and a batch whose run is gone.
    expect(await stage(intentOf(theirs, own, "a9"), free)).toEqual({
      error: expect.any(IsolationError),
    });
    await addBatch(theirs, "t2", null, "closed");
    expect(await stage(intentOf(theirs, "t2", "a9"), otherEffect)).toEqual({
      error: expect.any(IsolationError),
    });
    expect(await stored(theirs)).toEqual([]);
    // The original record is still the only one, and still names its own effect.
    expect(await stored(mine)).toEqual(before);
  });

  it("maps one effect to one action", async () => {
    const goalId = await addGoal("one-map");
    const batchId = "b1";
    const runId = await addRun("one-map");
    await addBatch(goalId, batchId, runId);
    const e1 = (await addEffect("one-map", runId)).id;
    expect(await stage(intentOf(goalId, batchId, "a1"), e1)).toEqual({ id: "a1" });

    // Another action number of the same run asks for the effect the first one already names.
    const second = await stage(intentOf(goalId, batchId, "a2"), e1);
    expect(second).toEqual({ error: expect.any(GoalActionConflictError) });
    expect(refusal(second)).toBe("idempotency_conflict");

    // Two new action numbers racing for one other effect leave one record, the other refused.
    const e2 = (await addEffect("one-map-2", runId)).id;
    const raced = await Promise.all([
      stage(intentOf(goalId, batchId, "a2"), e2),
      stage(intentOf(goalId, batchId, "a3"), e2),
    ]);
    expect(raced).toContainEqual({ error: expect.any(GoalActionConflictError) });
    const winners = raced.flatMap((outcome) => ("id" in outcome ? [outcome.id] : []));
    expect(winners).toHaveLength(1);
    expect(await stored(goalId)).toEqual([
      expect.objectContaining({ actionId: "a1", effectId: e1 }),
      expect.objectContaining({ actionId: winners[0], effectId: e2, state: "approved" }),
    ]);
  });

  it("refuses to stage an action whose deadline has passed", async () => {
    const goalId = await addGoal("deadline");
    const batchId = "b1";
    await addBatch(goalId, batchId, await addRun("deadline"));
    const e1 = (await addEffect("deadline", run("deadline"))).id;
    const outcome = await stage(intentOf(goalId, batchId, "a1", { expiresAt: PAST }), e1);
    expect(outcome).toEqual({ error: expect.any(GoalActionExpiredError) });
    expect(refusal(outcome)).toBe("expired");
    expect(await stored(goalId)).toEqual([]);

    // One recorded before its deadline is read back once the deadline has passed; nothing new
    // is staged under a deadline that is already past.
    const short = new Date((await databaseClock()).getTime() + 300);
    const recorded = intentOf(goalId, batchId, "a2", { expiresAt: short });
    expect(await stage(recorded, e1)).toEqual({ id: "a2" });
    await sleep(700);
    expect(await stage(recorded, e1)).toEqual({ id: "a2" });
    expect(await stage(intentOf(goalId, batchId, "a3", { expiresAt: short }), e1)).toEqual({
      error: expect.any(GoalActionExpiredError),
    });
    expect(
      (await stored(goalId)).map((row) => [row.actionId, row.expiresAt.toISOString()]),
    ).toEqual([["a2", short.toISOString()]]);
  });

  it("judges the deadline once it holds the goal, not when it starts waiting for it", async () => {
    const goalId = await addGoal("queued");
    const batchId = "b1";
    await addBatch(goalId, batchId, await addRun("queued"));
    const e1 = (await addEffect("queued", run("queued"))).id;
    const holder = openUntilReleased(
      (tx) => tx.$queryRaw`SELECT "id" FROM "goals" WHERE "id" = ${goalId} FOR UPDATE`,
    );
    await holder.done;
    // Its deadline falls while the attempt waits for another writer of the goal.
    const expiresAt = new Date((await databaseClock()).getTime() + 1_200);
    const waiting = stage(intentOf(goalId, batchId, "a1", { expiresAt }), e1);
    try {
      await sleep(2_000);
    } finally {
      holder.release();
    }
    await holder.pending;
    expect(await waiting).toEqual({ error: expect.any(GoalActionExpiredError) });
    expect(await stored(goalId)).toEqual([]);
    // With time left the same attempt stages as usual.
    expect(await stage(intentOf(goalId, batchId, "a1"), e1)).toEqual({ id: "a1" });
  });

  it("refuses an attempt whose deadline passes while it waits for the effect", async () => {
    const goalId = await addGoal("late-effect");
    const batchId = "b1";
    const runId = await addRun("late-effect");
    await addBatch(goalId, batchId, runId);
    const e1 = (await addEffect("late-effect", runId)).id;
    // A writer of the effect row is still open while the attempt waits for it.
    const writer = openUntilReleased((tx) =>
      tx.externalEffect.update({ where: { id: e1 }, data: { status: "pending" } }),
    );
    await writer.done;
    const expiresAt = new Date((await databaseClock()).getTime() + 700);
    const waiting = stage(intentOf(goalId, batchId, "a1", { expiresAt }), e1);
    await untilOneWaits();
    try {
      await sleep(950);
    } finally {
      writer.release();
    }
    await writer.pending;
    expect(await waiting).toEqual({ error: expect.any(GoalActionExpiredError) });
    expect(await stored(goalId)).toEqual([]);
  });

  it("refuses an intent whose number, reference or deadline cannot name an action", async () => {
    const goalId = await addGoal("invalid");
    const batchId = "b1";
    const runId = await addRun("invalid");
    await addBatch(goalId, batchId, runId);
    const e1 = (await addEffect("invalid", runId)).id;
    for (const intent of [
      intentOf(goalId, batchId, ""),
      intentOf(goalId, batchId, "   "),
      intentOf(goalId, batchId, "a1", { intentRef: " " }),
      intentOf(goalId, batchId, "a1", { expiresAt: new Date(Number.NaN) }),
    ]) {
      const outcome = await stage(intent, e1);
      expect(outcome).toEqual({ error: expect.any(GoalActionInvalidError) });
      expect((outcome as { error: unknown }).error).toBeInstanceOf(ClientError);
      expect(refusal(outcome)).toBe("BAD_REQUEST");
    }
    expect(await stored(goalId)).toEqual([]);
    expect(await stage(intentOf(goalId, batchId, "a1"), e1)).toEqual({ id: "a1" });
  });

  it("refuses a stranger before it waits for the goal's row", async () => {
    const goalId = await addGoal("stranger");
    const runId = await addRun("stranger");
    const batchId = "b1";
    await addBatch(goalId, batchId, runId);
    const e1 = (await addEffect("stranger", runId)).id;
    // A writer holds the goal's row. The goal is not found for a stranger before any of its rows
    // is touched, so neither stranger waits for that writer.
    const holder = openUntilReleased(
      (tx) => tx.$queryRaw`SELECT "id" FROM "goals" WHERE "id" = ${goalId} FOR UPDATE`,
    );
    await holder.done;
    try {
      for (const session of [sessionOf(bea), sessionOf(ada, otherSpace)]) {
        expect(
          await settlesWithin(stageAs(session, intentOf(goalId, batchId, "a1"), e1), 1_500),
        ).toEqual({ error: expect.any(IsolationError) });
      }
    } finally {
      holder.release();
    }
    await holder.pending;
    expect(await stored(goalId)).toEqual([]);
  });

  it("holds the goal's row while an earlier action is read back", async () => {
    const goalId = await addGoal("held-replay");
    const batchId = "b1";
    const runId = await addRun("held-replay");
    await addBatch(goalId, batchId, runId);
    const e1 = (await addEffect("held-replay", runId)).id;
    const intent = intentOf(goalId, batchId, "a1");
    expect(await stage(intent, e1)).toEqual({ id: "a1" });
    const reader = openUntilReleased((tx) => stageGoalActionIn(tx, intent, effectOf(e1)));
    await reader.done;
    const probe: [string, string[]] = [
      'SELECT 1 FROM "goals" WHERE "id" = $1 FOR KEY SHARE NOWAIT',
      [goalId],
    ];
    try {
      expect(await lockedNow(...probe)).toBe(true);
      // Reading the stored action is not kept waiting by the read-back.
      expect(await stored(goalId)).toHaveLength(1);
    } finally {
      reader.release();
    }
    expect(await reader.pending).toBe("a1");
    expect(await lockedNow(...probe)).toBe(false);
  });

  it("reads back an action whose effect is gone without naming another", async () => {
    const goalId = await addGoal("gone");
    const batchId = "b1";
    const runId = await addRun("gone");
    await addBatch(goalId, batchId, runId);
    const e1 = (await addEffect("gone-1", runId)).id;
    expect(await stage(intentOf(goalId, batchId, "a1"), e1)).toEqual({ id: "a1" });
    await system.externalEffect.delete({ where: { id: e1 } });
    expect((await stored(goalId)).map((row) => row.effectId)).toEqual([null]);

    // The same action with a new effect of the same run: read back, the mapping is not rewritten.
    const e2 = (await addEffect("gone-2", runId)).id;
    expect(await stage(intentOf(goalId, batchId, "a1"), e2)).toEqual({ id: "a1" });
    expect(await stored(goalId)).toEqual([
      {
        actionId: "a1",
        batchId,
        effectId: null,
        requestHash: HASH,
        intentRef: null,
        grantEpoch: 2n,
        connectionVersion: 3n,
        expiresAt: LIVE,
        waitMessageId: null,
        state: "approved",
        attempt: 0n,
        receiptRef: null,
      },
    ]);
  });

  it("leaves no action while the caller is open nor after it rolls back", async () => {
    const goalId = await addGoal("rollback");
    const batchId = "b1";
    await addBatch(goalId, batchId, await addRun("rollback"));
    const e1 = (await addEffect("rollback", run("rollback"))).id;
    const intent = intentOf(goalId, batchId, "a1");
    const caller = openUntilReleased(
      (tx) => stageGoalActionIn(tx, intent, effectOf(e1)),
      async () => {
        throw new Error("the caller failed after the action was staged");
      },
    );
    await caller.done;
    // Another connection sees nothing while the caller is open.
    expect(await stored(goalId)).toEqual([]);
    caller.release();
    await expect(caller.pending).rejects.toThrow("the caller failed after the action was staged");
    expect(await stored(goalId)).toEqual([]);

    // After the failure the same action stages and commits.
    expect(await stage(intent, e1)).toEqual({ id: "a1" });
    expect((await stored(goalId)).map((row) => row.actionId)).toEqual(["a1"]);
  });

  it("keeps the goal, the batch and the effect to the caller until it ends", async () => {
    const goalId = await addGoal("held");
    const batchId = "b1";
    await addBatch(goalId, batchId, await addRun("held"));
    const e1 = (await addEffect("held", run("held"))).id;
    const caller = openUntilReleased((tx) =>
      stageGoalActionIn(tx, intentOf(goalId, batchId, "a1"), effectOf(e1)),
    );
    await caller.done;
    // A writer of any of the three rows would change what was just checked, so it has to wait.
    // The goal is held for writers: the weakest row lock conflicts only with FOR UPDATE.
    const probes: Array<[string, string[]]> = [
      ['SELECT 1 FROM "goals" WHERE "id" = $1 FOR KEY SHARE NOWAIT', [goalId]],
      [
        'SELECT 1 FROM "goal_batches" WHERE "goalId" = $1 AND "batchId" = $2 FOR UPDATE NOWAIT',
        [goalId, batchId],
      ],
      ['SELECT 1 FROM "external_effects" WHERE "id" = $1 FOR UPDATE NOWAIT', [e1]],
    ];
    try {
      for (const [sql, values] of probes) expect(await lockedNow(sql, values), sql).toBe(true);
    } finally {
      caller.release();
    }
    expect(await caller.pending).toBe("a1");
    for (const [sql, values] of probes) expect(await lockedNow(sql, values), sql).toBe(false);
  });

  it("reads the batch and the effect only once a writer of either has finished", async () => {
    const goalId = await addGoal("writer");
    const batchId = "b1";
    const runId = await addRun("writer");
    await addBatch(goalId, batchId, runId);
    const e1 = (await addEffect("writer-1", runId)).id;
    const e2 = (await addEffect("writer-2", runId)).id;

    // A writer of the effect's request is still open: the attempt waits and reads what it wrote.
    const writer = openUntilReleased((tx) =>
      tx.externalEffect.update({ where: { id: e1 }, data: { request: OTHER_REQUEST } }),
    );
    await writer.done;
    const waiting = stage(intentOf(goalId, batchId, "a1"), e1);
    await untilOneWaits();
    writer.release();
    await writer.pending;
    expect(await waiting).toEqual({ error: expect.any(GoalActionConflictError) });
    expect(await stored(goalId)).toEqual([]);

    // A writer of the batch's run is still open: the attempt waits and finds no run of its own.
    const runner = openUntilReleased((tx) =>
      tx.goalBatch.update({
        where: { goalId_batchId: { goalId, batchId } },
        data: { runId: null },
      }),
    );
    await runner.done;
    const second = stage(intentOf(goalId, batchId, "a2"), e2);
    await untilOneWaits();
    runner.release();
    await runner.pending;
    expect(await second).toEqual({ error: expect.any(IsolationError) });
    expect(await stored(goalId)).toEqual([]);
  });

  it("holds one goal's actions to one writer, so two attempts find one record", async () => {
    const goalId = await addGoal("serial");
    const batchId = "b1";
    await addBatch(goalId, batchId, await addRun("serial"));
    const e1 = (await addEffect("serial", run("serial"))).id;
    const intent = intentOf(goalId, batchId, "a1");
    const first = openUntilReleased((tx) => stageGoalActionIn(tx, intent, effectOf(e1)));
    await first.done;
    // The second attempt starts while the first still holds the goal, and ends after it.
    const second = stage(intent, e1);
    await untilOneWaits();
    first.release();
    expect(await first.pending).toBe("a1");
    expect(await second).toEqual({ id: "a1" });
    expect(await Promise.all([stage(intent, e1), stage(intent, e1)])).toEqual([
      { id: "a1" },
      { id: "a1" },
    ]);
    expect((await stored(goalId)).map((row) => row.actionId)).toEqual(["a1"]);
  });

  it("stages for the goal's own member and for the system, and for nobody else", async () => {
    const goalId = await addGoal("scope");
    const batchId = "b1";
    await addBatch(goalId, batchId, await addRun("scope"));
    const e1 = (await addEffect("scope-1", run("scope"))).id;
    const e2 = (await addEffect("scope-2", run("scope"))).id;
    expect(await stageAs(sessionOf(ada), intentOf(goalId, batchId, "a1"), e1)).toEqual({
      id: "a1",
    });
    // Another member of the Space, and the owner in another Space.
    expect(await stageAs(sessionOf(bea), intentOf(goalId, batchId, "a2"), e2)).toEqual({
      error: expect.any(IsolationError),
    });
    expect(await stageAs(sessionOf(ada, otherSpace), intentOf(goalId, batchId, "a2"), e2)).toEqual({
      error: expect.any(IsolationError),
    });
    expect(await stage(intentOf(goalId, batchId, "a3"), e2)).toEqual({ id: "a3" });
    // A goal that does not exist is not found, from a member and from the system.
    const missing = goal("missing");
    expect(await stageAs(sessionOf(ada), intentOf(missing, batchId, "a1"), e1)).toEqual({
      error: expect.any(IsolationError),
    });
    expect(await stage(intentOf(missing, batchId, "a1"), e1)).toEqual({
      error: expect.any(IsolationError),
    });
    expect((await stored(goalId)).map((row) => [row.actionId, row.effectId])).toEqual([
      ["a1", e1],
      ["a3", e2],
    ]);
  });
});
