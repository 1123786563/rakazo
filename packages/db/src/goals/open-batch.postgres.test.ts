import { randomUUID } from "node:crypto";
import { deferred } from "@rakazo/core/test-async";
import * as root from "@rakazo/db";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import type { Prisma, PrismaClient } from "../database/client.js";
import { createDb } from "../database/client.js";
import { asSystem, runAsSystem, runAsTenant } from "../database/row-security.js";
import { IsolationError } from "../database/scope.js";
import { cancelPausedSpaceRuns, setSpacePaused } from "../spaces/space-pause.js";
import type { OpenBatch, OpenBatchResult } from "./open-batch.js";
import { BATCH_EVENT_LIMIT, lockGoalForWork, openBatchIn } from "./open-batch.js";
import type { EventBinding, ReceiveResult, SourceEnvelope } from "./receive.js";
import { receiveIn } from "./receive.js";

const databaseUrl = process.env.DATABASE_URL;
const describePostgres = process.env.VERIFY_DATABASE && databaseUrl ? describe : describe.skip;

type Owner = { userId: string; membershipId: string; threadId: string };
type SourceSetup = {
  mode?: "append" | "snapshot" | "delta";
  epoch?: bigint;
  enabled?: boolean;
};
type EnvelopeSetup = { eventKey?: string };
/** An inbox row written by the fixture, as a receive or a cursor advance would have left it. */
type Row = {
  seq: bigint;
  sourceId: string;
  epoch?: bigint;
  generation?: bigint;
  state?: "ready" | "gap";
  sourceVersion?: bigint;
};
const batchOf = (result: OpenBatchResult): OpenBatch => {
  if (result.code !== "batch")
    throw new Error(`expected a batch, the goal answered ${result.reason}`);
  return result;
};

describePostgres("openBatchIn (PostgreSQL)", () => {
  const suffix = randomUUID();
  const organization = `goal-open-org-${suffix}`;
  const space = `goal-open-space-${suffix}`;
  const reason = "goal open test";
  let db: ReturnType<typeof createDb>;
  let reader: ReturnType<typeof createDb>;
  let prisma: PrismaClient;
  let system: PrismaClient;
  let botId = "";
  let founderId = "";
  let connectionId = "";
  const userIds: string[] = [];

  // A member of the organization with a private chat of their own, so each goal's runs and tasks
  // are apart. The Space's founding member has none: its chat needs the bot made after them.
  const member = async (name: string, chat = true): Promise<Owner> => {
    const userId = `goal-open-${name}-${suffix}`;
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
    const membership = await system.spaceMember.create({
      data: {
        id: randomUUID(),
        organizationId: organization,
        spaceId: space,
        userId,
        role: "owner",
        createdAt: new Date(),
      },
    });
    const thread = chat
      ? await system.thread.create({
          data: { spaceId: space, userId, memberBotId: botId, memberUserId: userId },
        })
      : null;
    return { userId, membershipId: membership.id, threadId: thread?.id ?? "" };
  };

  const addGoal = (
    who: Owner,
    name: string,
    setup: { generation?: bigint; phase?: string } = {},
  ) => {
    const id = `goal-open-${name}-${suffix}`;
    return system.goal.create({
      data: {
        id,
        spaceId: space,
        ownerId: who.userId,
        membershipId: who.membershipId,
        botId,
        threadId: who.threadId,
        creationKey: `k-${id}`,
        creationHash: `hash-${id}`,
        instructionRef: `instruction-${id}`,
        policyRef: `policy-${id}`,
        generation: setup.generation ?? 1n,
        ...(setup.phase ? { phase: setup.phase } : {}),
      },
      select: { id: true },
    });
  };
  const addSource = (goalId: string, sourceId = "feed", setup: SourceSetup = {}) =>
    system.goalSource.create({
      data: {
        goalId,
        sourceId,
        bindingRef: connectionId,
        routineId: null,
        mode: setup.mode ?? "append",
        epoch: setup.epoch ?? 1n,
        enabled: setup.enabled ?? true,
      },
    });
  /** Rows as a receive would have stored them for a goal in `generation`. */
  const stored = (goalId: string, rows: readonly Row[], generation = 1n) =>
    system.goalInbox.createMany({
      data: rows.map((row) => ({
        goalId,
        seq: row.seq,
        sourceId: row.sourceId,
        epoch: row.epoch ?? 1n,
        generation: row.generation ?? generation,
        eventKey: `k${row.seq}`,
        kind: "change",
        inputRef: null,
        payloadHash: `h${row.seq}`,
        sourceVersion: row.sourceVersion ?? null,
        receivedAt: new Date("2026-01-15T09:00:00.000Z"),
        state: row.state ?? "ready",
        batchId: null,
      })),
    });

  const bindingOf = (goalId: string, sourceId = "feed"): EventBinding => ({
    goalId,
    sourceId,
    epoch: "1",
  });
  const envelopeOf = (binding: EventBinding, setup: EnvelopeSetup = {}): SourceEnvelope => ({
    goalId: binding.goalId,
    sourceId: binding.sourceId,
    sourceEpoch: binding.epoch,
    eventKey: setup.eventKey ?? "k7",
    kind: "change",
    receivedAt: "2026-01-15T09:00:00.000Z",
    payloadRef: "sha256:h1",
    payloadHash: "h1",
    stream: { mode: "append" },
  });
  const deliver = (binding: EventBinding, envelope: SourceEnvelope): Promise<ReceiveResult> =>
    runAsSystem(reason, () =>
      prisma.$transaction((tx) => receiveIn(tx, binding, envelope), {
        maxWait: 10_000,
        timeout: 20_000,
      }),
    );
  const open = (goalId: string, generation = "1"): Promise<OpenBatchResult> =>
    runAsSystem(reason, () =>
      prisma.$transaction((tx) => openBatchIn(tx, goalId, generation), {
        maxWait: 10_000,
        timeout: 20_000,
      }),
    );

  const lock = (goalId: string): Promise<string | null> =>
    runAsSystem(reason, () =>
      prisma.$transaction((tx) => lockGoalForWork(tx, goalId), {
        maxWait: 10_000,
        timeout: 20_000,
      }),
    );

  // Read back on a second pool, so the read runs on a connection that opened no batch.
  const stateOf = (who: Owner, goalId: string) =>
    runAsSystem(reason, async () => ({
      batches: await reader.prisma.goalBatch.findMany({
        where: { goalId },
        orderBy: { batchId: "asc" },
      }),
      runs: await reader.prisma.run.findMany({
        where: { threadId: who.threadId },
        orderBy: { id: "asc" },
        select: {
          id: true,
          spaceId: true,
          botId: true,
          threadId: true,
          taskId: true,
          userId: true,
          status: true,
          trigger: true,
        },
      }),
      tasks: await reader.prisma.task.findMany({
        where: { threadId: who.threadId },
        orderBy: { id: "asc" },
        select: {
          id: true,
          spaceId: true,
          botId: true,
          threadId: true,
          userId: true,
          prompt: true,
          status: true,
        },
      }),
      inbox: await reader.prisma.goalInbox.findMany({
        where: { goalId },
        orderBy: { seq: "asc" },
        select: { seq: true, state: true, batchId: true },
      }),
      goal: await reader.prisma.goal.findUniqueOrThrow({
        where: { id: goalId },
        select: { phase: true, generation: true },
      }),
    }));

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

  // The backend a transaction in this file runs on.
  const backendOf = (tx: Prisma.TransactionClient) =>
    tx.$queryRaw<Array<{ pid: number }>>`SELECT pg_backend_pid() AS pid`.then(([own]) => own!.pid);

  // The backend a held transaction reports, or its failure when the transaction ends first.
  const heldBy = (reported: Promise<number>, held: Promise<unknown>) =>
    Promise.race([
      reported,
      held.then(() => {
        throw new Error("the held transaction ended before it reported its backend");
      }),
    ]);

  beforeAll(async () => {
    db = createDb(databaseUrl!);
    reader = createDb(databaseUrl!);
    prisma = db.prisma;
    system = asSystem(prisma);
    await system.organization.create({
      data: { id: organization, name: "Goal open", slug: organization, createdAt: new Date() },
    });
    await system.space.create({ data: { id: space, organizationId: organization, name: "Goals" } });
    const founder = await member("founder", false);
    founderId = founder.userId;
    botId = (
      await system.bot.create({
        data: { spaceId: space, userId: founder.userId, name: "Planner", color: "blue" },
        select: { id: true },
      })
    ).id;
    connectionId = (
      await system.connection.create({
        data: {
          spaceId: space,
          userId: founder.userId,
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

  it("opens one batch on the goal's ready events, and keeps an event that arrives later ready", async () => {
    const ada = await member("ada");
    const { id: goalId } = await addGoal(ada, "first");
    await addSource(goalId);
    const binding = bindingOf(goalId);
    await deliver(binding, envelopeOf(binding));
    // Another goal of the same member, with a ready event of the same arrival number.
    const other = (await addGoal(ada, "first-other")).id;
    await addSource(other);
    await stored(other, [{ seq: 1n, sourceId: "feed" }]);

    const batch = batchOf(await open(goalId));
    expect(batch.batchId).toBe(batch.runId);
    expect(await stateOf(ada, goalId)).toEqual({
      batches: [
        { goalId, batchId: batch.batchId, runId: batch.runId, generation: 1n, state: "open" },
      ],
      runs: [
        {
          id: batch.runId,
          spaceId: space,
          botId,
          threadId: ada.threadId,
          taskId: batch.taskId,
          userId: ada.userId,
          status: "queued",
          trigger: "goal",
        },
      ],
      tasks: [
        {
          id: batch.taskId,
          spaceId: space,
          botId,
          threadId: ada.threadId,
          userId: ada.userId,
          prompt: `goal:${goalId}`,
          status: "queued",
        },
      ],
      inbox: [{ seq: 1n, state: "attached", batchId: batch.batchId }],
      goal: { phase: "ready", generation: 1n },
    });
    expect(batch).toMatchObject({ code: "batch", generation: 1n, events: [1n] });
    // The other goal's event is not the batch's.
    expect(await stateOf(ada, other)).toMatchObject({
      batches: [],
      inbox: [{ seq: 1n, state: "ready", batchId: null }],
      goal: { phase: "idle" },
    });

    // An event that arrives while the batch is open is stored ready and bound to nothing: the
    // open batch holds the continuation, so nothing else is opened for it.
    expect(await deliver(binding, envelopeOf(binding, { eventKey: "e2" }))).toMatchObject({
      code: "accepted",
      start: true,
    });
    expect(await open(goalId)).toEqual({ code: "noWork", reason: "batch_open" });
    const later = await stateOf(ada, goalId);
    expect(later.inbox).toEqual([
      { seq: 1n, state: "attached", batchId: batch.batchId },
      { seq: 2n, state: "ready", batchId: null },
    ]);
    expect(later.batches).toHaveLength(1);
    expect(later.runs).toHaveLength(1);
    expect(later.tasks).toHaveLength(1);
    expect(later.goal.phase).toBe("ready");
  });

  it("lets one of two nodes that start from the same ready snapshot open the batch", async () => {
    const ada = await member("nodes");
    const { id: goalId } = await addGoal(ada, "nodes");
    await addSource(goalId);
    const binding = bindingOf(goalId);
    await deliver(binding, envelopeOf(binding));

    let reached = 0;
    const allReached = deferred<void>();
    const gate = deferred<void>();
    const pending = Array.from({ length: 2 }, () =>
      runAsSystem(reason, () =>
        prisma.$transaction(
          async (tx) => {
            reached += 1;
            if (reached === 2) allReached.resolve();
            await allReached.promise;
            await gate.promise;
            // Each node, as a caller outside the package composes the two calls.
            await root.lockGoalForWork(tx, goalId);
            return root.openBatchIn(tx, goalId, "1");
          },
          { maxWait: 10_000, timeout: 20_000 },
        ),
      ),
    );
    await allReached.promise;
    gate.resolve();
    const settled = await Promise.allSettled(pending);
    // Which node wins is not fixed; that both answer, exactly one with a batch, is.
    expect(settled.map((node) => node.status)).toEqual(["fulfilled", "fulfilled"]);
    const results = settled.flatMap((node) => (node.status === "fulfilled" ? [node.value] : []));
    const opened = results.filter((result) => result.code === "batch");
    expect(opened).toHaveLength(1);
    expect(results.filter((result) => result.code === "noWork")).toEqual([
      { code: "noWork", reason: "batch_open" },
    ]);
    const state = await stateOf(ada, goalId);
    expect(state.batches).toHaveLength(1);
    expect(state.runs).toHaveLength(1);
    expect(state.tasks).toHaveLength(1);
    expect(state.batches[0]).toMatchObject({
      runId: opened[0]?.runId,
      generation: 1n,
      state: "open",
    });
    expect(state.inbox).toEqual([{ seq: 1n, state: "attached", batchId: opened[0]?.batchId }]);
    expect(state.goal.phase).toBe("ready");
  });

  it("binds nothing on behalf of a node that waited for an open batch, nor an event that arrived after it", async () => {
    const ada = await member("late");
    const { id: goalId } = await addGoal(ada, "late");
    await addSource(goalId);
    const binding = bindingOf(goalId);
    await deliver(binding, envelopeOf(binding));

    const entered = deferred<{ pid: number; batchId: string }>();
    const release = deferred<void>();
    const first = track(
      runAsSystem(reason, () =>
        prisma.$transaction(
          async (tx) => {
            const opened = batchOf(await openBatchIn(tx, goalId, "1"));
            const [own] = await tx.$queryRaw<Array<{ pid: number }>>`
              SELECT pg_backend_pid() AS pid
            `;
            entered.resolve({ pid: own!.pid, batchId: opened.batchId });
            await release.promise;
            return opened;
          },
          { timeout: 20_000 },
        ),
      ),
    );
    const { pid, batchId } = await entered.promise;
    expect((await stateOf(ada, goalId)).batches).toEqual([]);

    // The second node starts from the same ready snapshot and waits for the first.
    const second = track(open(goalId));
    await waitForBlockedOn(pid, "the second node");
    release.resolve();
    expect(await first).toMatchObject({ code: "batch", batchId });
    expect(await second).toEqual({ code: "noWork", reason: "batch_open" });

    // A new event arrives once the first node has committed: it is nobody's to run yet.
    await deliver(binding, envelopeOf(binding, { eventKey: "e2" }));
    const state = await stateOf(ada, goalId);
    expect(state.inbox).toEqual([
      { seq: 1n, state: "attached", batchId },
      { seq: 2n, state: "ready", batchId: null },
    ]);
    expect(state.batches).toHaveLength(1);
    expect(state.runs).toHaveLength(1);
    expect(state.tasks).toHaveLength(1);
  });

  it("takes the oldest missing delta before later arrivals, within the batch bound", async () => {
    const { id } = await addGoal(await member("reverse"), "reverse");
    await addSource(id, "feed", { mode: "delta" });
    const last = BigInt(BATCH_EVENT_LIMIT + 1);
    await stored(id, [
      { seq: 1n, sourceId: "feed", state: "gap", sourceVersion: last + 2n },
      ...Array.from({ length: Number(last) }, (_, i) => ({
        seq: BigInt(i + 2),
        sourceId: "feed",
        sourceVersion: last - BigInt(i),
      })),
    ]);
    expect(batchOf(await open(id)).events).toEqual(
      Array.from({ length: BATCH_EVENT_LIMIT }, (_, i) => BigInt(i + 3)),
    );
  });

  it.each(["pause", "space", "source"] as const)(
    "retires an open batch on %s without replaying its input",
    async (mode) => {
      const who = await member("retire-" + mode);
      const { id: goalId } = await addGoal(who, "retire-" + mode);
      await addSource(goalId);
      const binding = bindingOf(goalId);
      await deliver(binding, envelopeOf(binding, { eventKey: "prior" }));
      const { runId, batchId } = batchOf(await open(goalId));
      const scope = { spaceId: space, userId: who.userId };
      const { goals } = root.createGoalDb(prisma);
      const current = () => system.goal.findUniqueOrThrow({ where: { id: goalId } });
      const command = async () => ({
        goalId,
        expectedRevision: (await current()).revision,
        commandId: randomUUID(),
      });
      if (mode === "space") {
        await setSpacePaused(system, space, true);
        try {
          await cancelPausedSpaceRuns(system, { notify: async () => {} }, space, runId);
        } finally {
          await setSpacePaused(system, space, false);
        }
      } else if (mode === "source") {
        await goals.revise(scope, { ...(await command()), patch: { sourceSelections: [] } });
      } else {
        await goals.command(scope, { ...(await command()), op: "pause" });
        await goals.command(scope, { ...(await command()), op: "resume" });
      }
      const updated = await current();
      expect(updated.phase).toBe("idle");
      expect(await system.run.findUniqueOrThrow({ where: { id: runId } })).toMatchObject({
        status: "cancelled",
      });
      expect(await system.goalBatch.findUniqueOrThrow({ where: { runId } })).toMatchObject({
        state: "aborted",
      });
      expect(await system.goalInbox.findFirstOrThrow({ where: { goalId } })).toMatchObject({
        state: "held",
        batchId,
      });
      if (mode !== "source") {
        await deliver(binding, envelopeOf(binding, { eventKey: "after" }));
        expect(batchOf(await open(goalId, String(updated.generation))).events).toEqual([2n]);
      }
    },
  );

  it("selects the ready events of the current generation and binding in arrival order, stops a source at its gap and leaves the rest", async () => {
    const ada = await member("select");
    const { id: goalId } = await addGoal(ada, "select", { generation: 2n });
    await addSource(goalId, "one", { mode: "delta" });
    await addSource(goalId, "two");
    await addSource(goalId, "off", { enabled: false });
    await addSource(goalId, "rebound", { epoch: 2n });
    await addSource(goalId, "three", { mode: "delta", epoch: 2n });
    const row = (seq: bigint, sourceId: string, setup: Omit<Row, "seq" | "sourceId"> = {}) => ({
      seq,
      sourceId,
      ...setup,
    });
    await stored(
      goalId,
      [
        row(0n, "three", { epoch: 1n, state: "gap", sourceVersion: 5n }), // an old binding's gap
        row(1n, "one", { sourceVersion: 1n }),
        row(2n, "two"),
        row(3n, "one", { state: "gap", sourceVersion: 3n }), // this generation's gap
        row(4n, "one", { sourceVersion: 4n }), // past the gap
        row(5n, "two"),
        row(6n, "off"),
        row(7n, "rebound", { epoch: 1n }), // the binding the source has left
        row(8n, "rebound", { epoch: 2n }),
        row(9n, "two", { generation: 1n }), // the generation the goal has left
        row(10n, "one", { generation: 1n, state: "gap", sourceVersion: 10n }),
        row(11n, "three", { epoch: 2n }),
      ],
      2n,
    );

    const batch = batchOf(await open(goalId, "2"));
    expect(batch).toMatchObject({ code: "batch", generation: 2n, events: [1n, 2n, 5n, 8n, 11n] });
    const state = await stateOf(ada, goalId);
    expect(state.inbox).toEqual([
      { seq: 0n, state: "gap", batchId: null },
      { seq: 1n, state: "attached", batchId: batch.batchId },
      { seq: 2n, state: "attached", batchId: batch.batchId },
      { seq: 3n, state: "gap", batchId: null },
      { seq: 4n, state: "ready", batchId: null },
      { seq: 5n, state: "attached", batchId: batch.batchId },
      { seq: 6n, state: "ready", batchId: null },
      { seq: 7n, state: "ready", batchId: null },
      { seq: 8n, state: "attached", batchId: batch.batchId },
      { seq: 9n, state: "ready", batchId: null },
      { seq: 10n, state: "gap", batchId: null },
      { seq: 11n, state: "attached", batchId: batch.batchId },
    ]);
    expect(state.batches).toMatchObject([{ generation: 2n, state: "open" }]);
    expect(state.goal).toEqual({ phase: "ready", generation: 2n });
  });

  it("binds at most BATCH_EVENT_LIMIT events and leaves the rest ready for a later batch", async () => {
    const ada = await member("limit");
    const { id: goalId } = await addGoal(ada, "limit");
    await addSource(goalId);
    const extra = 3;
    const total = BATCH_EVENT_LIMIT + extra;
    await stored(
      goalId,
      Array.from({ length: total }, (_, index) => ({ seq: BigInt(index + 1), sourceId: "feed" })),
    );

    const batch = batchOf(await open(goalId));
    expect(batch.events).toEqual(
      Array.from({ length: BATCH_EVENT_LIMIT }, (_, index) => BigInt(index + 1)),
    );
    const state = await stateOf(ada, goalId);
    const bound = (event: { state: string }) => event.state === "attached";
    expect(state.inbox.filter(bound)).toHaveLength(BATCH_EVENT_LIMIT);
    expect(state.inbox.filter((event) => !bound(event))).toEqual(
      Array.from({ length: extra }, (_, index) => ({
        seq: BigInt(BATCH_EVENT_LIMIT + index + 1),
        state: "ready",
        batchId: null,
      })),
    );
  });

  it("opens nothing while no event of the goal may run, and writes nothing", async () => {
    const cases: Array<[string, { generation?: bigint }, string, Row[]]> = [
      ["empty", {}, "1", []],
      ["gap", {}, "1", [{ seq: 1n, sourceId: "feed", state: "gap", sourceVersion: 3n }]],
      ["old-generation", { generation: 2n }, "2", [{ seq: 1n, sourceId: "feed", generation: 1n }]],
    ];
    for (const [name, goal, generation, rows] of cases) {
      const ada = await member(`nothing-${name}`);
      const { id: goalId } = await addGoal(ada, `nothing-${name}`, goal);
      await addSource(goalId);
      await stored(goalId, rows);

      expect(await open(goalId, generation)).toEqual({ code: "noWork", reason: "nothing_ready" });
      const state = await stateOf(ada, goalId);
      expect(state.batches).toEqual([]);
      expect(state.runs).toEqual([]);
      expect(state.tasks).toEqual([]);
      expect(state.inbox.map((event) => [event.seq, event.state, event.batchId])).toEqual(
        rows.map((row) => [row.seq, row.state ?? "ready", null]),
      );
      expect(state.goal.phase).toBe("idle");
    }

    // Events of a source that is off, or of a binding the source has left, may not run either.
    const ada = await member("nothing-live");
    const { id: goalId } = await addGoal(ada, "nothing-live");
    await addSource(goalId, "off", { enabled: false });
    await addSource(goalId, "rebound", { epoch: 2n });
    await stored(goalId, [
      { seq: 1n, sourceId: "off" },
      { seq: 2n, sourceId: "rebound", epoch: 1n },
    ]);
    expect(await open(goalId)).toEqual({ code: "noWork", reason: "nothing_ready" });
    expect((await stateOf(ada, goalId)).inbox).toEqual([
      { seq: 1n, state: "ready", batchId: null },
      { seq: 2n, state: "ready", batchId: null },
    ]);
  });

  it("opens nothing for a goal that is paused, stopped or already has a next step", async () => {
    for (const phase of ["paused", "stopped", "waiting_input", "ready"]) {
      const ada = await member(`phase-${phase}`);
      const { id: goalId } = await addGoal(ada, `phase-${phase}`, { phase });
      await addSource(goalId);
      await stored(goalId, [{ seq: 1n, sourceId: "feed" }]);

      expect(await open(goalId)).toEqual({ code: "noWork", reason: "not_idle" });
      const state = await stateOf(ada, goalId);
      expect(state.batches).toEqual([]);
      expect(state.runs).toEqual([]);
      expect(state.tasks).toEqual([]);
      expect(state.inbox).toEqual([{ seq: 1n, state: "ready", batchId: null }]);
      expect(state.goal.phase).toBe(phase);
    }
  });

  it("answers a caller that names another generation than the goal's, and writes nothing", async () => {
    const ada = await member("generation");
    const { id: goalId } = await addGoal(ada, "generation", { generation: 2n });
    await addSource(goalId);
    await stored(goalId, [{ seq: 1n, sourceId: "feed", generation: 2n }]);

    expect(await open(goalId, "1")).toEqual({ code: "noWork", reason: "stale_generation" });
    expect(await open(goalId, "3")).toEqual({ code: "noWork", reason: "stale_generation" });
    const state = await stateOf(ada, goalId);
    expect(state.batches).toEqual([]);
    expect(state.runs).toEqual([]);
    expect(state.tasks).toEqual([]);
    expect(state.inbox).toEqual([{ seq: 1n, state: "ready", batchId: null }]);
    expect(state.goal.phase).toBe("idle");

    // The generation the goal is in opens the batch.
    expect(batchOf(await open(goalId, "2"))).toMatchObject({ generation: 2n, events: [1n] });
  });

  it("needs the goal's Space to take work and its member, chat and bot to be in place", async () => {
    const watcher = await member("space");
    const { id: watchedGoal } = await addGoal(watcher, "space");
    await addSource(watchedGoal);
    await stored(watchedGoal, [{ seq: 1n, sourceId: "feed" }]);
    const where = { id: space };
    // A Space that is paused, or being deleted, starts no work.
    for (const closed of [{ pausedAt: new Date() }, { deletingAt: new Date() }]) {
      await system.space.update({ where, data: closed });
      try {
        expect(await open(watchedGoal)).toEqual({ code: "noWork", reason: "unauthorized" });
        expect(await lock(watchedGoal)).toBeNull();
      } finally {
        await system.space.update({ where, data: { pausedAt: null, deletingAt: null } });
      }
    }
    expect(await stateOf(watcher, watchedGoal)).toMatchObject({
      batches: [],
      runs: [],
      tasks: [],
      goal: { phase: "idle" },
    });

    // The member instance the goal was created under.
    const leaver = await member("leaver");
    const { id: leaverGoal } = await addGoal(leaver, "leaver");
    await addSource(leaverGoal);
    await stored(leaverGoal, [{ seq: 1n, sourceId: "feed" }]);
    await system.$executeRaw`DELETE FROM "space_members" WHERE "id" = ${leaver.membershipId}`;
    expect(await open(leaverGoal)).toEqual({ code: "noWork", reason: "unauthorized" });
    expect(await lock(leaverGoal)).toBeNull();

    // The member's chat with the goal's bot.
    for (const [name, lost] of [
      ["chat", { threadId: null }],
      ["bot", { botId: null }],
    ] as const) {
      const who = await member(`lost-${name}`);
      const { id: goalId } = await addGoal(who, `lost-${name}`);
      await addSource(goalId);
      await stored(goalId, [{ seq: 1n, sourceId: "feed" }]);
      await system.goal.update({ where: { id: goalId }, data: { ...lost } });

      expect(await open(goalId), name).toEqual({ code: "noWork", reason: "unauthorized" });
      expect(await lock(goalId), name).toBeNull();
      expect(await stateOf(who, goalId)).toMatchObject({
        batches: [],
        runs: [],
        tasks: [],
        inbox: [{ seq: 1n, state: "ready", batchId: null }],
      });
    }
    expect((await stateOf(leaver, leaverGoal)).runs).toEqual([]);
  });

  it("takes the system context for its own writes and hands the caller's back", async () => {
    const ada = await member("context");
    const { id: goalId } = await addGoal(ada, "context");
    await addSource(goalId);
    await stored(goalId, [{ seq: 1n, sourceId: "feed" }]);
    const settingsOf = (tx: Prisma.TransactionClient) =>
      tx.$queryRaw<Array<{ bypass: string; key: string; space: string }>>`
        SELECT current_setting('app.rls_bypass', true) AS bypass,
          current_setting('app.rls_bypass_key', true) AS key,
          current_setting('app.space_id', true) AS space
      `;
    const own = [{ bypass: "off", key: "", space }];

    const opened = await runAsTenant({ spaceId: space, userId: ada.userId }, () =>
      prisma.$transaction(
        async (tx) => {
          const before = await settingsOf(tx);
          const batch = await openBatchIn(tx, goalId, "1");
          return { before, batch, after: await settingsOf(tx) };
        },
        { maxWait: 10_000, timeout: 20_000 },
      ),
    );
    expect(opened).toEqual({
      before: own,
      batch: {
        code: "batch",
        batchId: expect.any(String),
        runId: expect.any(String),
        taskId: expect.any(String),
        generation: 1n,
        events: [1n],
      },
      after: own,
    });
    expect((await stateOf(ada, goalId)).goal.phase).toBe("ready");

    // A caller that has no context of its own gets the work done all the same.
    const bare = await member("context-free");
    const bareGoal = (await addGoal(bare, "context-free")).id;
    await addSource(bareGoal);
    await stored(bareGoal, [{ seq: 1n, sourceId: "feed" }]);
    expect(await prisma.$transaction((tx) => lockGoalForWork(tx, bareGoal))).toBe(bare.threadId);
    expect(await prisma.$transaction((tx) => openBatchIn(tx, bareGoal, "1"))).toMatchObject({
      code: "batch",
      events: [1n],
    });

    // A caller the goal is not visible to: another member of the Space.
    const watcher = await member("context-other");
    const asWatcher = { spaceId: space, userId: watcher.userId };
    const watchedGoal = (await addGoal(ada, "context-watched")).id;
    await addSource(watchedGoal);
    await stored(watchedGoal, [{ seq: 1n, sourceId: "feed" }]);
    expect(
      await runAsTenant(asWatcher, () => prisma.goal.count({ where: { id: watchedGoal } })),
    ).toBe(0);
    const watched = await runAsTenant(asWatcher, () =>
      prisma.$transaction(
        async (tx) => ({
          chat: await lockGoalForWork(tx, watchedGoal),
          result: await openBatchIn(tx, watchedGoal, "1"),
        }),
        { maxWait: 10_000, timeout: 20_000 },
      ),
    );
    expect(watched.chat).toBe(ada.threadId);
    expect(watched.result).toMatchObject({ code: "batch", events: [1n] });
  });

  it("refuses a missing goal and a malformed generation", async () => {
    await expect(open(`goal-open-none-${suffix}`)).rejects.toBeInstanceOf(IsolationError);
    await expect(lock(`goal-open-none-${suffix}`)).rejects.toBeInstanceOf(IsolationError);
    const ada = await member("refuse");
    const { id: goalId } = await addGoal(ada, "refuse");
    await addSource(goalId);
    await stored(goalId, [{ seq: 1n, sourceId: "feed" }]);
    for (const generation of ["", "0", "01", "1.0", " 1", "9223372036854775808"]) {
      await expect(open(goalId, generation), generation).rejects.toBeInstanceOf(TypeError);
    }
    await expect(
      runAsSystem(reason, () => prisma.$transaction((tx) => openBatchIn(tx, "", "1"))),
    ).rejects.toBeInstanceOf(TypeError);
    await expect(
      runAsSystem(reason, () => prisma.$transaction((tx) => lockGoalForWork(tx, ""))),
    ).rejects.toBeInstanceOf(TypeError);
    const state = await stateOf(ada, goalId);
    expect(state.batches).toEqual([]);
    expect(state.runs).toEqual([]);
    expect(state.tasks).toEqual([]);
    expect(state.inbox).toEqual([{ seq: 1n, state: "ready", batchId: null }]);
    expect(state.goal.phase).toBe("idle");
  });

  it("refuses a goal that was deleted while the call waited for its row", async () => {
    const ada = await member("deleted");
    const { id: goalId } = await addGoal(ada, "deleted");
    await addSource(goalId);
    await stored(goalId, [{ seq: 1n, sourceId: "feed" }]);
    const deleter = await barrierClient("the goal row");
    try {
      await deleter.query("BEGIN");
      await deleter.query('DELETE FROM "goals" WHERE "id" = $1', [goalId]);
      const { rows: own } = await deleter.query<{ pid: number }>("SELECT pg_backend_pid() AS pid");
      const opening = track(open(goalId));
      await waitForBlockedOn(own[0]!.pid, "the batch");
      await deleter.query("COMMIT");
      // The goal was there when its member and chat were taken, and is gone under its row.
      await expect(opening).rejects.toBeInstanceOf(IsolationError);
    } finally {
      await deleter.query("ROLLBACK").catch(() => undefined);
      deleter.release();
    }
    expect(await system.goal.count({ where: { id: goalId } })).toBe(0);
    expect(
      await runAsSystem(reason, async () => ({
        tasks: await reader.prisma.task.count({ where: { threadId: ada.threadId } }),
        runs: await reader.prisma.run.count({ where: { threadId: ada.threadId } }),
      })),
    ).toEqual({ tasks: 0, runs: 0 });
  });

  it("leaves nothing behind when the caller's transaction fails after the batch is written", async () => {
    const ada = await member("rollback");
    const { id: goalId } = await addGoal(ada, "rollback");
    await addSource(goalId);
    await stored(goalId, [{ seq: 1n, sourceId: "feed" }]);
    const written = deferred<string>();
    const release = deferred<void>();
    const pending = runAsSystem(reason, () =>
      prisma.$transaction(
        async (tx) => {
          written.resolve(batchOf(await openBatchIn(tx, goalId, "1")).batchId);
          await release.promise;
          throw new Error("the caller failed after the batch was written");
        },
        { timeout: 20_000 },
      ),
    );
    pending.catch(() => undefined);
    const batchId = await written.promise;
    expect((await stateOf(ada, goalId)).batches).toEqual([]);
    release.resolve();
    await expect(pending).rejects.toThrow("the caller failed after the batch was written");
    const after = await stateOf(ada, goalId);
    expect(after.batches).toEqual([]);
    expect(after.runs).toEqual([]);
    expect(after.tasks).toEqual([]);
    expect(after.inbox).toEqual([{ seq: 1n, state: "ready", batchId: null }]);
    expect(after.goal.phase).toBe("idle");

    // The next call opens the batch under another id.
    const batch = batchOf(await open(goalId));
    expect(batch.batchId).not.toBe(batchId);
    expect((await stateOf(ada, goalId)).inbox).toEqual([
      { seq: 1n, state: "attached", batchId: batch.batchId },
    ]);
  });

  it("takes the goal's chat before the goal row, so an event is still received while it waits for the chat", async () => {
    const ada = await member("order");
    const { id: goalId } = await addGoal(ada, "order");
    await addSource(goalId);
    const binding = bindingOf(goalId);
    await deliver(binding, envelopeOf(binding));

    const chat = await barrierClient("the goal's chat");
    try {
      await chat.query("BEGIN");
      await chat.query('SELECT "id" FROM "threads" WHERE "id" = $1 FOR UPDATE', [ada.threadId]);
      const { rows: own } = await chat.query<{ pid: number }>("SELECT pg_backend_pid() AS pid");
      const opening = track(open(goalId));
      await waitForBlockedOn(own[0]!.pid, "the batch");
      // The waiting call holds no goal row yet, so a delivery to the same goal goes through and
      // the batch takes that event too.
      await deliver(binding, envelopeOf(binding, { eventKey: "e2" }));
      await chat.query("COMMIT");
      expect(await opening).toMatchObject({ code: "batch", events: [1n, 2n] });
    } finally {
      await chat.query("ROLLBACK").catch(() => undefined);
      chat.release();
    }
  });

  it("lets a caller outside the package take the goal for work, receive into it and open the batch in one transaction", async () => {
    // The package root, the way a package outside this one reaches it.
    expect(root.openBatchIn).toBe(openBatchIn);
    expect(root.lockGoalForWork).toBe(lockGoalForWork);
    expect(root.receiveIn).toBe(receiveIn);
    const ada = await member("compose");
    const { id: goalId } = await addGoal(ada, "compose");
    await addSource(goalId);
    const binding = bindingOf(goalId);

    const opened = await runAsSystem(reason, () =>
      prisma.$transaction(
        async (tx) => {
          expect(await root.lockGoalForWork(tx, goalId)).toBe(ada.threadId);
          await root.receiveIn(tx, binding, envelopeOf(binding));
          return root.openBatchIn(tx, goalId, "1");
        },
        { maxWait: 10_000, timeout: 20_000 },
      ),
    );
    expect(opened).toMatchObject({ code: "batch", events: [1n] });
    expect((await stateOf(ada, goalId)).inbox).toEqual([
      { seq: 1n, state: "attached", batchId: batchOf(opened).batchId },
    ]);
  });

  it("keeps a transaction outside the package from holding the goal row while it waits for the goal's chat", async () => {
    const ada = await member("root-order");
    const { id: goalId } = await addGoal(ada, "root-order");
    await addSource(goalId);
    const binding = bindingOf(goalId);
    const chat = await barrierClient("the goal's chat");
    try {
      await chat.query("BEGIN");
      await chat.query('SELECT "id" FROM "threads" WHERE "id" = $1 FOR UPDATE', [ada.threadId]);
      const { rows: own } = await chat.query<{ pid: number }>("SELECT pg_backend_pid() AS pid");
      const composing = track(
        runAsSystem(reason, () =>
          prisma.$transaction(
            async (tx) => {
              await root.lockGoalForWork(tx, goalId);
              await root.receiveIn(tx, binding, envelopeOf(binding));
              return root.openBatchIn(tx, goalId, "1");
            },
            { maxWait: 10_000, timeout: 20_000 },
          ),
        ),
      );
      await waitForBlockedOn(own[0]!.pid, "the composite transaction");
      // An event that arrives meanwhile is received into the same goal, and the holder of the
      // chat takes the goal row and commits, as a command of the goal does: the transaction
      // that waits for the chat holds nothing of the goal, so neither waits for the other.
      await deliver(binding, envelopeOf(binding, { eventKey: "e2" }));
      await chat.query('SELECT "id" FROM "goals" WHERE "id" = $1 FOR UPDATE NOWAIT', [goalId]);
      await chat.query("COMMIT");
      expect(await composing).toMatchObject({ code: "batch", events: [1n, 2n] });
    } finally {
      await chat.query("ROLLBACK").catch(() => undefined);
      chat.release();
    }
    const state = await stateOf(ada, goalId);
    expect(state.batches).toHaveLength(1);
    expect(state.runs).toHaveLength(1);
    expect(state.tasks).toHaveLength(1);
    expect(state.inbox.map((row) => row.state)).toEqual(["attached", "attached"]);
    expect(new Set(state.inbox.map((row) => row.batchId)).size).toBe(1);
  });

  it("takes the goal's member and chat shared, so a transaction that holds them keeps no other from taking them", async () => {
    const ada = await member("shared");
    const { id: goalId } = await addGoal(ada, "shared");
    const holding = deferred<number>();
    const release = deferred<void>();
    const holder = track(
      runAsSystem(reason, () =>
        prisma.$transaction(
          async (tx) => {
            await lockGoalForWork(tx, goalId);
            holding.resolve(await backendOf(tx));
            await release.promise;
          },
          { maxWait: 10_000, timeout: 20_000 },
        ),
      ),
    );
    let answered: string | null | undefined;
    const later = track(
      runAsSystem(reason, () =>
        prisma.$transaction(
          async (tx) => {
            answered = await lockGoalForWork(tx, goalId);
          },
          { maxWait: 10_000, timeout: 20_000 },
        ),
      ),
    );
    try {
      // The holder has the member and the chat, and keeps them.
      await heldBy(holding.promise, holder);
      await vi.waitFor(() => expect(answered).toBe(ada.threadId), {
        interval: 100,
        timeout: 4_000,
      });
    } finally {
      release.resolve();
      await Promise.allSettled([holder, later]);
    }
  });

  it("takes the goal's member before its chat, so a call that waits for the chat already holds the member", async () => {
    const ada = await member("member-first");
    const { id: goalId } = await addGoal(ada, "member-first");
    const chat = await barrierClient("the goal's chat");
    const other = await barrierClient("the goal's member");
    const takeMember = () =>
      other.query('SELECT "id" FROM "space_members" WHERE "id" = $1 FOR UPDATE NOWAIT', [
        ada.membershipId,
      ]);
    try {
      // The probe passes while nobody holds the member.
      await other.query("BEGIN");
      await takeMember();
      await other.query("ROLLBACK");

      await chat.query("BEGIN");
      await chat.query('SELECT "id" FROM "threads" WHERE "id" = $1 FOR UPDATE', [ada.threadId]);
      const { rows: own } = await chat.query<{ pid: number }>("SELECT pg_backend_pid() AS pid");
      const locking = track(lock(goalId));
      await waitForBlockedOn(own[0]!.pid, "the lock");
      // The call waits for the chat and already holds the member shared.
      await other.query("BEGIN");
      await expect(takeMember()).rejects.toMatchObject({ code: "55P03" });
      await other.query("ROLLBACK");
      await chat.query("COMMIT");
      expect(await locking).toBe(ada.threadId);
    } finally {
      await other.query("ROLLBACK").catch(() => undefined);
      other.release();
      await chat.query("ROLLBACK").catch(() => undefined);
      chat.release();
    }
  });

  it("waits for a pause of the Space that is in flight, and then opens nothing", async () => {
    const ada = await member("pausing");
    const { id: goalId } = await addGoal(ada, "pausing");
    await addSource(goalId);
    await stored(goalId, [{ seq: 1n, sourceId: "feed" }]);
    const pauser = await barrierClient("the Space's work lock");
    try {
      await pauser.query("BEGIN");
      // As a pause does: the Space's work lock alone, then the pause, in one transaction.
      await pauser.query("SELECT pg_advisory_xact_lock(hashtextextended($1, 0))", [space]);
      const { rows: own } = await pauser.query<{ pid: number }>("SELECT pg_backend_pid() AS pid");
      const opening = track(open(goalId));
      await waitForBlockedOn(own[0]!.pid, "the batch");
      await pauser.query('UPDATE "spaces" SET "pausedAt" = now() WHERE "id" = $1', [space]);
      await pauser.query("COMMIT");
      expect(await opening).toEqual({ code: "noWork", reason: "unauthorized" });
    } finally {
      await pauser.query("ROLLBACK").catch(() => undefined);
      pauser.release();
      await system.space.update({ where: { id: space }, data: { pausedAt: null } });
    }
    expect(await stateOf(ada, goalId)).toMatchObject({
      batches: [],
      runs: [],
      tasks: [],
      inbox: [{ seq: 1n, state: "ready", batchId: null }],
      goal: { phase: "idle" },
    });
  });

  it("takes the Space's work lock before the goal's chat, so a pause in flight still reaches the chat", async () => {
    const ada = await member("space-first");
    const { id: goalId } = await addGoal(ada, "space-first");
    await addSource(goalId);
    await stored(goalId, [{ seq: 1n, sourceId: "feed" }]);
    const pauser = await barrierClient("the Space's work lock");
    try {
      await pauser.query("BEGIN");
      // As a pause does: the Space's work lock alone, then, to cancel runs, the chat.
      await pauser.query("SELECT pg_advisory_xact_lock(hashtextextended($1, 0))", [space]);
      const { rows: own } = await pauser.query<{ pid: number }>("SELECT pg_backend_pid() AS pid");
      const opening = track(open(goalId));
      await waitForBlockedOn(own[0]!.pid, "the batch");
      // The call waits for the Space and holds no chat, so the pauser takes the chat at once.
      await pauser.query("SET LOCAL lock_timeout = '2s'");
      await pauser.query('SELECT "id" FROM "threads" WHERE "id" = $1 FOR UPDATE', [ada.threadId]);
      await pauser.query("COMMIT");
      expect(await opening).toMatchObject({ code: "batch", events: [1n] });
    } finally {
      await pauser.query("ROLLBACK").catch(() => undefined);
      pauser.release();
    }
  });

  it("keeps the Space's work lock until its transaction ends, so a pause waits for the batch being written", async () => {
    const ada = await member("written");
    const { id: goalId } = await addGoal(ada, "written");
    await addSource(goalId);
    await stored(goalId, [{ seq: 1n, sourceId: "feed" }]);
    const written = deferred<number>();
    const release = deferred<void>();
    const writing = track(
      runAsSystem(reason, () =>
        prisma.$transaction(
          async (tx) => {
            expect(await openBatchIn(tx, goalId, "1")).toMatchObject({
              code: "batch",
              events: [1n],
            });
            written.resolve(await backendOf(tx));
            await release.promise;
          },
          { maxWait: 10_000, timeout: 20_000 },
        ),
      ),
    );
    // The batch is written, and the transaction that wrote it is still open.
    const pid = await heldBy(written.promise, writing);
    const pausing = track(runAsSystem(reason, () => setSpacePaused(prisma, space, true)));
    try {
      await waitForBlockedOn(pid, "the pause");
    } finally {
      release.resolve();
    }
    await writing;
    expect(await pausing).toBe(true);
    expect((await stateOf(ada, goalId)).runs).toHaveLength(1);
    await system.space.update({ where: { id: space }, data: { pausedAt: null } });
  });

  it("waits for the goal's member to finish leaving, and then opens nothing", async () => {
    const ada = await member("leaving");
    const { id: goalId } = await addGoal(ada, "leaving");
    await addSource(goalId);
    await stored(goalId, [{ seq: 1n, sourceId: "feed" }]);
    const leaver = await barrierClient("the goal's member");
    try {
      await leaver.query("BEGIN");
      await leaver.query('DELETE FROM "space_members" WHERE "id" = $1', [ada.membershipId]);
      const { rows: own } = await leaver.query<{ pid: number }>("SELECT pg_backend_pid() AS pid");
      const opening = track(open(goalId));
      await waitForBlockedOn(own[0]!.pid, "the batch");
      await leaver.query("COMMIT");
      expect(await opening).toEqual({ code: "noWork", reason: "unauthorized" });
    } finally {
      await leaver.query("ROLLBACK").catch(() => undefined);
      leaver.release();
    }
    expect(await stateOf(ada, goalId)).toMatchObject({
      batches: [],
      runs: [],
      tasks: [],
      inbox: [{ seq: 1n, state: "ready", batchId: null }],
      goal: { phase: "idle" },
    });
  });

  it("opens nothing for a goal that lost its chat or bot, or got another one, while the call waited for its row", async () => {
    const otherBot = await system.bot.create({
      data: { spaceId: space, userId: founderId, name: "Other", color: "red" },
      select: { id: true },
    });
    const changes: Array<[string, (who: Owner) => Promise<Prisma.GoalUncheckedUpdateInput>]> = [
      ["chat", async () => ({ threadId: null })],
      ["bot", async () => ({ botId: null })],
      [
        "another bot's chat",
        async (who) => ({
          botId: otherBot.id,
          threadId: (
            await system.thread.create({
              data: {
                spaceId: space,
                userId: who.userId,
                memberBotId: otherBot.id,
                memberUserId: who.userId,
              },
              select: { id: true },
            })
          ).id,
        }),
      ],
    ];
    for (const [index, [name, changeOf]] of changes.entries()) {
      const who = await member(`moved-${index}`);
      const { id: goalId } = await addGoal(who, `moved-${index}`);
      await addSource(goalId);
      await stored(goalId, [{ seq: 1n, sourceId: "feed" }]);
      const change = await changeOf(who);
      const moved = deferred<number>();
      const release = deferred<void>();
      const mover = track(
        runAsSystem(reason, () =>
          prisma.$transaction(
            async (tx) => {
              await tx.$queryRaw`SELECT "id" FROM "goals" WHERE "id" = ${goalId} FOR UPDATE`;
              await tx.goal.update({ where: { id: goalId }, data: change });
              moved.resolve(await backendOf(tx));
              await release.promise;
            },
            { maxWait: 10_000, timeout: 20_000 },
          ),
        ),
      );
      // The goal row is held with its change, and the transaction that holds it is still open.
      const pid = await heldBy(moved.promise, mover);
      const opening = track(open(goalId));
      try {
        await waitForBlockedOn(pid, "the batch");
      } finally {
        release.resolve();
      }
      await mover;
      // An answer, not a failed call: no Task is tried for the goal as it is now.
      const settled = await opening.then(
        (value) => ({ value }),
        (error: unknown) => ({ error }),
      );
      expect(settled, name).toEqual({ value: { code: "noWork", reason: "unauthorized" } });
      expect(await stateOf(who, goalId), name).toMatchObject({
        batches: [],
        runs: [],
        tasks: [],
        inbox: [{ seq: 1n, state: "ready", batchId: null }],
        goal: { phase: "idle" },
      });
    }
  });
});
