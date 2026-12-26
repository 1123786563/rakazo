import { randomUUID } from "node:crypto";
import type { GoalJobPayload } from "@rakazo/adapter-kit";
import { goalJobKey } from "@rakazo/adapter-kit";
import { deliveryKey } from "@rakazo/core";
import { deferred } from "@rakazo/core/test-async";
import type { Prisma, PrismaClient } from "@rakazo/db";
import {
  asSystem,
  createDb,
  createPool,
  provisionMessagingIdentity,
  runAsSystem,
} from "@rakazo/db";
import type { Pool } from "pg";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { MessagingOutboundQueue } from "../messaging/messaging-outbound-queue.js";
import { createBackgroundJobHandlers } from "../runs/wakeups/background-job-handlers.js";
import { GraphileJobPublisher } from "../runs/wakeups/wakeup.js";
import { createGoalBackups } from "./backup.js";
import { createStartDelivery } from "./send.js";

const runtimeUrl = process.env.DATABASE_URL;
const ownerUrl = process.env.DATABASE_MIGRATION_URL;
const describePostgres =
  process.env.VERIFY_DATABASE === "1" && runtimeUrl && ownerUrl ? describe : describe.skip;

describePostgres("goal delivery start and recovery (PostgreSQL)", () => {
  let db: ReturnType<typeof createDb>;
  let system: PrismaClient;
  let owner: Pool;
  let jobs: GraphileJobPublisher;
  let chat: Awaited<ReturnType<typeof provisionMessagingIdentity>>;
  let membershipId: string;
  let memberThreadId: string;

  beforeAll(async () => {
    db = createDb(runtimeUrl!);
    system = asSystem(db.prisma);
    owner = createPool(ownerUrl!);
    jobs = new GraphileJobPublisher(db.pool);
    chat = await runAsSystem("goal send fixture", () =>
      provisionMessagingIdentity(db.prisma, {
        provider: "email",
        address: `goal-send-${randomUUID()}@example.test`,
      }),
    );
    membershipId = (
      await system.spaceMember.findFirstOrThrow({
        where: { spaceId: chat.spaceId, userId: chat.userId },
        select: { id: true },
      })
    ).id;
    memberThreadId = (
      await system.thread.upsert({
        where: { memberBotId_memberUserId: { memberBotId: chat.botId, memberUserId: chat.userId } },
        create: {
          spaceId: chat.spaceId,
          userId: chat.userId,
          memberBotId: chat.botId,
          memberUserId: chat.userId,
        },
        update: {},
        select: { id: true },
      })
    ).id;
  });

  afterAll(async () => {
    await jobs?.close();
    await owner?.end();
    if (db) {
      await db.prisma.$disconnect();
      await db.pool.end();
    }
  });

  type Row = { state: string; attempt: bigint; leaseUntil: Date | null; receiptRef: string | null };
  const recipient = "fixture-recipient";

  async function fixture(
    options: {
      initial?: "pending" | "uncertain";
      beforeOwns?: () => Promise<void>;
      mode?: "clean-failure" | "lost-reply";
    } = {},
  ) {
    const goalId = randomUUID();
    const key = deliveryKey(goalId, "1", recipient, "external");
    const workId = `delivery-${randomUUID()}`;
    const generation = "3";
    const job = goalJobKey({ stage: "delivery", workId, generation });
    const sibling = goalJobKey({ stage: "delivery", workId, generation: "4" });
    const intent = {
      kind: "team" as const,
      threadId: `fixture:${randomUUID()}`,
      body: "approved result",
    };
    const lane = { identityId: null, threadId: intent.threadId };
    const receipt = {
      key,
      recipient,
      attempt: "3",
      ref: "accepted-receipt",
      status: "accepted" as const,
    };
    const effects = vi.fn<(body: string) => void>();
    const queue = new MessagingOutboundQueue({
      prisma: system,
      messaging: {
        describe: () => ({
          id: "fixture",
          contractVersion: "1",
          adapterVersion: "0.1.0",
          capabilities: { providers: [] },
        }),
        platforms: () => [],
        handleWebhook: () => null,
        onInbound: () => undefined,
        async sendToThread({ body }) {
          effects(body);
          return { handle: receipt.ref };
        },
        openDirectThread: vi.fn(),
        acknowledge: vi.fn(),
      },
      events: { sendUserMessage: vi.fn(), notify: vi.fn() },
      jobs,
      artifacts: { get: vi.fn() },
    });
    const backups = createGoalBackups(jobs);
    const setup = async (tx: Prisma.TransactionClient) => {
      await tx.goal.create({
        data: {
          id: goalId,
          spaceId: chat.spaceId,
          ownerId: chat.userId,
          membershipId,
          botId: chat.botId,
          threadId: memberThreadId,
          creationKey: goalId,
          creationHash: "hash",
          instructionRef: "instruction",
          policyRef: "policy",
          generation: 7n,
          grantEpoch: 9n,
        },
      });
      await tx.goalBatch.create({
        data: { goalId, batchId: "b1", state: "closed", generation: 7n },
      });
      await tx.goalAction.create({
        data: {
          goalId,
          batchId: "b1",
          actionId: "a1",
          state: "approved",
          requestHash: "hash",
          grantEpoch: 9n,
          connectionVersion: 1n,
          expiresAt: new Date(Date.now() + 60_000),
        },
      });
      await tx.$executeRaw`
        INSERT INTO goal_outbox ("goalId","deliveryKey","recipientKey",channel,generation,"grantEpoch",
          "actionId","payloadHash","notBefore",state,attempt)
        VALUES (${goalId},${key},${recipient},'external',7,9,'a1','hash',clock_timestamp(),${options.initial ?? "pending"},3)
      `;
      await backups.coverIn(tx, "delivery", workId, generation, 120, 30);
      await backups.coverIn(tx, "delivery", workId, "4", 120, 30);
    };

    async function readOutbox() {
      return (
        await owner.query<{ state: string; attempt: string; receiptRef: string | null }>(
          'SELECT state, attempt, "receiptRef" FROM goal_outbox WHERE "goalId"=$1 AND "deliveryKey"=$2',
          [goalId, key],
        )
      ).rows[0];
    }

    async function readJob(keyToRead: string) {
      return (
        await owner.query<{ key: string; revision: number; run_at: Date }>(
          "SELECT key, revision, run_at FROM graphile_worker._private_jobs WHERE key=$1",
          [keyToRead],
        )
      ).rows[0];
    }

    // Stand-in for B22 until its reducer lands, using the actual tables and lock order.
    async function lockCurrent(tx: Prisma.TransactionClient, payload: GoalJobPayload) {
      if (payload.workId !== workId) return;
      const [goal] = await tx.$queryRaw<
        Array<{ generation: bigint; grantEpoch: bigint; phase: string }>
      >`
        SELECT generation, "grantEpoch", phase FROM goals WHERE id=${goalId} FOR UPDATE
      `;
      const [action] = await tx.$queryRaw<
        Array<{ state: string; grantEpoch: bigint; expiresAt: Date }>
      >`
        SELECT state, "grantEpoch", "expiresAt" FROM goal_actions
        WHERE "goalId"=${goalId} AND "actionId"='a1' FOR UPDATE
      `;
      const [row] = await tx.$queryRaw<Row[]>`
        SELECT state, attempt, "leaseUntil", "receiptRef" FROM goal_outbox
        WHERE "goalId"=${goalId} AND "deliveryKey"=${key} AND "recipientKey"=${recipient}
          AND channel='external' AND generation=7 AND "grantEpoch"=9 FOR UPDATE
      `;
      const [{ now }] = await tx.$queryRaw<[{ now: Date }]>`SELECT clock_timestamp() AS now`;
      if (
        goal?.generation !== 7n ||
        goal.grantEpoch !== 9n ||
        goal.phase === "stopped" ||
        action?.state !== "approved" ||
        action.grantEpoch !== 9n ||
        action.expiresAt <= now ||
        !row ||
        row.attempt.toString() !== payload.generation
      )
        return;
      return { row, now };
    }

    const sendFirst = vi.fn<Parameters<typeof createStartDelivery>[0]["sendFirst"]>(async () => {
      // A distinct connection can take the lock while the channel executor runs.
      await owner.query('SELECT 1 FROM goal_outbox WHERE "goalId"=$1 FOR UPDATE NOWAIT', [goalId]);
      if (options.mode === "clean-failure") return { kind: "not-sent" };
      if (options.mode === "lost-reply") throw new Error("offline receiver did not reply");
      effects(intent.body);
      return { kind: "receipt", receipt };
    });
    const lookup = vi.fn<Parameters<typeof createStartDelivery>[0]["lookup"]>(async (claim) => {
      if (!claim.channelRecordId) return null;
      const row = await system.messagingOutbound.findUnique({
        where: { id: claim.channelRecordId },
        select: { providerHandle: true },
      });
      return row?.providerHandle === receipt.ref ? receipt : null;
    });
    const start = createStartDelivery({
      prisma: system,
      jobs,
      sendFirst,
      lookup,
      async claimIn(tx, payload) {
        const current = await lockCurrent(tx, payload);
        if (!current || current.row.state === "accepted") return { kind: "stale" };
        const { row, now } = current;
        const frozen = {
          recipient,
          attempt: row.attempt.toString(),
          lookup: true,
          dedupUntil: now.getTime() + 60_000,
          reviewOwner: "fixture",
        };
        if (row.state === "sending" && row.leaseUntil && row.leaseUntil > now)
          return { kind: "held" };
        if (row.state === "uncertain" || row.state === "sending") {
          const mapped = await tx.messagingOutbound.findUnique({
            where: { idempotencyKey: `goal-delivery:${key}` },
            select: { id: true },
          });
          return {
            kind: "owned",
            route: "lookup",
            channelRecordId: mapped?.id ?? null,
            deliveryKey: key,
            frozen,
          };
        }
        await tx.$executeRaw`
          UPDATE goal_outbox SET state='sending', "leaseUntil"=clock_timestamp()+interval '30 seconds'
          WHERE "goalId"=${goalId} AND "deliveryKey"=${key}
        `;
        return { kind: "owned", route: "first", deliveryKey: key, frozen };
      },
      async ownsIn(tx, payload, claim) {
        await options.beforeOwns?.();
        const locked = await lockCurrent(tx, payload);
        return Boolean(
          locked &&
            (claim.route === "lookup" ||
              (locked.row.state === "sending" &&
                locked.row.leaseUntil &&
                locked.row.leaseUntil > locked.now)),
        );
      },
      async finishIn(tx, payload, _claim, outcome) {
        if (!(await lockCurrent(tx, payload))) return false;
        const state =
          outcome.kind === "receipt"
            ? outcome.receipt.status
            : outcome.kind === "not-sent"
              ? "pending"
              : "uncertain";
        const ref = outcome.kind === "receipt" ? outcome.receipt.ref : null;
        await tx.$executeRaw`
          UPDATE goal_outbox SET state=${state}, "receiptRef"=${ref}, "leaseUntil"=NULL
          WHERE "goalId"=${goalId} AND "deliveryKey"=${key}
        `;
        return true;
      },
    });
    const handlers = createBackgroundJobHandlers({
      prisma: system,
      jobs,
      messagingDelivery: queue,
      startGoalDelivery: start,
    } as unknown as Parameters<typeof createBackgroundJobHandlers>[0]);
    return {
      effects,
      generation,
      goalId,
      handlers,
      intent,
      job,
      key,
      lane,
      lookup,
      queue,
      readJob,
      readOutbox,
      setup,
      sibling,
      start,
      workId,
    };
  }

  it("starts after commit and releases only its own backup", async () => {
    const f = await fixture();
    await system.$transaction(f.setup);
    const siblingBefore = await f.readJob(f.sibling.key);
    expect(await f.readJob(f.job.key)).toBeDefined();
    await expect(f.start(f.workId, f.generation)).resolves.toBe("sent");
    await f.handlers["goal.recover"]!(f.job.payload);
    expect(f.effects).toHaveBeenCalledTimes(1);
    expect(await f.readOutbox()).toMatchObject({
      state: "accepted",
      receiptRef: "accepted-receipt",
    });
    expect(await f.readJob(f.job.key)).toBeUndefined();
    expect(await f.readJob(f.sibling.key)).toEqual(siblingBefore);
  });

  it("leaves no dispatch or recovery key after a staging rollback", async () => {
    const f = await fixture();
    await expect(
      system.$transaction(async (tx) => {
        await f.setup(tx);
        throw new Error("staging rolled back");
      }),
    ).rejects.toThrow("staging rolled back");
    await f.handlers["goal.recover"]!(f.job.payload);
    expect(f.effects).not.toHaveBeenCalled();
    expect(await f.readOutbox()).toBeUndefined();
    expect(await f.readJob(f.job.key)).toBeUndefined();
  });

  it("drops the old callback when its locked attempt was replaced before the send", async () => {
    const started = deferred();
    const replaced = deferred();
    const f = await fixture({
      beforeOwns: async () => {
        started.resolve();
        await replaced.promise;
      },
    });
    await system.$transaction(f.setup);
    const first = f.start(f.workId, f.generation);
    try {
      await Promise.race([
        started.promise,
        first.then(() => {
          throw new Error("Send did not recheck ownership");
        }),
      ]);
      await owner.query('UPDATE goal_outbox SET attempt=4 WHERE "goalId"=$1', [f.goalId]);
    } finally {
      replaced.resolve();
    }
    await expect(first).resolves.toBe("reconcile");
    expect(f.effects).not.toHaveBeenCalled();
    expect(await f.readOutbox()).toMatchObject({ attempt: "4", state: "sending" });
    expect(await f.readJob(f.sibling.key)).toBeDefined();
  });

  it("only looks up a mapped channel record on backup and keeps ordinary channel sends working", async () => {
    const f = await fixture({ initial: "uncertain" });
    const id = await system.$transaction(async (tx) => {
      await f.setup(tx);
      return f.queue.handoffIn(tx, f.key, f.intent);
    });
    await f.queue.send([f.lane]);
    expect(f.effects).toHaveBeenCalledTimes(1);
    await f.handlers["goal.recover"]!(f.job.payload);
    expect(f.lookup).toHaveBeenCalledWith(expect.objectContaining({ channelRecordId: id }));
    expect(f.effects).toHaveBeenCalledTimes(1);
    expect(await f.readOutbox()).toMatchObject({
      state: "accepted",
      receiptRef: "accepted-receipt",
    });
    expect(await f.readJob(f.job.key)).toBeUndefined();

    const [ordinaryId] = await system.$transaction((tx) =>
      f.queue.recordIn(tx, f.lane, [
        {
          kind: "team",
          threadId: f.lane.threadId,
          body: "ordinary",
          idempotencyKey: `ordinary:${randomUUID()}`,
        },
      ]),
    );
    await f.handlers["messaging.send"]({ outboundId: ordinaryId! });
    expect(f.effects).toHaveBeenCalledTimes(2);
    expect(f.effects).toHaveBeenLastCalledWith("ordinary");
  });

  it("advances a clean failure and keeps the existing backup time for an unknown result", async () => {
    const clean = await fixture({ mode: "clean-failure" });
    await system.$transaction(clean.setup);
    const scheduled = (await clean.readJob(clean.job.key))!.run_at;
    await expect(clean.start(clean.workId, clean.generation)).resolves.toBe("retry");
    expect((await clean.readJob(clean.job.key))!.run_at.getTime()).toBeLessThan(
      scheduled.getTime(),
    );
    expect(await clean.readOutbox()).toMatchObject({ state: "pending" });
    expect(clean.effects).not.toHaveBeenCalled();

    const unknown = await fixture({ mode: "lost-reply" });
    await system.$transaction(unknown.setup);
    const original = await unknown.readJob(unknown.job.key);
    await expect(unknown.start(unknown.workId, unknown.generation)).resolves.toBe("reconcile");
    expect(await unknown.readJob(unknown.job.key)).toEqual(original);
    expect(await unknown.readOutbox()).toMatchObject({ state: "uncertain" });
    await unknown.handlers["goal.recover"]!(unknown.job.payload);
    expect(unknown.lookup).toHaveBeenCalledTimes(1);
    expect(unknown.effects).not.toHaveBeenCalled();
  });
});
