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

  async function fixture(producerCallId?: string) {
    const system = asSystem(db.prisma);
    const delivery = await stageOwnerDelivery(db.prisma, { producerCallId });
    const { goalId, session, row } = delivery;
    const { workId } = row;
    const generation = String(delivery.generation);
    const { key, payload } = goalJobKey({ stage: "delivery", workId, generation });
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
    f.sendToThread.mockRejectedValueOnce(new Error("lost response"));
    await f.start();
    const channel = await f.channel();
    await expect(f.recover()).rejects.toBeInstanceOf(RetryJobLaterError);
    expect(await backup(f.key)).toHaveLength(1);
    expect(await f.read()).toMatchObject({ state: "uncertain", attempt: 1n, receiptRef: null });
    await expect(trace()).resolves.toMatchObject({ kind: "broken", at: "receipt" });
    await f.system.messagingOutbound.update({
      where: { id: channel.id },
      data: {
        status: "sent",
        claimedAt: null,
        provider: "email",
        providerHandle: f.handle,
        deliveryStatus: "accepted",
      },
    });
    await f.recover(true, f.delivery.session.spaceId, false);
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
  });
});
