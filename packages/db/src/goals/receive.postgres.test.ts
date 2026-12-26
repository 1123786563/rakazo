import { randomUUID } from "node:crypto";
import { deferred } from "@rakazo/core/test-async";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import type { Prisma, PrismaClient } from "../database/client.js";
import { createDb } from "../database/client.js";
import { asSystem, runAsSystem, runAsTenant } from "../database/row-security.js";
import { IsolationError } from "../database/scope.js";
import type { EventBinding, ReceiveResult, SourceEnvelope } from "./receive.js";
import { receiveIn } from "./receive.js";

const databaseUrl = process.env.DATABASE_URL;
const describePostgres = process.env.VERIFY_DATABASE && databaseUrl ? describe : describe.skip;

type Member = { userId: string; membershipId: string; threadId: string };
type SourceSetup = {
  mode?: "append" | "snapshot" | "delta";
  epoch?: bigint;
  cursorVersion?: bigint;
  enabled?: boolean;
};
type EnvelopeSetup = {
  eventKey?: string;
  payloadHash?: string;
  mode?: "append" | "snapshot" | "delta";
  sourceVersion?: string;
  receivedAt?: string;
};

describePostgres("receiveIn (PostgreSQL)", () => {
  const suffix = randomUUID();
  const organization = `goal-receive-org-${suffix}`;
  const space = `goal-receive-space-${suffix}`;
  const reason = "goal receive test";
  let db: ReturnType<typeof createDb>;
  let reader: ReturnType<typeof createDb>;
  let prisma: PrismaClient;
  let system: PrismaClient;
  let ada: Member;
  let botId = "";
  let connectionId = "";
  const userIds: string[] = [];

  const addUser = async (name: string): Promise<{ userId: string }> => {
    const userId = `goal-receive-${name}-${suffix}`;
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
    const id = `goal-receive-${name}-${suffix}`;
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

  const bindingOf = (goalId: string, epoch = "1", sourceId = "feed"): EventBinding => ({
    goalId,
    sourceId,
    epoch,
  });

  const envelopeOf = (binding: EventBinding, setup: EnvelopeSetup = {}): SourceEnvelope => {
    const mode = setup.mode ?? "delta";
    const payloadHash = setup.payloadHash ?? "h1";
    return {
      goalId: binding.goalId,
      sourceId: binding.sourceId,
      sourceEpoch: binding.epoch,
      eventKey: setup.eventKey ?? "k7",
      kind: "change",
      receivedAt: setup.receivedAt ?? "2026-01-15T09:00:00.000Z",
      payloadRef: `sha256:${payloadHash}`,
      payloadHash,
      stream: mode === "append" ? { mode } : { mode, sourceVersion: setup.sourceVersion ?? "1" },
    };
  };

  const deliver = (binding: EventBinding, envelope: SourceEnvelope): Promise<ReceiveResult> =>
    runAsSystem(reason, () =>
      prisma.$transaction((tx) => receiveIn(tx, binding, envelope), {
        maxWait: 10_000,
        timeout: 20_000,
      }),
    );

  // Read back on a second pool, so the read runs on a connection that ran no delivery.
  const inboxOf = (goalId: string) =>
    runAsSystem(reason, () =>
      reader.prisma.goalInbox.findMany({
        where: { goalId },
        orderBy: [{ epoch: "asc" }, { seq: "asc" }],
        select: {
          goalId: true,
          seq: true,
          sourceId: true,
          epoch: true,
          generation: true,
          eventKey: true,
          kind: true,
          inputRef: true,
          payloadHash: true,
          sourceVersion: true,
          receivedAt: true,
          state: true,
          batchId: true,
        },
      }),
    );
  const goalOf = (goalId: string) =>
    runAsSystem(reason, () =>
      reader.prisma.goal.findUniqueOrThrow({
        where: { id: goalId },
        select: { nextSeq: true, generation: true },
      }),
    );
  const sourceOf = (goalId: string, sourceId = "feed") =>
    runAsSystem(reason, () =>
      reader.prisma.goalSource.findUniqueOrThrow({
        where: { goalId_sourceId: { goalId, sourceId } },
        select: { epoch: true, mode: true, cursorVersion: true, enabled: true },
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
          if (!rows[0]) {
            throw new Error(`timed out waiting for ${what} to block on backend ${holder}`);
          }
        },
        { interval: 100, timeout: 4_000 },
      );
    } finally {
      monitor.release();
    }
  };

  beforeAll(async () => {
    // Enough connections for sixteen deliveries to hold their transactions open together.
    db = createDb(databaseUrl!, { poolMax: 24 });
    reader = createDb(databaseUrl!);
    prisma = db.prisma;
    system = asSystem(prisma);
    await system.organization.create({
      data: { id: organization, name: "Goal receive", slug: organization, createdAt: new Date() },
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

  it("stores one event once when sixteen deliveries of it arrive together, and every delivery names the same receipt", async () => {
    const goalId = await addGoal("crowd");
    await addSource(goalId);
    const binding = bindingOf(goalId);
    const envelope = envelopeOf(binding);
    let reached = 0;
    const allReached = deferred<void>();
    const gate = deferred<void>();
    const pending = Array.from({ length: 16 }, () =>
      runAsSystem(reason, () =>
        prisma.$transaction(
          async (tx) => {
            reached += 1;
            if (reached === 16) allReached.resolve();
            await allReached.promise;
            await gate.promise;
            return receiveIn(tx, binding, envelope);
          },
          { maxWait: 10_000, timeout: 20_000 },
        ),
      ),
    );
    await allReached.promise;
    gate.resolve();
    const results = await Promise.all(pending);

    expect(results.filter((result) => result.code === "accepted")).toHaveLength(1);
    expect(results.filter((result) => result.code === "replayed")).toHaveLength(15);
    const receipts = results.filter(
      (result): result is Extract<ReceiveResult, { seq: bigint }> => "seq" in result,
    );
    expect(receipts).toHaveLength(16);
    expect(new Set(receipts.map((receipt) => receipt.seq)).size).toBe(1);
    expect(receipts.map((receipt) => receipt.state)).toEqual(Array(16).fill("ready"));
    expect(receipts.map((receipt) => receipt.sourceVersion)).toEqual(Array(16).fill(1n));
    expect(receipts.map((receipt) => receipt.payloadHash)).toEqual(Array(16).fill("h1"));
    // Only the delivery that stored the event carries the start intent.
    for (const receipt of receipts) expect(receipt.start).toBe(receipt.code === "accepted");

    expect(await inboxOf(goalId)).toEqual([
      {
        goalId,
        seq: 1n,
        sourceId: "feed",
        epoch: 1n,
        generation: 1n,
        eventKey: "k7",
        kind: "change",
        inputRef: "sha256:h1",
        payloadHash: "h1",
        sourceVersion: 1n,
        receivedAt: new Date("2026-01-15T09:00:00.000Z"),
        state: "ready",
        batchId: null,
      },
    ]);
    expect(await goalOf(goalId)).toEqual({ nextSeq: 2n, generation: 1n });
    // Receiving stores the event only; advancing the cursor is the caller's next step.
    expect(await sourceOf(goalId)).toMatchObject({ cursorVersion: 0n });
  });

  it("keeps the first digest when the same key arrives again with another digest", async () => {
    const goalId = await addGoal("digest");
    await addSource(goalId);
    const binding = bindingOf(goalId);
    const first = await deliver(binding, envelopeOf(binding));
    expect(first).toEqual({
      code: "accepted",
      seq: 1n,
      state: "ready",
      sourceVersion: 1n,
      payloadHash: "h1",
      start: true,
    });
    const stored = await inboxOf(goalId);
    // The same key with another digest is a conflict; the stored event and its digest stay.
    expect(await deliver(binding, envelopeOf(binding, { payloadHash: "h2" }))).toEqual({
      code: "conflict",
      seq: 1n,
      state: "ready",
      sourceVersion: 1n,
      payloadHash: "h1",
      start: false,
    });
    // Delivered once more with its first digest, the key still reads back as the first event.
    expect(await deliver(binding, envelopeOf(binding))).toEqual({
      code: "replayed",
      seq: 1n,
      state: "ready",
      sourceVersion: 1n,
      payloadHash: "h1",
      start: false,
    });
    expect(await inboxOf(goalId)).toEqual(stored);
    expect(await goalOf(goalId)).toEqual({ nextSeq: 2n, generation: 1n });
  });

  it("refuses another key on a version the binding already holds and keeps the first event", async () => {
    const goalId = await addGoal("version");
    await addSource(goalId);
    const binding = bindingOf(goalId);
    expect(await deliver(binding, envelopeOf(binding))).toEqual({
      code: "accepted",
      seq: 1n,
      state: "ready",
      sourceVersion: 1n,
      payloadHash: "h1",
      start: true,
    });
    // A second key at the same source version, with another digest or the same one, is a conflict.
    for (const payloadHash of ["h2", "h1"]) {
      expect(await deliver(binding, envelopeOf(binding, { eventKey: "k8", payloadHash }))).toEqual({
        code: "conflict",
        seq: 1n,
        state: "ready",
        sourceVersion: 1n,
        payloadHash: "h1",
        start: false,
      });
    }
    expect(await inboxOf(goalId)).toHaveLength(1);
    // Another source version is another event: past the cursor (0) it is stored as a gap.
    expect(
      await deliver(binding, envelopeOf(binding, { eventKey: "k8", sourceVersion: "2" })),
    ).toEqual({
      code: "accepted",
      seq: 2n,
      state: "gap",
      sourceVersion: 2n,
      payloadHash: "h1",
      start: false,
    });
    // A gap event holds its version as well: the same version under another key is a conflict.
    expect(
      await deliver(binding, envelopeOf(binding, { eventKey: "k9", sourceVersion: "2" })),
    ).toEqual({
      code: "conflict",
      seq: 2n,
      state: "gap",
      sourceVersion: 2n,
      payloadHash: "h1",
      start: false,
    });
    expect(await goalOf(goalId)).toEqual({ nextSeq: 3n, generation: 1n });
  });

  it("holds an event whose binding the source has moved past or not reached, and receives a current binding's event on its own", async () => {
    const goalId = await addGoal("rebind");
    await addSource(goalId);
    const first = bindingOf(goalId, "1");
    // A binding the source has not reached has no more authority than one it has left.
    const ahead = bindingOf(goalId, "2");
    expect(await deliver(ahead, envelopeOf(ahead))).toEqual({
      code: "held",
      reason: "stale_binding",
      start: false,
    });
    expect(await deliver(first, envelopeOf(first))).toEqual({
      code: "accepted",
      seq: 1n,
      state: "ready",
      sourceVersion: 1n,
      payloadHash: "h1",
      start: true,
    });
    // The source is bound again: its epoch moves on.
    await system.goalSource.update({
      where: { goalId_sourceId: { goalId, sourceId: "feed" } },
      data: { epoch: 2n },
    });
    // The old binding's event is delivered again, and a new event of it arrives.
    expect(await deliver(first, envelopeOf(first))).toEqual({
      code: "held",
      reason: "stale_binding",
      start: false,
    });
    expect(
      await deliver(first, envelopeOf(first, { eventKey: "late", sourceVersion: "2" })),
    ).toEqual({ code: "held", reason: "stale_binding", start: false });

    // An event of the current binding is a new event, under the key of an earlier binding's
    // event as much as under a key of its own.
    const second = bindingOf(goalId, "2");
    expect(await deliver(second, envelopeOf(second, { payloadHash: "h2" }))).toEqual({
      code: "accepted",
      seq: 2n,
      state: "ready",
      sourceVersion: 1n,
      payloadHash: "h2",
      start: true,
    });
    expect(
      await deliver(second, envelopeOf(second, { eventKey: "late", sourceVersion: "2" })),
    ).toEqual({
      code: "accepted",
      seq: 3n,
      state: "gap",
      sourceVersion: 2n,
      payloadHash: "h1",
      start: false,
    });
    const rows = await inboxOf(goalId);
    expect(
      rows.map((row) => [row.epoch, row.eventKey, row.payloadHash, row.sourceVersion]),
    ).toEqual([
      [1n, "k7", "h1", 1n],
      [2n, "k7", "h2", 1n],
      [2n, "late", "h1", 2n],
    ]);
    expect(await goalOf(goalId)).toEqual({ nextSeq: 4n, generation: 1n });
  });

  it("waits for the transaction that holds the goal or is rebinding the source, then reads what it committed", async () => {
    const goalId = await addGoal("waiting");
    await addSource(goalId);
    const binding = bindingOf(goalId);

    // A transaction that moves the goal to its next generation holds the delivery up, and the
    // event is stored with the generation the delivery found once the goal was its own.
    const opener = await barrierClient("the goal lock");
    try {
      await opener.query("BEGIN");
      await opener.query('UPDATE "goals" SET "generation" = "generation" + 1 WHERE "id" = $1', [
        goalId,
      ]);
      const { rows: own } = await opener.query<{ pid: number }>("SELECT pg_backend_pid() AS pid");
      const waiting = track(deliver(binding, envelopeOf(binding)));
      await waitForBlockedOn(own[0]!.pid, "the delivery");
      await opener.query("COMMIT");
      expect(await waiting).toEqual({
        code: "accepted",
        seq: 1n,
        state: "ready",
        sourceVersion: 1n,
        payloadHash: "h1",
        start: true,
      });
    } finally {
      await opener.query("ROLLBACK").catch(() => undefined);
      opener.release();
    }

    // A rebinding in flight holds up the old binding's event; committed, the event is held.
    const rebinder = await barrierClient("the rebinding");
    try {
      await rebinder.query("BEGIN");
      await rebinder.query(
        `UPDATE "goal_sources" SET "epoch" = "epoch" + 1 WHERE "goalId" = $1 AND "sourceId" = 'feed'`,
        [goalId],
      );
      const { rows: own } = await rebinder.query<{ pid: number }>("SELECT pg_backend_pid() AS pid");
      const late = track(deliver(binding, envelopeOf(binding, { eventKey: "late" })));
      await waitForBlockedOn(own[0]!.pid, "the delivery of the old binding");
      await rebinder.query("COMMIT");
      expect(await late).toEqual({ code: "held", reason: "stale_binding", start: false });
    } finally {
      await rebinder.query("ROLLBACK").catch(() => undefined);
      rebinder.release();
    }
    expect(await sourceOf(goalId)).toMatchObject({ epoch: 2n });
    const rows = await inboxOf(goalId);
    expect(rows).toHaveLength(1);
    expect(rows[0]?.generation).toBe(2n);
    expect(await goalOf(goalId)).toEqual({ nextSeq: 2n, generation: 2n });
  });

  it("keeps a source version to the live events of its own binding and source", async () => {
    const goalId = await addGoal("holders");
    await addSource(goalId, "feed", { mode: "snapshot", cursorVersion: 5n });
    await addSource(goalId, "other", { mode: "snapshot" });
    const feed = bindingOf(goalId);
    const other = bindingOf(goalId, "1", "other");
    const ofFeed = (eventKey: string, sourceVersion: string) =>
      envelopeOf(feed, { mode: "snapshot", eventKey, sourceVersion });

    // While the first key of version 6 is live, another key on that version is a conflict.
    expect(await deliver(feed, ofFeed("s6", "6"))).toEqual({
      code: "accepted",
      seq: 1n,
      state: "ready",
      sourceVersion: 6n,
      payloadHash: "h1",
      start: true,
    });
    expect(await deliver(feed, ofFeed("s6-again", "6"))).toEqual({
      code: "conflict",
      seq: 1n,
      state: "ready",
      sourceVersion: 6n,
      payloadHash: "h1",
      start: false,
    });
    // Quarantined, it no longer holds the version: the other key is stored as its own event.
    await system.goalInbox.update({
      where: { goalId_seq: { goalId, seq: 1n } },
      data: { state: "quarantined" },
    });
    expect(await deliver(feed, ofFeed("s6-again", "6"))).toEqual({
      code: "accepted",
      seq: 2n,
      state: "ready",
      sourceVersion: 6n,
      payloadHash: "h1",
      start: true,
    });
    // An obsolete event holds no version either: both keys of version 5 are kept.
    expect(await deliver(feed, ofFeed("s5", "5"))).toEqual({
      code: "accepted",
      seq: 3n,
      state: "obsolete",
      sourceVersion: 5n,
      payloadHash: "h1",
      start: false,
    });
    expect(await deliver(feed, ofFeed("s5-again", "5"))).toEqual({
      code: "accepted",
      seq: 4n,
      state: "obsolete",
      sourceVersion: 5n,
      payloadHash: "h1",
      start: false,
    });

    // Another source counts the versions of its own, up to the largest a version can hold; a
    // key of 192 octets is the longest one received.
    expect(
      await deliver(other, envelopeOf(other, { mode: "snapshot", sourceVersion: "6" })),
    ).toEqual({
      code: "accepted",
      seq: 5n,
      state: "ready",
      sourceVersion: 6n,
      payloadHash: "h1",
      start: true,
    });
    expect(
      await deliver(
        other,
        envelopeOf(other, {
          mode: "snapshot",
          eventKey: "max",
          sourceVersion: "9223372036854775807",
        }),
      ),
    ).toEqual({
      code: "accepted",
      seq: 6n,
      state: "ready",
      sourceVersion: 9223372036854775807n,
      payloadHash: "h1",
      start: true,
    });
    expect(
      await deliver(
        other,
        envelopeOf(other, { mode: "snapshot", eventKey: "x".repeat(192), sourceVersion: "8" }),
      ),
    ).toEqual({
      code: "accepted",
      seq: 7n,
      state: "ready",
      sourceVersion: 8n,
      payloadHash: "h1",
      start: true,
    });

    // So does a new binding, under the key and the version of the earlier binding's events.
    await system.goalSource.update({
      where: { goalId_sourceId: { goalId, sourceId: "feed" } },
      data: { epoch: 2n },
    });
    const rebound = bindingOf(goalId, "2");
    expect(
      await deliver(
        rebound,
        envelopeOf(rebound, { mode: "snapshot", eventKey: "s6", sourceVersion: "6" }),
      ),
    ).toEqual({
      code: "accepted",
      seq: 8n,
      state: "ready",
      sourceVersion: 6n,
      payloadHash: "h1",
      start: true,
    });
    expect(await goalOf(goalId)).toEqual({ nextSeq: 9n, generation: 1n });
  });

  it("answers for nothing, stored or new, while the source is off", async () => {
    const goalId = await addGoal("off");
    await addSource(goalId);
    const binding = bindingOf(goalId);
    const envelope = envelopeOf(binding);
    expect(await deliver(binding, envelope)).toEqual({
      code: "accepted",
      seq: 1n,
      state: "ready",
      sourceVersion: 1n,
      payloadHash: "h1",
      start: true,
    });
    const feed = { goalId_sourceId: { goalId, sourceId: "feed" } };
    await system.goalSource.update({ where: feed, data: { enabled: false } });
    const held = { code: "held", reason: "source_disabled", start: false };
    expect(await deliver(binding, envelope)).toEqual(held);
    expect(
      await deliver(binding, envelopeOf(binding, { eventKey: "next", sourceVersion: "2" })),
    ).toEqual(held);
    expect(await inboxOf(goalId)).toHaveLength(1);
    expect(await goalOf(goalId)).toEqual({ nextSeq: 2n, generation: 1n });

    // Turned on again, the stored event replays and nothing starts.
    await system.goalSource.update({ where: feed, data: { enabled: true } });
    expect(await deliver(binding, envelope)).toEqual({
      code: "replayed",
      seq: 1n,
      state: "ready",
      sourceVersion: 1n,
      payloadHash: "h1",
      start: false,
    });
  });

  it("classifies the arriving event by the source's mode and cursor without moving the cursor", async () => {
    // Snapshot: a version at or under the cursor is obsolete; a newer one is ready.
    const snapshotGoal = await addGoal("snapshot", 2n);
    await addSource(snapshotGoal, "feed", { mode: "snapshot", cursorVersion: 7n });
    const snapshot = bindingOf(snapshotGoal);
    expect(
      await deliver(
        snapshot,
        envelopeOf(snapshot, { mode: "snapshot", eventKey: "s7", sourceVersion: "7" }),
      ),
    ).toEqual({
      code: "accepted",
      seq: 1n,
      state: "obsolete",
      sourceVersion: 7n,
      payloadHash: "h1",
      start: false,
    });
    expect(
      await deliver(
        snapshot,
        envelopeOf(snapshot, { mode: "snapshot", eventKey: "s8", sourceVersion: "8" }),
      ),
    ).toEqual({
      code: "accepted",
      seq: 2n,
      state: "ready",
      sourceVersion: 8n,
      payloadHash: "h1",
      start: true,
    });
    expect((await inboxOf(snapshotGoal))[0]?.generation).toBe(2n);

    // Delta: only the next version is ready; one past it is a gap until its predecessor lands.
    const deltaGoal = await addGoal("delta");
    await addSource(deltaGoal, "feed", { mode: "delta", cursorVersion: 7n });
    const delta = bindingOf(deltaGoal);
    expect(await deliver(delta, envelopeOf(delta, { eventKey: "d9", sourceVersion: "9" }))).toEqual(
      {
        code: "accepted",
        seq: 1n,
        state: "gap",
        sourceVersion: 9n,
        payloadHash: "h1",
        start: false,
      },
    );
    expect(await deliver(delta, envelopeOf(delta, { eventKey: "d8", sourceVersion: "8" }))).toEqual(
      {
        code: "accepted",
        seq: 2n,
        state: "ready",
        sourceVersion: 8n,
        payloadHash: "h1",
        start: true,
      },
    );

    // Append: every event is independent and ready; its key is kept once.
    const appendGoal = await addGoal("append");
    await addSource(appendGoal, "feed", { mode: "append" });
    const append = bindingOf(appendGoal);
    expect(await deliver(append, envelopeOf(append, { mode: "append", eventKey: "a1" }))).toEqual({
      code: "accepted",
      seq: 1n,
      state: "ready",
      sourceVersion: null,
      payloadHash: "h1",
      start: true,
    });
    expect(await deliver(append, envelopeOf(append, { mode: "append", eventKey: "a1" }))).toEqual({
      code: "replayed",
      seq: 1n,
      state: "ready",
      sourceVersion: null,
      payloadHash: "h1",
      start: false,
    });
    expect(await deliver(append, envelopeOf(append, { mode: "append", eventKey: "a2" }))).toEqual({
      code: "accepted",
      seq: 2n,
      state: "ready",
      sourceVersion: null,
      payloadHash: "h1",
      start: true,
    });

    // Receiving writes no cursor of the source.
    expect(await sourceOf(snapshotGoal)).toMatchObject({ cursorVersion: 7n });
    expect(await sourceOf(deltaGoal)).toMatchObject({ cursorVersion: 7n });
    expect(await sourceOf(appendGoal)).toMatchObject({ cursorVersion: 0n });
  });

  it("stores nothing and leaves the next arrival number in place when the caller's transaction fails", async () => {
    const goalId = await addGoal("rollback");
    await addSource(goalId);
    const binding = bindingOf(goalId);
    const envelope = envelopeOf(binding);
    const written = deferred<void>();
    const release = deferred<void>();
    const pending = runAsSystem(reason, () =>
      prisma.$transaction(
        async (tx) => {
          const receipt = await receiveIn(tx, binding, envelope);
          expect(receipt).toEqual({
            code: "accepted",
            seq: 1n,
            state: "ready",
            sourceVersion: 1n,
            payloadHash: "h1",
            start: true,
          });
          written.resolve();
          await release.promise;
          throw new Error("the caller failed after the receipt was written");
        },
        { timeout: 20_000 },
      ),
    );
    pending.catch(() => undefined);
    // A receipt that never comes ends the transaction, which ends this wait with its error.
    await Promise.race([
      written.promise,
      pending.then(() => {
        throw new Error("the transaction ended before its receipt was written");
      }),
    ]);
    // Another connection sees neither the event nor the arrival number while the caller is open.
    expect(await inboxOf(goalId)).toEqual([]);
    expect(await goalOf(goalId)).toEqual({ nextSeq: 1n, generation: 1n });
    release.resolve();
    await expect(pending).rejects.toThrow("the caller failed after the receipt was written");
    expect(await inboxOf(goalId)).toEqual([]);
    expect(await goalOf(goalId)).toEqual({ nextSeq: 1n, generation: 1n });

    // After the failure the event is accepted as the first one, with no number skipped.
    expect(await deliver(binding, envelope)).toEqual({
      code: "accepted",
      seq: 1n,
      state: "ready",
      sourceVersion: 1n,
      payloadHash: "h1",
      start: true,
    });
  });

  it("takes the system context for its own writes and hands the caller's back", async () => {
    const goalId = await addGoal("context");
    await addSource(goalId);
    const binding = bindingOf(goalId);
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
      const receipt = await receiveIn(tx, binding, envelopeOf(binding));
      return { before, receipt, after: await settingsOf(tx) };
    });
    expect(stored).toEqual({
      before: own,
      receipt: {
        code: "accepted",
        seq: 1n,
        state: "ready",
        sourceVersion: 1n,
        payloadHash: "h1",
        start: true,
      },
      after: own,
    });
    expect(await inboxOf(goalId)).toHaveLength(1);

    // After a refusal inside the caller's transaction the context is back as well.
    const refused = await asMember(async (tx) => {
      const missing = { goalId, sourceId: "missing", epoch: "1" };
      await expect(receiveIn(tx, missing, envelopeOf(missing))).rejects.toBeInstanceOf(
        IsolationError,
      );
      const after = await settingsOf(tx);
      const next = await receiveIn(
        tx,
        binding,
        envelopeOf(binding, { eventKey: "next", sourceVersion: "2" }),
      );
      return { after, next };
    });
    expect(refused).toEqual({
      after: own,
      next: {
        code: "accepted",
        seq: 2n,
        state: "gap",
        sourceVersion: 2n,
        payloadHash: "h1",
        start: false,
      },
    });
  });

  it("refuses a missing goal or source, a foreign envelope and an invalid key, version or stamp", async () => {
    const missingGoal = bindingOf(`goal-receive-none-${suffix}`);
    await expect(deliver(missingGoal, envelopeOf(missingGoal))).rejects.toBeInstanceOf(
      IsolationError,
    );
    const goalId = await addGoal("refuse");
    await addSource(goalId);
    // Another goal and source that do exist: their envelope is not received under this binding.
    const otherGoal = await addGoal("refuse-other");
    await addSource(otherGoal, "other");
    const missingSource = { goalId, sourceId: "missing", epoch: "1" };
    await expect(deliver(missingSource, envelopeOf(missingSource))).rejects.toBeInstanceOf(
      IsolationError,
    );
    const binding = bindingOf(goalId);
    // An envelope is received only under the binding it was built from.
    await expect(
      deliver(binding, { ...envelopeOf(binding), goalId: otherGoal }),
    ).rejects.toBeInstanceOf(TypeError);
    await expect(
      deliver(binding, { ...envelopeOf(binding), sourceId: "other" }),
    ).rejects.toBeInstanceOf(TypeError);
    await expect(
      deliver(binding, { ...envelopeOf(binding), sourceEpoch: "2" }),
    ).rejects.toBeInstanceOf(TypeError);
    await expect(deliver(binding, envelopeOf(binding, { eventKey: "" }))).rejects.toBeInstanceOf(
      TypeError,
    );
    await expect(
      deliver(binding, envelopeOf(binding, { eventKey: "k".repeat(193) })),
    ).rejects.toBeInstanceOf(TypeError);
    // The binding number is whole digits from 1, as the source row keeps it.
    for (const epoch of ["0", "01"]) {
      const malformed = { goalId, sourceId: "feed", epoch };
      await expect(deliver(malformed, envelopeOf(malformed))).rejects.toBeInstanceOf(TypeError);
    }
    await expect(
      deliver(binding, { ...envelopeOf(binding), payloadHash: "" }),
    ).rejects.toBeInstanceOf(TypeError);
    await expect(
      deliver(binding, envelopeOf(binding, { sourceVersion: "0" })),
    ).rejects.toBeInstanceOf(TypeError);
    await expect(
      deliver(binding, envelopeOf(binding, { sourceVersion: "9223372036854775808" })),
    ).rejects.toBeInstanceOf(TypeError);
    await expect(
      deliver({ ...binding, epoch: "9223372036854775808" }, envelopeOf(binding)),
    ).rejects.toBeInstanceOf(TypeError);
    await expect(
      deliver(binding, envelopeOf(binding, { receivedAt: "not a time" })),
    ).rejects.toBeInstanceOf(TypeError);
    expect(await inboxOf(goalId)).toEqual([]);
    expect(await inboxOf(otherGoal)).toEqual([]);

    // A source that is off accepts nothing and wakes nothing.
    await system.goalSource.update({
      where: { goalId_sourceId: { goalId, sourceId: "feed" } },
      data: { enabled: false },
    });
    expect(await deliver(binding, envelopeOf(binding))).toEqual({
      code: "held",
      reason: "source_disabled",
      start: false,
    });
    // An envelope whose stream disagrees with the source's mode is held as a stale binding.
    await system.goalSource.update({
      where: { goalId_sourceId: { goalId, sourceId: "feed" } },
      data: { enabled: true },
    });
    expect(
      await deliver(binding, envelopeOf(binding, { mode: "snapshot", sourceVersion: "1" })),
    ).toEqual({ code: "held", reason: "stale_binding", start: false });
    expect(await inboxOf(goalId)).toEqual([]);
    expect(await goalOf(goalId)).toEqual({ nextSeq: 1n, generation: 1n });
  });

  it("keeps the same key apart across sources and across goals", async () => {
    const goalA = await addGoal("apart-a");
    const goalB = await addGoal("apart-b");
    await addSource(goalA, "one", { mode: "append" });
    await addSource(goalA, "two", { mode: "append" });
    await addSource(goalB, "one", { mode: "append" });
    const oneA = bindingOf(goalA, "1", "one");
    const twoA = bindingOf(goalA, "1", "two");
    const oneB = bindingOf(goalB, "1", "one");
    expect(await deliver(oneA, envelopeOf(oneA, { mode: "append" }))).toEqual({
      code: "accepted",
      seq: 1n,
      state: "ready",
      sourceVersion: null,
      payloadHash: "h1",
      start: true,
    });
    expect(await deliver(twoA, envelopeOf(twoA, { mode: "append" }))).toEqual({
      code: "accepted",
      seq: 2n,
      state: "ready",
      sourceVersion: null,
      payloadHash: "h1",
      start: true,
    });
    expect(await deliver(oneB, envelopeOf(oneB, { mode: "append" }))).toEqual({
      code: "accepted",
      seq: 1n,
      state: "ready",
      sourceVersion: null,
      payloadHash: "h1",
      start: true,
    });
    expect(await goalOf(goalA)).toEqual({ nextSeq: 3n, generation: 1n });
    expect(await goalOf(goalB)).toEqual({ nextSeq: 2n, generation: 1n });
    expect((await inboxOf(goalA)).map((row) => [row.sourceId, row.seq, row.eventKey])).toEqual([
      ["one", 1n, "k7"],
      ["two", 2n, "k7"],
    ]);
    expect((await inboxOf(goalB)).map((row) => [row.sourceId, row.seq, row.eventKey])).toEqual([
      ["one", 1n, "k7"],
    ]);
  });
});
