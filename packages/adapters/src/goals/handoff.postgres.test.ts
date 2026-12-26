import { randomUUID } from "node:crypto";
import type { JobPublisher } from "@rakazo/adapter-kit";
import { goalJobKey } from "@rakazo/adapter-kit";
import { deferred } from "@rakazo/core/test-async";
import { asSystem, createDb, finalizeGoalRun, lockGoalForWork } from "@rakazo/db";
import { unwrapJobPayload } from "@rakazo/logging";
import { Pool } from "pg";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { GraphileJobPublisher } from "../runs/wakeups/wakeup.js";
import type { PageEvent, PageProtection, VerifiedPage } from "./fanout.js";
import { createHandoff } from "./handoff.js";
import { createPageIngest } from "./ingest.js";

const databaseUrl = process.env.DATABASE_URL;
const describePostgres = process.env.VERIFY_DATABASE && databaseUrl ? describe : describe.skip;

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
  let connectionId = "";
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
    await system.$transaction(async (tx) => {
      await tx.run.update({
        where: { id: runId },
        data: {
          status: "running",
          leaseOwner: "worker",
          leaseFence: 4,
          leaseExpiresAt: new Date(Date.now() + 300000),
        },
      });
      await tx.goal.update({ where: { id: goalId }, data: { phase: "running" } });
    });
    return { goalId, threadId: owner.threadId, batchId, runId, holder: "worker", leaseFence: 4 };
  };
  type First = Awaited<ReturnType<typeof begin>>;
  const finish = (
    first: First,
    options: { beforeLock?: () => Promise<void>; rollback?: boolean; publisher?: Jobs } = {},
  ) =>
    system.$transaction(
      async (tx) => {
        await options.beforeLock?.();
        if (!(await lockGoalForWork(tx, first.goalId))) return undefined;
        const closed = await finalizeGoalRun(tx, first, {
          stepKey: "finish",
          artifactRef: "result",
          digest: "digest",
        });
        const next = await createHandoff(options.publisher ?? jobs, now).closeAndHandoffIn(
          tx,
          closed,
        );
        if (options.rollback) throw new Error("abort finish");
        return next;
      },
      { timeout: 15000 },
    );
  const state = async ({ goalId, threadId }: First) => ({
    goal: await readSystem.goal.findUniqueOrThrow({
      where: { id: goalId },
      select: { phase: true, checkpointVersion: true, generation: true },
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
      select: { batchId: true, version: true, progress: true },
    }),
    runs: await readSystem.run.count({ where: { threadId } }),
    tasks: await readSystem.task.count({ where: { threadId } }),
  });
  for (const window of ["beforeLock", "afterCommit"] as const) {
    it(`binds e3 once and protects the sole successor when it arrives ${window}`, async () => {
      const first = await begin(window);
      const gate = deferred<void>();
      const entered = deferred<void>();
      const closing = finish(first, {
        beforeLock: async () => {
          entered.resolve();
          await gate.promise;
        },
      });
      await Promise.race([entered.promise, closing]);
      try {
        if (window === "beforeLock") {
          await late();
          await vi.waitFor(async () =>
            expect((await state(first)).inbox[1]).toMatchObject({
              eventKey: "e3",
              state: "ready",
              batchId: null,
            }),
          );
        }
      } finally {
        gate.resolve();
      }
      const next = await closing;
      if (window === "afterCommit") {
        expect(next).toBeUndefined();
        expect((await state(first)).goal.phase).toBe("idle");
        await late();
      }
      const saved = await state(first);
      expect(saved.inbox.filter((row) => row.state === "ready")).toEqual([]);
      expect(saved.batches).toHaveLength(2);
      const successor = saved.batches[1]!;
      const id = successor.runId;
      if (!id) throw new Error("Missing successor");
      expect(id).not.toBe(first.runId);
      if (window === "beforeLock") expect(next).toBe(id);
      expect(saved).toMatchObject({
        goal: { phase: "ready", checkpointVersion: 1n },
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
    });
  }
  it("returns to idle without an empty task, run or batch", async () => {
    const first = await begin("empty");
    expect(await finish(first)).toBeUndefined();
    expect(await state(first)).toMatchObject({
      goal: { phase: "idle" },
      batches: [{ state: "closed" }],
      tasks: 1,
      runs: 1,
    });
  });
  it("refuses to finish while the goal is still ready", async () => {
    const first = await begin("ready-fence");
    await system.goal.update({ where: { id: first.goalId }, data: { phase: "ready" } });
    await late();
    const before = await state(first);
    const backupKeys = [...created];
    await expect(finish(first)).rejects.toMatchObject({ name: "StaleCheckpointError" });
    expect(await state(first)).toEqual(before);
    expect([...created]).toEqual(backupKeys);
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
    const closed = await system.$transaction(
      async (tx) => {
        if (!(await lockGoalForWork(tx, first.goalId))) throw new Error("Goal not workable");
        return finalizeGoalRun(tx, first, {
          stepKey: "finish",
          artifactRef: "result",
          digest: "digest",
        });
      },
      { timeout: 15000 },
    );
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
        if (!(await lockGoalForWork(tx, first.goalId))) throw new Error("Goal not workable");
        return createHandoff(jobs, now).closeAndHandoffIn(tx, closed);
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
    expect(await finish(first)).toBeUndefined();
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
});
