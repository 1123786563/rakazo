import { randomUUID } from "node:crypto";
import { ClientError } from "@rakazo/core";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import type { PrismaClient } from "../database/client.js";
import { createDb } from "../database/client.js";
import { asSystem, runAsSystem, runAsTenant } from "../database/row-security.js";
import { IsolationError } from "../database/scope.js";
import type { GoalHistoryCursor } from "./history.js";
import { readGoalHistory } from "./history.js";
import { IdempotencyConflictError } from "./journal.js";
import { listGoals } from "./list.js";
import type { ReadScope } from "./read-position.js";
import { FutureResultError, InvalidResultVersionError, markResultReadIn } from "./read-position.js";
import type { GoalSession } from "./scope.js";

const databaseUrl = process.env.DATABASE_URL;
const describePostgres = process.env.VERIFY_DATABASE && databaseUrl ? describe : describe.skip;

type Member = { userId: string; membershipId: string; threadId: string };

type StoredGoal = {
  readVersion: bigint | null;
  resultVersion: bigint;
  revision: bigint;
  checkpointVersion: bigint;
  generation: bigint;
  grantEpoch: bigint;
  phase: string;
  ownerId: string;
  spaceId: string;
  membershipId: string;
  threadId: string | null;
  botId: string | null;
};

type StoredReceipt = {
  commandKey: string;
  revision: bigint;
  inputHash: string;
  actorKind: string;
  disposition: string;
  subjectRef: string | null;
};

const EXPIRES = new Date("2026-01-15T12:00:00.000Z");
const DELIVERY_KEY = "dk1:2:g11:2u13:inbox";

describePostgres("markResultReadIn (PostgreSQL)", () => {
  const suffix = randomUUID();
  const organization = `goal-read-org-${suffix}`;
  const space = `goal-read-space-${suffix}`;
  const otherSpace = `goal-read-other-${suffix}`;
  const reason = "goal read position test";
  let db: ReturnType<typeof createDb>;
  let prisma: PrismaClient;
  let system: PrismaClient;
  let botId = "";
  let ada: Member;
  let bea: Member;
  let cy: Member;
  const userIds: string[] = [];

  const addMember = async (name: string): Promise<{ userId: string }> => {
    const userId = `goal-read-${name}-${suffix}`;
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

  // A member instance in a Space, with its private chat with that Space's bot.
  const join = async (
    user: { userId: string },
    spaceId = space,
    chatBotId = botId,
  ): Promise<Member> => {
    const membership = await system.spaceMember.create({
      data: {
        id: randomUUID(),
        organizationId: organization,
        spaceId,
        userId: user.userId,
        role: "owner",
        createdAt: new Date(),
      },
    });
    const thread = await system.thread.create({
      data: {
        spaceId,
        userId: user.userId,
        memberBotId: chatBotId,
        memberUserId: user.userId,
      },
    });
    return { userId: user.userId, membershipId: membership.id, threadId: thread.id };
  };

  // A member who left comes back as a new member instance; the chat stays the one of bot and member.
  const rejoin = async (member: Member): Promise<Member> => {
    const membership = await system.spaceMember.create({
      data: {
        id: randomUUID(),
        organizationId: organization,
        spaceId: space,
        userId: member.userId,
        role: "owner",
        createdAt: new Date(),
      },
    });
    return { userId: member.userId, membershipId: membership.id, threadId: member.threadId };
  };

  const sessionOf = (member: Member, spaceId = space): GoalSession => ({
    userId: member.userId,
    spaceId,
  });
  const scopeOf = (member: Member, goalId: string, spaceId = space): ReadScope => ({
    ...sessionOf(member, spaceId),
    goalId,
  });

  // A goal created under the member instance and chat it names, with no result published yet.
  const newGoal = async (name: string, member: Member = ada): Promise<string> => {
    const id = `goal-read-${name}-${suffix}`;
    await system.goal.create({
      data: {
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
      },
    });
    return id;
  };

  // The owner's result is published: the goal's result version moves one step at a time.
  const publish = async (goalId: string, steps: number) => {
    for (let step = 0; step < steps; step++) {
      await system.$executeRaw`
        UPDATE "goals" SET "resultVersion" = "resultVersion" + 1 WHERE "id" = ${goalId}
      `;
    }
  };

  const addFrozenAction = async (
    goalId: string,
    actionId: string,
    state: "pending" | "uncertain",
  ) => {
    const batchId = "b1";
    const batch = await system.goalBatch.findUnique({
      where: { goalId_batchId: { goalId, batchId } },
    });
    if (!batch) {
      await system.goalBatch.create({
        data: { goalId, batchId, runId: null, generation: 1n, state: "open" },
      });
    }
    await system.goalAction.create({
      data: {
        goalId,
        actionId,
        batchId,
        effectId: null,
        requestHash: `hash-${actionId}`,
        grantEpoch: 1n,
        connectionVersion: 1n,
        expiresAt: EXPIRES,
        waitMessageId: `${goalId}-msg-${actionId}`,
        intentRef: `preview-${actionId}`,
        state,
        attempt: 0n,
        receiptRef: null,
      },
    });
  };

  // A delivery of result 2 whose send was never confirmed: it stays uncertain whatever is read.
  const addUncertainDelivery = async (goalId: string) => {
    await system.$executeRaw`
      INSERT INTO "goal_outbox"
        ("goalId", "deliveryKey", "recipientKey", "channel", "generation", "grantEpoch",
         "actionId", "bodyRef", "payloadHash", "notBefore", "state", "attempt", "leaseUntil",
         "receiptRef")
      VALUES (${goalId}, ${DELIVERY_KEY}, ${"u1"}, ${"inbox"}, 1, 1, NULL, NULL, ${"hash-2"},
              ${EXPIRES}, ${"uncertain"}, 0, NULL, NULL)
    `;
  };

  // A read as the signed-in member sends it: inside their own context and transaction.
  const markAs = (session: GoalSession, scope: ReadScope, version: string): Promise<bigint> =>
    runAsTenant(session, () =>
      prisma.$transaction((tx) => markResultReadIn(tx, scope, version), { timeout: 20_000 }),
    );
  const mark = (member: Member, goalId: string, version: string, spaceId = space) =>
    markAs(sessionOf(member, spaceId), scopeOf(member, goalId, spaceId), version);

  // The same request from a caller that catches the refusal inside its transaction and commits.
  const markAndKeep = (scope: ReadScope, version: string): Promise<unknown> =>
    runAsTenant({ userId: scope.userId, spaceId: scope.spaceId }, () =>
      prisma.$transaction(
        async (tx) => {
          try {
            return { position: await markResultReadIn(tx, scope, version) };
          } catch (error) {
            return { error };
          }
        },
        { timeout: 20_000 },
      ),
    ).then((outcome) => ("error" in outcome ? outcome.error : outcome.position));

  // The stored rows, read from a second pool that ran no request, as the system context.
  const stored = (goalId: string) => {
    const other = createDb(databaseUrl!);
    return runAsSystem(reason, async () => {
      const [goal] = await other.prisma.$queryRaw<StoredGoal[]>`
        SELECT "readVersion", "resultVersion", "revision", "checkpointVersion", "generation",
               "grantEpoch", "phase", "ownerId", "spaceId", "membershipId", "threadId", "botId"
        FROM "goals" WHERE "id" = ${goalId}
      `;
      const receipts = await other.prisma.goalJournal.findMany({
        where: { goalId },
        orderBy: [{ revision: "asc" }, { commandKey: "asc" }],
        select: {
          commandKey: true,
          revision: true,
          inputHash: true,
          actorKind: true,
          disposition: true,
          subjectRef: true,
        },
      });
      const actions = await other.prisma.$queryRaw<Array<{ actionId: string; state: string }>>`
        SELECT "actionId", "state" FROM "goal_actions" WHERE "goalId" = ${goalId}
        ORDER BY "actionId"
      `;
      const outbox = await other.prisma.$queryRaw<
        Array<{ deliveryKey: string; channel: string; state: string }>
      >`
        SELECT "deliveryKey", "channel", "state" FROM "goal_outbox" WHERE "goalId" = ${goalId}
        ORDER BY "deliveryKey", "channel"
      `;
      return { goal: goal!, receipts, actions, outbox };
    }).finally(() => Promise.all([other.prisma.$disconnect(), other.pool.end()]));
  };

  const unchangedGoal = (published: bigint, member: Member = ada) => ({
    readVersion: null,
    resultVersion: published,
    revision: 1n,
    checkpointVersion: 0n,
    generation: 1n,
    grantEpoch: 1n,
    phase: "idle",
    ownerId: member.userId,
    spaceId: space,
    membershipId: member.membershipId,
    threadId: member.threadId,
    botId,
  });

  const receipt = (version: string, actorKind = "member") => ({
    commandKey: `read:${version.padStart(19, "0")}`,
    revision: 1n,
    actorKind,
    disposition: "read",
    subjectRef: `result:${version}`,
  });

  // The receipts without their digests; every digest is checked as a sha256 hex where it matters.
  const withoutHash = (rows: StoredReceipt[]) =>
    rows.map(({ inputHash: _inputHash, ...rest }) => rest);

  beforeAll(async () => {
    db = createDb(databaseUrl!);
    prisma = db.prisma;
    system = asSystem(prisma);
    const now = new Date();
    await system.organization.create({
      data: { id: organization, name: "Goal read", slug: organization, createdAt: now },
    });
    await system.space.create({ data: { id: space, organizationId: organization, name: "Goals" } });
    await system.space.create({
      data: { id: otherSpace, organizationId: organization, name: "Other" },
    });
    const adaUser = await addMember("ada");
    const beaUser = await addMember("bea");
    const cyUser = await addMember("cy");
    botId = (
      await system.bot.create({
        data: { spaceId: space, userId: adaUser.userId, name: "Planner", color: "blue" },
      })
    ).id;
    ada = await join(adaUser);
    bea = await join(beaUser);
    cy = await join(cyUser);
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

  it("marks 2, then 1, then 2 again: the position stays at 2, one receipt records the first advance, and nothing else moves", async () => {
    const goalId = await newGoal("sequence");
    await publish(goalId, 2);
    await addFrozenAction(goalId, "a1", "pending");
    await addUncertainDelivery(goalId);

    expect(await mark(ada, goalId, "2")).toBe(2n);
    expect(await mark(ada, goalId, "1")).toBe(2n);
    expect(await mark(ada, goalId, "2")).toBe(2n);

    // A second connection reads back what the commits left.
    const after = await stored(goalId);
    expect(after.goal).toEqual({ ...unchangedGoal(2n), readVersion: 2n });
    expect(withoutHash(after.receipts)).toEqual([receipt("2")]);
    expect(after.receipts[0]!.inputHash).toMatch(/^[0-9a-f]{64}$/);
    expect(after.actions).toEqual([{ actionId: "a1", state: "pending" }]);
    expect(after.outbox).toEqual([
      { deliveryKey: DELIVERY_KEY, channel: "inbox", state: "uncertain" },
    ]);

    // The signed-in owner reads their own position back under row-level security.
    expect(
      await runAsTenant(sessionOf(ada), () =>
        prisma.goal.findUnique({ where: { id: goalId }, select: { readVersion: true } }),
      ),
    ).toEqual({ readVersion: 2n });
  });

  it("advances one version at a time and keeps one receipt for each real advance", async () => {
    const goalId = await newGoal("stepwise");
    await publish(goalId, 2);

    expect(await mark(ada, goalId, "1")).toBe(1n);
    expect(await mark(ada, goalId, "2")).toBe(2n);
    expect(await mark(ada, goalId, "2")).toBe(2n);

    const after = await stored(goalId);
    expect(after.goal.readVersion).toBe(2n);
    expect(withoutHash(after.receipts)).toEqual([receipt("1"), receipt("2")]);
  });

  it("refuses a version the goal has not published and keeps the position and receipts as they were", async () => {
    const goalId = await newGoal("future");
    await publish(goalId, 2);

    const error = await markAndKeep(scopeOf(ada, goalId), "3");
    expect(error).toBeInstanceOf(FutureResultError);
    expect(error).toBeInstanceOf(ClientError);
    expect(error).toMatchObject({ kind: "CONFLICT", code: "future_result" });
    await expect(mark(ada, goalId, "3")).rejects.toBeInstanceOf(FutureResultError);

    const after = await stored(goalId);
    expect(after.goal).toEqual(unchangedGoal(2n));
    expect(after.receipts).toEqual([]);
  });

  it("refuses non-positive and malformed versions without touching the goal", async () => {
    const goalId = await newGoal("invalid");
    await publish(goalId, 1);

    for (const version of ["0", "-1", "01", "1.5", "", " 1", "1 ", "abc", "9223372036854775808"]) {
      await expect(mark(ada, goalId, version)).rejects.toBeInstanceOf(InvalidResultVersionError);
      await expect(mark(ada, goalId, version)).rejects.toMatchObject({
        kind: "BAD_REQUEST",
        code: "invalid_result_version",
      });
    }

    const after = await stored(goalId);
    expect(after.goal).toEqual(unchangedGoal(1n));
    expect(after.receipts).toEqual([]);
  });

  it("refuses another member and another Space, leaving the position and receipts as they were", async () => {
    const goalId = await newGoal("others");
    await publish(goalId, 1);

    // Another member of the same Space cannot mark the owner's result read.
    await expect(mark(bea, goalId, "1")).rejects.toBeInstanceOf(IsolationError);
    // The owner in another Space she belongs to cannot reach the goal there.
    await expect(mark(ada, goalId, "1", otherSpace)).rejects.toBeInstanceOf(IsolationError);

    const after = await stored(goalId);
    expect(after.goal).toEqual(unchangedGoal(1n));
    expect(after.receipts).toEqual([]);
  });

  it("refuses a member who left the Space, and the new member instance after rejoining", async () => {
    const goalId = await newGoal("left", cy);
    await publish(goalId, 2);
    expect(await mark(cy, goalId, "1")).toBe(1n);

    // The member instance the goal was created under leaves the Space.
    await system.spaceMember.delete({ where: { id: cy.membershipId } });
    await expect(mark(cy, goalId, "2")).rejects.toBeInstanceOf(IsolationError);

    // Rejoining creates a new member instance and a new chat: the goal still names the old one.
    const rejoined = await rejoin(cy);
    await expect(mark(rejoined, goalId, "2")).rejects.toBeInstanceOf(IsolationError);

    const after = await stored(goalId);
    expect(after.goal).toEqual({ ...unchangedGoal(2n, cy), readVersion: 1n });
    expect(withoutHash(after.receipts)).toEqual([receipt("1")]);
  });

  it("marks with the system context on the owner's behalf and records the system actor", async () => {
    const goalId = await newGoal("system");
    await publish(goalId, 1);

    const position = await runAsSystem(reason, () =>
      prisma.$transaction((tx) => markResultReadIn(tx, scopeOf(ada, goalId), "1"), {
        timeout: 20_000,
      }),
    );
    expect(position).toBe(1n);

    const after = await stored(goalId);
    expect(after.goal.readVersion).toBe(1n);
    expect(withoutHash(after.receipts)).toEqual([receipt("1", "system")]);
  });

  it("from a second connection as another member, marking a future version 3 changes neither version, position, delivery nor approval", async () => {
    const goalId = await newGoal("second-connection");
    await publish(goalId, 2);
    await addFrozenAction(goalId, "a1", "pending");
    await addUncertainDelivery(goalId);

    const other = createDb(databaseUrl!);
    try {
      await expect(
        runAsTenant(sessionOf(bea), () =>
          other.prisma.$transaction((tx) => markResultReadIn(tx, scopeOf(bea, goalId), "3"), {
            timeout: 20_000,
          }),
        ),
      ).rejects.toBeInstanceOf(IsolationError);
    } finally {
      await Promise.all([other.prisma.$disconnect(), other.pool.end()]);
    }
    // The owner asking for the unpublished version 3 is refused too.
    await expect(mark(ada, goalId, "3")).rejects.toBeInstanceOf(FutureResultError);

    // The three observations stay independent: published version, read position, delivery, approval.
    const after = await stored(goalId);
    expect(after.goal).toEqual(unchangedGoal(2n));
    expect(after.receipts).toEqual([]);
    expect(after.actions).toEqual([{ actionId: "a1", state: "pending" }]);
    expect(after.outbox).toEqual([
      { deliveryKey: DELIVERY_KEY, channel: "inbox", state: "uncertain" },
    ]);
  });

  it("never turns an uncertain delivery or an uncertain action into a success, nor answers a pending approval", async () => {
    const goalId = await newGoal("uncertain");
    await publish(goalId, 2);
    await addFrozenAction(goalId, "a1", "pending");
    await addFrozenAction(goalId, "a2", "uncertain");
    await addUncertainDelivery(goalId);

    expect(await mark(ada, goalId, "2")).toBe(2n);

    const after = await stored(goalId);
    expect(after.goal.readVersion).toBe(2n);
    expect(withoutHash(after.receipts)).toEqual([receipt("2")]);
    expect(after.actions).toEqual([
      { actionId: "a1", state: "pending" },
      { actionId: "a2", state: "uncertain" },
    ]);
    expect(after.outbox).toEqual([
      { deliveryKey: DELIVERY_KEY, channel: "inbox", state: "uncertain" },
    ]);
  });

  it("rolls back both the position and its receipt when the transaction fails after the read", async () => {
    const goalId = await newGoal("rollback");
    await publish(goalId, 1);

    await expect(
      runAsTenant(sessionOf(ada), () =>
        prisma.$transaction(
          async (tx) => {
            const position = await markResultReadIn(tx, scopeOf(ada, goalId), "1");
            expect(position).toBe(1n);
            throw new Error("failure after the read");
          },
          { timeout: 20_000 },
        ),
      ),
    ).rejects.toThrow("failure after the read");

    const after = await stored(goalId);
    expect(after.goal).toEqual(unchangedGoal(1n));
    expect(after.receipts).toEqual([]);
  });

  it("a refusal the caller catches and commits leaves no position and no receipt", async () => {
    const goalId = await newGoal("caught");
    await publish(goalId, 1);

    const error = await markAndKeep(scopeOf(ada, goalId), "2");
    expect(error).toBeInstanceOf(FutureResultError);

    const after = await stored(goalId);
    expect(after.goal).toEqual(unchangedGoal(1n));
    expect(after.receipts).toEqual([]);
  });

  it("two connections marking at once end at the greater version with one receipt per advance", async () => {
    const goalId = await newGoal("concurrent");
    await publish(goalId, 2);

    const [one, two] = await Promise.all([mark(ada, goalId, "1"), mark(ada, goalId, "2")]);
    expect(one === 1n || one === 2n).toBe(true);
    expect(two).toBe(2n);

    const after = await stored(goalId);
    expect(after.goal.readVersion).toBe(2n);
    const keys = after.receipts.map((row) => row.commandKey);
    expect(keys).toContain("read:0000000000000000002");
    expect(new Set(keys).size).toBe(keys.length);
    expect(
      keys.every((key) => key === "read:0000000000000000001" || key === "read:0000000000000000002"),
    ).toBe(true);
  });

  // Keeps a rejection from going unhandled while the test waits on a barrier.
  const track = <T>(work: Promise<T>): Promise<T> => {
    work.catch(() => undefined);
    return work;
  };

  // Waits until PostgreSQL itself shows a session waiting for a lock `holder` holds.
  const waitForBlockedOn = async (holder: number, what: string) => {
    const monitor = await db.pool.connect();
    try {
      await vi.waitFor(
        async () => {
          const { rows } = await monitor.query(
            "SELECT pid FROM pg_stat_activity WHERE wait_event_type = 'Lock' AND pg_blocking_pids(pid) @> ARRAY[$1::int]",
            [holder],
          );
          if (!rows[0]) throw new Error(`timed out waiting for ${what} to block on ${holder}`);
        },
        { interval: 100, timeout: 10_000 },
      );
    } finally {
      monitor.release();
    }
  };

  it("refuses a goal handed to another member while the read waits for its lock", async () => {
    const goalId = await newGoal("reassigned");
    await publish(goalId, 1);

    const holder = await runAsSystem(reason, () => db.pool.connect());
    let reading: Promise<bigint>;
    try {
      await holder.query("BEGIN");
      await holder.query('SELECT "id" FROM "goals" WHERE "id" = $1 FOR UPDATE', [goalId]);
      const { rows: own } = await holder.query<{ pid: number }>("SELECT pg_backend_pid() AS pid");
      reading = track(mark(ada, goalId, "1"));
      await waitForBlockedOn(own[0]!.pid, "the read");

      // The goal is handed to Bea with her member instance and chat, under the held lock.
      await holder.query(
        'UPDATE "goals" SET "ownerId" = $1, "membershipId" = $2, "threadId" = $3 WHERE "id" = $4',
        [bea.userId, bea.membershipId, bea.threadId, goalId],
      );
      await holder.query("COMMIT");
    } finally {
      await holder.query("ROLLBACK").catch(() => undefined);
      holder.release();
    }

    await expect(reading).rejects.toBeInstanceOf(IsolationError);
    const after = await stored(goalId);
    expect(after.goal.ownerId).toBe(bea.userId);
    expect(after.goal.readVersion).toBeNull();
    expect(after.receipts).toEqual([]);
  });

  it("refuses a scope that names no goal, member or Space", async () => {
    const goalId = await newGoal("blank");
    await publish(goalId, 1);

    await expect(mark(ada, "", "1")).rejects.toBeInstanceOf(TypeError);
    await expect(
      markAs({ userId: "", spaceId: space }, { goalId, userId: "", spaceId: space }, "1"),
    ).rejects.toBeInstanceOf(TypeError);
    await expect(
      markAs({ userId: ada.userId, spaceId: "" }, { goalId, userId: ada.userId, spaceId: "" }, "1"),
    ).rejects.toBeInstanceOf(TypeError);
  });

  it("orders its receipts by version so a history cursor never skips a later receipt", async () => {
    const goalId = await newGoal("history");
    await publish(goalId, 10);
    const session = sessionOf(ada);
    const page = (cursor: GoalHistoryCursor | null, limit: number) =>
      runAsTenant(session, () =>
        prisma.$transaction((tx) => readGoalHistory(tx, session, goalId, cursor, limit)),
      );

    await mark(ada, goalId, "8");
    await mark(ada, goalId, "9");
    const first = await page(null, 1);
    expect(first.rows.map((row) => row.reference)).toEqual(["result:8"]);
    expect(first.nextCursor).not.toBeNull();

    await mark(ada, goalId, "10");
    const rest = await page(first.nextCursor, 10);
    expect(rest.rows.map((row) => row.reference)).toEqual(["result:9", "result:10"]);
    const all = await page(null, 10);
    expect(all.rows.map((row) => row.reference)).toEqual(["result:8", "result:9", "result:10"]);
  });

  it("leaves the goal's updatedAt and revision as they were", async () => {
    const goalId = await newGoal("unchanged-timestamp");
    await publish(goalId, 2);
    await system.goal.update({
      where: { id: goalId },
      data: { updatedAt: new Date("2001-01-01T00:00:00Z") },
    });
    const read = () =>
      system.goal.findUniqueOrThrow({
        where: { id: goalId },
        select: { updatedAt: true, revision: true, readVersion: true },
      });
    const before = await read();
    expect(before.readVersion).toBeNull();

    expect(await mark(ada, goalId, "2")).toBe(2n);

    expect(await read()).toEqual({ ...before, readVersion: 2n });
  });

  it("keeps a list cursor usable when an older goal is marked read", async () => {
    const owner = await join(await addMember("sort"));
    const older = await newGoal("older", owner);
    const newer = await newGoal("newer", owner);
    await publish(older, 1);
    await system.goal.update({
      where: { id: older },
      data: { updatedAt: new Date("2001-01-01T00:00:00Z") },
    });
    await system.goal.update({
      where: { id: newer },
      data: { updatedAt: new Date("2002-01-01T00:00:00Z") },
    });
    const session = sessionOf(owner);
    const page = (cursor: string | null) =>
      runAsTenant(session, () =>
        prisma.$transaction((tx) => listGoals(tx, session, "all", cursor, 1)),
      );
    const first = await page(null);
    expect(first.items.map((row) => row.id)).toEqual([newer]);
    expect(first.nextCursor).not.toBeNull();

    expect(await mark(owner, older, "1")).toBe(1n);

    expect((await page(first.nextCursor)).items.map((row) => row.id)).toEqual([older]);
    expect((await page(null)).items.map((row) => row.id)).toEqual([newer]);
  });

  const recordOther = (goalId: string, commandKey: string) =>
    runAsTenant(sessionOf(ada), () =>
      prisma.$transaction((tx) =>
        tx.goalJournal.create({
          data: {
            goalId,
            commandKey,
            revision: 1n,
            inputHash: "0".repeat(64),
            actorKind: "member",
            disposition: "other",
          },
        }),
      ),
    );

  it("is not blocked by a record under the plain version key", async () => {
    const goalId = await newGoal("plain-key");
    await recordOther(goalId, "read:2");
    await publish(goalId, 2);

    expect(await mark(ada, goalId, "2")).toBe(2n);

    const after = await stored(goalId);
    expect(after.receipts).toContainEqual(
      expect.objectContaining({ commandKey: "read:0000000000000000002", disposition: "read" }),
    );
  });

  it("refuses cleanly and changes nothing when a record already holds the receipt's key", async () => {
    const goalId = await newGoal("occupied-key");
    await recordOther(goalId, "read:0000000000000000002");
    await publish(goalId, 2);
    const before = await stored(goalId);
    expect(before.receipts).toHaveLength(1);

    await expect(mark(ada, goalId, "2")).rejects.toBeInstanceOf(IdempotencyConflictError);
    expect(await markAndKeep(scopeOf(ada, goalId), "2")).toBeInstanceOf(IdempotencyConflictError);

    const after = await stored(goalId);
    expect(after.goal.readVersion).toBeNull();
    expect(after.receipts).toEqual(before.receipts);
  });
});
