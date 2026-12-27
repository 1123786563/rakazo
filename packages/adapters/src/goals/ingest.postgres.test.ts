import { randomUUID } from "node:crypto";
import type { JobPublisher } from "@rakazo/adapter-kit";
import { goalJobKey, runJobKey } from "@rakazo/adapter-kit";
import { asSystem, createDb, runAsSystem } from "@rakazo/db";
import { unwrapJobPayload } from "@rakazo/logging";
import { Pool } from "pg";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { GraphileJobPublisher } from "../runs/wakeups/wakeup.js";
import type { PageEvent, PageProtection, VerifiedPage } from "./fanout.js";
import { PageConflictError, PageUnboundError } from "./fanout.js";
import type {
  IngestResult,
  PageReceipt,
  ReceiptEvent,
  Takeover,
  TargetOutcome,
  TargetReceipt,
} from "./ingest.js";
import { createPageIngest } from "./ingest.js";

const databaseUrl = process.env.DATABASE_URL;
const describePostgres = process.env.VERIFY_DATABASE && databaseUrl ? describe : describe.skip;

type Jobs = Pick<JobPublisher, "enqueue" | "enqueueIn" | "cancelIn">;
type JobRow = { identifier: string; payload: unknown; runAt: Date };
type Owner = { userId: string; membershipId: string; threadId: string };
type SourceSetup = {
  sourceId?: string;
  mode?: "append" | "snapshot" | "delta";
  epoch?: bigint;
  cursorVersion?: bigint;
  enabled?: boolean;
  generation?: bigint;
  phase?: string;
};
type Target = { owner: Owner; goalId: string; generation: string; sourceId: string };
type EnqueueRecord = {
  name: string;
  runId: string | null;
  key: string | null;
  at: Date;
  probed: string[] | null;
  probeError: string | null;
};
type EnqueueInRecord = { name: string; key: string | null; workId: string | null };
type Recorder = { jobs: Jobs; enqueues: EnqueueRecord[]; enqueuedIn: EnqueueInRecord[] };
type RecordOptions = {
  probeGoals?: readonly string[];
  failEnqueue?: boolean;
  failEnqueueInAt?: number;
};

const RECEIVED_AT = "2026-01-15T09:00:00.000Z";
const CLOCK_START = new Date("2026-01-15T09:00:00.000Z");
const DUE_AT = new Date("2026-01-15T09:05:30.000Z");
const PROTECTION: PageProtection = { stage: "attempt", timeoutSeconds: 300, marginSeconds: 30 };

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

describePostgres("createPageIngest (PostgreSQL)", () => {
  // Enough connections for the ingest transaction, a held barrier, a probe and a monitor.
  const db = createDb(databaseUrl!, { poolMax: 10 });
  const system = asSystem(db.prisma);
  // Read back on a second pool, so the read runs on a connection that ran no call.
  const reader = createDb(databaseUrl!);
  const readSystem = asSystem(reader.prisma);
  const writerPool = new Pool({ connectionString: databaseUrl, max: 4 });
  const readerPool = new Pool({ connectionString: databaseUrl, max: 2 });
  const publisher = new GraphileJobPublisher(writerPool);
  const suffix = randomUUID();
  const organization = `goal-ingest-org-${suffix}`;
  const space = `goal-ingest-space-${suffix}`;
  const userIds: string[] = [];
  const goalIds: string[] = [];
  /** Every job key a test asked for, cancelled after the test. */
  const created = new Set<string>();
  let botId = "";
  let connectionId = "";
  let clock = CLOCK_START;

  const pageBackupKey = (goalId: string, generation: string) =>
    goalJobKey({ stage: PROTECTION.stage, workId: goalId, generation }).key;
  const runBackupKey = (runId: string, generation: string) =>
    goalJobKey({ stage: PROTECTION.stage, workId: runId, generation }).key;
  const runContinueKey = (runId: string) => runJobKey(runId);
  const protectionOf = (workId: string, generation: string, runAt = DUE_AT): JobRow => ({
    identifier: "goal.recover",
    payload: { version: 1, stage: PROTECTION.stage, workId, generation },
    runAt,
  });

  /** A member of the organization with a private chat of their own, so each goal's work is apart. */
  const member = async (name: string, chat = true): Promise<Owner> => {
    const userId = `goal-ingest-${name}-${suffix}`;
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
  const target = async (name: string, setup: SourceSetup = {}): Promise<Target> => {
    const owner = await member(name);
    const goalId = `goal-ingest-${name}-${suffix}`;
    goalIds.push(goalId);
    const generation = setup.generation ?? 1n;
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
        ...(setup.phase ? { phase: setup.phase } : {}),
      },
    });
    const sourceId = setup.sourceId ?? "feed";
    await system.goalSource.create({
      data: {
        goalId,
        sourceId,
        bindingRef: connectionId,
        routineId: null,
        mode: setup.mode ?? "delta",
        epoch: setup.epoch ?? 1n,
        cursorVersion: setup.cursorVersion ?? 7n,
        enabled: setup.enabled ?? true,
      },
    });
    const generationText = generation.toString();
    created.add(pageBackupKey(goalId, generationText));
    return { owner, goalId, generation: generationText, sourceId };
  };

  /**
   * A counting wrapper around the real publisher. It records every `run.continue` enqueue with
   * its time, probes the named goal rows from the reader pool when `enqueue` is called (proving
   * the transaction committed and holds no lock), and can fail one transactional write or the
   * wake to simulate a rollback or a lost response.
   */
  const recordJobs = (options: RecordOptions = {}): Recorder => {
    const enqueues: EnqueueRecord[] = [];
    const enqueuedIn: EnqueueInRecord[] = [];
    let enqueueInCalls = 0;
    const note = (key: string | null | undefined) => {
      if (key) created.add(key);
    };
    const jobs: Jobs = {
      enqueue: async (job) => {
        note(job.replaceKey);
        const at = new Date();
        const payload = job.payload as unknown as { runId?: unknown };
        const runId =
          job.name === "run.continue" && typeof payload.runId === "string" ? payload.runId : null;
        let probed: string[] | null = null;
        let probeError: string | null = null;
        if (options.probeGoals && runId !== null) {
          try {
            const rows = await readSystem.$queryRaw<Array<{ id: string }>>`
              SELECT "id" FROM "goals"
              WHERE "id" = ANY(${[...options.probeGoals]}::text[])
              FOR UPDATE NOWAIT
            `;
            probed = rows.map((row) => row.id).sort();
          } catch (error) {
            probeError = error instanceof Error ? error.message : String(error);
            enqueues.push({
              name: job.name,
              runId,
              key: job.replaceKey ?? null,
              at,
              probed,
              probeError,
            });
            throw error;
          }
        }
        enqueues.push({
          name: job.name,
          runId,
          key: job.replaceKey ?? null,
          at,
          probed,
          probeError,
        });
        if (options.failEnqueue) throw new Error("the wake response was lost");
        await publisher.enqueue(job);
      },
      enqueueIn: async (tx, job) => {
        note(job.replaceKey);
        enqueueInCalls += 1;
        const payload = job.payload as unknown as { workId?: unknown };
        const workId = typeof payload.workId === "string" ? payload.workId : null;
        enqueuedIn.push({ name: job.name, key: job.replaceKey ?? null, workId });
        if (options.failEnqueueInAt === enqueueInCalls) {
          throw new Error("Interrupted inside the transaction");
        }
        await publisher.enqueueIn(tx, job);
      },
      cancelIn: (tx, key) => publisher.cancelIn(tx, key),
    };
    return { jobs, enqueues, enqueuedIn };
  };

  const ingestAt = (jobs: Jobs) => createPageIngest(system, jobs, PROTECTION, () => clock);

  const inboxOf = (goalId: string) =>
    readSystem.goalInbox.findMany({
      where: { goalId },
      orderBy: { seq: "asc" },
      select: {
        seq: true,
        eventKey: true,
        sourceVersion: true,
        payloadHash: true,
        state: true,
        batchId: true,
      },
    });
  const cursorOf = (goalId: string, sourceId = "feed") =>
    readSystem.goalSource
      .findUniqueOrThrow({
        where: { goalId_sourceId: { goalId, sourceId } },
        select: { cursorVersion: true },
      })
      .then((row) => row.cursorVersion);
  const goalOf = (goalId: string) =>
    readSystem.goal.findUniqueOrThrow({
      where: { id: goalId },
      select: { phase: true, nextSeq: true, generation: true },
    });
  const batchesOf = (goalId: string) =>
    readSystem.goalBatch.findMany({ where: { goalId }, orderBy: { batchId: "asc" } });
  const openBatchOf = async (goalId: string) => {
    const open = await readSystem.goalBatch.findMany({
      where: { goalId, state: "open" },
      orderBy: { batchId: "asc" },
    });
    expect(open).toHaveLength(1);
    const batch = open[0]!;
    if (!batch.runId) throw new Error("an open batch names its run");
    return { ...batch, runId: batch.runId };
  };
  const tasksOf = (threadId: string) =>
    readSystem.task.findMany({
      where: { threadId },
      orderBy: { id: "asc" },
      select: {
        id: true,
        prompt: true,
        status: true,
        spaceId: true,
        botId: true,
        threadId: true,
        userId: true,
      },
    });
  const runsOf = (threadId: string) =>
    readSystem.run.findMany({
      where: { threadId },
      orderBy: { id: "asc" },
      select: {
        id: true,
        taskId: true,
        status: true,
        trigger: true,
        spaceId: true,
        botId: true,
        threadId: true,
        userId: true,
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
      payload: unwrapJobPayload(row.payload).payload,
      runAt: new Date(row.run_at),
    }));
  };
  const queueCounts = async () => {
    const result = await readerPool.query<{ total: string; run_continue: string }>(
      `select count(*)::text as total,
              count(*) filter (where t.identifier = 'run.continue')::text as run_continue
       from graphile_worker._private_jobs j
       join graphile_worker._private_tasks t on t.id = j.task_id`,
    );
    const row = result.rows[0]!;
    return { total: Number(row.total), runContinue: Number(row.run_continue) };
  };
  const expectOneRunContinue = async (runId: string) => {
    const rows = await jobsByKey(runContinueKey(runId));
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ identifier: "run.continue", payload: { runId } });
  };

  // A raw client whose session keeps the system settings, so it can lock protected rows.
  const barrierClient = (what: string) =>
    runAsSystem(`goal ingest test barrier: ${what}`, () => db.pool.connect());

  // Keeps a rejection from going unhandled while the test waits on a barrier.
  const track = <T>(work: Promise<T>) => {
    let settled = false;
    let failure: unknown;
    work.then(
      () => {
        settled = true;
      },
      (error: unknown) => {
        settled = true;
        failure = error;
      },
    );
    return { promise: work, settled: () => settled, failure: () => failure };
  };

  // Waits until PostgreSQL itself shows a session waiting for a lock `holder` holds, and fails
  // early when the call settled without ever waiting.
  const waitForBlockedOn = async (
    holder: number,
    what: string,
    pending: ReturnType<typeof track>,
  ) => {
    const monitor = await db.pool.connect();
    try {
      await vi.waitFor(
        async () => {
          if (pending.settled()) {
            throw pending.failure() ?? new Error(`the call finished without waiting for ${what}`);
          }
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
    await system.organization.create({
      data: { id: organization, name: "Goal ingest", slug: organization, createdAt: new Date() },
    });
    await system.space.create({ data: { id: space, organizationId: organization, name: "Goals" } });
    const founder = await member("founder", false);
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

  afterEach(async () => {
    clock = CLOCK_START;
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

  const receiptOf = (result: IngestResult): PageReceipt => result.receipt;

  const startedOutcome = (goalId: string, takeover: Takeover): TargetOutcome => ({
    goalId,
    disposition: "started",
    takeover,
  });

  const stored = (
    goalId: string,
    events: [eventKey: string, seq: bigint][],
    epoch = "1",
  ): TargetReceipt => ({
    goalId,
    epoch,
    events: events.map(([eventKey, seq]): ReceiptEvent => ({ eventKey, seq })),
  });

  it("stores a received page, opens one batch and wakes its run once with no backup consumer", async () => {
    const g = await target("one");
    const recorder = recordJobs({ probeGoals: [g.goalId] });
    const result = await ingestAt(recorder.jobs).ingest(pageOf("feed", eventOf("8")));
    const batch = await openBatchOf(g.goalId);
    const pageKey = pageBackupKey(g.goalId, g.generation);
    const runKey = runBackupKey(batch.runId, g.generation);

    expect(result).toEqual({
      receipt: {
        sourceId: "feed",
        targets: [stored(g.goalId, [["k8", 1n]])],
      },
      committed: 8n,
      outcomes: [startedOutcome(g.goalId, { kind: "run", runId: batch.runId, backupKey: runKey })],
      wakeups: [batch.runId],
    });

    // Another connection reads what committed: one receipt bound to the batch, the cursor at 8,
    // one Task, one queued Run and the goal ready for it.
    expect(await inboxOf(g.goalId)).toEqual([
      {
        seq: 1n,
        eventKey: "k8",
        sourceVersion: 8n,
        payloadHash: "h8",
        state: "attached",
        batchId: batch.runId,
      },
    ]);
    expect(await cursorOf(g.goalId)).toBe(8n);
    expect(await batchesOf(g.goalId)).toMatchObject([
      {
        goalId: g.goalId,
        batchId: batch.runId,
        runId: batch.runId,
        generation: 1n,
        state: "open",
      },
    ]);
    expect(await batchesOf(g.goalId)).toHaveLength(1);
    const tasks = await tasksOf(g.owner.threadId);
    expect(tasks).toHaveLength(1);
    expect(tasks[0]).toMatchObject({
      prompt: `goal:${g.goalId}`,
      status: "queued",
      spaceId: space,
      botId,
      threadId: g.owner.threadId,
      userId: g.owner.userId,
    });
    const runs = await runsOf(g.owner.threadId);
    expect(runs).toHaveLength(1);
    expect(runs[0]).toMatchObject({
      id: batch.runId,
      taskId: tasks[0]!.id,
      status: "queued",
      trigger: "goal",
      spaceId: space,
      botId,
      threadId: g.owner.threadId,
      userId: g.owner.userId,
    });
    expect(await goalOf(g.goalId)).toEqual({ phase: "ready", nextSeq: 2n, generation: 1n });

    // Both backups are queued: the page's takeover of the goal and the attempt's of the run.
    expect(await jobsByKey(pageKey)).toEqual([protectionOf(g.goalId, g.generation)]);
    expect(await jobsByKey(runKey)).toEqual([protectionOf(batch.runId, g.generation)]);
    await expectOneRunContinue(batch.runId);

    expect(recorder.enqueuedIn).toEqual([
      { name: "goal.recover", key: pageKey, workId: g.goalId },
      { name: "goal.recover", key: runKey, workId: batch.runId },
    ]);
    expect(recorder.enqueues).toHaveLength(1);
    expect(recorder.enqueues[0]).toMatchObject({
      name: "run.continue",
      runId: batch.runId,
      key: runContinueKey(batch.runId),
      probed: [g.goalId],
      probeError: null,
    });
    expect(recorder.enqueues[0]!.at).toBeInstanceOf(Date);
  });

  it("replays the same page as an open batch without a second batch or wake", async () => {
    const g = await target("redeliver");
    const first = recordJobs();
    const started = await ingestAt(first.jobs).ingest(pageOf("feed", eventOf("8")));
    const batch = await openBatchOf(g.goalId);
    const pageKey = pageBackupKey(g.goalId, g.generation);
    const runKey = runBackupKey(batch.runId, g.generation);
    expect(started.wakeups).toEqual([batch.runId]);
    const afterFirst = await queueCounts();

    // The clock moves on; a replay stores nothing and does not reset the backups.
    clock = new Date("2026-01-15T09:30:00.000Z");
    const replay = recordJobs();
    const second = await ingestAt(replay.jobs).ingest(pageOf("feed", eventOf("8")));

    expect(second).toEqual({
      receipt: {
        sourceId: "feed",
        targets: [stored(g.goalId, [["k8", 1n]])],
      },
      committed: 8n,
      outcomes: [
        {
          goalId: g.goalId,
          disposition: "batch_open",
          takeover: { kind: "open_batch", runId: batch.runId },
        },
      ],
      wakeups: [],
    });
    expect(second.committed).toBe(started.committed);
    expect(second.receipt).toEqual(started.receipt);
    expect(replay.enqueues).toEqual([]);
    expect(replay.enqueuedIn).toEqual([]);
    expect(await queueCounts()).toEqual(afterFirst);
    expect(await batchesOf(g.goalId)).toHaveLength(1);
    expect(await openBatchOf(g.goalId)).toMatchObject({ runId: batch.runId });
    expect(await tasksOf(g.owner.threadId)).toHaveLength(1);
    expect(await runsOf(g.owner.threadId)).toHaveLength(1);
    expect(await inboxOf(g.goalId)).toEqual([
      {
        seq: 1n,
        eventKey: "k8",
        sourceVersion: 8n,
        payloadHash: "h8",
        state: "attached",
        batchId: batch.runId,
      },
    ]);
    expect(await cursorOf(g.goalId)).toBe(8n);
    expect(await jobsByKey(pageKey)).toEqual([protectionOf(g.goalId, g.generation)]);
    expect(await jobsByKey(runKey)).toEqual([protectionOf(batch.runId, g.generation)]);
    await expectOneRunContinue(batch.runId);
  });

  it("passes over a target whose binding does not match the page, opening no batch for it", async () => {
    const kept = await target("mix-kept");
    const passed = await target("mix-passed", { mode: "append" });
    const recorder = recordJobs();
    const result = await ingestAt(recorder.jobs).ingest(pageOf("feed", eventOf("8")));
    const batch = await openBatchOf(kept.goalId);

    expect(result).toEqual({
      receipt: {
        sourceId: "feed",
        targets: [stored(kept.goalId, [["k8", 1n]])],
      },
      committed: 8n,
      outcomes: [
        startedOutcome(kept.goalId, {
          kind: "run",
          runId: batch.runId,
          backupKey: runBackupKey(batch.runId, kept.generation),
        }),
      ],
      wakeups: [batch.runId],
    });
    expect(await inboxOf(passed.goalId)).toEqual([]);
    expect(await cursorOf(passed.goalId)).toBe(7n);
    expect(await batchesOf(passed.goalId)).toEqual([]);
    expect(await tasksOf(passed.owner.threadId)).toHaveLength(0);
    expect(await runsOf(passed.owner.threadId)).toHaveLength(0);
  });

  it("opens a batch and wakes each of a page's two targets in goal order", async () => {
    // Created out of goal order: a match that only follows storage order fails.
    const b = await target("pair-b");
    const a = await target("pair-a");
    expect(a.goalId < b.goalId).toBe(true);
    const recorder = recordJobs({ probeGoals: [a.goalId, b.goalId] });
    const result = await ingestAt(recorder.jobs).ingest(pageOf("feed", eventOf("8")));
    const batchA = await openBatchOf(a.goalId);
    const batchB = await openBatchOf(b.goalId);

    expect(result).toEqual({
      receipt: {
        sourceId: "feed",
        targets: [stored(a.goalId, [["k8", 1n]]), stored(b.goalId, [["k8", 1n]])],
      },
      committed: 8n,
      outcomes: [
        {
          goalId: a.goalId,
          disposition: "started",
          takeover: {
            kind: "run",
            runId: batchA.runId,
            backupKey: runBackupKey(batchA.runId, a.generation),
          },
        },
        {
          goalId: b.goalId,
          disposition: "started",
          takeover: {
            kind: "run",
            runId: batchB.runId,
            backupKey: runBackupKey(batchB.runId, b.generation),
          },
        },
      ],
      wakeups: [batchA.runId, batchB.runId],
    });

    for (const [which, batch] of [
      [a, batchA],
      [b, batchB],
    ] as const) {
      expect(await inboxOf(which.goalId)).toEqual([
        {
          seq: 1n,
          eventKey: "k8",
          sourceVersion: 8n,
          payloadHash: "h8",
          state: "attached",
          batchId: batch.runId,
        },
      ]);
      expect(await cursorOf(which.goalId)).toBe(8n);
      expect(await batchesOf(which.goalId)).toMatchObject([
        { batchId: batch.runId, runId: batch.runId, state: "open", generation: 1n },
      ]);
      expect(await batchesOf(which.goalId)).toHaveLength(1);
      const tasks = await tasksOf(which.owner.threadId);
      expect(tasks).toHaveLength(1);
      expect(tasks[0]).toMatchObject({
        prompt: `goal:${which.goalId}`,
        status: "queued",
        userId: which.owner.userId,
        threadId: which.owner.threadId,
      });
      const runs = await runsOf(which.owner.threadId);
      expect(runs).toHaveLength(1);
      expect(runs[0]).toMatchObject({
        id: batch.runId,
        taskId: tasks[0]!.id,
        status: "queued",
        trigger: "goal",
        userId: which.owner.userId,
        threadId: which.owner.threadId,
      });
      expect(await jobsByKey(pageBackupKey(which.goalId, which.generation))).toEqual([
        protectionOf(which.goalId, which.generation),
      ]);
      expect(await jobsByKey(runBackupKey(batch.runId, which.generation))).toEqual([
        protectionOf(batch.runId, which.generation),
      ]);
      await expectOneRunContinue(batch.runId);
    }
    // Each target's own batch runs in its own owner's private chat.
    expect(batchA.runId).not.toBe(batchB.runId);

    expect(recorder.enqueuedIn).toEqual([
      { name: "goal.recover", key: pageBackupKey(a.goalId, a.generation), workId: a.goalId },
      { name: "goal.recover", key: pageBackupKey(b.goalId, b.generation), workId: b.goalId },
      { name: "goal.recover", key: runBackupKey(batchA.runId, a.generation), workId: batchA.runId },
      { name: "goal.recover", key: runBackupKey(batchB.runId, b.generation), workId: batchB.runId },
    ]);
    expect(recorder.enqueues).toHaveLength(2);
    for (const wake of recorder.enqueues) {
      expect(wake).toMatchObject({
        name: "run.continue",
        probed: [a.goalId, b.goalId].sort(),
        probeError: null,
      });
    }
    expect(recorder.enqueues.map((wake) => wake.runId)).toEqual([batchA.runId, batchB.runId]);
  });

  it("receives a new page into ready for a target whose batch is open, without a second batch or wake", async () => {
    const g = await target("existing", { cursorVersion: 6n });
    const first = recordJobs();
    const opened = await ingestAt(first.jobs).ingest(pageOf("feed", eventOf("7")));
    const batch = await openBatchOf(g.goalId);
    expect(opened.committed).toBe(7n);
    expect(opened.wakeups).toEqual([batch.runId]);
    const afterFirst = await queueCounts();

    const second = recordJobs();
    const next = await ingestAt(second.jobs).ingest(pageOf("feed", eventOf("8")));

    expect(next).toEqual({
      receipt: {
        sourceId: "feed",
        targets: [stored(g.goalId, [["k8", 2n]])],
      },
      committed: 8n,
      outcomes: [
        {
          goalId: g.goalId,
          disposition: "batch_open",
          takeover: { kind: "open_batch", runId: batch.runId },
        },
      ],
      wakeups: [],
    });
    expect(second.enqueues).toEqual([]);
    expect(second.enqueuedIn).toEqual([
      { name: "goal.recover", key: pageBackupKey(g.goalId, g.generation), workId: g.goalId },
    ]);
    expect(await queueCounts()).toEqual(afterFirst);
    expect(await inboxOf(g.goalId)).toEqual([
      {
        seq: 1n,
        eventKey: "k7",
        sourceVersion: 7n,
        payloadHash: "h7",
        state: "attached",
        batchId: batch.runId,
      },
      {
        seq: 2n,
        eventKey: "k8",
        sourceVersion: 8n,
        payloadHash: "h8",
        state: "ready",
        batchId: null,
      },
    ]);
    expect(await cursorOf(g.goalId)).toBe(8n);
    expect(await batchesOf(g.goalId)).toHaveLength(1);
    expect(await tasksOf(g.owner.threadId)).toHaveLength(1);
    expect(await runsOf(g.owner.threadId)).toHaveLength(1);
    expect(await goalOf(g.goalId)).toEqual({ phase: "ready", nextSeq: 3n, generation: 1n });
    expect(await jobsByKey(pageBackupKey(g.goalId, g.generation))).toEqual([
      protectionOf(g.goalId, g.generation),
    ]);
    expect(await jobsByKey(runBackupKey(batch.runId, g.generation))).toEqual([
      protectionOf(batch.runId, g.generation),
    ]);
    await expectOneRunContinue(batch.runId);
  });

  it("redelivers a page whose wake response was lost onto the original open batch", async () => {
    const g = await target("lost");
    const before = await queueCounts();
    const lost = recordJobs({ probeGoals: [g.goalId], failEnqueue: true });

    // The transaction commits and the wake is attempted, but its answer is lost on the way out.
    const first = await ingestAt(lost.jobs).ingest(pageOf("feed", eventOf("8")));
    const batch = await openBatchOf(g.goalId);
    expect(first).toEqual({
      receipt: {
        sourceId: "feed",
        targets: [stored(g.goalId, [["k8", 1n]])],
      },
      committed: 8n,
      outcomes: [
        {
          goalId: g.goalId,
          disposition: "started",
          takeover: {
            kind: "run",
            runId: batch.runId,
            backupKey: runBackupKey(batch.runId, g.generation),
          },
        },
      ],
      wakeups: [batch.runId],
    });
    expect(lost.enqueues).toEqual([
      expect.objectContaining({
        name: "run.continue",
        runId: batch.runId,
        probed: [g.goalId],
        probeError: null,
      }),
    ]);
    const afterFirst = await queueCounts();
    expect(afterFirst).toEqual({ total: before.total + 2, runContinue: before.runContinue });

    const redeliver = recordJobs({ probeGoals: [g.goalId] });
    const second = await ingestAt(redeliver.jobs).ingest(pageOf("feed", eventOf("8")));

    expect(second.receipt).toEqual(first.receipt);
    expect(second).toEqual({
      receipt: {
        sourceId: "feed",
        targets: [stored(g.goalId, [["k8", 1n]])],
      },
      committed: 8n,
      outcomes: [
        {
          goalId: g.goalId,
          disposition: "batch_open",
          takeover: { kind: "open_batch", runId: batch.runId },
        },
      ],
      wakeups: [],
    });
    expect(redeliver.enqueues).toEqual([]);
    expect(redeliver.enqueuedIn).toEqual([]);
    expect(await batchesOf(g.goalId)).toHaveLength(1);
    expect(await openBatchOf(g.goalId)).toMatchObject({ runId: batch.runId });
    expect(await tasksOf(g.owner.threadId)).toHaveLength(1);
    expect(await runsOf(g.owner.threadId)).toHaveLength(1);
    expect(await cursorOf(g.goalId)).toBe(8n);
    expect(await queueCounts()).toEqual(afterFirst);
  });

  it("leaves no receipt, backup, cursor, task, run or batch behind when a transaction write fails", async () => {
    const g = await target("rollback");
    const before = await queueCounts();
    const failing = recordJobs({ failEnqueueInAt: 2 });
    const pageKey = pageBackupKey(g.goalId, g.generation);

    await expect(ingestAt(failing.jobs).ingest(pageOf("feed", eventOf("8")))).rejects.toThrow(
      "Interrupted inside the transaction",
    );

    // No wake was attempted, and the first backup write (the page's) had already run before the
    // second one (the run's) failed, so the rollback covered every write.
    expect(failing.enqueues).toEqual([]);
    expect(failing.enqueuedIn).toHaveLength(2);
    expect(failing.enqueuedIn[0]).toEqual({
      name: "goal.recover",
      key: pageKey,
      workId: g.goalId,
    });
    const runId = failing.enqueuedIn[1]!.workId;
    expect(typeof runId).toBe("string");
    expect(runId).not.toBe(g.goalId);
    expect(failing.enqueuedIn[1]!.key).toBe(runBackupKey(runId!, g.generation));

    // Another connection reads nothing of the failed transaction.
    expect(await inboxOf(g.goalId)).toEqual([]);
    expect(await cursorOf(g.goalId)).toBe(7n);
    expect(await batchesOf(g.goalId)).toEqual([]);
    expect(await tasksOf(g.owner.threadId)).toEqual([]);
    expect(await runsOf(g.owner.threadId)).toEqual([]);
    expect(await goalOf(g.goalId)).toEqual({ phase: "idle", nextSeq: 1n, generation: 1n });
    expect(await jobsByKey(pageKey)).toEqual([]);
    expect(await queueCounts()).toEqual(before);
  });

  it("receives the page but opens nothing for a paused or stopped goal and for a paused Space", async () => {
    const start = await queueCounts();
    const paused = await target("paused-goal", { phase: "paused" });
    const stopped = await target("stopped-goal", { phase: "stopped" });
    expect(paused.goalId < stopped.goalId).toBe(true);
    const closed = recordJobs();
    const result = await ingestAt(closed.jobs).ingest(pageOf("feed", eventOf("8")));

    expect(result).toEqual({
      receipt: {
        sourceId: "feed",
        targets: [stored(paused.goalId, [["k8", 1n]]), stored(stopped.goalId, [["k8", 1n]])],
      },
      committed: 8n,
      outcomes: [
        { goalId: paused.goalId, disposition: "not_idle", takeover: { kind: "none" } },
        { goalId: stopped.goalId, disposition: "not_idle", takeover: { kind: "none" } },
      ],
      wakeups: [],
    });
    expect(closed.enqueues).toEqual([]);
    expect(closed.enqueuedIn).toEqual([
      {
        name: "goal.recover",
        key: pageBackupKey(paused.goalId, paused.generation),
        workId: paused.goalId,
      },
      {
        name: "goal.recover",
        key: pageBackupKey(stopped.goalId, stopped.generation),
        workId: stopped.goalId,
      },
    ]);
    for (const which of [paused, stopped]) {
      expect(await inboxOf(which.goalId)).toEqual([
        {
          seq: 1n,
          eventKey: "k8",
          sourceVersion: 8n,
          payloadHash: "h8",
          state: "ready",
          batchId: null,
        },
      ]);
      expect(await cursorOf(which.goalId)).toBe(8n);
      expect(await batchesOf(which.goalId)).toEqual([]);
      expect(await tasksOf(which.owner.threadId)).toEqual([]);
      expect(await runsOf(which.owner.threadId)).toEqual([]);
      expect(await jobsByKey(pageBackupKey(which.goalId, which.generation))).toEqual([
        protectionOf(which.goalId, which.generation),
      ]);
    }
    expect(await goalOf(paused.goalId)).toEqual({ phase: "paused", nextSeq: 2n, generation: 1n });
    expect(await goalOf(stopped.goalId)).toEqual({
      phase: "stopped",
      nextSeq: 2n,
      generation: 1n,
    });
    expect(await queueCounts()).toEqual({ total: start.total + 2, runContinue: start.runContinue });

    // With the Space paused, a goal that is idle may not work either.
    const g = await target("space-paused-goal", { sourceId: "paused-space" });
    const pausedSpace = recordJobs();
    let spaceResult: Awaited<ReturnType<ReturnType<typeof ingestAt>["ingest"]>>;
    try {
      await system.space.update({ where: { id: space }, data: { pausedAt: new Date() } });
      spaceResult = await ingestAt(pausedSpace.jobs).ingest(pageOf("paused-space", eventOf("8")));
    } finally {
      await system.space.update({ where: { id: space }, data: { pausedAt: null } });
    }
    const pageKey = pageBackupKey(g.goalId, g.generation);

    expect(spaceResult).toEqual({
      receipt: {
        sourceId: "paused-space",
        targets: [stored(g.goalId, [["k8", 1n]])],
      },
      committed: 8n,
      outcomes: [{ goalId: g.goalId, disposition: "unauthorized", takeover: { kind: "none" } }],
      wakeups: [],
    });
    expect(pausedSpace.enqueues).toEqual([]);
    expect(pausedSpace.enqueuedIn).toEqual([
      { name: "goal.recover", key: pageKey, workId: g.goalId },
    ]);
    expect(await inboxOf(g.goalId)).toEqual([
      {
        seq: 1n,
        eventKey: "k8",
        sourceVersion: 8n,
        payloadHash: "h8",
        state: "ready",
        batchId: null,
      },
    ]);
    expect(await cursorOf(g.goalId, "paused-space")).toBe(8n);
    expect(await batchesOf(g.goalId)).toEqual([]);
    expect(await tasksOf(g.owner.threadId)).toEqual([]);
    expect(await runsOf(g.owner.threadId)).toEqual([]);
    expect(await goalOf(g.goalId)).toEqual({ phase: "idle", nextSeq: 2n, generation: 1n });
    expect(await jobsByKey(pageKey)).toEqual([protectionOf(g.goalId, g.generation)]);
    expect(await queueCounts()).toEqual({ total: start.total + 3, runContinue: start.runContinue });
  });

  it("replays a paused Space's page after resuming without opening a batch or waking", async () => {
    const g = await target("resume-replay", { sourceId: "resume-source" });
    const pageKey = pageBackupKey(g.goalId, g.generation);
    const paused = recordJobs();
    const first = await (async () => {
      await system.space.update({ where: { id: space }, data: { pausedAt: new Date() } });
      try {
        return await ingestAt(paused.jobs).ingest(pageOf("resume-source", eventOf("8")));
      } finally {
        await system.space.update({ where: { id: space }, data: { pausedAt: null } });
      }
    })();
    expect(first).toEqual({
      receipt: {
        sourceId: "resume-source",
        targets: [stored(g.goalId, [["k8", 1n]])],
      },
      committed: 8n,
      outcomes: [{ goalId: g.goalId, disposition: "unauthorized", takeover: { kind: "none" } }],
      wakeups: [],
    });
    expect(paused.enqueuedIn).toEqual([{ name: "goal.recover", key: pageKey, workId: g.goalId }]);

    // The Space works again and the same page returns with no backup consumer: the first receipt
    // stands, no batch opens and nothing is woken.
    const replay = recordJobs();
    const second = await ingestAt(replay.jobs).ingest(pageOf("resume-source", eventOf("8")));

    expect(second.receipt).toEqual(first.receipt);
    expect(second).toEqual({
      receipt: {
        sourceId: "resume-source",
        targets: [stored(g.goalId, [["k8", 1n]])],
      },
      committed: 8n,
      outcomes: [{ goalId: g.goalId, disposition: "replayed", takeover: { kind: "none" } }],
      wakeups: [],
    });
    expect(replay.enqueues).toEqual([]);
    expect(replay.enqueuedIn).toEqual([]);
    expect(await inboxOf(g.goalId)).toEqual([
      {
        seq: 1n,
        eventKey: "k8",
        sourceVersion: 8n,
        payloadHash: "h8",
        state: "ready",
        batchId: null,
      },
    ]);
    expect(await cursorOf(g.goalId, "resume-source")).toBe(8n);
    expect(await batchesOf(g.goalId)).toEqual([]);
    expect(await tasksOf(g.owner.threadId)).toEqual([]);
    expect(await runsOf(g.owner.threadId)).toEqual([]);
    expect(await goalOf(g.goalId)).toEqual({ phase: "idle", nextSeq: 2n, generation: 1n });
    expect(await jobsByKey(pageKey)).toEqual([protectionOf(g.goalId, g.generation)]);

    // A legal new change still opens the batch at once and wakes its run once.
    const fresh = recordJobs();
    const third = await ingestAt(fresh.jobs).ingest(
      pageOf("resume-source", eventOf("8"), eventOf("9")),
    );
    const batch = await openBatchOf(g.goalId);
    expect(third).toEqual({
      receipt: {
        sourceId: "resume-source",
        targets: [
          stored(g.goalId, [
            ["k8", 1n],
            ["k9", 2n],
          ]),
        ],
      },
      committed: 9n,
      outcomes: [
        startedOutcome(g.goalId, {
          kind: "run",
          runId: batch.runId,
          backupKey: runBackupKey(batch.runId, g.generation),
        }),
      ],
      wakeups: [batch.runId],
    });
    expect(await openBatchOf(g.goalId)).toMatchObject({ runId: batch.runId });
    expect(await runsOf(g.owner.threadId)).toHaveLength(1);
    await expectOneRunContinue(batch.runId);
  });

  it("replays only the target that held the page while a newly bound target starts", async () => {
    const old = await target("mixed-aa", { sourceId: "mix-source" });
    const paused = recordJobs();
    const first = await (async () => {
      await system.space.update({ where: { id: space }, data: { pausedAt: new Date() } });
      try {
        return await ingestAt(paused.jobs).ingest(pageOf("mix-source", eventOf("8")));
      } finally {
        await system.space.update({ where: { id: space }, data: { pausedAt: null } });
      }
    })();
    expect(first).toEqual({
      receipt: {
        sourceId: "mix-source",
        targets: [stored(old.goalId, [["k8", 1n]])],
      },
      committed: 8n,
      outcomes: [{ goalId: old.goalId, disposition: "unauthorized", takeover: { kind: "none" } }],
      wakeups: [],
    });

    const fresh = await target("mixed-bb", { sourceId: "mix-source" });
    expect(old.goalId < fresh.goalId).toBe(true);
    const replay = recordJobs();
    const second = await ingestAt(replay.jobs).ingest(pageOf("mix-source", eventOf("8")));
    const batch = await openBatchOf(fresh.goalId);

    expect(second).toEqual({
      receipt: {
        sourceId: "mix-source",
        targets: [stored(old.goalId, [["k8", 1n]]), stored(fresh.goalId, [["k8", 1n]])],
      },
      committed: 8n,
      outcomes: [
        { goalId: old.goalId, disposition: "replayed", takeover: { kind: "none" } },
        startedOutcome(fresh.goalId, {
          kind: "run",
          runId: batch.runId,
          backupKey: runBackupKey(batch.runId, fresh.generation),
        }),
      ],
      wakeups: [batch.runId],
    });
    expect(await batchesOf(old.goalId)).toEqual([]);
    expect(await runsOf(old.owner.threadId)).toEqual([]);
    expect(await inboxOf(old.goalId)).toEqual([
      {
        seq: 1n,
        eventKey: "k8",
        sourceVersion: 8n,
        payloadHash: "h8",
        state: "ready",
        batchId: null,
      },
    ]);
    expect(await inboxOf(fresh.goalId)).toEqual([
      {
        seq: 1n,
        eventKey: "k8",
        sourceVersion: 8n,
        payloadHash: "h8",
        state: "attached",
        batchId: batch.runId,
      },
    ]);
  });

  it("replays a page after its batch closed without naming the closed batch", async () => {
    const g = await target("closed-batch", { sourceId: "closed-source" });
    const first = await ingestAt(recordJobs().jobs).ingest(pageOf("closed-source", eventOf("8")));
    const batch = await openBatchOf(g.goalId);
    expect(first.wakeups).toEqual([batch.runId]);

    await system.goalBatch.update({
      where: { goalId_batchId: { goalId: g.goalId, batchId: batch.runId } },
      data: { state: "closed" },
    });

    // A closed batch holds no continuation: the replay names no batch to take over.
    const replay = recordJobs();
    const second = await ingestAt(replay.jobs).ingest(pageOf("closed-source", eventOf("8")));

    expect(second.receipt).toEqual(first.receipt);
    expect(second).toEqual({
      receipt: {
        sourceId: "closed-source",
        targets: [stored(g.goalId, [["k8", 1n]])],
      },
      committed: 8n,
      outcomes: [{ goalId: g.goalId, disposition: "replayed", takeover: { kind: "none" } }],
      wakeups: [],
    });
    expect(replay.enqueues).toEqual([]);
    expect(replay.enqueuedIn).toEqual([]);
    expect(await batchesOf(g.goalId)).toMatchObject([{ batchId: batch.runId, state: "closed" }]);
    expect(await runsOf(g.owner.threadId)).toHaveLength(1);
  });

  it("returns the same receipt for an old page after a later page moved the cursor", async () => {
    const sourceId = "old-page-source";
    const g = await target("old-page", { sourceId });
    const oldPage = pageOf(sourceId, eventOf("8"));
    const first = await ingestAt(recordJobs().jobs).ingest(oldPage);
    expect(receiptOf(first)).toEqual({
      sourceId,
      targets: [stored(g.goalId, [["k8", 1n]])],
    });
    expect(first.committed).toBe(8n);

    const next = await ingestAt(recordJobs().jobs).ingest(pageOf(sourceId, eventOf("9")));
    expect(next.receipt).toEqual({
      sourceId,
      targets: [stored(g.goalId, [["k9", 2n]])],
    });
    expect(next.committed).toBe(9n);
    const batch = await openBatchOf(g.goalId);
    const batches = await batchesOf(g.goalId);
    const runs = await runsOf(g.owner.threadId);

    const replay = recordJobs();
    const second = await ingestAt(replay.jobs).ingest(oldPage);
    expect(second.receipt).toEqual(first.receipt);
    expect(second.committed).toBe(9n);
    expect(second.outcomes).toEqual([
      {
        goalId: g.goalId,
        disposition: "batch_open",
        takeover: { kind: "open_batch", runId: batch.runId },
      },
    ]);
    expect(second.wakeups).toEqual([]);
    expect(replay.enqueues).toEqual([]);
    expect(await batchesOf(g.goalId)).toEqual(batches);
    expect(await runsOf(g.owner.threadId)).toEqual(runs);
  });

  it("holds a page behind a cursor gap as a gap, with the page's backup as takeover", async () => {
    const g = await target("backlog", { cursorVersion: 6n });
    const before = await queueCounts();
    const pageKey = pageBackupKey(g.goalId, g.generation);
    const recorder = recordJobs();
    const result = await ingestAt(recorder.jobs).ingest(pageOf("feed", eventOf("8")));

    expect(result).toEqual({
      receipt: {
        sourceId: "feed",
        targets: [stored(g.goalId, [["k8", 1n]])],
      },
      committed: 6n,
      outcomes: [
        {
          goalId: g.goalId,
          disposition: "nothing_ready",
          takeover: { kind: "page_backup", key: pageKey },
        },
      ],
      wakeups: [],
    });
    expect(recorder.enqueues).toEqual([]);
    expect(recorder.enqueuedIn).toEqual([{ name: "goal.recover", key: pageKey, workId: g.goalId }]);

    expect(await inboxOf(g.goalId)).toEqual([
      {
        seq: 1n,
        eventKey: "k8",
        sourceVersion: 8n,
        payloadHash: "h8",
        state: "gap",
        batchId: null,
      },
    ]);
    expect(await cursorOf(g.goalId)).toBe(6n);
    expect(await batchesOf(g.goalId)).toEqual([]);
    expect(await tasksOf(g.owner.threadId)).toEqual([]);
    expect(await runsOf(g.owner.threadId)).toEqual([]);
    expect(await goalOf(g.goalId)).toEqual({ phase: "idle", nextSeq: 2n, generation: 1n });
    expect(await jobsByKey(pageKey)).toEqual([protectionOf(g.goalId, g.generation)]);
    expect(await queueCounts()).toEqual({
      total: before.total + 1,
      runContinue: before.runContinue,
    });

    // The same gap page returns with the same receipt and still names the page's backup: its
    // events wait behind the gap, and that backup is what re-reads the source.
    const replay = recordJobs();
    const second = await ingestAt(replay.jobs).ingest(pageOf("feed", eventOf("8")));

    expect(second).toEqual({
      receipt: {
        sourceId: "feed",
        targets: [stored(g.goalId, [["k8", 1n]])],
      },
      committed: 6n,
      outcomes: [
        {
          goalId: g.goalId,
          disposition: "replayed",
          takeover: { kind: "page_backup", key: pageKey },
        },
      ],
      wakeups: [],
    });
    expect(second.receipt).toEqual(result.receipt);
    expect(replay.enqueues).toEqual([]);
    expect(replay.enqueuedIn).toEqual([]);
    expect(await jobsByKey(pageKey)).toEqual([protectionOf(g.goalId, g.generation)]);
    expect(await batchesOf(g.goalId)).toEqual([]);
    expect(await inboxOf(g.goalId)).toEqual([
      {
        seq: 1n,
        eventKey: "k8",
        sourceVersion: 8n,
        payloadHash: "h8",
        state: "gap",
        batchId: null,
      },
    ]);
  });

  it("names the page's gap backup beside an open batch on the first delivery and on a replay", async () => {
    const g = await target("open-batch-gap", { cursorVersion: 7n });
    const started = await ingestAt(recordJobs().jobs).ingest(pageOf("feed", eventOf("8")));
    const { runId } = await openBatchOf(g.goalId);
    expect(started.wakeups).toEqual([runId]);

    const page = pageOf("feed", eventOf("10"));
    const pageKey = pageBackupKey(g.goalId, g.generation);
    const takeover = { kind: "open_batch", runId, gap: { key: pageKey } };
    const first = await ingestAt(recordJobs().jobs).ingest(page);

    expect(first).toEqual({
      receipt: { sourceId: "feed", targets: [stored(g.goalId, [["k10", 2n]])] },
      committed: 8n,
      outcomes: [{ goalId: g.goalId, disposition: "batch_open", takeover }],
      wakeups: [],
    });

    const replay = recordJobs();
    const second = await ingestAt(replay.jobs).ingest(page);
    expect(second).toEqual(first);
    expect(replay.enqueues).toEqual([]);
    expect(replay.enqueuedIn).toEqual([]);
    expect(await batchesOf(g.goalId)).toHaveLength(1);
    expect(await runsOf(g.owner.threadId)).toHaveLength(1);
    expect(await inboxOf(g.goalId)).toContainEqual({
      seq: 2n,
      eventKey: "k10",
      sourceVersion: 10n,
      payloadHash: "h10",
      state: "gap",
      batchId: null,
    });
    expect(await jobsByKey(pageKey)).toEqual([protectionOf(g.goalId, g.generation)]);
    expect(await jobsByKey(runBackupKey(runId, g.generation))).toEqual([
      protectionOf(runId, g.generation),
    ]);
    await expectOneRunContinue(runId);
  });

  it.each([
    {
      name: "no open batch and a gap-only page",
      targetName: "paused-no-batch-gap",
      hasOpenBatch: false,
      versions: ["10"],
      events: [["k10", 1n]],
      committed: 7n,
    },
    {
      name: "no open batch and a mixed page",
      targetName: "paused-no-batch-mixed",
      hasOpenBatch: false,
      versions: ["8", "10"],
      events: [
        ["k8", 1n],
        ["k10", 2n],
      ],
      committed: 8n,
    },
    {
      name: "an open batch and a gap-only page",
      targetName: "paused-open-batch-gap",
      hasOpenBatch: true,
      versions: ["10"],
      events: [["k10", 2n]],
      committed: 8n,
    },
    {
      name: "an open batch and a mixed page",
      targetName: "paused-open-batch-mixed",
      hasOpenBatch: true,
      versions: ["9", "11"],
      events: [
        ["k9", 2n],
        ["k11", 3n],
      ],
      committed: 9n,
    },
  ] satisfies {
    name: string;
    targetName: string;
    hasOpenBatch: boolean;
    versions: string[];
    events: [string, bigint][];
    committed: bigint;
  }[])(
    "keeps the persisted takeover across a Space pause with $name",
    async ({ targetName, hasOpenBatch, versions, events, committed }) => {
      const g = await target(targetName, { cursorVersion: 7n });
      const pageKey = pageBackupKey(g.goalId, g.generation);
      let takeover: Takeover = { kind: "page_backup", key: pageKey };
      if (hasOpenBatch) {
        const started = await ingestAt(recordJobs().jobs).ingest(pageOf("feed", eventOf("8")));
        const { runId } = await openBatchOf(g.goalId);
        expect(started.wakeups).toEqual([runId]);
        takeover = { kind: "open_batch", runId, gap: { key: pageKey } };
      }

      const batches = await batchesOf(g.goalId);
      const runs = await runsOf(g.owner.threadId);
      const tasks = await tasksOf(g.owner.threadId);
      expect(batches).toHaveLength(hasOpenBatch ? 1 : 0);
      expect(runs).toHaveLength(hasOpenBatch ? 1 : 0);
      const expectUnchangedWork = async () => {
        expect(await batchesOf(g.goalId)).toEqual(batches);
        expect(await runsOf(g.owner.threadId)).toEqual(runs);
        expect(await tasksOf(g.owner.threadId)).toEqual(tasks);
        expect(await jobsByKey(pageKey)).toEqual([protectionOf(g.goalId, g.generation)]);
      };

      const page = pageOf("feed", ...versions.map((version) => eventOf(version)));
      const receipt = { sourceId: "feed", targets: [stored(g.goalId, events)] };
      const replayOutcome = {
        receipt,
        committed,
        outcomes: [
          {
            goalId: g.goalId,
            disposition: hasOpenBatch ? "batch_open" : "replayed",
            takeover,
          },
        ],
        wakeups: [],
      };

      try {
        await system.space.update({ where: { id: space }, data: { pausedAt: new Date() } });
        const delivery = recordJobs();
        const first = await ingestAt(delivery.jobs).ingest(page);
        expect(first).toEqual({
          receipt,
          committed,
          outcomes: [{ goalId: g.goalId, disposition: "unauthorized", takeover }],
          wakeups: [],
        });
        expect(delivery.enqueues).toEqual([]);
        expect(delivery.enqueuedIn).toEqual([
          { name: "goal.recover", key: pageKey, workId: g.goalId },
        ]);

        const inbox = await inboxOf(g.goalId);
        for (const [index, [eventKey, seq]] of events.entries()) {
          expect(inbox).toContainEqual({
            seq,
            eventKey,
            sourceVersion: BigInt(versions[index]!),
            payloadHash: `h${versions[index]}`,
            state: index === events.length - 1 ? "gap" : "ready",
            batchId: null,
          });
        }
        await expectUnchangedWork();

        const replay = recordJobs();
        const second = await ingestAt(replay.jobs).ingest(page);
        expect(second).toEqual(replayOutcome);
        expect(second.receipt).toEqual(first.receipt);
        expect(replay.enqueues).toEqual([]);
        expect(replay.enqueuedIn).toEqual([]);
        await expectUnchangedWork();
      } finally {
        await system.space.update({ where: { id: space }, data: { pausedAt: null } });
      }

      const resumed = recordJobs();
      expect(await ingestAt(resumed.jobs).ingest(page)).toEqual(replayOutcome);
      expect(resumed.enqueues).toEqual([]);
      expect(resumed.enqueuedIn).toEqual([]);
      await expectUnchangedWork();
    },
  );

  it("stops naming the page's gap backup once the gap is filled", async () => {
    const g = await target("filled-gap", { cursorVersion: 7n });
    const ingest = ingestAt(recordJobs().jobs);
    await ingest.ingest(pageOf("feed", eventOf("8")));
    const { runId } = await openBatchOf(g.goalId);
    const page = pageOf("feed", eventOf("10"));
    const first = await ingest.ingest(page);
    const replay = await ingest.ingest(page);
    expect(replay.outcomes[0]?.takeover).toEqual({
      kind: "open_batch",
      runId,
      gap: { key: pageBackupKey(g.goalId, g.generation) },
    });

    const filled = await ingest.ingest(pageOf("feed", eventOf("9")));
    expect(filled.committed).toBe(10n);
    expect(filled.outcomes[0]?.takeover).toEqual({ kind: "open_batch", runId });
    expect(await cursorOf(g.goalId)).toBe(10n);
    expect(await inboxOf(g.goalId)).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ eventKey: "k9", state: "ready" }),
        expect.objectContaining({ eventKey: "k10", state: "ready" }),
      ]),
    );
    const batches = await batchesOf(g.goalId);
    const runs = await runsOf(g.owner.threadId);
    expect(batches).toHaveLength(1);
    expect(runs).toHaveLength(1);

    const after = await ingest.ingest(page);
    expect(after.receipt).toEqual(first.receipt);
    expect(after.outcomes[0]?.takeover).toEqual({ kind: "open_batch", runId });
    expect(after.wakeups).toEqual([]);
    expect(await batchesOf(g.goalId)).toEqual(batches);
    expect(await runsOf(g.owner.threadId)).toEqual(runs);
  });

  it("keeps the page's gap backup alone once the batch has closed", async () => {
    const g = await target("closed-batch-gap", { cursorVersion: 7n });
    const ingest = ingestAt(recordJobs().jobs);
    await ingest.ingest(pageOf("feed", eventOf("8")));
    const batch = await openBatchOf(g.goalId);
    const page = pageOf("feed", eventOf("10"));
    const first = await ingest.ingest(page);

    await system.goalBatch.update({
      where: { goalId_batchId: { goalId: g.goalId, batchId: batch.runId } },
      data: { state: "closed" },
    });

    const replay = await ingest.ingest(page);
    expect(replay.receipt).toEqual(first.receipt);
    expect(replay.outcomes).toEqual([
      {
        goalId: g.goalId,
        disposition: "replayed",
        takeover: { kind: "page_backup", key: pageBackupKey(g.goalId, g.generation) },
      },
    ]);
    expect(replay.wakeups).toEqual([]);
    expect(await batchesOf(g.goalId)).toMatchObject([{ batchId: batch.runId, state: "closed" }]);
  });

  it("names the gap backup beside the run a mixed page starts", async () => {
    const g = await target("mixed-gap", { cursorVersion: 7n });
    const ingest = ingestAt(recordJobs().jobs);
    const page = pageOf("feed", eventOf("8"), eventOf("10"));
    const first = await ingest.ingest(page);
    const { runId } = await openBatchOf(g.goalId);
    const pageKey = pageBackupKey(g.goalId, g.generation);
    const runKey = runBackupKey(runId, g.generation);

    expect(first).toEqual({
      receipt: {
        sourceId: "feed",
        targets: [
          stored(g.goalId, [
            ["k8", 1n],
            ["k10", 2n],
          ]),
        ],
      },
      committed: 8n,
      outcomes: [
        {
          goalId: g.goalId,
          disposition: "started",
          takeover: { kind: "run", runId, backupKey: runKey, gap: { key: pageKey } },
        },
      ],
      wakeups: [runId],
    });

    const replay = await ingest.ingest(page);
    expect(replay.receipt).toEqual(first.receipt);
    expect(replay.outcomes).toEqual([
      {
        goalId: g.goalId,
        disposition: "batch_open",
        takeover: { kind: "open_batch", runId, gap: { key: pageKey } },
      },
    ]);
    expect(replay.wakeups).toEqual([]);
    expect(await batchesOf(g.goalId)).toHaveLength(1);
    expect(await runsOf(g.owner.threadId)).toHaveLength(1);
  });

  it("stops naming the gap backup when the gap event no longer waits", async () => {
    const g = await target("obsolete-gap", { cursorVersion: 7n });
    const ingest = ingestAt(recordJobs().jobs);
    await ingest.ingest(pageOf("feed", eventOf("8")));
    const { runId } = await openBatchOf(g.goalId);
    const page = pageOf("feed", eventOf("10"));
    const first = await ingest.ingest(page);
    expect(first.outcomes[0]?.takeover).toEqual({
      kind: "open_batch",
      runId,
      gap: { key: pageBackupKey(g.goalId, g.generation) },
    });

    await system.goalInbox.update({
      where: { goalId_seq: { goalId: g.goalId, seq: 2n } },
      data: { state: "obsolete" },
    });

    const replay = await ingest.ingest(page);
    expect(replay.receipt).toEqual(first.receipt);
    expect(replay.outcomes[0]?.takeover).toEqual({ kind: "open_batch", runId });
    expect(replay.wakeups).toEqual([]);
  });

  it("waits for an in-flight Space pause before locking the goal row, then answers unauthorized", async () => {
    const g = await target("pause-race");
    const recorder = recordJobs();
    const ingest = ingestAt(recorder.jobs);
    const pauser = await barrierClient("the Space's work lock");
    const probe = await barrierClient("the goal row probe");
    try {
      await pauser.query("BEGIN");
      // As a pause does: the Space's work lock, then the pause, in one transaction.
      await pauser.query("SELECT pg_advisory_xact_lock(hashtextextended($1, 0))", [space]);
      await pauser.query('UPDATE "spaces" SET "pausedAt" = now() WHERE "id" = $1', [space]);
      const { rows: own } = await pauser.query<{ pid: number }>("SELECT pg_backend_pid() AS pid");

      const pending = track(ingest.ingest(pageOf("feed", eventOf("8"))));
      await waitForBlockedOn(own[0]!.pid, "the ingest", pending);

      // The ingest waits for the Space's work lock before it locks any goal row: a third
      // connection can take the target row at once.
      const locked = await probe.query<{ id: string }>(
        'SELECT "id" FROM "goals" WHERE "id" = $1 FOR UPDATE NOWAIT',
        [g.goalId],
      );
      expect(locked.rows).toEqual([{ id: g.goalId }]);

      await pauser.query("COMMIT");
      const result = await pending.promise;

      expect(result).toEqual({
        receipt: {
          sourceId: "feed",
          targets: [stored(g.goalId, [["k8", 1n]])],
        },
        committed: 8n,
        outcomes: [{ goalId: g.goalId, disposition: "unauthorized", takeover: { kind: "none" } }],
        wakeups: [],
      });
      expect(recorder.enqueues).toEqual([]);
      expect(recorder.enqueuedIn).toEqual([
        {
          name: "goal.recover",
          key: pageBackupKey(g.goalId, g.generation),
          workId: g.goalId,
        },
      ]);
      expect(await inboxOf(g.goalId)).toEqual([
        {
          seq: 1n,
          eventKey: "k8",
          sourceVersion: 8n,
          payloadHash: "h8",
          state: "ready",
          batchId: null,
        },
      ]);
      expect(await cursorOf(g.goalId)).toBe(8n);
      expect(await batchesOf(g.goalId)).toEqual([]);
      expect(await tasksOf(g.owner.threadId)).toEqual([]);
      expect(await runsOf(g.owner.threadId)).toEqual([]);
      expect(await goalOf(g.goalId)).toEqual({ phase: "idle", nextSeq: 2n, generation: 1n });
      expect(await jobsByKey(pageBackupKey(g.goalId, g.generation))).toEqual([
        protectionOf(g.goalId, g.generation),
      ]);
    } finally {
      await pauser.query("ROLLBACK").catch(() => undefined);
      pauser.release();
      probe.release();
      await system.space.update({ where: { id: space }, data: { pausedAt: null } });
    }
  });

  it("covers the run's backup with the attempt stage while the page uses timer protection", async () => {
    const g = await target("timer-protection", { generation: 3n });
    const recorder = recordJobs();
    const protection = { ...PROTECTION, stage: "timer" } as const;
    const result = await createPageIngest(system, recorder.jobs, protection, () => clock).ingest(
      pageOf("feed", eventOf("8")),
    );
    const { runId } = await openBatchOf(g.goalId);
    const backupKey = goalJobKey({ stage: "attempt", workId: runId, generation: "3" }).key;
    expect(result.outcomes[0]?.takeover).toEqual({ kind: "run", runId, backupKey });
    expect(await jobsByKey(backupKey)).toEqual([protectionOf(runId, "3")]);
  });

  it("takes every target's work lock before it locks the first goal row", async () => {
    const a = await target("work-order-a");
    const b = await target("work-order-b");
    const recorder = recordJobs();
    const holder = await barrierClient("the second private chat");
    const probe = await barrierClient("the first goal row");
    try {
      await holder.query("BEGIN");
      await holder.query('SELECT "id" FROM "threads" WHERE "id" = $1 FOR UPDATE', [
        b.owner.threadId,
      ]);
      const { rows } = await holder.query<{ pid: number }>("SELECT pg_backend_pid() AS pid");
      const pending = track(ingestAt(recorder.jobs).ingest(pageOf("feed", eventOf("8"))));
      await waitForBlockedOn(rows[0]!.pid, "the second private chat", pending);

      const locked = await probe.query<{ id: string }>(
        'SELECT "id" FROM "goals" WHERE "id" = $1 FOR UPDATE NOWAIT',
        [a.goalId],
      );
      expect(locked.rows).toEqual([{ id: a.goalId }]);
      await holder.query("COMMIT");

      const result = await pending.promise;
      const first = await openBatchOf(a.goalId);
      const second = await openBatchOf(b.goalId);
      expect(result.wakeups).toEqual([first.runId, second.runId]);
    } finally {
      await holder.query("ROLLBACK");
      probe.release();
      holder.release();
    }
  });

  it("opens the batch in the generation raised while it waited for the goal row", async () => {
    const g = await target("generation-race", { generation: 3n });
    const recorder = recordJobs();
    const holder = await barrierClient("raise the goal generation");
    try {
      await holder.query("BEGIN");
      await holder.query('SELECT "id" FROM "goals" WHERE "id" = $1 FOR UPDATE', [g.goalId]);
      const { rows } = await holder.query<{ pid: number }>("SELECT pg_backend_pid() AS pid");
      const pending = track(ingestAt(recorder.jobs).ingest(pageOf("feed", eventOf("8"))));
      await waitForBlockedOn(rows[0]!.pid, "the goal row", pending);
      await holder.query('UPDATE "goals" SET "generation" = "generation" + 1 WHERE "id" = $1', [
        g.goalId,
      ]);
      await holder.query("COMMIT");

      const result = await pending.promise;
      const batch = await openBatchOf(g.goalId);
      const backupKey = runBackupKey(batch.runId, "4");
      expect(batch.generation).toBe(4n);
      expect(result.outcomes).toEqual([
        {
          goalId: g.goalId,
          disposition: "started",
          takeover: { kind: "run", runId: batch.runId, backupKey },
        },
      ]);
      expect(await jobsByKey(backupKey)).toEqual([protectionOf(batch.runId, "4")]);
    } finally {
      await holder.query("ROLLBACK");
      holder.release();
    }
  });

  it("waits for a held private chat before locking the goal row, then starts the batch", async () => {
    const g = await target("thread-race");
    const recorder = recordJobs();
    const ingest = ingestAt(recorder.jobs);
    const chat = await barrierClient("the goal's private chat");
    try {
      await chat.query("BEGIN");
      // As cancelling the runs of a paused Space does, the other transaction holds the chat.
      await chat.query('SELECT "id" FROM "threads" WHERE "id" = $1 FOR UPDATE', [g.owner.threadId]);
      const { rows: own } = await chat.query<{ pid: number }>("SELECT pg_backend_pid() AS pid");

      const pending = track(ingest.ingest(pageOf("feed", eventOf("8"))));
      await waitForBlockedOn(own[0]!.pid, "the ingest", pending);

      // The ingest takes the work lock and waits for the chat before any goal row is locked, so
      // the held transaction can take the target row too.
      const locked = await chat.query<{ id: string }>(
        'SELECT "id" FROM "goals" WHERE "id" = $1 FOR UPDATE NOWAIT',
        [g.goalId],
      );
      expect(locked.rows).toEqual([{ id: g.goalId }]);

      await chat.query("COMMIT");
      const result = await pending.promise;
      const batch = await openBatchOf(g.goalId);

      expect(result).toEqual({
        receipt: {
          sourceId: "feed",
          targets: [stored(g.goalId, [["k8", 1n]])],
        },
        committed: 8n,
        outcomes: [
          {
            goalId: g.goalId,
            disposition: "started",
            takeover: {
              kind: "run",
              runId: batch.runId,
              backupKey: runBackupKey(batch.runId, g.generation),
            },
          },
        ],
        wakeups: [batch.runId],
      });
      expect(recorder.enqueues).toHaveLength(1);
      expect(recorder.enqueues[0]).toMatchObject({
        name: "run.continue",
        runId: batch.runId,
        probeError: null,
      });
      expect(await inboxOf(g.goalId)).toEqual([
        {
          seq: 1n,
          eventKey: "k8",
          sourceVersion: 8n,
          payloadHash: "h8",
          state: "attached",
          batchId: batch.runId,
        },
      ]);
      expect(await cursorOf(g.goalId)).toBe(8n);
      expect(await batchesOf(g.goalId)).toHaveLength(1);
      expect(await tasksOf(g.owner.threadId)).toHaveLength(1);
      expect(await runsOf(g.owner.threadId)).toHaveLength(1);
    } finally {
      await chat.query("ROLLBACK").catch(() => undefined);
      chat.release();
    }
  });

  it("passes over a target whose binding was turned off while the page waited for its locks", async () => {
    const kept = await target("rebind-kept");
    const passed = await target("rebind-passed");
    const recorder = recordJobs();
    const ingest = ingestAt(recorder.jobs);
    const chat = await barrierClient("the passed goal's private chat");
    try {
      await chat.query("BEGIN");
      await chat.query('SELECT "id" FROM "threads" WHERE "id" = $1 FOR UPDATE', [
        passed.owner.threadId,
      ]);
      const { rows: own } = await chat.query<{ pid: number }>("SELECT pg_backend_pid() AS pid");

      const pending = track(ingest.ingest(pageOf("feed", eventOf("8"))));
      await waitForBlockedOn(own[0]!.pid, "the ingest", pending);

      // T1 matched both targets; the binding goes off before the page reaches its goal.
      await system.goalSource.update({
        where: { goalId_sourceId: { goalId: passed.goalId, sourceId: "feed" } },
        data: { enabled: false },
      });
      await chat.query("COMMIT");
      const result = await pending.promise;
      const batch = await openBatchOf(kept.goalId);

      expect(result).toEqual({
        receipt: {
          sourceId: "feed",
          targets: [stored(kept.goalId, [["k8", 1n]])],
        },
        committed: 8n,
        outcomes: [
          startedOutcome(kept.goalId, {
            kind: "run",
            runId: batch.runId,
            backupKey: runBackupKey(batch.runId, kept.generation),
          }),
        ],
        wakeups: [batch.runId],
      });
      expect(await inboxOf(passed.goalId)).toEqual([]);
      expect(await cursorOf(passed.goalId)).toBe(7n);
      expect(await batchesOf(passed.goalId)).toEqual([]);
      expect(await runsOf(passed.owner.threadId)).toEqual([]);
    } finally {
      await chat.query("ROLLBACK").catch(() => undefined);
      chat.release();
    }
  });

  it("opens at most one batch per target when two pages hit the same two goals at once", async () => {
    const a = await target("race-a");
    const b = await target("race-b");
    expect(a.goalId < b.goalId).toBe(true);
    const first = recordJobs();
    const second = recordJobs();

    // Two different pages of the source reach both goals at once; each sets its own lock order.
    const [page8, page9] = await Promise.all([
      ingestAt(first.jobs).ingest(pageOf("feed", eventOf("8"))),
      ingestAt(second.jobs).ingest(pageOf("feed", eventOf("9"))),
    ]);

    expect(page8.receipt.targets.map((target) => target.goalId)).toEqual([a.goalId, b.goalId]);
    expect(page9.receipt.targets.map((target) => target.goalId)).toEqual([a.goalId, b.goalId]);

    const runIds: string[] = [];
    for (const which of [a, b]) {
      const batches = await batchesOf(which.goalId);
      expect(batches).toHaveLength(1);
      const batch = await openBatchOf(which.goalId);
      const runs = await runsOf(which.owner.threadId);
      expect(runs.map((run) => run.id)).toEqual([batch.runId]);
      expect(await tasksOf(which.owner.threadId)).toHaveLength(1);
      const inbox = await inboxOf(which.goalId);
      expect(inbox).toHaveLength(2);
      // Which page stored its event first sets the arrival order, so compare by event key.
      const byKey = [...inbox].sort((left, right) => (left.eventKey < right.eventKey ? -1 : 1));
      expect(byKey.map((row) => row.eventKey)).toEqual(["k8", "k9"]);
      expect(byKey.map((row) => row.sourceVersion)).toEqual([8n, 9n]);
      for (const row of inbox) {
        expect(["attached", "ready"]).toContain(row.state);
        expect(row.batchId).toBe(row.state === "attached" ? batch.runId : null);
      }
      expect(inbox.some((row) => row.state === "attached")).toBe(true);
      expect(await cursorOf(which.goalId)).toBe(9n);
      expect(await goalOf(which.goalId)).toEqual({ phase: "ready", nextSeq: 3n, generation: 1n });
      await expectOneRunContinue(batch.runId);
      runIds.push(batch.runId);
    }
    // Whichever page ran first opened each target's single batch, and between them they woke
    // every started target exactly once.
    expect([...page8.wakeups, ...page9.wakeups].sort()).toEqual([...runIds].sort());
    expect(first.enqueues.length + second.enqueues.length).toBe(2);
  });

  it("refuses malformed pages, unbound sources and conflicting digests without a write or wake", async () => {
    const shape = await target("shape", { sourceId: "shape" });
    const quiet = await target("quiet", { sourceId: "quiet", enabled: false });
    const conflict = await target("conflict", { sourceId: "conflict" });
    const before = await queueCounts();

    // An empty page and a page that mixes stream modes are refused before anything is written.
    const malformed = recordJobs();
    const malformedIngest = ingestAt(malformed.jobs);
    const appended: PageEvent = { ...eventOf("9"), stream: { mode: "append" } };
    await expect(malformedIngest.ingest({ sourceId: "shape", events: [] })).rejects.toBeInstanceOf(
      TypeError,
    );
    await expect(
      malformedIngest.ingest(pageOf("shape", eventOf("8"), appended)),
    ).rejects.toBeInstanceOf(TypeError);
    expect(malformed.enqueues).toEqual([]);
    expect(malformed.enqueuedIn).toEqual([]);
    expect(await inboxOf(shape.goalId)).toEqual([]);
    expect(await cursorOf(shape.goalId, "shape")).toBe(7n);
    expect(await batchesOf(shape.goalId)).toEqual([]);
    expect(await queueCounts()).toEqual(before);

    // A disabled binding and a source with no binding at all both leave no target to hold it.
    const unbound = recordJobs();
    const unboundIngest = ingestAt(unbound.jobs);
    const disabledRefusal = await unboundIngest
      .ingest(pageOf("quiet", eventOf("8")))
      .catch((error: unknown) => error);
    expect(disabledRefusal).toBeInstanceOf(PageUnboundError);
    expect(disabledRefusal).toMatchObject({ kind: "CONFLICT", code: "page_unbound" });
    const absentRefusal = await unboundIngest
      .ingest(pageOf("unbound-source", eventOf("8")))
      .catch((error: unknown) => error);
    expect(absentRefusal).toBeInstanceOf(PageUnboundError);
    expect(unbound.enqueues).toEqual([]);
    expect(unbound.enqueuedIn).toEqual([]);
    expect(await inboxOf(quiet.goalId)).toEqual([]);
    expect(await cursorOf(quiet.goalId, "quiet")).toBe(7n);
    expect(await batchesOf(quiet.goalId)).toEqual([]);
    expect(await tasksOf(quiet.owner.threadId)).toEqual([]);
    expect(await queueCounts()).toEqual(before);

    // The same key with another digest is refused; the first receipt and batch stay as they were.
    const accepted = recordJobs();
    const first = await ingestAt(accepted.jobs).ingest(pageOf("conflict", eventOf("8")));
    const batch = await openBatchOf(conflict.goalId);
    expect(first.committed).toBe(8n);
    const afterFirst = await queueCounts();
    expect(afterFirst).toEqual({ total: before.total + 3, runContinue: before.runContinue + 1 });

    const conflicting = recordJobs();
    const refusal = await ingestAt(conflicting.jobs)
      .ingest(pageOf("conflict", { ...eventOf("8"), payloadHash: "another-digest" }))
      .catch((error: unknown) => error);
    expect(refusal).toBeInstanceOf(PageConflictError);
    expect(refusal).toMatchObject({ kind: "CONFLICT", code: "page_conflict" });
    expect(conflicting.enqueues).toEqual([]);
    expect(conflicting.enqueuedIn).toEqual([]);
    expect(await queueCounts()).toEqual(afterFirst);
    expect(await inboxOf(conflict.goalId)).toEqual([
      {
        seq: 1n,
        eventKey: "k8",
        sourceVersion: 8n,
        payloadHash: "h8",
        state: "attached",
        batchId: batch.runId,
      },
    ]);
    expect(await cursorOf(conflict.goalId, "conflict")).toBe(8n);
    expect(await batchesOf(conflict.goalId)).toHaveLength(1);
    expect(await tasksOf(conflict.owner.threadId)).toHaveLength(1);
    expect(await runsOf(conflict.owner.threadId)).toHaveLength(1);
    expect(await goalOf(conflict.goalId)).toEqual({ phase: "ready", nextSeq: 2n, generation: 1n });
    await expectOneRunContinue(batch.runId);
  });

  it("wakes the run only after the transaction commits, with the goal row unlocked", async () => {
    const g = await target("after-commit");
    const recorder = recordJobs({ probeGoals: [g.goalId] });
    const startedAt = Date.now();
    const result = await ingestAt(recorder.jobs).ingest(pageOf("feed", eventOf("8")));
    const batch = await openBatchOf(g.goalId);

    expect(result).toEqual({
      receipt: {
        sourceId: "feed",
        targets: [stored(g.goalId, [["k8", 1n]])],
      },
      committed: 8n,
      outcomes: [
        {
          goalId: g.goalId,
          disposition: "started",
          takeover: {
            kind: "run",
            runId: batch.runId,
            backupKey: runBackupKey(batch.runId, g.generation),
          },
        },
      ],
      wakeups: [batch.runId],
    });

    // At the moment enqueue ran, a second connection could take the goal row: the transaction
    // had committed and held no lock, and the run.continue job exists.
    expect(recorder.enqueues).toHaveLength(1);
    expect(recorder.enqueues[0]).toMatchObject({
      name: "run.continue",
      runId: batch.runId,
      key: runContinueKey(batch.runId),
      probed: [g.goalId],
      probeError: null,
    });
    expect(recorder.enqueues[0]!.at).toBeInstanceOf(Date);
    expect(recorder.enqueues[0]!.at.getTime()).toBeGreaterThanOrEqual(startedAt);
    await expectOneRunContinue(batch.runId);
    expect(await inboxOf(g.goalId)).toEqual([
      {
        seq: 1n,
        eventKey: "k8",
        sourceVersion: 8n,
        payloadHash: "h8",
        state: "attached",
        batchId: batch.runId,
      },
    ]);
    expect(await cursorOf(g.goalId)).toBe(8n);
  });
});
