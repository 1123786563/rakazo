import { randomUUID } from "node:crypto";
import type { GoalJobPayload, GoalJobStage, JobPublisher } from "@rakazo/adapter-kit";
import { goalJobKey } from "@rakazo/adapter-kit";
import { deferred } from "@rakazo/core/test-async";
import type { EventBinding, SourceEnvelope } from "@rakazo/db";
import { asSystem, createDb, lockGoalForWork, receiveIn } from "@rakazo/db";
import { unwrapJobPayload } from "@rakazo/logging";
import { Pool } from "pg";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { GraphileJobPublisher } from "../runs/wakeups/wakeup.js";
import type {
  StartBatch,
  StartBatchAfterCommit,
  StartBatchInput,
  StartBatchResult,
} from "./start-batch.js";
import { createStartBatch } from "./start-batch.js";

const databaseUrl = process.env.DATABASE_URL;
const describePostgres = process.env.VERIFY_DATABASE && databaseUrl ? describe : describe.skip;

type BackupRow = {
  key: string;
  identifier: string;
  queueName: string | null;
  payload: GoalJobPayload;
  runAt: Date;
  attempts: number;
  lastError: string | null;
};

type Owner = { userId: string; membershipId: string; threadId: string };

const START = new Date("2026-01-15T09:00:00.000Z");

/** The description a caller acts on after its transaction commits, or the refusal to start. */
const startedOf = (result: StartBatchResult): StartBatch => {
  if ("runId" in result) return result;
  throw new Error(`expected a started batch, the goal answered ${result.reason}`);
};

describePostgres("startBatchIn inside the caller's transaction", () => {
  const suffix = randomUUID();
  const organization = `goal-start-org-${suffix}`;
  const space = `goal-start-space-${suffix}`;
  const db = createDb(databaseUrl!);
  const system = asSystem(db.prisma);
  const reader = createDb(databaseUrl!);
  const readerSystem = asSystem(reader.prisma);
  const writerPool = new Pool({ connectionString: databaseUrl, max: 4 });
  const publisher = new GraphileJobPublisher(writerPool);
  const created = new Set<string>();
  let clock: Date = START;
  const { startBatchIn } = createStartBatch(publisher, () => clock);
  let botId = "";
  let connectionId = "";
  const userIds: string[] = [];
  /** How long a held caller's transaction waits on the test's own reads. */
  const TRANSACTION = { maxWait: 10_000, timeout: 20_000 };

  beforeEach(() => {
    clock = START;
  });

  // A member of the organization with a private chat of their own, so each goal's tasks and runs
  // are apart. The Space's founding member has none: its chat needs the bot made after them.
  const member = async (name: string, chat = true): Promise<Owner> => {
    const userId = `goal-start-${name}-${suffix}`;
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

  /** A goal in `generation` with one append source bound at epoch 1. */
  const scene = async (name: string, generation = 2n) => {
    const who = await member(name);
    const goalId = `goal-start-${name}-${suffix}`;
    await system.goal.create({
      data: {
        id: goalId,
        spaceId: space,
        ownerId: who.userId,
        membershipId: who.membershipId,
        botId,
        threadId: who.threadId,
        creationKey: `k-${goalId}`,
        creationHash: `hash-${goalId}`,
        instructionRef: `instruction-${goalId}`,
        policyRef: `policy-${goalId}`,
        generation,
      },
    });
    await system.goalSource.create({
      data: {
        goalId,
        sourceId: "feed",
        bindingRef: connectionId,
        routineId: null,
        mode: "append",
        epoch: 1n,
        enabled: true,
      },
    });
    const binding: EventBinding = { goalId, sourceId: "feed", epoch: "1" };
    return { who, goalId, binding };
  };

  const envelopeOf = (binding: EventBinding, eventKey: string): SourceEnvelope => ({
    goalId: binding.goalId,
    sourceId: binding.sourceId,
    sourceEpoch: binding.epoch,
    eventKey,
    kind: "change",
    receivedAt: "2026-01-15T09:00:00.000Z",
    payloadRef: "sha256:h1",
    payloadHash: "h1",
    stream: { mode: "append" },
  });

  /** The caller's transaction in the order the module names: lock, receive, start. */
  const start = (
    goalId: string,
    binding: EventBinding,
    eventKey: string,
    generation = "2",
    stage: GoalJobStage = "attempt",
  ): Promise<StartBatchResult> =>
    system.$transaction(async (tx) => {
      await lockGoalForWork(tx, goalId);
      await receiveIn(tx, binding, envelopeOf(binding, eventKey));
      return startBatchIn(tx, { goalId, eventKey, generation, stage });
    }, TRANSACTION);

  // Everything the transaction wrote, read back on a second pool that opened no transaction.
  const stateOf = async (who: Owner, goalId: string) => ({
    batches: await readerSystem.goalBatch.findMany({
      where: { goalId },
      orderBy: { batchId: "asc" },
    }),
    tasks: await readerSystem.task.findMany({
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
    runs: await readerSystem.run.findMany({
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
    inbox: await readerSystem.goalInbox.findMany({
      where: { goalId },
      orderBy: { seq: "asc" },
      select: { seq: true, state: true, batchId: true },
    }),
    goal: await readerSystem.goal.findUniqueOrThrow({
      where: { id: goalId },
      select: { phase: true, nextSeq: true },
    }),
  });

  async function rowsByKey(backupKey: string): Promise<BackupRow[]> {
    const result = await reader.pool.query<{
      key: string;
      identifier: string;
      queue_name: string | null;
      payload: unknown;
      run_at: Date;
      attempts: number;
      last_error: string | null;
    }>(
      `select j.key, t.identifier, q.queue_name, j.payload, j.run_at, j.attempts, j.last_error
       from graphile_worker._private_jobs j
       join graphile_worker._private_tasks t on t.id = j.task_id
       left join graphile_worker._private_job_queues q on q.id = j.job_queue_id
       where j.key = $1 order by j.id`,
      [backupKey],
    );
    return result.rows.map((row) => ({
      key: row.key,
      identifier: row.identifier,
      queueName: row.queue_name,
      payload: unwrapJobPayload(row.payload).payload as GoalJobPayload,
      runAt: new Date(row.run_at),
      attempts: row.attempts,
      lastError: row.last_error,
    }));
  }

  async function queueCounts(): Promise<{ total: number; runContinue: number }> {
    const result = await reader.pool.query<{ total: string; run_continue: string }>(
      `select count(*)::text as total,
              count(*) filter (where t.identifier = 'run.continue')::text as run_continue
       from graphile_worker._private_jobs j
       join graphile_worker._private_tasks t on t.id = j.task_id`,
    );
    const row = result.rows[0]!;
    return { total: Number(row.total), runContinue: Number(row.run_continue) };
  }

  /** The keys of every backup row of one stage and generation, whichever run it names. */
  async function recoveriesOf(stage: GoalJobStage, generation: string): Promise<string[]> {
    const result = await reader.pool.query<{ key: string; payload: unknown }>(
      `select j.key, j.payload
       from graphile_worker._private_jobs j
       join graphile_worker._private_tasks t on t.id = j.task_id
       where t.identifier = 'goal.recover'
       order by j.key`,
    );
    return result.rows
      .filter((row) => {
        const payload = unwrapJobPayload(row.payload).payload as GoalJobPayload;
        return payload.stage === stage && payload.generation === generation;
      })
      .map((row) => row.key);
  }

  /** Marks a stored row as one a crashed worker left behind, so a rewrite would show. */
  async function failAttempts(backupKey: string): Promise<void> {
    await reader.pool.query(
      "update graphile_worker._private_jobs set attempts = 2, last_error = 'earlier failure' where key = $1",
      [backupKey],
    );
  }

  beforeAll(async () => {
    await system.organization.create({
      data: { id: organization, name: "Goal start", slug: organization, createdAt: new Date() },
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
    const mine = [...created];
    created.clear();
    for (const backupKey of mine) await publisher.cancel(backupKey);
  });

  afterAll(async () => {
    await publisher.close();
    await reader.prisma.$disconnect();
    await reader.pool.end();
    await writerPool.end();
    try {
      await system.goal.deleteMany({ where: { spaceId: space } });
      await system.organization.deleteMany({ where: { id: organization } });
      await system.user.deleteMany({ where: { id: { in: userIds } } });
    } finally {
      await db.prisma.$disconnect();
      await db.pool.end();
    }
  });

  it("opens one batch and registers its backup in the caller's transaction, and hands back only what to do after commit", async () => {
    const { who, goalId, binding } = await scene("good");
    const before = await queueCounts();
    const result = startedOf(
      await system.$transaction(async (tx) => {
        await lockGoalForWork(tx, goalId);
        await receiveIn(tx, binding, envelopeOf(binding, "k1"));
        return startBatchIn(tx, { goalId, eventKey: "k1", generation: "2", stage: "attempt" });
      }, TRANSACTION),
    );
    created.add(result.backupKey);
    // The description a caller acts on after its commit: identifiers only.
    const afterCommit: StartBatchAfterCommit = {
      confirm: { goalId, eventKey: "k1" },
      wakeRun: result.runId,
    };
    expect(result).toEqual({
      runId: result.runId,
      backupKey: goalJobKey({ stage: "attempt", workId: result.runId, generation: "2" }).key,
      afterCommit,
    });
    // Identifiers only: the description crosses a JSON boundary as it is.
    expect(JSON.parse(JSON.stringify(result.afterCommit))).toEqual(result.afterCommit);

    const after = await stateOf(who, goalId);
    const taskId = after.tasks[0]!.id;
    expect(after).toEqual({
      batches: [
        { goalId, batchId: result.runId, runId: result.runId, generation: 2n, state: "open" },
      ],
      tasks: [
        {
          id: taskId,
          spaceId: space,
          botId,
          threadId: who.threadId,
          userId: who.userId,
          prompt: `goal:${goalId}`,
          status: "queued",
        },
      ],
      runs: [
        {
          id: result.runId,
          spaceId: space,
          botId,
          threadId: who.threadId,
          taskId,
          userId: who.userId,
          status: "queued",
          trigger: "goal",
        },
      ],
      inbox: [{ seq: 1n, state: "attached", batchId: result.runId }],
      goal: { phase: "ready", nextSeq: 2n },
    });

    expect(await rowsByKey(result.backupKey)).toEqual([
      {
        key: result.backupKey,
        identifier: "goal.recover",
        queueName: null,
        payload: { version: 1, stage: "attempt", workId: result.runId, generation: "2" },
        runAt: new Date(clock.getTime() + 330 * 1000),
        attempts: 0,
        lastError: null,
      },
    ]);
    const queue = await queueCounts();
    expect(queue.total).toBe(before.total + 1);
    expect(queue.runContinue).toBe(before.runContinue);
  });

  it("shows another connection nothing of the receipt, the batch or the backup before the transaction commits", async () => {
    const { who, goalId, binding } = await scene("held");
    const before = await queueCounts();
    const written = deferred<StartBatch>();
    const release = deferred<void>();
    const pending = system.$transaction(async (tx) => {
      await lockGoalForWork(tx, goalId);
      await receiveIn(tx, binding, envelopeOf(binding, "k1"));
      const opened = startedOf(
        await startBatchIn(tx, { goalId, eventKey: "k1", generation: "2", stage: "attempt" }),
      );
      written.resolve(opened);
      await release.promise;
      return opened;
    }, TRANSACTION);
    pending.catch(() => undefined);
    const result = await Promise.race([
      written.promise,
      pending.then(() => {
        throw new Error("the transaction ended before startBatchIn returned");
      }),
    ]);
    created.add(result.backupKey);

    // While the transaction is held open, another connection sees none of its writes.
    expect(await stateOf(who, goalId)).toEqual({
      batches: [],
      tasks: [],
      runs: [],
      inbox: [],
      goal: { phase: "idle", nextSeq: 1n },
    });
    expect(await rowsByKey(result.backupKey)).toEqual([]);
    expect(await queueCounts()).toEqual(before);

    release.resolve();
    expect(startedOf(await pending)).toEqual(result);
    expect((await stateOf(who, goalId)).batches).toEqual([
      { goalId, batchId: result.runId, runId: result.runId, generation: 2n, state: "open" },
    ]);
    expect(await rowsByKey(result.backupKey)).toMatchObject([
      { key: result.backupKey, identifier: "goal.recover" },
    ]);
    expect(await queueCounts()).toEqual({
      total: before.total + 1,
      runContinue: before.runContinue,
    });
  });

  it("rolls the receipt, the task, the run and the batch back when registering the backup fails", async () => {
    const { who, goalId, binding } = await scene("rollback");
    const failure = new Error("backup insert failed");
    const calls: string[] = [];
    const failing = {
      enqueueIn: async () => {
        calls.push("enqueueIn");
        throw failure;
      },
      cancelIn: async () => {
        calls.push("cancelIn");
      },
    };
    const before = await queueCounts();
    const recoveriesBefore = await recoveriesOf("attempt", "2");
    const work = system.$transaction(async (tx) => {
      await lockGoalForWork(tx, goalId);
      await receiveIn(tx, binding, envelopeOf(binding, "k1"));
      return createStartBatch(failing, () => clock).startBatchIn(tx, {
        goalId,
        eventKey: "k1",
        generation: "2",
        stage: "attempt",
      });
    }, TRANSACTION);
    await expect(work).rejects.toBe(failure);
    expect(calls).toEqual(["enqueueIn"]);

    expect(await stateOf(who, goalId)).toEqual({
      batches: [],
      tasks: [],
      runs: [],
      inbox: [],
      goal: { phase: "idle", nextSeq: 1n },
    });
    expect(await queueCounts()).toEqual(before);
    expect(await recoveriesOf("attempt", "2")).toEqual(recoveriesBefore);
  });

  it("reports a backup insert that Postgres itself refuses and commits none of the four writes", async () => {
    const { who, goalId, binding } = await scene("refused");
    // The statement the publisher would send, except that Postgres refuses a job allowed no
    // attempt at all. The transaction is left aborted: every later statement, a commit included,
    // fails with it.
    const refused: Pick<JobPublisher, "enqueueIn" | "cancelIn"> = {
      enqueueIn: async (tx, job) => {
        await tx.$executeRawUnsafe(
          `select graphile_worker.add_job($1::text, $2::json, queue_name => $3::text,
             run_at => $4::timestamptz, max_attempts => $5::int, job_key => $6::text)`,
          job.name,
          JSON.stringify(job.payload),
          job.queueName ?? null,
          job.availableAt?.toISOString() ?? null,
          0,
          job.replaceKey ?? null,
        );
      },
      cancelIn: async () => {},
    };
    const before = await queueCounts();
    const work = system.$transaction(async (tx) => {
      await lockGoalForWork(tx, goalId);
      await receiveIn(tx, binding, envelopeOf(binding, "k1"));
      return createStartBatch(refused, () => clock).startBatchIn(tx, {
        goalId,
        eventKey: "k1",
        generation: "2",
        stage: "attempt",
      });
    }, TRANSACTION);
    // The refusal reaches the caller, so it cannot confirm the event.
    await expect(work).rejects.toThrow(/violates check constraint "jobs_max_attempts_check"/);
    expect(await stateOf(who, goalId)).toEqual({
      batches: [],
      tasks: [],
      runs: [],
      inbox: [],
      goal: { phase: "idle", nextSeq: 1n },
    });
    expect(await queueCounts()).toEqual(before);
  });

  it("refuses a blank event key before anything is written, even when a ready event waits", async () => {
    const { who, goalId, binding } = await scene("blank");
    const before = await queueCounts();
    // Caught inside the transaction: a refusal that comes first leaves nothing to commit.
    await system.$transaction(async (tx) => {
      await lockGoalForWork(tx, goalId);
      await receiveIn(tx, binding, envelopeOf(binding, "k1"));
      await expect(
        startBatchIn(tx, { goalId, eventKey: "", generation: "2", stage: "attempt" }),
      ).rejects.toThrow(TypeError);
      // A value that is not a string at all is refused the same way, still before any write.
      await expect(
        startBatchIn(tx, {
          goalId,
          eventKey: undefined as unknown as string,
          generation: "2",
          stage: "attempt",
        }),
      ).rejects.toThrow(TypeError);
    }, TRANSACTION);
    expect(await stateOf(who, goalId)).toEqual({
      batches: [],
      tasks: [],
      runs: [],
      inbox: [{ seq: 1n, state: "ready", batchId: null }],
      goal: { phase: "idle", nextSeq: 2n },
    });
    expect(await queueCounts()).toEqual(before);
  });

  it("leaves nothing behind when the stage is refused after the batch was written", async () => {
    const { who, goalId, binding } = await scene("stage");
    const before = await queueCounts();
    const work = system.$transaction(async (tx) => {
      await lockGoalForWork(tx, goalId);
      await receiveIn(tx, binding, envelopeOf(binding, "k1"));
      return startBatchIn(tx, {
        goalId,
        eventKey: "k1",
        generation: "2",
        stage: "hourly" as GoalJobStage,
      });
    }, TRANSACTION);
    await expect(work).rejects.toThrow(TypeError);
    expect(await stateOf(who, goalId)).toEqual({
      batches: [],
      tasks: [],
      runs: [],
      inbox: [],
      goal: { phase: "idle", nextSeq: 1n },
    });
    expect(await queueCounts()).toEqual(before);
  });

  it("answers noWork and registers no backup when no event of the goal may run", async () => {
    const { who, goalId } = await scene("empty");
    const before = await queueCounts();
    const result = await system.$transaction(async (tx) => {
      await lockGoalForWork(tx, goalId);
      return startBatchIn(tx, { goalId, eventKey: "k1", generation: "2", stage: "attempt" });
    }, TRANSACTION);
    expect(result).toEqual({ code: "noWork", reason: "nothing_ready" });
    expect(await stateOf(who, goalId)).toEqual({
      batches: [],
      tasks: [],
      runs: [],
      inbox: [],
      goal: { phase: "idle", nextSeq: 1n },
    });
    expect(await queueCounts()).toEqual(before);
  });

  it("answers noWork for another generation than the goal's and registers no backup", async () => {
    const { who, goalId, binding } = await scene("stale");
    const before = await queueCounts();
    const result = await start(goalId, binding, "k1", "1");
    expect(result).toEqual({ code: "noWork", reason: "stale_generation" });
    expect(await stateOf(who, goalId)).toEqual({
      batches: [],
      tasks: [],
      runs: [],
      inbox: [{ seq: 1n, state: "ready", batchId: null }],
      goal: { phase: "idle", nextSeq: 2n },
    });
    expect(await queueCounts()).toEqual(before);
  });

  it("answers noWork while a batch is open and leaves its batch and backup as they were", async () => {
    const { who, goalId, binding } = await scene("open");
    const before = await queueCounts();
    const first = startedOf(await start(goalId, binding, "k1"));
    created.add(first.backupKey);
    // As a crashed worker would leave the row, before the clock the next calls see.
    await failAttempts(first.backupKey);
    const held = await rowsByKey(first.backupKey);
    clock = new Date(START.getTime() + 60_000);

    // The same event delivered again, and another event: the open batch holds the goal.
    expect(await start(goalId, binding, "k1")).toEqual({ code: "noWork", reason: "batch_open" });
    expect(await start(goalId, binding, "k2")).toEqual({ code: "noWork", reason: "batch_open" });

    expect(await stateOf(who, goalId)).toEqual({
      batches: [
        { goalId, batchId: first.runId, runId: first.runId, generation: 2n, state: "open" },
      ],
      tasks: [
        expect.objectContaining({
          threadId: who.threadId,
          prompt: `goal:${goalId}`,
          status: "queued",
        }),
      ],
      runs: [
        expect.objectContaining({
          id: first.runId,
          threadId: who.threadId,
          status: "queued",
          trigger: "goal",
        }),
      ],
      inbox: [
        { seq: 1n, state: "attached", batchId: first.runId },
        { seq: 2n, state: "ready", batchId: null },
      ],
      goal: { phase: "ready", nextSeq: 3n },
    });
    expect(await rowsByKey(first.backupKey)).toEqual(held);
    expect(await queueCounts()).toEqual({
      total: before.total + 1,
      runContinue: before.runContinue,
    });
  });

  it("names the stage and generation the caller passed in the backup key and payload", async () => {
    const { goalId, binding } = await scene("stages", 3n);
    const result = startedOf(
      await system.$transaction(async (tx) => {
        await lockGoalForWork(tx, goalId);
        await receiveIn(tx, binding, envelopeOf(binding, "k1"));
        const inputs: StartBatchInput = {
          goalId,
          eventKey: "k1",
          generation: "3",
          stage: "delivery",
        };
        return startBatchIn(tx, inputs);
      }, TRANSACTION),
    );
    created.add(result.backupKey);
    expect(result.backupKey).toBe(
      goalJobKey({ stage: "delivery", workId: result.runId, generation: "3" }).key,
    );
    expect(await rowsByKey(result.backupKey)).toMatchObject([
      {
        key: result.backupKey,
        identifier: "goal.recover",
        payload: { version: 1, stage: "delivery", workId: result.runId, generation: "3" },
        runAt: new Date(clock.getTime() + 330 * 1000),
      },
    ]);
    expect(result.afterCommit).toEqual({
      confirm: { goalId, eventKey: "k1" },
      wakeRun: result.runId,
    });
  });
});
