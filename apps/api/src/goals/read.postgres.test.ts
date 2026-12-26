import { randomUUID } from "node:crypto";
import type { ClientErrorKind } from "@rakazo/core";
import { ClientError } from "@rakazo/core";
import type { DbContext, GoalSession, PrismaClient } from "@rakazo/db";
import {
  asSystem,
  createDb,
  currentDbContext,
  runAsTenant,
  THREAD_LOCK_TRANSACTION_OPTIONS,
} from "@rakazo/db";
import { readGoalHistory } from "@rakazo/db/goal-queries";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type {
  GoalGetQuery,
  GoalHistoryQuery,
  GoalListQuery,
  GoalReadPorts,
  GoalReads,
} from "./read.js";
import { createGoalReads, goalReadPorts } from "./read.js";

const enabled = process.env.VERIFY_DATABASE === "1" && Boolean(process.env.DATABASE_URL);
/** The largest revision a reader may name, the bound the wire contract also uses. */
const MAX_REVISION = "9223372036854775807";

/** A query as a client that ignores the declared types sends it. */
const untyped = <T>(query: Record<string, unknown>): T => query as T;

/** Whether a read refused with a client error of this kind, code and, when given, message. */
const refusedWith =
  (kind: ClientErrorKind, code: string = kind, message?: string) =>
  (error: unknown): boolean =>
    error instanceof ClientError &&
    error.kind === kind &&
    error.code === code &&
    (message === undefined || error.message === message);

const notFound = refusedWith("NOT_FOUND", "NOT_FOUND", "Resource not found");
const unsigned = refusedWith("UNAUTHORIZED", "UNAUTHORIZED", "Sign in to read goals");
const invalidRevision = refusedWith(
  "BAD_REQUEST",
  "BAD_REQUEST",
  "Use a revision from 1 to 9223372036854775807",
);
const noGoalId = refusedWith("BAD_REQUEST", "BAD_REQUEST", "A goal id is required");
const invalidGoalId = refusedWith("BAD_REQUEST", "BAD_REQUEST", "That goal id is not valid");
const invalidLimit = refusedWith("BAD_REQUEST", "invalid_limit");
const invalidListCursor = refusedWith("BAD_REQUEST", "invalid_cursor");
const invalidHistoryCursor = refusedWith(
  "BAD_REQUEST",
  "invalid_cursor",
  "The cursor is not valid for this history.",
);

/** How a refusal reads to the caller: its class, kind, code and message. */
const refusalOf = (error: unknown) => {
  expect(error).toBeInstanceOf(ClientError);
  const refusal = error as ClientError;
  return {
    errorClass: refusal.constructor.name,
    kind: refusal.kind,
    code: refusal.code,
    message: refusal.message,
  };
};

/** One receipt as the caller sees it. The fixture records every receipt as a system actor. */
const receipt = (revision: bigint, order: number, op: string) => ({
  revision,
  order,
  op,
  at: expect.any(Date),
  actor: "system",
  reason: null,
  ruleVersion: null,
  reference: null,
});

describe.skipIf(!enabled)("goal reads (PostgreSQL)", () => {
  const suffix = randomUUID();
  const organizationId = `goal-read-org-${suffix}`;
  const spaceId = `goal-read-space-${suffix}`;
  const elsewhereId = `goal-read-elsewhere-${suffix}`;
  const adaUserId = `goal-read-ada-${suffix}`;
  const beaUserId = `goal-read-bea-${suffix}`;
  const cyUserId = `goal-read-cy-${suffix}`;
  const main = `goal-read-main-${suffix}`;
  const newer = `goal-read-newer-${suffix}`;
  const older = `goal-read-older-${suffix}`;
  const writeback = `goal-read-writeback-${suffix}`;
  // A goal's first receipt is its creation, keyed by the command that created it.
  const created = (goalId: string) => `cmd-create-${goalId}`;
  const pauseKey = `cmd-pause-${suffix}`;
  const resumeKey = `cmd-resume-${suffix}`;
  const ada: GoalSession = { userId: adaUserId, spaceId };
  const bea: GoalSession = { userId: beaUserId, spaceId };
  const cy: GoalSession = { userId: cyUserId, spaceId };
  const reason = "goal read test";
  const at = (minutes: number): Date =>
    new Date(Date.parse("2026-01-15T09:00:00Z") + minutes * 60_000);
  let db: ReturnType<typeof createDb>;
  let readDb: ReturnType<typeof createDb>;
  let system: PrismaClient;
  let ports: GoalReadPorts;
  let reads: GoalReads;

  /** `main` as its owner sees it. The fixture binds no source to it. */
  const snapshotOf = (revision: bigint, phase: string) => ({
    unchanged: false,
    snapshot: { id: main, revision, phase, displayTitle: null, sources: [] },
  });

  /** A stored goal row, read on the fixture's own connection. */
  const stored = (goalId: string) =>
    system.goal.findUniqueOrThrow({
      where: { id: goalId },
      select: { revision: true, phase: true, updatedAt: true },
    });

  beforeAll(async () => {
    const url = process.env.DATABASE_URL!;
    // Every read below runs on another connection than the writes it reads back.
    db = createDb(url);
    readDb = createDb(url);
    system = asSystem(db.prisma, reason);
    ports = goalReadPorts(readDb.prisma);
    reads = createGoalReads(ports);

    const now = new Date();
    await system.organization.create({
      data: { id: organizationId, name: "Goal reads", slug: organizationId, createdAt: now },
    });
    await system.space.create({ data: { id: spaceId, organizationId, name: "Goals" } });
    // A second Space of the same organization that only bea belongs to.
    await system.space.create({ data: { id: elsewhereId, organizationId, name: "Elsewhere" } });
    for (const userId of [adaUserId, beaUserId, cyUserId]) {
      await system.user.create({
        data: { id: userId, name: "Reader", email: `${userId}@example.test`, emailVerified: false },
      });
      await system.member.create({
        data: { id: randomUUID(), organizationId, userId, role: "owner", createdAt: now },
      });
      await system.spaceMember.create({
        data: {
          id: randomUUID(),
          organizationId,
          spaceId,
          userId,
          role: "owner",
          createdAt: now,
        },
      });
    }
    await system.spaceMember.create({
      data: {
        id: randomUUID(),
        organizationId,
        spaceId: elsewhereId,
        userId: beaUserId,
        role: "owner",
        createdAt: now,
      },
    });
    const botId = (
      await system.bot.create({
        data: { spaceId, userId: adaUserId, name: "Planner", color: "blue" },
      })
    ).id;
    // Each goal owner's own chat with the planner. bea owns no goal and needs none.
    const chatOf = async (userId: string) => {
      const membership = await system.spaceMember.findFirstOrThrow({
        where: { spaceId, userId },
        select: { id: true },
      });
      const thread = await system.thread.create({
        data: { spaceId, userId, memberBotId: botId, memberUserId: userId },
      });
      return { membershipId: membership.id, threadId: thread.id };
    };
    const adaChat = await chatOf(adaUserId);
    const cyChat = await chatOf(cyUserId);

    // A goal and the receipt of its creation, as the create entry writes them.
    const seedGoal = async (goal: {
      id: string;
      ownerId: string;
      chat: { membershipId: string; threadId: string };
    }) => {
      const digest = `hash-${goal.id}`;
      await system.goal.create({
        data: {
          id: goal.id,
          spaceId,
          ownerId: goal.ownerId,
          membershipId: goal.chat.membershipId,
          botId,
          threadId: goal.chat.threadId,
          creationKey: created(goal.id),
          creationHash: digest,
          instructionRef: `instruction-${goal.id}`,
          policyRef: `policy-${goal.id}`,
          phase: "idle",
          revision: 1n,
        },
      });
      await system.goalJournal.create({
        data: {
          goalId: goal.id,
          commandKey: created(goal.id),
          revision: 1n,
          inputHash: digest,
          actorKind: "system",
          disposition: "idle",
        },
      });
    };
    for (const goal of [
      { id: main, ownerId: adaUserId, chat: adaChat },
      { id: newer, ownerId: adaUserId, chat: adaChat },
      { id: older, ownerId: adaUserId, chat: adaChat },
      // cy's goal belongs to no other case, so writing to it changes nothing another case reads.
      { id: writeback, ownerId: cyUserId, chat: cyChat },
    ]) {
      await seedGoal(goal);
    }
    for (const [id, when] of [
      [newer, at(10)],
      [older, at(0)],
    ] as const) {
      await system.goal.update({ where: { id }, data: { updatedAt: when } });
    }
    for (const row of [
      { commandKey: pauseKey, revision: 2n, disposition: "paused" },
      { commandKey: resumeKey, revision: 3n, disposition: "running" },
    ]) {
      await system.goalJournal.create({
        data: {
          goalId: main,
          commandKey: row.commandKey,
          revision: row.revision,
          inputHash: `raw-${row.commandKey}`,
          actorKind: "system",
          disposition: row.disposition,
        },
      });
    }
    await system.goal.update({
      where: { id: main },
      data: { phase: "running", revision: 3n },
    });
  });

  afterAll(async () => {
    if (!db) return;
    try {
      await system.goal.deleteMany({ where: { spaceId: { in: [spaceId, elsewhereId] } } });
      await system.organization.deleteMany({ where: { id: organizationId } });
      await system.user.deleteMany({ where: { id: { in: [adaUserId, beaUserId, cyUserId] } } });
    } finally {
      await db.prisma.$disconnect();
      await db.pool.end();
      await readDb?.prisma.$disconnect();
      await readDb?.pool.end();
    }
  });

  it("pages the owner's goals and one goal's receipts, and reads back the same goal", async () => {
    const first = await reads.list(ada, { limit: 2 });
    expect(first.items).toEqual([
      { id: main, revision: 3n, phase: "running", displayTitle: null, updatedAt: expect.any(Date) },
      { id: newer, revision: 1n, phase: "idle", displayTitle: null, updatedAt: at(10) },
    ]);
    expect(first.nextCursor).toEqual(expect.any(String));

    const second = await reads.list(ada, { limit: 2, after: first.nextCursor });
    expect(second).toEqual({
      items: [{ id: older, revision: 1n, phase: "idle", displayTitle: null, updatedAt: at(0) }],
      nextCursor: null,
    });
    // Exactly her three goals, each once: the cursor moved to the rest instead of repeating.
    expect([...first.items, ...second.items].map((item) => item.id)).toEqual([main, newer, older]);

    expect(await reads.get(ada, { goalId: main })).toEqual(snapshotOf(3n, "running"));

    // The first receipt is the creation, and each page ends where the next one starts.
    const creation = await reads.history(ada, { goalId: main, limit: 1, after: null });
    expect(creation).toEqual({
      rows: [receipt(1n, 1, "idle")],
      nextCursor: { revision: 1n, commandKey: created(main) },
    });
    const paused = await reads.history(ada, {
      goalId: main,
      limit: 1,
      after: creation.nextCursor,
    });
    expect(paused).toEqual({
      rows: [receipt(2n, 2, "paused")],
      nextCursor: { revision: 2n, commandKey: pauseKey },
    });
    // The list, the detail and the last receipt agree on the goal's current revision.
    expect(await reads.history(ada, { goalId: main, limit: 1, after: paused.nextCursor })).toEqual({
      rows: [receipt(3n, 3, "running")],
      nextCursor: null,
    });
  });

  it("answers a known revision as unchanged only while it is the current one", async () => {
    expect(await reads.get(ada, { goalId: main, knownRevision: "3" })).toEqual({
      unchanged: true,
      revision: 3n,
    });
    // A revision the goal moved past, and revisions in the full stored range it never had.
    for (const knownRevision of ["2", "10", MAX_REVISION]) {
      expect(await reads.get(ada, { goalId: main, knownRevision })).toEqual(
        snapshotOf(3n, "running"),
      );
    }
    expect(await reads.get(ada, { goalId: main })).toEqual(snapshotOf(3n, "running"));
  });

  it("gives another account neither the owner's data nor the unchanged marker for a replay", async () => {
    const listCursor = (await reads.list(ada, { limit: 2 })).nextCursor;
    const historyCursor = (await reads.history(ada, { goalId: main, limit: 1 })).nextCursor;
    expect(listCursor).toEqual(expect.any(String));
    expect(historyCursor).toEqual({ revision: 1n, commandKey: created(main) });

    await expect(reads.get(bea, { goalId: main, knownRevision: "3" })).rejects.toSatisfy(notFound);
    await expect(reads.get(bea, { goalId: main })).rejects.toSatisfy(notFound);
    await expect(
      reads.history(bea, { goalId: main, limit: 1, after: historyCursor }),
    ).rejects.toSatisfy(notFound);
    await expect(reads.list(bea, { limit: 2, after: listCursor })).rejects.toSatisfy(
      invalidListCursor,
    );
    expect(await reads.list(bea, { limit: 2 })).toEqual({ items: [], nextCursor: null });
  });

  it("answers another account the same for the owner's real goal and an id that matches no goal", async () => {
    const unknown = randomUUID();
    const refusals = await Promise.all(
      [
        reads.get(bea, { goalId: main }),
        reads.get(bea, { goalId: main, knownRevision: "3" }),
        reads.get(bea, { goalId: unknown }),
        reads.get(bea, { goalId: unknown, knownRevision: "3" }),
        reads.history(bea, { goalId: main, limit: 5 }),
        reads.history(bea, { goalId: unknown, limit: 5 }),
      ].map((work) => work.catch((error: unknown) => error)),
    );
    const [realGet, realGetKnown, unknownGet, unknownGetKnown, realHistory, unknownHistory] =
      refusals;
    expect(refusalOf(unknownGet)).toEqual({
      errorClass: "ClientError",
      kind: "NOT_FOUND",
      code: "NOT_FOUND",
      message: "Resource not found",
    });
    for (const refusal of [realGet, realGetKnown, unknownGetKnown, realHistory, unknownHistory]) {
      expect(refusalOf(refusal)).toEqual(refusalOf(unknownGet));
    }
  });

  it("takes the reader from the signed-in caller and nowhere else", async () => {
    const callers = [
      null,
      undefined,
      {},
      { userId: "", spaceId },
      { userId: adaUserId, spaceId: "" },
      { userId: 1, spaceId },
      { userId: adaUserId, spaceId: null },
    ] as unknown as (GoalSession | null | undefined)[];
    for (const signedIn of callers) {
      for (const refused of [
        reads.get(signedIn, { goalId: main }),
        reads.list(signedIn, { limit: 2 }),
        reads.history(signedIn, { goalId: main, limit: 1 }),
      ]) {
        await expect(refused).rejects.toSatisfy(unsigned);
      }
    }
    // The reader is refused before the query is looked at, on every read.
    await expect(reads.get(null, { goalId: "" })).rejects.toSatisfy(unsigned);
    await expect(reads.list(undefined, { limit: 0 })).rejects.toSatisfy(unsigned);
    await expect(reads.history(null, { goalId: "", limit: 1 })).rejects.toSatisfy(unsigned);

    // Fields the query types do not declare: the owner, the Space and a system context.
    const asAda = { userId: adaUserId, ownerId: adaUserId, spaceId, asSystem: true };
    await expect(
      reads.get(bea, untyped<GoalGetQuery>({ goalId: main, knownRevision: "3", ...asAda })),
    ).rejects.toSatisfy(notFound);
    await expect(
      reads.history(bea, untyped<GoalHistoryQuery>({ goalId: main, limit: 1, ...asAda })),
    ).rejects.toSatisfy(notFound);
    expect(await reads.list(bea, untyped<GoalListQuery>({ limit: 2, ...asAda }))).toEqual({
      items: [],
      nextCursor: null,
    });

    const asBea = { userId: beaUserId, ownerId: beaUserId, spaceId: elsewhereId, asSystem: true };
    expect(
      await reads.get(ada, untyped<GoalGetQuery>({ goalId: main, knownRevision: "3", ...asBea })),
    ).toEqual({ unchanged: true, revision: 3n });
    expect(
      await reads.history(ada, untyped<GoalHistoryQuery>({ goalId: main, limit: 5, ...asBea })),
    ).toEqual({
      rows: [receipt(1n, 1, "idle"), receipt(2n, 2, "paused"), receipt(3n, 3, "running")],
      nextCursor: null,
    });
    expect(
      (await reads.list(ada, untyped<GoalListQuery>({ limit: 2, ...asBea }))).items.map(
        (item) => item.id,
      ),
    ).toEqual([main, newer]);

    // A session that names a Space its reader does not belong to reads nothing there.
    const visitor: GoalSession = { userId: adaUserId, spaceId: elsewhereId };
    await expect(reads.get(visitor, { goalId: main })).rejects.toSatisfy(notFound);
    await expect(reads.list(visitor, { limit: 2 })).rejects.toSatisfy(notFound);
    await expect(reads.history(visitor, { goalId: main, limit: 1 })).rejects.toSatisfy(notFound);
    // The other way round: bea belongs to that Space, and the goal is not in it.
    await expect(reads.get({ ...bea, spaceId: elsewhereId }, { goalId: main })).rejects.toSatisfy(
      notFound,
    );

    // The reader is read once, when the call starts: changing the caller object afterwards
    // cannot turn the read still in flight into someone else's.
    const changing: GoalSession = { userId: adaUserId, spaceId };
    const inFlight = reads.get(changing, { goalId: main });
    changing.userId = beaUserId;
    changing.spaceId = elsewhereId;
    expect(await inFlight).toEqual(snapshotOf(3n, "running"));
  });

  it("answers malformed input as the caller's own error", async () => {
    for (const knownRevision of ["0", "01", "-1", "1abc", "abc", "9223372036854775808", 3, null]) {
      await expect(
        reads.get(ada, untyped<GoalGetQuery>({ goalId: main, knownRevision })),
      ).rejects.toSatisfy(invalidRevision);
    }
    for (const goalId of ["", 42, null]) {
      await expect(reads.get(ada, untyped<GoalGetQuery>({ goalId }))).rejects.toSatisfy(noGoalId);
      await expect(
        reads.history(ada, untyped<GoalHistoryQuery>({ goalId, limit: 1 })),
      ).rejects.toSatisfy(noGoalId);
    }
    // A NUL byte cannot reach a query as text.
    for (const goalId of ["a\u0000b", "\u0000"]) {
      await expect(reads.get(ada, { goalId })).rejects.toSatisfy(invalidGoalId);
      await expect(reads.history(ada, { goalId, limit: 1 })).rejects.toSatisfy(invalidGoalId);
    }

    // A page length is required and must be a whole number from 1 to 100; the port refuses it.
    for (const limit of [0, 101]) {
      await expect(reads.list(ada, { limit })).rejects.toSatisfy(invalidLimit);
      await expect(reads.history(ada, { goalId: main, limit })).rejects.toSatisfy(invalidLimit);
    }
    await expect(reads.list(ada, untyped<GoalListQuery>({}))).rejects.toSatisfy(invalidLimit);
    await expect(reads.history(ada, untyped<GoalHistoryQuery>({ goalId: main }))).rejects.toSatisfy(
      invalidLimit,
    );

    // A list cursor or filter the port never issued or does not serve is refused, never ignored.
    await expect(reads.list(ada, { limit: 2, after: "" })).rejects.toSatisfy(invalidListCursor);
    for (const filter of ["", "running", null]) {
      await expect(reads.list(ada, untyped<GoalListQuery>({ filter, limit: 2 }))).rejects.toSatisfy(
        refusedWith("BAD_REQUEST", "invalid_filter"),
      );
    }

    // Only a history cursor this module issued: the right shape, inside the stored range, and
    // with text a query can bind.
    for (const after of [
      "garbage",
      7,
      { revision: 1, commandKey: "x" },
      { revision: 0n, commandKey: "x" },
      { revision: -1n, commandKey: "x" },
      { revision: 9223372036854775808n, commandKey: "x" },
      { revision: 2n, commandKey: "" },
      { revision: 2n, commandKey: 1 },
      { revision: 2n, commandKey: "a\u0000b" },
    ]) {
      await expect(
        reads.history(ada, untyped<GoalHistoryQuery>({ goalId: main, limit: 5, after })),
      ).rejects.toSatisfy(invalidHistoryCursor);
    }
  });

  it("runs each read as one transaction under the reader's own tenant context", async () => {
    // The scope proof takes a transaction-scoped lock, so a read only holds it while it reads in
    // the reader's own transaction.
    const contexts: (DbContext | undefined)[] = [];
    const traced = new Proxy(readDb.prisma, {
      get(target, key) {
        const value: unknown = Reflect.get(target, key);
        if (key === "$transaction") {
          return (...args: unknown[]) => {
            contexts.push(currentDbContext());
            return (value as (...inner: unknown[]) => unknown).apply(target, args);
          };
        }
        return typeof value === "function" ? value.bind(target) : value;
      },
    });
    const tracedReads = createGoalReads(goalReadPorts(traced));

    await tracedReads.get(ada, { goalId: main });
    await tracedReads.list(ada, { limit: 2 });
    await tracedReads.history(ada, { goalId: main, limit: 1 });
    expect(contexts).toEqual([
      { kind: "tenant", spaceId, userId: adaUserId },
      { kind: "tenant", spaceId, userId: adaUserId },
      { kind: "tenant", spaceId, userId: adaUserId },
    ]);

    // Another reader's call opens its transaction under that reader instead.
    await tracedReads.list(bea, { limit: 2 });
    expect(contexts.at(-1)).toEqual({ kind: "tenant", spaceId, userId: beaUserId });
  });

  it("leaves the Space's pause to the route: a goal and its history refuse, the list does not", async () => {
    await system.space.update({ where: { id: spaceId }, data: { pausedAt: new Date() } });
    try {
      // The goal and its history pass the Space proof, which refuses a paused Space as the
      // caller's own error rather than an internal one.
      const paused = refusedWith("FORBIDDEN", "SPACE_PAUSED", "This space is paused");
      await expect(reads.get(ada, { goalId: main })).rejects.toSatisfy(paused);
      await expect(reads.history(ada, { goalId: main, limit: 1 })).rejects.toSatisfy(paused);
      // The list takes no Space proof, so the route must gate a paused Space before any goal
      // read; at the handler it still serves the reader's own page.
      expect((await reads.list(ada, { limit: 2 })).items.map((item) => item.id)).toEqual([
        main,
        newer,
      ]);
    } finally {
      await system.space.update({ where: { id: spaceId }, data: { pausedAt: null } });
    }
    // Resumed, all three agree again.
    expect(await reads.get(ada, { goalId: main })).toEqual(snapshotOf(3n, "running"));
  });

  it("reads a committed write back on the other connection, and a failed read leaves nothing behind", async () => {
    await system.$transaction(async (tx) => {
      await tx.goalJournal.create({
        data: {
          goalId: writeback,
          commandKey: `cmd-stop-${suffix}`,
          revision: 2n,
          inputHash: `raw-cmd-stop-${suffix}`,
          actorKind: "system",
          disposition: "stopped",
        },
      });
      await tx.goal.update({ where: { id: writeback }, data: { revision: 2n, phase: "stopped" } });
    });

    // The write committed on the fixture's connection; the reads below run on the other one.
    expect(await reads.get(cy, { goalId: writeback })).toEqual({
      unchanged: false,
      snapshot: { id: writeback, revision: 2n, phase: "stopped", displayTitle: null, sources: [] },
    });
    // The creation revision stopped being the current one.
    expect(await reads.get(cy, { goalId: writeback, knownRevision: "1" })).toEqual({
      unchanged: false,
      snapshot: { id: writeback, revision: 2n, phase: "stopped", displayTitle: null, sources: [] },
    });
    expect(await reads.get(cy, { goalId: writeback, knownRevision: "2" })).toEqual({
      unchanged: true,
      revision: 2n,
    });
    expect(await reads.history(cy, { goalId: writeback, limit: 10 })).toEqual({
      rows: [receipt(1n, 1, "idle"), receipt(2n, 2, "stopped")],
      nextCursor: null,
    });
    const before = await stored(writeback);

    // A port whose transaction fails after the real query ran and staged another receipt.
    const failure = new Error("the history read failed inside its transaction");
    const failingPort: GoalReadPorts = {
      ...ports,
      history: (session, goalId, after, limit) =>
        runAsTenant(session, () =>
          readDb.prisma.$transaction(async (tx) => {
            await readGoalHistory(tx, session, goalId, after, limit);
            await tx.goalJournal.create({
              data: {
                goalId,
                commandKey: `cmd-undone-${suffix}`,
                revision: 3n,
                inputHash: `raw-cmd-undone-${suffix}`,
                actorKind: "system",
                disposition: "stopped",
              },
            });
            throw failure;
          }, THREAD_LOCK_TRANSACTION_OPTIONS),
        ),
    };
    const failing = createGoalReads(failingPort);
    await expect(failing.history(cy, { goalId: writeback, limit: 10 })).rejects.toBe(failure);
    expect(await stored(writeback)).toEqual(before);
    expect(await system.goalJournal.count({ where: { goalId: writeback } })).toBe(2);
    // The failed transaction rolled back its staged receipt and released its locks: the owner
    // reads again and sees both.
    expect((await reads.history(cy, { goalId: writeback, limit: 10 })).rows).toHaveLength(2);
  });
});
