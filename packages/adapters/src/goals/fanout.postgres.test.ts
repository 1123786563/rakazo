import { randomUUID } from "node:crypto";
import type { GoalJobPayload, JobPublisher } from "@rakazo/adapter-kit";
import { goalJobKey } from "@rakazo/adapter-kit";
import type { EventBinding } from "@rakazo/db";
import { asSystem, createDb, IsolationError, runAsSystem } from "@rakazo/db";
import { unwrapJobPayload } from "@rakazo/logging";
import { Pool } from "pg";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { GraphileJobPublisher } from "../runs/wakeups/wakeup.js";
import type { PageEvent, PageProtection, PageTransaction, VerifiedPage } from "./fanout.js";
import {
  createPageAcceptor,
  MAX_PAGE_RECEIPTS,
  PageConflictError,
  PageTooLargeError,
  PageUnboundError,
} from "./fanout.js";

const databaseUrl = process.env.DATABASE_URL;
const describePostgres = process.env.VERIFY_DATABASE && databaseUrl ? describe : describe.skip;

type JobRow = { identifier: string; payload: GoalJobPayload; runAt: Date };
type InboxRow = {
  eventKey: string;
  sourceVersion: bigint | null;
  payloadHash: string;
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
type Target = { goalId: string; generation: string; binding: EventBinding };
type Jobs = Pick<JobPublisher, "enqueueIn" | "cancelIn">;

const RECEIVED_AT = "2026-01-15T09:00:00.000Z";
const PROTECTION: PageProtection = {
  stage: "attempt",
  timeoutSeconds: 300,
  marginSeconds: 30,
};
const CLAIMED_AT = new Date("2026-01-15T09:00:00.000Z");
const DUE_AT = new Date("2026-01-15T09:05:30.000Z");

/** A versioned event of a source, keyed and hashed by its version. */
const eventOf = (sourceVersion: string): PageEvent => ({
  eventKey: `k${sourceVersion}`,
  kind: "change",
  receivedAt: RECEIVED_AT,
  payloadRef: `sha256:h${sourceVersion}`,
  payloadHash: `h${sourceVersion}`,
  stream: { mode: "delta", sourceVersion },
});
const pageOf = (sourceId: string, ...events: PageEvent[]): VerifiedPage => ({ sourceId, events });
const received = (sourceVersion: string): InboxRow => ({
  eventKey: `k${sourceVersion}`,
  sourceVersion: BigInt(sourceVersion),
  payloadHash: `h${sourceVersion}`,
  state: "ready",
});

describePostgres("acceptPageIn (PostgreSQL)", () => {
  // Eight connections: one may be held by a test while a page still needs its own.
  const db = createDb(databaseUrl!, { poolMax: 8 });
  const system = asSystem(db.prisma);
  // Read back on a second pool, so the read runs on a connection that ran no call.
  const reader = createDb(databaseUrl!);
  const readSystem = asSystem(reader.prisma);
  const writerPool = new Pool({ connectionString: databaseUrl, max: 4 });
  const readerPool = new Pool({ connectionString: databaseUrl, max: 2 });
  const publisher = new GraphileJobPublisher(writerPool);
  const suffix = randomUUID();
  const organization = `goal-fanout-org-${suffix}`;
  const space = `goal-fanout-space-${suffix}`;
  const userId = `goal-fanout-user-${suffix}`;
  /** The keys the tests name, removed after each test. */
  const created = new Set<string>();
  let botId = "";
  let membershipId = "";
  let threadId = "";
  let connectionId = "";
  let clock = CLAIMED_AT;

  /** The key of a target's takeover backup, remembered so the test that names it removes it. */
  const keyOf = (target: Target): string => {
    const key = goalJobKey({
      stage: PROTECTION.stage,
      workId: target.goalId,
      generation: target.generation,
    }).key;
    created.add(key);
    return key;
  };
  /** The takeover backup one target holds after a page, as the queue stores it. */
  const protectionOf = (target: Target, runAt = DUE_AT): JobRow => ({
    identifier: "goal.recover",
    payload: {
      version: 1,
      stage: PROTECTION.stage,
      workId: target.goalId,
      generation: target.generation,
    },
    runAt,
  });
  const acceptorAt = (jobs: Jobs = publisher) => createPageAcceptor(jobs, PROTECTION, () => clock);

  const accept = (
    acceptor: ReturnType<typeof createPageAcceptor>,
    page: VerifiedPage,
    targets: readonly EventBinding[],
  ) =>
    system.$transaction((tx: PageTransaction) => acceptor.acceptPageIn(tx, page, targets), {
      maxWait: 10_000,
      timeout: 20_000,
    });
  /** The refusal a call ends in, instead of the rejection going unhandled. */
  const refusalOf = async (
    acceptor: ReturnType<typeof createPageAcceptor>,
    page: VerifiedPage,
    targets: readonly EventBinding[],
  ) => accept(acceptor, page, targets).catch((error: unknown) => error);

  /** A goal with the source bound to it, as a target of the source's pages. */
  const target = async (name: string, setup: SourceSetup = {}): Promise<Target> => {
    const goalId = `goal-fanout-${name}-${suffix}`;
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
    const sourceId = setup.sourceId ?? "feed";
    const epoch = setup.epoch ?? 1n;
    await system.goalSource.create({
      data: {
        goalId,
        sourceId,
        bindingRef: connectionId,
        routineId: null,
        mode: setup.mode ?? "delta",
        epoch,
        cursorVersion: setup.cursorVersion ?? 7n,
        enabled: setup.enabled ?? true,
      },
    });
    return {
      goalId,
      generation: (setup.generation ?? 1n).toString(),
      binding: { goalId, sourceId, epoch: epoch.toString() },
    };
  };

  const inboxOf = (goalId: string) =>
    readSystem.goalInbox.findMany({
      where: { goalId },
      orderBy: { seq: "asc" },
      select: { eventKey: true, sourceVersion: true, payloadHash: true, state: true },
    });
  const cursorOf = (goalId: string, sourceId = "feed") =>
    readSystem.goalSource
      .findUniqueOrThrow({
        where: { goalId_sourceId: { goalId, sourceId } },
        select: { cursorVersion: true },
      })
      .then((row) => row.cursorVersion);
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
  /** What another connection reads of two targets: their receipts, cursors and backups. */
  const stateOf = async (first: Target, second: Target, sourceId = "feed") => ({
    first: await inboxOf(first.goalId),
    second: await inboxOf(second.goalId),
    cursors: [await cursorOf(first.goalId, sourceId), await cursorOf(second.goalId, sourceId)],
    jobs: [await jobsByKey(keyOf(first)), await jobsByKey(keyOf(second))],
  });
  const sceneOf = (g1: Target, g2: Target, ...versions: string[]) => ({
    first: versions.map(received),
    second: versions.map(received),
    cursors:
      versions.at(-1) === undefined
        ? [7n, 7n]
        : [BigInt(versions.at(-1)!), BigInt(versions.at(-1)!)],
    jobs: [[protectionOf(g1)], [protectionOf(g2)]],
  });

  beforeAll(async () => {
    await system.organization.create({
      data: { id: organization, name: "Goal fan-out", slug: organization, createdAt: new Date() },
    });
    await system.space.create({ data: { id: space, organizationId: organization, name: "Goals" } });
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

  it("stores one receipt per target, moves each cursor from 7 to 8 once and replays the page unchanged", async () => {
    const g1 = await target("scene-g1");
    const g2 = await target("scene-g2");
    const acceptor = acceptorAt();
    const page = pageOf("feed", eventOf("8"));
    // The scene names the targets newest first; two replays follow the first delivery.
    const newestFirst = [g2.binding, g1.binding];

    expect(await accept(acceptor, page, newestFirst)).toBe(8n);
    expect(await stateOf(g1, g2)).toEqual(sceneOf(g1, g2, "8"));

    // Two replays follow, the second after the clock moved: nothing new is stored and the
    // backups keep the due time of the delivery that stored them.
    clock = new Date("2026-01-15T09:30:00.000Z");
    expect(await accept(acceptor, page, newestFirst)).toBe(8n);
    expect(await accept(acceptor, page, [g1.binding, g2.binding])).toBe(8n);
    expect(await stateOf(g1, g2)).toEqual(sceneOf(g1, g2, "8"));
  });

  it("covers the targets in target order whichever order the page names them in", async () => {
    const g1 = await target("sorted-g1");
    const g2 = await target("sorted-g2");
    const covered: string[] = [];
    const recording: Jobs = {
      enqueueIn: async (tx, job) => {
        if (job.replaceKey) covered.push(job.replaceKey);
        await publisher.enqueueIn(tx, job);
      },
      cancelIn: (tx, key) => publisher.cancelIn(tx, key),
    };

    expect(
      await accept(acceptorAt(recording), pageOf("feed", eventOf("8")), [g2.binding, g1.binding]),
    ).toBe(8n);
    expect(covered).toEqual([keyOf(g1), keyOf(g2)]);
  });

  it("leaves nothing behind when the page fails after the first target was written, and the same page recovers both", async () => {
    const g1 = await target("fail-g1");
    const g2 = await target("fail-g2");
    const before = await queueSize();
    let covers = 0;
    const interrupted: Jobs = {
      enqueueIn: async (tx, job) => {
        // The first target's receipt and backup are written; the page dies covering the second.
        covers += 1;
        if (covers === 2) throw new Error("Interrupted after first target");
        await publisher.enqueueIn(tx, job);
      },
      cancelIn: (tx, key) => publisher.cancelIn(tx, key),
    };
    const page = pageOf("feed", eventOf("8"));
    const page8 = [g1.binding, g2.binding] as const;

    await expect(accept(acceptorAt(interrupted), page, page8)).rejects.toThrow(
      "Interrupted after first target",
    );
    // Another connection reads what committed: no receipt, no cursor step, no backup.
    expect(await stateOf(g1, g2)).toEqual({
      first: [],
      second: [],
      cursors: [7n, 7n],
      jobs: [[], []],
    });
    expect(await queueSize()).toBe(before);

    clock = new Date("2026-01-15T09:10:00.000Z");
    expect(await accept(acceptorAt(), page, page8)).toBe(8n);
    expect(await accept(acceptorAt(), page, page8)).toBe(8n);
    expect(await stateOf(g1, g2)).toEqual({
      ...sceneOf(g1, g2, "8"),
      jobs: [
        [protectionOf(g1, new Date("2026-01-15T09:15:30.000Z"))],
        [protectionOf(g2, new Date("2026-01-15T09:15:30.000Z"))],
      ],
    });
  });

  it("refuses the whole page when a target holds the same key with another digest, and keeps the first records", async () => {
    const g1 = await target("conflict-g1");
    const g2 = await target("conflict-g2");
    const acceptor = acceptorAt();
    const page = pageOf("feed", eventOf("8"));
    // An earlier delivery reached one target only; the other holds the key with another content.
    expect(await accept(acceptor, page, [g1.binding])).toBe(8n);
    const advanced = await system.goal.update({
      where: { id: g2.goalId },
      data: { nextSeq: { increment: 1 } },
      select: { nextSeq: true, generation: true },
    });
    await system.goalInbox.create({
      data: {
        goalId: g2.goalId,
        seq: advanced.nextSeq - 1n,
        sourceId: "feed",
        epoch: 1n,
        generation: advanced.generation,
        eventKey: "k8",
        kind: "change",
        inputRef: null,
        payloadHash: "first-content",
        sourceVersion: 8n,
        receivedAt: new Date(RECEIVED_AT),
        state: "ready",
        batchId: null,
      },
    });
    const before = await queueSize();

    const refusal = await refusalOf(acceptor, page, [g1.binding, g2.binding]);
    expect(refusal).toBeInstanceOf(PageConflictError);
    expect(refusal).toMatchObject({ kind: "CONFLICT", code: "page_conflict" });

    expect(await stateOf(g1, g2)).toEqual({
      first: [received("8")],
      second: [{ ...received("8"), payloadHash: "first-content" }],
      cursors: [8n, 7n],
      jobs: [[protectionOf(g1)], []],
    });
    expect(await queueSize()).toBe(before);
  });

  it("refuses a page past the synchronous limit before writing anything", async () => {
    const g1 = await target("limit-g1");
    const before = await queueSize();
    const page = pageOf("feed", eventOf("6"), eventOf("7"));
    const acceptor = acceptorAt();
    const crowd = (count: number): EventBinding[] =>
      Array.from({ length: count }, (_, index) => ({
        goalId: `goal-fanout-absent-${index}`,
        sourceId: "feed",
        epoch: "1",
      }));

    // 51 targets of two events: fewer targets than the limit, more receipts than it.
    const refusal = await refusalOf(acceptor, page, [g1.binding, ...crowd(MAX_PAGE_RECEIPTS / 2)]);
    expect(refusal).toBeInstanceOf(PageTooLargeError);
    expect(refusal).toMatchObject({ kind: "SERVICE_UNAVAILABLE", code: "page_too_large" });

    // Exactly the limit is not past it: the call goes on to the store and finds the absent goals.
    await expect(accept(acceptor, page, crowd(MAX_PAGE_RECEIPTS / 2))).rejects.toBeInstanceOf(
      IsolationError,
    );
    expect(await stateOf(g1, g1)).toEqual({
      first: [],
      second: [],
      cursors: [7n, 7n],
      jobs: [[], []],
    });
    expect(await queueSize()).toBe(before);
  });

  it("passes over a target whose binding is off, and advances only the targets that hold the page", async () => {
    const g1 = await target("off-g1");
    const off = await target("off-g2", { enabled: false });

    expect(
      await accept(acceptorAt(), pageOf("feed", eventOf("8")), [g1.binding, off.binding]),
    ).toBe(8n);
    expect(await stateOf(g1, off)).toEqual({
      first: [received("8")],
      second: [],
      cursors: [8n, 7n],
      jobs: [[protectionOf(g1)], []],
    });
  });

  it("refuses a page none of whose targets holds a current binding, and writes nothing", async () => {
    const rebound = await target("rebound", { epoch: 2n });
    const before = await queueSize();

    const refusal = await refusalOf(
      acceptorAt(),
      pageOf("feed", eventOf("8")),
      // Delivered under the binding the source had before it was bound again.
      [{ goalId: rebound.goalId, sourceId: "feed", epoch: "1" }],
    );
    expect(refusal).toBeInstanceOf(PageUnboundError);
    expect(refusal).toMatchObject({ kind: "CONFLICT", code: "page_unbound" });
    expect(await stateOf(rebound, rebound)).toEqual({
      first: [],
      second: [],
      cursors: [7n, 7n],
      jobs: [[], []],
    });
    expect(await queueSize()).toBe(before);
  });

  it("leaves a target that is behind at its cursor with its event held as a gap, and still protects it", async () => {
    const g1 = await target("gap-g1");
    const behind = await target("gap-g2", { cursorVersion: 5n });
    const acceptor = acceptorAt();

    // The position both targets share is the one the page could not complete for the second.
    expect(await accept(acceptor, pageOf("feed", eventOf("8")), [g1.binding, behind.binding])).toBe(
      5n,
    );
    expect(await stateOf(g1, behind)).toEqual({
      first: [received("8")],
      second: [{ ...received("8"), state: "gap" }],
      cursors: [8n, 5n],
      jobs: [[protectionOf(g1)], [protectionOf(behind)]],
    });

    // The re-read brings the missing versions: the held event turns ready and the cursor joins.
    expect(
      await accept(acceptor, pageOf("feed", eventOf("6"), eventOf("7")), [behind.binding]),
    ).toBe(8n);
    expect(await inboxOf(behind.goalId)).toEqual([received("8"), received("6"), received("7")]);
    expect(await cursorOf(behind.goalId)).toBe(8n);
  });

  it("takes a page of several events as one page per target: a receipt each, one backup, the cursor at the end", async () => {
    const g1 = await target("many-g1", { cursorVersion: 5n });
    const g2 = await target("many-g2", { cursorVersion: 5n });
    const covered: string[] = [];
    const recording: Jobs = {
      enqueueIn: async (tx, job) => {
        if (job.replaceKey) covered.push(job.replaceKey);
        await publisher.enqueueIn(tx, job);
      },
      cancelIn: (tx, key) => publisher.cancelIn(tx, key),
    };

    expect(
      await accept(acceptorAt(recording), pageOf("feed", eventOf("6"), eventOf("7")), [
        g1.binding,
        g2.binding,
      ]),
    ).toBe(7n);
    expect(await stateOf(g1, g2)).toEqual(sceneOf(g1, g2, "6", "7"));
    // One backup per target, not one per event.
    expect(covered).toEqual([keyOf(g1), keyOf(g2)]);
  });

  it("protects a target when only part of the page is new", async () => {
    const behind = await target("partly", { cursorVersion: 5n });
    const acceptor = acceptorAt();
    // The later event arrived on its own first and waits as a gap.
    expect(await accept(acceptor, pageOf("feed", eventOf("7")), [behind.binding])).toBe(5n);

    clock = new Date("2026-01-15T09:20:00.000Z");
    expect(
      await accept(acceptor, pageOf("feed", eventOf("6"), eventOf("7")), [behind.binding]),
    ).toBe(7n);
    expect(await inboxOf(behind.goalId)).toEqual([received("7"), received("6")]);
    // The first event is new, so the page covers the target again at the later due time.
    expect(await jobsByKey(keyOf(behind))).toEqual([
      protectionOf(behind, new Date("2026-01-15T09:25:30.000Z")),
    ]);
  });

  it("keys the backup by the goal's generation", async () => {
    const third = await target("third", { generation: 3n });

    expect(await accept(acceptorAt(), pageOf("feed", eventOf("8")), [third.binding])).toBe(8n);
    expect(await jobsByKey(keyOf(third))).toEqual([protectionOf(third)]);
  });

  it("keys the backup by the generation the goal has when the page reaches it", async () => {
    const g1 = await target("waiting-g1");
    const g2 = await target("waiting-g2");
    // Two warm connections whose sessions keep the system settings, so one can lock protected
    // rows while the page reuses the other instead of opening one of its own.
    const connect = () => runAsSystem("goal fan-out test: hold a target", () => db.pool.connect());
    const spare = await connect();
    const hold = await connect();
    spare.release();
    const waiting = async () => {
      const result = await hold.query<{ waiting: string }>(
        `select count(*)::text as waiting from pg_stat_activity
         where wait_event_type = 'Lock' and pid <> pg_backend_pid()
           and datname = current_database()`,
      );
      return Number(result.rows[0]!.waiting);
    };

    try {
      await hold.query("begin");
      await hold.query("select 1 from goals where id = $1 for update", [g2.goalId]);
      // The page starts while its second target is held, and waits for that row.
      const pending = accept(acceptorAt(), pageOf("feed", eventOf("8")), [g1.binding, g2.binding]);
      // Waits until PostgreSQL itself shows the page waiting for the held row.
      for (let polls = 0; (await waiting()) === 0; polls += 1) {
        if (polls === 80)
          throw new Error("timed out waiting for the page to block on the held row");
        await new Promise((resolve) => setTimeout(resolve, 50));
      }
      // The goal moves to its next generation while the page waits.
      await hold.query("update goals set generation = generation + 1 where id = $1", [g2.goalId]);
      await hold.query("commit");
      expect(await pending).toBe(8n);
    } finally {
      await hold.query("rollback").catch(() => undefined);
      hold.release();
    }

    // The receipt was stored under the next generation, so that generation holds the backup.
    const next = { ...g2, generation: "2" };
    expect(await jobsByKey(keyOf(next))).toEqual([protectionOf(next)]);
  });

  it("leaves the cursor of an appended source where it is", async () => {
    const log = await target("append", { sourceId: "log", mode: "append", cursorVersion: 0n });
    const appended: PageEvent = { ...eventOf("1"), stream: { mode: "append" } };

    expect(await accept(acceptorAt(), pageOf("log", appended), [log.binding])).toBe(0n);
    expect(await inboxOf(log.goalId)).toEqual([{ ...received("1"), sourceVersion: null }]);
    expect(await cursorOf(log.goalId, "log")).toBe(0n);
    expect(await jobsByKey(keyOf(log))).toEqual([protectionOf(log)]);
  });

  it("takes concurrent deliveries of one page as one delivery", async () => {
    const g1 = await target("race-g1");
    const g2 = await target("race-g2");
    const acceptor = acceptorAt();
    const page = pageOf("feed", eventOf("8"));

    expect(
      await Promise.all([
        accept(acceptor, page, [g1.binding, g2.binding]),
        accept(acceptor, page, [g2.binding, g1.binding]),
      ]),
    ).toEqual([8n, 8n]);
    expect(await stateOf(g1, g2)).toEqual(sceneOf(g1, g2, "8"));
  });

  it("refuses a malformed page or target list before anything is written", async () => {
    const g1 = await target("shape-g1");
    const g2 = await target("shape-g2");
    const acceptor = acceptorAt();
    const page = pageOf("feed", eventOf("8"));
    const ofAnotherSource: EventBinding = { goalId: g2.goalId, sourceId: "log", epoch: "1" };
    const absent: EventBinding = {
      goalId: `goal-fanout-absent-${suffix}`,
      sourceId: "feed",
      epoch: "1",
    };
    const appended: PageEvent = { ...eventOf("9"), stream: { mode: "append" } };
    const malformed: readonly [unknown, unknown][] = [
      [{ sourceId: "feed", events: [] }, [g1.binding]],
      // A page that mixes stream modes: a target would take the first event and hold the second.
      [{ sourceId: "feed", events: [eventOf("8"), appended] }, [g1.binding]],
      // A stream mode no source has: every target would hold it, which is not a refusal of the page.
      [
        { sourceId: "feed", events: [{ ...eventOf("9"), stream: { mode: "tally" } }] },
        [g1.binding],
      ],
      [page, []],
      [page, [g1.binding, g1.binding]],
      [page, [g1.binding, ofAnotherSource]],
      [page, [{ goalId: g2.goalId, sourceId: "feed" }]],
      [page, [{ goalId: "", sourceId: "feed", epoch: "1" }]],
      [page, g1.binding],
    ];

    for (const [badPage, badTargets] of malformed) {
      const refusal = await refusalOf(
        acceptor,
        badPage as VerifiedPage,
        badTargets as readonly EventBinding[],
      );
      expect(refusal, JSON.stringify([badPage, badTargets])).toBeInstanceOf(TypeError);
    }
    await expect(accept(acceptor, page, [absent])).rejects.toBeInstanceOf(IsolationError);
    expect(await stateOf(g1, g1)).toEqual({
      first: [],
      second: [],
      cursors: [7n, 7n],
      jobs: [[], []],
    });
  });
});
