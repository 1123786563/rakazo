import { createHash, randomUUID } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { deferred } from "@rakazo/core/test-async";
import {
  asSystem,
  createDb,
  createGoalBudgetService,
  createThreadEvents,
  lockGoalForWork,
  openBatchIn,
  provisionMessagingIdentity,
  receiveIn,
  runAsSystem,
  runAsTenant,
} from "@rakazo/db";
import { prepareQuoteSnapshotKeys, storeQuoteSnapshotIn } from "@rakazo/db/goal-quote-snapshot";
import { Pool } from "pg";
import { afterAll, beforeAll, describe, expect, it, onTestFinished, vi } from "vitest";
import { createApprovedEffectReplayQueue } from "../approvals/approval-effect.js";
import { assembleHeldApprovalTurn } from "../runs/assembly/run-assembly.js";
import type { RunContext } from "../runs/assembly/run-context.js";
import { holdRun } from "../runs/lifecycle/run-attempt.js";
import { applyTool } from "../runs/tools/run-tools.js";
import { GraphileJobPublisher } from "../runs/wakeups/wakeup.js";
import { LocalArtifactStore } from "../storage/artifacts.js";
import { normalize } from "./envelope.js";
import { bindHeldApprovalBudget, heldApprovalTurn } from "./held-approval-proposal.js";
import type { GoalModelCallBudget } from "./model-budget.js";
import { createGoalToolResolver } from "./tool-service.js";
import type { WaitClaim } from "./wait.js";

const QUOTE = { quoteMicros: "24500000", currency: "USD", quoteVersion: "7" };
const databaseUrl = process.env.DATABASE_URL;

describe.runIf(process.env.VERIFY_DATABASE === "1" && databaseUrl)(
  "held approval proposal (PostgreSQL)",
  () => {
    let writer: ReturnType<typeof createDb>;
    let observer: typeof writer;
    const spaces: string[] = [];
    const users: string[] = [];
    const addresses: string[] = [];

    beforeAll(() => {
      writer = createDb(databaseUrl!, { encryptContent: true });
      observer = createDb(databaseUrl!);
    });

    afterAll(async () => {
      try {
        const db = asSystem(writer.prisma);
        await db.usageRecord.deleteMany({ where: { spaceId: { in: spaces } } });
        await db.goal.deleteMany({ where: { spaceId: { in: spaces } } });
        await db.messagingIdentity.deleteMany({ where: { address: { in: addresses } } });
        await db.organization.deleteMany({ where: { id: { in: spaces } } });
        await db.user.deleteMany({ where: { id: { in: users } } });
      } finally {
        for (const db of [writer, observer]) {
          await db.prisma.$disconnect();
          await db.pool.end();
        }
      }
    });

    async function fixture() {
      const address = `${randomUUID()}@example.test`;
      const { spaceId, userId, botId } = await runAsSystem("fixture quote identity", () =>
        provisionMessagingIdentity(writer.prisma, { provider: "email", address }),
      );
      spaces.push(spaceId);
      users.push(userId);
      addresses.push(address);
      const db = asSystem(writer.prisma);
      const { id: membershipId } = await db.spaceMember.findFirstOrThrow({
        where: { spaceId, userId },
      });
      const thread = await db.thread.create({
        data: { spaceId, userId, memberUserId: userId, memberBotId: botId },
      });
      const goalId = randomUUID();
      await db.goal.create({
        data: {
          id: goalId,
          spaceId,
          ownerId: userId,
          botId,
          membershipId,
          threadId: thread.id,
          creationKey: goalId,
          creationHash: "synthetic",
          instructionRef: "private",
          policyRef: "read",
        },
      });
      const connection = await db.connection.create({
        data: {
          spaceId,
          userId,
          connectorId: "mail",
          provider: "imap",
          displayName: "Synthetic feed",
          status: "connected",
        },
      });
      const sourceId = "synthetic-source";
      await db.goalSource.create({
        data: { goalId, sourceId, bindingRef: connection.id, mode: "append" },
      });
      const payloadHash = "synthetic-payload";
      return {
        goalId,
        sourceId,
        membershipId,
        spaceId,
        userId,
        bindingRef: connection.id,
        payloadHash,
        eventKey: "quote-event",
        binding: { goalId, sourceId, epoch: "1" },
        envelope: {
          goalId,
          sourceId,
          sourceEpoch: "1",
          stream: { mode: "append" } as const,
          eventKey: "quote-event",
          kind: "change",
          receivedAt: new Date().toISOString(),
          payloadHash,
          payloadRef: `sha256:${payloadHash}`,
        },
      };
    }

    async function funded() {
      const target = await fixture();
      const writeKeys = await runAsSystem("prepare held quote", () =>
        prepareQuoteSnapshotKeys(writer.prisma, target.spaceId, "write"),
      );
      const opened = await runAsSystem("open held quote batch", () =>
        writer.prisma.$transaction(async (tx) => {
          await lockGoalForWork(tx, target.goalId);
          const receipt = await receiveIn(tx, target.binding, target.envelope);
          if (receipt.code !== "accepted") throw new Error("Quote was not received");
          await storeQuoteSnapshotIn(
            writeKeys,
            tx,
            { ...target, epoch: 1n, seq: receipt.seq },
            QUOTE,
          );
          return openBatchIn(tx, target.goalId, "1");
        }),
      );
      if (opened.code !== "batch") throw new Error("Quote batch did not open");
      const db = asSystem(observer.prisma);
      await db.goal.update({ where: { id: target.goalId }, data: { phase: "running" } });
      const run = await db.run.update({
        where: { id: opened.runId },
        data: {
          status: "running",
          leaseOwner: "budget-worker",
          leaseFence: 4,
          leaseExpiresAt: new Date(Date.now() + 60_000),
        },
      });
      const attempt = await db.attempt.create({
        data: { runId: run.id, fence: 4, status: "running" },
      });
      const hold = {
        ...target,
        memberId: target.membershipId,
        batchId: opened.batchId,
        runId: run.id,
        attemptId: attempt.id,
        generation: opened.generation,
        grantEpoch: 1n,
        seq: 1n,
        stepKey: JSON.stringify([target.sourceId, "1", "1"]),
        workerId: "budget-worker",
        fence: 4,
      };
      const input = {
        callId: randomUUID(),
        runId: run.id,
        goalId: target.goalId,
        userId: target.userId,
        spaceId: target.spaceId,
        payerRef: "budget-payer",
        priceVersion: "budget-price",
        upperMicros: 4n,
        provider: "fixture",
        model: "fixture",
        fundingSource: "operator" as const,
        window: {
          startsAt: new Date(Date.now() - 86_400_000),
          endsAt: new Date(Date.now() + 86_400_000),
          capMicros: 10n,
          currency: "USD",
        },
      };
      const service = createGoalBudgetService(writer.prisma);
      const meter = <T>(work: () => Promise<T>) => runAsTenant(target, work);
      const snapshot = () =>
        Promise.all([
          db.goalBudgetWindow.findMany({ where: { goalId: target.goalId } }),
          db.goalReservation.findMany({ where: { goalId: target.goalId } }),
          db.usageRecord.findMany({ where: { callId: input.callId } }),
        ]);
      return { target, run, attempt, hold, input, service, meter, snapshot, db };
    }

    it("connects a recorded call to the same held turn once, only after provider completion", async () => {
      const f = await funded();
      const { hold: q, input, run, attempt } = f;
      const hold = holdRun(
        {
          prisma: writer.prisma,
          secrets: [],
          goalModelTrial: { scope: { ...q, source: q } },
          resolveGoalTool: async () => ({
            scope: { allowed: [], requiresApproval: ["post_to_group"], disabled: [] },
          }),
          heldApprovalProposal: {
            goalId: q.goalId,
            grantEpoch: q.grantEpoch,
            actionId: "trusted",
            artifactId: "original",
          },
        } as unknown as Parameters<typeof holdRun>[0],
        {
          run,
          attempt,
          runId: run.id,
          workerId: q.workerId,
          fence: q.fence,
        } as unknown as Parameters<typeof holdRun>[1],
      );
      try {
        await f.meter(() => f.service.reserve(input, q));
        const local = heldApprovalTurn(hold, {
          payers: ["operator"],
          async gate() {
            return {
              request: {
                callId: input.callId,
                modelRef: "fixture",
                limitMicros: 10n,
                heldMicros: 4n,
                changedEvents: 1,
                idleHours: 0,
              },
              committedReservation: {
                ...input,
                committed: true,
                modelRef: "fixture",
                payer: "operator",
              },
            };
          },
          async consume() {
            throw new Error("shared consume");
          },
          record: vi.fn(),
        });
        if (!local) throw new Error("Missing binding");
        const observer = local.wrap({} as never).callObserver!;
        const request = {
          name: "post_to_group",
          runId: run.id,
          attemptId: attempt.id,
          workerId: q.workerId,
          fence: q.fence,
          args: {},
          executionId: "tool",
        };
        const id = await f.meter(async () =>
          observer.beforeCall({
            callId: input.callId,
            runId: run.id,
            provider: "fixture",
            modelId: "fixture",
            inputTokensEstimate: 1,
            maxOutputTokens: 1,
          }),
        );
        expect(await local.resolve(request)).toBeNull();
        await observer.afterCall(id, { inputTokens: 1, outputTokens: 1 });
        expect(await local.resolve({ ...request, attemptId: randomUUID() })).toBeNull();
        expect((await local.resolve(request))?.groupApproval?.producerCallId).toBe(input.callId);
        expect(await local.resolve(request)).toBeNull();
      } finally {
        hold.stopHeartbeatAfterCompletion();
      }
    });
    it("isolates two concurrent producer calls under their original RunHolds", async () => {
      const a = await funded();
      const b = await funded();
      expect(a.hold.runId).not.toBe(b.hold.runId);
      await Promise.all([
        a.meter(() => a.service.reserve(a.input, a.hold)),
        b.meter(() => b.service.reserve(b.input, b.hold)),
      ]);
      const before = await Promise.all([a.snapshot(), b.snapshot()]);
      const crossed = await Promise.allSettled([
        a.meter(() => a.service.consume(a.input, b.hold)),
        b.meter(() => b.service.consume(b.input, a.hold)),
      ]);
      for (const result of crossed) {
        expect(result.status === "rejected" || result.value === false).toBe(true);
      }
      expect(await Promise.all([a.snapshot(), b.snapshot()])).toEqual(before);

      expect(
        await Promise.all([
          a.meter(() => a.service.consume(a.input, a.hold)),
          b.meter(() => b.service.consume(b.input, b.hold)),
        ]),
      ).toEqual([true, true]);
      const committed = await Promise.all([a.snapshot(), b.snapshot()]);
      for (const [index, fixture] of [a, b].entries()) {
        expect(committed[index]?.[2]).toEqual([
          expect.objectContaining({ callId: fixture.input.callId, runId: fixture.hold.runId }),
        ]);
      }
      expect(
        await Promise.all([
          a.meter(() => a.service.consume(a.input, a.hold)),
          b.meter(() => b.service.consume(b.input, b.hold)),
        ]),
      ).toEqual([false, false]);
      expect(await Promise.all([a.snapshot(), b.snapshot()])).toEqual(committed);
    });

    function sharedBudget(record: GoalModelCallBudget["record"]): GoalModelCallBudget {
      return {
        payers: ["operator"],
        async gate() {
          return null;
        },
        async consume() {
          throw new Error("The shared budget must not consume");
        },
        record,
      };
    }

    function bind(fixture: Awaited<ReturnType<typeof funded>>, budget: GoalModelCallBudget) {
      const { hold: quote, input, run, attempt } = fixture;
      const hold = holdRun(
        {
          prisma: writer.prisma,
          secrets: [],
          heldApprovalProposal: {
            goalId: quote.goalId,
            grantEpoch: quote.grantEpoch,
            actionId: randomUUID(),
            connectionVersion: 1n,
            inputs: [],
            connectionBindings: [],
            groupId: "fixture-group",
            message: run.id,
            artifactId: randomUUID(),
            artifactVersion: 1,
            contentDigest: "fixture",
            expiresAt: new Date(Date.now() + 60_000).toISOString(),
            currency: "USD",
          },
        } as unknown as Parameters<typeof holdRun>[0],
        {
          run,
          attempt,
          runId: run.id,
          workerId: quote.workerId,
          fence: quote.fence,
        } as unknown as Parameters<typeof holdRun>[1],
      );
      const bound = bindHeldApprovalBudget(hold, quote, budget);
      if (!bound) throw new Error("Missing proposal budget");
      const permit = {
        ...input,
        kind: "permit" as const,
        modelRef: "fixture",
        payer: "operator" as const,
      };
      return { hold, bound, permit };
    }

    it("does not credit an earlier record or spend a permit on a failed record", async () => {
      const a = await funded();
      const early = deferred();
      const saving = deferred();
      const record = vi
        .fn<GoalModelCallBudget["record"]>()
        .mockReturnValueOnce(early.promise)
        .mockReturnValueOnce(saving.promise);
      const { hold, bound, permit } = bind(a, sharedBudget(record));
      try {
        await a.meter(() => a.service.reserve(a.input, a.hold));
        const stale = bound.budget.record({ ...permit, modelRef: "earlier-model" });
        expect(record).toHaveBeenCalledTimes(1);
        expect(await a.meter(() => bound.budget.consume(permit))).toBe(true);
        early.resolve();
        await stale;
        expect(bound.proposalFor(permit.callId)).toBeUndefined();

        const pending = bound.budget.record(permit);
        const duplicate = bound.budget.record(permit);
        expect(record).toHaveBeenCalledTimes(2);
        expect(bound.proposalFor(permit.callId)).toBeUndefined();
        const failure = expect(pending).rejects.toThrow("record failed");
        saving.reject(new Error("record failed"));
        await failure;
        await duplicate;
        expect(bound.proposalFor(permit.callId)).toBeUndefined();

        await bound.budget.record(permit);
        expect(record).toHaveBeenCalledTimes(3);
        expect(bound.proposalFor(permit.callId)?.producerCallId).toBe(permit.callId);
        expect(bound.proposalFor(permit.callId)).toBeUndefined();
      } finally {
        early.resolve();
        saving.resolve();
        hold.stopHeartbeatAfterCompletion();
      }
    });

    it("keeps proposals local to the RunHold that consumed and recorded the call", async () => {
      const a = await funded();
      const b = await funded();
      const records: string[] = [];
      const budget = sharedBudget((entry) => {
        records.push(entry.callId);
      });
      const originalConsume = budget.consume;
      const originalRecord = budget.record;
      const aa = bind(a, budget);
      const bb = bind(b, budget);
      try {
        await Promise.all([
          a.meter(() => a.service.reserve(a.input, a.hold)),
          b.meter(() => b.service.reserve(b.input, b.hold)),
        ]);
        expect(
          await Promise.all([
            a.meter(() => aa.bound.budget.consume(aa.permit)),
            b.meter(() => bb.bound.budget.consume(aa.permit)),
          ]),
        ).toEqual([true, false]);
        expect(aa.bound.proposalFor(aa.permit.callId)).toBeUndefined();
        for (const mismatch of [
          { goalId: randomUUID() },
          { modelRef: "different-model" },
          { priceVersion: "other-price" },
          { payer: "customer" as const },
          { payerRef: "other-payer" },
          { upperMicros: aa.permit.upperMicros + 1n },
        ]) {
          await aa.bound.budget.record({ ...aa.permit, ...mismatch });
        }
        expect(aa.bound.proposalFor(aa.permit.callId)).toBeUndefined();
        expect(records).toEqual([]);
        await Promise.all([aa.bound.budget.record(aa.permit), bb.bound.budget.record(aa.permit)]);
        expect(bb.bound.proposalFor(aa.permit.callId)).toBeUndefined();
        expect(aa.bound.proposalFor(aa.permit.callId)).toMatchObject({
          runId: a.run.id,
          attemptId: a.attempt.id,
          producerCallId: aa.permit.callId,
          fence: a.hold.fence,
          message: a.run.id,
        });
        expect(aa.bound.proposalFor(aa.permit.callId)).toBeUndefined();
        expect(await b.meter(() => bb.bound.budget.consume(bb.permit))).toBe(true);
        await bb.bound.budget.record(bb.permit);
        expect(aa.bound.proposalFor(bb.permit.callId)).toBeUndefined();
        expect(bb.bound.proposalFor(bb.permit.callId)).toMatchObject({
          runId: b.run.id,
          attemptId: b.attempt.id,
          producerCallId: bb.permit.callId,
          fence: b.hold.fence,
          message: b.run.id,
        });
        expect(records).toEqual([aa.permit.callId, aa.permit.callId, bb.permit.callId]);
        expect(budget.consume).toBe(originalConsume);
        expect(budget.record).toBe(originalRecord);
      } finally {
        aa.hold.stopHeartbeatAfterCompletion();
        bb.hold.stopHeartbeatAfterCompletion();
      }
    });
  },
);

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
  const runtime = createDb(databaseUrl!, { encryptContent: true });
  const readerDb = createDb(databaseUrl!, { encryptContent: true });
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
      await system.usageRecord.deleteMany({ where: { spaceId: space } });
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
      const keys = await runAsSystem("quote keys", () =>
        prepareQuoteSnapshotKeys(runtime.prisma, space, "write"),
      );
      const seq = await system.$transaction(async (tx) => {
        const receipt = await receiveIn(tx, binding, {
          ...envelope,
          payloadRef,
          payloadHash: evidence.input === "bad-digest" ? "0".repeat(64) : envelope.payloadHash,
        });
        if (receipt.code !== "accepted") throw new Error("Input not received");
        await storeQuoteSnapshotIn(
          keys,
          tx,
          {
            goalId: scene.goalId,
            spaceId: space,
            userId: scene.userId,
            sourceId: source.sourceId,
            epoch: 1n,
            seq: receipt.seq,
            bindingRef: source.bindingRef!,
            eventKey: envelope.eventKey,
            payloadHash: envelope.payloadHash,
          },
          { currency: "USD", quoteVersion: "7", quoteMicros: "10" },
        );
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

  it.each(["valid", "lease", "artifact", "connection"] as const)(
    "checks %s evidence at the original held approval gate",
    async (mode) => {
      const dir = await mkdtemp(join(tmpdir(), "goal-gate-binding-"));
      onTestFinished(() => rm(dir, { recursive: true, force: true }));
      const { scene, decision, store, run, context } = await prepareTargetPause(
        "target-entry-" + mode,
        {
          dir,
          input: "normalized",
        },
      );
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
          return "ask";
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
      const event = await system.goalInbox.findFirstOrThrow({ where: { goalId: scene.goalId } });
      const source = {
        seq: event.seq,
        payloadHash: event.payloadHash,
        stepKey: JSON.stringify([event.sourceId, String(event.epoch), String(event.seq)]),
      };
      const quote = {
        goalId: scene.goalId,
        batchId: BATCH_ID,
        generation: GENERATION,
        grantEpoch: 1n,
        memberId: scene.membershipId,
        spaceId: space,
        userId: scene.userId,
        runId: run.id,
        attemptId: attempt.id,
        workerId: ctx.workerId,
        fence: ctx.fence,
        ...source,
      };
      const input = {
        callId: randomUUID(),
        runId: run.id,
        goalId: scene.goalId,
        userId: scene.userId,
        spaceId: space,
        payerRef: "budget-payer",
        priceVersion: "budget-price",
        upperMicros: 4n,
        provider: "fixture",
        model: "fixture",
        fundingSource: "operator" as const,
        window: {
          startsAt: new Date(Date.now() - 86400000),
          endsAt: new Date(Date.now() + 86400000),
          capMicros: 10n,
          currency: "USD",
        },
      };
      const held = {
        ...ctx,
        lease: { valid: true },
        deps: {
          ...ctx.deps,
          prisma: runtime.prisma,
          goalModelTrial: { scope: { ...quote, source } },
          heldApprovalProposal: {
            ...binding,
            ...(mode === "artifact" ? { artifactId: randomUUID() } : {}),
            ...(mode === "connection" ? { connectionVersion: binding.connectionVersion + 1n } : {}),
          },
        },
      };
      const trial = assembleHeldApprovalTurn(held as never, {
        payers: ["operator"],
        async gate() {
          return {
            request: {
              callId: input.callId,
              modelRef: "fixture",
              limitMicros: 10n,
              heldMicros: 4n,
              changedEvents: 1,
              idleHours: 0,
            },
            committedReservation: {
              ...input,
              committed: true,
              modelRef: "fixture",
              payer: "operator",
            },
          };
        },
        async consume() {
          throw Error("shared consume");
        },
        record() {},
      });
      if (!trial) throw Error("Missing trial");
      const obs = trial.wrap({} as never).callObserver!;
      await runAsTenant(quote, async () => {
        await createGoalBudgetService(runtime.prisma).reserve(input, quote);
        const reservation = await obs.beforeCall({
          callId: input.callId,
          runId: run.id,
          provider: "fixture",
          modelId: "fixture",
          inputTokensEstimate: 1,
          maxOutputTokens: 1,
        });
        await obs.afterCall(reservation, { inputTokens: 1, outputTokens: 1 });
      });
      ctx.deps.resolveGoalTool = trial.resolve;
      if (mode !== "valid") {
        if (mode === "lease")
          await system.run.update({ where: { id: run.id }, data: { leaseExpiresAt: new Date(0) } });
        const dispatch = applyTool(ctx, "post_to_group", args, executionId);
        if (mode === "connection") await expect(dispatch).rejects.toThrow();
        else expect(await dispatch).toMatchObject({ error: expect.any(String) });
        expect(await reader.goalAction.count({ where: { goalId: scene.goalId } })).toBe(0);
        expect(await reader.externalEffect.count({ where: { runId: scene.runId } })).toBe(0);
        expect(await reader.goalCheckpoint.count({ where: { goalId: scene.goalId } })).toBe(0);
        expect(await reader.message.count({ where: { runId: scene.runId } })).toBe(0);
        expect(await reader.run.findUnique({ where: { id: run.id } })).toMatchObject({
          status: "running",
        });
        return;
      }
      const result = await applyTool(ctx, "post_to_group", args, executionId);
      if (result && typeof result === "object" && "error" in result)
        throw Error(JSON.stringify(result));
      const action = await reader.goalAction.findFirstOrThrow({ where: { goalId: scene.goalId } });
      const effect = await reader.externalEffect.findFirstOrThrow({
        where: { runId: scene.runId },
      });
      const card = await reader.message.findUniqueOrThrow({ where: { id: action.waitMessageId! } });
      const checkpoint = await reader.goalCheckpoint.findFirstOrThrow({
        where: { goalId: scene.goalId },
      });
      expect(action).toMatchObject({
        state: "pending",
        waitMessageId: card.id,
        effectId: effect.id,
      });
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
        producerCallId: input.callId,
      });
      expect(await reader.message.count({ where: { thread: { groupId: binding.groupId } } })).toBe(
        0,
      );
      expect(await reader.run.findUnique({ where: { id: scene.runId } })).toMatchObject({
        status: "waiting_input",
        leaseOwner: null,
        leaseExpiresAt: null,
      });
    },
  );
});
