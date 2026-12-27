import { createHash, randomUUID } from "node:crypto";
import type { JobPublisher, MessagingSurface } from "@rakazo/adapter-kit";
import { goalJobKey, RetryJobLaterError } from "@rakazo/adapter-kit";
import { deliveryKey } from "@rakazo/core";
import { goalActionRequestDigest } from "@rakazo/core/node/goal-action-key";
import type { FinalizeRunInput } from "@rakazo/db";
import {
  asSystem,
  createDb,
  createThreadEvents,
  deliveryWorkId,
  finalizeRun,
  runAsTenant,
} from "@rakazo/db";
import { unwrapJobPayload } from "@rakazo/logging";
import { Pool } from "pg";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { createGoalBackups } from "../../goals/backup.js";
import { offlineGoalMessaging, stageOwnerDelivery } from "../../goals/delivery.fixture.js";
import type { PageEvent, PageProtection, VerifiedPage } from "../../goals/fanout.js";
import { createHandoff } from "../../goals/handoff.js";
import { createPageIngest } from "../../goals/ingest.js";
import type { GoalDeliveryReceiptLookup } from "../../goals/send.js";
import { MessagingDelivery } from "../../messaging/messaging-delivery.js";
import { GraphileJobPublisher } from "../wakeups/wakeup.js";

import { assembleGoalDelivery, createRunRuntime } from "./run-runtime.js";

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
const PROTECTION: PageProtection = { stage: "attempt", timeoutSeconds: 300, marginSeconds: 30 };

/** A versioned event of a source, keyed and hashed by its version. */
const event: PageEvent = {
  eventKey: "e1",
  kind: "change",
  receivedAt: RECEIVED_AT,
  payloadRef: "sha256:h8",
  payloadHash: "h8",
  stream: { mode: "delta", sourceVersion: "8" },
};
const page: VerifiedPage = { sourceId: "feed", events: [event] };

describePostgres("run host delivery (PostgreSQL)", () => {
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
  const begin = async (name: string) => {
    const { goalId, owner } = await target(name);
    await ingest(page);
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
  type Stale = "stale-source" | "stale-request";
  const approveDelivery = async (
    { goalId, batchId, runId, owner }: Pick<First, "goalId" | "batchId" | "runId" | "owner">,
    actionId: string,
    file?: {
      artifactId: string;
      destination: { id: string; address: string; provider: string; installationId: string | null };
    },
    stale?: Stale,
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
        requestHash: goalActionRequestDigest(
          stale === "stale-request" ? { ...request, recipientKey: "other" } : request,
        ),
        grantEpoch: 1n,
        connectionVersion: stale === "stale-source" ? 0n : 1n,
        expiresAt: new Date(Date.now() + 300000),
        state: "approved",
      },
    });
  };
  async function attachment(
    first: Pick<First, "goalId" | "batchId" | "runId" | "owner">,
    stale?: Stale,
  ) {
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
    await approveDelivery(
      first,
      "send-attachment",
      { artifactId: artifact.id, destination },
      stale,
    );
    const workId = deliveryWorkId(goalId, deliveryKey(goalId, "1", destination.id, "external"));
    const { key } = goalJobKey({ stage: "delivery", workId, generation: "7" });
    created.add(key);
    return { data, file, artifact, destination, key };
  }
  it.each(["commit", "rollback", "no-opt-in", "stale-source", "stale-request"] as const)(
    "commits an approved owner attachment through the real executor on %s",
    async (outcome) => {
      const { goalId, owner } = await target(`executor-${outcome}`);
      await system.goal.update({ where: { id: goalId }, data: { policyRef: "read" } });
      await ingest(page);
      const { batchId, runId } = await readSystem.goalBatch.findFirstOrThrow({
        where: { goalId, state: "open" },
      });
      if (!runId) throw new Error("Missing queued goal run");
      const { key: backupKey } = goalJobKey({
        stage: "attempt",
        workId: runId,
        generation: "7",
      });
      created.add(backupKey);
      const rollback = vi.fn();
      const trialJobs = new (class extends GraphileJobPublisher {
        override async cancelIn(...args: Parameters<GraphileJobPublisher["cancelIn"]>) {
          await super.cancelIn(...args);
          if (outcome === "rollback" && args[1] === backupKey) {
            rollback();
            throw new Error("fixture fault after cancelling the finalize backup");
          }
        }
      })(writerPool);
      const stale = outcome === "stale-source" || outcome === "stale-request" ? outcome : undefined;
      const { data, destination, key } = await attachment({ goalId, batchId, runId, owner }, stale);
      const sent = vi.fn<MessagingSurface["sendToThread"]>(async ({ idempotencyKey }) => {
        expect(idempotencyKey).toBe(
          `goal-delivery:${deliveryKey(goalId, "1", destination.id, "external")}`,
        );
        expect(await jobsByKey(key)).toHaveLength(1);
        expect((await readSystem.run.findUniqueOrThrow({ where: { id: runId } })).status).toBe(
          "completed",
        );
        return { handle: randomUUID() };
      });
      const read = vi.fn(async () => ({ quoteMicros: "12345" }));
      const model = vi.fn(() => {
        throw new Error("The private read must finish without a model");
      });
      type Host = Parameters<typeof createRunRuntime>;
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
          jobs: trialJobs,
          events: createThreadEvents(db.prisma),
          runtime: { run: model },
          pageRevisionRuntime: {},
          messaging: offlineGoalMessaging(sent, `dm-${goalId}`),
          artifacts: { get: async () => data },
          goalTrial: {
            spaceId: space,
            producer: 1,
            api: 1,
            worker: 1,
            allowedTools: ["read"],
            read,
          },
          goalTrialDeliverySpaceId: outcome === "no-opt-in" ? undefined : space,
        } as unknown as Host[2],
      );
      try {
        if (!host.goal) throw new Error("Missing registered goal attempt entry");
        const start = () => host.goal!.startAttempt({ runId, batchId, generation: "7", backupKey });
        if (outcome !== "rollback") {
          await start();
          await start();
        } else {
          await expect(start()).rejects.toThrow("Run setup failed; retrying");
        }
        expect(read).toHaveBeenCalledTimes(outcome === "commit" || outcome === "rollback" ? 0 : 1);
        expect(model).not.toHaveBeenCalled();
        expect(rollback).toHaveBeenCalledTimes(outcome === "rollback" ? 1 : 0);
        const committed = outcome !== "rollback";
        expect(await readSystem.goal.findUniqueOrThrow({ where: { id: goalId } })).toMatchObject({
          resultVersion: committed ? 1n : 0n,
        });
        expect(await readSystem.goalBatch.findFirstOrThrow({ where: { goalId } })).toMatchObject({
          state: committed ? "closed" : "open",
        });
        expect(await readSystem.goalCheckpoint.count({ where: { goalId } })).toBe(
          committed ? 1 : 0,
        );
        expect(
          await readSystem.run.findUniqueOrThrow({
            where: { id: runId },
            include: { attempts: true },
          }),
        ).toMatchObject({
          status: committed ? "completed" : "queued",
          attempts: [{ status: committed ? "completed" : "setup_failed" }],
        });
        expect(await jobsByKey(backupKey)).toHaveLength(committed ? 0 : 1);
        const published = outcome === "commit";
        expect(await readSystem.goalOutbox.count({ where: { goalId } })).toBe(published ? 2 : 0);
        expect(sent).toHaveBeenCalledTimes(published ? 1 : 0);
        expect(await jobsByKey(key)).toEqual([]);
        const outbox = await readSystem.goalOutbox.findMany({
          where: { goalId, channel: "external" },
        });
        if (published) {
          expect(await sent.mock.results[0]?.value).toMatchObject({ handle: expect.any(String) });
          expect(outbox).toMatchObject([
            { state: "accepted", attempt: 1n, recipientKey: destination.id },
          ]);
        } else expect(outbox).toEqual([]);
      } finally {
        host.disposeGoalWakes();
        await trialJobs.close();
      }
    },
  );

  it("starts the original approved attachment only after a successful automatic finalize", async () => {
    const first = await begin("automatic-send");
    const { goalId, runId, owner } = first;
    const { data, file, artifact, destination, key } = await attachment(first);
    const observed = vi.fn(async () => {
      expect(await jobsByKey(key)).toHaveLength(1);
      expect(await readSystem.run.findUniqueOrThrow({ where: { id: runId } })).toMatchObject({
        status: "completed",
      });
      return { handle: randomUUID() };
    });
    const messaging = offlineGoalMessaging(observed, `dm-${goalId}`);
    const artifacts = { get: async () => data };
    type Host = Parameters<typeof createRunRuntime>;
    const events = {
      finalizeRun: (input: FinalizeRunInput) => finalizeRun(db.prisma, input),
      sendUserMessage: vi.fn(),
      notify: vi.fn(),
    } as unknown as Host[2]["events"];
    const dependencies = { prisma: db.prisma, jobs: publisher, events, artifacts };
    const delivery = new MessagingDelivery({
      ...dependencies,
      goalDeliverySpaceId: space,
      messaging,
      webOrigin: "http://localhost:5173",
    });
    const assembled = assembleGoalDelivery(dependencies, space, delivery);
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
      runAsTenant({ spaceId: space, userId: owner.userId }, () =>
        assembled.events.finalizeRun(input),
      );
    await expect(
      finish({
        ...input,
        async enqueueWorkspaceSave() {
          throw new Error("rollback");
        },
      }),
    ).rejects.toThrow("rollback");
    expect(observed).not.toHaveBeenCalled();
    expect(await readSystem.goalOutbox.count({ where: { goalId } })).toBe(0);
    expect(await jobsByKey(key)).toEqual([]);
    expect(await finish(input)).toBeTruthy();
    expect(await finish(input)).toBeFalsy();
    expect(await observed.mock.results[0]?.value).toEqual({ handle: expect.any(String) });
    expect(observed).toHaveBeenCalledTimes(1);
    expect(
      await readSystem.goalOutbox.findFirstOrThrow({ where: { goalId, channel: "external" } }),
    ).toMatchObject({ state: "accepted", attempt: 1n, recipientKey: destination.id });
  });

  it.each([
    "legacy",
    "trial",
    "trial with lookup",
    "closed trial with lookup",
    "closed trial with older pending delivery",
    "closed trial with older deferred delivery",
    "closed trial with revoked delivery",
    "closed trial with historical unbound delivery",
  ])("recovers the original through the %s host without resending", async (mode) => {
    const { goalId, generation, row, session } = await stageOwnerDelivery(db.prisma);
    const { key, payload } = goalJobKey({
      stage: "delivery",
      workId: row.workId,
      generation: String(generation),
    });
    await system.$transaction((tx) =>
      createGoalBackups(jobs).coverIn(tx, "delivery", row.workId, String(generation), 60, 30),
    );
    const received = new Map<string, string>();
    const send = vi.fn<MessagingSurface["sendToThread"]>(async ({ idempotencyKey }) => {
      expect(idempotencyKey).toBe(`goal-delivery:${row.deliveryKey}`);
      received.set(idempotencyKey!, randomUUID());
      throw new Error("offline reply lost");
    });
    type Host = Parameters<typeof createRunRuntime>;
    const createHost = (
      deliverySpaceId?: string,
      messagingEnabled = true,
      producersEnabled = true,
      lookup?: GoalDeliveryReceiptLookup,
    ) =>
      createRunRuntime(
        {
          defaultProvider: "fake",
          defaultModel: "fixture",
          webOrigin: "http://localhost:5173",
          encryptionKey: "test-key",
        } as Host[0],
        { stack: { connector: {} }, integrationSettings: {} } as unknown as Host[1],
        {
          prisma: db.prisma,
          jobs: publisher,
          events: {},
          runtime: { run: vi.fn() },
          pageRevisionRuntime: {},
          messaging: messagingEnabled ? offlineGoalMessaging(send, `dm-${goalId}`) : undefined,
          artifacts: { get: async () => Buffer.from("approved-body") },
          goalRecoveryEnabled: true,
          goalRecoveryOptions: { spaceId: session.spaceId },
          goalDeliveryReceiptLookup: lookup,
          ...(mode !== "legacy" && {
            goalTrial: {
              spaceId: session.spaceId,
              producer: 1,
              api: 1,
              worker: 1,
              allowedTools: ["read"],
              read: async () => ({ quoteMicros: "12345" }),
              producersEnabled,
            },
            goalTrialDeliverySpaceId: deliverySpaceId,
          }),
        } as unknown as Host[2],
      );
    if (mode === "trial") {
      const backup = await jobsByKey(key);
      const lookup = vi.fn<GoalDeliveryReceiptLookup>(async () => undefined);
      for (const heldHost of [
        createHost(),
        createHost(randomUUID()),
        createHost(session.spaceId, false),
        createHost(session.spaceId, true, false),
        createHost(session.spaceId, true, false, lookup),
      ]) {
        try {
          await expect(heldHost.jobHandlers["goal.recover"]!(payload)).rejects.toBeInstanceOf(
            RetryJobLaterError,
          );
          expect(await jobsByKey(key)).toEqual(backup);
          expect(
            await readSystem.goalOutbox.findFirstOrThrow({
              where: { goalId, channel: "external" },
            }),
          ).toMatchObject({ state: "pending", attempt: 0n });
          expect(send).not.toHaveBeenCalled();
          expect(lookup).not.toHaveBeenCalled();
        } finally {
          heldHost.disposeGoalWakes();
        }
      }
    }
    if (
      mode === "closed trial with older pending delivery" ||
      mode === "closed trial with older deferred delivery"
    ) {
      const nextGeneration = String(generation + 1n);
      const { key: nextKey } = goalJobKey({
        stage: "delivery",
        workId: row.workId,
        generation: nextGeneration,
      });
      await system.$transaction(async (tx) => {
        if (mode === "closed trial with older deferred delivery")
          await tx.goalOutbox.updateMany({
            where: { goalId, channel: "external" },
            data: { state: "deferred" },
          });
        await tx.goal.update({ where: { id: goalId }, data: { generation: generation + 1n } });
        await createGoalBackups(jobs).coverIn(tx, "delivery", row.workId, nextGeneration, 60, 30);
      });
      const closed = createHost(session.spaceId, true, false);
      try {
        await closed.jobHandlers["goal.recover"]!(payload);
        expect(await jobsByKey(key)).toEqual([]);
        expect(await jobsByKey(nextKey)).toHaveLength(1);
        expect(send).not.toHaveBeenCalled();
      } finally {
        closed.disposeGoalWakes();
      }
      return;
    }
    if (
      mode === "closed trial with revoked delivery" ||
      mode === "closed trial with historical unbound delivery"
    ) {
      const isRevoked = mode === "closed trial with revoked delivery";
      if (isRevoked) {
        const active = createHost(session.spaceId);
        try {
          await active.jobHandlers["goal.recover"]!(payload);
        } finally {
          active.disposeGoalWakes();
        }
        await system.goal.update({
          where: { id: goalId },
          data: { grantEpoch: { increment: 1n } },
        });
      } else {
        await system.goalOutbox.updateMany({
          where: { goalId, channel: "external" },
          data: { state: "uncertain", attempt: 1n },
        });
      }
      const lookup = vi.fn<GoalDeliveryReceiptLookup>(async () => undefined);
      const closed = createHost(session.spaceId, true, false, lookup);
      try {
        const backup = await jobsByKey(key);
        await expect(closed.jobHandlers["goal.recover"]!(payload)).rejects.toBeInstanceOf(
          RetryJobLaterError,
        );
        expect(await jobsByKey(key)).toEqual(backup);
        expect(
          await readSystem.goalOutbox.findFirstOrThrow({
            where: { goalId, channel: "external" },
          }),
        ).toMatchObject({ state: "uncertain", attempt: 1n, receiptRef: null });
        expect(lookup).not.toHaveBeenCalled();
        expect(send).toHaveBeenCalledTimes(isRevoked ? 1 : 0);
      } finally {
        closed.disposeGoalWakes();
      }
      return;
    }
    const host = createHost(session.spaceId);
    try {
      await host.jobHandlers["goal.recover"]!(payload);
      await expect(host.jobHandlers["goal.recover"]!(payload)).rejects.toBeInstanceOf(
        RetryJobLaterError,
      );
      expect(send).toHaveBeenCalledTimes(1);
      expect(await jobsByKey(key)).toHaveLength(1);
      expect(
        await readSystem.goalOutbox.findFirstOrThrow({ where: { goalId, channel: "external" } }),
      ).toMatchObject({ state: "uncertain", attempt: 1n, receiptRef: null });

      if (mode === "trial with lookup" || mode === "closed trial with lookup") {
        const lookup = vi.fn<GoalDeliveryReceiptLookup>(async ({ idempotencyKey, destination }) => {
          expect(idempotencyKey).toBe(`goal-delivery:${row.deliveryKey}`);
          expect(destination.id).toBe(row.recipientKey);
          const providerHandle = received.get(idempotencyKey);
          return providerHandle ? { providerHandle, status: "accepted" } : undefined;
        });
        if (mode === "closed trial with lookup") {
          const wrong = createHost(randomUUID(), true, false, lookup);
          try {
            await expect(wrong.jobHandlers["goal.recover"]!(payload)).rejects.toBeInstanceOf(
              RetryJobLaterError,
            );
            expect(lookup).not.toHaveBeenCalled();
            expect(await jobsByKey(key)).toHaveLength(1);
          } finally {
            wrong.disposeGoalWakes();
          }
        }
        const recovered = createHost(session.spaceId, true, mode === "trial with lookup", lookup);
        try {
          await recovered.jobHandlers["goal.recover"]!(payload);
          await recovered.jobHandlers["goal.recover"]!(payload);
          const persisted = await readSystem.goalOutbox.findFirstOrThrow({
            where: { goalId, channel: "external" },
          });
          expect(persisted).toMatchObject({ state: "accepted", attempt: 1n });
          const original = await readSystem.messagingOutbound.findUniqueOrThrow({
            where: { idempotencyKey: `goal-delivery:${row.deliveryKey}` },
          });
          expect(persisted.receiptRef).toBe(original.id);
          expect(original.providerHandle).toBe(received.get(original.idempotencyKey));
          expect(await jobsByKey(key)).toEqual([]);
          expect(lookup).toHaveBeenCalledOnce();
          expect(received.size).toBe(1);
          expect(send).toHaveBeenCalledOnce();
        } finally {
          recovered.disposeGoalWakes();
        }
        return;
      }

      const nextGeneration = String(generation + 1n);
      const { key: nextKey } = goalJobKey({
        stage: "delivery",
        workId: row.workId,
        generation: nextGeneration,
      });
      await system.$transaction(async (tx) => {
        await tx.goal.update({ where: { id: goalId }, data: { generation: generation + 1n } });
        await createGoalBackups(jobs).coverIn(tx, "delivery", row.workId, nextGeneration, 60, 30);
      });
      await host.jobHandlers["goal.recover"]!(payload);
      expect(await jobsByKey(key)).toEqual([]);
      expect(await jobsByKey(nextKey)).toHaveLength(1);
      expect(send).toHaveBeenCalledTimes(1);
    } finally {
      host.disposeGoalWakes();
    }
  });
});
