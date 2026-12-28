import { randomUUID } from "node:crypto";
import { goalActionRequestDigest } from "@rakazo/core/node/goal-action-key";
import { deferred } from "@rakazo/core/test-async";
import { asSystem, createDb } from "@rakazo/db";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { goalRecoveryHandlers } from "../runs/assembly/goal-recovery-handlers.js";
import { createBackgroundJobHandlers } from "../runs/wakeups/background-job-handlers.js";
import { GraphileJobPublisher } from "../runs/wakeups/wakeup.js";
import type { DispatchPolicy, DispatchRefusalReason } from "./dispatch-permission.js";
import { claimedToolBackup } from "./dispatch-permission.js";
import type { ApprovedResumePort, ApprovedToolResume, ResumeAttempt } from "./tool-execution.js";
import { dispatchGoalTool, resumeApprovedTool } from "./tool-execution.js";
import { createGoalToolResolver } from "./tool-service.js";

const databaseUrl = process.env.DATABASE_URL;
const describePostgres = process.env.VERIFY_DATABASE && databaseUrl ? describe : describe.skip;
const receiptRef = "recorded-receipt";
type RefusalReason =
  | DispatchRefusalReason
  | "stale_attempt"
  | "not_this_run"
  | "changed_after_approval";

describePostgres("resumeApprovedTool (PostgreSQL)", () => {
  const db = createDb(databaseUrl!);
  const other = createDb(databaseUrl!);
  const jobs = new GraphileJobPublisher(db.pool);
  const system = asSystem(db.prisma);
  const reader = asSystem(other.prisma);
  const organizationId = randomUUID();
  const spaceId = randomUUID();
  const ownerId = randomUUID();
  const otherUserId = randomUUID();
  const membershipId = randomUUID();
  const effectIds = new Set<string>();
  const connectionId = randomUUID();
  let botId: string;
  let threadId: string;
  let otherThreadId: string;
  let taskId: string;
  let messageSeq = 0;

  beforeAll(async () => {
    await system.organization.create({
      data: {
        id: organizationId,
        name: "Approved resume",
        slug: organizationId,
        createdAt: new Date(),
      },
    });
    await system.space.create({ data: { id: spaceId, organizationId, name: "Goals" } });
    for (const userId of [ownerId, otherUserId]) {
      await system.user.create({
        data: { id: userId, email: `${userId}@example.test`, name: "Member", emailVerified: false },
      });
      const member = { organizationId, userId, role: "owner", createdAt: new Date() };
      await system.member.create({ data: { ...member, id: randomUUID() } });
      await system.spaceMember.create({
        data: { ...member, id: userId === ownerId ? membershipId : randomUUID(), spaceId },
      });
    }
    botId = (
      await system.bot.create({
        data: { spaceId, userId: ownerId, name: "Planner", color: "blue" },
      })
    ).id;
    await system.connection.create({
      data: {
        id: connectionId,
        spaceId,
        userId: ownerId,
        connectorId: "mail",
        provider: "imap",
        displayName: "Inbox",
        status: "connected",
      },
    });
    const privateThread = (userId: string) =>
      system.thread.create({
        data: { spaceId, userId, memberBotId: botId, memberUserId: userId },
      });
    threadId = (await privateThread(ownerId)).id;
    otherThreadId = (await privateThread(otherUserId)).id;
    taskId = (
      await system.task.create({
        data: {
          spaceId,
          userId: ownerId,
          botId,
          threadId,
          prompt: "Send the draft",
          status: "queued",
        },
      })
    ).id;
  });

  afterAll(async () => {
    try {
      for (const effectId of effectIds) {
        const key = `goal.job:${JSON.stringify(["attempt", `tool/${effectId}`, "1"])}`;
        await other.pool.query("select graphile_worker.remove_job($1::text)", [key]);
        await other.pool.query("select graphile_worker.remove_job($1::text)", [
          claimedToolBackup(effectId, 1n).key,
        ]);
      }
    } finally {
      try {
        await system.goal.deleteMany({ where: { spaceId } });
        await system.organization.deleteMany({ where: { id: organizationId } });
        await system.user.deleteMany({ where: { id: { in: [ownerId, otherUserId] } } });
      } finally {
        await Promise.all([
          jobs.close(),
          db.prisma.$disconnect(),
          db.pool.end(),
          other.prisma.$disconnect(),
          other.pool.end(),
        ]);
      }
    }
  });

  function addArtifact(familyId: string, version: number) {
    return system.artifact.create({
      data: {
        spaceId,
        userId: ownerId,
        name: "draft.txt",
        mimeType: "text/plain",
        size: version,
        hash: `draft-hash-${version}`,
        storageKey: `test/${familyId}/${version}`,
        version,
        ...(version === 1 ? { id: familyId } : { rootArtifactId: familyId }),
      },
    });
  }

  function addCard(runId: string, effectId: string) {
    return system.message.create({
      data: {
        id: randomUUID(),
        threadId,
        botId,
        runId,
        seq: ++messageSeq,
        role: "bot",
        blocks: [
          {
            kind: "ask",
            text: "Send to u1?",
            approvalEffectId: effectId,
            status: "answered",
            answer: "allow",
            actions: [
              { id: "allow", label: "Allow" },
              { id: "deny", label: "Deny" },
            ],
          },
        ],
      },
    });
  }

  async function scene() {
    const goalId = randomUUID();
    const batchId = randomUUID();
    const actionId = randomUUID();
    const effectId = randomUUID();
    const familyId = randomUUID();
    const effectKey = `operation-${effectId}`;
    const request = {
      tool: "send",
      args: { units: 1 },
      recipient: "u1",
      attachment: `${familyId}@2`,
      devices: ["d1"],
      quoteMicros: 250_000,
      connectionBindings: [{ sourceId: "inbox", bindingRef: connectionId }],
      inputs: [`${familyId}@2`],
    };
    const frozen = {
      recipient: request.recipient,
      attachment: request.attachment,
      devices: request.devices,
      quoteMicros: BigInt(request.quoteMicros),
    };
    const policy: DispatchPolicy = {
      ...frozen,
      grantEpoch: 7n,
      connectionVersion: 1n,
      remainingMicros: 1_000_000n,
      protection: { kind: "tool", jobs, timeoutSeconds: 60, marginSeconds: 30 },
      payment: {
        site: "checkout.example.test",
        amount: 25,
        currency: "usd",
        expiresAt: new Date("2100-01-15T12:00:00Z"),
      },
    };
    await addArtifact(familyId, 1);
    await addArtifact(familyId, 2);
    await system.goal.create({
      data: {
        id: goalId,
        spaceId,
        ownerId,
        membershipId,
        botId,
        threadId,
        creationKey: goalId,
        creationHash: "created",
        instructionRef: "draft",
        policyRef: "policy",
        grantEpoch: 7n,
        generation: 1n,
        phase: "ready",
      },
    });
    await system.goalSource.create({
      data: { goalId, sourceId: "inbox", bindingRef: connectionId, epoch: 1n, mode: "append" },
    });
    const workerId = randomUUID();
    const { id: runId } = await system.run.create({
      data: {
        spaceId,
        botId,
        threadId,
        taskId,
        userId: ownerId,
        status: "running",
        trigger: "goal",
        leaseOwner: workerId,
        leaseFence: 9,
        leaseExpiresAt: new Date(Date.now() + 60_000),
      },
    });
    await system.goalBatch.create({
      data: { goalId, batchId, runId, generation: 1n, state: "open" },
    });
    await system.externalEffect.create({
      data: {
        id: effectId,
        spaceId,
        runId,
        kind: "send",
        idempotencyKey: effectKey,
        status: "approved",
        request,
      },
    });
    effectIds.add(effectId);
    const { id: cardId } = await addCard(runId, effectId);
    await system.goalAction.create({
      data: {
        goalId,
        actionId,
        batchId,
        effectId,
        waitMessageId: cardId,
        requestHash: goalActionRequestDigest(request),
        intentRef: "preview",
        state: "approved",
        attempt: 0n,
        grantEpoch: 7n,
        connectionVersion: 1n,
        expiresAt: new Date("2100-01-15T12:00:00Z"),
      },
    });
    const { id: attemptId } = await system.attempt.create({
      data: { runId, fence: 9, status: "running" },
    });
    const attempt: ResumeAttempt = { fence: 9, attemptId, workerId, runId, threadId, botId };
    return {
      goalId,
      batchId,
      runId,
      effectId,
      actionId,
      cardId,
      familyId,
      effectKey,
      request,
      policy,
      attempt,
    };
  }

  type Scene = Awaited<ReturnType<typeof scene>>;

  const transaction: ApprovedResumePort["adapter"]["transaction"] = (work) =>
    db.prisma.$transaction(work);
  const recordReceipt: ApprovedResumePort["adapter"]["send"] = async ({ effectKey }) => ({
    effectKey,
    receiptRef,
  });

  function recorder(s: Scene, send = recordReceipt) {
    const recorded = vi.fn(send);
    const port: ApprovedResumePort = {
      liveAttempt: async () => s.attempt,
      currentPolicy: async () => s.policy,
      adapter: { jobs, transaction, send: recorded },
    };
    return {
      recorded,
      port,
      resume: (messageId = s.cardId) => resumeApprovedTool(s.runId, messageId, s.actionId, port),
    };
  }

  async function rows(s: Scene) {
    const [row] = await reader.$queryRaw<{ action: unknown; effect: unknown }[]>`
      SELECT to_jsonb(a) AS action, to_jsonb(e) AS effect
      FROM goal_actions a JOIN external_effects e ON e.id = ${s.effectId}
      WHERE a."goalId" = ${s.goalId} AND a."actionId" = ${s.actionId}
    `;
    expect(row).toBeDefined();
    return row;
  }

  async function state(s: Scene) {
    const [row] = await reader.$queryRaw<
      { state: string; attempt: bigint; receiptRef: string | null; status: string }[]
    >`
      SELECT a.state, a.attempt, a."receiptRef", e.status
      FROM goal_actions a JOIN external_effects e ON e.id = a."effectId"
      WHERE a."goalId" = ${s.goalId} AND a."actionId" = ${s.actionId}
    `;
    return row;
  }

  const confirmed = (s: Scene): ApprovedToolResume => ({
    kind: "effect",
    actionId: s.actionId,
    effectId: s.effectId,
    state: "confirmed",
    receiptRef,
    attempt: 1n,
  });
  const confirmedRows = { state: "confirmed", attempt: 1n, receiptRef, status: "completed" };

  async function refuses(
    s: Scene,
    reason: RefusalReason,
    { resume, recorded } = recorder(s),
    messageId = s.cardId,
  ) {
    const before = await rows(s);
    expect(await resume(messageId)).toEqual({ kind: "refused", reason });
    expect(recorded).not.toHaveBeenCalled();
    expect(await rows(s)).toEqual(before);
  }

  it("sends the frozen tool once and returns the same receipt on repetition", async () => {
    const s = await scene();
    const { resume, recorded } = recorder(s);
    expect(await resume()).toEqual(confirmed(s));
    expect(recorded).toHaveBeenCalledTimes(1);
    expect(recorded.mock.calls[0]?.[0]).toEqual({ effectKey: s.effectKey, input: s.request });
    expect(await state(s)).toEqual(confirmedRows);
    const after = await rows(s);
    expect(await resume()).toEqual(confirmed(s));
    expect(recorded).toHaveBeenCalledTimes(1);
    expect(await rows(s)).toEqual(after);
  });

  it("does not use the prior receipt after the grant has changed", async () => {
    const s = await scene();
    const r = recorder(s);
    expect(await r.resume()).toEqual(confirmed(s));
    await system.goal.update({ where: { id: s.goalId }, data: { grantEpoch: 8n } });
    await refuses(s, "authorization_changed");
    r.port.currentPolicy = async () => null;
    expect(await r.resume()).toEqual({ kind: "refused", reason: "authorization_changed" });
    expect(r.recorded).toHaveBeenCalledTimes(1);
  });

  it("does not send when the original worker loses its lease after claiming", async () => {
    const s = await scene();
    const r = recorder(s);
    let n = 0;
    r.port.adapter.transaction = async (work) => {
      if (++n === 3)
        await reader.run.update({
          where: { id: s.runId },
          data: { leaseFence: 10, leaseOwner: randomUUID() },
        });
      return transaction(work);
    };
    expect(await r.resume()).toEqual({ kind: "refused", reason: "stale_attempt" });
    expect(r.recorded).not.toHaveBeenCalled();
    expect(await state(s)).toMatchObject({ state: "sending", status: "executing", attempt: 1n });
  });

  it("binds production approval replay to the live Run and carries its cancellation", async () => {
    const s = await scene();
    const { workerId, fence, attemptId } = s.attempt;
    const controller = new AbortController();
    const send = vi.fn<ApprovedResumePort["adapter"]["send"]>(async () => {
      controller.abort();
      throw new Error("receiver disconnected");
    });
    const resolve = createGoalToolResolver(db.prisma, jobs, {
      spaceId,
      send,
      authorizeRecovered: async () => false,
      readCurrentPolicy: async () => s.policy,
    });
    const attempt = {
      runId: s.runId,
      attemptId,
      workerId,
      fence,
      name: s.request.tool,
      args: s.request.args,
      executionId: randomUUID(),
    };
    expect(await resolve({ ...attempt, workerId: randomUUID() })).toBeNull();
    const binding = await resolve(attempt);
    if (!binding?.approved) throw new Error("Expected the approved tool");
    await expect(
      dispatchGoalTool(binding.approved.call, binding.approved.adapter, {
        ...attempt,
        signal: controller.signal,
      }),
    ).resolves.toMatchObject({ kind: "uncertain", reason: "adapter_interrupted" });
    expect(send).toHaveBeenCalledTimes(1);
    expect(send.mock.calls[0]?.[1].aborted).toBe(true);
    expect(await resolve(attempt)).toBeNull();
  });

  it("recovers an interrupted committed claim through the scoped goal recovery handler", async () => {
    const s = await scene();
    const { port, resume, recorded } = recorder(s);
    const interrupted = new Error("stopped before marking dispatch");
    let transactionNumber = 0;
    port.adapter.transaction = async (work) => {
      if (++transactionNumber === 3) throw interrupted;
      return transaction(work);
    };
    await expect(resume()).rejects.toBe(interrupted);
    expect(recorded).not.toHaveBeenCalled();
    expect(await state(s)).toMatchObject({ state: "sending", attempt: 1n });

    const backup = claimedToolBackup(s.effectId, 1n);
    function recover(
      client: typeof db,
      tools?: NonNullable<Parameters<typeof goalRecoveryHandlers>[2]>["tools"],
    ) {
      const { handlers } = goalRecoveryHandlers(client.prisma, jobs, { spaceId, tools });
      const recoverJob = createBackgroundJobHandlers({
        ...handlers,
        prisma: client.prisma,
        jobs,
      } as unknown as Parameters<typeof createBackgroundJobHandlers>[0])["goal.recover"];
      if (!recoverJob) throw new Error("Expected the registered recovery job");
      return recoverJob;
    }
    await expect(recover(db)(backup.payload)).rejects.toMatchObject({ held: true });
    const tools = {
      spaceId,
      send: recorded,
      readCurrentPolicy: async () => s.policy,
      authorizeRecovered: (async (_tx, permit, request) =>
        permit.goalId === s.goalId &&
        permit.effectId === s.effectId &&
        request.effectKey === s.effectKey) satisfies NonNullable<
        NonNullable<Parameters<typeof goalRecoveryHandlers>[2]>["tools"]
      >["authorizeRecovered"],
    };
    const first = recover(db, tools);
    const second = recover(other, tools);
    await Promise.all([first(backup.payload), second(backup.payload)]);
    await second(backup.payload);
    expect(recorded).toHaveBeenCalledTimes(1);
    expect(await state(s)).toEqual(confirmedRows);
    expect(await resume()).toEqual(confirmed(s));
    expect(recorded).toHaveBeenCalledTimes(1);
  });

  it("refuses a newer attachment version in the approved family", async () => {
    const s = await scene();
    await addArtifact(s.familyId, 3);
    await refuses(s, "attachment_changed");
  });

  it("refuses a modified request body", async () => {
    const s = await scene();
    await system.externalEffect.update({
      where: { id: s.effectId },
      data: { request: { ...s.request, args: { units: 2 } } },
    });
    await refuses(s, "request_changed");
  });

  it("refuses a run moved to another member's thread", async () => {
    const s = await scene();
    await system.run.update({ where: { id: s.runId }, data: { threadId: otherThreadId } });
    await refuses(s, "changed_after_approval");
  });

  it("refuses another answered card on the same run", async () => {
    const s = await scene();
    const otherCard = await addCard(s.runId, s.effectId);
    await refuses(s, "not_this_run", recorder(s), otherCard.id);
  });

  it("refuses a run without a live attempt", async () => {
    const s = await scene();
    const receiver = recorder(s);
    receiver.port.liveAttempt = async () => null;
    await refuses(s, "stale_attempt", receiver);
  });

  it("refuses a fence replaced during the claim transaction", async () => {
    const s = await scene();
    const receiver = recorder(s);
    const liveAttempt = vi
      .fn(async () => s.attempt)
      .mockResolvedValueOnce(s.attempt)
      .mockResolvedValueOnce({ ...s.attempt, fence: s.attempt.fence + 1 });
    receiver.port.liveAttempt = liveAttempt;
    await refuses(s, "stale_attempt", receiver);
    expect(liveAttempt).toHaveBeenCalledTimes(2);
  });

  it("rolls back a claim if the attachment changes during policy lookup", async () => {
    const s = await scene();
    const receiver = recorder(s);
    receiver.port.currentPolicy = async () => {
      await addArtifact(s.familyId, 3);
      return s.policy;
    };
    await refuses(s, "attachment_changed", receiver);
  });

  it("returns the in-flight effect without dispatching again", async () => {
    const s = await scene();
    const entered = deferred<void>();
    const release = deferred<void>();
    const { resume, recorded } = recorder(s, async ({ effectKey }) => {
      entered.resolve();
      await release.promise;
      return { effectKey, receiptRef };
    });
    const pending = resume();
    try {
      await Promise.race([entered.promise, pending]);
      expect(recorded).toHaveBeenCalledTimes(1);
      const before = await rows(s);
      expect(await resume()).toEqual({
        ...confirmed(s),
        state: "sending",
        receiptRef: null,
      });
      expect(recorded).toHaveBeenCalledTimes(1);
      expect(await rows(s)).toEqual(before);
    } finally {
      release.resolve();
      await pending;
    }
  });

  it("refuses a run without an open batch", async () => {
    const s = await scene();
    await system.goalBatch.update({
      where: { goalId_batchId: { goalId: s.goalId, batchId: s.batchId } },
      data: { state: "closed" },
    });
    await refuses(s, "not_this_run");
  });

  it("refuses an approval from before the grant was revoked", async () => {
    const s = await scene();
    await system.goal.update({ where: { id: s.goalId }, data: { grantEpoch: 8n } });
    await refuses(s, "authorization_changed");
  });

  it("refuses checkpoint version 2 as policy authority for frozen grant epoch 7", async () => {
    const s = await scene();
    const receiver = recorder(s);
    receiver.port.currentPolicy = async () => ({ ...s.policy, grantEpoch: 2n });
    await refuses(s, "authorization_changed", receiver);
  });

  it("refuses when the wallet cannot reserve the quote", async () => {
    const s = await scene();
    const receiver = recorder(s);
    receiver.port.currentPolicy = async () => ({ ...s.policy, remainingMicros: 0n });
    await refuses(s, "budget_exhausted", receiver);
  });

  it("dispatches once when two resumptions race", async () => {
    const s = await scene();
    const entered = deferred<void>();
    const release = deferred<void>();
    const { resume, recorded } = recorder(s, async ({ effectKey }) => {
      entered.resolve();
      await release.promise;
      return { effectKey, receiptRef };
    });
    const pending = Promise.all([resume(), resume()]);
    try {
      await Promise.race([entered.promise, pending]);
      expect(recorded).toHaveBeenCalledTimes(1);
      const effect = await reader.externalEffect.findUniqueOrThrow({
        where: { id: s.effectId },
        select: { status: true, result: true },
      });
      expect(effect).toMatchObject({
        status: "executing",
        result: { dispatchedAttempt: "1" },
      });
    } finally {
      release.resolve();
      await pending;
    }
    const outcomes = await pending;
    expect(outcomes).toContainEqual(confirmed(s));
    for (const outcome of outcomes) {
      if (outcome.kind === "effect") {
        expect(outcome).toMatchObject({ actionId: s.actionId, effectId: s.effectId, attempt: 1n });
      } else {
        expect(outcome).toEqual({ kind: "refused", reason: "already_claimed" });
      }
    }
    expect(recorded).toHaveBeenCalledTimes(1);
    expect(await state(s)).toEqual(confirmedRows);
  });

  it("preserves an uncertain outcome after a recorder disconnect without resending", async () => {
    const s = await scene();
    const { resume, recorded } = recorder(s, async () => {
      throw new Error("recorder disconnected");
    });
    const uncertain: ApprovedToolResume = {
      kind: "effect",
      actionId: s.actionId,
      effectId: s.effectId,
      state: "uncertain",
      receiptRef: null,
      attempt: 1n,
    };
    expect(await resume()).toEqual(uncertain);
    expect(recorded).toHaveBeenCalledTimes(1);
    expect(await state(s)).toEqual({
      state: "uncertain",
      attempt: 1n,
      receiptRef: null,
      status: "uncertain",
    });
    const before = await rows(s);
    expect(await resume()).toEqual(uncertain);
    expect(recorded).toHaveBeenCalledTimes(1);
    expect(await rows(s)).toEqual(before);
  });

  async function disconnectedDispatch() {
    const { goalJobKey, parseBackgroundJob } = await import("@rakazo/adapter-kit");
    const { unwrapJobPayload } = await import("@rakazo/logging");
    const { bindToolReceipt } = await import("./tool-receipt.js");
    type Tools = import("./tool-service.js").GoalToolService;
    const s = await scene();
    const accepted = new Map<string, string>();
    const { resume, recorded, port } = recorder(s, async ({ effectKey, input }) => {
      accepted.set(effectKey, goalActionRequestDigest(input));
      throw new Error("lost the response after acceptance");
    });
    const interrupted = new Error("stopped with a committed claim");
    let transactionNumber = 0;
    port.adapter.transaction = async (work) => {
      if (++transactionNumber === 3) throw interrupted;
      return transaction(work);
    };
    await expect(resume()).rejects.toBe(interrupted);

    const readJob = async (key: string) => {
      const { rows } = await other.pool.query<{ payload: unknown }>(
        `SELECT j.payload FROM graphile_worker._private_jobs j
         JOIN graphile_worker._private_tasks t ON t.id = j.task_id
         WHERE j.key = $1 AND t.identifier = 'goal.recover'`,
        [key],
      );
      if (!rows.length) return;
      const job = parseBackgroundJob("goal.recover", unwrapJobPayload(rows[0]!.payload).payload);
      if (job.name !== "goal.recover") throw new Error("Expected a goal backup");
      return job.payload;
    };
    const claimKey = claimedToolBackup(s.effectId, 1n).key;
    const toolKey = goalJobKey({
      stage: "attempt",
      workId: `tool/${s.effectId}`,
      generation: "1",
    }).key;
    const claim = await readJob(claimKey);
    if (!claim) throw new Error("Missing claim backup");
    const tools: Tools = {
      spaceId,
      send: recorded,
      authorizeRecovered: async (_tx, permit, request) =>
        permit.goalId === s.goalId && request.effectKey === s.effectKey,
      readCurrentPolicy: async () => s.policy,
    };
    function host(overrides: Partial<Tools> = {}, scope = spaceId) {
      const { handlers } = goalRecoveryHandlers(db.prisma, jobs, {
        spaceId: scope,
        tools: { ...tools, ...overrides },
      });
      const recover = createBackgroundJobHandlers({
        ...handlers,
        prisma: db.prisma,
        jobs,
      } as unknown as Parameters<typeof createBackgroundJobHandlers>[0])["goal.recover"];
      if (!recover) throw new Error("Missing registered recovery handler");
      return recover;
    }
    await host()(claim);
    expect(await readJob(claimKey)).toBeUndefined();
    const tool = await readJob(toolKey);
    if (!tool) throw new Error("Missing dispatch backup");
    expect(await state(s)).toEqual({
      state: "uncertain",
      status: "uncertain",
      receiptRef: null,
      attempt: 1n,
    });
    expect([...accepted.keys()]).toEqual([s.effectKey]);
    const lookup = vi.fn<NonNullable<Tools["lookup"]>>(async (action) => {
      const [effect] = await reader.$queryRaw<{ key: string }[]>`
        SELECT e."idempotencyKey" AS key FROM goal_actions a
        JOIN external_effects e ON e.id = a."effectId"
        WHERE a."goalId" = ${action.goalId} AND a."actionId" = ${action.actionId}
          AND a."effectId" = ${action.effectId} AND a.attempt = ${action.attempt}
        FOR UPDATE OF a, e NOWAIT
      `;
      const requestHash = effect && accepted.get(effect.key);
      if (!effect || !requestHash) return;
      return bindToolReceipt("lookup", {
        ...action,
        requestHash,
        effectKey: effect.key,
        outcome: "applied",
        receiptRef,
      });
    });
    return { s, claim, tool, host, lookup, recorded, backup: () => readJob(toolKey) };
  }

  it("looks up the original dispatch after disconnect without another send or charge", async () => {
    const { goalActionPaymentKey } = await import("@rakazo/db/goal-action-payment");
    const { s, claim, tool, host, lookup, recorded, backup } = await disconnectedDispatch();
    const payments = () =>
      reader.payment.findMany({ where: { operationKey: goalActionPaymentKey(s) } });
    const reserved = await payments();
    expect(reserved).toMatchObject([{ amount: 25, releasedAt: null }]);
    const recover = host({ lookup });
    await recover(claim);
    await recover({ ...tool, generation: "2" });
    await expect(host()(tool)).rejects.toMatchObject({ held: true });
    await expect(host({ lookup, spaceId: randomUUID() })(tool)).rejects.toMatchObject({
      held: true,
    });
    await expect(host({ lookup }, randomUUID())(tool)).rejects.toMatchObject({ held: true });
    await expect(host({ lookup, readCurrentPolicy: async () => null })(tool)).rejects.toMatchObject(
      { held: true },
    );
    expect(lookup).not.toHaveBeenCalled();
    expect(await backup()).toEqual(tool);
    await recover(tool);
    expect(await state(s)).toEqual(confirmedRows);
    expect(await backup()).toBeUndefined();
    await recover(claim);
    await recover(tool);
    expect(lookup).toHaveBeenCalledTimes(1);
    expect(recorded).toHaveBeenCalledTimes(1);
    expect(await payments()).toEqual(reserved);
  });

  it("keeps the dispatch protected on a miss, foreign proof or revocation during lookup", async () => {
    const { s, tool, host, lookup, recorded, backup } = await disconnectedDispatch();
    const { bindToolReceipt } = await import("./tool-receipt.js");
    const before = await rows(s);
    const recover = host({ lookup });
    const read = lookup.getMockImplementation()!;
    lookup.mockResolvedValueOnce(undefined).mockRejectedValueOnce(new Error("offline"));
    lookup.mockImplementationOnce(async (action) =>
      bindToolReceipt("lookup", {
        ...action,
        effectKey: "another-operation",
        requestHash: goalActionRequestDigest(s.request),
        outcome: "applied",
        receiptRef,
      }),
    );
    lookup.mockImplementationOnce(async (action) => {
      const proof = await read(action);
      return proof && { ...proof };
    });
    lookup.mockImplementationOnce(async (action) => {
      const proof = await read(action);
      await reader.goal.update({ where: { id: s.goalId }, data: { grantEpoch: 8n } });
      return proof;
    });
    for (let attempt = 1; attempt <= 5; attempt++) {
      await expect(recover(tool)).rejects.toMatchObject({ held: true });
      expect(lookup).toHaveBeenCalledTimes(attempt);
      expect(await rows(s)).toEqual(before);
      expect(await backup()).toEqual(tool);
    }
    expect(await reader.goal.findUniqueOrThrow({ where: { id: s.goalId } })).toMatchObject({
      grantEpoch: 8n,
    });
    expect(recorded).toHaveBeenCalledTimes(1);
  });

  it("ignores a lookup overtaken by a new dispatch attempt", async () => {
    const { s, tool, host, lookup, recorded } = await disconnectedDispatch();
    const recover = host({
      async lookup(action) {
        const proof = await lookup(action);
        await reader.$transaction(async (tx) => {
          await tx.goalAction.update({ where: { effectId: s.effectId }, data: { attempt: 2n } });
          await tx.externalEffect.update({
            where: { id: s.effectId },
            data: { result: { dispatchedAttempt: "2", outcome: "unknown" } },
          });
        });
        return proof;
      },
    });
    await recover(tool);
    expect(await state(s)).toEqual({
      state: "uncertain",
      status: "uncertain",
      attempt: 2n,
      receiptRef: null,
    });
    expect(recorded).toHaveBeenCalledTimes(1);
  });

  it("keeps action and effect locks free while waiting for the receipt", async () => {
    const s = await scene();
    const entered = deferred<void>();
    const release = deferred<void>();
    const { resume, recorded } = recorder(s, async ({ effectKey }) => {
      entered.resolve();
      await release.promise;
      return { effectKey, receiptRef };
    });
    const pending = resume();
    try {
      await Promise.race([entered.promise, pending]);
      expect(recorded).toHaveBeenCalledTimes(1);
      await reader.$transaction(async (tx) => {
        const actions = await tx.$queryRaw<unknown[]>`
          SELECT 1 FROM goal_actions WHERE "goalId" = ${s.goalId}
          AND "actionId" = ${s.actionId} FOR UPDATE NOWAIT
        `;
        const effects = await tx.$queryRaw<unknown[]>`
          SELECT 1 FROM external_effects WHERE id = ${s.effectId} FOR UPDATE NOWAIT
        `;
        expect(actions).toHaveLength(1);
        expect(effects).toHaveLength(1);
      });
      expect(await state(s)).toEqual({
        state: "sending",
        attempt: 1n,
        receiptRef: null,
        status: "executing",
      });
    } finally {
      release.resolve();
      await pending;
    }
    expect(await pending).toEqual(confirmed(s));
    expect(await state(s)).toEqual(confirmedRows);
  });
});
