import { randomUUID } from "node:crypto";
import type { MessagingSurface } from "@rakazo/adapter-kit";
import { messagingSendJobKey } from "@rakazo/adapter-kit";
import { deliveryKey } from "@rakazo/core";
import { deferred } from "@rakazo/core/test-async";
import type { PrismaClient } from "@rakazo/db";
import { asSystem, createDb, createPool } from "@rakazo/db";
import { unwrapJobPayload } from "@rakazo/logging";
import type { Pool } from "pg";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { GraphileJobPublisher } from "../runs/wakeups/wakeup.js";
import { MessagingSendError } from "./chat-sdk-surface.js";
import { MESSAGING_SEND_STALE_MS, MessagingOutboundQueue } from "./messaging-outbound-queue.js";

const runtimeUrl = process.env.DATABASE_URL;
const ownerUrl = process.env.DATABASE_MIGRATION_URL;
const describePostgres =
  process.env.VERIFY_DATABASE === "1" && runtimeUrl && ownerUrl ? describe : describe.skip;

describePostgres("goal delivery handoff", () => {
  let db: ReturnType<typeof createDb>;
  let system: PrismaClient;
  let owner: Pool;
  let jobs: GraphileJobPublisher;

  beforeAll(() => {
    db = createDb(runtimeUrl!);
    system = asSystem(db.prisma);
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

  function fixture(publisher = jobs) {
    const threadId = `fixture:${randomUUID()}`;
    const lane = { identityId: null, threadId };
    const key = deliveryKey(randomUUID(), "1", "recipient-1", "external");
    const intent = { kind: "team" as const, threadId, body: "approved result" };
    const effects = new Map<string, string>();
    const sendToThread = vi.fn<MessagingSurface["sendToThread"]>(async (request) => {
      const dedupeKey = request.idempotencyKey;
      if (!dedupeKey) throw new Error("The receiver requires an idempotency key");
      const handle = effects.get(dedupeKey) ?? "fixture-handle";
      effects.set(dedupeKey, handle);
      return { handle };
    });
    const openDirectThread = vi.fn<MessagingSurface["openDirectThread"]>();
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
        sendToThread,
        openDirectThread,
        acknowledge: vi.fn(),
      },
      events: { sendUserMessage: vi.fn(), notify: vi.fn() },
      jobs: publisher,
      artifacts: { get: vi.fn() },
    });
    return { effects, intent, key, lane, openDirectThread, queue, sendToThread };
  }

  async function readLane(threadId: string) {
    const { rows } = await owner.query<{
      id: string;
      idempotencyKey: string;
      providerHandle: string | null;
    }>(
      `SELECT id, "idempotencyKey", "providerHandle" FROM messaging_outbound WHERE "threadId" = $1`,
      [threadId],
    );
    return rows;
  }

  async function readJob(outboundId: string) {
    const { rows } = await owner.query<{ key: string; payload: unknown; revision: number }>(
      "SELECT key, payload, revision FROM graphile_worker._private_jobs WHERE key = $1",
      [messagingSendJobKey(outboundId)],
    );
    return rows;
  }

  it("replays one mapping and its original channel job, then uses only the channel sender", async () => {
    const { intent, key, lane, queue, sendToThread } = fixture();
    const handoff = () => system.$transaction((tx) => queue.handoffIn(tx, key, intent));
    const results = await Promise.all([handoff(), handoff()]);
    const id = results[0];
    expect(results).toEqual([id, id]);
    expect(await readLane(intent.threadId)).toEqual([
      { id, idempotencyKey: `goal-delivery:${key}`, providerHandle: null },
    ]);
    const before = await readJob(id);
    expect(before).toHaveLength(1);
    expect(unwrapJobPayload(before[0]?.payload).payload).toEqual({ outboundId: id });
    await expect(handoff()).resolves.toBe(id);
    expect(await readJob(id)).toEqual(before);
    await expect(
      system.$transaction((tx) => queue.handoffIn(tx, key, { ...intent, body: "changed result" })),
    ).rejects.toThrow("different destination or content");
    await expect(
      system.$transaction((tx) =>
        queue.handoffIn(tx, key, { ...intent, threadId: `${intent.threadId}-changed` }),
      ),
    ).rejects.toThrow("different destination or content");
    expect(await readJob(id)).toEqual(before);
    expect(sendToThread).not.toHaveBeenCalled();

    await queue.send([lane]);
    await queue.sendJob(id);
    await expect(handoff()).resolves.toBe(id);
    expect(sendToThread).toHaveBeenCalledTimes(1);
    expect(await readLane(intent.threadId)).toEqual([
      { id, idempotencyKey: `goal-delivery:${key}`, providerHandle: "fixture-handle" },
    ]);
    expect(await readJob(id)).toEqual([]);
  });

  it("keeps a private handoff bound to its direct route when the identity is unavailable", async () => {
    const { intent, key, queue, sendToThread } = fixture();
    const identityId = `missing:${randomUUID()}`;
    const id = await system.$transaction((tx) =>
      queue.handoffIn(tx, key, { kind: "dm", identityId, body: intent.body }),
    );
    await expect(system.$transaction((tx) => queue.handoffIn(tx, key, intent))).rejects.toThrow(
      "different destination or content",
    );
    await queue.sendJob(id);
    expect(sendToThread).not.toHaveBeenCalled();
    expect(await readLane(intent.threadId)).toEqual([]);
    const { rows } = await owner.query(
      'SELECT "identityId", "threadId", status FROM messaging_outbound WHERE id = $1',
      [id],
    );
    expect(rows).toEqual([{ identityId, threadId: null, status: "failed" }]);
  });

  it("retries a goal DM when its destination lookup times out before sending", async () => {
    const { intent, key, openDirectThread, queue, sendToThread } = fixture();
    const spaceId = randomUUID();
    const { id: identityId } = await system.$transaction(async (tx) => {
      await tx.organization.create({
        data: { id: spaceId, slug: spaceId, name: "Fixture", createdAt: new Date() },
      });
      await tx.space.create({ data: { id: spaceId, organizationId: spaceId, name: "Fixture" } });
      return tx.messagingIdentity.create({
        data: { provider: "fixture", address: spaceId, spaceId, userId: spaceId, botId: spaceId },
      });
    });
    openDirectThread.mockRejectedValueOnce(new Error("destination lookup timed out"));
    openDirectThread.mockResolvedValue(intent.threadId);
    const id = await system.$transaction((tx) =>
      queue.handoffIn(tx, key, { kind: "dm", identityId, body: intent.body }),
    );

    await expect(queue.sendJob(id)).rejects.toThrow("destination lookup timed out");
    expect(sendToThread).not.toHaveBeenCalled();
    expect(await system.messagingOutbound.findUnique({ where: { id } })).toMatchObject({
      status: "retry",
      claimedAt: null,
    });

    await queue.sendJob(id);
    expect(openDirectThread).toHaveBeenCalledTimes(2);
    expect(sendToThread).toHaveBeenCalledTimes(1);
  });

  it.each([
    { failure: "ordinary error", paused: false, permanent: false, status: "retry", sends: 1 },
    { failure: "pause", paused: true, permanent: false, status: "retry", sends: 1 },
    { failure: "permanent error", paused: false, permanent: true, status: "failed", sends: 0 },
  ])("settles a late goal DM lookup with $failure as $status", async (testCase) => {
    const { failure, paused, permanent, status, sends } = testCase;
    const { intent, key, openDirectThread, queue, sendToThread } = fixture();
    const spaceId = randomUUID();
    const { id: identityId } = await system.$transaction(async (tx) => {
      await tx.organization.create({
        data: { id: spaceId, slug: spaceId, name: "Fixture", createdAt: new Date() },
      });
      await tx.space.create({ data: { id: spaceId, organizationId: spaceId, name: "Fixture" } });
      return tx.messagingIdentity.create({
        data: { provider: "fixture", address: spaceId, spaceId, userId: spaceId, botId: spaceId },
      });
    });

    const lookup = deferred<string>();
    const started = deferred();
    openDirectThread.mockImplementationOnce(() => {
      started.resolve();
      return lookup.promise;
    });
    openDirectThread.mockResolvedValue(intent.threadId);
    const id = await system.$transaction((tx) =>
      queue.handoffIn(tx, key, { kind: "dm", identityId, body: intent.body }),
    );

    const realSetTimeout = globalThis.setTimeout;
    const timer = vi.spyOn(globalThis, "setTimeout").mockImplementation(((
      ...[fn, ms, ...args]: Parameters<typeof setTimeout>
    ) => {
      if (ms !== undefined && ms > 105_000 && ms <= 110_000) {
        // The destination lookup has to be pending when the send deadline expires.
        return realSetTimeout(() => void started.promise.then(() => fn(...args)), 0);
      }
      return realSetTimeout(fn, ms, ...args);
    }) as typeof setTimeout);
    try {
      await queue.sendJob(id);
    } finally {
      timer.mockRestore();
    }
    expect(openDirectThread).toHaveBeenCalledTimes(1);
    expect(sendToThread).toHaveBeenCalledTimes(0);
    lookup.reject(
      failure === "ordinary error"
        ? new Error("destination lookup rejected")
        : new MessagingSendError("destination lookup rejected", {
            permanent,
            retryAfterMs: null,
            paused,
          }),
    );
    await vi.waitFor(async () => {
      expect(await system.messagingOutbound.findUnique({ where: { id } })).toMatchObject({
        status,
        claimedAt: null,
      });
    });

    expect(sendToThread).not.toHaveBeenCalled();
    await queue.sendJob(id);
    expect(openDirectThread).toHaveBeenCalledTimes(1 + sends);
    expect(sendToThread).toHaveBeenCalledTimes(sends);
  });

  it("rolls back the channel row, its mapping and the backup together", async () => {
    const failed = new GraphileJobPublisher(db.pool);
    const enqueueIn = failed.enqueueIn.bind(failed);
    let abortedId: string | undefined;
    failed.enqueueIn = async (tx, job) => {
      await enqueueIn(tx, job);
      if (job.name !== "messaging.send") throw new Error("Unexpected backup job");
      abortedId = job.payload.outboundId;
      throw new Error("handoff fault after channel and backup writes");
    };
    const { intent, key, lane, queue, sendToThread } = fixture(failed);
    await expect(system.$transaction((tx) => queue.handoffIn(tx, key, intent))).rejects.toThrow(
      "handoff fault after channel and backup writes",
    );
    expect(abortedId).toBeDefined();
    expect(await readLane(intent.threadId)).toEqual([]);
    expect(await readJob(abortedId!)).toEqual([]);
    expect(sendToThread).not.toHaveBeenCalled();

    failed.enqueueIn = enqueueIn;
    const id = await system.$transaction((tx) => queue.handoffIn(tx, key, intent));
    expect(id).not.toBe(abortedId);
    await queue.send([lane]);
    await queue.sendJob(id);
    expect(sendToThread).toHaveBeenCalledTimes(1);
  });

  it("keeps the original backup and does not resend while the receipt is unknown", async () => {
    const { effects, intent, key, queue, sendToThread } = fixture();
    const id = await system.$transaction((tx) => queue.handoffIn(tx, key, intent));
    const requestStarted = deferred();
    const response = deferred();
    const accept = sendToThread.getMockImplementation()!;
    sendToThread.mockImplementationOnce(async (request, context) => {
      const result = await accept(request, context);
      requestStarted.resolve();
      await response.promise;
      return result;
    });

    const first = queue.sendJob(id);
    try {
      await Promise.race([
        requestStarted.promise,
        first.then(() => {
          throw new Error("The first request did not reach the receiver");
        }),
      ]);
      const stale = new Date(Date.now() - MESSAGING_SEND_STALE_MS - 5_000);
      await system.messagingOutbound.update({
        where: { id },
        data: { updatedAt: stale },
      });
      await queue.sendJob(id);
      expect(sendToThread).toHaveBeenCalledTimes(1);
      expect(await readJob(id)).toHaveLength(1);
    } finally {
      response.resolve();
      await first;
    }

    expect(sendToThread).toHaveBeenCalledTimes(1);
    expect(sendToThread.mock.calls.map(([request]) => request.idempotencyKey)).toEqual([
      `goal-delivery:${key}`,
    ]);
    expect(effects.size).toBe(1);
    expect(await readLane(intent.threadId)).toEqual([
      { id, idempotencyKey: `goal-delivery:${key}`, providerHandle: null },
    ]);
    expect(await readJob(id)).toHaveLength(1);
  });
  it("does not call the provider again after a response is lost following acceptance", async () => {
    const { intent, key, queue, sendToThread } = fixture();
    const id = await system.$transaction((tx) => queue.handoffIn(tx, key, intent));
    let receiverEffects = 0;
    sendToThread.mockImplementation(async () => {
      receiverEffects += 1;
      return { handle: "non-idempotent-receiver" };
    });
    sendToThread.mockImplementationOnce(async () => {
      receiverEffects += 1;
      throw new Error("socket closed after receiver accepted");
    });
    await queue.sendJob(id).catch(() => undefined);
    await queue.sendJob(id);
    expect(receiverEffects).toBe(1);
  });

  it("delivers once after the send surface refuses a paused provider before posting", async () => {
    const { intent, key, queue, sendToThread, effects } = fixture();
    const id = await system.$transaction((tx) => queue.handoffIn(tx, key, intent));
    sendToThread.mockRejectedValueOnce(
      new MessagingSendError("provider paused before posting", {
        paused: true,
        permanent: false,
        retryAfterMs: null,
      }),
    );
    await queue.sendJob(id);
    expect(effects.size).toBe(0);
    await system.messagingOutbound.update({
      where: { id },
      data: { updatedAt: new Date(Date.now() - MESSAGING_SEND_STALE_MS - 5_000) },
    });
    await queue.sendJob(id);
    const row = await system.messagingOutbound.findUniqueOrThrow({ where: { id } });
    expect({
      effects: effects.size,
      handle: row.providerHandle,
      stillClaimed: row.claimedAt !== null,
    }).toEqual({ effects: 1, handle: "fixture-handle", stillClaimed: false });
  });
  it("lets ordinary messages advance after an uncertain goal claim expires", async () => {
    const { intent, key, lane, queue, sendToThread } = fixture();
    const id = await system.$transaction((tx) => queue.handoffIn(tx, key, intent));
    sendToThread.mockRejectedValueOnce(new Error("socket closed after receiver accepted"));
    await queue.sendJob(id);

    const ordinaryKey = `ordinary:${key}`;
    const [ordinaryId] = await system.$transaction((tx) =>
      queue.recordIn(tx, lane, [
        {
          idempotencyKey: ordinaryKey,
          identityId: null,
          threadId: intent.threadId,
          kind: "team",
          body: "ordinary message",
          sourceMessageId: null,
        },
      ]),
    );
    expect(ordinaryId).toBeDefined();
    await queue.sendJob(ordinaryId!);
    expect(sendToThread).toHaveBeenCalledTimes(1);

    await system.messagingOutbound.update({
      where: { id },
      data: { updatedAt: new Date(Date.now() - MESSAGING_SEND_STALE_MS - 5_000) },
    });
    await queue.sendJob(ordinaryId!);
    await queue.sendJob(id);
    expect(sendToThread.mock.calls.map(([request]) => request.idempotencyKey)).toEqual([
      `goal-delivery:${key}`,
      ordinaryKey,
    ]);
    expect(await readLane(intent.threadId)).toEqual(
      expect.arrayContaining([
        { id, idempotencyKey: `goal-delivery:${key}`, providerHandle: null },
        { id: ordinaryId, idempotencyKey: ordinaryKey, providerHandle: "fixture-handle" },
      ]),
    );
  });
});
