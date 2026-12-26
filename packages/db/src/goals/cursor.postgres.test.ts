import { randomUUID } from "node:crypto";
import { deferred } from "@rakazo/core/test-async";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import type { Prisma, PrismaClient } from "../database/client.js";
import { createDb } from "../database/client.js";
import { asSystem, runAsSystem, runAsTenant } from "../database/row-security.js";
import { IsolationError } from "../database/scope.js";
import type { CursorAdvance, CursorGap, ReadyEvent } from "./cursor.js";
import { advanceCursorIn } from "./cursor.js";
import type { EventBinding, SourceEnvelope } from "./receive.js";
import { receiveIn } from "./receive.js";

const databaseUrl = process.env.DATABASE_URL;
const describePostgres = process.env.VERIFY_DATABASE && databaseUrl ? describe : describe.skip;

/** What the inbox holds an event as, as `receive.ts` names it. */
type State = "gap" | "ready" | "attached" | "applied" | "obsolete" | "held" | "quarantined";

type Member = { userId: string; membershipId: string; threadId: string };
type SourceSetup = {
  mode?: "append" | "snapshot" | "delta";
  epoch?: bigint;
  cursorVersion?: bigint;
  enabled?: boolean;
};
type EnvelopeSetup = {
  eventKey?: string;
  mode?: "append" | "snapshot" | "delta";
  sourceVersion?: string;
};
/** An inbox row the fixture stores itself. */
type Seed = {
  sourceId?: string;
  epoch?: bigint;
  sourceVersion: bigint;
  state: State;
  batchId?: string;
};

const RECEIVED_AT = new Date("2026-01-15T09:00:00.000Z");
// What a source of the first binding reads back as once it was created and never bound again.
const storedSource = (mode: "append" | "snapshot" | "delta", cursorVersion: bigint) => ({
  epoch: 1n,
  mode,
  cursorVersion,
  enabled: true,
});
const accepted = { code: "accepted", payloadHash: "h1" } as const;
// A ready event and a re-read range as the call reports them.
const readyEvent = (seq: bigint, sourceVersion: bigint): ReadyEvent => ({ seq, sourceVersion });
const gapOf = (from: bigint, to: bigint): CursorGap => ({ from, to });

describePostgres("advanceCursorIn (PostgreSQL)", () => {
  const suffix = randomUUID();
  const organization = `goal-cursor-org-${suffix}`;
  const space = `goal-cursor-space-${suffix}`;
  const reason = "goal cursor test";
  let db: ReturnType<typeof createDb>;
  let reader: ReturnType<typeof createDb>;
  let prisma: PrismaClient;
  let system: PrismaClient;
  let ada: Member;
  let botId = "";
  let connectionId = "";
  const userIds: string[] = [];

  const addUser = async (name: string): Promise<{ userId: string }> => {
    const userId = `goal-cursor-${name}-${suffix}`;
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

  // A member instance in the Space, with the private chat the goal is started in.
  const join = async (user: { userId: string }): Promise<Member> => {
    const membership = await system.spaceMember.create({
      data: {
        id: randomUUID(),
        organizationId: organization,
        spaceId: space,
        userId: user.userId,
        role: "owner",
        createdAt: new Date(),
      },
    });
    const thread = await system.thread.create({
      data: {
        spaceId: space,
        userId: user.userId,
        memberBotId: botId,
        memberUserId: user.userId,
      },
    });
    return { userId: user.userId, membershipId: membership.id, threadId: thread.id };
  };

  const addGoal = async (name: string, generation = 1n) => {
    const id = `goal-cursor-${name}-${suffix}`;
    await system.goal.create({
      data: {
        id,
        spaceId: space,
        ownerId: ada.userId,
        membershipId: ada.membershipId,
        botId,
        threadId: ada.threadId,
        creationKey: `k-${id}`,
        creationHash: `hash-${id}`,
        instructionRef: `instruction-${id}`,
        policyRef: `policy-${id}`,
        generation,
      },
    });
    return id;
  };

  const addSource = (goalId: string, sourceId = "feed", setup: SourceSetup = {}) =>
    system.goalSource.create({
      data: {
        goalId,
        sourceId,
        bindingRef: connectionId,
        routineId: null,
        mode: setup.mode ?? "delta",
        epoch: setup.epoch ?? 1n,
        cursorVersion: setup.cursorVersion ?? 0n,
        enabled: setup.enabled ?? true,
      },
    });

  const addBatch = (goalId: string, batchId = "first") =>
    system.goalBatch.create({
      data: { goalId, batchId, runId: null, generation: 1n, state: "open" },
    });

  const bindingOf = (goalId: string, epoch = "1", sourceId = "feed"): EventBinding => ({
    goalId,
    sourceId,
    epoch,
  });

  const envelopeOf = (binding: EventBinding, setup: EnvelopeSetup = {}): SourceEnvelope => {
    const mode = setup.mode ?? "delta";
    return {
      goalId: binding.goalId,
      sourceId: binding.sourceId,
      sourceEpoch: binding.epoch,
      eventKey: setup.eventKey ?? "k7",
      kind: "change",
      receivedAt: RECEIVED_AT.toISOString(),
      payloadRef: "sha256:h1",
      payloadHash: "h1",
      stream: mode === "append" ? { mode } : { mode, sourceVersion: setup.sourceVersion ?? "1" },
    };
  };

  // A delta event (`d8`) or a snapshot (`s8`) of a source version, keyed by it.
  const versioned = (
    binding: EventBinding,
    sourceVersion: string,
    mode: "delta" | "snapshot" = "delta",
  ) =>
    envelopeOf(binding, {
      mode,
      eventKey: `${mode === "snapshot" ? "s" : "d"}${sourceVersion}`,
      sourceVersion,
    });

  const deliver = (binding: EventBinding, envelope: SourceEnvelope) =>
    runAsSystem(reason, () =>
      prisma.$transaction((tx) => receiveIn(tx, binding, envelope), {
        maxWait: 10_000,
        timeout: 20_000,
      }),
    );

  const advance = (binding: EventBinding, received: readonly string[]) =>
    runAsSystem(reason, () =>
      prisma.$transaction((tx) => advanceCursorIn(tx, binding, received), {
        maxWait: 10_000,
        timeout: 20_000,
      }),
    );
  // The same call with inputs of any shape, for the refusals.
  const attempt = (binding: EventBinding, received: unknown) =>
    advance(binding, received as readonly string[]);

  // Stores an event as no writer stores it yet (held, quarantined, attached, applied), or an
  // arrival without its delivery, with the system client. It takes the goal's next arrival number
  // as `receiveIn` does, so a later delivery never collides with it.
  const seed = async (goalId: string, setup: Seed): Promise<bigint> => {
    const advanced = await system.goal.update({
      where: { id: goalId },
      data: { nextSeq: { increment: 1 } },
      select: { nextSeq: true, generation: true },
    });
    const seq = advanced.nextSeq - 1n;
    await system.goalInbox.create({
      data: {
        goalId,
        seq,
        sourceId: setup.sourceId ?? "feed",
        epoch: setup.epoch ?? 1n,
        generation: advanced.generation,
        eventKey: `v${setup.sourceVersion}`,
        kind: "change",
        inputRef: null,
        payloadHash: `h${setup.sourceVersion}`,
        sourceVersion: setup.sourceVersion,
        receivedAt: RECEIVED_AT,
        state: setup.state,
        batchId: setup.batchId ?? null,
      },
    });
    return seq;
  };

  // Read back on a second pool, so the read runs on a connection that ran no call.
  const inboxOf = (goalId: string) =>
    runAsSystem(reason, () =>
      reader.prisma.goalInbox.findMany({
        where: { goalId },
        orderBy: { seq: "asc" },
        select: {
          seq: true,
          sourceId: true,
          epoch: true,
          eventKey: true,
          sourceVersion: true,
          state: true,
          batchId: true,
        },
      }),
    );
  const sourceOf = (goalId: string, sourceId = "feed") =>
    runAsSystem(reason, () =>
      reader.prisma.goalSource.findUniqueOrThrow({
        where: { goalId_sourceId: { goalId, sourceId } },
        select: { epoch: true, mode: true, cursorVersion: true, enabled: true },
      }),
    );
  const goalOf = (goalId: string) =>
    runAsSystem(reason, () =>
      reader.prisma.goal.findUniqueOrThrow({
        where: { id: goalId },
        select: { nextSeq: true, generation: true },
      }),
    );
  // The consumption query: the events the goal may take now, in arrival order.
  const consumableOf = (goalId: string) =>
    runAsSystem(reason, () =>
      reader.prisma.goalInbox.findMany({
        where: { goalId, state: "ready" },
        orderBy: { seq: "asc" },
        select: { seq: true, sourceId: true, sourceVersion: true },
      }),
    );

  // A raw client whose session keeps the system settings, so it can lock protected rows.
  const barrierClient = (what: string) =>
    runAsSystem(`test barrier: ${what}`, () => db.pool.connect());

  // Keeps a rejection from going unhandled while the test waits on a barrier.
  const track = <T>(work: Promise<T>): Promise<T> => {
    work.catch(() => undefined);
    return work;
  };

  // The sessions waiting for a lock `holder` holds, as PostgreSQL itself reports them.
  const blockedOn = async (holder: number) => {
    const monitor = await db.pool.connect();
    try {
      const { rows } = await monitor.query(
        "SELECT pid FROM pg_stat_activity WHERE wait_event_type = 'Lock' AND pg_blocking_pids(pid) @> ARRAY[$1::int]",
        [holder],
      );
      return rows.length;
    } finally {
      monitor.release();
    }
  };

  // Waits until PostgreSQL itself shows a session waiting for a lock `holder` holds.
  const waitForBlockedOn = async (holder: number, what: string) => {
    await vi.waitFor(
      async () => {
        if ((await blockedOn(holder)) === 0) {
          throw new Error(`timed out waiting for ${what} to block on backend ${holder}`);
        }
      },
      { interval: 100, timeout: 4_000 },
    );
  };

  beforeAll(async () => {
    db = createDb(databaseUrl!, { poolMax: 8 });
    reader = createDb(databaseUrl!);
    prisma = db.prisma;
    system = asSystem(prisma);
    await system.organization.create({
      data: { id: organization, name: "Goal cursor", slug: organization, createdAt: new Date() },
    });
    await system.space.create({ data: { id: space, organizationId: organization, name: "Goals" } });
    const adaUser = await addUser("ada");
    botId = (
      await system.bot.create({
        data: { spaceId: space, userId: adaUser.userId, name: "Planner", color: "blue" },
      })
    ).id;
    ada = await join(adaUser);
    connectionId = (
      await system.connection.create({
        data: {
          spaceId: space,
          userId: ada.userId,
          connectorId: "mail",
          provider: "imap",
          displayName: "Feed",
          status: "connected",
        },
        select: { id: true },
      })
    ).id;
  });

  afterAll(async () => {
    if (!prisma) return;
    try {
      await system.goal.deleteMany({ where: { spaceId: space } });
      await system.organization.deleteMany({ where: { id: organization } });
      await system.user.deleteMany({ where: { id: { in: userIds } } });
    } finally {
      await prisma.$disconnect();
      await db.pool.end();
      await reader.prisma.$disconnect();
      await reader.pool.end();
    }
  });

  it("keeps the cursor at 7 while 9 waits for 8, takes 8 then 9 in once 8 arrives, and reports nothing again when 8 is redelivered", async () => {
    const goalId = await addGoal("scenario");
    await addSource(goalId, "feed", { mode: "delta", cursorVersion: 7n });
    const binding = bindingOf(goalId);

    // Step 1: 9 arrives past the gap. Its call moves nothing and asks for 8.
    expect(await deliver(binding, versioned(binding, "9"))).toEqual({
      ...accepted,
      seq: 1n,
      state: "gap",
      sourceVersion: 9n,
      start: false,
    });
    expect(await advance(binding, ["9"])).toEqual({
      cursor: 7n,
      ready: [],
      gap: gapOf(8n, 8n),
    });
    expect(await sourceOf(goalId)).toEqual(storedSource("delta", 7n));
    // The head of the line waits: nothing can be consumed.
    expect(await consumableOf(goalId)).toEqual([]);

    // Step 2: 8 arrives ready. Its call takes 8 and 9 in and reports both, in source order.
    expect(await deliver(binding, versioned(binding, "8"))).toEqual({
      ...accepted,
      seq: 2n,
      state: "ready",
      sourceVersion: 8n,
      start: true,
    });
    expect(await advance(binding, ["8"])).toEqual({
      cursor: 9n,
      ready: [readyEvent(2n, 8n), readyEvent(1n, 9n)],
      gap: null,
    });
    expect(await sourceOf(goalId)).toEqual(storedSource("delta", 9n));
    const both = [
      { seq: 1n, sourceId: "feed", sourceVersion: 9n },
      { seq: 2n, sourceId: "feed", sourceVersion: 8n },
    ];
    expect(await consumableOf(goalId)).toEqual(both);

    // Step 3: 8 is delivered again. Its call reports nothing, so nothing is consumed twice.
    expect(await deliver(binding, versioned(binding, "8"))).toEqual({
      code: "replayed",
      seq: 2n,
      state: "ready",
      sourceVersion: 8n,
      payloadHash: "h1",
      start: false,
    });
    expect(await advance(binding, ["8"])).toEqual({ cursor: 9n, ready: [], gap: null });
    expect(await sourceOf(goalId)).toEqual(storedSource("delta", 9n));
    expect(await consumableOf(goalId)).toEqual(both);
    expect(
      (await inboxOf(goalId)).map((row) => [row.eventKey, row.sourceVersion, row.state]),
    ).toEqual([
      ["d9", 9n, "ready"],
      ["d8", 8n, "ready"],
    ]);
    expect(await goalOf(goalId)).toEqual({ nextSeq: 3n, generation: 1n });
  });

  it("moves the boundary 0, 1, 1, 1, 4 as 3, 1, 4, 1 and 2 arrive", async () => {
    const goalId = await addGoal("order");
    await addSource(goalId, "feed", { mode: "delta" });
    const binding = bindingOf(goalId);

    expect(await deliver(binding, versioned(binding, "3"))).toEqual({
      ...accepted,
      seq: 1n,
      state: "gap",
      sourceVersion: 3n,
      start: false,
    });
    expect(await advance(binding, ["3"])).toEqual({
      cursor: 0n,
      ready: [],
      gap: gapOf(1n, 2n),
    });
    expect(await sourceOf(goalId)).toEqual(storedSource("delta", 0n));

    expect(await deliver(binding, versioned(binding, "1"))).toEqual({
      ...accepted,
      seq: 2n,
      state: "ready",
      sourceVersion: 1n,
      start: true,
    });
    expect(await advance(binding, ["1"])).toEqual({
      cursor: 1n,
      ready: [readyEvent(2n, 1n)],
      gap: gapOf(2n, 2n),
    });
    expect(await sourceOf(goalId)).toEqual(storedSource("delta", 1n));

    // 4 behind the missing 2 changes nothing, and neither does 1 a second time.
    expect(await deliver(binding, versioned(binding, "4"))).toMatchObject({
      code: "accepted",
      seq: 3n,
      state: "gap",
      sourceVersion: 4n,
    });
    expect(await advance(binding, ["4"])).toEqual({
      cursor: 1n,
      ready: [],
      gap: gapOf(2n, 2n),
    });
    expect(await deliver(binding, versioned(binding, "1"))).toMatchObject({
      code: "replayed",
      seq: 2n,
    });
    expect(await advance(binding, ["1"])).toEqual({
      cursor: 1n,
      ready: [],
      gap: gapOf(2n, 2n),
    });
    expect(await sourceOf(goalId)).toEqual(storedSource("delta", 1n));

    // 2 fills the hole: 2, 3 and 4 are released in source order, and 1 to 4 are all consumable.
    expect(await deliver(binding, versioned(binding, "2"))).toMatchObject({
      code: "accepted",
      seq: 4n,
      state: "ready",
      sourceVersion: 2n,
    });
    expect(await advance(binding, ["2"])).toEqual({
      cursor: 4n,
      ready: [readyEvent(4n, 2n), readyEvent(1n, 3n), readyEvent(3n, 4n)],
      gap: null,
    });
    expect(await sourceOf(goalId)).toEqual(storedSource("delta", 4n));
    expect(await consumableOf(goalId)).toEqual([
      { seq: 1n, sourceId: "feed", sourceVersion: 3n },
      { seq: 2n, sourceId: "feed", sourceVersion: 1n },
      { seq: 3n, sourceId: "feed", sourceVersion: 4n },
      { seq: 4n, sourceId: "feed", sourceVersion: 2n },
    ]);
  });

  it("lets nothing in received decide the boundary", async () => {
    // A version that never arrived moves nothing, and nothing is asked when no event waits.
    const never = await addGoal("never");
    await addSource(never, "feed", { mode: "delta" });
    expect(await advance(bindingOf(never), ["1", "2"])).toEqual({
      cursor: 0n,
      ready: [],
      gap: null,
    });
    expect(await sourceOf(never)).toEqual(storedSource("delta", 0n));

    // A redelivered version, named once or twice, leaves the cursor where the stored events put it.
    const again = await addGoal("again");
    await addSource(again, "feed", { mode: "delta", cursorVersion: 7n });
    const againBinding = bindingOf(again);
    expect(await deliver(againBinding, versioned(againBinding, "8"))).toMatchObject({
      code: "accepted",
      seq: 1n,
      state: "ready",
    });
    expect(await advance(againBinding, ["8"])).toEqual({
      cursor: 8n,
      ready: [readyEvent(1n, 8n)],
      gap: null,
    });
    expect(await advance(againBinding, ["8"])).toEqual({ cursor: 8n, ready: [], gap: null });
    expect(await advance(againBinding, ["3", "8", "8"])).toEqual({
      cursor: 8n,
      ready: [],
      gap: null,
    });
    expect(await sourceOf(again)).toEqual(storedSource("delta", 8n));

    // A stale snapshot, 7 at cursor 9, is stored obsolete and leaves the cursor at 9.
    const stale = await addGoal("stale");
    await addSource(stale, "feed", { mode: "snapshot", cursorVersion: 9n });
    const staleBinding = bindingOf(stale);
    expect(await deliver(staleBinding, versioned(staleBinding, "7", "snapshot"))).toMatchObject({
      code: "accepted",
      seq: 1n,
      state: "obsolete",
      sourceVersion: 7n,
    });
    expect(await advance(staleBinding, ["7"])).toEqual({ cursor: 9n, ready: [], gap: null });
    expect(await sourceOf(stale)).toEqual(storedSource("snapshot", 9n));

    // An empty list releases what is stored all the same: the stored events decide.
    const silent = await addGoal("silent");
    await addSource(silent, "feed", { mode: "delta", cursorVersion: 7n });
    const silentBinding = bindingOf(silent);
    await deliver(silentBinding, versioned(silentBinding, "9"));
    await deliver(silentBinding, versioned(silentBinding, "8"));
    expect(await advance(silentBinding, [])).toEqual({
      cursor: 9n,
      ready: [readyEvent(2n, 8n), readyEvent(1n, 9n)],
      gap: null,
    });
    expect(await sourceOf(silent)).toEqual(storedSource("delta", 9n));
  });

  it("moves a snapshot source to the newest live snapshot above the cursor, reporting the ready ones in source order", async () => {
    const goalId = await addGoal("snapshot");
    await addSource(goalId, "feed", { mode: "snapshot", cursorVersion: 5n });
    const binding = bindingOf(goalId);

    // Snapshots replace one another: the boundary is the newest, and both ready ones are
    // reported by source version, not by arrival.
    expect(await deliver(binding, versioned(binding, "7", "snapshot"))).toMatchObject({
      code: "accepted",
      seq: 1n,
      state: "ready",
    });
    expect(await deliver(binding, versioned(binding, "6", "snapshot"))).toMatchObject({
      code: "accepted",
      seq: 2n,
      state: "ready",
    });
    expect(await advance(binding, ["6", "7"])).toEqual({
      cursor: 7n,
      ready: [readyEvent(2n, 6n), readyEvent(1n, 7n)],
      gap: null,
    });
    expect(await sourceOf(goalId)).toEqual(storedSource("snapshot", 7n));

    // A held snapshot is not the boundary; a newer live one above it is.
    await seed(goalId, { sourceVersion: 8n, state: "held" });
    expect(await deliver(binding, versioned(binding, "9", "snapshot"))).toMatchObject({
      code: "accepted",
      seq: 4n,
      state: "ready",
    });
    expect(await advance(binding, ["9"])).toEqual({
      cursor: 9n,
      ready: [readyEvent(4n, 9n)],
      gap: null,
    });
    expect((await inboxOf(goalId)).map((row) => [row.sourceVersion, row.state])).toEqual([
      [7n, "ready"],
      [6n, "ready"],
      [8n, "held"],
      [9n, "ready"],
    ]);
    expect(await sourceOf(goalId)).toEqual(storedSource("snapshot", 9n));
  });

  it("advances each goal and each source on its own, counting only the rows of the binding's epoch", async () => {
    const goalA = await addGoal("apart-a");
    const goalB = await addGoal("apart-b");
    // Bound again: the rows of the first binding stay; the second binding starts over.
    await addSource(goalA, "feed", { mode: "delta", epoch: 2n });
    await addSource(goalA, "other", { mode: "delta" });
    await addSource(goalB, "feed", { mode: "delta" });
    for (const sourceVersion of [1n, 2n, 3n]) {
      await seed(goalA, { epoch: 1n, sourceVersion, state: "ready" });
    }
    await seed(goalA, { epoch: 2n, sourceVersion: 1n, state: "ready" });
    await seed(goalA, { epoch: 2n, sourceVersion: 3n, state: "gap" });
    await seed(goalA, { sourceId: "other", sourceVersion: 1n, state: "ready" });
    await seed(goalA, { sourceId: "other", sourceVersion: 2n, state: "gap" });
    await seed(goalB, { sourceVersion: 1n, state: "ready" });
    await seed(goalB, { sourceVersion: 2n, state: "ready" });

    const feedA = bindingOf(goalA, "2");
    // The first binding's events at 2 and 3, the other source's gap at 2 and the other goal's
    // ready 2 do not count: the boundary is 1, and 2 is asked for.
    expect(await advance(feedA, ["1"])).toEqual({
      cursor: 1n,
      ready: [readyEvent(4n, 1n)],
      gap: gapOf(2n, 2n),
    });
    // The other source advances on its own rows alone: its gap at 2 is released with 1.
    expect(await advance(bindingOf(goalA, "1", "other"), ["1"])).toEqual({
      cursor: 2n,
      ready: [readyEvent(6n, 1n), readyEvent(7n, 2n)],
      gap: null,
    });
    expect(await advance(bindingOf(goalB), ["1"])).toEqual({
      cursor: 2n,
      ready: [readyEvent(1n, 1n), readyEvent(2n, 2n)],
      gap: null,
    });
    expect(await sourceOf(goalA, "feed")).toEqual({
      epoch: 2n,
      mode: "delta",
      cursorVersion: 1n,
      enabled: true,
    });
    expect(await sourceOf(goalA, "other")).toEqual(storedSource("delta", 2n));
    expect(await sourceOf(goalB)).toEqual(storedSource("delta", 2n));
    expect(
      (await inboxOf(goalA)).map((row) => [row.epoch, row.sourceId, row.sourceVersion, row.state]),
    ).toEqual([
      [1n, "feed", 1n, "ready"],
      [1n, "feed", 2n, "ready"],
      [1n, "feed", 3n, "ready"],
      [2n, "feed", 1n, "ready"],
      [2n, "feed", 3n, "gap"],
      [1n, "other", 1n, "ready"],
      [1n, "other", 2n, "ready"],
    ]);
    expect(await goalOf(goalA)).toEqual({ nextSeq: 8n, generation: 1n });
    expect(await goalOf(goalB)).toEqual({ nextSeq: 3n, generation: 1n });
  });

  it("counts, releases and lists only the rows of the binding's own number", async () => {
    // The binding before this one left a ready 9 where the current binding has none: the run
    // stops before it, and the gap at 10 asks for the 9 of this binding.
    const counted = await addGoal("epoch-counted");
    await addSource(counted, "feed", { mode: "delta", cursorVersion: 7n, epoch: 2n });
    const current = bindingOf(counted, "2");
    await deliver(current, versioned(current, "8"));
    await deliver(current, versioned(current, "10"));
    await seed(counted, { epoch: 1n, sourceVersion: 9n, state: "ready" });
    expect(await advance(current, ["8", "10"])).toEqual({
      cursor: 8n,
      ready: [readyEvent(1n, 8n)],
      gap: gapOf(9n, 9n),
    });
    expect(
      (await inboxOf(counted)).map((row) => [row.epoch, row.sourceVersion, row.state]),
    ).toEqual([
      [2n, 8n, "ready"],
      [2n, 10n, "gap"],
      [1n, 9n, "ready"],
    ]);

    // The earlier binding's 8 and 9 lie in the range the current binding takes in: neither is
    // released nor listed, and only this binding's 8 and 9 are.
    const released = await addGoal("epoch-released");
    await addSource(released, "feed", { mode: "delta", cursorVersion: 7n, epoch: 2n });
    const binding = bindingOf(released, "2");
    await deliver(binding, versioned(binding, "8"));
    await deliver(binding, versioned(binding, "9"));
    await seed(released, { epoch: 1n, sourceVersion: 8n, state: "ready" });
    await seed(released, { epoch: 1n, sourceVersion: 9n, state: "gap" });
    expect(await advance(binding, ["8", "9"])).toEqual({
      cursor: 9n,
      ready: [readyEvent(1n, 8n), readyEvent(2n, 9n)],
      gap: null,
    });
    expect(
      (await inboxOf(released)).map((row) => [row.epoch, row.sourceVersion, row.state]),
    ).toEqual([
      [2n, 8n, "ready"],
      [2n, 9n, "ready"],
      [1n, 8n, "ready"],
      [1n, 9n, "gap"],
    ]);
  });

  it("writes nothing for a binding the source has left or not reached, nor for a source that is off", async () => {
    const rebind = await addGoal("rebind");
    await addSource(rebind, "feed", { mode: "delta", cursorVersion: 7n });
    await seed(rebind, { sourceVersion: 8n, state: "ready" });
    await seed(rebind, { sourceVersion: 9n, state: "gap" });
    const stored = await inboxOf(rebind);
    const cursor = { cursor: 7n, ready: [], gap: null };

    // A binding the source has not reached has no more authority than one it has left.
    expect(await advance(bindingOf(rebind, "2"), ["8"])).toEqual(cursor);
    await system.goalSource.update({
      where: { goalId_sourceId: { goalId: rebind, sourceId: "feed" } },
      data: { epoch: 2n },
    });
    expect(await advance(bindingOf(rebind, "1"), ["8"])).toEqual(cursor);
    expect(await sourceOf(rebind)).toEqual({
      epoch: 2n,
      mode: "delta",
      cursorVersion: 7n,
      enabled: true,
    });
    expect(await inboxOf(rebind)).toEqual(stored);
    expect(await goalOf(rebind)).toEqual({ nextSeq: 3n, generation: 1n });

    // A source that is off answers with the cursor it stores and writes nothing.
    const off = await addGoal("off");
    await addSource(off, "feed", { mode: "delta", cursorVersion: 7n, enabled: false });
    await seed(off, { sourceVersion: 8n, state: "ready" });
    await seed(off, { sourceVersion: 9n, state: "gap" });
    const kept = await inboxOf(off);
    expect(await advance(bindingOf(off), ["8"])).toEqual(cursor);
    expect(await inboxOf(off)).toEqual(kept);
    expect(await sourceOf(off)).toEqual({
      epoch: 1n,
      mode: "delta",
      cursorVersion: 7n,
      enabled: false,
    });
    expect(await goalOf(off)).toEqual({ nextSeq: 3n, generation: 1n });

    // Turned on again, the stored events advance as if nothing had happened.
    await system.goalSource.update({
      where: { goalId_sourceId: { goalId: off, sourceId: "feed" } },
      data: { enabled: true },
    });
    expect(await advance(bindingOf(off), ["8"])).toEqual({
      cursor: 9n,
      ready: [readyEvent(1n, 8n), readyEvent(2n, 9n)],
      gap: null,
    });
  });

  it("stops the boundary at a held or quarantined event and asks for no re-read once its predecessor is in", async () => {
    // A held event behind a missing version asks for that version, as any event past a gap does.
    const held = await addGoal("held");
    await addSource(held, "feed", { mode: "delta", cursorVersion: 7n });
    const heldBinding = bindingOf(held);
    await seed(held, { sourceVersion: 9n, state: "held" });
    await seed(held, { sourceVersion: 10n, state: "gap" });
    expect(await advance(heldBinding, ["9"])).toEqual({
      cursor: 7n,
      ready: [],
      gap: gapOf(8n, 8n),
    });
    // Its predecessor in, the held event blocks the boundary and, being stored, asks for nothing.
    expect(await deliver(heldBinding, versioned(heldBinding, "8"))).toMatchObject({
      code: "accepted",
      seq: 3n,
      state: "ready",
    });
    expect(await advance(heldBinding, ["8"])).toEqual({
      cursor: 8n,
      ready: [readyEvent(3n, 8n)],
      gap: null,
    });
    expect((await inboxOf(held)).map((row) => [row.sourceVersion, row.state])).toEqual([
      [9n, "held"],
      [10n, "gap"],
      [8n, "ready"],
    ]);
    expect(await sourceOf(held)).toEqual(storedSource("delta", 8n));

    // A held event has arrived past a missing version all the same: on its own, with no gap row
    // behind it, it asks for that version.
    const heldAlone = await addGoal("held-alone");
    await addSource(heldAlone, "feed", { mode: "delta", cursorVersion: 7n });
    await seed(heldAlone, { sourceVersion: 9n, state: "held" });
    expect(await advance(bindingOf(heldAlone), ["9"])).toEqual({
      cursor: 7n,
      ready: [],
      gap: gapOf(8n, 8n),
    });

    // A quarantined event gave up on the versions before it: past one, nothing is asked for.
    const givenUp = await addGoal("given-up");
    await addSource(givenUp, "feed", { mode: "delta", cursorVersion: 7n });
    await seed(givenUp, { sourceVersion: 9n, state: "quarantined" });
    expect(await advance(bindingOf(givenUp), ["9"])).toEqual({
      cursor: 7n,
      ready: [],
      gap: null,
    });
    expect(await sourceOf(givenUp)).toEqual(storedSource("delta", 7n));

    // A quarantined event at the next version blocks as well, and asks for nothing.
    const quarantined = await addGoal("quarantined");
    await addSource(quarantined, "feed", { mode: "delta", cursorVersion: 7n });
    const quarantinedBinding = bindingOf(quarantined);
    await seed(quarantined, { sourceVersion: 8n, state: "quarantined" });
    await seed(quarantined, { sourceVersion: 9n, state: "gap" });
    expect(await advance(quarantinedBinding, ["8"])).toEqual({
      cursor: 7n,
      ready: [],
      gap: null,
    });
    expect((await inboxOf(quarantined)).map((row) => [row.sourceVersion, row.state])).toEqual([
      [8n, "quarantined"],
      [9n, "gap"],
    ]);
    expect(await sourceOf(quarantined)).toEqual(storedSource("delta", 7n));
  });

  it("gives the precise range of the versions missing behind an event that arrived past them, hole by hole", async () => {
    const goalId = await addGoal("holes");
    await addSource(goalId, "feed", { mode: "delta" });
    const binding = bindingOf(goalId);

    // 2 and 5 arrived past two holes; the first missing version is asked for.
    await seed(goalId, { sourceVersion: 2n, state: "gap" });
    await seed(goalId, { sourceVersion: 5n, state: "gap" });
    expect(await advance(binding, ["2", "5"])).toEqual({
      cursor: 0n,
      ready: [],
      gap: gapOf(1n, 1n),
    });

    // 1 fills the first hole: 1 and 2 are released, and the second hole is asked for exactly.
    expect(await deliver(binding, versioned(binding, "1"))).toMatchObject({
      code: "accepted",
      seq: 3n,
      state: "ready",
    });
    expect(await advance(binding, ["1"])).toEqual({
      cursor: 2n,
      ready: [readyEvent(3n, 1n), readyEvent(1n, 2n)],
      gap: gapOf(3n, 4n),
    });

    // 4 arrives before 3: the range narrows to 3, and nothing is released.
    expect(await deliver(binding, versioned(binding, "4"))).toMatchObject({
      code: "accepted",
      seq: 4n,
      state: "gap",
    });
    expect(await advance(binding, ["4"])).toEqual({
      cursor: 2n,
      ready: [],
      gap: gapOf(3n, 3n),
    });

    // 3 fills it: 3, 4 and 5 are released in source order, and nothing is asked.
    expect(await deliver(binding, versioned(binding, "3"))).toMatchObject({
      code: "accepted",
      seq: 5n,
      state: "ready",
    });
    expect(await advance(binding, ["3"])).toEqual({
      cursor: 5n,
      ready: [readyEvent(5n, 3n), readyEvent(4n, 4n), readyEvent(2n, 5n)],
      gap: null,
    });
    expect(await sourceOf(goalId)).toEqual(storedSource("delta", 5n));
    // All five rows can be taken. The query returns them in arrival order, not source order.
    expect(await consumableOf(goalId)).toEqual([
      { seq: 1n, sourceId: "feed", sourceVersion: 2n },
      { seq: 2n, sourceId: "feed", sourceVersion: 5n },
      { seq: 3n, sourceId: "feed", sourceVersion: 1n },
      { seq: 4n, sourceId: "feed", sourceVersion: 4n },
      { seq: 5n, sourceId: "feed", sourceVersion: 3n },
    ]);
  });

  it("counts attached and applied events toward the boundary and lists only the ready ones", async () => {
    const goalId = await addGoal("settled");
    await addSource(goalId, "feed", { mode: "delta", cursorVersion: 7n });
    await addBatch(goalId, "first");
    await seed(goalId, { sourceVersion: 8n, state: "applied" });
    await seed(goalId, { sourceVersion: 9n, state: "attached", batchId: "first" });
    await seed(goalId, { sourceVersion: 10n, state: "ready" });
    await seed(goalId, { sourceVersion: 11n, state: "gap" });

    // Received and settled events count: the run reaches 11. Only 10 and 11 are reported, and
    // the applied and attached rows are left as they are.
    expect(await advance(bindingOf(goalId), ["10", "11"])).toEqual({
      cursor: 11n,
      ready: [readyEvent(3n, 10n), readyEvent(4n, 11n)],
      gap: null,
    });
    expect(await inboxOf(goalId)).toEqual([
      {
        seq: 1n,
        sourceId: "feed",
        epoch: 1n,
        eventKey: "v8",
        sourceVersion: 8n,
        state: "applied",
        batchId: null,
      },
      {
        seq: 2n,
        sourceId: "feed",
        epoch: 1n,
        eventKey: "v9",
        sourceVersion: 9n,
        state: "attached",
        batchId: "first",
      },
      {
        seq: 3n,
        sourceId: "feed",
        epoch: 1n,
        eventKey: "v10",
        sourceVersion: 10n,
        state: "ready",
        batchId: null,
      },
      {
        seq: 4n,
        sourceId: "feed",
        epoch: 1n,
        eventKey: "v11",
        sourceVersion: 11n,
        state: "ready",
        batchId: null,
      },
    ]);
    expect(await sourceOf(goalId)).toEqual(storedSource("delta", 11n));
  });

  it("writes nothing for an append source", async () => {
    const goalId = await addGoal("append");
    await addSource(goalId, "feed", { mode: "append" });
    const binding = bindingOf(goalId);
    for (const eventKey of ["a1", "a2"]) {
      expect(
        await deliver(binding, envelopeOf(binding, { mode: "append", eventKey })),
      ).toMatchObject({
        code: "accepted",
        state: "ready",
        sourceVersion: null,
      });
    }
    const stored = await inboxOf(goalId);

    // An appended stream has no versions: the entries are ignored and nothing is written.
    expect(await advance(binding, ["1", "2"])).toEqual({ cursor: 0n, ready: [], gap: null });
    expect(await advance(binding, [])).toEqual({ cursor: 0n, ready: [], gap: null });
    expect(await sourceOf(goalId)).toEqual(storedSource("append", 0n));
    expect(await inboxOf(goalId)).toEqual(stored);
    expect(await consumableOf(goalId)).toEqual([
      { seq: 1n, sourceId: "feed", sourceVersion: null },
      { seq: 2n, sourceId: "feed", sourceVersion: null },
    ]);
    expect(await goalOf(goalId)).toEqual({ nextSeq: 3n, generation: 1n });
  });

  it("refuses an invalid binding or received list before any query, and a missing goal or source, writing nothing", async () => {
    const goalId = await addGoal("refuse");
    await addSource(goalId, "feed", { mode: "delta", cursorVersion: 7n });
    await seed(goalId, { sourceVersion: 8n, state: "ready" });
    await seed(goalId, { sourceVersion: 9n, state: "gap" });
    const binding = bindingOf(goalId);
    const stored = await inboxOf(goalId);

    // The inputs are refused while another transaction holds the goal row: no query waits for it.
    const holder = await barrierClient("the goal lock");
    try {
      await holder.query("BEGIN");
      await holder.query('SELECT "id" FROM "goals" WHERE "id" = $1 FOR UPDATE', [goalId]);
      for (const invalid of [
        { ...binding, goalId: "" },
        { ...binding, sourceId: "" },
        { ...binding, epoch: "" },
        { ...binding, epoch: "0" },
        { ...binding, epoch: "01" },
        { ...binding, epoch: "1 " },
        { ...binding, epoch: "9223372036854775808" },
        { ...binding, epoch: 1 as unknown as string },
      ]) {
        await expect(attempt(invalid, ["8"])).rejects.toBeInstanceOf(TypeError);
      }
      for (const invalid of [
        "8",
        null,
        undefined,
        [""],
        ["0"],
        ["01"],
        ["-8"],
        ["8n"],
        ["9223372036854775808"],
        [8],
        [null],
        ["8", "x"],
      ]) {
        await expect(attempt(binding, invalid)).rejects.toBeInstanceOf(TypeError);
      }
      await holder.query("ROLLBACK");
    } finally {
      await holder.query("ROLLBACK").catch(() => undefined);
      holder.release();
    }

    // A goal or a source that does not exist is not this caller's to advance.
    await expect(advance(bindingOf(`goal-cursor-none-${suffix}`), ["8"])).rejects.toBeInstanceOf(
      IsolationError,
    );
    await expect(
      advance({ goalId, sourceId: "missing", epoch: "1" }, ["8"]),
    ).rejects.toBeInstanceOf(IsolationError);
    expect(await sourceOf(goalId)).toEqual(storedSource("delta", 7n));
    expect(await inboxOf(goalId)).toEqual(stored);
    expect(await goalOf(goalId)).toEqual({ nextSeq: 3n, generation: 1n });

    // The same source with valid inputs takes its stored events in.
    expect(await advance(binding, ["8"])).toEqual({
      cursor: 9n,
      ready: [readyEvent(1n, 8n), readyEvent(2n, 9n)],
      gap: null,
    });
  });

  it("leaves the cursor and the inbox as they were when the caller's transaction fails, which saw the change first", async () => {
    const goalId = await addGoal("rollback");
    await addSource(goalId, "feed", { mode: "delta", cursorVersion: 7n });
    const binding = bindingOf(goalId);
    await deliver(binding, versioned(binding, "9"));
    await deliver(binding, versioned(binding, "8"));
    const before = await inboxOf(goalId);
    const released = {
      cursor: 9n,
      ready: [readyEvent(2n, 8n), readyEvent(1n, 9n)],
      gap: null,
    };
    const seen = deferred<{
      result: CursorAdvance;
      own: {
        source: { cursorVersion: bigint };
        inbox: { seq: bigint; sourceVersion: bigint | null; state: string }[];
      };
    }>();
    const release = deferred<void>();
    const pending = runAsSystem(reason, () =>
      prisma.$transaction(
        async (tx) => {
          const result = await advanceCursorIn(tx, binding, ["8"]);
          // The caller's own transaction reads the cursor and the released event back before it ends.
          const source = await tx.goalSource.findUniqueOrThrow({
            where: { goalId_sourceId: { goalId, sourceId: "feed" } },
            select: { cursorVersion: true },
          });
          const inbox = await tx.goalInbox.findMany({
            where: { goalId },
            orderBy: { seq: "asc" },
            select: { seq: true, sourceVersion: true, state: true },
          });
          seen.resolve({ result, own: { source, inbox } });
          await release.promise;
          throw new Error("the caller failed after the cursor was written");
        },
        { timeout: 20_000 },
      ),
    );
    pending.catch(() => undefined);
    // A change that never comes ends the transaction, which ends this wait with its error.
    const written = await Promise.race([
      seen.promise,
      pending.then(() => {
        throw new Error("the transaction ended before the cursor was written");
      }),
    ]);
    expect(written).toEqual({
      result: released,
      own: {
        source: { cursorVersion: 9n },
        inbox: [
          { seq: 1n, sourceVersion: 9n, state: "ready" },
          { seq: 2n, sourceVersion: 8n, state: "ready" },
        ],
      },
    });
    // Another connection sees neither change while the caller is open.
    expect(await sourceOf(goalId)).toEqual(storedSource("delta", 7n));
    expect(await inboxOf(goalId)).toEqual(before);
    release.resolve();
    await expect(pending).rejects.toThrow("the caller failed after the cursor was written");
    // Zero residue: the cursor, the gap and the arrival numbers are as they were.
    expect(await sourceOf(goalId)).toEqual(storedSource("delta", 7n));
    expect(await inboxOf(goalId)).toEqual(before);
    expect(await goalOf(goalId)).toEqual({ nextSeq: 3n, generation: 1n });
    // The next call takes the same events in, as the first one would have.
    expect(await advance(binding, ["8"])).toEqual(released);
  });

  it("waits for the transaction that holds the goal row, takes the goal before the source, then reads what was committed", async () => {
    const goalId = await addGoal("waiting");
    await addSource(goalId, "feed", { mode: "delta", cursorVersion: 7n });
    const binding = bindingOf(goalId);
    await deliver(binding, versioned(binding, "9"));

    // A receive-and-advance transaction holds the goal row until it commits.
    const reached = deferred<{ pid: number; result: CursorAdvance }>();
    const release = deferred<void>();
    const holder = track(
      runAsSystem(reason, () =>
        prisma.$transaction(
          async (tx) => {
            await receiveIn(tx, binding, versioned(binding, "8"));
            const result = await advanceCursorIn(tx, binding, ["8"]);
            const [own] = await tx.$queryRaw<
              Array<{ pid: number }>
            >`SELECT pg_backend_pid() AS pid`;
            reached.resolve({ pid: own!.pid, result });
            await release.promise;
          },
          { maxWait: 10_000, timeout: 20_000 },
        ),
      ),
    );
    // A holder that ends early ends this wait with its error.
    const { pid, result } = await Promise.race([
      reached.promise,
      holder.then(() => {
        throw new Error("the holder ended before it took the goal row");
      }),
    ]);
    expect(result).toEqual({
      cursor: 9n,
      ready: [readyEvent(2n, 8n), readyEvent(1n, 9n)],
      gap: null,
    });
    const waiting = track(advance(binding, []));
    await waitForBlockedOn(pid, "the advance");
    // While the holder is open, another connection sees neither its cursor nor its release.
    expect(await sourceOf(goalId)).toEqual(storedSource("delta", 7n));
    expect(await consumableOf(goalId)).toEqual([]);
    release.resolve();
    await holder;
    // The waiting call read what the holder committed: the cursor is 9 and nothing is left to report.
    expect(await waiting).toEqual({ cursor: 9n, ready: [], gap: null });
    expect(await sourceOf(goalId)).toEqual(storedSource("delta", 9n));
    expect(await consumableOf(goalId)).toEqual([
      { seq: 1n, sourceId: "feed", sourceVersion: 9n },
      { seq: 2n, sourceId: "feed", sourceVersion: 8n },
    ]);

    // A rebinding in flight holds the old binding's call up; committed, the call answers with
    // the stored cursor and writes nothing.
    const rebinder = await barrierClient("the rebinding");
    try {
      await rebinder.query("BEGIN");
      await rebinder.query(
        `UPDATE "goal_sources" SET "epoch" = "epoch" + 1 WHERE "goalId" = $1 AND "sourceId" = 'feed'`,
        [goalId],
      );
      const { rows: own } = await rebinder.query<{ pid: number }>("SELECT pg_backend_pid() AS pid");
      const late = track(advance(binding, ["8"]));
      await waitForBlockedOn(own[0]!.pid, "the advance of the old binding");
      await rebinder.query("COMMIT");
      expect(await late).toEqual({ cursor: 9n, ready: [], gap: null });
    } finally {
      await rebinder.query("ROLLBACK").catch(() => undefined);
      rebinder.release();
    }
    expect(await sourceOf(goalId)).toEqual({
      epoch: 2n,
      mode: "delta",
      cursorVersion: 9n,
      enabled: true,
    });

    // The goal row comes before the source row, or a delivery would deadlock with this call. Two
    // transactions hold the rows apart: the call queues on the goal alone and has not asked for
    // the source yet; released from the goal, it queues on the source; released from both, it
    // answers with what they left.
    const ordered = await addGoal("ordered");
    await addSource(ordered, "feed", { mode: "delta", cursorVersion: 7n });
    await deliver(bindingOf(ordered), versioned(bindingOf(ordered), "9"));
    const goalHolder = await barrierClient("the goal lock");
    const sourceHolder = await barrierClient("the source lock");
    try {
      await goalHolder.query("BEGIN");
      await goalHolder.query('SELECT "id" FROM "goals" WHERE "id" = $1 FOR UPDATE', [ordered]);
      await sourceHolder.query("BEGIN");
      await sourceHolder.query(
        'SELECT "epoch" FROM "goal_sources" WHERE "goalId" = $1 AND "sourceId" = $2 FOR UPDATE',
        [ordered, "feed"],
      );
      const { rows: goalRows } = await goalHolder.query<{ pid: number }>(
        "SELECT pg_backend_pid() AS pid",
      );
      const { rows: sourceRows } = await sourceHolder.query<{ pid: number }>(
        "SELECT pg_backend_pid() AS pid",
      );
      const goalPid = goalRows[0]!.pid;
      const sourcePid = sourceRows[0]!.pid;
      const queued = track(advance(bindingOf(ordered), ["9"]));
      await waitForBlockedOn(goalPid, "the advance on the goal lock");
      expect(await blockedOn(sourcePid)).toBe(0);
      await goalHolder.query("COMMIT");
      await waitForBlockedOn(sourcePid, "the advance on the source lock");
      await sourceHolder.query("COMMIT");
      // 9 still waits for its 8: nothing moved, and the re-read names 8.
      expect(await queued).toEqual({ cursor: 7n, ready: [], gap: gapOf(8n, 8n) });
    } finally {
      await goalHolder.query("ROLLBACK").catch(() => undefined);
      await sourceHolder.query("ROLLBACK").catch(() => undefined);
      goalHolder.release();
      sourceHolder.release();
    }
    expect(await sourceOf(ordered)).toEqual(storedSource("delta", 7n));
  });

  it("takes the system context for its writes and hands the caller's back", async () => {
    const goalId = await addGoal("context");
    await addSource(goalId, "feed", { mode: "delta", cursorVersion: 7n });
    const binding = bindingOf(goalId);
    await deliver(binding, versioned(binding, "9"));
    await deliver(binding, versioned(binding, "8"));
    const settingsOf = (tx: Prisma.TransactionClient) =>
      tx.$queryRaw<Array<{ bypass: string; key: string; space: string }>>`
        SELECT current_setting('app.rls_bypass', true) AS bypass,
          current_setting('app.rls_bypass_key', true) AS key,
          current_setting('app.space_id', true) AS space
      `;
    // The transaction a request runs in, scoped to one member.
    const asMember = <T>(work: (tx: Prisma.TransactionClient) => Promise<T>) =>
      runAsTenant({ spaceId: space, userId: ada.userId }, () =>
        prisma.$transaction(work, { maxWait: 10_000, timeout: 20_000 }),
      );
    const own = [{ bypass: "off", key: "", space }];

    const stored = await asMember(async (tx) => {
      const before = await settingsOf(tx);
      const result = await advanceCursorIn(tx, binding, ["8"]);
      return { before, result, after: await settingsOf(tx) };
    });
    expect(stored).toEqual({
      before: own,
      result: {
        cursor: 9n,
        ready: [readyEvent(2n, 8n), readyEvent(1n, 9n)],
        gap: null,
      },
      after: own,
    });
    expect(await sourceOf(goalId)).toEqual(storedSource("delta", 9n));

    // After a refusal inside the caller's transaction the context is back, and the transaction
    // is still the caller's to use.
    const refused = await asMember(async (tx) => {
      await expect(
        advanceCursorIn(tx, { goalId, sourceId: "missing", epoch: "1" }, ["8"]),
      ).rejects.toBeInstanceOf(IsolationError);
      const after = await settingsOf(tx);
      const next = await advanceCursorIn(tx, binding, []);
      return { after, next };
    });
    expect(refused).toEqual({ after: own, next: { cursor: 9n, ready: [], gap: null } });
  });
});
