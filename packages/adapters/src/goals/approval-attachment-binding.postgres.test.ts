import { createHash, randomUUID } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { asSystem, createDb, createThreadEvents, receiveIn } from "@rakazo/db";
import { Pool } from "pg";
import { afterAll, beforeAll, describe, expect, it, onTestFinished } from "vitest";
import { createApprovedEffectReplayQueue } from "../approvals/approval-effect.js";
import type { RunContext } from "../runs/assembly/run-context.js";
import { applyTool } from "../runs/tools/run-tools.js";
import { pauseGoalForDecision } from "../runs/turn/run-turn-pause.js";
import { GraphileJobPublisher } from "../runs/wakeups/wakeup.js";
import { LocalArtifactStore } from "../storage/artifacts.js";
import { normalize } from "./envelope.js";
import { createGoalToolResolver } from "./tool-service.js";
import type { WaitClaim } from "./wait.js";
import { InvalidWaitError, WaitStaleError } from "./wait.js";

const databaseUrl = process.env.DATABASE_URL;
const describePostgres = process.env.VERIFY_DATABASE && databaseUrl ? describe : describe.skip;

const GENERATION = 3n;
const BATCH_ID = "b1";

type Scene = {
  name: string;
  userId: string;
  membershipId: string;
  botId: string;
  threadId: string;
  taskId: string;
  goalId: string;
  runId: string;
  attemptId: string;
  goalGeneration: bigint;
  runStatus: string;
  runLeaseOwner: string | null;
  runLeaseFence: number;
  leaseExpiresAt: Date | null;
  attemptStatus: string;
  batch: { runId: string; generation: bigint; state: string };
  claim: WaitClaim;
};

type SceneOverrides = {
  run?: {
    status?: string;
    leaseOwner?: string | null;
    leaseFence?: number;
    leaseExpiresAt?: Date | null;
  };
  attempt?: { status?: string };
  batch?: { state?: string; generation?: bigint };
};

const liveLease = () => new Date(Date.now() + 60_000);
describePostgres("attachment input binding", () => {
  const suffix = randomUUID();
  const organization = `wait-org-${suffix}`;
  const space = `wait-space-${suffix}`;
  const ownerUserId = `wait-owner-${suffix}`;
  const runtime = createDb(databaseUrl!);
  const readerDb = createDb(databaseUrl!);
  const system = asSystem(runtime.prisma);
  const reader = asSystem(readerDb.prisma);
  const jobPool = new Pool({ connectionString: databaseUrl, max: 4 });
  const publisher = new GraphileJobPublisher(jobPool);
  const createdUsers = new Set<string>();
  let botId: string;
  const addScene = async (name: string, overrides: SceneOverrides = {}): Promise<Scene> => {
    const userId = `wait-user-${name}-${suffix}`;
    createdUsers.add(userId);
    await system.user.create({
      data: {
        id: userId,
        name: `Member ${name}`,
        email: `${userId}@example.test`,
        emailVerified: false,
      },
    });
    await system.member.create({
      data: {
        id: randomUUID(),
        organizationId: organization,
        userId,
        role: "member",
        createdAt: new Date(),
      },
    });
    const membershipId = randomUUID();
    await system.spaceMember.create({
      data: {
        id: membershipId,
        organizationId: organization,
        spaceId: space,
        userId,
        role: "member",
        createdAt: new Date(),
      },
    });
    const thread = await system.thread.create({
      data: { spaceId: space, userId, memberBotId: botId, memberUserId: userId },
      select: { id: true },
    });
    const task = await system.task.create({
      data: {
        spaceId: space,
        botId,
        threadId: thread.id,
        userId,
        prompt: `Approve the transfer for ${name}`,
        status: "running",
      },
      select: { id: true },
    });
    const connection = await system.connection.create({
      data: {
        spaceId: space,
        userId,
        connectorId: "mail",
        provider: "imap",
        displayName: `Inbox ${name}`,
        status: "connected",
      },
      select: { id: true },
    });
    const goalId = randomUUID();
    const goalGeneration = GENERATION;
    await system.goal.create({
      data: {
        id: goalId,
        spaceId: space,
        ownerId: userId,
        membershipId,
        botId,
        threadId: thread.id,
        creationKey: `key-${name}-${suffix}`,
        creationHash: `hash-${name}-${suffix}`,
        instructionRef: `instruction-${name}`,
        policyRef: `policy-${name}`,
        generation: goalGeneration,
        checkpointVersion: 0n,
      },
    });
    await system.goalSource.create({
      data: {
        goalId,
        sourceId: "feed",
        bindingRef: connection.id,
        mode: "append",
        epoch: 1n,
        enabled: true,
      },
    });
    const runId = `wait-run-${name}-${suffix}`;
    const leaseExpiresAt =
      overrides.run?.leaseExpiresAt === undefined ? liveLease() : overrides.run.leaseExpiresAt;
    await system.run.create({
      data: {
        id: runId,
        spaceId: space,
        botId,
        threadId: thread.id,
        taskId: task.id,
        userId,
        status: overrides.run?.status ?? "running",
        trigger: "user",
        leaseOwner: overrides.run?.leaseOwner === undefined ? "w1" : overrides.run.leaseOwner,
        leaseFence: overrides.run?.leaseFence ?? 4,
        leaseExpiresAt,
      },
    });
    const attempt = await system.attempt.create({
      data: { runId, fence: 4, status: overrides.attempt?.status ?? "running" },
      select: { id: true },
    });
    const batch = {
      runId,
      generation: overrides.batch?.generation ?? GENERATION,
      state: overrides.batch?.state ?? "open",
    };
    await system.goalBatch.create({
      data: { goalId, batchId: BATCH_ID, runId, generation: batch.generation, state: batch.state },
    });
    return {
      name,
      userId,
      membershipId,
      botId,
      threadId: thread.id,
      taskId: task.id,
      goalId,
      runId,
      attemptId: attempt.id,
      goalGeneration,
      runStatus: overrides.run?.status ?? "running",
      runLeaseOwner: overrides.run?.leaseOwner === undefined ? "w1" : overrides.run.leaseOwner,
      runLeaseFence: overrides.run?.leaseFence ?? 4,
      leaseExpiresAt,
      attemptStatus: overrides.attempt?.status ?? "running",
      batch,
      claim: {
        goalId,
        batchId: BATCH_ID,
        runId,
        attemptId: attempt.id,
        holder: "w1",
        leaseFence: 4,
      },
    };
  };

  beforeAll(async () => {
    createdUsers.add(ownerUserId);
    await system.organization.create({
      data: { id: organization, name: "Decision waits", slug: organization, createdAt: new Date() },
    });
    await system.space.create({
      data: { id: space, organizationId: organization, name: "Waits" },
    });
    await system.user.create({
      data: {
        id: ownerUserId,
        name: "Owner",
        email: `${ownerUserId}@example.test`,
        emailVerified: false,
      },
    });
    await system.member.create({
      data: {
        id: randomUUID(),
        organizationId: organization,
        userId: ownerUserId,
        role: "owner",
        createdAt: new Date(),
      },
    });
    await system.spaceMember.create({
      data: {
        id: randomUUID(),
        organizationId: organization,
        spaceId: space,
        userId: ownerUserId,
        role: "owner",
        createdAt: new Date(),
      },
    });
    botId = (
      await system.bot.create({
        data: { spaceId: space, userId: ownerUserId, name: "Planner", color: "blue" },
        select: { id: true },
      })
    ).id;
  });

  afterAll(async () => {
    try {
      await system.goal.deleteMany({ where: { spaceId: space } });
      await system.organization.deleteMany({ where: { id: organization } });
      await system.user.deleteMany({ where: { id: { in: [...createdUsers] } } });
    } finally {
      await publisher.close();
      await jobPool.end();
      await readerDb.prisma.$disconnect();
      await readerDb.pool.end();
      await runtime.prisma.$disconnect();
      await runtime.pool.end();
    }
  });

  async function prepareTargetPause(
    name: string,
    evidence?: {
      dir: string;
      input: "normalized" | "trusted" | "other-content" | "other-run" | "bad-digest";
    },
  ) {
    const scene = await addScene(name);
    await system.goal.update({ where: { id: scene.goalId }, data: { phase: "ready" } });
    const run = await system.run.update({
      where: { id: scene.runId },
      data: { trigger: "goal" },
    });
    const source = await system.goalSource.findFirstOrThrow({ where: { goalId: scene.goalId } });
    if (!evidence) {
      await system.goalInbox.create({
        data: {
          goalId: scene.goalId,
          seq: 1n,
          sourceId: source.sourceId,
          epoch: 1n,
          generation: GENERATION,
          eventKey: "input",
          kind: "change",
          payloadHash: "hash",
          inputRef: "brief@1",
          state: "attached",
          batchId: BATCH_ID,
        },
      });
    }
    const group = await system.chatGroup.create({
      data: {
        spaceId: space,
        userId: scene.userId,
        name: "Team",
        members: { create: { botId: scene.botId } },
      },
    });
    await system.thread.create({
      data: { spaceId: space, userId: scene.userId, groupId: group.id },
    });
    const bytes = Buffer.from("synthetic brief");
    const context = {
      operationId: scene.runId,
      traceId: scene.runId,
      spaceId: space,
      userId: scene.userId,
      signal: new AbortController().signal,
    };
    const store = evidence && new LocalArtifactStore(evidence.dir);
    const blob =
      store && (await store.put({ bytes, mimeType: "text/plain", name: "brief" }, context));
    const artifact = await system.artifact.create({
      data: {
        spaceId: space,
        userId: scene.userId,
        groupId: group.id,
        name: "brief",
        mimeType: "text/plain",
        size: bytes.length,
        hash: createHash("sha256").update(bytes).digest("hex"),
        storageKey: blob?.id ?? "synthetic/brief",
        runId: evidence && evidence.input !== "other-run" ? scene.runId : undefined,
        botId: evidence ? scene.botId : undefined,
      },
    });
    let frozenInput = "brief@1";
    if (evidence) {
      if (!store || !blob) throw new Error("Missing durable artifact");
      expect(Buffer.from(await store.getBounded(blob.id, context, bytes.length))).toEqual(bytes);
      const binding = { goalId: scene.goalId, sourceId: source.sourceId, epoch: "1" };
      const envelope = normalize(
        { ...binding, verified: true, mode: "append" },
        {
          id: "input",
          body:
            evidence.input === "other-content" ? "distinct original bytes" : bytes.toString("utf8"),
        },
      );
      // Only this explicit controlled producer may bind its persisted artifact to a received event.
      const payloadRef =
        evidence.input === "trusted" ? `${artifact.name}@${artifact.version}` : envelope.payloadRef;
      frozenInput = payloadRef!;
      const seq = await system.$transaction(async (tx) => {
        const receipt = await receiveIn(tx, binding, {
          ...envelope,
          payloadRef,
          payloadHash: evidence.input === "bad-digest" ? "0".repeat(64) : envelope.payloadHash,
        });
        if (receipt.code !== "accepted") throw new Error("Input not received");
        // Reuse the existing held C24 fixture instead of starting another run.
        await tx.goalInbox.update({
          where: { goalId_seq: { goalId: scene.goalId, seq: receipt.seq } },
          data: { state: "attached", batchId: BATCH_ID },
        });
        return receipt.seq;
      });
      expect(
        await reader.goalInbox.findUnique({
          where: { goalId_seq: { goalId: scene.goalId, seq } },
          select: { inputRef: true },
        }),
      ).toEqual({ inputRef: payloadRef });
    }
    const decision = {
      ...(frozenInput === "brief@1"
        ? {}
        : {
            attachmentEvidence: {
              inputRef: frozenInput,
              runId: scene.runId,
              attemptId: scene.attemptId,
              fence: scene.claim.leaseFence,
            },
          }),
      actionId: "approve-transfer",
      producerCallId: "offline-producer",
      kind: "post_to_group" as const,
      grantEpoch: 1n,
      connectionVersion: 1n,
      request: {
        destination: { id: group.id, label: group.name },
        artifact: "brief@1",
        artifactId: artifact.id,
        artifactFamilyId: artifact.id,
        artifactVersion: artifact.version,
        contentDigest: artifact.hash,
        message: "A synthetic update",
        amountMicros: "10",
        currency: "USD",
        reversible: false,
        expiresAt: new Date(Date.now() + 60_000).toISOString().replace(/\.\d{3}Z$/, "Z"),
        inputs: [frozenInput],
        connectionBindings: [{ sourceId: source.sourceId, bindingRef: source.bindingRef }],
        recipient: group.id,
        attachment: "brief@1",
        devices: [],
        quoteMicros: 10,
      },
    };
    return { scene, decision, store, run, context };
  }

  it("persists the frozen effect, real card and wait through the X0199 gate", async () => {
    const dir = await mkdtemp(join(tmpdir(), "goal-gate-binding-"));
    onTestFinished(() => rm(dir, { recursive: true, force: true }));
    const { scene, decision, store, run, context } = await prepareTargetPause("target-entry", {
      dir,
      input: "normalized",
    });
    await system.goal.update({ where: { id: scene.goalId }, data: { phase: "running" } });
    const attempt = await system.attempt.findUniqueOrThrow({
      where: { id: scene.claim.attemptId },
    });
    const args = { group_id: decision.request.recipient, message: decision.request.message };
    const executionId = "goal-proposal";
    const ctx = {
      deps: {
        prisma: system,
        events: createThreadEvents(system),
        jobs: publisher,
        artifacts: store,
        runLease: { runId: run.id, owner: scene.claim.holder, fence: scene.claim.leaseFence },
      },
      run,
      runId: run.id,
      workerId: scene.claim.holder,
      fence: scene.claim.leaseFence,
      attempt,
      bot: await system.bot.findUniqueOrThrow({ where: { id: scene.botId } }),
      thread: { id: run.threadId },
      context,
      privateMemberUserId: scene.userId,
      secrets: [],
      source: { ownerStartedRun: true },
      computer: { checkpoint: { flush: async () => {} } },
      settleRunningHelpers: async () => {},
      tools: {
        connector: new Map(),
        connectedPlugins: [],
        disabled: new Set(),
        approvedReplays: createApprovedEffectReplayQueue([]),
        offered: [],
        builtins: [{ name: "post_to_group" }],
      },
      state: {
        reply: {},
        approval: {},
        effects: {
          consumedIds: new Set(),
          counts: new Map(),
          occurrences: [],
          freshChat: true,
          pendingTurnCheckpoints: new Map(),
        },
      },
      trust: {
        loadApprovalRules: async () => [],
        loadAutoReviewPreference: async () => ({ enabled: false, skipApprovals: false }),
      },
    } as unknown as RunContext;
    const binding = {
      ...decision,
      goalId: scene.goalId,
      runId: scene.runId,
      attemptId: scene.claim.attemptId,
      fence: scene.claim.leaseFence,
      groupId: decision.request.recipient,
      message: decision.request.message,
      attachmentInputRef: decision.attachmentEvidence?.inputRef,
      artifactId: decision.request.artifactId,
      artifactVersion: decision.request.artifactVersion,
      contentDigest: decision.request.contentDigest,
      expiresAt: decision.request.expiresAt,
      currency: decision.request.currency,
      inputs: decision.request.inputs,
      connectionBindings: decision.request.connectionBindings,
    };
    expect(await applyTool(ctx, "post_to_group", args, "no-goal-grant")).toMatchObject({
      error: expect.any(String),
    });
    expect(await reader.goalAction.count({ where: { goalId: scene.goalId } })).toBe(0);
    ctx.deps.resolveGoalTool = createGoalToolResolver(system, publisher, {
      spaceId: space,
      async proposal(identity) {
        expect(identity).toEqual({
          goalId: scene.goalId,
          runId: scene.runId,
          attemptId: scene.attemptId,
          fence: scene.claim.leaseFence,
          name: "post_to_group",
        });
        return {
          ...binding,
          async wait(frozen) {
            const result = await pauseGoalForDecision(
              { prisma: system, jobs: publisher },
              scene.claim,
              frozen,
            );
            expect(result.outcome).toBe("waiting_input");
          },
        };
      },
      async send() {
        throw new Error("An unapproved goal cannot post");
      },
      async authorizeRecovered() {
        throw new Error("No recovery is expected");
      },
      async readCurrentPolicy() {
        return null;
      },
    });
    await applyTool(ctx, "post_to_group", args, executionId);
    const action = await reader.goalAction.findFirstOrThrow({ where: { goalId: scene.goalId } });
    const effect = await reader.externalEffect.findFirstOrThrow({ where: { runId: scene.runId } });
    const card = await reader.message.findUniqueOrThrow({ where: { id: action.waitMessageId! } });
    const checkpoint = await reader.goalCheckpoint.findFirstOrThrow({
      where: { goalId: scene.goalId },
    });
    expect(action).toMatchObject({ state: "pending", waitMessageId: card.id, effectId: effect.id });
    expect(effect).toMatchObject({
      status: "intended",
      request: {
        tool: "post_to_group",
        args,
        artifactId: binding.artifactId,
        contentDigest: binding.contentDigest,
        recipient: binding.groupId,
        quoteMicros: 0,
      },
    });
    expect(card.blocks).toEqual([expect.objectContaining({ approvalEffectId: effect.id })]);
    expect(checkpoint.progress).toMatchObject({
      artifactRef: card.id,
      digest: action.intentRef,
      inputs: decision.request.inputs,
      producerCallId: binding.producerCallId,
    });
    expect(await reader.message.count({ where: { thread: { groupId: binding.groupId } } })).toBe(0);
    expect(await reader.run.findUnique({ where: { id: scene.runId } })).toMatchObject({
      status: "waiting_input",
      leaseOwner: null,
      leaseExpiresAt: null,
    });
  });

  it.each(["trusted", "normalized", "other-content", "other-run", "bad-digest"] as const)(
    "compares C24 with a real %s source write",
    async (input) => {
      const dir = await mkdtemp(join(tmpdir(), "goal-approval-artifact-"));
      try {
        const { scene, decision } = await prepareTargetPause(`input-${input}`, { dir, input });
        const pause = () =>
          pauseGoalForDecision({ prisma: system, jobs: publisher }, scene.claim, decision);
        if (input === "trusted" || input === "normalized") {
          expect(await pause()).toMatchObject({ outcome: "waiting_input" });
        } else {
          await expect(pause()).rejects.toBeInstanceOf(
            input === "other-content" ? InvalidWaitError : WaitStaleError,
          );
        }
        const expected = input === "trusted" || input === "normalized" ? 1 : 0;
        expect(await reader.externalEffect.count({ where: { runId: scene.runId } })).toBe(expected);
        expect(await reader.message.count({ where: { runId: scene.runId } })).toBe(expected);
        expect(await reader.goalAction.count({ where: { goalId: scene.goalId } })).toBe(expected);
      } finally {
        await rm(dir, { recursive: true, force: true });
      }
    },
  );
  it.each(["missing", "other-attempt", "wrong-batch", "shifted-source", "wrong-version"] as const)(
    "refuses %s attachment evidence without writing a wait",
    async (fault) => {
      const dir = await mkdtemp(join(tmpdir(), "goal-approval-refusal-"));
      onTestFinished(() => rm(dir, { recursive: true, force: true }));
      const { scene, decision } = await prepareTargetPause(fault, { dir, input: "normalized" });
      if (fault === "missing") delete decision.attachmentEvidence;
      if (fault === "other-attempt") decision.attachmentEvidence!.attemptId = randomUUID();
      if (fault === "wrong-batch") {
        await system.goalBatch.create({
          data: { goalId: scene.goalId, batchId: "other", generation: GENERATION, state: "closed" },
        });
        await system.goalInbox.updateMany({
          where: { goalId: scene.goalId },
          data: { batchId: "other" },
        });
      }
      if (fault === "shifted-source")
        await system.goalSource.updateMany({
          where: { goalId: scene.goalId },
          data: { epoch: 2n },
        });
      if (fault === "wrong-version") decision.request.artifactVersion++;
      await expect(
        pauseGoalForDecision({ prisma: system, jobs: publisher }, scene.claim, decision),
      ).rejects.toBeInstanceOf(
        fault === "missing" || fault === "other-attempt" ? InvalidWaitError : WaitStaleError,
      );
      expect(await reader.externalEffect.count({ where: { runId: scene.runId } })).toBe(0);
      expect(await reader.message.count({ where: { runId: scene.runId } })).toBe(0);
      expect(await reader.goalAction.count({ where: { goalId: scene.goalId } })).toBe(0);
    },
  );
});
