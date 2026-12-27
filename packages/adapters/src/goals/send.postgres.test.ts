import { randomUUID } from "node:crypto";
import type { MessagingSurface } from "@rakazo/adapter-kit";
import { goalJobKey, messagingSendJobKey, RetryJobLaterError } from "@rakazo/adapter-kit";
import { deferred } from "@rakazo/core/test-async";
import { asSystem, createDb, createPool, runAsSystem, traceGoal } from "@rakazo/db";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { applyMessagingOutboundStatus } from "../messaging/messaging-delivery-status.js";
import {
  MESSAGING_SEND_STALE_MS,
  MessagingOutboundQueue,
} from "../messaging/messaging-outbound-queue.js";
import { createRunRuntime } from "../runs/assembly/run-runtime.js";
import { GraphileJobPublisher } from "../runs/wakeups/wakeup.js";
import { createGoalBackups } from "./backup.js";
import { offlineGoalMessaging, stageOwnerDelivery } from "./delivery.fixture.js";
import type { GoalDeliveryReceiptLookup } from "./send.js";
import { createStartDelivery } from "./send.js";

const runtimeUrl = process.env.DATABASE_URL;
const ownerUrl = process.env.DATABASE_MIGRATION_URL;
const describePostgres =
  process.env.VERIFY_DATABASE === "1" && runtimeUrl && ownerUrl ? describe : describe.skip;

describePostgres("committed goal delivery (PostgreSQL)", () => {
  let db: ReturnType<typeof createDb>;
  let owner: ReturnType<typeof createPool>;
  let jobs: GraphileJobPublisher;
  beforeAll(() => {
    db = createDb(runtimeUrl!, { encryptContent: true });
    owner = createPool(ownerUrl!);
    jobs = new GraphileJobPublisher(db.pool);
  });
  afterAll(async () => {
    await jobs?.close();
    await owner?.end();
    if (db) {
      await db.prisma.$disconnect();
      await db.pool.end();
    }
  });

  async function backup(key: string) {
    const result = await owner.query(
      "SELECT run_at<=now() AS due FROM graphile_worker._private_jobs WHERE key=$1",
      [key],
    );
    return result.rows;
  }

  async function fixture(producerCallId?: string, automatic = false) {
    const system = asSystem(db.prisma);
    const delivery = await stageOwnerDelivery(db.prisma, { producerCallId, automatic });
    const { goalId, session, row } = delivery;
    const { workId } = row;
    const generation = String(delivery.generation);
    const { key, payload } = goalJobKey({ stage: "delivery", workId, generation });
    if (!automatic)
      await system.$transaction((tx) =>
        createGoalBackups(jobs).coverIn(tx, "delivery", workId, generation, 60, 30),
      );
    const handle = randomUUID();
    const sendToThread = vi.fn<MessagingSurface["sendToThread"]>(async () => ({ handle }));
    const messaging = offlineGoalMessaging(sendToThread, `dm-${goalId}`);
    const get = vi.fn(async () => Buffer.from("approved-body"));
    const queue = new MessagingOutboundQueue({
      prisma: db.prisma,
      goalDeliverySpaceId: session.spaceId,
      jobs,
      artifacts: { get },
      events: { sendUserMessage: vi.fn(), notify: vi.fn() },
      messaging,
    });
    const start = createStartDelivery(db.prisma, jobs, session.spaceId, queue);
    const recover = async (enabled = true, spaceId = session.spaceId, configured = true) => {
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
          jobs,
          events: {},
          runtime: { run: vi.fn() },
          pageRevisionRuntime: {},
          messaging: configured ? messaging : undefined,
          artifacts: { get },
          goalRecoveryEnabled: enabled,
          goalRecoveryOptions: { spaceId },
        } as unknown as Host[2],
      );
      try {
        await host.jobHandlers["goal.recover"]!(payload);
      } finally {
        host.disposeGoalWakes();
      }
    };
    const read = () =>
      system.goalOutbox.findFirstOrThrow({ where: { goalId, channel: "external" } });
    const channel = () =>
      system.messagingOutbound.findUniqueOrThrow({
        where: { idempotencyKey: `goal-delivery:${row.deliveryKey}` },
      });
    const callback = (status: string) =>
      runAsSystem("offline signed callback", () =>
        applyMessagingOutboundStatus(db.prisma, {
          type: "status",
          status,
          provider: "email",
          handle,
        }),
      );
    return {
      system,
      delivery,
      key,
      queue,
      sendToThread,
      messaging,
      get,
      handle,
      start: () => start(workId, generation),
      recover,
      lookup: (lookup: GoalDeliveryReceiptLookup) =>
        createStartDelivery(
          db.prisma,
          jobs,
          session.spaceId,
          undefined,
          lookup,
        )(workId, generation),
      read,
      channel,
      callback,
    };
  }

  it("leaves the original job for an enabled host in the owning Space", async () => {
    const f = await fixture();
    await expect(f.recover(false)).rejects.toBeInstanceOf(RetryJobLaterError);
    await expect(f.recover(true, f.delivery.session.spaceId, false)).rejects.toBeInstanceOf(
      RetryJobLaterError,
    );
    await expect(f.recover(true, randomUUID())).rejects.toBeInstanceOf(RetryJobLaterError);
    expect(await f.read()).toMatchObject({ state: "pending", attempt: 0n });
    expect(await backup(f.key)).toHaveLength(1);
    expect(f.sendToThread).not.toHaveBeenCalled();
    await f.recover();
    expect(await f.read()).toMatchObject({ state: "accepted", attempt: 1n });
  });

  it.each(["pending", "deferred"])(
    "retires only the older %s backup on a receipt-only host",
    async (state) => {
      const f = await fixture(undefined, true);
      const { row, generation, goalId, session } = f.delivery;
      const lookup = vi.fn<GoalDeliveryReceiptLookup>(async () => undefined);
      expect(await backup(f.key)).toHaveLength(1);
      if (state === "deferred") {
        await f.system.goalOutbox.updateMany({
          where: { goalId, channel: "external" },
          data: { notBefore: new Date(Date.now() + 60000) },
        });
        await f.start();
      }
      const stored = await f.read();
      expect(stored).toMatchObject({ state, attempt: 0n });
      const recover = (spaceId = session.spaceId) => f.recover(true, spaceId, false);
      const before = await backup(f.key);
      expect(before).toHaveLength(1);
      await expect(recover()).rejects.toBeInstanceOf(RetryJobLaterError);
      await expect(f.lookup(lookup)).rejects.toBeInstanceOf(RetryJobLaterError);
      expect(await backup(f.key)).toEqual(before);
      const next = String(generation + 1n);
      const nextKey = goalJobKey({ stage: "delivery", workId: row.workId, generation: next }).key;
      await f.system.$transaction(async (tx) => {
        await tx.goal.update({ where: { id: goalId }, data: { generation: generation + 1n } });
        await createGoalBackups(jobs).coverIn(tx, "delivery", row.workId, next, 60, 30);
      });
      await expect(recover(randomUUID())).rejects.toBeInstanceOf(RetryJobLaterError);
      expect(await backup(f.key)).toEqual(before);
      const later = await backup(nextKey);
      expect(later).toHaveLength(1);
      await recover();
      expect(await backup(f.key)).toEqual([]);
      await recover();
      await f.lookup(lookup);
      expect(await backup(f.key)).toEqual([]);
      expect(await backup(nextKey)).toEqual(later);
      expect(await f.read()).toEqual(stored);
      expect(lookup).not.toHaveBeenCalled();
      expect(f.sendToThread).not.toHaveBeenCalled();
    },
  );

  it("refuses an unbound text handoff colliding with a staged attachment", async () => {
    const f = await fixture();
    const { identity, row } = f.delivery;
    const id = await f.system.$transaction((tx) =>
      f.queue.handoffIn(tx, row.deliveryKey, {
        kind: "dm",
        identityId: identity.id,
        body: "different content",
      }),
    );
    await f.queue.sendJob(id);
    expect((await f.channel()).status).toBe("failed");
    await expect(f.recover()).rejects.toBeInstanceOf(RetryJobLaterError);
    expect(f.sendToThread).not.toHaveBeenCalled();
    expect(await f.read()).toMatchObject({ state: "pending", attempt: 0n });
    expect(await backup(f.key)).toHaveLength(1);
  });

  it("races the post-commit start with recovery, sends only the approved original, and merges duplicate callbacks", async () => {
    const f = await fixture();
    const { row, identity } = f.delivery;
    const other = await f.system.$transaction((tx) =>
      createGoalBackups(jobs).coverIn(tx, "delivery", row.workId, "8", 60, 30),
    );
    await Promise.all(
      [f.start(), f.recover()].map(async (result) => {
        try {
          await result;
        } catch (error) {
          expect(error).toBeInstanceOf(RetryJobLaterError);
        }
      }),
    );
    const channel = await f.channel();
    expect(channel).toMatchObject({
      identityId: identity.id,
      providerHandle: f.handle,
      deliveryStatus: "accepted",
    });
    expect(f.sendToThread).toHaveBeenCalledTimes(1);
    expect(f.sendToThread.mock.calls[0]?.[0]).toEqual({
      threadId: `dm-${f.delivery.goalId}`,
      body: "",
      idempotencyKey: channel.idempotencyKey,
      attachment: {
        name: "result.txt",
        mimeType: "text/plain",
        data: Buffer.from("approved-body"),
      },
    });
    expect(await f.read()).toMatchObject({
      state: "accepted",
      attempt: 1n,
      receiptRef: channel.id,
    });
    expect(await backup(f.key)).toEqual([]);
    expect(await backup(other)).toHaveLength(1);
    expect(await backup(messagingSendJobKey(channel.id))).toEqual([]);
    await Promise.all([f.callback("DELIVERED"), f.callback("DELIVERED")]);
    await f.callback("SENT");
    await f.recover();
    expect(await f.read()).toMatchObject({
      state: "confirmed",
      attempt: 1n,
      receiptRef: channel.id,
    });
    expect(f.sendToThread).toHaveBeenCalledTimes(1);
  });

  it.each([
    "source",
    "attempt",
    "address",
    "generation",
    "changed bytes",
    "revoked during read",
  ] as const)("denies delayed dispatch after a change in %s", async (change) => {
    const f = await fixture();
    const { goalId, identity } = f.delivery;
    vi.spyOn(f.queue, "send").mockResolvedValueOnce();
    await f.start();
    const channel = await f.channel();
    const revoke = () =>
      f.system.goalSource.updateMany({ where: { goalId }, data: { epoch: { increment: 1n } } });
    if (change === "source") await revoke();
    if (change === "attempt")
      await f.system.goalAction.updateMany({
        where: { goalId },
        data: { attempt: { increment: 1n } },
      });
    if (change === "address")
      await f.system.messagingIdentity.update({
        where: { id: identity.id },
        data: { address: "new@example.test" },
      });
    if (change === "generation")
      await f.system.goal.update({
        where: { id: goalId },
        data: { generation: { increment: 1n } },
      });
    if (change === "changed bytes") f.get.mockResolvedValueOnce(Buffer.from("tampered-body"));
    if (change === "revoked during read")
      f.get.mockImplementationOnce(async () => {
        await revoke();
        return Buffer.from("approved-body");
      });
    await f.queue.sendJob(channel.id);
    expect((await f.channel()).status).toBe("failed");
    expect(f.sendToThread).not.toHaveBeenCalled();
    if (change !== "changed bytes" && change !== "revoked during read")
      expect(f.get).not.toHaveBeenCalled();
    expect((await f.read()).receiptRef).toBeNull();
    if (change === "generation") {
      await f.recover();
      expect(await backup(f.key)).toEqual([]);
      expect(f.sendToThread).not.toHaveBeenCalled();
    }
    if (change !== "attempt" && change !== "generation") {
      expect((await f.read()).state).toBe("failed");
      expect(await backup(f.key)).toEqual([]);
    }
  });

  it("settles a late attachment refusal without dispatching the original or releasing it for retry", async () => {
    const f = await fixture();
    const reading = deferred<void>();
    const bytes = deferred<Buffer<ArrayBuffer>>();
    f.get.mockImplementationOnce(async () => {
      reading.resolve();
      return bytes.promise;
    });
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    try {
      const started = f.start();
      await Promise.race([
        reading.promise,
        started.then(() => {
          throw new Error("No attachment read");
        }),
      ]);
      await vi.advanceTimersByTimeAsync(MESSAGING_SEND_STALE_MS);
      await started;
      expect((await f.read()).state).toBe("uncertain");
    } finally {
      vi.useRealTimers();
      bytes.resolve(Buffer.from("not the approved bytes"));
    }
    await vi.waitFor(async () => expect((await f.read()).state).toBe("failed"), { timeout: 3000 });
    expect((await f.channel()).status).toBe("failed");
    expect(await backup(f.key)).toEqual([]);
    expect(f.sendToThread).not.toHaveBeenCalled();
  });

  it("does not spend the channel claim of a different owner, even during attachment I/O", async () => {
    const f = await fixture();
    f.get.mockImplementationOnce(async () => {
      const row = await f.channel();
      const replaced = new Date(row.updatedAt.getTime() + 1000);
      await f.system.messagingOutbound.update({
        where: { id: row.id },
        data: { claimedAt: replaced, updatedAt: replaced },
      });
      return Buffer.from("approved-body");
    });
    await f.start();
    expect(f.sendToThread).not.toHaveBeenCalled();
    expect(await f.channel()).toMatchObject({ status: "sent", providerHandle: null });
    expect(await f.read()).toMatchObject({ state: "uncertain", receiptRef: null });
    expect(await backup(f.key)).toHaveLength(1);
  });

  it("rolls back a known handoff failure and makes the exact backup due immediately", async () => {
    const f = await fixture();
    vi.spyOn(f.queue, "handoffIn").mockRejectedValueOnce(new Error("channel refused"));
    await expect(f.start()).rejects.toThrow("channel refused");
    expect(await f.read()).toMatchObject({ state: "pending", attempt: 0n });
    expect(await backup(f.key)).toEqual([{ due: true }]);
    await f.recover();
    expect(await f.read()).toMatchObject({ state: "accepted", attempt: 1n });
    expect(f.sendToThread).toHaveBeenCalledTimes(1);
  });

  it.each([
    ["read", "accepted", "read"],
    ["delivered", "accepted", "delivered"],
    [null, "confirmed", "delivered"],
  ] as const)(
    "merges an early %s callback with %s lookup evidence",
    async (early, status, expected) => {
      const f = await fixture();
      f.sendToThread.mockRejectedValueOnce(new Error("lost after send"));
      await f.start();
      if (early) await f.callback(early);
      const where = { provider_handle: { provider: "email", handle: f.handle } };
      const buffered = await f.system.messagingDeliveryReceipt.findUnique({ where });
      if (early) expect(buffered?.status).toBe(early);
      await f.lookup(async () => ({ providerHandle: f.handle, status }));
      const channel = await f.channel();
      expect(channel).toMatchObject({
        providerHandle: f.handle,
        deliveryStatus: expected,
        deliveredAt: buffered?.occurredAt ?? expect.any(Date),
      });
      expect(await f.read()).toMatchObject({ state: "confirmed", receiptRef: channel.id });
      expect(await f.system.messagingDeliveryReceipt.findUnique({ where })).toBeNull();
      expect(await backup(f.key)).toEqual([]);
      expect(f.sendToThread).toHaveBeenCalledOnce();
    },
  );

  it("keeps contradictory early failure evidence for reconciliation", async () => {
    const f = await fixture();
    f.sendToThread.mockRejectedValueOnce(new Error("lost after send"));
    await f.start();
    await f.callback("failed");
    await expect(
      f.lookup(async () => ({ providerHandle: f.handle, status: "accepted" })),
    ).rejects.toBeInstanceOf(RetryJobLaterError);
    expect(await f.read()).toMatchObject({ state: "uncertain", receiptRef: null });
    expect((await f.channel()).providerHandle).toBeNull();
    expect(
      await f.system.messagingDeliveryReceipt.findUnique({
        where: { provider_handle: { provider: "email", handle: f.handle } },
      }),
    ).toMatchObject({ status: "failed" });
    expect(await backup(f.key)).toHaveLength(1);
    expect(f.sendToThread).toHaveBeenCalledOnce();
  });

  it("serializes two lost responses that resolve to the same channel receipt", async () => {
    const pair = [await fixture(), await fixture()];
    const handle = randomUUID();
    for (const f of pair) {
      f.sendToThread.mockRejectedValueOnce(new Error("response lost after acceptance"));
      await f.start();
      expect(await f.read()).toMatchObject({ state: "uncertain", receiptRef: null });
    }
    const blocker = await owner.connect();
    const lookup: GoalDeliveryReceiptLookup = async () => ({
      providerHandle: handle,
      status: "accepted",
    });
    try {
      await blocker.query("BEGIN");
      await blocker.query("SELECT pg_advisory_xact_lock(hashtextextended($1, 0))", [
        `messaging_delivery:email:${handle}`,
      ]);
      const pending = Promise.allSettled(pair.map((f) => f.lookup(lookup)));
      try {
        await vi.waitFor(
          async () => {
            const waiting = await blocker.query(`
              SELECT DISTINCT pid FROM pg_locks WHERE NOT granted AND locktype='advisory'
                AND pg_backend_pid() = ANY(pg_blocking_pids(pid))
            `);
            expect(waiting.rows).toHaveLength(2);
          },
          { timeout: 3000 },
        );
      } finally {
        await blocker.query("ROLLBACK");
      }
      const results = await pending;
      expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(1);
      expect(results.find((r) => r.status === "rejected")?.reason).toBeInstanceOf(
        RetryJobLaterError,
      );
    } finally {
      blocker.release();
    }
    const states = [];
    for (const f of pair) {
      const channel = await f.channel();
      const outbox = await f.read();
      states.push(outbox.state);
      const won = outbox.state === "accepted";
      expect(channel.providerHandle).toBe(won ? handle : null);
      expect(outbox.receiptRef).toBe(won ? channel.id : null);
      expect(await backup(f.key)).toHaveLength(won ? 0 : 1);
      expect(f.sendToThread).toHaveBeenCalledOnce();
    }
    expect(states.sort()).toEqual(["accepted", "uncertain"]);
  });

  it("keeps a lost response for lookup only, then settles persisted channel evidence without resending", async () => {
    const producerCallId = randomUUID();
    const f = await fixture(producerCallId);
    const { goalId, row, session, request } = f.delivery;
    const trace = (callId = producerCallId) =>
      runAsSystem("trace recovered offline delivery", () =>
        db.prisma.$transaction(
          async (tx) => {
            await tx.$executeRaw`SET TRANSACTION READ ONLY`;
            return traceGoal(
              tx,
              { ...session, goalId },
              { kind: "delivery", delivery: row, callId },
            );
          },
          { isolationLevel: "RepeatableRead" },
        ),
      );
    const received: string[] = [];
    const receive = async () => {
      received.push(randomUUID());
      throw new Error("lost response after receiver acceptance");
    };
    f.sendToThread.mockImplementation(receive);
    await f.start();
    const channel = await f.channel();
    await expect(f.recover()).rejects.toBeInstanceOf(RetryJobLaterError);
    expect(await backup(f.key)).toHaveLength(1);
    expect(await f.read()).toMatchObject({ state: "uncertain", attempt: 1n, receiptRef: null });
    await expect(trace()).resolves.toMatchObject({ kind: "broken", at: "receipt" });
    expect(received).toHaveLength(1);
    const [receipt] = received;
    await expect(f.recover()).rejects.toBeInstanceOf(RetryJobLaterError);
    expect(received).toEqual([receipt]);
    await expect(f.lookup(async () => undefined)).rejects.toBeInstanceOf(RetryJobLaterError);
    const lookup = vi.fn<GoalDeliveryReceiptLookup>(async ({ idempotencyKey, destination }) => {
      expect(idempotencyKey).toBe(channel.idempotencyKey);
      expect(destination.id).toBe(row.recipientKey);
      return receipt ? { providerHandle: receipt, status: "accepted" } : undefined;
    });
    await f.lookup(lookup);
    expect(lookup).toHaveBeenCalledOnce();
    expect(await f.read()).toMatchObject({
      state: "accepted",
      attempt: 1n,
      receiptRef: channel.id,
    });
    const usage = await f.system.usageRecord.findUniqueOrThrow({
      where: { callId: producerCallId },
    });
    await expect(trace()).resolves.toMatchObject({
      kind: "chain",
      delivery: { op: "accepted", reference: channel.id },
      approval: { op: "approve" },
      inputs: [{ version: request.attachment }],
      reservation: { op: "settled" },
      usage: { reference: usage.id },
    });
    await expect(trace(randomUUID())).resolves.toEqual({
      kind: "broken",
      at: "reservation",
      key: "callId",
      reason: "mismatch",
    });
    expect(await backup(f.key)).toEqual([]);
    expect(f.sendToThread).toHaveBeenCalledTimes(1);
    expect(received).toEqual([receipt]);
    await expect(receive()).rejects.toThrow("lost response after receiver acceptance");
    expect(received).toHaveLength(2);
  });
});
