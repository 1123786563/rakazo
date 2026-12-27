import { createHash, randomUUID } from "node:crypto";
import { once } from "node:events";
import type { IncomingMessage, ServerResponse } from "node:http";
import { createServer } from "node:http";
import type { GoalJobPayload } from "@rakazo/adapter-kit";
import { stableJsonValue } from "@rakazo/core/node/approval-effect-key";
import { deferred } from "@rakazo/core/test-async";
import type { Prisma } from "@rakazo/db";
import { asSystem, createDb } from "@rakazo/db";
import { unwrapJobPayload } from "@rakazo/logging";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { claimGoalRunIn } from "../runs/lifecycle/goal-claim.js";
import { GraphileJobPublisher } from "../runs/wakeups/wakeup.js";
import { claimActionIn, claimedToolBackup } from "./dispatch-permission.js";
import type { ClaimedToolAdapter, ToolPermit } from "./tool-execution.js";
import {
  dispatchGoalTool,
  executeClaimedTool,
  recoverDispatchedTool,
  recoverUnsentTool,
  ToolExecutionRefused,
} from "./tool-execution.js";
import { createGoalToolResolver } from "./tool-service.js";

const databaseUrl = process.env.DATABASE_URL;
const describePostgres = process.env.VERIFY_DATABASE && databaseUrl ? describe : describe.skip;

const connectionId = randomUUID();
const input = {
  recipient: "room-a",
  attachment: "draft@2",
  connectionBindings: [{ sourceId: "inbox", bindingRef: connectionId }],
  inputs: ["draft@2"],
  devices: [],
  quoteMicros: 250_000,
};
const digest = createHash("sha256").update(stableJsonValue(input)).digest("hex");
const policy = {
  grantEpoch: 1n,
  connectionVersion: 1n,
  recipient: input.recipient,
  attachment: input.attachment,
  devices: input.devices,
  quoteMicros: 250_000n,
  remainingMicros: 250_000n,
  payment: {
    site: "checkout.example.test",
    amount: 25,
    currency: "usd",
    expiresAt: new Date("2100-01-15T12:00:00Z"),
  },
};

describePostgres("executeClaimedTool (PostgreSQL)", () => {
  const db = createDb(databaseUrl!);
  const other = createDb(databaseUrl!);
  const jobs = new GraphileJobPublisher(db.pool);
  const toolPolicy = {
    ...policy,
    protection: { kind: "tool", jobs, timeoutSeconds: 60, marginSeconds: 30 },
  } as const;
  const system = asSystem(db.prisma);
  const reader = asSystem(other.prisma);
  const organizationId = randomUUID();
  const spaceId = randomUUID();
  const userId = randomUUID();
  const membershipId = randomUUID();
  const keys = new Set<string>();
  let botId: string;
  let threadId: string;
  let taskId: string;

  beforeAll(async () => {
    await system.organization.create({
      data: { id: organizationId, name: "Dispatch", slug: organizationId, createdAt: new Date() },
    });
    await system.space.create({ data: { id: spaceId, organizationId, name: "Goals" } });
    await system.user.create({
      data: { id: userId, email: `${userId}@example.test`, name: "Ada", emailVerified: false },
    });
    const member = { organizationId, userId, role: "owner", createdAt: new Date() };
    await system.member.create({ data: { ...member, id: randomUUID() } });
    await system.spaceMember.create({ data: { ...member, id: membershipId, spaceId } });
    botId = (await system.bot.create({ data: { spaceId, userId, name: "Planner", color: "blue" } }))
      .id;
    await system.connection.create({
      data: {
        id: connectionId,
        spaceId,
        userId,
        connectorId: "mail",
        provider: "imap",
        displayName: "Inbox",
        status: "connected",
      },
    });
    threadId = (
      await system.thread.create({
        data: { spaceId, userId, memberBotId: botId, memberUserId: userId },
      })
    ).id;
    taskId = (
      await system.task.create({
        data: { spaceId, userId, botId, threadId, prompt: "Send the draft", status: "queued" },
      })
    ).id;
  });

  afterEach(async () => {
    for (const key of keys) {
      await other.pool.query("select graphile_worker.remove_job($1::text)", [key]);
    }
    keys.clear();
  });

  afterAll(async () => {
    try {
      await system.goal.deleteMany({ where: { spaceId } });
      await system.organization.deleteMany({ where: { id: organizationId } });
      await system.user.deleteMany({ where: { id: userId } });
    } finally {
      await jobs.close();
      for (const client of [db, other]) {
        await client.prisma.$disconnect();
        await client.pool.end();
      }
    }
  });

  const keyFor = ({ effectId, attempt }: ToolPermit) =>
    `goal.job:["attempt","tool/${effectId}","${attempt}"]`;

  async function makeBatch(existing?: { permit: ToolPermit; batchId: string }) {
    const goalId = existing?.permit.goalId ?? randomUUID();
    const batchId = existing?.batchId ?? randomUUID();
    return system.$transaction(async (tx) => {
      if (!existing) {
        await tx.goal.create({
          data: {
            id: goalId,
            spaceId,
            ownerId: userId,
            membershipId,
            botId,
            threadId,
            creationKey: goalId,
            creationHash: "created",
            instructionRef: "draft",
            policyRef: "policy",
            grantEpoch: 1n,
            generation: 1n,
            phase: "ready",
          },
        });
      }
      if (!existing) {
        await tx.goalSource.create({
          data: { goalId, sourceId: "inbox", bindingRef: connectionId, epoch: 1n, mode: "append" },
        });
      }
      const batch = existing
        ? await tx.goalBatch.findUniqueOrThrow({ where: { goalId_batchId: { goalId, batchId } } })
        : await tx.goalBatch.create({
            data: {
              goalId,
              batchId,
              generation: 1n,
              state: "open",
              runId: (
                await tx.run.create({
                  data: {
                    spaceId,
                    botId,
                    threadId,
                    taskId,
                    userId,
                    status: "running",
                    trigger: "goal",
                  },
                })
              ).id,
            },
          });
      if (batch.runId === null) throw new Error("missing fixture run");
      return { goalId, batchId, runId: batch.runId };
    });
  }

  async function scene(existing?: { permit: ToolPermit; batchId: string }, rollbackClaim = false) {
    const { goalId, batchId, runId } = await makeBatch(existing);
    const actionId = randomUUID();
    const effectId = randomUUID();
    const effectKey = `operation-${effectId}`;
    await system.$transaction(async (tx) => {
      await tx.externalEffect.create({
        data: {
          id: effectId,
          spaceId,
          runId,
          kind: "send",
          idempotencyKey: effectKey,
          status: "approved",
          request: input,
        },
      });
      await tx.goalAction.create({
        data: {
          goalId,
          actionId,
          effectId,
          batchId,
          requestHash: digest,
          state: "approved",
          grantEpoch: 1n,
          connectionVersion: 1n,
          expiresAt: new Date("2100-01-15T12:00:00Z"),
        },
      });
    });
    const permit = await (async () => {
      if (!rollbackClaim)
        return system.$transaction((tx) =>
          claimActionIn(tx, actionId, digest, async () => toolPolicy),
        );
      let tentative: ToolPermit | undefined;
      const rollback = new Error("discard D19 transaction");
      await expect(
        system.$transaction(async (tx) => {
          const outcome = await claimActionIn(tx, actionId, digest, async () => toolPolicy);
          if (outcome.decision !== "permit") throw new Error(outcome.reason);
          tentative = outcome;
          const operationKey = `goal-action-payment:${JSON.stringify([goalId, actionId])}`;
          expect(await tx.payment.findUnique({ where: { operationKey } })).not.toBeNull();
          expect(await reader.payment.findUnique({ where: { operationKey } })).toBeNull();
          expect(
            await reader.goalAction.findUnique({
              where: { goalId_actionId: { goalId, actionId } },
            }),
          ).toMatchObject({ state: "approved", attempt: 0n });
          throw rollback;
        }),
      ).rejects.toBe(rollback);
      if (!tentative) throw new Error("missing tentative D19 permit");
      return tentative;
    })();
    if (permit.decision !== "permit") throw new Error(permit.reason);
    const key = keyFor(permit);
    keys.add(key);
    keys.add(claimedToolBackup(permit.effectId, permit.attempt).key);
    return { permit, request: { effectKey, input }, key, batchId };
  }

  async function snapshot({ permit, key }: Awaited<ReturnType<typeof scene>>) {
    const [row] = await reader.$queryRaw<
      {
        state: string;
        attempt: bigint;
        receiptRef: string | null;
        status: string;
        result: unknown;
      }[]
    >`
      select a.state, a.attempt, a."receiptRef", e.status, e.result
      from goal_actions a join external_effects e on e.id = a."effectId"
      where a."goalId" = ${permit.goalId} and a."actionId" = ${permit.actionId}
    `;
    const job = await other.pool.query(
      "select key, task_identifier from graphile_worker.jobs where key = $1",
      [key],
    );
    return { ...row, jobs: job.rows };
  }

  const adapter = (send: ClaimedToolAdapter["send"]): ClaimedToolAdapter => ({
    jobs,
    transaction: (work) => db.prisma.$transaction(work),
    send,
  });
  const receipt = (effectKey: string) => ({ effectKey, receiptRef: "proof-1" });

  async function localReceiver(
    receive: (req: IncomingMessage, res: ServerResponse) => void,
    verify: (send: ClaimedToolAdapter["send"]) => Promise<void>,
  ) {
    const server = createServer(receive);
    server.listen(0, "127.0.0.1");
    try {
      await once(server, "listening");
      const address = server.address();
      if (!address || typeof address === "string") throw new Error("missing receiver address");
      await verify(async ({ effectKey }, signal) => {
        const res = await fetch(`http://127.0.0.1:${address.port}`, {
          method: "POST",
          headers: { "idempotency-key": effectKey },
          signal,
        });
        const receivedKey = res.headers.get("idempotency-key");
        const receiptRef = res.headers.get("receipt-ref");
        if (res.ok && receivedKey && receiptRef) return { effectKey: receivedKey, receiptRef };
        return undefined;
      });
    } finally {
      await new Promise<void>((resolve) => {
        server.close(() => resolve());
        server.closeAllConnections();
      });
    }
  }

  async function approvedAttempt() {
    const { goalId, batchId, runId } = await makeBatch();
    const workerId = randomUUID();
    const fence = 3;
    const expiresAt = new Date("2100-01-15T12:00:00Z");
    await system.run.update({
      where: { id: runId },
      data: { trigger: "goal", leaseOwner: workerId, leaseFence: fence, leaseExpiresAt: expiresAt },
    });
    const { id: attemptId } = await system.attempt.create({
      data: { runId, fence, status: "running" },
    });
    const args = { message: "approved" };
    const attempt = { runId, workerId, attemptId, fence, name: "send", args };
    const frozen = { ...input, tool: attempt.name, args };
    const actionId = randomUUID();
    const effectKey = randomUUID();
    const { id: effectId } = await system.externalEffect.create({
      data: {
        spaceId,
        runId,
        kind: attempt.name,
        idempotencyKey: effectKey,
        status: "approved",
        request: frozen,
      },
    });
    const call = {
      effectId,
      intent: {
        goalId,
        batchId,
        actionId,
        expiresAt,
        policyVersion: 1n,
        connectionVersion: 1n,
        requestHash: createHash("sha256").update(stableJsonValue(frozen)).digest("hex"),
      },
      request: { effectKey, input: frozen },
      readCurrentPolicy: async () => policy,
    };
    return { goalId, batchId, actionId, effectId, effectKey, expiresAt, call, attempt, fence };
  }

  it.each(["takeover", "connection", "deadline", "policy"] as const)(
    "keeps the unmarked claim recoverable after %s between claim and dispatch",
    async (change) => {
      const { goalId, batchId, effectId, effectKey, call, attempt, fence } =
        await approvedAttempt();
      const send = vi.fn(async () => receipt(effectKey));
      const route = adapter(send);
      const transaction = route.transaction;
      let claimed = false;
      route.transaction = async (work) => {
        const result = await transaction(work);
        if (claimed) return result;
        claimed = true;
        const { key } = claimedToolBackup(effectId, 1n);
        keys.add(key);
        if (change === "takeover") {
          const run = await reader.run.update({
            where: { id: attempt.runId },
            data: { leaseExpiresAt: new Date(0) },
          });
          const takeover = await reader.$transaction((tx) =>
            claimGoalRunIn(tx, run, randomUUID(), fence + 1, { batchId, generation: "1" }, jobs),
          );
          if (takeover.kind !== "claimed") throw new Error("takeover failed");
          keys.add(takeover.backupKey);
          expect(
            await reader.attempt.findUnique({ where: { id: attempt.attemptId } }),
          ).toMatchObject({ status: "interrupted" });
        } else if (change === "connection") {
          await reader.goalSource.update({
            where: { goalId_sourceId: { goalId, sourceId: "inbox" } },
            data: { epoch: { increment: 1n } },
          });
        } else if (change === "deadline") {
          await reader.goal.update({ where: { id: goalId }, data: { endsAt: new Date(0) } });
        }
        return result;
      };
      await expect(
        dispatchGoalTool(
          {
            ...call,
            readCurrentPolicy: async () => (claimed && change === "policy" ? null : policy),
          },
          route,
          attempt,
        ),
      ).rejects.toMatchObject({
        reason:
          change === "takeover"
            ? "stale_attempt"
            : change === "deadline"
              ? "expired"
              : "authorization_changed",
      });
      expect(send).not.toHaveBeenCalled();
      expect(await reader.externalEffect.findUnique({ where: { id: effectId } })).toMatchObject({
        status: "executing",
        result: null,
      });
      const backup = await other.pool.query("select key from graphile_worker.jobs where key=$1", [
        claimedToolBackup(effectId, 1n).key,
      ]);
      expect(backup.rows).toHaveLength(1);
    },
  );

  it.each([
    ["recipient", { recipient: "room-b" }, "destination_changed"],
    ["attachment", { attachment: "draft@3" }, "attachment_changed"],
    ["devices", { devices: ["another-device"] }, "device_changed"],
    ["quote", { quoteMicros: policy.quoteMicros + 1n }, "quote_changed"],
    ["budget", { remainingMicros: policy.quoteMicros - 1n }, "budget_exhausted"],
    ["missing checkout", { payment: undefined }, "quote_changed"],
    [
      "checkout site",
      { payment: { ...policy.payment, site: "other.example.test" } },
      "quote_changed",
    ],
    ["checkout amount", { payment: { ...policy.payment, amount: 26 } }, "quote_changed"],
    ["checkout currency", { payment: { ...policy.payment, currency: "eur" } }, "quote_changed"],
    ["checkout expiry", { payment: { ...policy.payment, expiresAt: new Date(0) } }, "expired"],
  ] as const)(
    "rechecks %s after the claim commits without an epoch change",
    async (_, change, reason) => {
      const { call, attempt, effectId, effectKey } = await approvedAttempt();
      const send = vi.fn(async () => receipt(effectKey));
      const { key } = claimedToolBackup(effectId, 1n);
      keys.add(key);
      const readCurrentPolicy = vi.fn(async () => {
        const action = await reader.goalAction.findUnique({
          where: { effectId },
          select: { state: true },
        });
        return action?.state === "sending" ? { ...policy, ...change } : policy;
      });
      await expect(
        dispatchGoalTool({ ...call, readCurrentPolicy }, adapter(send), attempt),
      ).rejects.toMatchObject({ reason });
      expect(readCurrentPolicy).toHaveBeenCalledTimes(2);
      expect(send).not.toHaveBeenCalled();
      expect(await reader.externalEffect.findUnique({ where: { id: effectId } })).toMatchObject({
        status: "executing",
        result: null,
      });
      const backup = await other.pool.query("select key from graphile_worker.jobs where key=$1", [
        key,
      ]);
      expect(backup.rows).toHaveLength(1);
    },
  );

  it("binds the live attempt to the approved input and reuses the committed receipt", async () => {
    const { goalId, batchId, actionId, effectId, effectKey, expiresAt, call, attempt, fence } =
      await approvedAttempt();
    const send = vi.fn(async () => receipt(effectKey));
    const route = adapter(send);
    await expect(
      dispatchGoalTool(call, route, { ...attempt, fence: fence - 1 }),
    ).rejects.toMatchObject({ reason: "stale_attempt" });
    await expect(
      dispatchGoalTool(call, route, { ...attempt, args: { message: "other" } }),
    ).rejects.toMatchObject({ reason: "request_changed" });
    await expect(
      dispatchGoalTool({ ...call, readCurrentPolicy: async () => null }, route, attempt),
    ).rejects.toMatchObject({ reason: "authorization_changed" });
    expect(
      await reader.goalAction.findUnique({ where: { goalId_actionId: { goalId, actionId } } }),
    ).toBeNull();
    expect(send).not.toHaveBeenCalled();
    const service = {
      spaceId,
      send,
      readCurrentPolicy: call.readCurrentPolicy,
      authorizeRecovered: async () => false,
    };
    const resolve = createGoalToolResolver(db.prisma, jobs, service);
    const proposed = { ...attempt, executionId: randomUUID() };
    await expect(resolve(proposed)).resolves.toBeNull();
    const read = createGoalToolResolver(db.prisma, jobs, {
      ...service,
      proposal: async () => "read",
    });
    await expect(read(proposed)).resolves.toBeNull();
    await expect(read({ ...proposed, name: "read_file" })).resolves.toMatchObject({
      scope: { allowed: ["read_file"] },
    });
    const ask = createGoalToolResolver(db.prisma, jobs, {
      ...service,
      proposal: async () => "ask",
    });
    await expect(ask(proposed)).resolves.toMatchObject({
      scope: { requiresApproval: [attempt.name] },
    });
    await expect(ask({ ...proposed, workerId: randomUUID() })).resolves.toBeNull();
    await system.goalAction.create({
      data: {
        goalId,
        batchId,
        actionId,
        effectId,
        state: "approved",
        grantEpoch: 1n,
        connectionVersion: 1n,
        requestHash: call.intent.requestHash,
        expiresAt,
      },
    });
    await expect(
      createGoalToolResolver(db.prisma, jobs, { ...service, spaceId: randomUUID() })(proposed),
    ).resolves.toBeNull();
    await expect(resolve({ ...proposed, args: { message: "other" } })).resolves.toBeNull();
    await expect(resolve({ ...proposed, fence: 0 })).resolves.toBeNull();
    for (let request = 0; request < 2; request++) {
      const binding = await resolve(proposed);
      if (!binding?.approved) throw new Error("missing the approved tool");
      expect(binding.scope.requiresApproval).toEqual([attempt.name]);
      await expect(
        dispatchGoalTool(binding.approved.call, binding.approved.adapter, attempt),
      ).resolves.toEqual({
        kind: "receipt",
        ...receipt(effectKey),
      });
    }
    expect(send).toHaveBeenCalledTimes(1);
    expect(
      await reader.goalAction.findUnique({ where: { goalId_actionId: { goalId, actionId } } }),
    ).toMatchObject({ attempt: 1n, state: "confirmed" });
  });

  it("refuses a rolled-back D19 permit without calling the tool or keeping its payment", async () => {
    const s = await scene(undefined, true);
    const send = vi.fn<ClaimedToolAdapter["send"]>();
    await expect(executeClaimedTool(s.permit, s.request, adapter(send))).rejects.toMatchObject({
      reason: "stale_attempt",
    });
    expect(send).not.toHaveBeenCalled();
    expect(await snapshot(s)).toMatchObject({
      state: "approved",
      status: "approved",
      attempt: 0n,
      jobs: [],
    });
    const operationKey = `goal-action-payment:${JSON.stringify([s.permit.goalId, s.permit.actionId])}`;
    expect(await reader.payment.findUnique({ where: { operationKey } })).toBeNull();
    const { key } = claimedToolBackup(s.permit.effectId, s.permit.attempt);
    expect(
      (await other.pool.query("select key from graphile_worker.jobs where key = $1", [key]))
        .rowCount,
    ).toBe(0);
  });

  it("recovers a committed unsent claim once with two nodes and ignores late and unknown work", async () => {
    const s = await scene();
    const { key } = claimedToolBackup(s.permit.effectId, s.permit.attempt);
    const operationKey = `goal-action-payment:${JSON.stringify([s.permit.goalId, s.permit.actionId])}`;
    expect(await snapshot(s)).toMatchObject({
      state: "sending",
      status: "executing",
      result: null,
      jobs: [],
    });
    const { rows } = await other.pool.query<{ payload: GoalJobPayload; future: boolean }>(
      "select payload, run_at > clock_timestamp() as future from graphile_worker._private_jobs where key = $1",
      [key],
    );
    expect(rows).toHaveLength(1);
    expect(rows[0]!.future).toBe(true);
    const job = unwrapJobPayload(rows[0]!.payload).payload as GoalJobPayload;

    const sent = deferred<void>();
    const release = deferred<void>();
    const send = vi.fn<ClaimedToolAdapter["send"]>(async (request) => {
      expect(request).toEqual(s.request);
      if (send.mock.calls.length > 1) {
        throw new Error("receiver received a duplicate");
      }
      sent.resolve();
      await release.promise;
      throw new Error("receiver disconnected");
    });
    const authorize = async (tx: Prisma.TransactionClient) => {
      const [live] = await tx.$queryRaw<Array<{ ok: boolean }>>`
        select (a."expiresAt" > (clock_timestamp() AT TIME ZONE 'UTC') and a."grantEpoch" = g."grantEpoch") as ok
        from goal_actions a join goals g on g.id = a."goalId"
        where g.id = ${s.permit.goalId} and a."actionId" = ${s.permit.actionId}
      `;
      return live?.ok === true;
    };
    const recover = (client: typeof db) => (payload: GoalJobPayload) =>
      recoverUnsentTool(
        payload,
        { jobs, transaction: (work) => client.prisma.$transaction(work), send },
        authorize,
      );
    const first = recover(db);
    const second = recover(other);
    await second({ ...job, generation: "2" });
    expect(send).not.toHaveBeenCalled();

    const running = Promise.all([first(job), second(job)]);
    try {
      await Promise.race([sent.promise, running]);
      expect(await snapshot(s)).toMatchObject({
        result: { dispatchedAttempt: "1" },
        jobs: [{ key: s.key }],
      });
      await second(job);
      expect(send).toHaveBeenCalledTimes(1);
    } finally {
      release.resolve();
      await running;
    }
    await second(job);
    expect(send).toHaveBeenCalledTimes(1);
    expect(await snapshot(s)).toMatchObject({
      state: "uncertain",
      status: "uncertain",
      jobs: [{ key: s.key }],
    });
    expect(await reader.payment.count({ where: { operationKey } })).toBe(1);
    expect(
      (await other.pool.query("select key from graphile_worker.jobs where key = $1", [key]))
        .rowCount,
    ).toBe(0);
  });

  it.each(["unmarked", "unknown", "conflict"] as const)(
    "settles a permanently expired %s claim without resending or releasing an uncertain charge",
    async (evidence) => {
      const s = await scene();
      const { goalId, actionId, attempt, effectId } = s.permit;
      const { key, payload } = claimedToolBackup(effectId, attempt);
      const operationKey = `goal-action-payment:${JSON.stringify([goalId, actionId])}`;
      const send = vi.fn<ClaimedToolAdapter["send"]>();
      const route = adapter(send);
      if (evidence === "unknown") {
        await system.externalEffect.update({
          where: { id: effectId },
          data: { result: { outcome: "unknown" } },
        });
      } else if (evidence === "conflict") {
        await system.goalAction.update({ where: { effectId }, data: { receiptRef: "proof" } });
      }
      await system.goal.update({ where: { id: goalId }, data: { endsAt: new Date(0) } });
      const recover = () => recoverUnsentTool(payload, route, async () => evidence !== "conflict");
      expect(await Promise.all([recover(), recover()])).toEqual(["handled", "handled"]);
      const after = await snapshot(s);
      const payment = await reader.payment.findUniqueOrThrow({ where: { operationKey } });
      if (evidence === "unmarked") {
        expect(after).toMatchObject({
          state: "failed",
          status: "completed",
          result: { outcome: "not_started", reason: "expired" },
        });
        expect(payment.releasedAt).toBeInstanceOf(Date);
      } else {
        expect(after).toMatchObject({ state: "uncertain", status: "uncertain" });
        expect(payment.releasedAt).toBeNull();
      }
      expect(await recover()).toBe("handled");
      expect(await snapshot(s)).toEqual(after);
      expect(send).not.toHaveBeenCalled();
      expect(
        (await other.pool.query("select key from graphile_worker.jobs where key = $1", [key]))
          .rowCount,
      ).toBe(0);
    },
  );

  it("keeps a live unsent claim protected on a temporary policy refusal", async () => {
    const s = await scene();
    const { key, payload } = claimedToolBackup(s.permit.effectId, s.permit.attempt);
    const send = vi.fn<ClaimedToolAdapter["send"]>();
    await expect(
      recoverUnsentTool(payload, adapter(send), async () => false),
    ).rejects.toMatchObject({ reason: "authorization_changed" });
    expect(await snapshot(s)).toMatchObject({
      state: "sending",
      status: "executing",
      result: null,
    });
    expect(
      (await other.pool.query("select key from graphile_worker.jobs where key = $1", [key]))
        .rowCount,
    ).toBe(1);
    expect(send).not.toHaveBeenCalled();
  });

  it("holds a lost dispatch for review only in its original Space and generation", async () => {
    const s = await scene();
    const effectId = s.permit.effectId;
    const job = {
      ...claimedToolBackup(effectId, s.permit.attempt).payload,
      workId: `tool/${effectId}`,
    };
    const effect = await system.externalEffect.update({
      where: { id: effectId },
      data: { result: { dispatchedAttempt: job.generation } },
    });
    const recover = (spaceId: string, generation: string) =>
      system.$transaction((tx) => recoverDispatchedTool(tx, { ...job, generation }, spaceId));
    await recover(randomUUID(), job.generation);
    await recover(effect.spaceId, "2");
    expect(await snapshot(s)).toMatchObject({ state: "sending", status: "executing" });
    await recover(effect.spaceId, job.generation);
    expect(await snapshot(s)).toMatchObject({ state: "uncertain", status: "uncertain" });
  });

  it.each(["unknown", "conflict"])("does not resend a claim with %s evidence", async (evidence) => {
    const s = await scene();
    if (evidence === "unknown") {
      await system.externalEffect.update({
        where: { id: s.permit.effectId },
        data: { result: { outcome: "unknown" } },
      });
    } else {
      await system.goalAction.update({
        where: { effectId: s.permit.effectId },
        data: { receiptRef: "conflicting-proof" },
      });
    }
    const send = vi.fn<ClaimedToolAdapter["send"]>();
    const { payload } = claimedToolBackup(s.permit.effectId, s.permit.attempt);
    await recoverUnsentTool(payload, adapter(send), async () => true);
    expect(send).not.toHaveBeenCalled();
    expect(await snapshot(s)).toMatchObject({ state: "uncertain", status: "uncertain" });
  });

  it("keeps the original claim protected if its grant changes before dispatch", async () => {
    const s = await scene();
    await system.goal.update({ where: { id: s.permit.goalId }, data: { grantEpoch: 2n } });
    const send = vi.fn<ClaimedToolAdapter["send"]>();
    await expect(executeClaimedTool(s.permit, s.request, adapter(send))).rejects.toMatchObject({
      reason: "authorization_changed",
    });
    expect(send).not.toHaveBeenCalled();
    const { key } = claimedToolBackup(s.permit.effectId, s.permit.attempt);
    expect(
      (await other.pool.query("select key from graphile_worker.jobs where key = $1", [key]))
        .rowCount,
    ).toBe(1);
    expect(await snapshot(s)).toMatchObject({ state: "sending", result: null, jobs: [] });
  });

  it("commits dispatch before calling the receiver, keeps locks free and sends one stable key", async () => {
    const s = await scene();
    const entered = deferred<void>();
    const release = deferred<void>();
    const received: (string | string[] | undefined)[] = [];
    await localReceiver(
      (req, res) => {
        const key = req.headers["idempotency-key"];
        received.push(key);
        if (received.length > 1) {
          res.destroy();
          return;
        }
        entered.resolve();
        void release.promise.then(() => {
          res.setHeader("idempotency-key", String(key));
          res.setHeader("receipt-ref", "proof-1");
          res.end();
        });
      },
      async (send) => {
        const sent = executeClaimedTool(
          s.permit,
          s.request,
          adapter((frozen, signal) => {
            expect(frozen).toEqual(s.request);
            expect(frozen.input).not.toBe(s.request.input);
            return send(frozen, signal);
          }),
        );
        try {
          await Promise.race([entered.promise, sent]);
          expect(await snapshot(s)).toMatchObject({
            state: "sending",
            status: "executing",
            result: { dispatchedAttempt: "1" },
            jobs: [{ key: s.key, task_identifier: "goal.recover" }],
          });
          await reader.$transaction(async (tx) => {
            await tx.$queryRaw`select id from goals where id = ${s.permit.goalId} for update nowait`;
            await tx.$queryRaw`select "batchId" from goal_batches where "goalId" = ${s.permit.goalId} and "batchId" = ${s.batchId} for update nowait`;
            await tx.$queryRaw`select "actionId" from goal_actions where "actionId" = ${s.permit.actionId} for update nowait`;
            await tx.$queryRaw`select id from external_effects where id = ${s.permit.effectId} for update nowait`;
          });
          await expect(
            executeClaimedTool(s.permit, s.request, adapter(send)),
          ).rejects.toMatchObject({
            reason: "already_dispatched",
          });
        } finally {
          release.resolve();
          await sent;
        }
        expect(await sent).toEqual({ kind: "receipt", ...receipt(s.request.effectKey) });
      },
    );
    const operationKey = `goal-action-payment:${JSON.stringify([s.permit.goalId, s.permit.actionId])}`;
    expect(await reader.payment.findUnique({ where: { operationKey } })).toMatchObject({
      amount: 25,
      currency: "usd",
    });
    expect(received).toEqual([s.request.effectKey]);
    expect(await snapshot(s)).toMatchObject({
      state: "confirmed",
      status: "completed",
      receiptRef: "proof-1",
      jobs: [],
    });
  });

  it("keeps the backup and reports unknown when the receiver applies then disconnects", async () => {
    const s = await scene();
    const applied: (string | string[] | undefined)[] = [];
    await localReceiver(
      (req) => {
        applied.push(req.headers["idempotency-key"]);
        req.socket.destroy();
      },
      async (send) => {
        await expect(executeClaimedTool(s.permit, s.request, adapter(send))).resolves.toEqual({
          kind: "uncertain",
          reason: "adapter_interrupted",
        });
      },
    );
    expect(applied).toEqual([s.request.effectKey]);
    expect(await snapshot(s)).toMatchObject({
      state: "uncertain",
      status: "uncertain",
      receiptRef: null,
      jobs: [{ key: s.key }],
    });
  });

  it("keeps a confirmed newer attempt when an older response arrives", async () => {
    const s = await scene();
    const result = await executeClaimedTool(
      s.permit,
      s.request,
      adapter(async ({ effectKey }) => {
        await reader.$transaction(async (tx) => {
          await tx.goalAction.update({
            where: { goalId_actionId: { goalId: s.permit.goalId, actionId: s.permit.actionId } },
            data: { state: "confirmed", attempt: 2n, receiptRef: "new-proof" },
          });
          await tx.externalEffect.update({
            where: { id: s.permit.effectId },
            data: { status: "completed", result: { outcome: "applied", proof: "new" } },
          });
        });
        return receipt(effectKey);
      }),
    );
    expect(result).toEqual({ kind: "uncertain", reason: "superseded" });
    expect(await snapshot(s)).toMatchObject({
      state: "confirmed",
      attempt: 2n,
      status: "completed",
      receiptRef: "new-proof",
      result: { outcome: "applied", proof: "new" },
    });
  });

  it("writes only the original action even when another action shares the goal", async () => {
    const s = await scene();
    const sibling = await scene(s);
    const before = await snapshot(sibling);
    await executeClaimedTool(
      s.permit,
      s.request,
      adapter(async ({ effectKey }) => receipt(effectKey)),
    );
    expect(await snapshot(s)).toMatchObject({ state: "confirmed" });
    expect(await snapshot(sibling)).toEqual(before);
  });

  it.each([1, 2])(
    "emits no receipt and rolls back all writes of transaction %i",
    async (failAt) => {
      const s = await scene();
      const before = await snapshot(s);
      let count = 0;
      let beforeWriteback: typeof before | undefined;
      const send = vi.fn<ClaimedToolAdapter["send"]>(async ({ effectKey }) => {
        beforeWriteback = await snapshot(s);
        return receipt(effectKey);
      });
      const transaction: ClaimedToolAdapter["transaction"] = (work) =>
        db.prisma.$transaction(async (tx) => {
          const result = await work(tx);
          if (++count === failAt) {
            expect(await snapshot(s)).toEqual(failAt === 1 ? before : beforeWriteback);
            throw new Error("rollback");
          }
          return result;
        });
      await expect(
        executeClaimedTool(s.permit, s.request, { send, transaction, jobs }),
      ).rejects.toThrow("rollback");
      const { key } = claimedToolBackup(s.permit.effectId, s.permit.attempt);
      expect(
        (await other.pool.query("select key from graphile_worker.jobs where key = $1", [key]))
          .rowCount,
      ).toBe(failAt === 1 ? 1 : 0);
      expect(send).toHaveBeenCalledTimes(failAt - 1);
      expect(await snapshot(s)).toEqual(failAt === 1 ? before : beforeWriteback);
    },
  );

  it("refuses a denied claim, wrong target, attempt, operation key and frozen request", async () => {
    const s = await scene();
    const wrongGoal = randomUUID();
    const before = await snapshot(s);
    const send = vi.fn<ClaimedToolAdapter["send"]>(async ({ effectKey }) => receipt(effectKey));
    const executor = adapter(send);
    const cases = [
      [{ decision: "refused", reason: "not_approved" }, s.request, "not_approved"],
      [{ ...s.permit, goalId: wrongGoal }, s.request, "wrong_action"],
      [{ ...s.permit, effectId: randomUUID() }, s.request, "wrong_action"],
      [{ ...s.permit, attempt: 2n }, s.request, "stale_attempt"],
      [s.permit, { ...s.request, effectKey: "foreign-key" }, "wrong_effect_key"],
      [s.permit, { ...s.request, input: { ...input, recipient: "room-b" } }, "request_changed"],
    ] as const;
    for (const [permit, request, reason] of cases) {
      const error = await executeClaimedTool(permit, request, executor).catch((error) => error);
      expect(error).toBeInstanceOf(ToolExecutionRefused);
      expect(error).toMatchObject({ reason });
    }
    expect(send).not.toHaveBeenCalled();
    expect(await snapshot(s)).toEqual(before);
  });

  it("does not confirm a receipt that names another operation key", async () => {
    const s = await scene();
    await expect(
      executeClaimedTool(
        s.permit,
        s.request,
        adapter(async () => receipt("other")),
      ),
    ).resolves.toEqual({ kind: "uncertain", reason: "invalid_receipt" });
    expect(await snapshot(s)).toMatchObject({ state: "uncertain", status: "uncertain" });
  });
});
