import { randomUUID } from "node:crypto";
import { deviceInvocationExpiryJobKey } from "@rakazo/adapter-kit";
import { claimDeviceWork, hashUserDeviceToken, pairedPhone } from "@rakazo/adapters";
import { claimActionIn } from "@rakazo/adapters/goal-dispatch";
import { APP_USAGE_TODAY } from "@rakazo/contracts";
import { goalActionRequestDigest } from "@rakazo/core/node/goal-action-key";
import {
  asSystem,
  createDb,
  LocalKeyProvider,
  provisionMessagingIdentity,
  runAsTenant,
} from "@rakazo/db";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

const url = process.env.VERIFY_DATABASE === "1" && process.env.DATABASE_URL;
const result = {
  status: "ok",
  from: "2026-12-02T00:00:00Z",
  to: "2026-12-02T15:00:00Z",
  timeZone: "UTC",
  apps: [],
};

describe.skipIf(!url)("goal device receipts (PostgreSQL)", () => {
  function connect() {
    return createDb(url as string, {
      keyProvider: new LocalKeyProvider([{ id: "test-key", key: Buffer.alloc(32, 1) }]),
      encryptContent: true,
    });
  }
  let recordDeviceResult: typeof import("./devices.js").recordDeviceResult;
  let writer: ReturnType<typeof connect>;
  let reader: ReturnType<typeof connect>;
  let system: ReturnType<typeof asSystem<ReturnType<typeof connect>["prisma"]>>;
  let read: typeof system;
  let identity: Awaited<ReturnType<typeof provisionMessagingIdentity>>;
  let chat: { id: string };

  beforeAll(async () => {
    ({ recordDeviceResult } = await import("./devices.js"));
    writer = connect();
    reader = connect();
    system = asSystem(writer.prisma);
    read = asSystem(reader.prisma);
    identity = await provisionMessagingIdentity(system, {
      provider: "email",
      address: `goal-device-${randomUUID()}@example.test`,
    });
    // A goal lives in its owner's member private chat with its bot, and its batches take runs from it.
    chat = await system.thread.create({
      data: {
        spaceId: identity.spaceId,
        userId: identity.userId,
        memberUserId: identity.userId,
        memberBotId: identity.botId,
      },
    });
  });

  afterAll(async () => {
    try {
      if (identity) await system.user.delete({ where: { id: identity.userId } });
    } finally {
      await Promise.all([writer?.pool.end(), reader?.pool.end()]);
    }
  });

  async function fixture(
    claimDispatch: boolean | "queued" = false,
    samePhone?: { deviceToken: string; deviceId: string; sessionId: string },
  ) {
    const { userId, spaceId, botId } = identity;
    const threadId = chat.id;
    const actor = { userId, spaceId };
    const scope = { ...actor, botId, threadId };
    const member = await system.spaceMember.findUniqueOrThrow({
      where: { spaceId_userId: { spaceId, userId } },
    });
    const expiresAt = new Date(Date.now() + 300_000);
    async function signIn(accountId = userId) {
      const session = await system.session.create({
        data: { id: randomUUID(), userId: accountId, token: randomUUID(), expiresAt },
      });
      return session.id;
    }
    const sessionId = samePhone?.sessionId ?? (await signIn());
    async function pair() {
      const deviceToken = randomUUID();
      const device = await system.userDevice.create({
        data: {
          userId,
          sessionId,
          tokenHash: hashUserDeviceToken(deviceToken),
          name: "Test phone",
          kind: "mobile",
          platform: "android",
          grants: { create: { action: APP_USAGE_TODAY } },
        },
      });
      return { deviceToken, deviceId: device.id };
    }
    const phone = samePhone ?? (await pair());
    const task = await system.task.create({
      data: { ...scope, prompt: "Read usage", status: "running" },
    });
    const run = await system.run.create({
      data: { ...scope, taskId: task.id, trigger: "user", status: "running" },
    });
    const goalId = (samePhone ? "a-" : "b-") + randomUUID();
    const batchId = randomUUID();
    const actionId = randomUUID();
    const generation = 3n;
    await system.goal.create({
      data: {
        id: goalId,
        ownerId: userId,
        spaceId,
        botId,
        threadId,
        membershipId: member.id,
        creationKey: goalId,
        creationHash: "goal-device",
        instructionRef: "instruction",
        policyRef: "policy",
        phase: "running",
        generation,
      },
    });
    await system.goalBatch.create({
      data: { goalId, batchId, runId: run.id, generation, state: "open" },
    });
    const bindingRef = randomUUID();
    const sourceId = "usage";
    const request = {
      connectionBindings: [{ sourceId, bindingRef }],
      recipient: userId,
      attachment: "usage@1",
      devices: [phone.deviceId],
      quoteMicros: 0,
    };
    const digest = goalActionRequestDigest(request);
    const effect = await system.externalEffect.create({
      data: {
        spaceId,
        runId: run.id,
        kind: "phone_app_usage",
        idempotencyKey: randomUUID(),
        request,
        status: claimDispatch ? "approved" : "executing",
      },
    });
    const key = { goalId_actionId: { goalId, actionId } };
    await system.goalAction.create({
      data: {
        goalId,
        actionId,
        batchId,
        effectId: effect.id,
        requestHash: digest,
        state: claimDispatch ? "approved" : "sending",
        attempt: claimDispatch ? 0n : 1n,
        grantEpoch: 1n,
        connectionVersion: 1n,
        expiresAt,
      },
    });
    if (claimDispatch) {
      await system.connection.create({
        data: {
          id: bindingRef,
          spaceId,
          userId,
          connectorId: "mail",
          provider: "imap",
          displayName: "Test connection",
          status: "connected",
        },
      });
      await system.goalSource.create({
        data: { goalId, sourceId, bindingRef, epoch: 1n, mode: "append" },
      });

      const permit = await system.$transaction((tx) =>
        claimActionIn(tx, actionId, digest, async () => ({
          grantEpoch: 1n,
          connectionVersion: 1n,
          recipient: userId,
          attachment: "usage@1",
          devices: [phone.deviceId],
          quoteMicros: 0n,
          remainingMicros: 0n,
          protection: { kind: "delivery", protectIn: async () => {} },
        })),
      );
      expect(permit).toMatchObject({
        decision: "permit",
        actionId,
        effectId: effect.id,
        attempt: 1n,
      });
    }
    const invocation = await system.deviceInvocation.create({
      data: {
        ...actor,
        effectId: effect.id,
        runId: run.id,
        deviceId: phone.deviceId,
        action: APP_USAGE_TODAY,
        actionVersion: 1,
        input: {},
        deadline: expiresAt,
        phase: claimDispatch ? "queued" : "claimed",
      },
    });
    const claim = async () => {
      const paired = await pairedPhone(writer.prisma, phone.deviceToken, { userId, sessionId });
      if (!paired) throw new Error("Fixture phone could not authenticate");
      return claimDeviceWork(writer.prisma, paired);
    };
    if (claimDispatch === true)
      expect(await claim()).toEqual([expect.objectContaining({ invocationId: invocation.id })]);
    const cancelIn = vi.fn(async () => {});
    const publishSpaceChange = vi.fn(async () => {});
    const deps = {
      prisma: writer.prisma,
      jobs: { cancelIn },
      events: { publishSpaceChange },
    };
    const receipt = (
      overrides: {
        userId?: string;
        sessionId?: string;
        deviceId?: string;
        deviceToken?: string;
        generation?: bigint;
        result?: unknown;
        proofFields?: { grant?: string };
      } = {},
    ) => {
      const signedIn = { ...actor, userId: overrides.userId ?? userId };
      return runAsTenant(signedIn, () =>
        recordDeviceResult(
          {
            actor: signedIn,
            sessionId: overrides.sessionId ?? sessionId,
            deviceToken: overrides.deviceToken ?? phone.deviceToken,
            deps,
          },
          overrides.deviceId ?? phone.deviceId,
          actionId,
          overrides.generation ?? generation,
          {
            invocationId: invocation.id,
            result: overrides.result ?? result,
            ...overrides.proofFields,
          },
        ),
      );
    };
    const snapshot = async () => ({
      action: await read.goalAction.findUniqueOrThrow({ where: key }),
      invocation: await read.deviceInvocation.findUniqueOrThrow({ where: { id: invocation.id } }),
      effect: await read.externalEffect.findUniqueOrThrow({ where: { id: effect.id } }),
      goal: await read.goal.findUniqueOrThrow({ where: { id: goalId } }),
      batches: await read.goalBatch.findMany({ where: { goalId }, orderBy: { batchId: "asc" } }),
      actions: await read.goalAction.count({ where: { goalId } }),
      spaceDispatches: await read.deviceInvocation.count({ where: { spaceId } }),
      spaceEffects: await read.externalEffect.count({ where: { spaceId } }),
      dispatches: await read.deviceInvocation.count({ where: { runId: run.id } }),
      effects: await read.externalEffect.count({ where: { runId: run.id } }),
    });
    const expectStale = async (input?: Parameters<typeof receipt>[0]) => {
      const before = await snapshot();
      expect(await receipt(input)).toBe("stale");
      expect(await snapshot()).toEqual(before);
      expect(cancelIn).not.toHaveBeenCalled();
      expect(publishSpaceChange).not.toHaveBeenCalled();
    };
    return {
      goalId,
      actionId,
      generation,
      invocation,
      sessionId,
      pair,
      phone: { ...phone, sessionId },
      claim,
      signIn,
      receipt,
      expectStale,
      snapshot,
      cancelIn,
      publishSpaceChange,
    };
  }

  async function stopGoal(f: Awaited<ReturnType<typeof fixture>>) {
    await system.goal.update({
      where: { id: f.goalId },
      data: { phase: "stopped", generation: { increment: 1n }, grantEpoch: { increment: 1n } },
    });
    await system.deviceInvocation.update({
      where: { id: f.invocation.id },
      data: { phase: "uncertain", deadline: new Date(0) },
    });
  }

  it("records the original receipt and signals only after a separate connection can read it", async () => {
    const f = await fixture(true);
    const before = await f.snapshot();
    f.publishSpaceChange.mockImplementation(async () => {
      expect(await f.snapshot()).toMatchObject({
        action: { state: "confirmed", receiptRef: f.invocation.id },
        invocation: { phase: "succeeded", result },
        effect: { status: "completed", result },
      });
    });
    expect(await f.receipt()).toBe("recorded");
    const committed = await f.snapshot();
    expect(committed).toMatchObject({
      action: { state: "confirmed", receiptRef: f.invocation.id, attempt: 1n },
      invocation: { phase: "succeeded", result },
      effect: { status: "completed", result },
      batches: before.batches,
      actions: before.actions,
      spaceDispatches: before.spaceDispatches,
      spaceEffects: before.spaceEffects,
      dispatches: 1,
      effects: 1,
    });
    expect(await f.receipt()).toBe("stale");
    expect(await f.snapshot()).toEqual(committed);
    expect(f.cancelIn).toHaveBeenCalledTimes(1);
    expect(f.cancelIn).toHaveBeenCalledWith(
      expect.anything(),
      deviceInvocationExpiryJobKey(f.invocation.id),
    );
    expect(f.publishSpaceChange).toHaveBeenCalledTimes(1);
    expect(f.publishSpaceChange).toHaveBeenCalledWith(
      `device-invocation:${f.invocation.id}`,
      "deviceWork",
    );
  });

  it("refuses the same action once the phone's grant for it is withdrawn", async () => {
    const f = await fixture();
    await system.deviceGrant.deleteMany({ where: { deviceId: f.invocation.deviceId } });
    await f.expectStale();
  });

  it("refuses a receipt once the frozen request no longer matches the action digest", async () => {
    const f = await fixture();
    await system.externalEffect.update({
      where: { id: f.invocation.effectId },
      data: { request: { tampered: true } },
    });
    await f.expectStale();
  });

  it("refuses to record history for an effect that never started", async () => {
    const f = await fixture();
    await system.goal.update({
      where: { id: f.goalId },
      data: { phase: "stopped", generation: { increment: 1n }, grantEpoch: { increment: 1n } },
    });
    await system.deviceInvocation.update({
      where: { id: f.invocation.id },
      data: { phase: "uncertain" },
    });
    await system.externalEffect.update({
      where: { id: f.invocation.effectId },
      data: { status: "intended" },
    });
    await f.expectStale();
  });

  it("records exactly once across concurrent submissions of the same proof", async () => {
    const f = await fixture();
    const before = await f.snapshot();
    const outcomes = await Promise.all([f.receipt(), f.receipt(), f.receipt()]);
    expect(outcomes.sort()).toEqual(["recorded", "stale", "stale"]);
    expect(await f.snapshot()).toMatchObject({
      action: { attempt: 1n, state: "confirmed", receiptRef: f.invocation.id },
      invocation: { phase: "succeeded", result },
      effect: { status: "completed", result },
      batches: before.batches,
      actions: before.actions,
      spaceDispatches: before.spaceDispatches,
      spaceEffects: before.spaceEffects,
    });
    expect(f.cancelIn).toHaveBeenCalledTimes(1);
    expect(f.publishSpaceChange).toHaveBeenCalledTimes(1);
  });

  it("refuses the same action from a different paired phone", async () => {
    const f = await fixture();
    await f.expectStale(await f.pair());
  });

  it("refuses the same action from the previous account", async () => {
    const old = await provisionMessagingIdentity(system, {
      provider: "email",
      address: `old-goal-device-${randomUUID()}@example.test`,
    });
    try {
      const f = await fixture();
      await f.expectStale({ userId: old.userId, sessionId: await f.signIn(old.userId) });
    } finally {
      await system.user.delete({ where: { id: old.userId } });
    }
  });

  it("refuses a different login session for the same account", async () => {
    const f = await fixture();
    await f.expectStale({ sessionId: await f.signIn() });
  });

  it("refuses the original login session after it expires", async () => {
    const f = await fixture();
    await system.session.update({
      where: { id: f.sessionId },
      data: { expiresAt: new Date(0) },
    });
    await f.expectStale();
  });

  it("refuses the same action with the wrong goal generation", async () => {
    const f = await fixture();
    await f.expectStale({ generation: f.generation - 1n });
  });

  it("refuses a receipt before its invocation has been claimed", async () => {
    const f = await fixture();
    await system.deviceInvocation.update({
      where: { id: f.invocation.id },
      data: { phase: "queued" },
    });
    await f.expectStale();
  });

  it.each(["active", "stopped"] as const)(
    "refuses a receipt once another proof already holds the action (%s)",
    async (state) => {
      const f = await fixture();
      if (state === "stopped") await stopGoal(f);
      await system.goalAction.update({
        where: { goalId_actionId: { goalId: f.goalId, actionId: f.actionId } },
        data: { receiptRef: "another-proof" },
      });
      await f.expectStale();
    },
  );

  it.each(["active", "stopped"] as const)(
    "refuses a receipt for an invocation that already carries an answer (%s)",
    async (state) => {
      const f = await fixture();
      if (state === "stopped") await stopGoal(f);
      await system.deviceInvocation.update({
        where: { id: f.invocation.id },
        data: {
          phase: state === "stopped" ? "uncertain" : "claimed",
          result: { status: "error", code: "busy" },
        },
      });
      await f.expectStale();
    },
  );

  it("refuses a receipt that names another phone for this login session", async () => {
    const f = await fixture();
    await f.expectStale({ deviceId: (await f.pair()).deviceId });
  });

  it.each([
    ["a self-declared grant in the result", { result: { ...result, grant: "write" } }],
    ["extra execution scope", { result: { ...result, scope: ["send"] } }],
    ["a self-declared grant in the proof envelope", { proofFields: { grant: "write" } }],
  ] as const)("refuses %s", async (_label, input) => {
    const f = await fixture();
    await f.expectStale(input);
  });

  it("stores a late receipt as history after stop without settling or dispatching", async () => {
    const f = await fixture(true);
    await system.goal.update({
      where: { id: f.goalId },
      data: { phase: "stopped", generation: { increment: 1n }, grantEpoch: { increment: 1n } },
    });
    await system.deviceInvocation.update({
      where: { id: f.invocation.id },
      data: { phase: "uncertain", deadline: new Date(0) },
    });
    const stopped = await f.snapshot();
    await f.expectStale(await f.pair());
    await f.expectStale({ generation: f.generation + 1n });
    expect(await f.receipt()).toBe("recorded");
    const history = await f.snapshot();
    expect(history.action).toEqual({ ...stopped.action, receiptRef: f.invocation.id });
    expect(history.invocation).toEqual({
      ...stopped.invocation,
      result,
      updatedAt: expect.any(Date),
    });
    expect(history.batches).toEqual(stopped.batches);
    expect(history.actions).toBe(stopped.actions);
    expect(history.spaceDispatches - stopped.spaceDispatches).toBe(0);
    expect(history.spaceEffects - stopped.spaceEffects).toBe(0);
    expect(history.goal).toEqual(stopped.goal);
    expect(history.effect).toEqual(stopped.effect);
    expect(history.dispatches - stopped.dispatches).toBe(0);
    expect(history.effects - stopped.effects).toBe(0);
    expect(await f.receipt()).toBe("stale");
    expect(await f.snapshot()).toEqual(history);
    expect(f.cancelIn).not.toHaveBeenCalled();
    expect(f.publishSpaceChange).not.toHaveBeenCalled();
  });

  it("refuses an old batch while the goal is still active", async () => {
    const f = await fixture();
    await system.goal.update({
      where: { id: f.goalId },
      data: { generation: { increment: 1n }, grantEpoch: { increment: 1n } },
    });
    await f.expectStale();
  });

  it("rolls back every write and signal when cancellation fails", async () => {
    const f = await fixture();
    const before = await f.snapshot();
    f.cancelIn.mockRejectedValueOnce(new Error("fixture cancellation failure"));
    await expect(f.receipt()).rejects.toThrow("fixture cancellation failure");
    expect(await f.snapshot()).toEqual(before);
    expect(f.publishSpaceChange).not.toHaveBeenCalled();
    expect(await f.receipt()).toBe("recorded");
    expect((await f.snapshot()).action.receiptRef).toBe(f.invocation.id);
    expect(f.cancelIn).toHaveBeenCalledTimes(2);
    expect(f.publishSpaceChange).toHaveBeenCalledTimes(1);
  });

  it.each(["stopped", "generation", "grant"] as const)(
    "never hands a phone its first command after the goal changed (%s)",
    async (change) => {
      const f = await fixture("queued");
      await system.goal.update({
        where: { id: f.goalId },
        data:
          change === "stopped"
            ? { phase: "stopped" }
            : change === "generation"
              ? { generation: { increment: 1n } }
              : { grantEpoch: { increment: 1n } },
      });
      const before = await f.snapshot();
      expect(await f.claim()).toEqual([]);
      expect(await f.snapshot()).toEqual(before);
    },
  );

  it.each(["stop", "abort", "settle"] as const)(
    "rechecks queued work when %s takes the goal lock first",
    async (change) => {
      const f = await fixture("queued");
      let answer: ReturnType<typeof f.claim> | undefined;
      await read.$transaction(async (tx) => {
        await tx.goal.update({
          where: { id: f.goalId },
          data:
            change === "stop"
              ? { phase: "stopped", generation: { increment: 1n }, grantEpoch: { increment: 1n } }
              : { phase: change === "abort" ? "idle" : "running" },
        });
        if (change === "abort") {
          const changed = await tx.goalBatch.updateMany({
            where: { goalId: f.goalId, state: "open" },
            data: { state: "aborted" },
          });
          expect(changed.count).toBe(1);
        }
        if (change === "settle") {
          const changed = await tx.goalAction.updateMany({
            where: { goalId: f.goalId, state: "sending" },
            data: { state: "failed" },
          });
          expect(changed.count).toBe(1);
        }
        answer = f.claim();
        void answer.catch(() => {});
        await vi.waitFor(async () => {
          const [waiter] = await tx.$queryRaw<{ blocked: boolean }[]>`
          SELECT EXISTS(
            SELECT 1 FROM pg_stat_activity
            WHERE pg_backend_pid() = ANY(pg_blocking_pids(pid))
          ) AS blocked
        `;
          expect(waiter?.blocked).toBe(true);
        });
      });
      expect(await answer).toEqual([]);
      expect((await f.snapshot()).invocation.phase).toBe("queued");
    },
  );

  it("locks a phone's goals in cancellation order even when the second goal is due first", async () => {
    const b = await fixture("queued");
    const a = await fixture("queued", b.phone);
    expect(a.goalId < b.goalId).toBe(true);
    expect(a.invocation.deadline.getTime()).toBeGreaterThan(b.invocation.deadline.getTime());
    let pending: ReturnType<typeof b.claim> | undefined;
    await read.$transaction(async (tx) => {
      await tx.goal.update({ where: { id: a.goalId }, data: { phase: "stopped" } });
      pending = b.claim();
      void pending.catch(() => {});
      await vi.waitFor(async () => {
        const [waiter] = await tx.$queryRaw<{ blocked: boolean }[]>`
          SELECT EXISTS (SELECT 1 FROM pg_stat_activity WHERE pg_backend_pid() = ANY(pg_blocking_pids(pid))) AS blocked
        `;
        expect(waiter?.blocked).toBe(true);
      });
      // NOWAIT exposes an inverted acquisition without waiting for a deadlock.
      await tx.$queryRaw`SELECT id FROM goals WHERE id=${b.goalId} FOR UPDATE NOWAIT`;
      await tx.goal.update({ where: { id: b.goalId }, data: { phase: "stopped" } });
    });
    expect(await pending).toEqual([]);
    expect((await a.snapshot()).invocation.phase).toBe("queued");
    expect((await b.snapshot()).invocation.phase).toBe("queued");
  });

  it("reads the committed stop when stop holds the goal lock first", async () => {
    const f = await fixture();
    const before = await f.snapshot();
    let answer: ReturnType<typeof f.receipt> | undefined;
    await read.$transaction(async (tx) => {
      await tx.goal.update({
        where: { id: f.goalId },
        data: { phase: "stopped", generation: { increment: 1n }, grantEpoch: { increment: 1n } },
      });
      answer = f.receipt();
      // Observe the rejection below, after the transaction releases the lock.
      void answer.catch(() => {});
      await vi.waitFor(async () => {
        const [waiter] = await tx.$queryRaw<{ blocked: boolean }[]>`
          SELECT EXISTS (
            SELECT 1 FROM pg_stat_activity
            WHERE pg_backend_pid() = ANY(pg_blocking_pids(pid))
          ) AS blocked
        `;
        expect(waiter?.blocked).toBe(true);
      });
    });
    expect(await answer).toBe("recorded");
    expect(await f.snapshot()).toMatchObject({
      goal: { phase: "stopped", generation: f.generation + 1n },
      action: { ...before.action, receiptRef: f.invocation.id },
      invocation: { phase: "claimed", result },
      effect: before.effect,
      batches: before.batches,
      actions: before.actions,
      spaceDispatches: before.spaceDispatches,
      spaceEffects: before.spaceEffects,
      dispatches: 1,
      effects: 1,
    });
    expect(f.cancelIn).not.toHaveBeenCalled();
    expect(f.publishSpaceChange).not.toHaveBeenCalled();
  });
});
