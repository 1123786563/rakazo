import { execFile, spawn } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { once } from "node:events";
import { appendFile, mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import type { MessagingSurface } from "@rakazo/adapter-kit";
import { goalJobKey } from "@rakazo/adapter-kit";
import {
  createRunRuntime,
  GraphileJobPublisher,
  GraphileJobWorkerHost,
  InMemoryRealtimeFanout,
} from "@rakazo/adapters";
import { createPageIngest } from "@rakazo/adapters/goal-replay";
import { deferred } from "@rakazo/core/test-async";
import {
  asSystem,
  createDb,
  createGoalDb,
  createPool,
  createThreadEvents,
  deliveryWorkId,
  provisionMessagingIdentity,
  runAsSystem,
  runAsTenant,
} from "@rakazo/db";
import { prepareQuoteSnapshotKeys, storeQuoteSnapshotIn } from "@rakazo/db/goal-quote-snapshot";
import { markResultReadIn } from "@rakazo/db/goal-read-position";
import { unwrapJobPayload } from "@rakazo/logging";
import { afterAll, expect, it, vi } from "vitest";

type ExitPoint = "afterInbox" | "afterCheckpoint" | "beforeDelivery";
type Reader = Pick<ReturnType<typeof createDb>["prisma"], "$queryRaw">;
type ExitObservation = {
  exitPoint: ExitPoint;
  observedAtMs: number;
  backupRunAtMs: number | null;
  leaseExpiresAtMs: number | null;
};

async function databaseTime(reader: Reader) {
  const [{ now }] = await reader.$queryRaw<[{ now: Date }]>`SELECT clock_timestamp() AS now`;
  return now;
}

async function observeExit(
  reader: Reader,
  exitPoint: ExitPoint,
  runId: string,
  backupKey: string,
): Promise<ExitObservation> {
  const rows = await reader.$queryRaw<Omit<ExitObservation, "exitPoint">[]>`SELECT
       floor(extract(epoch from clock_timestamp()) * 1000)::float8 AS "observedAtMs",
       floor(extract(epoch from job.run_at) * 1000)::float8 AS "backupRunAtMs",
       floor(extract(epoch from run."leaseExpiresAt") * 1000)::float8 AS "leaseExpiresAtMs"
     FROM runs AS run
     LEFT JOIN graphile_worker._private_jobs AS job ON job.key = ${backupKey}
     WHERE run.id = ${runId}`;
  expect(rows).toHaveLength(1);
  const [row] = rows;
  return { exitPoint, ...row! };
}

function originalDeadline(observation: ExitObservation): number {
  const { exitPoint, observedAtMs, backupRunAtMs, leaseExpiresAtMs } = observation;
  expect(backupRunAtMs).not.toBeNull();
  expect(backupRunAtMs!).toBeGreaterThan(observedAtMs);
  if (exitPoint === "afterInbox") expect(leaseExpiresAtMs).toBeNull();
  if (exitPoint === "afterCheckpoint") {
    expect(leaseExpiresAtMs).not.toBeNull();
    expect(leaseExpiresAtMs!).toBeGreaterThan(observedAtMs);
    expect(backupRunAtMs!).toBeGreaterThan(leaseExpiresAtMs!);
  }
  return backupRunAtMs!;
}

async function clearOwnedAttemptBackups(
  client: ReturnType<typeof createDb>["prisma"],
  publisher: GraphileJobPublisher,
  goalIds: string[],
) {
  const batches = await client.goalBatch.findMany({
    where: { goalId: { in: goalIds } },
    select: { goalId: true, runId: true, generation: true },
  });
  // Page jobs use the goal id and batch jobs use the Run id. Account for both
  // after the worker stops, without cancelling any other generation.
  const removed: { goalId: string; workId: string; key: string; runAt: Date }[] = [];
  for (const { goalId, runId, generation } of batches) {
    for (const workId of [goalId, runId]) {
      if (!workId) continue;
      const { key } = goalJobKey({ stage: "attempt", workId, generation: String(generation) });
      const [job] = await client.$queryRaw<Array<{ runAt: Date; lockedAt: Date | null }>>`
        SELECT run_at AS "runAt", locked_at AS "lockedAt" FROM graphile_worker._private_jobs WHERE key = ${key}
      `;
      if (!job) continue;
      expect(job.lockedAt).toBeNull();
      await publisher.cancel(key);
      removed.push({ goalId, workId, key, runAt: job.runAt });
    }
  }
  return removed;
}

function databaseUrlFor(url: string, name: string) {
  const result = new URL(url);
  result.pathname = `/${name}`;
  return result.href;
}

async function withRecoveryDatabase(run: (env: NodeJS.ProcessEnv) => Promise<void>) {
  expect(process.env.VERIFY_DATABASE).toBe("1");
  const ownerUrl = process.env.DATABASE_MIGRATION_URL!;
  // The integration harness has already created a pristine migrated copy for this file.
  const template = new URL(ownerUrl).pathname.slice(1);
  if (!/^[a-zA-Z0-9_]+$/.test(template)) throw new Error("Invalid integration database name");
  // Keep siblings in the harness's cleanup namespace, even if the parent exits.
  const suffix = randomUUID().replaceAll("-", "");
  const name = /_[a-f0-9]{21}$/.test(template)
    ? template.slice(0, -21) + suffix.slice(0, 21)
    : `c35_${suffix}`;
  const admin = createPool(databaseUrlFor(ownerUrl, "postgres"));
  try {
    await admin.query(`CREATE DATABASE "${name}" TEMPLATE "${template}"`);
    try {
      await admin.query(`ALTER DATABASE "${name}" SET timezone TO 'UTC'`);
      await run({
        ...process.env,
        DATABASE_URL: databaseUrlFor(process.env.DATABASE_URL!, name),
        DATABASE_MIGRATION_URL: databaseUrlFor(ownerUrl, name),
        REALTIME_DATABASE_URL: databaseUrlFor(process.env.REALTIME_DATABASE_URL!, name),
      });
    } finally {
      await admin.query(`DROP DATABASE "${name}" WITH (FORCE)`);
      expect(
        (await admin.query("SELECT 1 FROM pg_database WHERE datname=$1", [name])).rows,
      ).toEqual([]);
    }
  } finally {
    await admin.end();
  }
}

const ingestChild = `
import { createApp } from "@rakazo/api/app";
import { createPageIngest } from "@rakazo/adapters/goal-replay";
const { sourceId, dataDir } = JSON.parse(process.argv[1]);
const app = await createApp({
  dataDir,
  databaseUrl: process.env.DATABASE_URL,
  wakeupDriver: "graphile",
  sandboxProvider: "fake",
  agentRuntime: "scripted",
  encryptionKey: "c35-isolated-fixture",
  webOrigin: "http://127.0.0.1:5173",
  authUrl: "http://127.0.0.1:5173",
});
const ingest = createPageIngest(app.prisma, {
  enqueueIn: app.jobs.enqueueIn.bind(app.jobs),
  cancelIn: app.jobs.cancelIn.bind(app.jobs),
  async enqueue(job) {
    if (job.name !== "run.continue") throw new Error("Unexpected job " + job.name);
    process.send(job.payload.runId);
    await new Promise(() => {});
  },
}, { stage: "attempt", timeoutSeconds: 300, marginSeconds: 30 });
await ingest.ingest({ sourceId, events: [{
  eventKey: "c35-observation",
  kind: "change",
  stream: { mode: "append" },
  receivedAt: new Date().toISOString(),
  payloadHash: "c35-fixture",
}] });
throw new Error("Ingest returned without parking at the committed wake");
`;

async function receiveOnce(
  prisma: ReturnType<typeof createDb>["prisma"],
  session: { spaceId: string; userId: string },
  goalId: string,
) {
  const inspect = asSystem(prisma);
  const result = await createGoalDb(prisma).goals.get(session, { goalId });
  expect(result).toMatchObject({ unchanged: false, snapshot: { id: goalId, phase: "idle" } });
  const goal = await inspect.goal.findUniqueOrThrow({ where: { id: goalId } });
  expect(goal.resultVersion).toBe(1n);
  expect(await inspect.goalCheckpoint.count({ where: { goalId } })).toBe(1);
  const commandId = randomUUID();
  const receive = () =>
    runAsTenant(session, () =>
      prisma.$transaction((tx) =>
        markResultReadIn(tx, { ...session, goalId }, String(goal.resultVersion), commandId),
      ),
    );
  const receipt = await receive();
  expect(receipt).toMatchObject({ resultVersion: 1n, advanced: true, replayed: false });
  expect(await receive()).toEqual({ ...receipt, replayed: true });
  const rows = await inspect.goalJournal.findMany({
    where: { goalId, disposition: "read" },
    select: { actorKind: true, subjectRef: true, createdAt: true },
  });
  expect(rows).toMatchObject([{ actorKind: "member", subjectRef: "result:1" }]);
  return {
    commandId,
    resultVersion: String(receipt.resultVersion),
    count: rows.length,
    confirmedAt: rows[0]!.createdAt,
  };
}

async function recoverInbox(env: NodeJS.ProcessEnv) {
  const reader = createDb(env.DATABASE_URL!, { poolMax: 2 });
  const db = asSystem(reader.prisma);
  const dataDir = await mkdtemp(join(tmpdir(), "rakazo-c35-inbox-"));
  const address = `${randomUUID()}@example.test`;
  let child: ReturnType<typeof spawn> | undefined;
  try {
    const { spaceId, userId, botId } = await provisionMessagingIdentity(db, {
      provider: "email",
      address,
    });
    const membership = await db.spaceMember.findUniqueOrThrow({
      where: { spaceId_userId: { spaceId, userId } },
    });
    const thread = await db.thread.create({
      data: { spaceId, userId, memberBotId: botId, memberUserId: userId },
    });
    const binding = await db.connection.create({
      data: {
        spaceId,
        userId,
        connectorId: "mail",
        provider: "imap",
        displayName: "Inbox",
        status: "connected",
      },
    });
    const goalIds: string[] = Array.from({ length: 6 }, () => randomUUID());
    const sources = new Map(goalIds.map((goalId) => [goalId, randomUUID()]));
    for (const goalId of goalIds) {
      await db.goal.create({
        data: {
          id: goalId,
          spaceId,
          ownerId: userId,
          membershipId: membership.id,
          botId,
          threadId: thread.id,
          creationKey: goalId,
          creationHash: "c35-fixture",
          instructionRef: "offline",
          policyRef: "read",
          generation: 7n,
        },
      });
      await db.goalSource.create({
        data: { goalId, sourceId: sources.get(goalId)!, bindingRef: binding.id, mode: "append" },
      });
    }
    const observations: (Awaited<ReturnType<typeof observeExit>> & {
      goalId: string;
      runId: string;
      batchId: string;
      backupKey: string;
      inboxRecordedAt: Date;
      commitObservedAt: Date;
      exitedAt: Date;
      childPid: number | undefined;
    })[] = [];
    for (const goalId of goalIds) {
      const started = startChild(
        process.execPath,
        [(await childBundles).ingest, JSON.stringify({ sourceId: sources.get(goalId), dataDir })],
        env,
      );
      child = started.child;
      const exited = started.exited;
      await Promise.race([
        once(child, "message", { signal: AbortSignal.timeout(45_000) }),
        exited.then(([code, signal]) => {
          throw new Error(`Ingest exited before commit: ${code}/${signal}`);
        }),
      ]);
      const commitObservedAt = await databaseTime(db);
      const childPid = child.pid;
      expect(child.kill("SIGKILL")).toBe(true);
      expect(await exited).toEqual([null, "SIGKILL"]);
      const exitedAt = await databaseTime(db);
      const batch = await db.goalBatch.findFirstOrThrow({ where: { goalId, state: "open" } });
      expect(batch.generation).toBe(7n);
      const inbox = await db.goalInbox.findMany({ where: { goalId, eventKey: "c35-observation" } });
      expect(inbox).toHaveLength(1);
      const run = await db.run.findUniqueOrThrow({ where: { id: batch.runId! } });
      expect(run).toMatchObject({ status: "queued", leaseOwner: null, leaseExpiresAt: null });
      const backup = goalJobKey({ stage: "attempt", workId: run.id, generation: "7" });
      const observed = await observeExit(db, "afterInbox", run.id, backup.key);
      const runAt = originalDeadline(observed);
      expect(runAt - observed.observedAtMs).toBeLessThanOrEqual(330_000);
      observations.push({
        goalId,
        runId: run.id,
        batchId: batch.batchId,
        backupKey: backup.key,
        inboxRecordedAt: inbox[0]!.receivedAt,
        commitObservedAt,
        exitedAt,
        childPid,
        ...observed,
      });
    }
    const realtime = new InMemoryRealtimeFanout();
    const jobs = new GraphileJobPublisher(reader.pool);
    const host = createRunRuntime(
      {
        dataDir,
        defaultProvider: "fake",
        defaultModel: "example",
        webOrigin: "http://localhost:5173",
        encryptionKey: "test-key",
      } as Parameters<typeof createRunRuntime>[0],
      { stack: { connector: {} }, integrationSettings: {} } as unknown as Parameters<
        typeof createRunRuntime
      >[1],
      {
        prisma: reader.prisma,
        jobs,
        events: createThreadEvents(reader.prisma, realtime),
        realtime,
        runtime: {
          run() {
            throw new Error("unexpected model call");
          },
        },
        pageRevisionRuntime: {},
        billingEnabled: true,
        goalTrial: {
          spaceId,
          producer: 1,
          api: 1,
          worker: 1,
          allowedTools: ["read"],
          async read() {
            return { quoteMicros: "12345" };
          },
        },
      } as unknown as Parameters<typeof createRunRuntime>[2],
    );
    const control = observations.pop()!;
    await jobs.cancel(control.backupKey);
    const processed = new Map<
      string,
      { recoveredAtMs: number; confirmedAt: Date; appliedCount: number }
    >();
    const unexpectedJobs: string[] = [];
    const worker = new GraphileJobWorkerHost(reader.pool, { concurrency: 1, pollInterval: 250 });
    try {
      await worker.start({
        ...host.jobHandlers,
        "goal.recover": async (payload) => {
          const sample = observations.find(({ runId }) => runId === payload.workId);
          if (!sample) {
            if (
              payload.stage === "attempt" &&
              payload.generation === "7" &&
              goalIds.includes(payload.workId)
            )
              return host.jobHandlers["goal.recover"]!(payload);
            const unexpected = JSON.stringify(payload);
            unexpectedJobs.push(unexpected);
            throw new Error(`Unexpected inbox recovery job: ${unexpected}`);
          }
          const [claim] = await db.$queryRaw<Array<{ now: number; due: number }>>`
            SELECT extract(epoch FROM clock_timestamp())::float8 * 1000 AS now,
                   floor(extract(epoch FROM run_at) * 1000)::float8 AS due
              FROM graphile_worker._private_jobs
              WHERE key = ${sample.backupKey} AND locked_at IS NOT NULL AND attempts = 1
          `;
          expect(claim?.due).toBe(sample.backupRunAtMs);
          expect(claim!.now).toBeGreaterThanOrEqual(claim!.due);
          await host.jobHandlers["goal.recover"]!(payload);
          const run = await db.run.findUniqueOrThrow({ where: { id: sample.runId } });
          expect(run).toMatchObject({ status: "completed", leaseFence: 1 });
          expect(await db.goal.findUniqueOrThrow({ where: { id: sample.goalId } })).toMatchObject({
            resultVersion: 1n,
          });
          const confirmation = await observeAppliedInput(db, sample);
          processed.set(sample.runId, { recoveredAtMs: claim!.now, ...confirmation });
        },
      });
      const deadline =
        Math.max(...observations.map(({ backupRunAtMs }) => backupRunAtMs!)) + 45_000;
      while (processed.size < observations.length) {
        if (Date.now() >= deadline)
          throw new Error("Graphile did not recover all five inbox batches");
        await delay(250);
      }
      let controlCheckedAtMs: number;
      for (;;) {
        const [clock] = await db.$queryRaw<Array<{ now: number }>>`
          SELECT extract(epoch FROM clock_timestamp())::float8 * 1000 AS now
        `;
        if (clock!.now >= control.backupRunAtMs! + 3000) {
          controlCheckedAtMs = clock!.now;
          break;
        }
        await delay(250);
      }
      expect(await db.run.findUniqueOrThrow({ where: { id: control.runId } })).toMatchObject({
        status: "queued",
        leaseFence: 0,
      });
      expect(await db.goalCheckpoint.count({ where: { goalId: control.goalId } })).toBe(0);
      const timeline = [];
      for (const sample of observations)
        timeline.push({
          ...sample,
          ...processed.get(sample.runId),
          receipt: await receiveOnce(reader.prisma, { spaceId, userId }, sample.goalId),
        });
      expect(
        await db.goalJournal.count({
          where: { goalId: control.goalId, disposition: "read" },
        }),
      ).toBe(0);
      if (process.env.C35_INBOX_TIMELINE) {
        await writeFile(
          process.env.C35_INBOX_TIMELINE,
          JSON.stringify({ timeline, control, controlCheckedAtMs }, null, 2),
        );
      }
    } finally {
      await worker.stop();
      const removed = await clearOwnedAttemptBackups(db, jobs, goalIds);
      if (process.env.C35_INBOX_TIMELINE)
        await writeFile(
          `${process.env.C35_INBOX_TIMELINE}.cleanup`,
          JSON.stringify(removed, null, 2),
        );
      host.disposeGoalWakes();
      await realtime.close();
      await jobs.close();
      expect(unexpectedJobs).toEqual([]);
    }
  } finally {
    if (child && child.exitCode === null && child.signalCode === null) {
      const exited = once(child, "exit");
      child.kill("SIGKILL");
      await exited;
    }
    await reader.prisma.$disconnect();
    await reader.pool.end();
    await rm(dataDir, { recursive: true, force: true });
  }
}

type CheckpointFixture = {
  api: ReturnType<typeof createDb>;
  worker: ReturnType<typeof createDb>;
  inspect: ReturnType<typeof createDb>["prisma"];
  jobs: GraphileJobPublisher;
  dataDir: string;
  env: NodeJS.ProcessEnv;
};

async function quoteFixture(api: CheckpointFixture["api"]) {
  const address = `${randomUUID()}@example.test`;
  const { spaceId, userId, botId } = await runAsSystem("prepare goal runtime fixture", () =>
    provisionMessagingIdentity(api.prisma, { provider: "email", address }),
  );
  const db = asSystem(api.prisma);
  const { id: membershipId } = await db.spaceMember.findUniqueOrThrow({
    where: { spaceId_userId: { spaceId, userId } },
  });
  const { id: threadId } = await db.thread.create({
    data: { spaceId, userId, memberBotId: botId, memberUserId: userId },
  });
  const { id: bindingRef } = await db.connection.create({
    data: {
      spaceId,
      userId,
      connectorId: "mail",
      provider: "imap",
      displayName: "Inbox",
      status: "connected",
    },
  });
  const goalId = randomUUID();
  const sourceId = randomUUID();
  await db.goal.create({
    data: {
      id: goalId,
      spaceId,
      ownerId: userId,
      membershipId,
      botId,
      threadId,
      creationKey: goalId,
      creationHash: "fixture",
      instructionRef: "private",
      policyRef: "read",
      generation: 7n,
    },
  });
  await db.goalSource.create({ data: { goalId, sourceId, bindingRef, mode: "append" } });
  return { spaceId, userId, goalId, sourceId, bindingRef };
}

const childEntry = `
import { createDb, createThreadEvents } from "@rakazo/db";
import { createRunRuntime, GraphileJobPublisher, InMemoryRealtimeFanout } from "@rakazo/adapters";
const { dataDir, spaceId, intent } = JSON.parse(process.argv[1]);
const db = createDb(process.env.DATABASE_URL, { encryptContent: true, poolMax: 3 });
const realtime = new InMemoryRealtimeFanout();
const prisma = new Proxy(db.prisma, {
  get(target, key, receiver) {
    const method = Reflect.get(target, key, receiver);
    if (key !== "$transaction") return method;
    return async (...args) => {
      const result = await Reflect.apply(method, target, args);
      if (typeof result?.stepKey === "string") {
        process.send({ stepKey: result.stepKey });
        await new Promise(() => {});
      }
      return result;
    };
  },
});
const host = createRunRuntime(
  { dataDir, defaultProvider: "fake", defaultModel: "example",
    webOrigin: "http://localhost:5173", encryptionKey: "test-key" },
  { stack: { connector: {} }, integrationSettings: {} },
  {
    prisma,
    jobs: new GraphileJobPublisher(db.pool),
    events: createThreadEvents(prisma, realtime),
    realtime,
    runtime: { run() { throw new Error("unexpected model call"); } },
    pageRevisionRuntime: {},
    billingEnabled: true,
    goalTrial: {
      spaceId, producer: 1, api: 1, worker: 1, allowedTools: ["read"],
      quoteKeys: db.contentKeys,
      read() { throw new Error("expected sealed quote"); },
    },
  },
);
await host.goal.startAttempt(intent);
throw new Error("Run returned before committing a checkpoint");
`;

async function crashSample({ api, worker, inspect, jobs, dataDir, env }: CheckpointFixture) {
  const fixture = await quoteFixture(api);
  const { goalId, sourceId, bindingRef, spaceId } = fixture;
  const quoteMicros = ["12345"];
  const events = quoteMicros.map((value, index) => {
    const eventKey = `quote-${index + 1}`;
    const payloadHash = createHash("sha256").update(`${eventKey}:${value}`).digest("hex");
    return {
      eventKey,
      payloadHash,
      payloadRef: `sha256:${payloadHash}`,
      kind: "change" as const,
      receivedAt: new Date().toISOString(),
      stream: { mode: "append" as const },
    };
  });
  const keys = await runAsSystem("prepare isolated verified quote keys", () =>
    prepareQuoteSnapshotKeys(api.prisma, spaceId, "write"),
  );
  const ingest = createPageIngest(
    api.prisma,
    {
      enqueueIn: jobs.enqueueIn.bind(jobs),
      cancelIn: jobs.cancelIn.bind(jobs),
      // Delay the non-durable wake so only the designated child can start this batch.
      async enqueue(job) {
        expect(job.name).toBe("run.continue");
      },
    },
    { stage: "attempt", timeoutSeconds: 300, marginSeconds: 30 },
  );
  const receipt = await ingest.ingest(
    { sourceId, events },
    {
      goalId,
      epoch: "1",
      async verifyIn(tx) {
        const rows = await tx.$queryRaw<{ id: string }[]>`
        SELECT "sourceId" AS id FROM goal_sources
        WHERE "goalId" = ${goalId} AND "sourceId" = ${sourceId}
          AND "bindingRef" = ${bindingRef} AND epoch = 1 AND enabled
        FOR SHARE
      `;
        expect(rows).toHaveLength(1);
      },
      async storeNewEventsIn(tx, stored) {
        for (const row of stored) {
          const index = events.findIndex((event) => event.eventKey === row.eventKey);
          expect(index).toBeGreaterThanOrEqual(0);
          await storeQuoteSnapshotIn(
            keys,
            tx,
            {
              ...fixture,
              ...row,
              epoch: 1n,
              payloadHash: events[index]!.payloadHash,
            },
            { quoteMicros: quoteMicros[index]!, quoteVersion: String(index + 1), currency: "USD" },
          );
        }
      },
    },
  );
  expect(receipt.receipt.targets[0]?.events).toHaveLength(1);
  expect(await inspect.goalInboxQuoteSnapshot.count({ where: { goalId } })).toBe(1);
  const batch = await inspect.goalBatch.findFirstOrThrow({ where: { goalId, state: "open" } });
  const runId = batch.runId!;
  const backup = goalJobKey({ stage: "attempt", workId: runId, generation: "7" });
  const intent = { runId, batchId: batch.batchId, generation: "7", backupKey: backup.key };
  const { child, exited } = startChild(
    process.execPath,
    [(await childBundles).checkpoint, JSON.stringify({ dataDir, spaceId, intent })],
    env,
  );
  try {
    const [message] = await Promise.race([
      once(child, "message", { signal: AbortSignal.timeout(30_000) }),
      exited.then(([code, signal]) => {
        throw new Error(`Child exited early: ${code}/${signal}`);
      }),
    ]);
    const commitObservedAt = await databaseTime(inspect);
    expect(child.kill("SIGKILL")).toBe(true);
    expect(await exited).toEqual([null, "SIGKILL"]);
    const exitedAt = await databaseTime(inspect);
    const checkpoints = await inspect.goalCheckpoint.findMany({ where: { goalId } });
    expect(checkpoints).toHaveLength(1);
    expect(checkpoints[0]?.stepKey).toBe(message.stepKey);
    const run = await inspect.run.findUniqueOrThrow({ where: { id: runId } });
    const { rows } = await worker.pool.query<{
      id: string;
      payload: unknown;
      runAt: Date;
      observedAt: Date;
      attempts: number;
    }>(
      `SELECT id::text, payload, run_at AS "runAt", clock_timestamp() AS "observedAt", attempts
          FROM graphile_worker._private_jobs WHERE key = $1`,
      [backup.key],
    );
    expect(rows).toHaveLength(1);
    const [job] = rows;
    expect(unwrapJobPayload(job!.payload).payload).toEqual(backup.payload);
    expect(job!.attempts).toBe(0);
    expect(run.leaseOwner).toBeTruthy();
    expect(run.leaseExpiresAt!.getTime()).toBeGreaterThan(job!.observedAt.getTime());
    expect(job!.runAt.getTime()).toBe(run.leaseExpiresAt!.getTime() + 30_000);
    return {
      ...intent,
      spaceId,
      goalId,
      stepKey: message.stepKey,
      checkpointRecordedAt: checkpoints[0]!.createdAt,
      commitObservedAt,
      exitedAt,
      userId: fixture.userId,
      childPid: child.pid,
      fence: run.leaseFence,
      leaseExpiresAt: run.leaseExpiresAt,
      jobId: job!.id,
      observedAt: job!.observedAt,
      runAt: job!.runAt,
    };
  } finally {
    if (child.exitCode === null && child.signalCode === null) child.kill("SIGKILL");
    await exited;
  }
}

async function recoverCheckpoints(env: NodeJS.ProcessEnv) {
  const dataDir = await mkdtemp(join(tmpdir(), "c35-checkpoint-child-"));
  const api = createDb(env.DATABASE_URL!, { encryptContent: true, poolMax: 3 });
  const worker = createDb(env.DATABASE_URL!, { poolMax: 2 });
  const inspect = asSystem(worker.prisma);
  const jobs = new GraphileJobPublisher(api.pool);
  const fixture = { api, worker, inspect, jobs, dataDir, env };
  try {
    await recoverCheckpointSamples(fixture);
  } finally {
    await jobs.close();
    await Promise.all([api.prisma.$disconnect(), worker.prisma.$disconnect()]);
    await Promise.all([api.pool.end(), worker.pool.end()]);
    await rm(dataDir, { recursive: true, force: true });
  }
}

async function observeAppliedInput(
  db: ReturnType<typeof createDb>["prisma"],
  sample: { goalId: string; batchId: string },
) {
  const appliedCount = await db.goalInbox.count({
    where: { goalId: sample.goalId, batchId: sample.batchId, state: "applied" },
  });
  expect(appliedCount).toBe(1);
  const [{ confirmedAt }] = await db.$queryRaw<[{ confirmedAt: Date }]>`
    SELECT clock_timestamp() AS "confirmedAt"
  `;
  return { confirmedAt, appliedCount };
}

async function recoverCheckpointSamples(fixture: CheckpointFixture) {
  const { api, worker, inspect, jobs, dataDir } = fixture;
  const samples: Awaited<ReturnType<typeof crashSample>>[] = [];
  for (let index = 0; index < 5; index++) samples.push(await crashSample(fixture));
  const control = await crashSample(fixture);
  await jobs.cancel(control.backupKey);
  const entries = samples.map((sample) => {
    const realtime = new InMemoryRealtimeFanout();
    const host = createRunRuntime(
      {
        dataDir,
        defaultProvider: "fake",
        defaultModel: "example",
        webOrigin: "http://localhost:5173",
        encryptionKey: "test-key",
      } as Parameters<typeof createRunRuntime>[0],
      { stack: { connector: {} }, integrationSettings: {} } as unknown as Parameters<
        typeof createRunRuntime
      >[1],
      {
        prisma: api.prisma,
        jobs,
        events: createThreadEvents(api.prisma, realtime),
        realtime,
        runtime: {
          run() {
            throw new Error("unexpected model call");
          },
        },
        pageRevisionRuntime: {},
        billingEnabled: true,
        goalTrial: {
          spaceId: sample.spaceId,
          producer: 1,
          api: 1,
          worker: 1,
          allowedTools: ["read"],
          quoteKeys: api.contentKeys,
          read() {
            throw new Error("expected sealed quote");
          },
        },
      } as unknown as Parameters<typeof createRunRuntime>[2],
    );
    return { sample, realtime, host };
  });
  const timeline: Array<
    (typeof samples)[number] & {
      recoveredAt: Date;
      newFence: number;
      confirmedAt: Date;
      appliedCount: number;
    }
  > = [];
  const unexpectedJobs: string[] = [];
  const goalIds = new Set<string>([...samples, control].map(({ goalId }) => goalId));
  const graphile = new GraphileJobWorkerHost(worker.pool, { concurrency: 1, pollInterval: 250 });
  let controlCheckedAt: Date | undefined;
  const committed = [];
  try {
    const fallback = entries[0]!.host.jobHandlers;
    await graphile.start({
      ...fallback,
      "goal.recover": async (payload) => {
        const entry = entries.find(({ sample }) => sample.runId === payload.workId);
        if (!entry) {
          if (
            payload.stage === "attempt" &&
            payload.generation === "7" &&
            goalIds.has(payload.workId)
          )
            return fallback["goal.recover"]!(payload);
          const unexpected = JSON.stringify(payload);
          unexpectedJobs.push(unexpected);
          throw new Error(`Unexpected checkpoint recovery job: ${unexpected}`);
        }
        const { sample, host } = entry;
        const [row] = await inspect.$queryRaw<Array<{ now: Date; due: Date }>>`
          SELECT clock_timestamp() AS now, run_at AS due FROM graphile_worker._private_jobs
          WHERE id = ${BigInt(sample.jobId)} AND key = ${sample.backupKey}
            AND locked_at IS NOT NULL AND attempts = 1
        `;
        expect(row?.due).toEqual(sample.runAt);
        expect(row!.now.getTime()).toBeGreaterThanOrEqual(sample.runAt.getTime());
        expect(payload).toEqual(
          goalJobKey({ stage: "attempt", workId: sample.runId, generation: "7" }).payload,
        );
        await host.jobHandlers["goal.recover"]!(payload);
        const run = await inspect.run.findUniqueOrThrow({ where: { id: sample.runId } });
        expect(run).toMatchObject({ status: "completed", leaseFence: sample.fence + 1 });
        expect(
          await inspect.goalCheckpoint.findMany({ where: { goalId: sample.goalId } }),
        ).toMatchObject([{ stepKey: sample.stepKey }]);
        expect(
          await inspect.goal.findUniqueOrThrow({ where: { id: sample.goalId } }),
        ).toMatchObject({ resultVersion: 1n });
        const confirmation = await observeAppliedInput(inspect, sample);
        timeline.push({
          ...sample,
          recoveredAt: row!.now,
          newFence: run.leaseFence,
          ...confirmation,
        });
      },
    });
    const deadline = Math.max(...samples.map(({ runAt }) => runAt.getTime())) + 45_000;
    for (;;) {
      if (timeline.length === samples.length) break;
      if (Date.now() >= deadline) throw new Error("Graphile did not recover every checkpoint");
      await delay(250);
    }
    const clock = await databaseTime(inspect);
    const observeThrough = control.runAt.getTime() + 3000;
    if (clock.getTime() < observeThrough) await delay(observeThrough - clock.getTime() + 20);
    const checkedAt = await databaseTime(inspect);
    controlCheckedAt = checkedAt;
    expect(checkedAt.getTime()).toBeGreaterThanOrEqual(observeThrough);
    expect(
      (
        await worker.pool.query("SELECT id FROM graphile_worker._private_jobs WHERE key = $1", [
          control.backupKey,
        ])
      ).rows,
    ).toEqual([]);
    expect(await inspect.run.findUniqueOrThrow({ where: { id: control.runId } })).toMatchObject({
      status: "running",
      leaseFence: control.fence,
    });
    expect(await inspect.goalCheckpoint.count({ where: { goalId: control.goalId } })).toBe(1);
    expect(
      await inspect.goalJournal.count({
        where: { goalId: control.goalId, disposition: "read" },
      }),
    ).toBe(0);
    for (const sample of timeline)
      committed.push({
        ...sample,
        receipt: await receiveOnce(
          worker.prisma,
          { spaceId: sample.spaceId, userId: sample.userId },
          sample.goalId,
        ),
      });
  } finally {
    await graphile.stop();
    for (const { host, realtime } of entries) {
      host.disposeGoalWakes();
      await realtime.close();
    }
    expect(unexpectedJobs).toEqual([]);
  }
  const removed = await clearOwnedAttemptBackups(
    inspect,
    jobs,
    [...samples, control].map(({ goalId }) => goalId),
  );
  if (process.env.C35_CHECKPOINT_TIMELINE)
    await writeFile(
      `${process.env.C35_CHECKPOINT_TIMELINE}.cleanup`,
      JSON.stringify(removed, null, 2),
    );
  if (process.env.C35_CHECKPOINT_TIMELINE)
    await writeFile(
      process.env.C35_CHECKPOINT_TIMELINE,
      JSON.stringify({ timeline: committed, control, controlCheckedAt }, null, 2),
    );
}

const beforeDeliveryChild =
  // biome-ignore lint/suspicious/noTemplateCurlyInString: Embedded child TypeScript has its own template literals.
  'import { createHash, randomUUID } from "node:crypto";\nimport { goalJobKey } from "@rakazo/adapter-kit";\nimport { InMemoryRealtimeFanout } from "@rakazo/adapters";\nimport assert from "node:assert/strict";\nimport { goalActionRequestDigest } from "@rakazo/core/node/goal-action-key";\nimport type { PrismaClient } from "@rakazo/db";\nimport {\n  asSystem,\n  createDb,\n  provisionMessagingIdentity,\n  runAsSystem,\n  createThreadEvents,\n  deliveryWorkId,\n} from "@rakazo/db";\n\n/** Publish an owner\'s result, stage its approved delivery, then close the original batch. */\nasync function stageOwnerDelivery(prisma: PrismaClient) {\n  const system = asSystem(prisma);\n  const generation = 7n;\n  const goalId = randomUUID();\n  const address = `goal-claim-${goalId}@example.test`;\n  const chat = await runAsSystem("goal claim fixture", () =>\n    provisionMessagingIdentity(prisma, { provider: "email", address }),\n  );\n  const membership = await system.spaceMember.findFirstOrThrow({\n    where: { spaceId: chat.spaceId, userId: chat.userId },\n  });\n  const identity = await system.messagingIdentity.findFirstOrThrow({\n    where: { botId: chat.botId, userId: chat.userId },\n  });\n  const thread = await system.thread.upsert({\n    where: { memberBotId_memberUserId: { memberBotId: chat.botId, memberUserId: chat.userId } },\n    create: {\n      spaceId: chat.spaceId,\n      userId: chat.userId,\n      memberBotId: chat.botId,\n      memberUserId: chat.userId,\n    },\n    update: {},\n  });\n  const destination = {\n    id: identity.id,\n    address,\n    provider: identity.provider,\n    installationId: identity.installationId,\n  };\n  const artifactRef = randomUUID();\n  const version = "1";\n  const attachment = `${artifactRef}@${version}`;\n  const bindingRef = randomUUID();\n  const request = {\n    destination,\n    recipientKey: identity.id,\n    attachment,\n    audience: "owner",\n    inputs: [attachment],\n    connectionBindings: [{ sourceId: "mail", bindingRef }],\n  };\n  const requestHash = goalActionRequestDigest(request);\n  const effectId = randomUUID();\n  const row = await system.$transaction(async (tx) => {\n    await tx.goal.create({\n      data: {\n        id: goalId,\n        spaceId: chat.spaceId,\n        ownerId: chat.userId,\n        membershipId: membership.id,\n        botId: chat.botId,\n        threadId: thread.id,\n        creationKey: goalId,\n        creationHash: "hash",\n        instructionRef: "instruction",\n        policyRef: "policy",\n        generation,\n        grantEpoch: 9n,\n        revision: 4n,\n        phase: "running",\n      },\n    });\n    await tx.connection.create({\n      data: {\n        id: bindingRef,\n        spaceId: chat.spaceId,\n        userId: chat.userId,\n        connectorId: "mail",\n        provider: "imap",\n        displayName: "Mail",\n        status: "connected",\n      },\n    });\n    await tx.goalSource.create({\n      data: { goalId, sourceId: "mail", mode: "append", bindingRef },\n    });\n    const anchor = {\n      spaceId: chat.spaceId,\n      botId: chat.botId,\n      userId: chat.userId,\n      threadId: thread.id,\n    };\n    const task = await tx.task.create({\n      data: { ...anchor, prompt: "Send result", status: "queued" },\n    });\n    const run = await tx.run.create({\n      data: {\n        ...anchor, taskId: task.id, status: "running", trigger: "goal",\n        leaseOwner: "c35-finisher", leaseFence: 1, leaseExpiresAt: new Date(Date.now() + 300_000),\n      },\n    });\n    await tx.goalBatch.create({\n      data: { goalId, batchId: "b1", runId: run.id, state: "open", generation },\n    });\n    await tx.externalEffect.create({\n      data: {\n        id: effectId,\n        spaceId: chat.spaceId,\n        runId: run.id,\n        kind: "send",\n        status: "approved",\n        idempotencyKey: effectId,\n        request,\n      },\n    });\n    const actionId = "a1";\n    await tx.goalAction.create({\n      data: {\n        goalId,\n        batchId: "b1",\n        actionId,\n        state: "approved",\n        effectId,\n        requestHash,\n        grantEpoch: 9n,\n        connectionVersion: 1n,\n        attempt: 7n,\n        expiresAt: new Date(Date.now() + 900_000),\n      },\n    });\n    const body = "approved-body";\n    const digest = createHash("sha256").update(body).digest("hex");\n    await tx.artifact.create({\n      data: {\n        id: artifactRef,\n        spaceId: chat.spaceId,\n        botId: chat.botId,\n        userId: chat.userId,\n        memberUserId: chat.userId,\n        runId: run.id,\n        name: "result.txt",\n        mimeType: "text/plain",\n        size: Buffer.byteLength(body),\n        hash: digest,\n        storageKey: artifactRef,\n      },\n    });\n    const attempt = await tx.attempt.create({ data: { runId: run.id, fence: 1, status: "running" } });\n    return {\n      spaceId: chat.spaceId, threadId: thread.id, botId: chat.botId,\n      runId: run.id, taskId: task.id, attemptId: attempt.id,\n      leaseOwner: "c35-finisher", leaseFence: 1,\n      outcome: "completed" as const,\n      blocks: [{ kind: "file" as const, artifactId: artifactRef, name: "result.txt", mimeType: "text/plain", size: Buffer.byteLength(body) }],\n    };\n  });\n  const events = createThreadEvents(prisma, new InMemoryRealtimeFanout());\n  const reason = "C35 owner result completion";\n  const backupKeys = async (executor: Pick<PrismaClient, "$queryRaw">, keys: string[]) =>\n    executor.$queryRaw<Array<{ key: string }>>`SELECT key FROM graphile_worker._private_jobs WHERE key = ANY(${keys}::text[])`;\n  let rollbackVerified = false;\n  if (process.argv[1] === "rollback") {\n    const fault = new Error("C35 injected after production backup creation");\n    let stagedKeys: string[] = [];\n    await assert.rejects(runAsSystem(reason, () => events.finalizeRun({\n      ...row,\n      async onGoalClosedIn(tx, closed) {\n        assert.equal(closed.resultVersion, 1n);\n        assert.equal(closed.checkpointVersion, 1n);\n        assert.equal(closed.deliveries?.length, 2);\n        stagedKeys = closed.deliveries!.map(({ workId }) =>\n          goalJobKey({ stage: "delivery", workId, generation: String(generation) }).key,\n        );\n        assert.equal((await backupKeys(tx, stagedKeys)).length, 2);\n        throw fault;\n      },\n    })), (error) => error === fault);\n\n    const reader = createDb(process.env.DATABASE_URL!);\n    try {\n      const inspect = asSystem(reader.prisma);\n      const goal = await inspect.goal.findUniqueOrThrow({ where: { id: goalId } });\n      assert.equal(goal.resultVersion, 0n);\n      assert.equal(goal.checkpointVersion, 0n);\n      assert.equal(await inspect.goalCheckpoint.count({ where: { goalId } }), 0);\n      assert.equal(await inspect.goalOutbox.count({ where: { goalId } }), 0);\n      assert.equal((await backupKeys(inspect, stagedKeys)).length, 0);\n      assert.equal((await inspect.goalBatch.findUniqueOrThrow({ where: { runId: row.runId } })).state, "open");\n      assert.equal((await inspect.run.findUniqueOrThrow({ where: { id: row.runId } })).status, "running");\n      rollbackVerified = true;\n    } finally {\n      await reader.prisma.$disconnect();\n      await reader.pool.end();\n    }\n  }\n  assert.ok(await runAsSystem(reason, () => events.finalizeRun(row)));\n  const delivery = await system.goalOutbox.findFirstOrThrow({ where: { goalId, channel: "external" } });\n  const { key } = goalJobKey({\n    stage: "delivery",\n    workId: deliveryWorkId(goalId, delivery.deliveryKey),\n    generation: String(generation),\n  });\n  const [job] = await system.$queryRaw<Array<{ runAt: Date }>>`\n    SELECT run_at AS "runAt" FROM graphile_worker._private_jobs WHERE key=${key}\n  `;\n  assert.ok(job, "production completion must commit the original delivery backup");\n  return { goalId, spaceId: chat.spaceId, key, runAt: job.runAt.toISOString(), rollbackVerified };\n}\n\nconst db = createDb(process.env.DATABASE_URL!, { encryptContent: true });\nasync function main() {\n  process.send?.(await stageOwnerDelivery(db.prisma));\n  setInterval(() => {}, 1000);\n}\nvoid main().catch((error) => {\n  console.error(error);\n  process.disconnect?.();\n  process.exitCode = 1;\n  void Promise.all([db.prisma.$disconnect(), db.pool.end()]);\n});\n';

const childCwd = new URL("../..", import.meta.url);
const execFileAsync = promisify(execFile);

/**
 * Every child runs from the package with the fixture's environment and an IPC channel.
 * Its exit is tracked from the start, so a process that cannot start is handled before any
 * waiter attaches to it.
 */
function startChild(command: string, args: string[], env: NodeJS.ProcessEnv) {
  const child = spawn(command, args, {
    cwd: childCwd,
    env,
    stdio: ["ignore", "inherit", "inherit", "ipc"],
  });
  const exited = once(child, "exit");
  void exited.catch(() => {});
  return { child, exited };
}

/**
 * Every child boots the production sources the way the server does: bundled once with the
 * production options, instead of transpiling the module graph through tsx in each process.
 * The bundles sit under the package's ignored cache, where externals resolve from its modules.
 */
const childBundles = prepareChildBundles();
void childBundles.catch(() => {});
afterAll(async () => {
  await childBundles.then(
    ({ dir }) => rm(dir, { recursive: true, force: true }),
    () => {},
  );
});

async function prepareChildBundles() {
  const cache = fileURLToPath(new URL("node_modules/.cache/", childCwd));
  await mkdir(cache, { recursive: true });
  const dir = await mkdtemp(join(cache, "timed-recovery-children-"));
  await writeFile(
    join(dir, "sources.json"),
    JSON.stringify({ ingest: ingestChild, checkpoint: childEntry, delivery: beforeDeliveryChild }),
  );
  try {
    await execFileAsync(process.execPath, ["--input-type=module", "-e", bundlerSource, dir], {
      cwd: new URL("../..", childCwd),
    });
  } catch (error) {
    const { stderr } = error as { stderr?: string };
    throw new Error(`Bundling the recovery children failed:\n${stderr ?? error}`, { cause: error });
  }
  return {
    dir,
    ingest: join(dir, "ingest.js"),
    checkpoint: join(dir, "checkpoint.js"),
    delivery: join(dir, "delivery.js"),
  };
}

// Runs from the repository root, so it reaches the production bundler like the server build does.
const bundlerSource = `
import { readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { build } from "esbuild";
import { serverBuildOptions } from "./scripts/build-server.mjs";
const dir = process.argv[1];
const sources = JSON.parse(readFileSync(path.join(dir, "sources.json"), "utf8"));
const entries = Object.entries(sources).map(([name, contents]) => {
  const entry = path.join(dir, name + ".ts");
  writeFileSync(entry, contents);
  return entry;
});
const { entryPoints: _entryPoints, outfile: _outfile, ...options } = serverBuildOptions(
  entries[0],
  path.join(dir, "bundle.js"),
);
await build({
  ...options,
  entryPoints: entries,
  outdir: dir,
  sourcemap: false,
  // Each child reads its argument from process.argv[1], exactly as it did under node -e.
  banner: { js: "process.argv.splice(1, 1);" },
});
`;

/** Use the real outbound queue without opening a connection to a vendor. */
function offlineGoalMessaging(
  sendToThread: MessagingSurface["sendToThread"],
  threadId: string,
): MessagingSurface {
  return {
    describe: () => ({
      id: "fixture",
      contractVersion: "1",
      adapterVersion: "0.1.0",
      capabilities: { providers: [] },
    }),
    platforms: () => [
      {
        provider: "email",
        capabilities: { direct: true, files: true, groups: false, receipt: null },
      },
    ],
    handleWebhook: () => null,
    onInbound: () => undefined,
    acknowledge: async () => {},
    openDirectThread: async () => threadId,
    sendToThread,
  };
}

const count = 6;
const stagingLog = "c35_staging_log";

type StartedChild = ReturnType<typeof startChild>;
type TrackedChild = StartedChild & { index: number };

/** The real staging child: the bundled production completion, with the rollback fault first. */
const deliveryChild =
  (env: NodeJS.ProcessEnv) =>
  async (index: number): Promise<StartedChild> =>
    startChild(
      process.execPath,
      [(await childBundles).delivery, index === 0 ? "rollback" : "complete"],
      env,
    );

/**
 * Starts the staging processes one at a time. A process must commit its staging before the
 * next one starts, so the first failure ends the chain. Every started process stays tracked
 * until teardown, including one that could not start.
 */
function stagingChain(record: (step: "launch" | "cleanup", index: number) => Promise<unknown>) {
  const started: TrackedChild[] = [];
  let previous: Promise<boolean> = Promise.resolve(true);
  let closing = false;
  return {
    get size() {
      return started.length;
    },
    async run<T>(
      index: number,
      start: () => StartedChild | Promise<StartedChild>,
      stage: (started: StartedChild) => Promise<T>,
    ): Promise<StartedChild & { staged: T }> {
      const gate = deferred<boolean>();
      const prior = previous;
      previous = gate.promise;
      if (closing || !(await prior)) {
        gate.resolve(false);
        throw new Error(`Staging process ${index} was not started after an earlier failure`);
      }
      let tracked: TrackedChild | undefined;
      let committed = false;
      try {
        tracked = { index, ...(await start()) };
        started.push(tracked);
        await record("launch", index);
        const staged = await stage(tracked);
        committed = true;
        return { ...tracked, staged };
      } catch (error) {
        throw new Error(`Staging process ${index} did not reach committed staging`, {
          cause: error,
        });
      } finally {
        tracked?.child.kill("SIGKILL");
        gate.resolve(committed);
      }
    },
    async stop() {
      closing = true;
      for (const { child } of started) child.kill("SIGKILL");
      // A process that could not start rejects its exit promise. Wait for the rest all the same.
      await Promise.allSettled(started.map(({ exited }) => exited));
      for (const { index } of started) await record("cleanup", index);
    },
  };
}

async function recoverDeliveries(
  env: NodeJS.ProcessEnv,
  launch: (index: number) => StartedChild | Promise<StartedChild> = deliveryChild(env),
) {
  const db = createDb(env.DATABASE_URL!, { encryptContent: true });
  const observer = createDb(env.DATABASE_MIGRATION_URL!);
  const jobs = new GraphileJobPublisher(db.pool);
  const table = `c35_receiver_${randomUUID().replaceAll("-", "")}`;
  const worker = new GraphileJobWorkerHost(observer.pool, { concurrency: 1, pollInterval: 250 });
  type Payload = Parameters<
    NonNullable<ReturnType<typeof createRunRuntime>["jobHandlers"]["goal.recover"]>
  >[0];
  const handlers = new Map<string, (payload: Payload) => Promise<void>>();
  const completed = new Set<string>();
  const failed = deferred<never>();
  void failed.promise.catch(() => {});
  // The log stays in the isolated database, so a test reads the counts back on its own connection.
  const chain = stagingChain((step, index) =>
    observer.pool.query(`INSERT INTO ${stagingLog} VALUES ($1, $2)`, [step, index]),
  );
  const timeline = async (entry: object) => {
    if (process.env.C35_DELIVERY_TIMELINE)
      await appendFile(process.env.C35_DELIVERY_TIMELINE, `${JSON.stringify(entry)}\n`);
  };
  try {
    await observer.pool.query(`CREATE TABLE ${stagingLog} (step text, stage int)`);
    await observer.pool.query(`CREATE TABLE "${table}" (send_key text, receipt uuid)`);
    const cases = await Promise.all(
      Array.from({ length: count }, async (_, index) => {
        type Ready = {
          goalId: string;
          spaceId: string;
          key: string;
          runAt: string;
          rollbackVerified: boolean;
        };
        const { staged, exited } = await chain.run(
          index,
          () => launch(index),
          async ({ child, exited: exiting }) => {
            const [message] = await Promise.race([
              once(child, "message", { signal: AbortSignal.timeout(45_000) }),
              exiting.then(() => {
                throw new Error("Child exited before committed staging");
              }),
            ]);
            return {
              ready: message as Ready,
              commitObservedAt: await databaseTime(asSystem(observer.prisma)),
            };
          },
        );
        const { ready, commitObservedAt } = staged;
        expect(await exited).toEqual([null, "SIGKILL"]);
        const killedAt = new Date().toISOString();
        await timeline({
          step: "staged",
          index,
          goalId: ready.goalId,
          key: ready.key,
          runAt: ready.runAt,
          commitObservedAt,
          killedAt,
          rollbackVerified: ready.rollbackVerified,
        });
        const { goalId, key, runAt, rollbackVerified } = ready;
        expect(rollbackVerified).toBe(index === 0);
        const session = { spaceId: ready.spaceId };
        const system = asSystem(db.prisma);
        const read = () =>
          system.goalOutbox.findFirstOrThrow({ where: { goalId, channel: "external" } });
        const row = await read();
        expect(row).toMatchObject({ state: "pending", attempt: 0n });
        const sendKey = `goal-delivery:${row.deliveryKey}`;
        const effects = async () =>
          (await observer.pool.query(`SELECT receipt FROM "${table}" WHERE send_key=$1`, [sendKey]))
            .rows;
        const [job] = (
          await observer.pool.query<{
            id: string;
            payload: unknown;
            run_at: Date;
            attempts: number;
            locked_at: Date | null;
          }>(
            "SELECT id, payload, run_at, attempts, locked_at FROM graphile_worker._private_jobs WHERE key=$1",
            [key],
          )
        ).rows;
        expect(job).toMatchObject({ attempts: 0, locked_at: null, run_at: new Date(runAt) });
        expect(await effects()).toEqual([]);
        const payload = unwrapJobPayload(job!.payload).payload as Parameters<
          NonNullable<ReturnType<typeof createRunRuntime>["jobHandlers"]["goal.recover"]>
        >[0];
        const accept = async (key: string) => {
          const handle = randomUUID();
          await observer.pool.query(`INSERT INTO "${table}" VALUES ($1, $2)`, [key, handle]);
          return { handle };
        };
        const send = vi.fn<MessagingSurface["sendToThread"]>(async ({ idempotencyKey }) => {
          expect(idempotencyKey).toBe(sendKey);
          return accept(sendKey);
        });
        type Host = Parameters<typeof createRunRuntime>;
        const recover = async (payload: Payload) => {
          const host = createRunRuntime(
            {
              defaultProvider: "fake",
              defaultModel: "fixture",
              webOrigin: "http://localhost:5173",
              encryptionKey: "test-key",
            } as Host[0],
            { stack: { connector: {} }, integrationSettings: {} } as unknown as Host[1],
            {
              prisma: db.prisma,
              jobs,
              events: {},
              runtime: { run: vi.fn() },
              pageRevisionRuntime: {},
              messaging: offlineGoalMessaging(send, `dm-${goalId}`),
              artifacts: { get: async () => Buffer.from("approved-body") },
              goalRecoveryEnabled: true,
              goalRecoveryOptions: { spaceId: session.spaceId },

              goalTrial: {
                spaceId: session.spaceId,
                producer: 1,
                api: 1,
                worker: 1,
                allowedTools: ["read"],
                read: async () => ({ quoteMicros: "12345" }),
                producersEnabled: true,
              },
              goalTrialDeliverySpaceId: session.spaceId,
            } as unknown as Host[2],
          );
          try {
            await host.jobHandlers["goal.recover"]!(payload);
          } finally {
            host.disposeGoalWakes();
          }
        };

        if (index === 5) await jobs.cancel(key);
        const inbox = await system.goalOutbox.findFirstOrThrow({
          where: { goalId, channel: "inbox" },
        });
        handlers.set(deliveryWorkId(goalId, inbox.deliveryKey), recover);
        handlers.set(payload.workId, async (claimedPayload) => {
          expect(index).toBeLessThan(5);
          expect(claimedPayload).toEqual(payload);
          const [claimed] = (
            await observer.pool.query<{
              id: string;
              run_at: Date;
              attempts: number;
              locked_at: Date;
            }>(
              "SELECT id, run_at, attempts, locked_at FROM graphile_worker._private_jobs WHERE key=$1",
              [key],
            )
          ).rows;
          expect(claimed).toMatchObject({
            id: job!.id,
            run_at: job!.run_at,
            attempts: 1,
            locked_at: expect.any(Date),
          });
          expect(claimed!.locked_at.getTime()).toBeGreaterThanOrEqual(job!.run_at.getTime());
          await recover(claimedPayload);
          expect(await read()).toMatchObject({ state: "accepted", attempt: 1n });
          expect(await effects()).toHaveLength(1);
          expect(send).toHaveBeenCalledOnce();
          await timeline({
            step: "accepted",
            index,
            goalId,
            key,
            jobId: job!.id,
            runAt,
            killedAt,
            commitObservedAt,
            rollbackVerified,
            attempts: claimed!.attempts,
            lockedAt: claimed!.locked_at,
            acceptedAt: new Date().toISOString(),
            effectsBefore: 0,
            effectsAfter: 1,
          });
          completed.add(goalId);
        });
        return { index, goalId, key, runAt, commitObservedAt, killedAt, read, effects, send };
      }),
    );
    const [start] = (await observer.pool.query<{ now: Date }>("SELECT clock_timestamp() AS now"))
      .rows;
    expect(start!.now.getTime()).toBeLessThan(
      Math.min(...cases.map(({ runAt }) => Date.parse(runAt))),
    );
    await worker.start({
      "goal.recover": async (payload) => {
        try {
          const handle = handlers.get(payload.workId);
          if (!handle)
            throw new Error(
              `Unexpected goal.recover payload: ${payload.stage}/${payload.workId}/${payload.generation}`,
            );
          await handle(payload);
        } catch (error) {
          failed.reject(error);
          throw error;
        }
      },
    });
    const control = cases.find(({ index }) => index === 5)!;
    await Promise.race([
      failed.promise,
      vi.waitFor(
        async () => {
          const [clock] = (
            await observer.pool.query<{ now: Date }>("SELECT clock_timestamp() AS now")
          ).rows;
          expect(clock!.now.getTime()).toBeGreaterThanOrEqual(Date.parse(control.runAt) + 3000);
          expect(completed.size).toBe(5);
        },
        { timeout: 390_000, interval: 500 },
      ),
    ]);
    expect(await control.read()).toMatchObject({ state: "pending", attempt: 0n });
    expect(await control.effects()).toEqual([]);
    expect(control.send).not.toHaveBeenCalled();
    expect(
      (
        await observer.pool.query("SELECT id FROM graphile_worker._private_jobs WHERE key=$1", [
          control.key,
        ])
      ).rows,
    ).toEqual([]);
    await timeline({
      step: "control",
      control: "backup-deleted",
      goalId: control.goalId,
      key: control.key,
      runAt: control.runAt,
      commitObservedAt: control.commitObservedAt,
      killedAt: control.killedAt,
      observedAt: new Date().toISOString(),
      effectsAfter: 0,
    });
  } catch (error) {
    await timeline({
      step: "failed",
      started: chain.size,
      completed: completed.size,
      error: error instanceof Error ? error.name : typeof error,
    });
    throw error;
  } finally {
    await chain.stop();
    await worker.stop();
    await observer.pool.query(`DROP TABLE IF EXISTS "${table}"`);
    await jobs.close();
    await Promise.all([db.prisma.$disconnect(), observer.prisma.$disconnect()]);
    await Promise.all([db.pool.end(), observer.pool.end()]);
  }
}

/** Reads the staging log back on a fresh connection after the run's own connections closed. */
async function stagingLogCounts(env: NodeJS.ProcessEnv) {
  const reader = createPool(env.DATABASE_URL!);
  try {
    const { rows } = await reader.query<{ step: string; total: string }>(
      `SELECT step, count(*)::text AS total FROM ${stagingLog} GROUP BY step`,
    );
    const receivers = await reader.query(
      `SELECT tablename FROM pg_tables WHERE tablename LIKE $1`,
      ["c35\\_receiver\\_%"],
    );
    return {
      ...Object.fromEntries(rows.map(({ step, total }) => [step, Number(total)])),
      receivers: receivers.rowCount,
    };
  } finally {
    await reader.end();
  }
}

it.concurrent(
  "observes five committed inbox batches after the ingest process is killed before its first wake",
  () => withRecoveryDatabase(recoverInbox),
  540_000,
);

it.concurrent(
  "recovers five committed checkpoints at the original backup deadline",
  () => withRecoveryDatabase(recoverCheckpoints),
  540_000,
);

it.concurrent(
  "recovers committed deliveries after the staging process is killed",
  () =>
    withRecoveryDatabase(async (env) => {
      await recoverDeliveries(env);
      expect(await stagingLogCounts(env)).toEqual({ cleanup: 6, launch: 6, receivers: 0 });
    }),
  540_000,
);

it.concurrent(
  "stops starting staging processes once the first one exits before staging",
  () =>
    withRecoveryDatabase(async (env) => {
      const exitsEarly = () => startChild(process.execPath, ["-e", "process.exit(1)"], env);
      await expect(recoverDeliveries(env, exitsEarly)).rejects.toMatchObject({
        message: "Staging process 0 did not reach committed staging",
        cause: { message: "Child exited before committed staging" },
      });
      expect(await stagingLogCounts(env)).toEqual({ cleanup: 1, launch: 1, receivers: 0 });
    }),
  120_000,
);

it.concurrent(
  "cleans up every started staging process once a later one cannot spawn",
  () =>
    withRecoveryDatabase(async (env) => {
      const real = deliveryChild(env);
      await expect(
        recoverDeliveries(env, (index) =>
          index === 0
            ? real(index)
            : startChild(join(tmpdir(), "x0264-no-such-dir", "staging-child"), [], env),
        ),
      ).rejects.toMatchObject({
        message: "Staging process 1 did not reach committed staging",
        cause: { code: "ENOENT" },
      });
      expect(await stagingLogCounts(env)).toEqual({ cleanup: 2, launch: 2, receivers: 0 });
    }),
  120_000,
);
