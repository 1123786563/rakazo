import { createHash, randomUUID } from "node:crypto";
import type { JobPublisher } from "@rakazo/adapter-kit";
import { goalJobKey, RetryJobLaterError } from "@rakazo/adapter-kit";
import { ClientError, deliveryKey } from "@rakazo/core";
import { goalActionRequestDigest } from "@rakazo/core/node/goal-action-key";
import { deferred } from "@rakazo/core/test-async";
import type { ClosedBatch, DeliveryRow, FinalizeRunInput } from "@rakazo/db";
import {
  asSystem,
  createDb,
  deliveryWorkId,
  finalizeRun,
  goalChangesTopic,
  runAsSystem,
  runAsTenant,
} from "@rakazo/db";
import { unwrapJobPayload } from "@rakazo/logging";
import { Pool } from "pg";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { MessagingOutboundQueue } from "../messaging/messaging-outbound-queue.js";
import type { ExecutorDeps } from "../runs/executor/executor-deps.js";
import { startAttempt } from "../runs/lifecycle/run-attempt.js";
import { claimRun } from "../runs/lifecycle/run-lifecycle.js";
import { GraphileJobPublisher } from "../runs/wakeups/wakeup.js";
import { offlineGoalMessaging } from "./delivery.fixture.js";
import type { PageEvent, PageProtection, VerifiedPage } from "./fanout.js";
import type { DeliveryIntent, DeliveryRequest, FinishAfterCommit } from "./handoff.js";
import { createHandoff } from "./handoff.js";
import { createPageIngest } from "./ingest.js";
import { createStartDelivery, startGoalDeliveriesAfterFinalize } from "./send.js";

const databaseUrl = process.env.DATABASE_URL;
const describePostgres =
  process.env.VERIFY_DATABASE &&
  databaseUrl &&
  process.env.DATABASE_MIGRATION_URL &&
  databaseUrl !== process.env.DATABASE_MIGRATION_URL
    ? describe
    : describe.skip;

type Jobs = Pick<JobPublisher, "enqueue" | "enqueueIn" | "cancelIn">;
type JobRow = { identifier: string; payload: unknown; runAt: Date };
type Owner = { userId: string; membershipId: string; threadId: string };
const RECEIVED_AT = "2026-01-15T09:00:00.000Z";
const CLOCK_START = new Date(RECEIVED_AT);
const DUE_AT = new Date("2026-01-15T09:05:30.000Z");
const PROTECTION: PageProtection = { stage: "attempt", timeoutSeconds: 300, marginSeconds: 30 };

/** A versioned event of a source, keyed and hashed by its version. */
const eventOf = (sourceVersion: string): PageEvent => ({
  eventKey: sourceVersion === "9" ? "e3" : "e1",
  kind: "change",
  receivedAt: RECEIVED_AT,
  payloadRef: `sha256:h${sourceVersion}`,
  payloadHash: `h${sourceVersion}`,
  stream: { mode: "delta", sourceVersion },
});
const pageOf = (sourceId: string, ...events: PageEvent[]): VerifiedPage => ({ sourceId, events });

describePostgres("closeAndHandoffIn (PostgreSQL)", () => {
  const db = createDb(databaseUrl!, { poolMax: 2 });
  const system = asSystem(db.prisma);
  // Read back on a second pool, so the read runs on a connection that ran no call.
  const reader = createDb(databaseUrl!);
  const readSystem = asSystem(reader.prisma);
  const writerPool = new Pool({ connectionString: databaseUrl, max: 4 });
  const readerPool = new Pool({ connectionString: databaseUrl, max: 2 });
  const publisher = new GraphileJobPublisher(writerPool);
  const suffix = randomUUID();
  const organization = `goal-handoff-org-${suffix}`;
  const space = `goal-handoff-space-${suffix}`;
  const userIds: string[] = [];
  const goalIds: string[] = [];
  /** Every job key a test asked for, cancelled after the test. */
  const created = new Set<string>();
  let botId = "";
  const protectionOf = (workId: string, generation: string): JobRow => ({
    identifier: "goal.recover",
    payload: { version: 1, stage: PROTECTION.stage, workId, generation },
    runAt: DUE_AT,
  });

  /** A member of the organization with a private chat of their own, so each goal's work is apart. */
  const member = async (name: string, chat = true): Promise<Owner> => {
    const userId = `goal-handoff-${name}-${suffix}`;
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

  /** A goal with the source bound to it, as a target of the source's pages. */
  const target = async (name: string): Promise<{ owner: Owner; goalId: string }> => {
    const owner = await member(name);
    const goalId = `goal-handoff-${name}-${suffix}`;
    goalIds.push(goalId);
    const generation = 7n;
    await system.goal.create({
      data: {
        id: goalId,
        spaceId: space,
        ownerId: owner.userId,
        membershipId: owner.membershipId,
        botId,
        threadId: owner.threadId,
        creationKey: `k-${goalId}`,
        creationHash: `hash-${goalId}`,
        instructionRef: `instruction-${goalId}`,
        policyRef: `policy-${goalId}`,
        generation,
      },
    });
    const connectionId = (
      await system.connection.create({
        data: {
          spaceId: space,
          userId: owner.userId,
          connectorId: "mail",
          provider: "imap",
          displayName: "Feed",
          status: "connected",
        },
        select: { id: true },
      })
    ).id;
    const sourceId = "feed";
    await system.goalSource.create({
      data: {
        goalId,
        sourceId,
        bindingRef: connectionId,
        routineId: null,
        mode: "delta",
        epoch: 1n,
        cursorVersion: 7n,
        enabled: true,
      },
    });
    return { owner, goalId };
  };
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
      payload: unwrapJobPayload(row.payload).payload,
      runAt: new Date(row.run_at),
    }));
  };
  beforeAll(async () => {
    await system.organization.create({
      data: { id: organization, name: "Goal handoff", slug: organization, createdAt: new Date() },
    });
    await system.space.create({ data: { id: space, organizationId: organization, name: "Goals" } });
    const founder = await member("founder", false);
    botId = (
      await system.bot.create({
        data: { spaceId: space, userId: founder.userId, name: "Planner", color: "blue" },
        select: { id: true },
      })
    ).id;
  });

  afterEach(async () => {
    const keys = [...created];
    created.clear();
    for (const key of keys) await publisher.cancel(key);
    const goals = [...goalIds];
    goalIds.length = 0;
    if (goals.length > 0) await system.goal.deleteMany({ where: { id: { in: goals } } });
    await system.space.update({ where: { id: space }, data: { pausedAt: null } });
  });

  afterAll(async () => {
    try {
      await system.goal.deleteMany({ where: { spaceId: space } });
      await system.organization.deleteMany({ where: { id: organization } });
      await system.user.deleteMany({ where: { id: { in: userIds } } });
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
  const receiver = createDb(databaseUrl!);
  afterAll(async () => {
    await receiver.prisma.$disconnect();
    await receiver.pool.end();
  });
  const jobs: Jobs = {
    enqueue: async (job) => {
      if (job.replaceKey) created.add(job.replaceKey);
      await publisher.enqueue(job);
    },
    enqueueIn: async (tx, job) => {
      if (job.replaceKey) created.add(job.replaceKey);
      await publisher.enqueueIn(tx, job);
    },
    cancelIn: (tx, key) => publisher.cancelIn(tx, key),
  };
  const now = () => CLOCK_START;
  const { ingest } = createPageIngest(asSystem(receiver.prisma), jobs, PROTECTION, now);
  const late = () => ingest(pageOf("feed", eventOf("9")));
  const begin = async (name: string) => {
    const { goalId, owner } = await target(name);
    await ingest(pageOf("feed", eventOf("8")));
    const { batchId, runId } = await readSystem.goalBatch.findFirstOrThrow({
      where: { goalId, state: "open" },
    });
    if (!runId) throw new Error("Missing first run");
    const run = await system.run.update({
      where: { id: runId },
      data: {
        status: "running",
        leaseOwner: "worker",
        leaseFence: 4,
        leaseExpiresAt: new Date(Date.now() + 300000),
      },
    });
    if (!run.taskId) throw new Error("Missing first task");
    const taskId = run.taskId;
    await system.goal.update({ where: { id: goalId }, data: { phase: "running" } });
    await system.task.update({ where: { id: taskId }, data: { status: "running" } });
    const attempt = await system.attempt.create({
      data: { runId, fence: run.leaseFence, status: "running" },
    });
    return {
      goalId,
      owner,
      threadId: owner.threadId,
      batchId,
      runId,
      taskId,
      attemptId: attempt.id,
      holder: "worker",
      leaseFence: 4,
    };
  };
  type First = Awaited<ReturnType<typeof begin>>;
  const finish = async (
    first: First,
    options: {
      rollback?: boolean;
      publisher?: Jobs;
      onClosed?: (closed: ClosedBatch) => void;
    } = {},
  ) => {
    let next: string | undefined;
    const input: FinalizeRunInput = {
      spaceId: space,
      threadId: first.threadId,
      botId,
      runId: first.runId,
      taskId: first.taskId,
      attemptId: first.attemptId,
      leaseOwner: "worker",
      leaseFence: 4,
      outcome: "completed",
      blocks: [],
      goalReceipt: { stepKey: "finish", artifactRef: "result", digest: "digest" },
      onGoalClosedIn: async (tx, closed) => {
        options.onClosed?.(closed);
        next = await createHandoff(options.publisher ?? jobs, now).closeAndHandoffIn(tx, closed);
      },
      enqueueWorkspaceSave: async () => {
        if (options.rollback) throw new Error("abort finish");
      },
    };
    const committed = await runAsTenant({ spaceId: space, userId: first.owner.userId }, () =>
      finalizeRun(db.prisma, input),
    );
    return { committed, next };
  };
  const state = async ({ goalId, threadId, runId, taskId, attemptId }: First) => ({
    goal: await readSystem.goal.findUniqueOrThrow({
      where: { id: goalId },
      select: { phase: true, checkpointVersion: true, resultVersion: true, generation: true },
    }),
    batches: await readSystem.goalBatch.findMany({
      where: { goalId },
      orderBy: { state: "asc" },
      select: { batchId: true, runId: true, state: true, generation: true },
    }),
    inbox: await readSystem.goalInbox.findMany({
      where: { goalId },
      orderBy: { seq: "asc" },
      select: { eventKey: true, state: true, batchId: true, generation: true },
    }),
    checkpoints: await readSystem.goalCheckpoint.findMany({
      where: { goalId },
      select: { batchId: true, stepKey: true, version: true, progress: true },
    }),
    finishedRun: await readSystem.run.findUniqueOrThrow({
      where: { id: runId },
      select: { status: true, leaseOwner: true },
    }),
    finishedTask: await readSystem.task.findUniqueOrThrow({
      where: { id: taskId },
      select: { status: true },
    }),
    finishedAttempt: await readSystem.attempt.findUniqueOrThrow({
      where: { id: attemptId },
      select: { status: true },
    }),
    completedEvents: await readSystem.event.count({ where: { runId, type: "run.completed" } }),
    runs: await readSystem.run.count({ where: { threadId } }),
    tasks: await readSystem.task.count({ where: { threadId } }),
  });
  for (const window of ["beforeLock", "afterCommit"] as const) {
    it(`binds e3 once and protects the sole successor when it arrives ${window}`, async () => {
      const first = await begin(window);
      const firstDelivery = window === "beforeLock" ? await late() : undefined;
      if (firstDelivery) {
        expect(firstDelivery.wakeups).toEqual([]);
        expect(firstDelivery.outcomes).toMatchObject([
          { goalId: first.goalId, takeover: { kind: "open_batch", runId: first.runId } },
        ]);
        expect((await state(first)).inbox[1]).toMatchObject({
          eventKey: "e3",
          state: "ready",
          batchId: null,
        });
      }
      const { committed, next } = await finish(first);
      expect(committed).not.toBe(false);
      if (window === "afterCommit") {
        expect(next).toBeUndefined();
        expect((await state(first)).goal.phase).toBe("idle");
      }
      const delivered = firstDelivery ?? (await late());
      const saved = await state(first);
      expect(saved.inbox.filter((row) => row.state === "ready")).toEqual([]);
      expect(saved.batches).toHaveLength(2);
      const successor = saved.batches[1]!;
      const id = successor.runId;
      if (!id) throw new Error("Missing successor");
      expect(id).not.toBe(first.runId);
      if (window === "beforeLock") expect(next).toBe(id);
      expect(saved).toMatchObject({
        goal: { phase: "ready", checkpointVersion: 1n, resultVersion: 1n },
        finishedRun: { status: "completed", leaseOwner: null },
        finishedTask: { status: "completed" },
        finishedAttempt: { status: "completed" },
        completedEvents: 1,
        batches: [
          { batchId: first.batchId, state: "closed" },
          { state: "open", generation: 7n },
        ],
        inbox: [
          { eventKey: "e1", state: "applied", batchId: first.batchId },
          { eventKey: "e3", state: "attached", batchId: successor.batchId, generation: 7n },
        ],
        checkpoints: [
          {
            batchId: first.batchId,
            version: 1n,
            progress: { artifactRef: "result", digest: "digest" },
          },
        ],
        runs: 2,
        tasks: 2,
      });
      const { key } = goalJobKey({ stage: "attempt", workId: id, generation: "7" });
      expect(await jobsByKey(key)).toEqual([protectionOf(id, "7")]);
      if (window === "afterCommit") {
        expect(delivered.wakeups).toEqual([id]);
        expect(delivered.outcomes).toMatchObject([
          { takeover: { kind: "run", runId: id, backupKey: key } },
        ]);
      }
      const replay = await late();
      expect(replay.receipt).toEqual(delivered.receipt);
      expect(replay.wakeups).toEqual([]);
      expect(replay.outcomes).toMatchObject([
        { goalId: first.goalId, takeover: { kind: "open_batch", runId: id } },
      ]);
      let replayedClose = false;
      expect(
        await finish(first, {
          onClosed: () => {
            replayedClose = true;
          },
        }),
      ).toEqual({
        committed: false,
        next: undefined,
      });
      expect(replayedClose).toBe(false);
      expect(await state(first)).toEqual(saved);
      expect(await jobsByKey(key)).toEqual([protectionOf(id, "7")]);
    });
  }
  it("returns to idle without an empty task, run or batch", async () => {
    const first = await begin("empty");
    expect((await finish(first)).next).toBeUndefined();
    expect(await state(first)).toMatchObject({
      goal: { phase: "idle" },
      batches: [{ state: "closed" }],
      tasks: 1,
      runs: 1,
    });
  });
  for (const phase of ["paused", "stopped"]) {
    it(`does not hand off an old generation after the goal is ${phase}`, async () => {
      const first = await begin(phase);
      await system.goal.update({
        where: { id: first.goalId },
        data: { phase, generation: { increment: 1n } },
      });
      await late();
      await expect(finish(first)).rejects.toMatchObject({ name: "StaleCheckpointError" });
      expect(await state(first)).toMatchObject({
        goal: { phase, generation: 8n },
        inbox: [
          { state: "attached" },
          { eventKey: "e3", state: "ready", generation: 8n, batchId: null },
        ],
        checkpoints: [],
        runs: 1,
        tasks: 1,
      });
    });
  }
  it("hands off nothing from a closed batch of an earlier generation", async () => {
    const first = await begin("old-generation");
    // The batch closes in generation 7 with nothing waiting, so no successor opens.
    const receipts: ClosedBatch[] = [];
    expect(
      (await finish(first, { onClosed: (receipt) => receipts.push(receipt) })).next,
    ).toBeUndefined();
    expect(receipts).toHaveLength(1);
    const [closed] = receipts;
    // The goal then moves to generation 8 and stands idle with an event ready for it.
    await system.goal.update({
      where: { id: first.goalId },
      data: { generation: { increment: 1n } },
    });
    await readSystem.goalInbox.create({
      data: {
        goalId: first.goalId,
        seq: 2n,
        sourceId: "feed",
        epoch: 1n,
        generation: 8n,
        eventKey: "e3",
        kind: "change",
        payloadHash: "h9",
        state: "ready",
        batchId: null,
      },
    });
    const before = await state(first);
    const known = new Set(created);

    // The closing side still holds the receipt of generation 7: it may not open generation 8's
    // batch, even though the goal is idle with work ready.
    const next = await system.$transaction(
      async (tx) => {
        return createHandoff(jobs, now).closeAndHandoffIn(tx, closed!);
      },
      { timeout: 15000 },
    );
    expect(next).toBeUndefined();
    expect(await state(first)).toEqual(before);
    expect([...created].filter((key) => !known.has(key))).toEqual([]);
  });
  it("leaves the backlog alone while the Space is paused", async () => {
    const first = await begin("space");
    await system.space.update({ where: { id: space }, data: { pausedAt: new Date() } });
    await late();
    const before = await state(first);
    await expect(finish(first)).rejects.toMatchObject({ name: "IsolationError" });
    expect(await state(first)).toEqual(before);
  });
  for (const failure of ["rollback", "enqueueIn"]) {
    it(`rolls back closure, checkpoint, successor and backup on ${failure}`, async () => {
      const first = await begin(failure);
      await late();
      const before = await state(first);
      let key = "";
      const injected: Jobs = {
        ...jobs,
        enqueueIn: async (tx, job) => {
          key = job.replaceKey ?? "";
          await jobs.enqueueIn(tx, job);
          if (failure === "enqueueIn") throw new Error("backup failed");
        },
      };
      await expect(finish(first, { publisher: injected, rollback: true })).rejects.toThrow(
        failure === "enqueueIn" ? "backup failed" : "abort finish",
      );
      expect(key).not.toBe("");
      expect(await jobsByKey(key)).toEqual([]);
      expect(await state(first)).toEqual(before);
    });
  }

  const receipt = { stepKey: "result@1", artifactRef: "result", digest: "digest" };
  const inboxRequest = ({ owner }: First): DeliveryRequest => ({
    audience: { recipientKey: owner.userId, channels: ["inbox"] },
  });
  const finishDelivery = async (
    first: First,
    request?: DeliveryRequest,
    options: {
      deliver?: Parameters<typeof createHandoff>[2];
      publisher?: Jobs;
      receipt?: typeof receipt;
      beforeCommit?: () => void | Promise<void>;
    } = {},
  ): Promise<FinishAfterCommit> => {
    const goalReceipt = options.receipt ?? receipt;
    let intents: FinishAfterCommit | undefined;
    const handoff = createHandoff(options.publisher ?? jobs, now, options.deliver);
    const committed = await runAsTenant({ spaceId: space, userId: first.owner.userId }, () =>
      finalizeRun(db.prisma, {
        spaceId: space,
        threadId: first.threadId,
        botId,
        runId: first.runId,
        taskId: first.taskId,
        attemptId: first.attemptId,
        leaseOwner: first.holder,
        leaseFence: first.leaseFence,
        outcome: "completed",
        blocks: [],
        goalReceipt,
        goalDelivery: request,
        onGoalClosedIn: async (tx, closed) => {
          intents = await handoff.finishWithDeliveryIn(
            tx,
            { closed, receipt: goalReceipt },
            request,
          );
          await options.beforeCommit?.();
        },
      }),
    );
    if (!committed || !intents) {
      throw new ClientError("CONFLICT", "The run no longer owns an open batch.", "stale");
    }
    return intents;
  };
  const outboxOf = ({ goalId }: First) =>
    runAsSystem(
      "read committed delivery rows",
      () =>
        reader.prisma.$queryRaw<Array<Omit<DeliveryRow, "code" | "workId">>>`
        SELECT * FROM goal_outbox WHERE "goalId" = ${goalId} ORDER BY "deliveryKey"
      `,
    );
  const snapshot = async (first: First) => ({
    ...(await state(first)),
    revision: (
      await readSystem.goal.findUniqueOrThrow({
        where: { id: first.goalId },
        select: { revision: true },
      })
    ).revision,
    outbox: await outboxOf(first),
  });
  const savedJobs = async ({ goalId }: First) => {
    const batches = await readSystem.goalBatch.findMany({
      where: { goalId },
      select: { runId: true, generation: true },
    });
    const attemptKeys = [
      goalJobKey({ stage: "attempt", workId: goalId, generation: "7" }).key,
      ...batches.flatMap(({ runId, generation }) =>
        runId
          ? [goalJobKey({ stage: "attempt", workId: runId, generation: String(generation) }).key]
          : [],
      ),
    ];
    const { rows } = await readerPool.query<{ key: string }>(
      "SELECT key FROM graphile_worker._private_jobs WHERE key = ANY($1) OR starts_with(key, $2) ORDER BY key",
      [attemptKeys, `goal.job:["delivery","${goalId}/`],
    );
    return Promise.all(rows.map(async ({ key }) => ({ key, jobs: await jobsByKey(key) })));
  };
  const inboxIntent = ({ goalId, owner }: First, version = "1"): DeliveryIntent => {
    const key = deliveryKey(goalId, version, owner.userId, "inbox");
    return {
      code: "staged",
      generation: "7",
      channel: "inbox",
      state: "pending",
      deliveryKey: key,
      workId: deliveryWorkId(goalId, key),
    };
  };
  const deliveryProtection = (workId: string) => {
    const { key, payload } = goalJobKey({ stage: "delivery", workId, generation: "7" });
    return { key, jobs: [{ identifier: "goal.recover", payload, runAt: DUE_AT }] };
  };
  const withSignals = async <T>(
    first: First,
    check: (signals: unknown[], flushed: () => Promise<void>) => Promise<T>,
  ) => {
    const listener = await writerPool.connect();
    const topic = goalChangesTopic({ spaceId: space, memberId: first.owner.membershipId });
    const marker = `test-barrier:${topic}`;
    let reached = deferred<void>();
    const signals: unknown[] = [];
    const onNotification = ({ payload }: { payload?: string }) => {
      if (!payload) return;
      const envelope = JSON.parse(payload);
      if (envelope.topic === topic) signals.push(JSON.parse(envelope.payload));
      if (envelope.topic === marker) reached.resolve();
    };
    listener.on("notification", onNotification);
    try {
      await listener.query("LISTEN rakazo_events");
      return await check(signals, async () => {
        reached = deferred<void>();
        await readerPool.query("SELECT pg_notify('rakazo_events', $1)", [
          JSON.stringify({ topic: marker }),
        ]);
        await reached.promise;
      });
    } finally {
      listener.off("notification", onNotification);
      await listener.query("UNLISTEN rakazo_events");
      listener.release();
    }
  };
  it("signals the owner once when the active budget and the unknown count change together", async () => {
    const first = await begin("budget-change");
    const { goalId } = first;
    const startsAt = new Date(0);
    await withSignals(first, async (signals, flushed) => {
      await system.$transaction(async (tx) => {
        await tx.goalBudgetWindow.create({
          data: {
            goalId,
            startsAt,
            endsAt: new Date("2099-01-01T00:00:00Z"),
            capMicros: 10n,
            heldMicros: 1n,
            currency: "USD",
          },
        });
        await tx.goalReservation.create({
          data: {
            goalId,
            startsAt,
            callId: randomUUID(),
            payerRef: "payer",
            state: "unknown",
            priceVersion: "v1",
            upperMicros: 1n,
          },
        });
        await flushed();
        expect(signals).toEqual([]);
      });
      await flushed();
      expect(signals).toEqual([{ type: "goals" }]);
    });
  });

  it("commits the private result, delivery and backup before signalling or sending", async () => {
    const first = await begin("delivery");
    const deliver = vi.fn();
    const expected = inboxIntent(first);
    const before = await savedJobs(first);
    await withSignals(first, async (signals, flushed) => {
      const intents = await finishDelivery(first, inboxRequest(first), {
        deliver,
        beforeCommit: async () => {
          await flushed();
          expect({ sends: deliver.mock.calls.length, signals }).toEqual({ sends: 0, signals: [] });
        },
      });
      await flushed();
      expect(signals).toEqual([{ type: "goals" }]);
      expect(intents.closed.checkpointVersion).toBe(1n);
      expect(intents.wakeRun).toBeUndefined();
      expect(intents.deliveries).toEqual([expected]);
      expect(await snapshot(first)).toMatchObject({
        goal: { phase: "idle", checkpointVersion: 1n },
        revision: 2n,
        batches: [{ state: "closed" }],
        checkpoints: [
          {
            stepKey: "result@1",
            version: 1n,
            progress: { artifactRef: "result", digest: "digest" },
          },
        ],
        outbox: [
          {
            deliveryKey: expected.deliveryKey,
            generation: 7n,
            grantEpoch: 1n,
            actionId: null,
            bodyRef: "result",
            state: "pending",
            attempt: 0n,
          },
        ],
      });
      expect(await savedJobs(first)).toEqual([...before, deliveryProtection(expected.workId)]);
      expect(deliver).not.toHaveBeenCalled();
      await intents.send();
      expect(deliver).toHaveBeenCalledExactlyOnceWith([expected]);
    });
  });
  it("recovers the same delivery after disconnect without rearming its job", async () => {
    const first = await begin("delivery-replay");
    const original = await withSignals(first, async (signals, flushed) => {
      const intents = await finishDelivery(first, inboxRequest(first));
      await flushed();
      expect(signals).toEqual([{ type: "goals" }]);
      return intents;
    });
    const saved = await snapshot(first);
    const backups = await savedJobs(first);
    expect(saved.outbox).toMatchObject([{ state: "pending" }]);
    expect(saved.checkpoints).toHaveLength(1);
    expect(backups).toContainEqual(deliveryProtection(inboxIntent(first).workId));
    const deliver = vi.fn();
    const enqueueIn = vi.fn(jobs.enqueueIn);
    await withSignals(first, async (signals, flushed) => {
      await expect(
        finishDelivery(first, inboxRequest(first), {
          deliver,
          publisher: { ...jobs, enqueueIn },
        }),
      ).rejects.toMatchObject({ kind: "CONFLICT", code: "stale" });
      await flushed();
      expect(signals).toEqual([]);
    });
    expect(enqueueIn).not.toHaveBeenCalled();
    expect(deliver).not.toHaveBeenCalled();
    expect(saved.outbox).toMatchObject([{ deliveryKey: original.deliveries[0]!.deliveryKey }]);
    expect(await snapshot(first)).toEqual(saved);
    expect(await savedJobs(first)).toEqual(backups);
  });
  for (const failure of ["approval", "backup", "stale"] as const) {
    it(`leaves no finish residue or signal on ${failure} failure`, async () => {
      const first = await begin(`delivery-${failure}`);
      const request = inboxRequest(first);
      if (failure === "stale") await finishDelivery(first, request);
      const before = await snapshot(first);
      const backups = await savedJobs(first);
      const deliver = vi.fn();
      const enqueueIn = vi.fn<Jobs["enqueueIn"]>(async (tx, job) => {
        await jobs.enqueueIn(tx, job);
        throw new Error("delivery backup failed");
      });
      await withSignals(first, async (signals, flushed) => {
        const operation = finishDelivery(
          first,
          failure === "approval"
            ? { audience: { ...request.audience, channels: ["external"] } }
            : request,
          {
            deliver,
            publisher: failure === "backup" ? { ...jobs, enqueueIn } : jobs,
            receipt: failure === "stale" ? { ...receipt, digest: "different" } : receipt,
          },
        );
        if (failure === "backup") {
          await expect(operation).rejects.toThrow("delivery backup failed");
          expect(enqueueIn).toHaveBeenCalledTimes(1);
          expect(await jobsByKey(deliveryProtection(inboxIntent(first).workId).key)).toEqual([]);
        } else {
          await expect(operation).rejects.toMatchObject(
            failure === "approval"
              ? { name: "DeliveryNotApprovedError" }
              : { kind: "CONFLICT", code: "stale" },
          );
        }
        expect(await snapshot(first)).toEqual(before);
        expect(await savedJobs(first)).toEqual(backups);
        await flushed();
        expect(signals).toEqual([]);
        expect(deliver).not.toHaveBeenCalled();
      });
    });
  }
  it.each(["missing", "empty"])(
    "rolls back an explicit delivery when its handoff is %s",
    async (mode) => {
      const first = await begin(`delivery-no-cover-${mode}`);
      const before = await snapshot(first);
      const backups = await savedJobs(first);
      await withSignals(first, async (signals, flushed) => {
        const operation = runAsTenant({ spaceId: space, userId: first.owner.userId }, () =>
          finalizeRun(db.prisma, {
            spaceId: space,
            threadId: first.threadId,
            botId,
            runId: first.runId,
            taskId: first.taskId,
            attemptId: first.attemptId,
            leaseOwner: first.holder,
            leaseFence: first.leaseFence,
            outcome: "completed",
            blocks: [],
            goalReceipt: receipt,
            goalDelivery: inboxRequest(first),
            onGoalClosedIn: mode === "missing" ? undefined : async () => {},
          }),
        );
        await expect(operation).rejects.toThrow("Goal delivery requires a recovery job");
        await flushed();
        expect(signals).toEqual([]);
        expect(await snapshot(first)).toEqual(before);
        expect(await savedJobs(first)).toEqual(backups);
      });
    },
  );

  it("publishes a private result without delivery eligibility", async () => {
    const first = await begin("private-only");
    const deliver = vi.fn();
    const backups = await savedJobs(first);
    await withSignals(first, async (signals, flushed) => {
      const intents = await finishDelivery(first, undefined, { deliver });
      expect(intents.closed.checkpointVersion).toBe(1n);
      expect(intents.deliveries).toEqual([]);
      await intents.send();
      expect(deliver).not.toHaveBeenCalled();
      expect(await snapshot(first)).toMatchObject({
        goal: { phase: "idle", checkpointVersion: 1n },
        revision: 2n,
        checkpoints: [{ version: 1n }],
        outbox: [],
      });
      expect(await savedJobs(first)).toEqual(backups);
      await flushed();
      expect(signals).toEqual([{ type: "goals" }]);
    });
  });
  const approveDelivery = async (
    { goalId, batchId, runId, owner }: First,
    actionId: string,
    file?: {
      artifactId: string;
      destination: { id: string; address: string; provider: string; installationId: string | null };
    },
  ) => {
    const attachment = `${file?.artifactId ?? "result"}@1`;
    const request = {
      recipientKey: file?.destination.id ?? owner.userId,
      inputs: [attachment],
      ...(file && { audience: "owner", attachment, destination: file.destination }),
      connectionBindings: await system.goalSource.findMany({
        where: { goalId, enabled: true },
        select: { sourceId: true, bindingRef: true },
      }),
    };
    const effect = await system.externalEffect.create({
      data: {
        spaceId: space,
        runId,
        kind: "send",
        idempotencyKey: randomUUID(),
        status: "approved",
        request,
      },
    });
    await system.goalAction.create({
      data: {
        goalId,
        batchId,
        actionId,
        effectId: effect.id,
        requestHash: goalActionRequestDigest(request),
        grantEpoch: 1n,
        connectionVersion: 1n,
        expiresAt: new Date(Date.now() + 300000),
        state: "approved",
      },
    });
  };
  it("starts the original approved attachment only after a successful automatic finalize", async () => {
    const first = await begin("automatic-send");
    const { goalId, runId, owner } = first;
    const data = Buffer.from("approved result");
    const file = { name: "result.txt", mimeType: "text/plain", size: data.byteLength };
    const artifact = await system.artifact.create({
      data: {
        ...file,
        spaceId: space,
        userId: owner.userId,
        memberUserId: owner.userId,
        botId,
        runId,
        hash: createHash("sha256").update(data).digest("hex"),
        storageKey: randomUUID(),
      },
    });
    const destination = await system.messagingIdentity.create({
      data: {
        spaceId: space,
        userId: owner.userId,
        botId,
        provider: "email",
        address: `${goalId}@example.test`,
      },
      select: { id: true, provider: true, address: true, installationId: true },
    });
    await approveDelivery(first, "send-attachment", { artifactId: artifact.id, destination });
    const workId = deliveryWorkId(goalId, deliveryKey(goalId, "1", destination.id, "external"));
    const { key } = goalJobKey({ stage: "delivery", workId, generation: "7" });
    const sendToThread = vi.fn(async () => ({ handle: randomUUID() }));
    const queue = new MessagingOutboundQueue({
      prisma: db.prisma,
      jobs: publisher,
      goalDeliverySpaceId: space,
      artifacts: { get: async () => data },
      events: { sendUserMessage: vi.fn(), notify: vi.fn() },
      messaging: offlineGoalMessaging(sendToThread, `dm-${goalId}`),
    });
    const start = createStartDelivery(db.prisma, publisher, space, queue);
    const committed: string[] = [];
    const finalize = startGoalDeliveriesAfterFinalize(
      (input) => finalizeRun(db.prisma, input),
      async (id, gen) => {
        if ((await jobsByKey(key)).length === 1) committed.push(id);
        await start(id, gen);
      },
    );
    const input: FinalizeRunInput = {
      spaceId: space,
      threadId: first.threadId,
      botId,
      runId,
      taskId: first.taskId,
      attemptId: first.attemptId,
      leaseOwner: first.holder,
      leaseFence: first.leaseFence,
      outcome: "completed",
      blocks: [{ kind: "file", artifactId: artifact.id, ...file }],
      async onGoalClosedIn(tx, closed) {
        await createHandoff(publisher).closeAndHandoffIn(tx, closed);
      },
    };
    const finish = (input: FinalizeRunInput) =>
      runAsTenant({ spaceId: space, userId: owner.userId }, () => finalize(input));
    await expect(
      finish({
        ...input,
        async enqueueWorkspaceSave() {
          throw new Error("rollback");
        },
      }),
    ).rejects.toThrow("rollback");
    expect(committed).toEqual([]);
    expect(sendToThread).not.toHaveBeenCalled();
    expect(await outboxOf(first)).toEqual([]);
    expect(await finish(input)).toBeTruthy();
    expect(await finish(input)).toBeFalsy();
    expect(committed).toEqual([workId]);
    expect(sendToThread).toHaveBeenCalledTimes(1);
    const outbox = await outboxOf(first);
    expect(outbox.find((row) => row.channel === "external")).toMatchObject({
      state: "accepted",
      attempt: 1n,
    });
    expect(outbox.find((row) => row.channel === "inbox")).toMatchObject({
      recipientKey: owner.userId,
      bodyRef: artifact.id,
      attempt: 0n,
      receiptRef: null,
    });
    expect(await jobsByKey(key)).toEqual([]);
    const inbox = inboxIntent(first);
    const archiveKey = deliveryProtection(inbox.workId).key;
    expect(await jobsByKey(archiveKey)).toHaveLength(1);
    await expect(start(inbox.workId, "8")).rejects.toBeInstanceOf(RetryJobLaterError);
    const other = createStartDelivery(db.prisma, publisher, randomUUID(), queue);
    await expect(other(inbox.workId, inbox.generation)).rejects.toBeInstanceOf(RetryJobLaterError);
    expect(await jobsByKey(archiveKey)).toHaveLength(1);
    await start(inbox.workId, inbox.generation);
    expect(await jobsByKey(archiveKey)).toHaveLength(0);
    expect(await outboxOf(first)).toEqual(outbox);
    expect(sendToThread).toHaveBeenCalledTimes(1);
  });

  it("names the approved action only on the external delivery", async () => {
    const first = await begin("approved-delivery");
    const { goalId } = first;
    const actionId = "approved-send";
    await approveDelivery(first, actionId);
    const request = {
      audience: { recipientKey: first.owner.userId, channels: ["inbox", "external"] },
      action: { actionId },
    };
    const intents = await finishDelivery(first, request);
    const externalKey = deliveryKey(goalId, "1", first.owner.userId, "external");
    const external = {
      ...inboxIntent(first),
      channel: "external",
      deliveryKey: externalKey,
      workId: deliveryWorkId(goalId, externalKey),
    };
    expect(intents.deliveries).toEqual([inboxIntent(first), external]);
    expect(await outboxOf(first)).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ channel: "inbox", actionId: null, bodyRef: "result" }),
        expect.objectContaining({ channel: "external", actionId, bodyRef: "result" }),
      ]),
    );
    expect(await savedJobs(first)).toEqual(
      expect.arrayContaining(intents.deliveries.map(({ workId }) => deliveryProtection(workId))),
    );
    await expect(finishDelivery(first, request)).rejects.toMatchObject({ code: "stale" });
    expect(await outboxOf(first)).toHaveLength(2);
  });
  const successorReceipt = {
    stepKey: "result@2",
    artifactRef: "result-next",
    digest: "digest-next",
  };
  const finishSuccessor = async (first: First, batchId: string, runId: string) => {
    const run = await system.run.findUniqueOrThrow({ where: { id: runId } });
    const deps = { prisma: system, jobs } as ExecutorDeps;
    const claim = await claimRun(deps, run, first.holder, { batchId, generation: "7" });
    if (!claim) throw new Error("Successor not claimed");
    const attempt = await startAttempt(system, runId, {
      workerId: first.holder,
      fence: claim.fence,
    });
    if (!attempt) throw new Error("Successor attempt not registered");
    return finishDelivery(
      {
        ...first,
        batchId,
        runId,
        taskId: run.taskId,
        attemptId: attempt.id,
        leaseFence: claim.fence,
      },
      inboxRequest(first),
      { receipt: successorReceipt },
    );
  };
  it("hands off late input alongside delivery and stages the successor's second result", async () => {
    const first = await begin("delivery-successor");
    await late();
    const next = await withSignals(first, async (signals, flushed) => {
      const intents = await finishDelivery(first, inboxRequest(first));
      expect(intents.deliveries).toEqual([inboxIntent(first)]);
      expect(intents.wakeRun).toBeDefined();
      await flushed();
      expect(signals).toEqual([{ type: "goals" }]);
      return intents.wakeRun;
    });
    const successor = await readSystem.goalBatch.findFirstOrThrow({
      where: { goalId: first.goalId, state: "open" },
    });
    const runId = successor.runId;
    if (!runId) throw new Error("Missing successor");
    expect(next).toBe(runId);
    expect(await outboxOf(first)).toMatchObject([{ state: "pending" }]);
    expect(await savedJobs(first)).toEqual(
      expect.arrayContaining([
        deliveryProtection(inboxIntent(first).workId),
        {
          key: goalJobKey({ stage: "attempt", workId: runId, generation: "7" }).key,
          jobs: [protectionOf(runId, "7")],
        },
      ]),
    );
    const second = await finishSuccessor(first, successor.batchId, runId);
    expect(second.closed.checkpointVersion).toBe(2n);
    expect(second.deliveries).toEqual([inboxIntent(first, "2")]);
    expect(await snapshot(first)).toMatchObject({
      goal: { phase: "idle", checkpointVersion: 2n },
      revision: 3n,
    });
    expect(await outboxOf(first)).toHaveLength(2);
    expect(await savedJobs(first)).toContainEqual(
      deliveryProtection(inboxIntent(first, "2").workId),
    );
  });
  it("refuses a replay that would stage a new delivery", async () => {
    const first = await begin("replay-new-channel");
    await finishDelivery(first, inboxRequest(first));
    const actionId = "replay-approved-send";
    await approveDelivery(first, actionId);
    const before = await snapshot(first);
    const backups = await savedJobs(first);
    expect(before.outbox).toHaveLength(1);
    expect(
      backups.filter(({ key }) => key === deliveryProtection(inboxIntent(first).workId).key),
    ).toHaveLength(1);
    await expect(
      finishDelivery(first, {
        audience: { recipientKey: first.owner.userId, channels: ["inbox", "external"] },
        action: { actionId },
      }),
    ).rejects.toMatchObject({ kind: "CONFLICT", code: "stale" });
    expect(await snapshot(first)).toEqual(before);
    expect(await savedJobs(first)).toEqual(backups);
    const privateOnly = await begin("replay-private-only");
    await finishDelivery(privateOnly);
    const privateBefore = await snapshot(privateOnly);
    const privateBackups = await savedJobs(privateOnly);
    await expect(finishDelivery(privateOnly, inboxRequest(privateOnly))).rejects.toMatchObject({
      kind: "CONFLICT",
      code: "stale",
    });
    expect(await outboxOf(privateOnly)).toEqual([]);
    expect(await snapshot(privateOnly)).toEqual(privateBefore);
    expect(await savedJobs(privateOnly)).toEqual(privateBackups);
  });

  it("stages a finish after intermediate checkpoints advanced the version beyond revision", async () => {
    const first = await begin("delivery-ahead-of-revision");
    const { goalId, batchId } = first;
    await system.goalCheckpoint.createMany({
      data: [1n, 2n].map((version) => ({
        goalId,
        batchId,
        version,
        generation: 7n,
        stepKey: `step-${version}`,
        progress: { artifactRef: `intermediate-${version}` },
      })),
    });
    await system.goal.update({ where: { id: goalId }, data: { checkpointVersion: 2n } });
    const expected = inboxIntent(first);
    await withSignals(first, async (signals, flushed) => {
      const intents = await finishDelivery(first, inboxRequest(first));
      expect(intents.closed.checkpointVersion).toBe(3n);
      expect(intents.closed.resultVersion).toBe(1n);
      expect(intents.deliveries).toEqual([expected]);
      expect(await snapshot(first)).toMatchObject({
        revision: 2n,
        outbox: [{ deliveryKey: expected.deliveryKey, state: "pending" }],
      });
      expect(await savedJobs(first)).toContainEqual(deliveryProtection(expected.workId));
      await flushed();
      expect(signals).toEqual([{ type: "goals" }]);
    });
  });

  it("rolls back delivery and handoff when the successor's attempt backup fails", async () => {
    const first = await begin("delivery-successor-rollback");
    await late();
    const before = await snapshot(first);
    const backups = await savedJobs(first);
    const deliver = vi.fn();
    const enqueueIn = vi.fn<Jobs["enqueueIn"]>(async (tx, job) => {
      if (enqueueIn.mock.calls.length === 2) throw new Error("successor attempt backup failed");
      await jobs.enqueueIn(tx, job);
    });
    await withSignals(first, async (signals, flushed) => {
      await expect(
        finishDelivery(first, inboxRequest(first), { deliver, publisher: { ...jobs, enqueueIn } }),
      ).rejects.toThrow("successor attempt backup failed");
      expect(enqueueIn).toHaveBeenCalledTimes(2);
      const after = await snapshot(first);
      expect(after).toEqual(before);
      expect(after).toMatchObject({
        revision: 1n,
        batches: [{ state: "open" }],
        checkpoints: [],
        outbox: [],
      });
      expect(await savedJobs(first)).toEqual(backups);
      await flushed();
      expect(signals).toEqual([]);
      expect(deliver).not.toHaveBeenCalled();
    });
  });
});
