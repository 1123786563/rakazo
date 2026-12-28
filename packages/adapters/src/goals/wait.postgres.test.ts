import { createHash, randomUUID } from "node:crypto";
import type { GoalJobPayload } from "@rakazo/adapter-kit";
import { goalJobKey } from "@rakazo/adapter-kit";
import { goalActionRequestDigest } from "@rakazo/core/node/goal-action-key";
import { deferred } from "@rakazo/core/test-async";
import type { Prisma } from "@rakazo/db";
import {
  asSystem,
  createDb,
  createGoalDb,
  createThreadEvents,
  runAsSystem,
  runAsTenant,
} from "@rakazo/db";
import { unwrapJobPayload } from "@rakazo/logging";
import { Pool } from "pg";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import type { RunContext } from "../runs/assembly/run-context.js";
import { gateToolCall } from "../runs/tools/run-tool-gate.js";
import type { ToolRequest } from "../runs/tools/run-tool-request.js";
import { pauseGoalForDecision } from "../runs/turn/run-turn-pause.js";
import { GraphileJobPublisher } from "../runs/wakeups/wakeup.js";
import { createGoalBackups } from "./backup.js";
import { createGoalRecovery } from "./recover.js";
import type { FrozenDecision, WaitClaim, WaitOutcome } from "./wait.js";
import {
  createDecisionWait,
  InvalidWaitError,
  WaitConflictError,
  WaitDeadlinePassedError,
  WaitLeaseLostError,
  WaitStaleError,
} from "./wait.js";

const databaseUrl = process.env.DATABASE_URL;
const describePostgres = process.env.VERIFY_DATABASE && databaseUrl ? describe : describe.skip;

const START = new Date("2026-01-15T09:00:00.000Z");
const EXPIRES = new Date("2099-01-15T12:00:00.000Z");
const ORDINARY_DUE = new Date("2026-01-15T09:05:30.000Z");
const GENERATION = 3n;
const GENERATION_TEXT = "3";
const BATCH_ID = "b1";

type BackupRow = {
  key: string;
  identifier: string;
  queueName: string | null;
  payload: GoalJobPayload;
  runAt: Date;
  attempts: number;
  lastError: string | null;
};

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

type WaitOptions = {
  claim?: Partial<WaitClaim>;
  frozen?: Partial<FrozenDecision>;
  insert?: boolean;
  card?: { seq?: number; threadId?: string; runId?: string | null };
};

const liveLease = () => new Date(Date.now() + 60_000);

describePostgres("freezing a goal wait on its decision card (PostgreSQL)", () => {
  const suffix = randomUUID();
  const organization = `wait-org-${suffix}`;
  const space = `wait-space-${suffix}`;
  const ownerUserId = `wait-owner-${suffix}`;
  const runtime = createDb(databaseUrl!);
  const readerDb = createDb(databaseUrl!);
  const system = asSystem(runtime.prisma);
  const reader = asSystem(readerDb.prisma);
  const jobPool = new Pool({ connectionString: databaseUrl, max: 4 });
  const jobReader = new Pool({ connectionString: databaseUrl, max: 2 });
  const publisher = new GraphileJobPublisher(jobPool);
  const ordinaryBackups = createGoalBackups(publisher, () => START);
  const createdKeys = new Set<string>();
  const createdUsers = new Set<string>();
  let botId = "";

  const wait = createDecisionWait(publisher);
  const cardBlocks: Prisma.InputJsonValue = [
    { kind: "ask", text: "Approve the transfer?", status: "pending" },
  ];
  const runSelect = {
    id: true,
    status: true,
    leaseOwner: true,
    leaseFence: true,
    leaseExpiresAt: true,
    wakeAt: true,
  } as const;
  const cardColumns = {
    id: true,
    threadId: true,
    role: true,
    botId: true,
    runId: true,
    blocks: true,
  } as const;

  /** The database clock, as a plain reader connection sees it. */
  const dbNow = async (): Promise<Date> =>
    new Date(
      (await jobReader.query<{ now: Date }>("select clock_timestamp() as now")).rows[0]!.now,
    );

  const backupKeyOf = (runId: string) =>
    goalJobKey({ stage: "attempt", workId: runId, generation: GENERATION_TEXT }).key;

  const cardIdOf = (name: string) => `wait-card-${name}-${suffix}`;

  const frozenOf = (
    waitMessageId: string,
    overrides: Partial<FrozenDecision> = {},
  ): FrozenDecision => ({
    actionId: "a1",
    waitMessageId,
    previewDigest: "h1",
    intentRef: "preview-a1",
    grantEpoch: 7n,
    connectionVersion: 2n,
    expiresAt: EXPIRES,
    ...overrides,
  });

  /** Seeds the ordinary attempt backup at START + 330s and the old failure a worker left. */
  const seedOrdinaryBackup = async (runId: string): Promise<string> => {
    const key = backupKeyOf(runId);
    createdKeys.add(key);
    await system.$transaction((tx) =>
      ordinaryBackups.coverIn(tx, "attempt", runId, GENERATION_TEXT, 300, 30),
    );
    await jobReader.query(
      "update graphile_worker._private_jobs set attempts = 2, last_error = 'earlier failure' where key = $1",
      [key],
    );
    return key;
  };

  /** One scenario: its own member, private chat, connection, source, goal, open batch, run and attempt. */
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
    await seedOrdinaryBackup(runId);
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

  /** Another run in the same member chat, for claims and cards that name the wrong run. */
  const addOtherRun = async (scene: Scene, name: string): Promise<string> => {
    const id = `wait-run-other-${name}-${suffix}`;
    await system.run.create({
      data: {
        id,
        spaceId: space,
        botId: scene.botId,
        threadId: scene.threadId,
        taskId: scene.taskId,
        userId: scene.userId,
        status: "running",
        trigger: "user",
        leaseOwner: "w2",
        leaseFence: 1,
        leaseExpiresAt: liveLease(),
      },
    });
    return id;
  };

  const insertCard = (
    tx: Prisma.TransactionClient,
    scene: Scene,
    cardId: string,
    card: { seq?: number; threadId?: string; runId?: string | null } = {},
  ) =>
    tx.message.create({
      data: {
        id: cardId,
        threadId: card.threadId ?? scene.threadId,
        seq: card.seq ?? 1,
        role: "bot",
        blocks: cardBlocks,
        botId: scene.botId,
        runId: card.runId === undefined ? scene.runId : card.runId,
      },
    });

  const waitInTransaction = (
    decider: ReturnType<typeof createDecisionWait>,
    scene: Scene,
    cardId: string,
    options: WaitOptions = {},
  ): Promise<WaitOutcome> =>
    system.$transaction(async (tx) => {
      if (options.insert !== false) await insertCard(tx, scene, cardId, options.card ?? {});
      return decider.waitForDecisionIn(
        tx,
        { ...scene.claim, ...options.claim },
        frozenOf(cardId, options.frozen),
      );
    });

  const caughtError = async (call: Promise<unknown>): Promise<unknown> => {
    try {
      await call;
    } catch (error) {
      return error;
    }
    throw new Error("expected the wait to be refused");
  };

  const expectRefusal = async (
    call: Promise<unknown>,
    type: new () => Error,
    kind: string,
    code: string,
    label = "",
  ): Promise<Error> => {
    try {
      const error = await caughtError(call);
      expect(error).toBeInstanceOf(type);
      expect(error).toHaveProperty("kind", kind);
      expect(error).toHaveProperty("code", code);
      return error as Error;
    } catch (failure) {
      throw new Error(`${label || type.name}: ${(failure as Error).message}`, { cause: failure });
    }
  };

  // Every read-back below goes through the second pool; job rows through a plain pg reader.
  const readCard = (cardId: string) =>
    reader.message.findUnique({ where: { id: cardId }, select: cardColumns });
  const readActions = (goalId: string) =>
    reader.goalAction.findMany({ where: { goalId }, orderBy: { actionId: "asc" } });
  const readCheckpoints = (goalId: string) =>
    reader.goalCheckpoint.findMany({ where: { goalId }, orderBy: { version: "asc" } });
  const readGoal = (goalId: string) =>
    reader.goal.findUniqueOrThrow({
      where: { id: goalId },
      select: { checkpointVersion: true, generation: true },
    });
  const readRun = (runId: string) =>
    reader.run.findUniqueOrThrow({ where: { id: runId }, select: runSelect });
  const readAttempt = (attemptId: string) =>
    reader.attempt.findUniqueOrThrow({
      where: { id: attemptId },
      select: { id: true, runId: true, fence: true, status: true, finishedAt: true },
    });
  const readBatch = (goalId: string) =>
    reader.goalBatch.findUniqueOrThrow({
      where: { goalId_batchId: { goalId, batchId: BATCH_ID } },
    });

  const rowsByKey = async (backupKey: string): Promise<BackupRow[]> => {
    const result = await jobReader.query<{
      key: string;
      identifier: string;
      queue_name: string | null;
      payload: unknown;
      run_at: Date;
      attempts: number;
      last_error: string | null;
    }>(
      `select j.key, t.identifier, q.queue_name, j.payload, j.run_at, j.attempts, j.last_error
       from graphile_worker._private_jobs j
       join graphile_worker._private_tasks t on t.id = j.task_id
       left join graphile_worker._private_job_queues q on q.id = j.job_queue_id
       where j.key = $1 order by j.id`,
      [backupKey],
    );
    return result.rows.map((row) => ({
      key: row.key,
      identifier: row.identifier,
      queueName: row.queue_name,
      payload: unwrapJobPayload(row.payload).payload as GoalJobPayload,
      runAt: new Date(row.run_at),
      attempts: row.attempts,
      lastError: row.last_error,
    }));
  };

  const countJobs = async (identifier: string, workId?: string): Promise<number> => {
    const result = await jobReader.query<{ n: string }>(
      `select count(*)::text as n
       from graphile_worker._private_jobs j
       join graphile_worker._private_tasks t on t.id = j.task_id
       where t.identifier = $1
         and ($2::text is null
           or coalesce(j.payload->>'workId', j.payload->'payload'->>'workId') = $2::text)`,
      [identifier, workId ?? null],
    );
    return Number(result.rows[0]!.n);
  };

  const expectCommittedWait = async (scene: Scene, cardId: string, frozen: FrozenDecision) => {
    expect(await readCard(cardId)).toEqual({
      id: cardId,
      threadId: scene.threadId,
      role: "bot",
      botId: scene.botId,
      runId: scene.runId,
      blocks: cardBlocks,
    });
    expect(await readActions(scene.goalId)).toEqual([
      {
        goalId: scene.goalId,
        actionId: frozen.actionId,
        batchId: BATCH_ID,
        effectId: null,
        requestHash: frozen.previewDigest,
        intentRef: frozen.intentRef,
        grantEpoch: frozen.grantEpoch,
        connectionVersion: frozen.connectionVersion,
        expiresAt: frozen.expiresAt,
        waitMessageId: cardId,
        state: "pending",
        attempt: 0n,
        receiptRef: null,
      },
    ]);
    const checkpoints = await readCheckpoints(scene.goalId);
    expect(checkpoints).toEqual([
      {
        goalId: scene.goalId,
        version: 1n,
        generation: GENERATION,
        batchId: BATCH_ID,
        stepKey: `wait:${frozen.actionId}`,
        schemaVersion: 1,
        progress: { artifactRef: cardId, digest: frozen.previewDigest },
        createdAt: expect.any(Date),
      },
    ]);
    expect(Object.keys(checkpoints[0]!.progress as Record<string, unknown>).sort()).toEqual([
      "artifactRef",
      "digest",
    ]);
    expect(await readGoal(scene.goalId)).toEqual({
      checkpointVersion: 1n,
      generation: GENERATION,
    });
    expect(await readBatch(scene.goalId)).toEqual({
      goalId: scene.goalId,
      batchId: BATCH_ID,
      runId: scene.runId,
      generation: GENERATION,
      state: "open",
    });
    expect(await readRun(scene.runId)).toEqual({
      id: scene.runId,
      status: "waiting_input",
      leaseOwner: null,
      leaseFence: 4,
      leaseExpiresAt: null,
      wakeAt: null,
    });
    expect(await readAttempt(scene.attemptId)).toEqual({
      id: scene.attemptId,
      runId: scene.runId,
      fence: 4,
      status: "waiting_input",
      finishedAt: expect.any(Date),
    });
    const key = backupKeyOf(scene.runId);
    expect(await rowsByKey(key)).toEqual([
      {
        key,
        identifier: "goal.recover",
        queueName: null,
        payload: { version: 1, stage: "attempt", workId: scene.runId, generation: GENERATION_TEXT },
        runAt: frozen.expiresAt,
        attempts: 0,
        lastError: null,
      },
    ]);
    expect(await countJobs("goal.recover", scene.runId)).toBe(1);
  };

  /** The run, attempt, batch and ordinary backup still read as the fixture left them. */
  const expectSceneRowsUnchanged = async (scene: Scene) => {
    expect(await readRun(scene.runId)).toEqual({
      id: scene.runId,
      status: scene.runStatus,
      leaseOwner: scene.runLeaseOwner,
      leaseFence: scene.runLeaseFence,
      leaseExpiresAt: scene.leaseExpiresAt,
      wakeAt: null,
    });
    expect(await readAttempt(scene.attemptId)).toEqual({
      id: scene.attemptId,
      runId: scene.runId,
      fence: 4,
      status: scene.attemptStatus,
      finishedAt: null,
    });
    expect(await readBatch(scene.goalId)).toEqual({
      goalId: scene.goalId,
      batchId: BATCH_ID,
      runId: scene.batch.runId,
      generation: scene.batch.generation,
      state: scene.batch.state,
    });
    const key = backupKeyOf(scene.runId);
    expect(await rowsByKey(key)).toEqual([
      {
        key,
        identifier: "goal.recover",
        queueName: null,
        payload: { version: 1, stage: "attempt", workId: scene.runId, generation: GENERATION_TEXT },
        runAt: ORDINARY_DUE,
        attempts: 2,
        lastError: "earlier failure",
      },
    ]);
    expect(await countJobs("goal.recover", scene.runId)).toBe(1);
  };

  /** A refused wait wrote nothing: no card, action or checkpoint, and every row as awaited. */
  const expectNoWaitResidue = async (scene: Scene, cardId: string) => {
    expect(await readCard(cardId)).toBeNull();
    expect(await readActions(scene.goalId)).toEqual([]);
    expect(await readCheckpoints(scene.goalId)).toEqual([]);
    expect(await readGoal(scene.goalId)).toEqual({
      checkpointVersion: 0n,
      generation: scene.goalGeneration,
    });
    await expectSceneRowsUnchanged(scene);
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

  afterEach(async () => {
    const mine = [...createdKeys];
    createdKeys.clear();
    for (const key of mine) await publisher.cancel(key);
  });

  afterAll(async () => {
    try {
      await system.goal.deleteMany({ where: { spaceId: space } });
      await system.organization.deleteMany({ where: { id: organization } });
      await system.user.deleteMany({ where: { id: { in: [...createdUsers] } } });
    } finally {
      await publisher.close();
      await jobReader.end();
      await jobPool.end();
      await readerDb.prisma.$disconnect();
      await readerDb.pool.end();
      await runtime.prisma.$disconnect();
      await runtime.pool.end();
    }
  });

  async function prepareTargetPause(name: string) {
    const scene = await addScene(name);
    await system.goal.update({ where: { id: scene.goalId }, data: { phase: "ready" } });
    const run = await system.run.update({
      where: { id: scene.runId },
      data: { trigger: "goal" },
    });
    const source = await system.goalSource.findFirstOrThrow({ where: { goalId: scene.goalId } });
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
    const artifact = await system.artifact.create({
      data: {
        spaceId: space,
        userId: scene.userId,
        groupId: group.id,
        name: "brief",
        mimeType: "text/plain",
        size: bytes.length,
        hash: createHash("sha256").update(bytes).digest("hex"),
        storageKey: "synthetic/brief",
      },
    });
    const decision = {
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
        inputs: ["brief@1"],
        connectionBindings: [{ sourceId: source.sourceId, bindingRef: source.bindingRef }],
        recipient: group.id,
        attachment: "brief@1",
        devices: [],
        quoteMicros: 10,
      },
    };
    return { scene, decision, bytes, run };
  }

  it("publishes the waiting phase and protects the earlier goal deadline", async () => {
    const { scene, decision, run } = await prepareTargetPause("owner-read");
    const { goalId, runId } = scene;
    const endsAt = new Date(Date.now() + 30_000);
    const { revision } = await system.goal.update({ where: { id: goalId }, data: { endsAt } });
    const card = await pauseGoalForDecision(
      { prisma: system, jobs: publisher },
      scene.claim,
      decision,
    );
    const { goals } = createGoalDb(runtime.prisma);
    const visible = await goals.get(
      { userId: run.userId, spaceId: space },
      { goalId, knownRevision: revision },
    );
    expect(visible).toMatchObject({
      unchanged: false,
      snapshot: {
        phase: "waiting_input",
        waiting: [
          { kind: "approval", runId, messageId: card.messageId, actionId: decision.actionId },
        ],
      },
    });
    expect((await rowsByKey(backupKeyOf(runId))).map((row) => row.runAt)).toEqual([endsAt]);
  });

  it("protects the tool gate’s frozen effect, card and deadline from a legacy approval", async () => {
    const { scene, decision, bytes, run } = await prepareTargetPause("target-entry");
    await system.goal.update({ where: { id: scene.goalId }, data: { phase: "running" } });
    const attempt = await system.attempt.findUniqueOrThrow({
      where: { id: scene.claim.attemptId },
    });
    const args = { group_id: decision.request.recipient, message: decision.request.message };
    const executionId = "goal-proposal";
    const request: ToolRequest = {
      name: "post_to_group",
      args,
      effectRequest: args,
      executionId,
      connectorCall: { tool: "post_to_group", args, executionId },
      replayEffectToolName: "post_to_group",
      goalApproval: true,
      heldForApproval: true,
      resolvedTool: undefined,
      catalogRemapped: false,
      nextApprovedTool: undefined,
      approvedEffectKey: undefined,
      fleetSummary: undefined,
      settingsChange: false,
      ignoresAllowRules: false,
      purchase: undefined,
      cardUse: undefined,
      loginUse: undefined,
    };
    const ctx = {
      deps: {
        prisma: system,
        events: createThreadEvents(system),
        jobs: publisher,
        artifacts: { getBounded: async () => bytes },
        runLease: { runId: run.id, owner: scene.claim.holder, fence: scene.claim.leaseFence },
      },
      run,
      runId: run.id,
      workerId: scene.claim.holder,
      fence: scene.claim.leaseFence,
      attempt,
      bot: await system.bot.findUniqueOrThrow({ where: { id: scene.botId } }),
      thread: { id: run.threadId },
      context: { signal: new AbortController().signal },
      privateMemberUserId: scene.userId,
      secrets: [],
      source: { ownerStartedRun: true },
      computer: { checkpoint: { flush: async () => {} } },
      settleRunningHelpers: async () => {},
      tools: { connector: new Map(), connectedPlugins: [] },
      state: {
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
      artifactId: decision.request.artifactId,
      artifactVersion: decision.request.artifactVersion,
      contentDigest: decision.request.contentDigest,
      expiresAt: decision.request.expiresAt,
      currency: decision.request.currency,
      inputs: decision.request.inputs,
      connectionBindings: decision.request.connectionBindings,
    };
    const gate = await gateToolCall(ctx, request, undefined, {
      ...binding,
      wait: async (frozen) => {
        const result = await pauseGoalForDecision(
          { prisma: system, jobs: publisher },
          scene.claim,
          frozen,
        );
        expect(result.outcome).toBe("waiting_input");
      },
    });
    expect(gate).toHaveProperty("result");
    expect(gate).not.toHaveProperty("call");
    const recovery = createGoalRecovery({ prisma: runtime.prisma, jobs: publisher });
    expect(await recovery.recover("attempt", scene.runId, GENERATION_TEXT, await dbNow())).toBe(
      "rearm",
    );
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
    expect(action.requestHash).toBe(goalActionRequestDigest(effect.request as Prisma.JsonObject));
    expect(action.intentRef).toBe(`ap1:${action.requestHash}`);
    const deadline = await rowsByKey(backupKeyOf(scene.runId));
    expect(deadline.map(({ runAt }) => runAt)).toEqual([new Date(decision.request.expiresAt)]);
    expect(card.blocks).toEqual([expect.objectContaining({ approvalEffectId: effect.id })]);
    expect(checkpoint.progress).toMatchObject({
      artifactRef: card.id,
      digest: action.intentRef,
      inputs: ["brief@1"],
      producerCallId: binding.producerCallId,
    });
    expect(await reader.message.count({ where: { thread: { groupId: binding.groupId } } })).toBe(0);
    const pendingRun = await readRun(scene.runId);
    expect(pendingRun).toMatchObject({
      status: "waiting_input",
      leaseOwner: null,
      leaseExpiresAt: null,
    });

    const publish = vi.fn(async () => {});
    const events = createThreadEvents(runtime.prisma, {
      describe: vi.fn(),
      subscribe: vi.fn(),
      close: vi.fn(),
      publish,
    });
    await expect(
      runAsTenant({ spaceId: space, userId: scene.userId }, () =>
        events.answerRunInput({
          spaceId: space,
          threadId: scene.threadId,
          runId: scene.runId,
          messageId: card.id,
          answeredByUserId: scene.userId,
          answer: "allow",
        }),
      ),
    ).rejects.toMatchObject({ kind: "CONFLICT", code: "goal_card_answer" });
    expect(await reader.externalEffect.findUnique({ where: { id: effect.id } })).toEqual(effect);
    expect(await reader.goalAction.findFirst({ where: { goalId: scene.goalId } })).toEqual(action);
    expect(await reader.message.findUnique({ where: { id: card.id } })).toEqual(card);
    expect(await readRun(scene.runId)).toEqual(pendingRun);
    expect(await rowsByKey(backupKeyOf(scene.runId))).toEqual(deadline);
    expect(publish).not.toHaveBeenCalled();
  });

  it("rolls the target effect and its card back when deadline protection fails", async () => {
    const { scene, decision } = await prepareTargetPause("target-rollback");
    const jobs = {
      enqueueIn: async () => {
        throw new Error("deadline protection failed");
      },
      cancelIn: publisher.cancelIn,
    };
    await expect(
      pauseGoalForDecision({ prisma: system, jobs }, scene.claim, decision),
    ).rejects.toThrow("deadline protection failed");
    expect(await reader.externalEffect.count({ where: { runId: scene.runId } })).toBe(0);
    expect(await reader.message.count({ where: { runId: scene.runId } })).toBe(0);
    expect(await reader.goalAction.count({ where: { goalId: scene.goalId } })).toBe(0);
    expect(await reader.event.count({ where: { runId: scene.runId } })).toBe(0);
    expect(await reader.run.findUnique({ where: { id: scene.runId } })).toMatchObject({
      status: "running",
      leaseOwner: scene.claim.holder,
    });
  });

  it("refuses a shifted connection or stale fence without recording a target effect", async () => {
    const { scene, decision } = await prepareTargetPause("target-refusals");
    const deps = { prisma: system, jobs: publisher };
    await expect(
      pauseGoalForDecision(deps, { ...scene.claim, leaseFence: 3 }, decision),
    ).rejects.toBeInstanceOf(WaitLeaseLostError);
    await expect(
      pauseGoalForDecision(deps, scene.claim, { ...decision, connectionVersion: 2n }),
    ).rejects.toBeInstanceOf(WaitStaleError);
    await expect(
      pauseGoalForDecision(deps, scene.claim, {
        ...decision,
        request: { ...decision.request, contentDigest: "b".repeat(64) },
      }),
    ).rejects.toBeInstanceOf(WaitStaleError);
    expect(await reader.externalEffect.count({ where: { runId: scene.runId } })).toBe(0);
    expect(await reader.message.count({ where: { runId: scene.runId } })).toBe(0);
  });

  it.each(["UTC", "America/Los_Angeles", "Asia/Shanghai"])(
    "judges the wait lease against the same instant in PostgreSQL %s",
    async (zone) => {
      const url = new URL(databaseUrl!);
      url.searchParams.set("options", `-c TimeZone=${zone}`);
      const db = createDb(url.href);
      try {
        const prisma = asSystem(db.prisma);
        const [session] = await prisma.$queryRaw<Array<{ zone: string }>>`
          SELECT current_setting('TimeZone') AS zone
        `;
        expect(session?.zone).toBe(zone);
        const { scene, decision } = await prepareTargetPause(
          `lease-clock-${zone.split("/").at(-1)}`,
        );
        const key = backupKeyOf(scene.runId);
        const snapshot = () =>
          Promise.all([
            readRun(scene.runId),
            readAttempt(scene.claim.attemptId),
            readGoal(scene.goalId),
            readBatch(scene.goalId),
            readActions(scene.goalId),
            readCheckpoints(scene.goalId),
            reader.message.count({ where: { runId: scene.runId } }),
            reader.externalEffect.count({ where: { runId: scene.runId } }),
            reader.event.count({ where: { runId: scene.runId } }),
            rowsByKey(key),
          ]);
        const now = await dbNow();
        await system.run.update({
          where: { id: scene.runId },
          data: { leaseExpiresAt: new Date(now.getTime() - 60_000) },
        });
        const before = await snapshot();
        await expect(
          pauseGoalForDecision({ prisma, jobs: publisher }, scene.claim, decision),
        ).rejects.toBeInstanceOf(WaitLeaseLostError);
        expect(await snapshot()).toEqual(before);

        await system.run.update({
          where: { id: scene.runId },
          data: { leaseExpiresAt: new Date(now.getTime() + 60_000) },
        });
        await pauseGoalForDecision({ prisma, jobs: publisher }, scene.claim, decision);
        expect(await readRun(scene.runId)).toMatchObject({
          status: "waiting_input",
          leaseOwner: null,
          leaseExpiresAt: null,
        });
        expect(await readActions(scene.goalId)).toHaveLength(1);
        expect(await readCheckpoints(scene.goalId)).toHaveLength(1);
        expect((await rowsByKey(key)).map(({ runAt }) => runAt)).toEqual([
          new Date(decision.request.expiresAt),
        ]);
      } finally {
        await db.prisma.$disconnect();
        await db.pool.end();
      }
    },
  );

  it("refuses stopped and expired goals even when the run still holds its lease", async () => {
    const { scene, decision } = await prepareTargetPause("target-ended");
    const deps = { prisma: system, jobs: publisher };
    await system.goal.update({ where: { id: scene.goalId }, data: { phase: "stopped" } });
    await expect(pauseGoalForDecision(deps, scene.claim, decision)).rejects.toBeInstanceOf(
      WaitStaleError,
    );
    await system.goal.update({
      where: { id: scene.goalId },
      data: { phase: "ready", endsAt: new Date(0) },
    });
    await expect(pauseGoalForDecision(deps, scene.claim, decision)).rejects.toBeInstanceOf(
      WaitDeadlinePassedError,
    );
    expect(await reader.externalEffect.count({ where: { runId: scene.runId } })).toBe(0);
    expect(await reader.message.count({ where: { runId: scene.runId } })).toBe(0);
    expect(await reader.goalAction.count({ where: { goalId: scene.goalId } })).toBe(0);
  });

  it("refuses an attachment omitted from inputs, missing from the batch, or at another version", async () => {
    const { scene, decision } = await prepareTargetPause("target-batch-input");
    const deps = { prisma: system, jobs: publisher };
    for (const [request, error] of [
      [{ ...decision.request, inputs: ["brief@2"] }, InvalidWaitError],
      [{ ...decision.request, inputs: ["brief@1", "brief@2"] }, WaitStaleError],
      [
        {
          ...decision.request,
          artifact: "brief@2",
          attachment: "brief@2",
          artifactVersion: 2,
          inputs: ["brief@2"],
        },
        WaitStaleError,
      ],
    ] as const) {
      await expect(
        pauseGoalForDecision(deps, scene.claim, {
          ...decision,
          request: { ...request, inputs: [...request.inputs] },
        }),
      ).rejects.toBeInstanceOf(error);
    }
    expect(await reader.externalEffect.count({ where: { runId: scene.runId } })).toBe(0);
    expect(await reader.message.count({ where: { runId: scene.runId } })).toBe(0);
    await expectSceneRowsUnchanged(scene);
  });

  it("1. lands the pending decision: one card, one action, one waiting checkpoint, one deadline backup and no ordinary lease", async () => {
    const scene = await addScene("land");
    const cardId = cardIdOf("land");
    const frozen = frozenOf(cardId);

    const outcome: WaitOutcome = await waitInTransaction(wait, scene, cardId);
    expect(outcome).toBe("waiting_input");

    await expectCommittedWait(scene, cardId, frozen);
    // The wait writes no ordinary event intake, timer, journal or run event.
    expect(await reader.goalInbox.count({ where: { goalId: scene.goalId } })).toBe(0);
    expect(await reader.goalTimer.count({ where: { goalId: scene.goalId } })).toBe(0);
    expect(await reader.goalJournal.count({ where: { goalId: scene.goalId } })).toBe(0);
    expect(await reader.event.count({ where: { runId: scene.runId } })).toBe(0);
  });

  it("2. attaches no new ordinary event to the waiting batch: e3 stays ready and unbound", async () => {
    const scene = await addScene("new-event");
    const cardId = cardIdOf("new-event");
    await waitInTransaction(wait, scene, cardId);

    // The wait itself wrote no inbox row.
    expect(await reader.goalInbox.findMany({ where: { goalId: scene.goalId } })).toEqual([]);

    // A new ordinary event arrives on an independent connection and transaction.
    await reader.goalInbox.create({
      data: {
        goalId: scene.goalId,
        seq: 1n,
        sourceId: "feed",
        epoch: 1n,
        generation: GENERATION,
        eventKey: "e3",
        kind: "change",
        payloadHash: "h3",
        state: "ready",
        batchId: null,
      },
    });

    expect(await reader.goalInbox.findMany({ where: { goalId: scene.goalId } })).toEqual([
      {
        goalId: scene.goalId,
        seq: 1n,
        sourceId: "feed",
        epoch: 1n,
        generation: GENERATION,
        eventKey: "e3",
        kind: "change",
        inputRef: null,
        payloadHash: "h3",
        sourceVersion: null,
        receivedAt: expect.any(Date),
        state: "ready",
        batchId: null,
      },
    ]);
    expect(await readBatch(scene.goalId)).toEqual({
      goalId: scene.goalId,
      batchId: BATCH_ID,
      runId: scene.runId,
      generation: GENERATION,
      state: "open",
    });
  });

  it("3. keeps the card, action, checkpoint, lease release and deadline backup invisible until the caller commits", async () => {
    const scene = await addScene("uncommitted");
    const cardId = cardIdOf("uncommitted");
    const frozen = frozenOf(cardId);
    const atGate = deferred<WaitOutcome>();
    const leaveGate = deferred<void>();
    const committing = system.$transaction(
      async (tx) => {
        await insertCard(tx, scene, cardId);
        let outcome: WaitOutcome;
        try {
          outcome = await wait.waitForDecisionIn(tx, scene.claim, frozen);
        } catch (error) {
          atGate.reject(error);
          throw error;
        }
        atGate.resolve(outcome);
        await leaveGate.promise;
        return outcome;
      },
      { timeout: 15_000 },
    );
    committing.catch(() => undefined);

    let outcome: WaitOutcome;
    try {
      outcome = await atGate.promise;
    } catch (error) {
      await committing.catch(() => undefined);
      throw error;
    }
    expect(outcome).toBe("waiting_input");

    try {
      // While the caller's transaction stays open, the second pool sees nothing of it.
      await vi.waitFor(
        async () => {
          expect(await readCard(cardId)).toBeNull();
          expect(await readActions(scene.goalId)).toEqual([]);
          expect(await readCheckpoints(scene.goalId)).toEqual([]);
          expect(await readGoal(scene.goalId)).toEqual({
            checkpointVersion: 0n,
            generation: GENERATION,
          });
          expect(await readRun(scene.runId)).toEqual({
            id: scene.runId,
            status: "running",
            leaseOwner: "w1",
            leaseFence: 4,
            leaseExpiresAt: scene.leaseExpiresAt,
            wakeAt: null,
          });
          expect(await readAttempt(scene.attemptId)).toEqual({
            id: scene.attemptId,
            runId: scene.runId,
            fence: 4,
            status: "running",
            finishedAt: null,
          });
          await expectSceneRowsUnchanged(scene);
        },
        { timeout: 2_000, interval: 50 },
      );
      leaveGate.resolve();
      expect(await committing).toBe("waiting_input");
    } finally {
      leaveGate.resolve();
      await committing.catch(() => undefined);
    }

    // Once committed, everything lands at once.
    await expectCommittedWait(scene, cardId, frozen);
  });

  it("4. leaves zero residue when the caller rolls back after the wait returned", async () => {
    const scene = await addScene("rollback");
    const cardId = cardIdOf("rollback");
    const rolledBack = system.$transaction(async (tx) => {
      await insertCard(tx, scene, cardId);
      const outcome: WaitOutcome = await wait.waitForDecisionIn(tx, scene.claim, frozenOf(cardId));
      expect(outcome).toBe("waiting_input");
      throw new Error("caller rolled back");
    });
    await expect(rolledBack).rejects.toThrow("caller rolled back");
    await expectNoWaitResidue(scene, cardId);
  });

  it("5. rolls the whole transaction back, card included, when the deadline protection cannot be enqueued", async () => {
    const scene = await addScene("protection-fault");
    const cardId = cardIdOf("protection-fault");
    const failing = createDecisionWait({
      enqueueIn: async () => {
        throw new Error("deadline protection failed");
      },
      cancelIn: publisher.cancelIn,
    });

    await expect(waitInTransaction(failing, scene, cardId)).rejects.toThrow(
      "deadline protection failed",
    );
    // No visible card may stay behind without its deadline protection.
    await expectNoWaitResidue(scene, cardId);
  });

  it("6. never approves or continues the run on its own once clients disconnect and the deadline passes", async () => {
    const scene = await addScene("disconnect");
    const cardId = cardIdOf("disconnect");
    // A deadline soon enough to be reached while the test runs, and still ahead when the wait
    // commits.
    const deadline = new Date((await dbNow()).getTime() + 4_000);
    const frozen = frozenOf(cardId, { expiresAt: deadline });
    const outcome: WaitOutcome = await waitInTransaction(wait, scene, cardId, { frozen });
    expect(outcome).toBe("waiting_input");

    // A client reads the pending action, then its connection goes away.
    const client = createDb(databaseUrl!);
    try {
      const clientSystem = asSystem(client.prisma);
      expect(
        await clientSystem.goalAction.findFirst({
          where: { goalId: scene.goalId },
          select: { state: true, receiptRef: true, effectId: true },
        }),
      ).toEqual({ state: "pending", receiptRef: null, effectId: null });
    } finally {
      await client.prisma.$disconnect();
      await client.pool.end();
    }

    // A brand-new connection then reads the same waiting state, before and after the deadline.
    const fresh = createDb(databaseUrl!);
    const freshSystem = asSystem(fresh.prisma);
    try {
      const expectStillWaiting = async () => {
        expect(
          await freshSystem.goalAction.findMany({
            where: { goalId: scene.goalId },
            orderBy: { actionId: "asc" },
          }),
        ).toEqual([
          {
            goalId: scene.goalId,
            actionId: "a1",
            batchId: BATCH_ID,
            effectId: null,
            requestHash: "h1",
            intentRef: "preview-a1",
            grantEpoch: 7n,
            connectionVersion: 2n,
            expiresAt: deadline,
            waitMessageId: cardId,
            state: "pending",
            attempt: 0n,
            receiptRef: null,
          },
        ]);
        expect(
          await freshSystem.run.findUniqueOrThrow({
            where: { id: scene.runId },
            select: runSelect,
          }),
        ).toEqual({
          id: scene.runId,
          status: "waiting_input",
          leaseOwner: null,
          leaseFence: 4,
          leaseExpiresAt: null,
          wakeAt: null,
        });
        const attempts = await freshSystem.attempt.findMany({
          where: { runId: scene.runId },
          select: { status: true },
        });
        expect(attempts).toEqual([{ status: "waiting_input" }]);
        expect(await countJobs("run.continue")).toBe(0);
        const key = backupKeyOf(scene.runId);
        expect(await rowsByKey(key)).toEqual([
          {
            key,
            identifier: "goal.recover",
            queueName: null,
            payload: {
              version: 1,
              stage: "attempt",
              workId: scene.runId,
              generation: GENERATION_TEXT,
            },
            runAt: deadline,
            attempts: 0,
            lastError: null,
          },
        ]);
        expect(await countJobs("goal.recover", scene.runId)).toBe(1);
      };

      await expectStillWaiting();
      // Time passes: once the deadline is behind the database clock, with no worker and no
      // client, nothing happens by itself.
      await jobReader.query(
        `SELECT pg_sleep(greatest(0, extract(epoch FROM ($1::timestamptz - clock_timestamp())) + 0.05))`,
        [deadline],
      );
      expect((await dbNow()).getTime()).toBeGreaterThan(deadline.getTime());
      await expectStillWaiting();
    } finally {
      await fresh.prisma.$disconnect();
      await fresh.pool.end();
    }
  });

  it("7a. refuses a claim whose lease fence is not the run's current fence, with zero residue", async () => {
    const scene = await addScene("stale-fence");
    const cardId = cardIdOf("stale-fence");
    await expectRefusal(
      waitInTransaction(wait, scene, cardId, { claim: { leaseFence: 3 } }),
      WaitLeaseLostError,
      "CONFLICT",
      "lease_lost",
      "7a lease fence",
    );
    await expectNoWaitResidue(scene, cardId);
  });

  it("7b. refuses a claim whose run lease has expired by the database clock or is absent, with zero residue", async () => {
    const expiredLease = new Date(Date.now() - 60_000);
    const scene = await addScene("expired-lease", {
      run: { leaseExpiresAt: expiredLease },
    });
    const cardId = cardIdOf("expired-lease");
    await expectRefusal(
      waitInTransaction(wait, scene, cardId),
      WaitLeaseLostError,
      "CONFLICT",
      "lease_lost",
      "7b expired lease",
    );
    await expectNoWaitResidue(scene, cardId);

    // A run without a lease is held by nobody.
    const unleased = await addScene("no-lease", { run: { leaseExpiresAt: null } });
    const unleasedCard = cardIdOf("no-lease");
    await expectRefusal(
      waitInTransaction(wait, unleased, unleasedCard),
      WaitLeaseLostError,
      "CONFLICT",
      "lease_lost",
      "7b no lease",
    );
    await expectNoWaitResidue(unleased, unleasedCard);
  });

  it("7c. refuses a wait on a closed batch, a shifted generation or another run's batch, with zero residue", async () => {
    const closed = await addScene("closed-batch", { batch: { state: "closed" } });
    const closedCard = cardIdOf("closed-batch");
    await expectRefusal(
      waitInTransaction(wait, closed, closedCard),
      WaitStaleError,
      "CONFLICT",
      "stale",
      "7c closed batch",
    );
    await expectNoWaitResidue(closed, closedCard);

    const shifted = await addScene("shifted-batch", { batch: { generation: 4n } });
    const shiftedCard = cardIdOf("shifted-batch");
    await expectRefusal(
      waitInTransaction(wait, shifted, shiftedCard),
      WaitStaleError,
      "CONFLICT",
      "stale",
      "7c generation",
    );
    await expectNoWaitResidue(shifted, shiftedCard);

    const elsewhere = await addScene("other-batch-run");
    const otherRunId = await addOtherRun(elsewhere, "other-batch-run");
    const elsewhereCard = cardIdOf("other-batch-run");
    await expectRefusal(
      waitInTransaction(wait, elsewhere, elsewhereCard, { claim: { runId: otherRunId } }),
      WaitStaleError,
      "CONFLICT",
      "stale",
      "7c batch run",
    );
    await expectNoWaitResidue(elsewhere, elsewhereCard);
  });

  it("7d. judges the deadline on the database clock, whatever the process clock says", async () => {
    // A deadline the database clock has passed still lies ahead of a process clock that lags.
    const passed = await addScene("deadline-passed");
    const passedCard = cardIdOf("deadline-passed");
    const passedDeadline = new Date((await dbNow()).getTime() - 60_000);
    vi.useFakeTimers({ toFake: ["Date"], now: new Date(Date.now() - 24 * 60 * 60_000) });
    try {
      expect(passedDeadline.getTime()).toBeGreaterThan(Date.now());
      await expectRefusal(
        waitInTransaction(wait, passed, passedCard, { frozen: { expiresAt: passedDeadline } }),
        WaitDeadlinePassedError,
        "CONFLICT",
        "expired",
        "7d deadline passed by the database clock",
      );
    } finally {
      vi.useRealTimers();
    }
    await expectNoWaitResidue(passed, passedCard);

    // A deadline the database clock still has ahead is kept although the process clock runs fast.
    const ahead = await addScene("deadline-ahead");
    const aheadCard = cardIdOf("deadline-ahead");
    const aheadDeadline = new Date((await dbNow()).getTime() + 3_600_000);
    const frozen = frozenOf(aheadCard, { expiresAt: aheadDeadline });
    vi.useFakeTimers({ toFake: ["Date"], now: new Date(Date.now() + 24 * 60 * 60_000) });
    try {
      expect(aheadDeadline.getTime()).toBeLessThan(Date.now());
      await expect(waitInTransaction(wait, ahead, aheadCard, { frozen })).resolves.toBe(
        "waiting_input",
      );
    } finally {
      vi.useRealTimers();
    }
    await expectCommittedWait(ahead, aheadCard, frozen);
  });

  it("7e. refuses a card that is missing, another run's or another chat's, with zero residue", async () => {
    const missing = await addScene("missing-card");
    const missingCard = cardIdOf("missing-card");
    await expectRefusal(
      waitInTransaction(wait, missing, missingCard, { insert: false }),
      InvalidWaitError,
      "BAD_REQUEST",
      "invalid_wait",
      "7e missing card",
    );
    await expectNoWaitResidue(missing, missingCard);

    const foreignRunScene = await addScene("foreign-run-card");
    const foreignRunId = await addOtherRun(foreignRunScene, "foreign-run-card");
    const foreignRunCard = cardIdOf("foreign-run-card");
    await expectRefusal(
      waitInTransaction(wait, foreignRunScene, foreignRunCard, {
        card: { runId: foreignRunId },
      }),
      InvalidWaitError,
      "BAD_REQUEST",
      "invalid_wait",
      "7e another run's card",
    );
    await expectNoWaitResidue(foreignRunScene, foreignRunCard);

    const home = await addScene("other-thread-home");
    const away = await addScene("other-thread-away");
    const awayCard = cardIdOf("other-thread-away");
    await expectRefusal(
      waitInTransaction(wait, home, awayCard, { card: { threadId: away.threadId } }),
      InvalidWaitError,
      "BAD_REQUEST",
      "invalid_wait",
      "7e another chat's card",
    );
    await expectNoWaitResidue(home, awayCard);
  });

  it("8a. refuses an action id already recorded for the goal, with zero residue", async () => {
    const scene = await addScene("conflict-action");
    const earlierCard = cardIdOf("conflict-action-earlier");
    await system.$transaction(async (tx) => {
      await insertCard(tx, scene, earlierCard, { seq: 1 });
      await tx.goalAction.create({
        data: {
          goalId: scene.goalId,
          actionId: "a1",
          batchId: BATCH_ID,
          requestHash: "h-earlier",
          intentRef: "preview-earlier",
          grantEpoch: 1n,
          connectionVersion: 1n,
          expiresAt: EXPIRES,
          waitMessageId: earlierCard,
          state: "pending",
        },
      });
    });

    const cardId = cardIdOf("conflict-action");
    await expectRefusal(
      waitInTransaction(wait, scene, cardId, { card: { seq: 2 } }),
      WaitConflictError,
      "CONFLICT",
      "idempotency_conflict",
      "8a existing action",
    );
    expect(await readCard(cardId)).toBeNull();
    expect(await readActions(scene.goalId)).toEqual([
      {
        goalId: scene.goalId,
        actionId: "a1",
        batchId: BATCH_ID,
        effectId: null,
        requestHash: "h-earlier",
        intentRef: "preview-earlier",
        grantEpoch: 1n,
        connectionVersion: 1n,
        expiresAt: EXPIRES,
        waitMessageId: earlierCard,
        state: "pending",
        attempt: 0n,
        receiptRef: null,
      },
    ]);
    expect(await readCheckpoints(scene.goalId)).toEqual([]);
    expect(await readGoal(scene.goalId)).toEqual({
      checkpointVersion: 0n,
      generation: GENERATION,
    });
    await expectSceneRowsUnchanged(scene);
  });

  it("8b. refuses a card already bound to another action, with zero residue", async () => {
    const scene = await addScene("conflict-card");
    const cardId = cardIdOf("conflict-card");
    await system.$transaction(async (tx) => {
      await insertCard(tx, scene, cardId, { seq: 1 });
      await tx.goalAction.create({
        data: {
          goalId: scene.goalId,
          actionId: "a0",
          batchId: BATCH_ID,
          requestHash: "h0",
          intentRef: "preview-a0",
          grantEpoch: 1n,
          connectionVersion: 1n,
          expiresAt: EXPIRES,
          waitMessageId: cardId,
          state: "pending",
        },
      });
    });

    await expectRefusal(
      waitInTransaction(wait, scene, cardId, { insert: false }),
      WaitConflictError,
      "CONFLICT",
      "idempotency_conflict",
      "8b occupied card",
    );
    expect(await readCard(cardId)).toEqual({
      id: cardId,
      threadId: scene.threadId,
      role: "bot",
      botId: scene.botId,
      runId: scene.runId,
      blocks: cardBlocks,
    });
    expect(await readActions(scene.goalId)).toEqual([
      {
        goalId: scene.goalId,
        actionId: "a0",
        batchId: BATCH_ID,
        effectId: null,
        requestHash: "h0",
        intentRef: "preview-a0",
        grantEpoch: 1n,
        connectionVersion: 1n,
        expiresAt: EXPIRES,
        waitMessageId: cardId,
        state: "pending",
        attempt: 0n,
        receiptRef: null,
      },
    ]);
    expect(await readCheckpoints(scene.goalId)).toEqual([]);
    expect(await readGoal(scene.goalId)).toEqual({
      checkpointVersion: 0n,
      generation: GENERATION,
    });
    await expectSceneRowsUnchanged(scene);
  });

  it("8c. refuses a waiting step already recorded for the action, with zero residue", async () => {
    const scene = await addScene("conflict-checkpoint");
    const cardId = cardIdOf("conflict-checkpoint");
    await system.$transaction(async (tx) => {
      await tx.goalCheckpoint.create({
        data: {
          goalId: scene.goalId,
          version: 1n,
          generation: GENERATION,
          batchId: BATCH_ID,
          stepKey: "wait:a1",
          progress: { artifactRef: "earlier-card", digest: "h-earlier" },
        },
      });
      await tx.goal.update({ where: { id: scene.goalId }, data: { checkpointVersion: 1n } });
    });

    await expectRefusal(
      waitInTransaction(wait, scene, cardId),
      WaitConflictError,
      "CONFLICT",
      "idempotency_conflict",
      "8c existing step",
    );
    expect(await readCard(cardId)).toBeNull();
    expect(await readActions(scene.goalId)).toEqual([]);
    expect(await readCheckpoints(scene.goalId)).toEqual([
      {
        goalId: scene.goalId,
        version: 1n,
        generation: GENERATION,
        batchId: BATCH_ID,
        stepKey: "wait:a1",
        schemaVersion: 1,
        progress: { artifactRef: "earlier-card", digest: "h-earlier" },
        createdAt: expect.any(Date),
      },
    ]);
    expect(await readGoal(scene.goalId)).toEqual({
      checkpointVersion: 1n,
      generation: GENERATION,
    });
    await expectSceneRowsUnchanged(scene);
  });

  it("1b. keeps the deadline protection due at the deadline to the millisecond", async () => {
    const scene = await addScene("exact-deadline");
    // The deadline less the database clock is turned into seconds and back before it becomes the
    // protection's due time. Over a stretch of such spans each lands on its deadline exactly; a
    // rolled-back wait leaves the scene to be waited on again.
    class RollBack extends Error {}
    const spans: number[] = [];
    let lastCard = "";
    for (let offset = 60_001; offset <= 60_045; offset += 1) {
      const cardId = cardIdOf(`exact-${offset}`);
      lastCard = cardId;
      await expect(
        system.$transaction(
          async (tx) => {
            const [clock] = await tx.$queryRaw<Array<{ now: Date }>>`
              SELECT clock_timestamp() AS "now"
            `;
            const expiresAt = new Date(clock!.now.getTime() + offset);
            await insertCard(tx, scene, cardId, { seq: offset });
            await expect(
              wait.waitForDecisionIn(tx, scene.claim, frozenOf(cardId, { expiresAt })),
            ).resolves.toBe("waiting_input");
            const attempt = await tx.attempt.findUniqueOrThrow({
              where: { id: scene.attemptId },
              select: { finishedAt: true },
            });
            const [job] = await tx.$queryRaw<Array<{ runAt: Date }>>`
              SELECT "run_at" AS "runAt" FROM graphile_worker._private_jobs
              WHERE "key" = ${backupKeyOf(scene.runId)}
            `;
            spans.push(expiresAt.getTime() - attempt.finishedAt!.getTime());
            expect(new Date(job!.runAt).getTime()).toBe(expiresAt.getTime());
            throw new RollBack();
          },
          { timeout: 15_000 },
        ),
      ).rejects.toBeInstanceOf(RollBack);
    }
    // Forty-five deadlines a millisecond apart were each hit exactly.
    expect(spans).toHaveLength(45);
    await expectNoWaitResidue(scene, lastCard);
  });

  it("1c. advances the checkpoint from where the goal stands, clears a scheduled wake and stamps the database clock", async () => {
    const scene = await addScene("standing");
    const cardId = cardIdOf("standing");
    await system.$transaction(async (tx) => {
      await tx.goal.update({ where: { id: scene.goalId }, data: { checkpointVersion: 5n } });
      await tx.run.update({
        where: { id: scene.runId },
        data: { wakeAt: new Date(Date.now() + 60_000) },
      });
    });
    const before = await dbNow();
    await expect(waitInTransaction(wait, scene, cardId)).resolves.toBe("waiting_input");
    const after = await dbNow();

    expect(await readGoal(scene.goalId)).toEqual({
      checkpointVersion: 6n,
      generation: GENERATION,
    });
    const checkpoints = await readCheckpoints(scene.goalId);
    expect(checkpoints.map((checkpoint) => [checkpoint.version, checkpoint.stepKey])).toEqual([
      [6n, "wait:a1"],
    ]);
    expect(await readRun(scene.runId)).toEqual({
      id: scene.runId,
      status: "waiting_input",
      leaseOwner: null,
      leaseFence: 4,
      leaseExpiresAt: null,
      wakeAt: null,
    });
    const attempt = await readAttempt(scene.attemptId);
    expect(attempt).toEqual({
      id: scene.attemptId,
      runId: scene.runId,
      fence: 4,
      status: "waiting_input",
      finishedAt: expect.any(Date),
    });
    // The attempt ended by the database clock, between the two readings around the wait.
    expect(attempt.finishedAt!.getTime()).toBeGreaterThanOrEqual(before.getTime());
    expect(attempt.finishedAt!.getTime()).toBeLessThanOrEqual(after.getTime());
    expect((await rowsByKey(backupKeyOf(scene.runId))).map((row) => row.runAt)).toEqual([EXPIRES]);
  });

  it("7f. refuses a deadline crossed while it waited for the goal's lock, with zero residue", async () => {
    const scene = await addScene("deadline-in-wait");
    const cardId = cardIdOf("deadline-in-wait");
    const locked = deferred<{ holder: number; expiresAt: Date }>();
    const release = deferred<void>();
    // Another transaction holds the goal row past the wait's deadline.
    const holding = system.$transaction(
      async (tx) => {
        await tx.$queryRaw`SELECT "id" FROM "goals" WHERE "id" = ${scene.goalId} FOR UPDATE`;
        const [row] = await tx.$queryRaw<Array<{ holder: number; expiresAt: Date }>>`
          SELECT pg_backend_pid() AS "holder",
                 clock_timestamp() + interval '1500 milliseconds' AS "expiresAt"
        `;
        locked.resolve(row!);
        await release.promise;
      },
      { timeout: 15_000 },
    );
    holding.catch(() => undefined);

    let waiting: Promise<WaitOutcome> | undefined;
    try {
      const { holder, expiresAt } = await locked.promise;
      // The clock runs: the wait enters before the deadline and reaches the goal's lock after it.
      const decider = createDecisionWait(publisher);
      waiting = waitInTransaction(decider, scene, cardId, { frozen: { expiresAt } });
      waiting.catch(() => undefined);
      const blocked = async () =>
        jobReader
          .query<{ count: string }>(
            `SELECT count(*)::text AS count FROM pg_stat_activity
             WHERE wait_event_type = 'Lock' AND $1 = ANY(pg_blocking_pids(pid))`,
            [holder],
          )
          .then((rows) => Number(rows.rows[0]!.count));
      await vi.waitFor(async () => expect(await blocked()).toBeGreaterThan(0), {
        timeout: 5_000,
        interval: 50,
      });
      expect(await readCard(cardId)).toBeNull();
      await jobReader.query(
        `SELECT pg_sleep(greatest(0, extract(epoch FROM ($1::timestamptz - clock_timestamp())) + 0.05))`,
        [expiresAt],
      );
      expect(await readCard(cardId)).toBeNull();
      release.resolve();
      await holding;
      await expectRefusal(
        waiting,
        WaitDeadlinePassedError,
        "CONFLICT",
        "expired",
        "7f deadline crossed in the wait",
      );
      await expectNoWaitResidue(scene, cardId);
    } finally {
      release.resolve();
      await holding.catch(() => undefined);
      await waiting?.catch(() => undefined);
    }
  });

  it("7g. judges the run's fence and the attempt's fence each on its own, with zero residue", async () => {
    // The run moved on to fence 5 while the claim and its attempt still say 4.
    const movedRun = await addScene("moved-run-fence", { run: { leaseFence: 5 } });
    const movedRunCard = cardIdOf("moved-run-fence");
    await expectRefusal(
      waitInTransaction(wait, movedRun, movedRunCard),
      WaitLeaseLostError,
      "CONFLICT",
      "lease_lost",
      "7g run fence",
    );
    await expectNoWaitResidue(movedRun, movedRunCard);

    // The attempt is behind at fence 3 while the run and the claim say 4.
    const behindAttempt = await addScene("behind-attempt-fence");
    const behindCard = cardIdOf("behind-attempt-fence");
    await system.attempt.update({
      where: { id: behindAttempt.attemptId },
      data: { fence: 3 },
    });
    await expectRefusal(
      waitInTransaction(wait, behindAttempt, behindCard),
      WaitLeaseLostError,
      "CONFLICT",
      "lease_lost",
      "7g attempt fence",
    );
    // The fixture moved the attempt to fence 3, so the residue check reads every row itself.
    expect(await readCard(behindCard)).toBeNull();
    expect(await readActions(behindAttempt.goalId)).toEqual([]);
    expect(await readCheckpoints(behindAttempt.goalId)).toEqual([]);
    expect(await readGoal(behindAttempt.goalId)).toEqual({
      checkpointVersion: 0n,
      generation: GENERATION,
    });
    expect(await readRun(behindAttempt.runId)).toEqual({
      id: behindAttempt.runId,
      status: "running",
      leaseOwner: "w1",
      leaseFence: 4,
      leaseExpiresAt: behindAttempt.leaseExpiresAt,
      wakeAt: null,
    });
    expect(await readAttempt(behindAttempt.attemptId)).toEqual({
      id: behindAttempt.attemptId,
      runId: behindAttempt.runId,
      fence: 3,
      status: "running",
      finishedAt: null,
    });
    expect(await rowsByKey(backupKeyOf(behindAttempt.runId))).toEqual([
      {
        key: backupKeyOf(behindAttempt.runId),
        identifier: "goal.recover",
        queueName: null,
        payload: {
          version: 1,
          stage: "attempt",
          workId: behindAttempt.runId,
          generation: GENERATION_TEXT,
        },
        runAt: ORDINARY_DUE,
        attempts: 2,
        lastError: "earlier failure",
      },
    ]);
  });

  it("7h. refuses with lease_lost when the lease runs out while the wait waits for its attempt's lock", async () => {
    const leaseEnd = new Date((await dbNow()).getTime() + 2_500);
    const scene = await addScene("lease-in-wait", { run: { leaseExpiresAt: leaseEnd } });
    const cardId = cardIdOf("lease-in-wait");
    const holder = await runAsSystem("hold an attempt row while a wait waits for it", () =>
      runtime.pool.connect(),
    );
    let waiting: Promise<WaitOutcome> | undefined;
    try {
      await holder.query("BEGIN");
      await holder.query(`SELECT "id" FROM "attempts" WHERE "id" = $1 FOR UPDATE`, [
        scene.attemptId,
      ]);
      const holderPid = (await holder.query<{ pid: number }>("SELECT pg_backend_pid() AS pid"))
        .rows[0]!.pid;
      const blocked = async () =>
        jobReader
          .query<{ count: string }>(
            `SELECT count(*)::text AS count FROM pg_stat_activity
             WHERE wait_event_type = 'Lock' AND $1 = ANY(pg_blocking_pids(pid))`,
            [holderPid],
          )
          .then((rows) => Number(rows.rows[0]!.count));
      waiting = waitInTransaction(wait, scene, cardId);
      waiting.catch(() => undefined);
      await vi.waitFor(async () => expect(await blocked()).toBeGreaterThan(0), {
        timeout: 5_000,
        interval: 25,
      });
      expect(await readCard(cardId)).toBeNull();
      // The lease runs out by the database clock while the wait is still blocked on the row.
      await jobReader.query(
        `SELECT pg_sleep(greatest(0, extract(epoch FROM ($1::timestamptz - clock_timestamp())) + 0.05))`,
        [leaseEnd],
      );
      await holder.query("COMMIT");
      await expectRefusal(
        waiting,
        WaitLeaseLostError,
        "CONFLICT",
        "lease_lost",
        "7h lease ran out in the wait",
      );
      await expectNoWaitResidue(scene, cardId);
    } finally {
      await holder.query("ROLLBACK").catch(() => undefined);
      holder.release(true);
      await waiting?.catch(() => undefined);
    }
  });

  it("7i. answers lease_lost before expired when both have passed, with zero residue", async () => {
    const scene = await addScene("both-passed", {
      run: { leaseExpiresAt: new Date(Date.now() - 60_000) },
    });
    const cardId = cardIdOf("both-passed");
    await expectRefusal(
      waitInTransaction(wait, scene, cardId, {
        frozen: { expiresAt: new Date(Date.now() - 60_000) },
      }),
      WaitLeaseLostError,
      "CONFLICT",
      "lease_lost",
      "7i lease and deadline passed",
    );
    await expectNoWaitResidue(scene, cardId);
  });

  it("7j. answers lease_lost before it looks at the card, with zero residue", async () => {
    // A worker that lost the lease stops on that answer alone: a missing card must not turn
    // into an invalid_wait it could fix and retry. Each case differs from the claim in one
    // lease mark: the run's fence, the run's holder or the attempt's fence.
    const cases: Array<{
      name: string;
      overrides?: SceneOverrides;
      options?: WaitOptions;
      after?: (scene: Scene) => Promise<unknown>;
      runFence?: number;
      attemptFence?: number;
    }> = [
      { name: "run-fence", overrides: { run: { leaseFence: 5 } }, runFence: 5 },
      { name: "run-holder", options: { claim: { holder: "w9" } } },
      {
        name: "attempt-fence",
        after: (scene) =>
          system.attempt.update({ where: { id: scene.attemptId }, data: { fence: 3 } }),
        attemptFence: 3,
      },
    ];
    for (const c of cases) {
      const scene = await addScene(`lost-before-card-${c.name}`, c.overrides ?? {});
      await c.after?.(scene);
      const cardId = cardIdOf(`lost-before-card-${c.name}`);
      await expectRefusal(
        waitInTransaction(wait, scene, cardId, { insert: false, ...c.options }),
        WaitLeaseLostError,
        "CONFLICT",
        "lease_lost",
        `7j ${c.name} before the card`,
      );
      expect(await readCard(cardId)).toBeNull();
      expect(await readActions(scene.goalId)).toEqual([]);
      expect(await readCheckpoints(scene.goalId)).toEqual([]);
      expect(await readRun(scene.runId)).toEqual({
        id: scene.runId,
        status: "running",
        leaseOwner: "w1",
        leaseFence: c.runFence ?? 4,
        leaseExpiresAt: scene.leaseExpiresAt,
        wakeAt: null,
      });
      expect(await readAttempt(scene.attemptId)).toEqual({
        id: scene.attemptId,
        runId: scene.runId,
        fence: c.attemptFence ?? 4,
        status: "running",
        finishedAt: null,
      });
      expect(await rowsByKey(backupKeyOf(scene.runId))).toEqual([
        {
          key: backupKeyOf(scene.runId),
          identifier: "goal.recover",
          queueName: null,
          payload: {
            version: 1,
            stage: "attempt",
            workId: scene.runId,
            generation: GENERATION_TEXT,
          },
          runAt: ORDINARY_DUE,
          attempts: 2,
          lastError: "earlier failure",
        },
      ]);
    }
  });

  it("8d. refuses a second pending card for the same open batch and keeps the first", async () => {
    const scene = await addScene("second-pending");
    const first = cardIdOf("second-pending-first");
    const second = cardIdOf("second-pending-second");
    await waitInTransaction(wait, scene, first);
    // A later current attempt of the same run asks again, under a new number, card and step.
    await system.run.update({
      where: { id: scene.runId },
      data: { status: "running", leaseOwner: "w2", leaseFence: 5, leaseExpiresAt: liveLease() },
    });
    const later = await system.attempt.create({
      data: { runId: scene.runId, fence: 5, status: "running" },
      select: { id: true },
    });

    await expectRefusal(
      waitInTransaction(wait, scene, second, {
        claim: { holder: "w2", leaseFence: 5, attemptId: later.id },
        card: { seq: 2 },
        frozen: { actionId: "a2" },
      }),
      WaitConflictError,
      "CONFLICT",
      "idempotency_conflict",
      "8d second pending card",
    );
    expect(await readCard(second)).toBeNull();
    expect(
      (await readActions(scene.goalId)).map((action) => [action.actionId, action.waitMessageId]),
    ).toEqual([["a1", first]]);
    expect((await readCheckpoints(scene.goalId)).map((row) => row.stepKey)).toEqual(["wait:a1"]);
    expect((await rowsByKey(backupKeyOf(scene.runId))).map((row) => row.runAt)).toEqual([EXPIRES]);
  });

  it("9. refuses a malformed claim or frozen decision before it reads or writes anything", async () => {
    const scene = await addScene("malformed");
    const cardId = cardIdOf("malformed");
    const malformed: WaitOptions[] = [
      { claim: { holder: "w 1" } },
      { claim: { leaseFence: 0 } },
      { claim: { leaseFence: 1.5 } },
      { frozen: { actionId: "" } },
      { frozen: { intentRef: "x".repeat(513) } },
      { frozen: { grantEpoch: -1n } },
      { frozen: { connectionVersion: 2 as unknown as bigint } },
      { frozen: { expiresAt: new Date(Number.NaN) } },
    ];
    for (const options of malformed) {
      await expectRefusal(
        waitInTransaction(wait, scene, cardId, options),
        InvalidWaitError,
        "BAD_REQUEST",
        "invalid_wait",
        "9 malformed",
      );
    }
    expect(await readCard(cardId)).toBeNull();
    await expectSceneRowsUnchanged(scene);
  });
});
