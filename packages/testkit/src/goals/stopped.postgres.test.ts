import { createHash, randomUUID } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { hostname, tmpdir } from "node:os";
import { join } from "node:path";
import { goalJobKey, parseBackgroundJob } from "@rakazo/adapter-kit";
import type { GoalAnswerCommand } from "@rakazo/adapters";
import {
  BillingEmulator,
  createGoalActivation,
  createRunRuntime,
  GraphileJobPublisher,
  hashUserDeviceToken,
  InMemoryJobQueue,
  InMemoryRealtimeFanout,
  LocalArtifactStore,
  runRuntimeEnvFromProcess,
} from "@rakazo/adapters";
import { createPageIngest } from "@rakazo/adapters/goal-replay";
import { createApp } from "@rakazo/api/app";
import { APP_USAGE_TODAY } from "@rakazo/contracts";
import { goalActionKey, goalActionRequestDigest } from "@rakazo/core/node/goal-action-key";
import {
  asSystem,
  createDb,
  createGoalBudgetService,
  createGoalDb,
  createThreadEvents,
  ensureMemberThread,
  lockGoalAttemptIn,
  runAsSystem,
  runAsTenant,
} from "@rakazo/db";
import { prepareQuoteSnapshotKeys, storeQuoteSnapshotIn } from "@rakazo/db/goal-quote-snapshot";
import { unwrapJobPayload } from "@rakazo/logging";
import { describe, expect, it, onTestFinished, vi } from "vitest";
import { sessionCookieHeader } from "../index.js";

const url = process.env.DATABASE_URL;
const origin = "http://127.0.0.1:5173";
const result = {
  status: "ok",
  from: "2026-12-02T00:00:00Z",
  to: "2026-12-02T15:00:00Z",
  timeZone: "UTC",
  apps: [],
};

type Params = Parameters<typeof createRunRuntime>;
async function pending() {
  const dataDir = await mkdtemp(join(tmpdir(), "stopped-goal-"));
  const writer = createDb(url!, { encryptContent: true });
  const realtime = new InMemoryRealtimeFanout();
  const config = {
    prisma: writer.prisma,
    databaseUrl: url!,
    dataDir,
    authUrl: origin,
    webOrigin: origin,
    contentEncryption: true,
    encryptionKey: "offline-stopped-goal-fixture-key",
    signupsEnabled: "true",
    sandboxProvider: "fake",
    agentRuntime: "scripted",
    billing: new BillingEmulator({ modelCredits: false, namespace: randomUUID() }),
    wakeupDriver: "graphile",
  } as const;
  let app = await createApp(config);
  const other = createDb(url!, { encryptContent: true });
  onTestFinished(async () => {
    try {
      await app.stop();
    } finally {
      await realtime.close();
      await Promise.all([
        other.prisma.$disconnect(),
        other.pool.end(),
        writer.prisma.$disconnect(),
        writer.pool.end(),
      ]);
      await rm(dataDir, { recursive: true, force: true });
    }
  });
  const read = asSystem(other.prisma);
  const credentials = {
    email: `${randomUUID()}@example.test`,
    password: "offline-test-password-123",
  };
  const authenticate = async (signup: boolean) => {
    const response = await app.app.request(
      signup ? "/api/auth/sign-up/email" : "/api/auth/sign-in/email",
      {
        method: "POST",
        headers: { origin, "content-type": "application/json" },
        body: JSON.stringify(signup ? { ...credentials, name: "Planner" } : credentials),
      },
    );
    expect(response.status).toBe(200);
    return sessionCookieHeader(response);
  };
  const cookie = await authenticate(true);
  const { id: userId } = await read.user.findUniqueOrThrow({ where: { email: credentials.email } });
  const { id: sessionId } = await read.session.findFirstOrThrow({ where: { userId } });
  const { id: membershipId, spaceId } = await read.spaceMember.findFirstOrThrow({
    where: { userId },
  });
  const actor = { spaceId, userId };
  const request = async (route: string, input: unknown, session = cookie, target = app.app) => {
    const response = await target.request(`/rpc/${route}`, {
      method: "POST",
      headers: {
        cookie: session,
        origin,
        "content-type": "application/json",
        "x-rakazo-space-id": spaceId,
      },
      body: JSON.stringify({ json: input }),
    });
    const body = await response.json();
    return { status: response.status, body: body.json };
  };
  const rpc = async (route: string, input: unknown) => {
    const response = await request(route, input);
    expect(response.status, `${route} ${JSON.stringify(response.body)}`).toBe(200);
    return response.body;
  };
  const tenant = actor;
  const memberId = membershipId;
  const db = asSystem(writer.prisma);
  const inspect = read;
  const dir = dataDir;
  const jobs = new GraphileJobPublisher(writer.pool);
  onTestFinished(() => jobs.close());
  const computer = await db.computer.create({
    data: {
      ...tenant,
      scopeKey: randomUUID(),
      homeKey: randomUUID(),
      kind: "fake",
      state: "running",
    },
  });
  const { id: botId } = await db.bot.create({
    data: {
      ...tenant,
      computerId: computer.id,
      name: "Planner",
      color: "blue",
      access: "space",
      conversationMode: "private",
    },
  });
  const { id: peer } = await db.bot.create({
    data: { ...tenant, name: "Receiver", color: "blue", access: "space" },
  });
  await db.thread.create({ data: { ...tenant, botId: peer } });
  const threadId = await ensureMemberThread(db, { ...tenant, botId });
  const { id: groupId } = await db.chatGroup.create({
    data: {
      ...tenant,
      name: "Team",
      members: { create: [botId, peer].map((botId) => ({ botId })) },
    },
  });
  const { id: groupThread } = await db.thread.create({ data: { ...tenant, groupId } });
  const goalId = randomUUID(),
    sourceId = randomUUID();
  const { id: bindingRef } = await db.connection.create({
    data: {
      ...tenant,
      connectorId: "mail",
      provider: "imap",
      displayName: "Inbox",
      status: "connected",
    },
  });
  await db.goal.create({
    data: {
      id: goalId,
      creationKey: goalId,
      creationHash: "synthetic",
      ownerId: userId,
      membershipId: memberId,
      spaceId,
      botId,
      threadId,
      instructionRef: "private",
      policyRef: "read",
    },
  });
  await db.goalSource.create({ data: { goalId, sourceId, bindingRef, mode: "append" } });
  const bytes = Buffer.from("A synthetic report");
  const payloadHash = createHash("sha256").update(bytes).digest("hex");
  const payloadRef = `sha256:${payloadHash}`;
  const keys = await runAsSystem("prepare synthetic source", () =>
    prepareQuoteSnapshotKeys(writer.prisma, spaceId, "write"),
  );
  const page = createPageIngest(writer.prisma, jobs, {
    stage: "attempt",
    timeoutSeconds: 300,
    marginSeconds: 30,
  });
  const opened = await page.ingest(
    {
      sourceId,
      events: [
        {
          eventKey: "first",
          kind: "change",
          stream: { mode: "append" },
          receivedAt: new Date().toISOString(),
          payloadRef,
          payloadHash,
        },
      ],
    },
    {
      goalId,
      epoch: "1",
      async verifyIn(tx) {
        await tx.goalSource.findFirstOrThrow({
          where: { goalId, sourceId, bindingRef, enabled: true, epoch: 1n },
        });
      },
      async storeNewEventsIn(tx, events) {
        for (const { seq, eventKey } of events)
          await storeQuoteSnapshotIn(
            keys,
            tx,
            {
              goalId,
              sourceId,
              spaceId,
              userId,
              seq,
              epoch: 1n,
              bindingRef,
              eventKey,
              payloadHash,
            },
            { quoteMicros: "24500000", currency: "USD", quoteVersion: String(seq) },
          );
      },
    },
  );
  const takeover = opened.outcomes[0]?.takeover;
  if (takeover?.kind !== "run") throw new Error("expected an original protected run");
  const { runId, backupKey } = takeover;
  const { batchId } = await inspect.goalBatch.findUniqueOrThrow({ where: { runId } });
  const seq = opened.receipt.targets[0]!.events[0]!.seq;
  const artifacts = new LocalArtifactStore(dir);
  const blob = await artifacts.put(
    { bytes, mimeType: "text/plain", name: "brief" },
    { operationId: runId, traceId: runId, ...tenant, signal: new AbortController().signal },
  );
  const artifact = await db.artifact.create({
    data: {
      ...tenant,
      botId,
      runId,
      groupId,
      name: "brief",
      mimeType: "text/plain",
      size: bytes.length,
      hash: payloadHash,
      storageKey: blob.id,
    },
  });
  const metering = {
    payerRef: spaceId,
    fundingSource: "operator",
    priceVersion: "fixture-price",
    upperMicros: 4n,
    window: { startsAt: new Date(0), endsAt: new Date(8e12), capMicros: 10n, currency: "USD" },
  };
  const holder = `${hostname()}:${process.pid}`;
  const lease = () =>
    runAsTenant(actor, () =>
      writer.prisma.$transaction((tx) => lockGoalAttemptIn(tx, runId, holder, 1)),
    );
  const host = {
    currentOfflineMetering: new Map([
      [JSON.stringify([spaceId, goalId, "offline-fixture"]), structuredClone(metering)],
    ]),
    limits: { maxOutputTokens: 128, timeoutMs: 5000 },
    nextClaim: {
      kind: "offline",
      scope: {
        goalId,
        ...tenant,
        memberId,
        batchId,
        generation: 1n,
        grantEpoch: 1n,
        runId,
        workerId: `${hostname()}:${process.pid}`,
        fence: 1,
        source: { seq, stepKey: JSON.stringify([sourceId, "1", String(seq)]), payloadHash },
      },
      metering,
      fixtureResponse: "A quote is ready",
      quoteDraftKeys: writer.contentKeys,
    },
    async resolveApproval(input: { name: string; runId: string }) {
      if (input.runId !== runId || input.name !== "post_to_group") return null;
      expect(await lease()).toMatchObject({ goalId, batchId, generation: 1n });
      return { scope: { allowed: [], requiresApproval: ["post_to_group"], disabled: [] } };
    },
  };
  const deadline = new Date("2099-01-01T00:00:00Z");
  const proposal = {
    goalId,
    actionId: goalActionKey(goalId, "post_to_group", { groupId, artifactId: artifact.id }, "1"),
    grantEpoch: 1n,
    connectionVersion: 1n,
    inputs: [payloadRef],
    connectionBindings: [{ sourceId, bindingRef }],
    groupId,
    message: "Report ready",
    attachmentInputRef: payloadRef,
    artifactId: artifact.id,
    artifactVersion: artifact.version,
    contentDigest: artifact.hash,
    expiresAt: deadline.toISOString().replace(/\.[0-9]{3}Z$/, "Z"),
    currency: "USD",
  };
  const ordinary = vi.fn(async () => {
    throw new Error("unexpected ordinary model turn");
  });
  const services = {
    stack: { connector: {} },
    integrationSettings: {},
  } as unknown as Params[1];
  const deps = {
    prisma: writer.prisma,
    jobs,
    events: createThreadEvents(writer.prisma, realtime),
    realtime,
    artifacts,
    runtime: { run: ordinary },
    pageRevisionRuntime: {},
    secrets: [],
    billingEnabled: true,
  };
  const trial = createRunRuntime(
    runRuntimeEnvFromProcess({ NODE_ENV: "test", DATA_DIR: dir }),
    services,
    {
      ...deps,
      goalOfflineHost: host,
      heldApprovalProposal: proposal,
      goalTrial: {
        spaceId,
        producer: 1,
        api: 1,
        worker: 1,
        allowedTools: ["read"],
        read: async () => {
          throw new Error("unexpected source read");
        },
        quoteKeys: writer.contentKeys,
      },
    } as unknown as Params[2],
  );
  try {
    if (!trial.goal) throw new Error("No trial runtime");
    await trial.goal.startAttempt({ runId, batchId, generation: "1", backupKey });
  } finally {
    trial.disposeGoalWakes();
  }
  expect(ordinary).not.toHaveBeenCalled();
  expect(await inspect.goal.findUniqueOrThrow({ where: { id: goalId } })).toMatchObject({
    phase: "waiting_input",
  });
  const usage = await inspect.usageRecord.findMany({
    where: { runId },
    select: { callId: true, provider: true, model: true, costUsd: true },
  });
  expect(usage).toHaveLength(1);
  const [measured] = usage;
  if (!measured?.callId) throw new Error("Missing the original call");
  expect(measured.costUsd).toBeNull();
  const call = {
    ...actor,
    goalId,
    runId,
    callId: measured.callId,
    provider: measured.provider,
    model: measured.model,
    payerRef: metering.payerRef,
    priceVersion: metering.priceVersion,
    upperMicros: metering.upperMicros,
    fundingSource: "operator" as const,
  };
  expect(await inspect.goalReservation.findMany({ where: { goalId } })).toMatchObject([
    { state: "unknown", callId: call.callId, upperMicros: 4n },
  ]);
  const view = await createGoalDb(other.prisma).goals.get(tenant, { goalId });
  if (!("snapshot" in view) || !view.snapshot.pendingApproval)
    throw new Error("missing pending approval");
  const { messageId, actionId, approvalVersion, previewDigest } = view.snapshot.pendingApproval;
  const approval: GoalAnswerCommand = {
    goalId,
    runId,
    messageId,
    actionId,
    commandId: randomUUID(),
    decision: "approve",
    approvalVersion,
    previewDigest,
  };
  const grant = {
    spaceId,
    goalId,
    ownerId: userId,
    membershipId: memberId,
    botId,
    groupId,
    grantEpoch: "1",
  };

  const restartApproval = async () => {
    await app.stop();
    app = await createApp({ ...config, approvedGroupGrant: grant });
  };
  await restartApproval();
  const posts = () => read.message.findMany({ where: { threadId: groupThread } });
  expect(await posts()).toEqual([]);
  return {
    app,
    restartApproval,
    other,
    config,
    read,
    actor,
    db,
    userId,
    spaceId,
    sessionId,
    request,
    rpc,
    authenticate,
    posts,
    botId,
    threadId,
    goalId,
    runId,
    batchId,
    lease,
    call,
    approval,
    sourceId,
    bindingRef,
  };
}
type Pending = Awaited<ReturnType<typeof pending>>;
async function armTimer({ app, db, goalId, sourceId: timerId, other }: Pending) {
  const timerJob = goalJobKey({ stage: "timer", workId: `${goalId}/${timerId}`, generation: "1" });
  const activation = createGoalActivation(app.jobs, {
    register() {
      throw new Error("The worker is offline");
    },
  });
  const dueAt = new Date(Date.now() - 1_000);
  await db.$transaction(async (tx) => {
    const wake = await activation.armInitialGoalIn(tx, { goalId, timerId, zone: "UTC" }, dueAt);
    expect(wake).toMatchObject({ timerId, version: "1", scheduledFor: dueAt });
  });
  const saved = await other.pool.query<{ name: string; payload: unknown; due: Date }>(
    "SELECT t.identifier AS name, j.payload, j.run_at AS due FROM graphile_worker._private_jobs j JOIN graphile_worker._private_tasks t ON t.id=j.task_id WHERE j.key=$1 AND j.attempts < j.max_attempts",
    [timerJob.key],
  );
  expect(saved.rows).toHaveLength(1);
  const [job] = saved.rows;
  if (!job) throw new Error("No persisted timer job");
  const stored = parseBackgroundJob(job.name, unwrapJobPayload(job.payload).payload);
  if (stored.name !== "goal.recover") throw new Error("Missing timer job");
  expect(stored.payload).toEqual(timerJob.payload);
  expect(job.due.getTime()).toBe(dueAt.getTime() + 30_000);

  return { key: timerJob.key, payload: stored.payload };
}
async function timerHost({ config, spaceId }: Pending) {
  const current = { supported: [1] };
  let selections = 0;
  const readOnlyGoal = {
    async select() {
      selections++;
      throw new Error("Stopped goal resumed");
    },
    async settle() {
      selections++;
      throw new Error("Stopped goal settled new work");
    },
  };
  const timerWorker = await createApp({
    ...config,
    wakeupDriver: "memory",
    goalTrial: {
      spaceId,
      readOnlyGoal,
      required: 1,
      producers: [current],
      consumers: { api: [current], worker: [current] },
    },
  });
  onTestFinished(() => timerWorker.stop());

  const jobs = timerWorker.jobs;
  if (!(jobs instanceof InMemoryJobQueue)) throw new Error("Expected a single-process worker");
  const redeliver = async (job: Awaited<ReturnType<typeof armTimer>>) => {
    await jobs.enqueue({ name: "goal.recover", payload: job.payload, replaceKey: job.key });
    await jobs.awaitIdle();
    expect(jobs.failureCounts()).toEqual([]);
  };

  return { timerWorker, redeliver, selections: () => selections };
}

async function fixture() {
  const base = await pending();
  const {
    app,
    restartApproval,
    read,
    actor,
    db,
    userId,
    spaceId,
    sessionId,
    request,
    rpc,
    authenticate,
    posts,
    botId,
    threadId,
    goalId,
    runId,
    batchId,
    lease,
    call,
    approval,
    sourceId: timerId,
    bindingRef,
  } = base;
  const timer = await armTimer(base);
  const expiresAt = new Date(Date.now() + 600_000);
  const pendingId = approval.actionId;
  const settle = () =>
    runAsTenant(actor, () => createGoalBudgetService(app.prisma).settle(call, 3n));
  const deviceToken = randomUUID();
  const { id: deviceId } = await db.userDevice.create({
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
  const phoneRequest = {
    connectionBindings: [{ sourceId: timerId, bindingRef }],
    recipient: userId,
    attachment: "usage@1",
    devices: [deviceId],
    quoteMicros: 0,
  };
  const queuePhone = async () => {
    const { id: effectId } = await db.externalEffect.create({
      data: {
        spaceId,
        runId,
        kind: "phone_app_usage",
        idempotencyKey: randomUUID(),
        request: phoneRequest,
        status: "executing",
      },
    });
    const actionId = randomUUID();
    const action = { goalId, batchId, grantEpoch: 1n, connectionVersion: 1n, expiresAt };
    await db.goalAction.create({
      data: {
        ...action,
        actionId,
        effectId,
        requestHash: goalActionRequestDigest(phoneRequest),
        state: "sending",
        attempt: 1n,
      },
    });
    const { id: invocationId } = await db.deviceInvocation.create({
      data: {
        ...actor,
        runId,
        effectId,
        deviceId,
        action: APP_USAGE_TODAY,
        actionVersion: 1,
        input: {},
        deadline: expiresAt,
        phase: "queued",
      },
    });
    return { effectId, actionId, invocationId };
  };
  const { effectId, actionId, invocationId } = await queuePhone();
  // A queued invocation is the historical input. The device only learns its
  // command through this RPC. Count every command returned, including repeats.
  const received: string[] = [];
  const claimPhone = async () => {
    const { work } = await rpc("devices/claim", { deviceToken });
    for (const item of work) {
      expect(item).toMatchObject({
        invocationId,
        action: APP_USAGE_TODAY,
        actionVersion: 1,
        input: {},
      });
      received.push(item.invocationId);
    }
    expect(received).toEqual([invocationId]);
  };
  await claimPhone();
  // A second, independent command is still undispatched when the stop commits.
  const queued = await queuePhone();
  const queuedState = () =>
    read.deviceInvocation.findUniqueOrThrow({
      where: { id: queued.invocationId },
      select: { phase: true, result: true },
    });
  expect(await queuedState()).toEqual({ phase: "queued", result: null });
  const device = (token = deviceToken) =>
    rpc("devices/result", { deviceToken: token, invocationId, result });
  const before = await read.goal.findUniqueOrThrow({ where: { id: goalId } });
  const command = {
    goalId,
    commandId: randomUUID(),
    op: "stop",
    expectedRevision: String(before.revision),
  };
  const snapshot = async () => ({
    goal: await read.goal.findUniqueOrThrow({
      where: { id: goalId },
      select: { phase: true, generation: true, grantEpoch: true, revision: true },
    }),
    batches: await read.goalBatch.findMany({
      where: { goalId },
      select: { state: true, runId: true },
    }),
    timers: await read.goalTimer.findMany({
      where: { goalId },
      select: { state: true, timerId: true },
    }),
    pending: await read.goalAction.findUniqueOrThrow({
      where: { goalId_actionId: { goalId, actionId: pendingId } },
      select: { state: true },
    }),
    journal: await read.goalJournal.findMany({ where: { goalId }, orderBy: { revision: "asc" } }),
    runs: await read.run.findMany({
      where: { spaceId },
      select: { id: true, status: true, leaseFence: true },
      orderBy: { id: "asc" },
    }),
    effects: await read.externalEffect.findMany({
      where: { spaceId },
      orderBy: { id: "asc" },
      select: { id: true, status: true },
    }),
    invocations: await read.deviceInvocation.count({ where: { spaceId } }),
    outbox: await read.goalOutbox.count({ where: { goalId } }),
    inbox: await read.goalInbox.count({ where: { goalId } }),
  });
  const running = await snapshot();
  expect(
    (await request("goals/command", { ...command, expectedRevision: String(before.revision + 1n) }))
      .status,
  ).toBe(409);
  expect(await snapshot()).toEqual(running);
  await rpc("goals/command", command);
  const stopped = await snapshot();
  await claimPhone();
  expect(stopped).toMatchObject({
    goal: {
      phase: "stopped",
      generation: before.generation + 1n,
      grantEpoch: before.grantEpoch + 1n,
      revision: before.revision + 1n,
    },
    timers: [{ timerId, state: "cancelled" }],
    pending: { state: "invalidated" },
    invocations: 2,
    outbox: 0,
    inbox: 1,
  });
  expect(stopped.journal.filter((row) => row.commandKey === command.commandId)).toHaveLength(1);
  expect(stopped.batches).toEqual([{ runId, state: "aborted" }]);
  expect(stopped.runs).toMatchObject([{ id: runId, status: "cancelled" }]);
  expect(stopped.effects).toEqual(
    expect.arrayContaining([expect.objectContaining({ id: effectId })]),
  );
  await restartApproval();
  const { timerWorker, redeliver, selections } = await timerHost(base);
  const control = (payload: unknown, session?: string) =>
    request("goals/command", payload, session, timerWorker.app);
  const resume = {
    op: "resume",
    goalId,
    commandId: randomUUID(),
    expectedRevision: command.expectedRevision,
  };
  expect((await control(resume)).status).toBe(409);
  expect(
    (
      await control({
        ...resume,
        commandId: randomUUID(),
        expectedRevision: String(stopped.goal.revision),
      })
    ).status,
  ).toBe(409);
  expect(await lease()).toBeNull();
  const expired = await authenticate(false);
  expect((await request("me", {}, expired)).status).toBe(200);
  const old = await read.session.findFirstOrThrow({ where: { userId, id: { not: sessionId } } });
  await read.session.update({ where: { id: old.id }, data: { expiresAt: new Date(0) } });
  expect((await control(resume, expired)).status).toBe(401);
  expect(await device(randomUUID())).toEqual({ accepted: false });
  const history = async () => ({
    invocation: await read.deviceInvocation.findUniqueOrThrow({
      where: { id: invocationId },
      select: { phase: true, result: true, updatedAt: true },
    }),
    action: await read.goalAction.findUniqueOrThrow({
      where: { goalId_actionId: { goalId, actionId } },
      select: { state: true, attempt: true, receiptRef: true },
    }),
    reservations: await read.goalReservation.findMany({
      where: { goalId },
      select: { callId: true, state: true, actualMicros: true },
    }),
    charges: await read.usageRecord.findMany({
      where: { runId },
      select: { callId: true, costUsd: true },
    }),
    budgets: await read.goalBudgetWindow.findMany({
      where: { goalId },
      select: { spentMicros: true, heldMicros: true },
    }),
  });
  const initial = await history();
  const priorCost = initial.budgets[0]!.spentMicros;
  expect(initial).toMatchObject({
    invocation: { result: null },
    action: { receiptRef: null },
    budgets: [{ heldMicros: 4n }],
  });
  const late = {
    timer: () => redeliver(timer),
    approval: async () => {
      expect((await request("goals/answer", approval)).status).toBe(409);
    },
    phone: async (first: boolean) => {
      expect(await device()).toEqual({ accepted: first });
    },
    usage: async () => {
      expect(await settle()).toMatchObject({
        actualMicros: 3n,
        spentMicros: priorCost + 3n,
        heldMicros: 0n,
      });
    },
  };
  const assertClosed = async () => {
    expect(selections()).toBe(0);
    expect(await posts()).toEqual([]);
    expect(await snapshot()).toEqual(stopped);
    expect(await queuedState()).toEqual({ phase: "queued", result: null });
    expect(await history()).toMatchObject({
      invocation: { phase: initial.invocation.phase, result },
      action: { ...initial.action, receiptRef: invocationId },
      reservations: [{ callId: call.callId, state: "settled", actualMicros: 3n }],
      charges: [{ callId: call.callId, costUsd: 3 / 1e6 }],
      budgets: [{ heldMicros: 0n, spentMicros: priorCost + 3n }],
    });
  };
  const chat = async () => {
    const text = "Check the afternoon notes";
    const { runId: chatRun } = await rpc("threads/send", { botId, text });
    expect(chatRun).not.toBe(runId);
    expect(JSON.stringify(await rpc("threads/get", { botId }))).toContain(text);
    expect(await read.run.findUniqueOrThrow({ where: { id: chatRun } })).toMatchObject({
      threadId,
      trigger: "user",
    });
    await vi.waitFor(
      async () => {
        const turn = await read.run.findUniqueOrThrow({
          where: { id: chatRun },
          select: { status: true, error: true },
        });
        const setup = await read.attempt.findMany({
          where: { runId: chatRun, status: "setup_failed" },
          select: { error: true },
        });
        expect(setup).toEqual([]);
        expect(turn).toMatchObject({ status: "completed", error: null });
      },
      { timeout: 7500 },
    );
    const message = await read.message.findMany({
      where: { threadId, runId: chatRun, role: "bot" },
    });
    expect(message).toHaveLength(1);
    expect(await read.goal.findUniqueOrThrow({ where: { id: goalId } })).toMatchObject(
      stopped.goal,
    );
  };
  return { late, history, assertClosed, chat, claimPhone };
}

describe.runIf(url && process.env.VERIFY_DATABASE === "1")(
  "stopped goal after restart (PostgreSQL)",
  () => {
    it("accepts the persisted timer once on a live goal before the decision", async () => {
      const base = await pending();
      const { read, goalId, sourceId: timerId } = base;
      // Only the queued job can fire this timer. It is armed after startup has scanned for wakes.
      const worker = await timerHost(base);
      const timer = await armTimer(base);
      const events = () =>
        read.goalInbox.findMany({ where: { goalId, sourceId: timerId, kind: "timer" } });
      expect(await events()).toEqual([]);
      await worker.redeliver(timer);
      expect(
        await read.goalTimer.findUniqueOrThrow({ where: { goalId_timerId: { goalId, timerId } } }),
      ).toMatchObject({ state: "fired", version: 1n });
      const first = await events();
      expect(first).toHaveLength(1);
      await worker.redeliver(timer);
      expect(await events()).toEqual(first);
      expect(await base.posts()).toEqual([]);
    }, 90000);
    it("keeps ordinary bootstrap available when an old goal title cannot be opened", async () => {
      const f = await pending();
      await f.db.goal.update({
        where: { id: f.goalId },
        data: { displayTitleCiphertext: "broken-test-title" },
      });
      const response = await f.request("bootstrap", {});
      expect(response.status).toBe(200);
      expect(response.body.me).toMatchObject(f.actor);
      expect(response.body.bots).toContainEqual(expect.objectContaining({ id: f.botId }));
      expect(await f.posts()).toHaveLength(0);
    }, 90000);
    it("dispatches an equivalent pending approval once when the goal is still live", async () => {
      const f = await pending();
      expect(await f.rpc("goals/get", { goalId: f.goalId })).toMatchObject({
        allowedCommands: expect.arrayContaining(["answer"]),
        waiting: expect.arrayContaining([
          expect.objectContaining({ messageId: f.approval.messageId }),
        ]),
      });
      expect(await f.rpc("goals/list", { limit: 50 })).toMatchObject({ canCreateDraft: false });
      expect(await f.rpc("bootstrap", {})).toMatchObject({ goalsEnabled: true });
      expect(await f.posts()).toHaveLength(0);
      expect(await f.rpc("goals/answer", f.approval)).toMatchObject({
        runId: f.runId,
        decision: "approve",
      });
      await vi.waitFor(async () => expect(await f.posts()).toHaveLength(1), { timeout: 10000 });
      expect(await f.rpc("bootstrap", {})).toMatchObject({ goalsEnabled: false });
      await f.rpc("goals/answer", f.approval);
      expect(await f.posts()).toHaveLength(1);
    }, 90000);
    it.each(["timer first", "usage first"] as const)(
      "reconciles historical facts without restarting work, %s",
      async (order) => {
        const f = await fixture();
        const events = [f.late.timer, f.late.approval, f.late.phone, f.late.usage];
        if (order === "usage first") events.reverse();
        for (const event of events) {
          await event(true);
          await f.claimPhone();
        }
        await f.assertClosed();
        const committed = await f.history();
        for (const event of events.reverse()) {
          await event(false);
          await f.claimPhone();
        }
        await f.assertClosed();
        expect(await f.history()).toEqual(committed);
        await f.chat();
      },
      120_000,
    );
  },
);
