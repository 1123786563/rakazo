import { randomUUID } from "node:crypto";
import type { GoalJobPayload, JobPublisher } from "@rakazo/adapter-kit";
import { goalJobKey } from "@rakazo/adapter-kit";
import type { EventBinding, ReadyEvent } from "@rakazo/db";
import { advanceCursorIn, asSystem, bindSourceIn, createDb, IsolationError } from "@rakazo/db";
import { unwrapJobPayload } from "@rakazo/logging";
import { Pool } from "pg";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { GraphileJobPublisher } from "../runs/wakeups/wakeup.js";
import type { PageEvent, PageProtection, PageTransaction, VerifiedPage } from "./fanout.js";
import { MAX_PAGE_RECEIPTS, PageConflictError, PageTooLargeError } from "./fanout.js";
import type { CatchUpBaseline, CatchUpGap, CatchUpPage, CatchUpResult } from "./replay.js";
import { createReplay } from "./replay.js";

const databaseUrl = process.env.DATABASE_URL;
const describePostgres = process.env.VERIFY_DATABASE && databaseUrl ? describe : describe.skip;

type JobRow = { identifier: string; payload: GoalJobPayload; runAt: Date };
type InboxRow = {
  seq: bigint;
  eventKey: string;
  sourceVersion: bigint | null;
  epoch: bigint;
  generation: bigint;
  payloadHash: string;
  inputRef: string | null;
  state: string;
};
type SourceSetup = {
  sourceId?: string;
  mode?: "append" | "snapshot" | "delta";
  epoch?: bigint;
  cursorVersion?: bigint;
  enabled?: boolean;
  generation?: bigint;
};
type Source = { goalId: string; sourceId: string; generation: string; binding: EventBinding };
type Jobs = Pick<JobPublisher, "enqueueIn" | "cancelIn">;
type Replay = ReturnType<typeof createReplay>;

const RECEIVED_AT = "2026-01-15T09:00:00.000Z";
const PROTECTION: PageProtection = {
  stage: "attempt",
  timeoutSeconds: 300,
  marginSeconds: 30,
};
const CLAIMED_AT = new Date("2026-01-15T09:00:00.000Z");
const DUE_AT = new Date("2026-01-15T09:05:30.000Z");
const PAST = new Date("2000-01-01T00:00:00.000Z");
const FUTURE = new Date("2999-01-01T00:00:00.000Z");
const MAX_POSITION = "9223372036854775807";
const OVER_MAX_POSITION = "9223372036854775808";

/** A versioned event of a source, keyed and hashed by its version. */
const eventOf = (
  sourceVersion: string,
  mode: "delta" | "snapshot" = "delta",
  payloadHash = `h${sourceVersion}`,
): PageEvent => ({
  eventKey: `k${sourceVersion}`,
  kind: "change",
  receivedAt: RECEIVED_AT,
  payloadRef: `sha256:h${sourceVersion}`,
  payloadHash,
  stream: { mode, sourceVersion },
});
/** An appended event: independent facts without a source version. */
const appendedOf = (eventKey: string): PageEvent => ({
  eventKey,
  kind: "change",
  receivedAt: RECEIVED_AT,
  payloadRef: null,
  payloadHash: `h-${eventKey}`,
  stream: { mode: "append" },
});
const pageOf = (sourceId: string, ...events: PageEvent[]): VerifiedPage => ({ sourceId, events });
const readyEvent = (seq: bigint, sourceVersion: bigint): ReadyEvent => ({ seq, sourceVersion });

// A validation failure must precede even the first transaction read.
const transactionRead = vi.fn((_target: object, property: string | symbol) => {
  throw new Error(`A refusal read the transaction: ${String(property)}`);
});
const untouched = new Proxy({}, { get: transactionRead }) as unknown as PageTransaction;

describePostgres("catchUpIn (PostgreSQL)", () => {
  // Eight connections: one may be held by a test while a call still needs its own.
  const db = createDb(databaseUrl!, { poolMax: 8 });
  const system = asSystem(db.prisma);
  // Read back on a second pool, so the read runs on a connection that ran no call.
  const reader = createDb(databaseUrl!);
  const readSystem = asSystem(reader.prisma);
  const writerPool = new Pool({ connectionString: databaseUrl, max: 4 });
  const readerPool = new Pool({ connectionString: databaseUrl, max: 2 });
  const publisher = new GraphileJobPublisher(writerPool);
  const suffix = randomUUID();
  const organization = `goal-replay-org-${suffix}`;
  const space = `goal-replay-space-${suffix}`;
  const userId = `goal-replay-user-${suffix}`;
  /** The keys the tests name, removed after each test. */
  const created = new Set<string>();
  let botId = "";
  let membershipId = "";
  let threadId = "";
  let connectionId = "";
  let clock = CLAIMED_AT;

  /** The key of a goal's takeover backup, remembered so the test that names it removes it. */
  const keyOf = (goal: Pick<Source, "goalId" | "generation">): string => {
    const key = goalJobKey({
      stage: PROTECTION.stage,
      workId: goal.goalId,
      generation: goal.generation,
    }).key;
    created.add(key);
    return key;
  };
  /** The takeover backup a goal holds after a page, as the queue stores it. */
  const protectionOf = (goal: Pick<Source, "goalId" | "generation">, runAt = DUE_AT): JobRow => ({
    identifier: "goal.recover",
    payload: {
      version: 1,
      stage: PROTECTION.stage,
      workId: goal.goalId,
      generation: goal.generation,
    },
    runAt,
  });
  const replayAt = (jobs: Jobs = publisher): Replay => createReplay(jobs, PROTECTION, () => clock);
  const catchUp = (
    replay: Replay,
    binding: EventBinding,
    previousCursor: string,
    until: string,
    page: VerifiedPage,
  ): Promise<CatchUpResult> =>
    system.$transaction(
      (tx: PageTransaction) => replay.catchUpIn(tx, binding, previousCursor, until, page),
      { maxWait: 10_000, timeout: 20_000 },
    );
  /** The refusal a call ends in, instead of the rejection going unhandled. */
  const refusalOf = (
    replay: Replay,
    binding: EventBinding,
    previousCursor: string,
    until: string,
    page: VerifiedPage,
  ) => catchUp(replay, binding, previousCursor, until, page).catch((error: unknown) => error);

  const sourceOf = (goalId: string, sourceId = "p1") =>
    readSystem.goalSource.findUniqueOrThrow({
      where: { goalId_sourceId: { goalId, sourceId } },
      select: { epoch: true, mode: true, cursorVersion: true, enabled: true, replayUntil: true },
    });
  const cursorOf = (goalId: string, sourceId = "p1") =>
    sourceOf(goalId, sourceId).then((row) => row.cursorVersion);
  const inboxOf = (goalId: string): Promise<InboxRow[]> =>
    readSystem.goalInbox.findMany({
      where: { goalId },
      orderBy: { seq: "asc" },
      select: {
        seq: true,
        eventKey: true,
        sourceVersion: true,
        epoch: true,
        generation: true,
        payloadHash: true,
        inputRef: true,
        state: true,
      },
    });
  const jobsByKey = async (key: string): Promise<JobRow[]> => {
    const result = await readerPool.query<{ identifier: string; payload: unknown; run_at: Date }>(
      `select t.identifier, j.payload, j.run_at
       from graphile_worker._private_jobs j
       join graphile_worker._private_tasks t on t.id = j.task_id
       where j.key = $1 order by j.id`,
      [key],
    );
    return result.rows.map((row) => ({
      identifier: row.identifier,
      payload: unwrapJobPayload(row.payload).payload as GoalJobPayload,
      runAt: new Date(row.run_at),
    }));
  };
  const queueSize = async () => {
    const result = await readerPool.query<{ total: string }>(
      `select count(*)::text as total from graphile_worker._private_jobs`,
    );
    return Number(result.rows[0]!.total);
  };

  /** A goal with one source bound to it, as the caller's binding to the source's pages. */
  const target = async (name: string, setup: SourceSetup = {}): Promise<Source> => {
    const goalId = `goal-replay-${name}-${suffix}`;
    await system.goal.create({
      data: {
        id: goalId,
        spaceId: space,
        ownerId: userId,
        membershipId,
        botId,
        threadId,
        creationKey: `k-${goalId}`,
        creationHash: `hash-${goalId}`,
        instructionRef: `instruction-${goalId}`,
        policyRef: `policy-${goalId}`,
        generation: setup.generation ?? 1n,
      },
    });
    const sourceId = setup.sourceId ?? "p1";
    const epoch = setup.epoch ?? 2n;
    await system.goalSource.create({
      data: {
        goalId,
        sourceId,
        bindingRef: connectionId,
        routineId: null,
        mode: setup.mode ?? "delta",
        epoch,
        cursorVersion: setup.cursorVersion ?? 8n,
        enabled: setup.enabled ?? true,
      },
    });
    return {
      goalId,
      sourceId,
      generation: (setup.generation ?? 1n).toString(),
      binding: { goalId, sourceId, epoch: epoch.toString() },
    };
  };
  const bindingFor = (source: Source, epoch: string): EventBinding => ({
    goalId: source.goalId,
    sourceId: source.sourceId,
    epoch,
  });
  /** The source is bound again: a new epoch and a cursor that starts over. */
  const rebind = (source: Source, epoch: bigint, cursorVersion: bigint) =>
    system.goalSource.update({
      where: { goalId_sourceId: { goalId: source.goalId, sourceId: source.sourceId } },
      data: { epoch, cursorVersion },
    });
  const windowOf = (source: Source, replayUntil: Date | null) =>
    system.goalSource.update({
      where: { goalId_sourceId: { goalId: source.goalId, sourceId: source.sourceId } },
      data: { replayUntil },
    });

  beforeAll(async () => {
    await system.organization.create({
      data: { id: organization, name: "Goal replay", slug: organization, createdAt: new Date() },
    });
    await system.space.create({
      data: { id: space, organizationId: organization, name: "Goals" },
    });
    await system.user.create({
      data: { id: userId, name: "Ada", email: `${userId}@example.test`, emailVerified: false },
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
    // The member's place in the Space, and the private chat the goals are started in.
    membershipId = (
      await system.spaceMember.create({
        data: {
          id: randomUUID(),
          organizationId: organization,
          spaceId: space,
          userId,
          role: "owner",
          createdAt: new Date(),
        },
      })
    ).id;
    botId = (
      await system.bot.create({
        data: { spaceId: space, userId, name: "Planner", color: "blue" },
      })
    ).id;
    threadId = (
      await system.thread.create({
        data: { spaceId: space, userId, memberBotId: botId, memberUserId: userId },
      })
    ).id;
    connectionId = (
      await system.connection.create({
        data: {
          spaceId: space,
          userId,
          connectorId: "mail",
          provider: "imap",
          displayName: "Feed",
          status: "connected",
        },
        select: { id: true },
      })
    ).id;
  });

  afterEach(async () => {
    clock = CLAIMED_AT;
    const mine = [...created];
    created.clear();
    for (const key of mine) await publisher.cancel(key);
  });

  afterAll(async () => {
    try {
      await system.goal.deleteMany({ where: { spaceId: space } });
      await system.organization.deleteMany({ where: { id: organization } });
      await system.user.deleteMany({ where: { id: userId } });
    } finally {
      await publisher.close();
      await readerPool.end();
      await writerPool.end();
      await db.prisma.$disconnect();
      await db.pool.end();
      await reader.prisma.$disconnect();
      await reader.pool.end();
    }
  });

  describe("page catch-up", () => {
    it("resumes the same binding at 8 and takes version 9 just once from a duplicate page", async () => {
      const g1 = await target("card-g1", { enabled: false });
      const key = keyOf(g1);
      const before = await queueSize();
      const page = pageOf("p1", eventOf("9"), eventOf("9"));
      const paused: CatchUpGap = { code: "gap", from: 9n, to: 9n };
      expect(await catchUp(replayAt(), g1.binding, "8", "9", page)).toEqual(paused);
      expect(await inboxOf(g1.goalId)).toEqual([]);
      expect(await cursorOf(g1.goalId)).toBe(8n);
      expect(await jobsByKey(key)).toEqual([]);

      await system.goalSource.update({
        where: { goalId_sourceId: { goalId: g1.goalId, sourceId: g1.sourceId } },
        data: { enabled: true },
      });
      const result = await catchUp(replayAt(), g1.binding, "8", "9", page);

      const rows = await inboxOf(g1.goalId);
      expect(rows).toHaveLength(1);
      const row = rows[0]!;
      expect(row).toMatchObject({
        eventKey: "k9",
        sourceVersion: 9n,
        epoch: 2n,
        generation: 1n,
        payloadHash: "h9",
        inputRef: "sha256:h9",
        state: "ready",
      });
      expect(typeof row.seq).toBe("bigint");
      const resumed: CatchUpPage = { code: "page", cursor: 9n, ready: [readyEvent(row.seq, 9n)] };
      expect(result).toEqual(resumed);
      expect(await sourceOf(g1.goalId)).toMatchObject({
        epoch: 2n,
        mode: "delta",
        cursorVersion: 9n,
        enabled: true,
      });
      // The takeover backup is keyed by the goal and its generation, as the fanout acceptor builds it.
      expect(await jobsByKey(key)).toEqual([protectionOf(g1)]);
      expect(await queueSize()).toBe(before + 1);
    });

    it("takes a multi-event page as one page, reports ready events in source order and stages one backup", async () => {
      const g1 = await target("order-g1");
      const key = keyOf(g1);
      const before = await queueSize();

      // Delivered newest first: arrival numbers grow with the page, the ready list follows versions.
      const result = await catchUp(
        replayAt(),
        g1.binding,
        "8",
        "11",
        pageOf("p1", eventOf("11"), eventOf("10"), eventOf("9")),
      );

      const rows = await inboxOf(g1.goalId);
      expect(rows.map((row) => [row.eventKey, row.state])).toEqual([
        ["k11", "ready"],
        ["k10", "ready"],
        ["k9", "ready"],
      ]);
      const first = rows[0]!;
      const second = rows[1]!;
      const third = rows[2]!;
      expect(first.seq).toBeLessThan(second.seq);
      expect(second.seq).toBeLessThan(third.seq);
      expect(result).toEqual({
        code: "page",
        cursor: 11n,
        ready: [readyEvent(third.seq, 9n), readyEvent(second.seq, 10n), readyEvent(first.seq, 11n)],
      });
      expect(await cursorOf(g1.goalId)).toBe(11n);
      expect(await jobsByKey(key)).toEqual([protectionOf(g1)]);
      expect(await queueSize()).toBe(before + 1);
    });
  });

  describe("already caught up (replay)", () => {
    it("stores nothing for a replayed page or an already received version and consumes no page", async () => {
      const g1 = await target("replay-g1");
      const key = keyOf(g1);
      const before = await queueSize();
      const page = pageOf("p1", eventOf("9"), eventOf("9"));

      const first = await catchUp(replayAt(), g1.binding, "8", "9", page);
      expect(first).toMatchObject({ code: "page", cursor: 9n });
      const rows = await inboxOf(g1.goalId);
      expect(rows).toHaveLength(1);
      expect(await queueSize()).toBe(before + 1);

      // The same page again after the clock moved: nothing is stored and the backup keeps its due time.
      clock = new Date("2026-01-15T09:20:00.000Z");
      expect(await catchUp(replayAt(), g1.binding, "8", "9", page)).toEqual({
        code: "page",
        cursor: 9n,
        ready: [],
      });
      expect(await inboxOf(g1.goalId)).toEqual(rows);
      expect(await jobsByKey(key)).toEqual([protectionOf(g1)]);
      expect(await queueSize()).toBe(before + 1);

      // Nothing to fetch means no page is consumed: a conflicting page would throw and a page of
      // new events would store a row when it were consumed; neither happens.
      const conflicting = pageOf("p1", eventOf("9", "delta", "another"));
      expect(await catchUp(replayAt(), g1.binding, "9", "9", conflicting)).toEqual({
        code: "page",
        cursor: 9n,
        ready: [],
      });
      const newer = pageOf("p1", eventOf("10"));
      expect(await catchUp(replayAt(), g1.binding, "9", "9", newer)).toEqual({
        code: "page",
        cursor: 9n,
        ready: [],
      });
      expect(await catchUp(replayAt(), g1.binding, "8", "9", newer)).toEqual({
        code: "page",
        cursor: 9n,
        ready: [],
      });
      expect(await inboxOf(g1.goalId)).toEqual(rows);
      expect(await cursorOf(g1.goalId)).toBe(9n);
      expect(await jobsByKey(key)).toEqual([protectionOf(g1)]);
      expect(await queueSize()).toBe(before + 1);
    });
  });

  describe("gap", () => {
    it("stores the events that arrived and reports the uncovered tail as a gap, then closes it on re-read", async () => {
      const g1 = await target("gap-tail-g1");
      const key = keyOf(g1);
      const before = await queueSize();

      const result = await catchUp(replayAt(), g1.binding, "8", "10", pageOf("p1", eventOf("9")));
      expect(result).toEqual({ code: "gap", from: 10n, to: 10n });

      let rows = await inboxOf(g1.goalId);
      expect(rows).toHaveLength(1);
      expect(rows[0]).toMatchObject({
        eventKey: "k9",
        sourceVersion: 9n,
        epoch: 2n,
        state: "ready",
      });
      expect(await cursorOf(g1.goalId)).toBe(9n);
      expect(await jobsByKey(key)).toEqual([protectionOf(g1)]);
      expect(await queueSize()).toBe(before + 1);

      // The re-read of the reported range, from the cursor, proves the rest.
      const reread = await catchUp(replayAt(), g1.binding, "9", "10", pageOf("p1", eventOf("10")));
      rows = await inboxOf(g1.goalId);
      expect(rows).toHaveLength(2);
      expect(rows[1]).toMatchObject({ eventKey: "k10", sourceVersion: 10n, state: "ready" });
      expect(reread).toEqual({
        code: "page",
        cursor: 10n,
        ready: [readyEvent(rows[1]!.seq, 10n)],
      });
      expect(await cursorOf(g1.goalId)).toBe(10n);
      expect(await jobsByKey(key)).toEqual([protectionOf(g1)]);
      expect(await queueSize()).toBe(before + 1);
    });

    it("stores an event past the hole as a gap row and leaves the cursor before the hole", async () => {
      const g1 = await target("gap-row-g1");
      const key = keyOf(g1);
      const before = await queueSize();

      const result = await catchUp(replayAt(), g1.binding, "8", "9", pageOf("p1", eventOf("10")));
      expect(result).toEqual({ code: "gap", from: 9n, to: 9n });

      const rows = await inboxOf(g1.goalId);
      expect(rows).toHaveLength(1);
      expect(rows[0]).toMatchObject({
        eventKey: "k10",
        sourceVersion: 10n,
        epoch: 2n,
        payloadHash: "h10",
        state: "gap",
      });
      expect(await cursorOf(g1.goalId)).toBe(8n);
      expect(await sourceOf(g1.goalId)).toMatchObject({ cursorVersion: 8n });
      expect(await jobsByKey(key)).toEqual([protectionOf(g1)]);
      expect(await queueSize()).toBe(before + 1);
    });

    it("releases the held gap row and moves the cursor once the missing version arrives", async () => {
      const g1 = await target("gap-release-g1");
      const key = keyOf(g1);
      const before = await queueSize();

      expect(await catchUp(replayAt(), g1.binding, "8", "9", pageOf("p1", eventOf("10")))).toEqual({
        code: "gap",
        from: 9n,
        to: 9n,
      });

      const released = await catchUp(replayAt(), g1.binding, "8", "10", pageOf("p1", eventOf("9")));
      const rows = await inboxOf(g1.goalId);
      expect(rows.map((row) => [row.eventKey, row.state])).toEqual([
        ["k10", "ready"],
        ["k9", "ready"],
      ]);
      expect(released).toEqual({
        code: "page",
        cursor: 10n,
        ready: [readyEvent(rows[1]!.seq, 9n), readyEvent(rows[0]!.seq, 10n)],
      });
      expect(await cursorOf(g1.goalId)).toBe(10n);
      expect(await jobsByKey(key)).toEqual([protectionOf(g1)]);
      expect(await queueSize()).toBe(before + 1);
    });

    it("returns only newly released versions for this source when a retry overlaps a partial page", async () => {
      const goal = await target("overlap");
      keyOf(goal);
      const other = { ...goal.binding, sourceId: "p2" };
      await system.goalSource.create({
        data: {
          goalId: goal.goalId,
          sourceId: other.sourceId,
          bindingRef: connectionId,
          mode: "delta",
          epoch: 2n,
          cursorVersion: 9n,
          enabled: true,
        },
      });
      const replay = replayAt();
      expect(await catchUp(replay, other, "9", "10", pageOf("p2", eventOf("10")))).toMatchObject({
        code: "page",
        cursor: 10n,
      });
      const partial = pageOf("p1", eventOf("9"), eventOf("11"));
      expect(await catchUp(replay, goal.binding, "8", "10", partial)).toEqual({
        code: "gap",
        from: 10n,
        to: 10n,
      });
      const waiting = await inboxOf(goal.goalId);
      expect(waiting.map((row) => [row.sourceVersion, row.state])).toEqual([
        [10n, "ready"],
        [9n, "ready"],
        [11n, "gap"],
      ]);
      expect(await cursorOf(goal.goalId)).toBe(9n);

      // The stored cursor is already 9. Filling 10 releases 11 too, even though until is 10.
      const retry = pageOf("p1", eventOf("10"));
      const result = await catchUp(replay, goal.binding, "8", "10", retry);
      const rows = await inboxOf(goal.goalId);
      expect(rows).toHaveLength(4);
      expect(rows[2]).toEqual({ ...waiting[2], state: "ready" });
      expect(rows[3]).toMatchObject({ sourceVersion: 10n, state: "ready" });
      expect(result).toEqual({
        code: "page",
        cursor: 11n,
        ready: [readyEvent(rows[3]!.seq, 10n), readyEvent(waiting[2]!.seq, 11n)],
      });
      expect(await cursorOf(goal.goalId)).toBe(11n);
      expect(await cursorOf(goal.goalId, "p2")).toBe(10n);
    });

    it("reports the whole uncovered range when the page stops short", async () => {
      const g1 = await target("gap-short-g1");
      const key = keyOf(g1);
      const before = await queueSize();

      const result = await catchUp(replayAt(), g1.binding, "8", "11", pageOf("p1", eventOf("9")));
      expect(result).toEqual({ code: "gap", from: 10n, to: 11n });
      const rows = await inboxOf(g1.goalId);
      expect(rows.map((row) => [row.sourceVersion, row.state])).toEqual([[9n, "ready"]]);
      expect(await cursorOf(g1.goalId)).toBe(9n);
      expect(await jobsByKey(key)).toEqual([protectionOf(g1)]);
      expect(await queueSize()).toBe(before + 1);
    });
  });

  describe("rebind and baseline", () => {
    it("returns baseline for a late page under an old binding and writes nothing (fault contrast)", async () => {
      const g1 = await target("rebind-g1");
      const key = keyOf(g1);
      // The page was read under the old binding while the source was still bound at epoch 2.
      let referenceReads = 0;
      const latePage = pageOf("p1", {
        ...eventOf("9"),
        get payloadRef() {
          referenceReads++;
          return "sha256:epoch-2-only";
        },
      });

      // The source is bound again before the page is submitted: epoch 3, cursor back at 0.
      await rebind(g1, 3n, 0n);
      const before = await queueSize();

      const baseline: CatchUpBaseline = { code: "baseline", epoch: 3n };
      for (const epoch of ["2", "1", "4"]) {
        expect(await catchUp(replayAt(), bindingFor(g1, epoch), "8", "9", latePage)).toEqual(
          baseline,
        );
      }

      // Even if the old position happens to match, the page must not reach the new binding.
      expect(await catchUp(replayAt(), g1.binding, "0", "9", latePage)).toEqual(baseline);
      expect(referenceReads).toBe(0);
      expect(await inboxOf(g1.goalId)).toEqual([]);
      expect(await sourceOf(g1.goalId)).toMatchObject({ epoch: 3n, cursorVersion: 0n });
      expect(await jobsByKey(key)).toEqual([]);
      expect(await queueSize()).toBe(before);
    });

    it("does not open the delayed page after the production binding writer advances its epoch", async () => {
      const goal = await target("production-rebind", { sourceId: connectionId });
      const key = keyOf(goal);
      const bodyReads = vi.fn(() => "sha256:original-binding-only");
      const latePage = pageOf(connectionId, {
        ...eventOf("9"),
        get payloadRef() {
          return bodyReads();
        },
      });

      const [fresh] = await system.$transaction((tx) =>
        bindSourceIn(tx, { goalId: goal.goalId, memberId: membershipId, threadId, botId }, [
          { ref: connectionId, mode: "delta" },
        ]),
      );
      expect(fresh).toMatchObject({ epoch: 3n, cursorVersion: 0n, cursorRef: null });
      expect(await sourceOf(goal.goalId, goal.sourceId)).toMatchObject({
        epoch: 3n,
        cursorVersion: 0n,
      });

      // Even a supplied position matching the new cursor cannot authorize the old body.
      const before = await queueSize();
      expect(await catchUp(replayAt(), goal.binding, "0", "9", latePage)).toEqual({
        code: "baseline",
        epoch: 3n,
      });
      expect(bodyReads).not.toHaveBeenCalled();
      expect(await inboxOf(goal.goalId)).toEqual([]);
      expect(await cursorOf(goal.goalId, goal.sourceId)).toBe(0n);
      expect(await jobsByKey(key)).toEqual([]);
      expect(await queueSize()).toBe(before);

      const currentPage = pageOf(connectionId, eventOf("1"));
      const current = bindingFor(goal, "3");
      expect(await catchUp(replayAt(), current, "0", "1", currentPage)).toMatchObject({
        code: "page",
        cursor: 1n,
      });
      const accepted = await inboxOf(goal.goalId);
      expect(accepted).toHaveLength(1);
      expect(accepted[0]).toMatchObject({ epoch: 3n, inputRef: "sha256:h1" });
      expect(await catchUp(replayAt(), current, "0", "1", currentPage)).toEqual({
        code: "page",
        cursor: 1n,
        ready: [],
      });
      expect(await inboxOf(goal.goalId)).toEqual(accepted);
      expect(await jobsByKey(key)).toEqual([protectionOf(goal)]);
    });

    it("lets the rebound source catch up only from its own baseline position", async () => {
      const g1 = await target("fresh-g1");
      const key = keyOf(g1);
      const latePage = pageOf("p1", eventOf("9"));
      await rebind(g1, 3n, 0n);
      const before = await queueSize();
      const fresh = bindingFor(g1, "3");

      // The old position 8 is not backed by the new cursor 0: a gap, and the page is not consumed.
      expect(await catchUp(replayAt(), fresh, "8", "9", latePage)).toEqual({
        code: "gap",
        from: 1n,
        to: 9n,
      });
      expect(await inboxOf(g1.goalId)).toEqual([]);
      expect(await cursorOf(g1.goalId)).toBe(0n);
      expect(await jobsByKey(key)).toEqual([]);

      // From its own baseline position the new binding catches up normally.
      const result = await catchUp(replayAt(), fresh, "0", "1", pageOf("p1", eventOf("1")));
      const rows = await inboxOf(g1.goalId);
      expect(rows).toHaveLength(1);
      expect(rows[0]).toMatchObject({
        eventKey: "k1",
        sourceVersion: 1n,
        epoch: 3n,
        state: "ready",
      });
      expect(result).toEqual({ code: "page", cursor: 1n, ready: [readyEvent(rows[0]!.seq, 1n)] });
      expect(await cursorOf(g1.goalId)).toBe(1n);
      expect(await jobsByKey(key)).toEqual([protectionOf(g1)]);
      expect(await queueSize()).toBe(before + 1);

      // The late old page is still baseline under the old binding, and a gap — not consumed —
      // when presented under the new binding at the old position. Nothing changes either way.
      clock = new Date("2026-01-15T09:20:00.000Z");
      expect(await catchUp(replayAt(), g1.binding, "8", "9", latePage)).toEqual({
        code: "baseline",
        epoch: 3n,
      });
      expect(await catchUp(replayAt(), fresh, "8", "9", latePage)).toEqual({
        code: "gap",
        from: 2n,
        to: 9n,
      });
      expect(await inboxOf(g1.goalId)).toEqual(rows);
      expect(await cursorOf(g1.goalId)).toBe(1n);
      expect(await jobsByKey(key)).toEqual([protectionOf(g1)]);
      expect(await queueSize()).toBe(before + 1);
    });

    it("takes only the new binding's rows after a rebind, never the old binding's", async () => {
      const g1 = await target("epoch-g1", { epoch: 1n, cursorVersion: 0n });
      const key = keyOf(g1);
      const first = await catchUp(replayAt(), g1.binding, "0", "1", pageOf("p1", eventOf("1")));
      expect(first).toMatchObject({ code: "page", cursor: 1n });
      const oldRows = await inboxOf(g1.goalId);
      expect(oldRows).toHaveLength(1);
      expect(oldRows[0]).toMatchObject({ epoch: 1n, sourceVersion: 1n, state: "ready" });

      await rebind(g1, 2n, 0n);
      clock = new Date("2026-01-15T09:10:00.000Z");
      const second = await catchUp(
        replayAt(),
        bindingFor(g1, "2"),
        "0",
        "1",
        pageOf("p1", eventOf("1")),
      );

      const rows = await inboxOf(g1.goalId);
      expect(rows.map((row) => [row.epoch, row.sourceVersion, row.state])).toEqual([
        [1n, 1n, "ready"],
        [2n, 1n, "ready"],
      ]);
      // The old binding's row shares this version and range, and is not reported as ready.
      expect(second).toEqual({
        code: "page",
        cursor: 1n,
        ready: [readyEvent(rows[1]!.seq, 1n)],
      });
      expect(rows[1]!.seq).not.toBe(rows[0]!.seq);
      expect(await cursorOf(g1.goalId)).toBe(1n);
      expect(await jobsByKey(key)).toEqual([
        protectionOf(g1, new Date("2026-01-15T09:15:30.000Z")),
      ]);

      // The old binding's page arriving after the rebind is baseline and stores nothing.
      expect(await catchUp(replayAt(), g1.binding, "1", "2", pageOf("p1", eventOf("2")))).toEqual({
        code: "baseline",
        epoch: 2n,
      });
      expect(await inboxOf(g1.goalId)).toEqual(rows);
      expect(await cursorOf(g1.goalId)).toBe(1n);
    });
  });

  describe("stale binding and missing rows", () => {
    it("refuses a missing goal or a missing source row with IsolationError and writes nothing", async () => {
      const g1 = await target("absent-g1");
      const key = keyOf(g1);
      const before = await queueSize();
      const replay = replayAt();

      const noGoal = await refusalOf(
        replay,
        { goalId: `goal-replay-absent-${suffix}`, sourceId: "p1", epoch: "2" },
        "8",
        "9",
        pageOf("p1", eventOf("9")),
      );
      expect(noGoal).toBeInstanceOf(IsolationError);

      const noSource = await refusalOf(
        replay,
        { goalId: g1.goalId, sourceId: "p2", epoch: "2" },
        "8",
        "9",
        pageOf("p2", eventOf("9")),
      );
      expect(noSource).toBeInstanceOf(IsolationError);

      expect(await inboxOf(g1.goalId)).toEqual([]);
      expect(await cursorOf(g1.goalId)).toBe(8n);
      expect(await jobsByKey(key)).toEqual([]);
      expect(await queueSize()).toBe(before);
    });
  });

  describe("unproven positions", () => {
    it("reports a gap when the caller's previous cursor is past the stored one without consuming events", async () => {
      const g1 = await target("ahead-g1");
      const key = keyOf(g1);
      const before = await queueSize();

      expect(
        await catchUp(replayAt(), g1.binding, "9", "10", pageOf("p1", eventOf("9"), eventOf("10"))),
      ).toEqual({ code: "gap", from: 9n, to: 10n });
      // Rule 2 comes before rule 3: want == prev is still a gap when prev is past the stored cursor.
      expect(
        await catchUp(replayAt(), g1.binding, "10", "10", pageOf("p1", eventOf("10"))),
      ).toEqual({ code: "gap", from: 9n, to: 10n });

      expect(await inboxOf(g1.goalId)).toEqual([]);
      expect(await cursorOf(g1.goalId)).toBe(8n);
      expect(await jobsByKey(key)).toEqual([]);
      expect(await queueSize()).toBe(before);
    });
  });

  describe("disabled, append and replay window", () => {
    it("reports a gap for a disabled source, baseline for a stale binding, and page when caught up", async () => {
      const off = await target("off-g1", { enabled: false });
      const offKey = keyOf(off);
      const atNine = await target("off-at-nine-g1", { enabled: false, cursorVersion: 9n });
      const atNineKey = keyOf(atNine);
      const before = await queueSize();

      expect(await catchUp(replayAt(), off.binding, "8", "9", pageOf("p1", eventOf("9")))).toEqual({
        code: "gap",
        from: 9n,
        to: 9n,
      });
      // Rule 1 comes before rule 4.
      expect(
        await catchUp(replayAt(), bindingFor(off, "1"), "8", "9", pageOf("p1", eventOf("9"))),
      ).toEqual({ code: "baseline", epoch: 2n });
      // Rule 3 comes before rule 4: nothing to fetch is a page even while the source is off.
      expect(
        await catchUp(replayAt(), atNine.binding, "9", "9", pageOf("p1", eventOf("9"))),
      ).toEqual({ code: "page", cursor: 9n, ready: [] });

      expect(await inboxOf(off.goalId)).toEqual([]);
      expect(await cursorOf(off.goalId)).toBe(8n);
      expect(await jobsByKey(offKey)).toEqual([]);
      expect(await inboxOf(atNine.goalId)).toEqual([]);
      expect(await cursorOf(atNine.goalId)).toBe(9n);
      expect(await jobsByKey(atNineKey)).toEqual([]);
      expect(await queueSize()).toBe(before);
    });

    it("reports a gap in append mode even when a page of appended events arrives", async () => {
      const log = await target("append-g1", { mode: "append", cursorVersion: 3n });
      const key = keyOf(log);
      const before = await queueSize();
      const page = pageOf("p1", appendedOf("a1"), appendedOf("a2"));

      expect(await catchUp(replayAt(), log.binding, "3", "4", page)).toEqual({
        code: "gap",
        from: 4n,
        to: 4n,
      });
      // Nothing to fetch is a page: rule 3 comes before rule 4.
      expect(await catchUp(replayAt(), log.binding, "3", "3", page)).toEqual({
        code: "page",
        cursor: 3n,
        ready: [],
      });

      expect(await inboxOf(log.goalId)).toEqual([]);
      expect(await cursorOf(log.goalId)).toBe(3n);
      expect(await jobsByKey(key)).toEqual([]);
      expect(await queueSize()).toBe(before);
    });

    it("reports a gap for a page of another stream mode and never opens its body", async () => {
      const goal = await target("mode-g1");
      const key = keyOf(goal);
      let referenceReads = 0;
      const page = pageOf("p1", {
        ...eventOf("9", "snapshot"),
        get payloadRef() {
          referenceReads++;
          return "sha256:snapshot-only";
        },
      });
      const before = await queueSize();

      // The source is bound as delta and the page is a well-formed snapshot page: the source
      // cannot prove that range from it, so the gap is reported and the page is not opened.
      expect(await catchUp(replayAt(), goal.binding, "8", "9", page)).toEqual({
        code: "gap",
        from: 9n,
        to: 9n,
      });
      expect(referenceReads).toBe(0);
      expect(await inboxOf(goal.goalId)).toEqual([]);
      expect(await cursorOf(goal.goalId)).toBe(8n);
      expect(await jobsByKey(key)).toEqual([]);
      expect(await queueSize()).toBe(before);
    });

    it("leaves the cursor untouched when the goal ends before the source window", async () => {
      const goal = await target("goal-ended");
      const key = keyOf(goal);
      await windowOf(goal, FUTURE);
      await system.goal.update({ where: { id: goal.goalId }, data: { endsAt: new Date(0) } });
      const result = await catchUp(replayAt(), goal.binding, "8", "9", pageOf("p1", eventOf("9")));
      expect(result).toEqual({ code: "gap", from: 9n, to: 9n });
      expect(await cursorOf(goal.goalId)).toBe(8n);
      expect(await inboxOf(goal.goalId)).toEqual([]);
      expect(await jobsByKey(key)).toEqual([]);
    });

    it("keeps an expired UTC replay window closed in a non-UTC transaction", async () => {
      const goal = await target("window-zone");
      const key = keyOf(goal);
      const result = await system.$transaction(async (tx: PageTransaction) => {
        await tx.$executeRaw`SET LOCAL TIME ZONE 'America/New_York'`;
        // Interpreting this UTC timestamp as New York local time would reopen the window.
        await tx.$executeRaw`
          UPDATE "goal_sources"
          SET "replayUntil" = (clock_timestamp() AT TIME ZONE 'UTC') - interval '1 hour'
          WHERE "goalId" = ${goal.goalId} AND "sourceId" = ${goal.sourceId}
        `;
        return replayAt().catchUpIn(tx, goal.binding, "8", "9", pageOf("p1", eventOf("9")));
      });
      expect(result).toEqual({ code: "gap", from: 9n, to: 9n });
      expect(await cursorOf(goal.goalId)).toBe(8n);
      expect(await inboxOf(goal.goalId)).toEqual([]);
      expect(await jobsByKey(key)).toEqual([]);
    });

    it("retains an unproven tail across readers until replay or a new binding", async () => {
      const source = await target("persistent-gap");
      keyOf(source);
      const page = pageOf("p1", eventOf("9"));
      const read = (epoch: string) =>
        readSystem.$transaction((tx) => advanceCursorIn(tx, bindingFor(source, epoch), []));
      await windowOf(source, PAST);
      await catchUp(replayAt(), source.binding, "8", "10", page);
      await catchUp(replayAt(), source.binding, "8", "9", page);
      expect((await read("2")).gap).toEqual({ from: 9n, to: 10n });
      await windowOf(source, FUTURE);
      await catchUp(replayAt(), source.binding, "8", "9", page);
      expect((await read("2")).gap).toEqual({ from: 10n, to: 10n });
      await catchUp(replayAt(), source.binding, "9", "10", pageOf("p1", eventOf("10")));
      expect((await read("2")).gap).toBeNull();
      await windowOf(source, PAST);
      await catchUp(replayAt(), source.binding, "10", "11", pageOf("p1", eventOf("11")));
      await rebind(source, 3n, 0n);
      expect((await read("3")).gap).toBeNull();
    });

    it("reports a gap while the replay window is closed and accepts the page while it is open", async () => {
      const closed = await target("closed-g1");
      const closedAtNine = await target("closed-at-nine-g1", { cursorVersion: 9n });
      const open = await target("open-g1");
      await windowOf(closed, PAST);
      await windowOf(closedAtNine, PAST);
      await windowOf(open, FUTURE);
      const closedKey = keyOf(closed);
      const closedAtNineKey = keyOf(closedAtNine);
      const openKey = keyOf(open);
      const before = await queueSize();

      // The injected backup clock would still allow replay. Only database time closes it.
      clock = new Date("1999-01-01T00:00:00.000Z");
      expect(
        await catchUp(replayAt(), closed.binding, "8", "9", pageOf("p1", eventOf("9"))),
      ).toEqual({ code: "gap", from: 9n, to: 9n });
      // Rule 1 comes before rule 4.
      expect(
        await catchUp(replayAt(), bindingFor(closed, "1"), "8", "9", pageOf("p1", eventOf("9"))),
      ).toEqual({ code: "baseline", epoch: 2n });
      // Rule 3 comes before rule 4: already caught up is a page while the window is closed.
      expect(
        await catchUp(replayAt(), closedAtNine.binding, "9", "9", pageOf("p1", eventOf("9"))),
      ).toEqual({ code: "page", cursor: 9n, ready: [] });

      clock = CLAIMED_AT;
      const result = await catchUp(replayAt(), open.binding, "8", "9", pageOf("p1", eventOf("9")));
      const rows = await inboxOf(open.goalId);
      expect(rows.map((row) => [row.sourceVersion, row.state])).toEqual([[9n, "ready"]]);
      expect(result).toEqual({
        code: "page",
        cursor: 9n,
        ready: [readyEvent(rows[0]!.seq, 9n)],
      });

      expect(await inboxOf(closed.goalId)).toEqual([]);
      expect(await cursorOf(closed.goalId)).toBe(8n);
      expect(await jobsByKey(closedKey)).toEqual([]);
      expect(await inboxOf(closedAtNine.goalId)).toEqual([]);
      expect(await cursorOf(closedAtNine.goalId)).toBe(9n);
      expect(await jobsByKey(closedAtNineKey)).toEqual([]);
      expect(await cursorOf(open.goalId)).toBe(9n);
      expect(await jobsByKey(openKey)).toEqual([protectionOf(open)]);
      expect(await queueSize()).toBe(before + 1);
    });
  });

  describe("snapshot mode", () => {
    it("proves coverage from the newest snapshot up to until", async () => {
      const exact = await target("snap-exact-g1", { mode: "snapshot" });
      const ahead = await target("snap-ahead-g1", { mode: "snapshot" });
      const short = await target("snap-short-g1", { mode: "snapshot" });
      const exactKey = keyOf(exact);
      const aheadKey = keyOf(ahead);
      const shortKey = keyOf(short);
      const before = await queueSize();

      const exactResult = await catchUp(
        replayAt(),
        exact.binding,
        "8",
        "9",
        pageOf("p1", eventOf("9", "snapshot")),
      );
      const exactRows = await inboxOf(exact.goalId);
      expect(exactRows.map((row) => [row.sourceVersion, row.state])).toEqual([[9n, "ready"]]);
      expect(exactResult).toEqual({
        code: "page",
        cursor: 9n,
        ready: [readyEvent(exactRows[0]!.seq, 9n)],
      });
      expect(await cursorOf(exact.goalId)).toBe(9n);

      // A snapshot newer than until still proves the range up to until.
      const aheadResult = await catchUp(
        replayAt(),
        ahead.binding,
        "8",
        "9",
        pageOf("p1", eventOf("10", "snapshot")),
      );
      const aheadRows = await inboxOf(ahead.goalId);
      expect(aheadRows.map((row) => [row.sourceVersion, row.state])).toEqual([[10n, "ready"]]);
      expect(aheadResult).toEqual({
        code: "page",
        cursor: 10n,
        ready: [readyEvent(aheadRows[0]!.seq, 10n)],
      });
      expect(await cursorOf(ahead.goalId)).toBe(10n);

      // A snapshot that stops short leaves the rest uncovered.
      const shortResult = await catchUp(
        replayAt(),
        short.binding,
        "8",
        "10",
        pageOf("p1", eventOf("9", "snapshot")),
      );
      const shortRows = await inboxOf(short.goalId);
      expect(shortRows.map((row) => [row.sourceVersion, row.state])).toEqual([[9n, "ready"]]);
      expect(shortResult).toEqual({ code: "gap", from: 10n, to: 10n });
      expect(await cursorOf(short.goalId)).toBe(9n);

      expect(await jobsByKey(exactKey)).toEqual([protectionOf(exact)]);
      expect(await jobsByKey(aheadKey)).toEqual([protectionOf(ahead)]);
      expect(await jobsByKey(shortKey)).toEqual([protectionOf(short)]);
      expect(await queueSize()).toBe(before + 3);
    });

    it("leaves the cursor at the last good snapshot when an older snapshot arrives and recovers after a fresh one", async () => {
      const g1 = await target("snap-stale-g1", { mode: "snapshot" });
      const key = keyOf(g1);
      const before = await queueSize();

      const stale = await catchUp(
        replayAt(),
        g1.binding,
        "8",
        "10",
        pageOf("p1", eventOf("7", "snapshot")),
      );
      expect(stale).toEqual({ code: "gap", from: 9n, to: 10n });
      let rows = await inboxOf(g1.goalId);
      expect(rows.map((row) => [row.eventKey, row.sourceVersion, row.state])).toEqual([
        ["k7", 7n, "obsolete"],
      ]);
      expect(await cursorOf(g1.goalId)).toBe(8n);
      // acceptPageIn covers a target the page stored a row for; an obsolete snapshot is such a row.
      expect(await jobsByKey(key)).toEqual([protectionOf(g1)]);
      expect(await queueSize()).toBe(before + 1);

      const fresh = await catchUp(
        replayAt(),
        g1.binding,
        "8",
        "9",
        pageOf("p1", eventOf("9", "snapshot")),
      );
      rows = await inboxOf(g1.goalId);
      expect(rows.map((row) => [row.eventKey, row.sourceVersion, row.state])).toEqual([
        ["k7", 7n, "obsolete"],
        ["k9", 9n, "ready"],
      ]);
      expect(fresh).toEqual({
        code: "page",
        cursor: 9n,
        ready: [readyEvent(rows[1]!.seq, 9n)],
      });
      expect(await cursorOf(g1.goalId)).toBe(9n);
    });
  });

  describe("refusals from whole-page receive", () => {
    it("propagates PageConflictError for a conflicting digest or version holder and rolls the whole page back", async () => {
      const g1 = await target("conflict-g1");
      const key = keyOf(g1);
      // A version 9 receipt already stored under this binding with another digest.
      const advanced = await system.goal.update({
        where: { id: g1.goalId },
        data: { nextSeq: { increment: 1 } },
        select: { nextSeq: true, generation: true },
      });
      await system.goalInbox.create({
        data: {
          goalId: g1.goalId,
          seq: advanced.nextSeq - 1n,
          sourceId: "p1",
          epoch: 2n,
          generation: advanced.generation,
          eventKey: "k9",
          kind: "change",
          inputRef: null,
          payloadHash: "first-content",
          sourceVersion: 9n,
          receivedAt: new Date(RECEIVED_AT),
          state: "ready",
          batchId: null,
        },
      });
      const seeded = await inboxOf(g1.goalId);
      const before = await queueSize();
      const replay = replayAt();

      // Same key and version, another digest.
      const sameKey = await refusalOf(replay, g1.binding, "8", "9", pageOf("p1", eventOf("9")));
      expect(sameKey).toBeInstanceOf(PageConflictError);
      expect(sameKey).toMatchObject({ kind: "CONFLICT", code: "page_conflict" });

      // Another key holding the same version.
      const sameVersion = await refusalOf(
        replay,
        g1.binding,
        "8",
        "9",
        pageOf("p1", { ...eventOf("9"), eventKey: "k9-other" }),
      );
      expect(sameVersion).toBeInstanceOf(PageConflictError);

      // The conflict arrives after a new event was accepted: the whole page rolls back.
      const afterNew = await refusalOf(
        replay,
        g1.binding,
        "8",
        "10",
        pageOf("p1", eventOf("10"), eventOf("9")),
      );
      expect(afterNew).toBeInstanceOf(PageConflictError);

      expect(seeded).toHaveLength(1);
      expect(seeded[0]).toMatchObject({
        eventKey: "k9",
        payloadHash: "first-content",
        sourceVersion: 9n,
      });
      expect(await inboxOf(g1.goalId)).toEqual(seeded);
      expect(await cursorOf(g1.goalId)).toBe(8n);
      expect(await jobsByKey(key)).toEqual([]);
      expect(await queueSize()).toBe(before);
    });

    it("refuses a page past MAX_PAGE_RECEIPTS before storing anything and accepts exactly the limit", async () => {
      const crowded = await target("limit-g1");
      const exact = await target("limit-exact-g1");
      const crowdedKey = keyOf(crowded);
      const exactKey = keyOf(exact);
      const before = await queueSize();
      const replay = replayAt();
      const many = (count: number) =>
        pageOf("p1", ...Array.from({ length: count }, (_, index) => eventOf(String(9 + index))));

      const refusal = await refusalOf(
        replay,
        crowded.binding,
        "8",
        String(9 + MAX_PAGE_RECEIPTS),
        many(MAX_PAGE_RECEIPTS + 1),
      );
      expect(refusal).toBeInstanceOf(PageTooLargeError);
      expect(refusal).toMatchObject({ kind: "SERVICE_UNAVAILABLE", code: "page_too_large" });
      transactionRead.mockClear();
      await expect(
        replay.catchUpIn(
          untouched,
          crowded.binding,
          "8",
          String(9 + MAX_PAGE_RECEIPTS),
          many(MAX_PAGE_RECEIPTS + 1),
        ),
      ).rejects.toBeInstanceOf(PageTooLargeError);
      expect(transactionRead).not.toHaveBeenCalled();
      expect(await inboxOf(crowded.goalId)).toEqual([]);
      expect(await cursorOf(crowded.goalId)).toBe(8n);
      expect(await jobsByKey(crowdedKey)).toEqual([]);
      expect(await queueSize()).toBe(before);

      const accepted = await catchUp(
        replay,
        exact.binding,
        "8",
        String(8 + MAX_PAGE_RECEIPTS),
        many(MAX_PAGE_RECEIPTS),
      );
      const rows = await inboxOf(exact.goalId);
      expect(rows).toHaveLength(MAX_PAGE_RECEIPTS);
      expect(rows.every((row) => row.state === "ready")).toBe(true);
      expect(accepted).toEqual({
        code: "page",
        cursor: 8n + BigInt(MAX_PAGE_RECEIPTS),
        ready: rows.map((row, index) => readyEvent(row.seq, BigInt(9 + index))),
      });
      expect(await cursorOf(exact.goalId)).toBe(8n + BigInt(MAX_PAGE_RECEIPTS));
      expect(await jobsByKey(exactKey)).toEqual([protectionOf(exact)]);
      expect(await queueSize()).toBe(before + 1);
    });
  });

  describe("argument rules", () => {
    it("refuses malformed bindings and positions with TypeError before touching the transaction", async () => {
      const g1 = await target("args-g1");
      const key = keyOf(g1);
      const before = await queueSize();
      const page = pageOf("p1", eventOf("9"));
      const replay = replayAt();
      const call = (binding: EventBinding, previousCursor: string, until: string) =>
        replay
          .catchUpIn(untouched, binding, previousCursor, until, page)
          .catch((error: unknown) => error);

      const badBindings: readonly [string, EventBinding][] = [
        ["empty goalId", { ...g1.binding, goalId: "" }],
        ["missing goalId", { sourceId: "p1", epoch: "2" } as unknown as EventBinding],
        ["empty sourceId", { ...g1.binding, sourceId: "" }],
        ["missing sourceId", { goalId: g1.goalId, epoch: "2" } as unknown as EventBinding],
        ["epoch 0", { ...g1.binding, epoch: "0" }],
        ["epoch with a leading zero", { ...g1.binding, epoch: "02" }],
        ["epoch not digits", { ...g1.binding, epoch: "2a" }],
        ["epoch decimal", { ...g1.binding, epoch: "2.0" }],
        ["empty epoch", { ...g1.binding, epoch: "" }],
        ["epoch past 64 bits", { ...g1.binding, epoch: OVER_MAX_POSITION }],
        ["epoch too many digits", { ...g1.binding, epoch: "12345678901234567890" }],
      ];
      for (const [label, binding] of badBindings) {
        expect(await call(binding, "8", "9"), label).toBeInstanceOf(TypeError);
      }

      const badPositions: readonly [string, string, string][] = [
        ["empty previousCursor", "", "9"],
        ["previousCursor with a leading zero", "08", "9"],
        ["negative previousCursor", "-1", "9"],
        ["previousCursor not digits", "8a", "9"],
        ["previousCursor decimal", "8.0", "9"],
        ["previousCursor padded", " 8", "9"],
        ["previousCursor past 64 bits", OVER_MAX_POSITION, "9"],
        ["empty until", "8", ""],
        ["until 0", "0", "0"],
        ["until with a leading zero", "8", "09"],
        ["negative until", "8", "-9"],
        ["until not digits", "8", "9a"],
        ["until decimal", "8", "9.0"],
        ["until past 64 bits", "8", OVER_MAX_POSITION],
        ["until before previousCursor", "9", "8"],
        ["until far before previousCursor", MAX_POSITION, "9223372036854775806"],
      ];
      for (const [label, previousCursor, until] of badPositions) {
        expect(await call(g1.binding, previousCursor, until), label).toBeInstanceOf(TypeError);
      }

      expect(transactionRead).not.toHaveBeenCalled();
      expect(await inboxOf(g1.goalId)).toEqual([]);
      expect(await cursorOf(g1.goalId)).toBe(8n);
      expect(await jobsByKey(key)).toEqual([]);
      expect(await queueSize()).toBe(before);
    });

    it("refuses a page of another source or a malformed page without storing anything", async () => {
      const g1 = await target("shape-g1");
      const key = keyOf(g1);
      const before = await queueSize();
      const replay = replayAt();
      const appended: PageEvent = { ...eventOf("10"), stream: { mode: "append" } };
      const unknownMode = { ...eventOf("9"), stream: { mode: "tally" } } as unknown as PageEvent;
      const malformed: readonly [string, VerifiedPage][] = [
        ["page of another source", pageOf("p2", eventOf("9"))],
        ["empty page", pageOf("p1")],
        ["mixed stream modes", pageOf("p1", eventOf("9"), appended)],
        [
          "delta and snapshot events in one page",
          pageOf("p1", eventOf("9"), eventOf("10", "snapshot")),
        ],
        ["unknown stream mode", pageOf("p1", unknownMode)],
        [
          "event with an unreadable receipt time",
          pageOf("p1", { ...eventOf("9"), receivedAt: "invalid" }),
        ],
        ["event with no payload digest", pageOf("p1", { ...eventOf("9"), payloadHash: "" })],
        [
          "event that is not an object",
          { sourceId: "p1", events: [null] } as unknown as VerifiedPage,
        ],
        ["event key past 192 bytes", pageOf("p1", { ...eventOf("9"), eventKey: "k".repeat(193) })],
        [
          "versioned event with no source version",
          pageOf("p1", { ...eventOf("9"), stream: { mode: "delta" } } as unknown as PageEvent),
        ],
        ["source version of zero", pageOf("p1", eventOf("0"))],
        // The check reads every event of the page, not only the first.
        [
          "later event with an unreadable receipt time",
          pageOf("p1", eventOf("9"), { ...eventOf("10"), receivedAt: "" }),
        ],
      ];
      for (const [label, page] of malformed) {
        await expect(
          replay.catchUpIn(untouched, g1.binding, "8", "9", page),
          label,
        ).rejects.toBeInstanceOf(TypeError);
        const refusal = await refusalOf(replay, g1.binding, "8", "9", page);
        expect(refusal, label).toBeInstanceOf(TypeError);
      }

      expect(transactionRead).not.toHaveBeenCalled();
      expect(await inboxOf(g1.goalId)).toEqual([]);
      expect(await cursorOf(g1.goalId)).toBe(8n);
      expect(await jobsByKey(key)).toEqual([]);
      expect(await queueSize()).toBe(before);
    });

    it("rejects a hole in the event array before SQL and leaves no partial receipt", async () => {
      const goal = await target("sparse");
      const key = keyOf(goal);
      const events = [eventOf("9")];
      events[2] = eventOf("11");
      const page = { sourceId: "p1", events };
      const replay = replayAt();
      await expect(
        replay.catchUpIn(untouched, goal.binding, "8", "11", page),
      ).rejects.toBeInstanceOf(TypeError);
      expect(transactionRead).not.toHaveBeenCalled();
      await expect(catchUp(replay, goal.binding, "8", "11", page)).rejects.toBeInstanceOf(
        TypeError,
      );
      expect(await inboxOf(goal.goalId)).toEqual([]);
      expect(await cursorOf(goal.goalId)).toBe(8n);
      expect(await jobsByKey(key)).toEqual([]);
    });

    it("accepts the largest 64-bit positions and reports baseline for an unknown large epoch", async () => {
      const fromZero = await target("zero-g1", { epoch: 1n, cursorVersion: 0n });
      const toMax = await target("max-g1");
      const epochMax = await target("epoch-max-g1");
      const zeroKey = keyOf(fromZero);
      const maxKey = keyOf(toMax);
      const epochKey = keyOf(epochMax);
      const before = await queueSize();

      const first = await catchUp(
        replayAt(),
        fromZero.binding,
        "0",
        "1",
        pageOf("p1", eventOf("1")),
      );
      const firstRows = await inboxOf(fromZero.goalId);
      expect(firstRows.map((row) => [row.sourceVersion, row.state])).toEqual([[1n, "ready"]]);
      expect(first).toEqual({
        code: "page",
        cursor: 1n,
        ready: [readyEvent(firstRows[0]!.seq, 1n)],
      });

      expect(
        await catchUp(replayAt(), toMax.binding, "8", MAX_POSITION, pageOf("p1", eventOf("9"))),
      ).toEqual({ code: "gap", from: 10n, to: BigInt(MAX_POSITION) });
      expect((await inboxOf(toMax.goalId)).map((row) => [row.sourceVersion, row.state])).toEqual([
        [9n, "ready"],
      ]);
      expect(await cursorOf(toMax.goalId)).toBe(9n);

      expect(
        await catchUp(
          replayAt(),
          bindingFor(epochMax, MAX_POSITION),
          "8",
          "9",
          pageOf("p1", eventOf("9")),
        ),
      ).toEqual({ code: "baseline", epoch: 2n });

      expect(await jobsByKey(zeroKey)).toEqual([protectionOf(fromZero)]);
      expect(await jobsByKey(maxKey)).toEqual([protectionOf(toMax)]);
      expect(await jobsByKey(epochKey)).toEqual([]);
      expect(await inboxOf(epochMax.goalId)).toEqual([]);
      expect(await cursorOf(epochMax.goalId)).toBe(8n);
      expect(await queueSize()).toBe(before + 2);
    });
  });

  describe("transaction and backup", () => {
    it("leaves nothing behind when the caller's transaction rolls back and stores the page on the next commit", async () => {
      const g1 = await target("rollback-g1");
      const key = keyOf(g1);
      const before = await queueSize();
      const page = pageOf("p1", eventOf("9"));

      await expect(
        system.$transaction(
          async (tx: PageTransaction) => {
            const result = await replayAt().catchUpIn(tx, g1.binding, "8", "9", page);
            expect(result).toMatchObject({
              code: "page",
              cursor: 9n,
              ready: [{ sourceVersion: 9n }],
            });
            throw new Error("aborted after catch-up");
          },
          { maxWait: 10_000, timeout: 20_000 },
        ),
      ).rejects.toThrow("aborted after catch-up");

      expect(await inboxOf(g1.goalId)).toEqual([]);
      expect(await cursorOf(g1.goalId)).toBe(8n);
      expect(await jobsByKey(key)).toEqual([]);
      expect(await queueSize()).toBe(before);

      const committed = await catchUp(replayAt(), g1.binding, "8", "9", page);
      const rows = await inboxOf(g1.goalId);
      expect(rows.map((row) => [row.sourceVersion, row.state])).toEqual([[9n, "ready"]]);
      expect(committed).toEqual({
        code: "page",
        cursor: 9n,
        ready: [readyEvent(rows[0]!.seq, 9n)],
      });
      expect(await cursorOf(g1.goalId)).toBe(9n);
      expect(await jobsByKey(key)).toEqual([protectionOf(g1)]);
      expect(await queueSize()).toBe(before + 1);

      // A later rolled-back step leaves the committed cursor, receipt and backup as they were.
      clock = new Date("2026-01-15T09:10:00.000Z");
      await expect(
        system.$transaction(
          async (tx: PageTransaction) => {
            await replayAt().catchUpIn(tx, g1.binding, "9", "10", pageOf("p1", eventOf("10")));
            throw new Error("aborted after the step");
          },
          { maxWait: 10_000, timeout: 20_000 },
        ),
      ).rejects.toThrow("aborted after the step");
      expect(await inboxOf(g1.goalId)).toEqual(rows);
      expect(await cursorOf(g1.goalId)).toBe(9n);
      expect(await jobsByKey(key)).toEqual([protectionOf(g1)]);
      expect(await queueSize()).toBe(before + 1);

      const next = await catchUp(replayAt(), g1.binding, "9", "10", pageOf("p1", eventOf("10")));
      const nextRows = await inboxOf(g1.goalId);
      expect(nextRows).toHaveLength(2);
      expect(next).toEqual({
        code: "page",
        cursor: 10n,
        ready: [readyEvent(nextRows[1]!.seq, 10n)],
      });
      expect(await jobsByKey(key)).toEqual([
        protectionOf(g1, new Date("2026-01-15T09:15:30.000Z")),
      ]);
      expect(await queueSize()).toBe(before + 1);
    });

    it("keys the takeover backup by the goal's generation, the key the fanout acceptor builds", async () => {
      const g1 = await target("generation-g1", { generation: 3n });
      const key = keyOf(g1);
      const before = await queueSize();

      const result = await catchUp(replayAt(), g1.binding, "8", "9", pageOf("p1", eventOf("9")));
      expect(result).toMatchObject({ code: "page", cursor: 9n });

      const tuple = { stage: PROTECTION.stage, workId: g1.goalId, generation: "3" };
      const expected = goalJobKey(tuple);
      expect(expected.key).toBe(key);
      const jobs = await jobsByKey(expected.key);
      expect(jobs).toEqual([
        { identifier: "goal.recover", payload: expected.payload, runAt: DUE_AT },
      ]);
      expect(jobs[0]!.payload).toEqual({ version: 1, ...tuple });
      // Another generation's backup key is not written.
      expect(await jobsByKey(keyOf({ goalId: g1.goalId, generation: "1" }))).toEqual([]);
      expect(await queueSize()).toBe(before + 1);
    });
  });
});
