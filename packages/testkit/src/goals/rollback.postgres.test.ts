import { createHash, randomUUID } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { MessagingSurface } from "@rakazo/adapter-kit";
import { goalJobKey, parseBackgroundJob, routineJobKey, runJobKey } from "@rakazo/adapter-kit";
import {
  BillingEmulator,
  createRunRuntime,
  GraphileJobPublisher,
  InMemoryRealtimeFanout,
} from "@rakazo/adapters";
import { createApp } from "@rakazo/api/app";
import { goalActionRequestDigest } from "@rakazo/core/node/goal-action-key";
import type { PrismaClient } from "@rakazo/db";
import {
  asSystem,
  createDb,
  createGoalBudgetService,
  createThreadEvents,
  deliveryWorkId,
  readBudgetView,
  runAsSystem,
  runAsTenant,
} from "@rakazo/db";
import { unwrapJobPayload } from "@rakazo/logging";
import { expect, it, vi } from "vitest";

const databaseUrl = process.env.VERIFY_DATABASE === "1" ? process.env.DATABASE_URL : undefined;
const origin = "http://127.0.0.1:5173";

it.skipIf(!databaseUrl).each(["disabled", "incompatible"] as const)(
  "drains an uncertain delivery and preserves controls and ordinary RPCs when the trial is %s",
  async (mode) => {
    const dataDir = await mkdtemp(join(tmpdir(), "rakazo-goal-trial-"));
    const config = {
      databaseUrl: databaseUrl!,
      dataDir,
      sandboxProvider: "fake",
      agentRuntime: "scripted",
      billing: new BillingEmulator({ modelCredits: false, namespace: randomUUID() }),
      wakeupDriver: "graphile",
      signupsEnabled: "true",
      signupAllowlist: "",
      webOrigin: origin,
      authUrl: origin,
      contentEncryption: true,
      routineHttp: {
        fetch: async () => {
          throw new Error("unexpected HTTP");
        },
      },
    } as const;
    let handles = await createApp(config);
    const observer = createDb(databaseUrl!);
    const inspect = asSystem(observer.prisma);
    try {
      const signup = await handles.app.request("/api/auth/sign-up/email", {
        method: "POST",
        headers: { "content-type": "application/json", origin },
        body: JSON.stringify({
          email: `${randomUUID()}@example.test`,
          password: "example-password-123",
          name: "Trial member",
        }),
      });
      expect(signup.status).toBeLessThan(400);
      const cookie = signup.headers
        .getSetCookie()
        .map((s) => s.split(";")[0])
        .join("; ");
      const rpc = async (procedure: string, json: unknown, status = 200) => {
        const response = await handles.app.request(`/rpc/${procedure}`, {
          method: "POST",
          headers: { cookie, origin, "content-type": "application/json" },
          body: JSON.stringify({ json }),
        });
        const answer = await response.json();
        expect(response.status, JSON.stringify({ procedure, answer })).toBe(status);
        return answer.json;
      };
      const { id: botId } = await rpc("bots/create", {
        name: "Quotes",
        title: "Quotes",
        description: "",
        instructions: "",
        notifyOnFinish: false,
      });
      const db = asSystem(handles.prisma);
      const { spaceId, userId } = await db.bot.findUniqueOrThrow({
        where: { id: botId },
        select: { spaceId: true, userId: true },
      });
      const chat =
        (await db.thread.findFirst({
          where: { memberUserId: userId, memberBotId: botId, spaceId },
        })) ??
        (await db.thread.create({
          data: { spaceId, userId, memberUserId: userId, memberBotId: botId },
        }));
      const sourceSelections: string[] = [];
      for (const displayName of ["Quotes", "Suppliers", "Availability"]) {
        const source = await db.connection.create({
          data: {
            spaceId,
            userId,
            connectorId: "mail",
            provider: "imap",
            displayName,
            status: "connected",
          },
        });
        sourceSelections.push(source.id);
      }
      const extra = await db.connection.create({
        data: {
          spaceId,
          userId,
          connectorId: "mail",
          provider: "imap",
          displayName: "Another quote",
          status: "connected",
        },
      });
      await handles.stop();
      const current = { supported: [1] };
      const firstAt = new Date(Date.now() + 3_600_000);
      const trial = {
        spaceId,
        required: 1,
        producers: [current],
        consumers: { api: [current], worker: [current] },
        activation: {
          authorize: async (scope: { spaceId: string; userId: string }) =>
            scope.spaceId === spaceId && scope.userId === userId
              ? { firstAt, grantRef: "trial-read" }
              : null,
        },
      };
      handles = await createApp({ ...config, goalTrial: trial });
      const commandId = randomUUID();
      const input = {
        commandId,
        botId,
        threadId: chat.id,
        instruction: "Review quotes",
        sourceSelections,
        policySelection: { mode: "read" },
        budgetSelection: { capMicros: "0", currency: "USD" },
        schedule: { zone: "UTC", at: "09:00" },
      };
      const goal = await rpc("goals/create", input);
      const stored = inspect;
      const goalId = goal.id;
      expect(
        await stored.goalJournal.findUniqueOrThrow({
          where: { goalId_commandKey: { goalId, commandKey: `activate:${commandId}` } },
        }),
      ).toMatchObject({ disposition: "applied", subjectRef: "trial-read" });
      const timer = await stored.goalTimer.findFirstOrThrow({ where: { goalId } });
      expect(timer.dueAt).toEqual(firstAt);
      expect(await stored.goalSource.count({ where: { goalId } })).toBe(3);
      expect(await stored.goalBatch.count({ where: { goalId } })).toBe(0);
      const routine = await rpc("routines/create", {
        botId,
        name: "Daily digest",
        prompt: "Summarize inbox",
        crons: ["* * * * *"],
        timezone: "UTC",
        notify: false,
        active: true,
      });
      const wake = async () => {
        const { rows } = await observer.pool.query<{
          run_at: Date;
          payload: { routineId: string; scheduledFor: string };
        }>("SELECT run_at, payload FROM graphile_worker._private_jobs WHERE key=$1", [
          routineJobKey(routine.id),
        ]);
        expect(rows).toHaveLength(1);
        return rows[0]!;
      };
      const originalJob = await wake();
      expect(originalJob.payload).toMatchObject({
        routineId: routine.id,
        scheduledFor: originalJob.run_at.toISOString(),
      });

      // Seed an already running attempt for the direct receipt/settlement boundary.
      // Goal admission and the ordinary scheduled occurrence still use production RPCs.
      const binding = { spaceId, userId, botId, threadId: chat.id };
      const task = await inspect.task.create({
        data: { ...binding, prompt: "Prior work", status: "running" },
      });
      const now = async () =>
        (await observer.pool.query<{ now: Date }>("SELECT clock_timestamp() AS now")).rows[0]!.now;
      const expiresAt = new Date(+(await now()) + 300_000);
      const run = await inspect.run.create({
        data: {
          ...binding,
          taskId: task.id,
          status: "running",
          trigger: "goal",
          leaseOwner: "live-owner",
          leaseFence: 4,
          leaseExpiresAt: expiresAt,
        },
      });
      const { generation } = await inspect.goal.findUniqueOrThrow({ where: { id: goalId } });
      await inspect.goalBatch.create({
        data: { goalId, batchId: run.id, runId: run.id, generation, state: "open" },
      });
      const endsAt = new Date(+(await now()) + 5_000);
      const owner = { spaceId, userId };
      const call = {
        ...owner,
        goalId,
        runId: run.id,
        callId: randomUUID(),
        payerRef: spaceId,
        priceVersion: "rollback-fixture",
        upperMicros: 7n,
        provider: "fixture",
        model: "fixture",
        fundingSource: "operator" as const,
        window: { startsAt: new Date(0), endsAt, capMicros: 10n, currency: "USD" },
      };
      const budget = createGoalBudgetService(observer.prisma);
      const held = await runAsTenant(owner, async () => {
        const result = await budget.reserve(call);
        if (result.code !== "held" || result.replayed) throw new Error("expected a committed hold");
        expect(await budget.consume(call)).toBe(true);
        return result;
      });
      const production = async () => ({
        timers: await inspect.goalTimer.findMany({
          where: { goalId },
          orderBy: { timerId: "asc" },
        }),
        sources: await inspect.goalSource.findMany({
          where: { goalId },
          orderBy: { sourceId: "asc" },
        }),
        events: await inspect.goalInbox.count({ where: { goalId } }),
        receipts: await inspect.goalJournal.count({ where: { goalId } }),
        backups: (
          await observer.pool.query(
            "SELECT key,run_at,payload FROM graphile_worker._private_jobs WHERE payload->>'workId' LIKE $1 ORDER BY key",
            [`${goalId}/%`],
          )
        ).rows,
      });
      const before = await production();
      expect(before.backups.length).toBeGreaterThan(0);
      const closedTrial = {
        ...trial,
        producers: mode === "disabled" ? [] : [current],
        consumers: {
          api: [current],
          worker: mode === "incompatible" ? [{ supported: [2] }] : [current],
        },
      };
      const previousGoal = await reconcileAcrossClosure(binding, rpc, async (lookupReceipt) => {
        await handles.stop();
        handles = await createApp({
          ...config,
          goalTrial: { ...closedTrial, receiptLookup: lookupReceipt },
        });
        await rpc("goals/create", { ...input, commandId: randomUUID() }, 403);
        expect(await production()).toEqual(before);
      });
      await verifyLiveCover(observer, run.id, generation, expiresAt, mode, {
        spaceId: closedTrial.spaceId,
        producer: closedTrial.required,
        api: closedTrial.consumers.api[0]!.supported[0]!,
        worker: closedTrial.consumers.worker[0]!.supported[0]!,
        producersEnabled: closedTrial.producers.length > 0,
        allowedTools: ["read"],
        read: async () => {
          throw new Error("Unexpected attempt read");
        },
      });
      const preserved = await rpc("goals/get", { goalId });
      expect(preserved.id).toBe(goalId);
      for (const patch of [
        { sourceSelections: [...sourceSelections, extra.id] },
        { schedule: { zone: "UTC", at: "13:00" } },
      ]) {
        await rpc(
          "goals/revise",
          {
            goalId,
            commandId: randomUUID(),
            op: "revise",
            expectedRevision: preserved.revision,
            ...patch,
          },
          403,
        );
        expect(await production()).toEqual(before);
      }
      await rpc(
        "goals/command",
        { goalId, op: "resume", commandId: randomUUID(), expectedRevision: preserved.revision },
        403,
      );
      expect(await production()).toEqual(before);
      const remaining = await inspect.goal.findMany({ where: { spaceId }, select: { id: true } });
      expect(remaining.map(({ id }) => id).sort()).toEqual([goalId, previousGoal].sort());
      expect(await inspect.goalTimer.findFirstOrThrow({ where: { goalId } })).toEqual(timer);
      expect(await inspect.goalBatch.count({ where: { goalId } })).toBe(1);

      const sent = await rpc("threads/send", { botId, text: "A normal message after rollback" });
      expect(await inspect.run.findUniqueOrThrow({ where: { id: sent.runId } })).toMatchObject({
        botId,
        userId,
        spaceId,
        trigger: "user",
      });

      await vi.waitFor(
        async () => {
          const currentRun = await inspect.run.findUniqueOrThrow({
            where: { id: sent.runId },
            select: { status: true, error: true },
          });
          expect(currentRun).toEqual({ status: "completed", error: null });
        },
        { timeout: 10000 },
      );
      expect(await inspect.message.count({ where: { runId: sent.runId, role: "bot" } })).toBe(1);
      expect(await production()).toEqual(before);

      const view = () =>
        runAsTenant(owner, () =>
          observer.prisma.$transaction((tx) =>
            readBudgetView(tx, { ...owner, goalId }, { startsAt: held.startsAt }, call.payerRef),
          ),
        );
      expect(await view()).toMatchObject({ held: 7n, unknownCount: 1, spent: 0n });
      await expect
        .poll(async () => +(await now()), { timeout: 15_000 })
        .toBeGreaterThanOrEqual(+endsAt);
      const settlement = createGoalBudgetService(handles.prisma);
      await runAsTenant(owner, async () => {
        await expect(
          settlement.settle({ ...call, payerRef: "wrong-payer" }, 11n),
        ).rejects.toMatchObject({ code: "attribution_mismatch" });
        expect(await view()).toMatchObject({ held: 7n, spent: 0n });
        for (let count = 0; count < 2; count++) {
          expect(await settlement.settle(call, 11n)).toMatchObject({
            actualMicros: 11n,
            spentMicros: 11n,
          });
        }
      });
      expect(await view()).toMatchObject({ held: 0n, unknownCount: 0, spent: 11n });

      expect(await wake()).toEqual(originalJob);
      await expect
        .poll(async () => +(await now()), { timeout: 65_000, interval: 200 })
        .toBeGreaterThanOrEqual(+originalJob.run_at);
      const dispatch = handles.wakeOfflineRoutine;
      if (!dispatch) throw new Error("registered routine callback missing");
      await dispatch(originalJob.payload);
      const nextJob = await wake();
      expect(+nextJob.run_at).toBeGreaterThan(+originalJob.run_at);
      await dispatch(originalJob.payload);
      expect(await wake()).toEqual(nextJob);
      expect(await inspect.run.findMany({ where: { routineId: routine.id } })).toMatchObject([
        { botId, trigger: "routine" },
      ]);

      await rpc("goals/command", {
        goalId,
        commandId: randomUUID(),
        expectedRevision: preserved.revision,
        op: "stop",
      });
      expect(await inspect.goal.findUniqueOrThrow({ where: { id: goalId } })).toMatchObject({
        phase: "stopped",
      });
      expect(await inspect.goalBatch.count({ where: { goalId } })).toBe(1);
    } finally {
      try {
        await handles.stop();
      } finally {
        await observer.prisma.$disconnect();
        await observer.pool.end();
        await rm(dataDir, { recursive: true, force: true });
      }
    }
  },
  120_000,
);

/** The compatible reader rearms existing work. An incompatible reader must hold it untouched. */
async function verifyLiveCover(
  observer: ReturnType<typeof createDb>,
  runId: string,
  generation: bigint,
  expiresAt: Date,
  mode: "disabled" | "incompatible",
  goalTrial: NonNullable<Parameters<typeof createRunRuntime>[2]["goalTrial"]>,
) {
  type Host = Parameters<typeof createRunRuntime>;
  const { key, payload } = goalJobKey({
    stage: "attempt",
    workId: runId,
    generation: String(generation),
  });
  // A premature continuation can sit in either queue without starting the executor.
  const read = async () => {
    const { rows } = await observer.pool.query<{ name: string; run_at: Date; payload: unknown }>(
      `SELECT j.*, j.xmin::text AS version, t.identifier AS name,
              (j.locked_at IS NULL AND j.attempts < j.max_attempts) AS runnable
         FROM graphile_worker._private_jobs j
         JOIN graphile_worker._private_tasks t ON t.id = j.task_id
        WHERE j.key IN ($1, $2)
           OR coalesce(j.payload->>'runId', j.payload->'payload'->>'runId') = $3`,
      [key, runJobKey(runId), runId],
    );
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ key, name: "goal.recover", runnable: true });
    return rows[0]!;
  };
  for (const zone of ["UTC", "Asia/Shanghai"]) {
    const url = new URL(databaseUrl!);
    url.searchParams.set("options", `-c timezone=${zone}`);
    const worker = createDb(url.toString(), { poolMax: 1 });
    const jobs = new GraphileJobPublisher(worker.pool);
    const execute = vi.fn();
    const session = async () =>
      (
        await worker.pool.query<{ zone: string; pid: number }>(
          "SELECT current_setting('TimeZone') AS zone, pg_backend_pid() AS pid",
        )
      ).rows[0]!;
    try {
      const identity = await session();
      expect(identity.zone).toBe(zone);
      const host = createRunRuntime(
        {
          defaultProvider: "fake",
          defaultModel: "fixture",
          webOrigin: origin,
          encryptionKey: "test-key",
        } as Host[0],
        { stack: { connector: {} }, integrationSettings: {} } as unknown as Host[1],
        {
          prisma: worker.prisma,
          jobs,
          events: {},
          runtime: { run: execute },
          pageRevisionRuntime: {},
          goalTrial,
        } as unknown as Host[2],
      );
      try {
        await jobs.enqueue({ name: "goal.recover", payload, replaceKey: key });
        const early = await read();
        expect(early.run_at.getTime()).toBeLessThan(expiresAt.getTime());
        const job = parseBackgroundJob(early.name, unwrapJobPayload(early.payload).payload);
        if (job.name !== "goal.recover") throw new Error("Missing attempt backup");
        expect(job.payload).toEqual(payload);
        const recover = host.jobHandlers[job.name]!;
        for (const pass of ["first", "replay"]) {
          if (mode === "incompatible") {
            await expect(recover(job.payload)).rejects.toMatchObject({
              name: "RetryJobLaterError",
              held: true,
            });
            expect(await read()).toEqual(early);
          } else {
            await recover(job.payload);
            const stored = await read();
            expect(unwrapJobPayload(stored.payload).payload).toEqual(payload);
            expect(stored.run_at.getTime() - expiresAt.getTime(), `${zone} ${pass}`).toBe(30_000);
          }
          expect(execute).not.toHaveBeenCalled();
          expect(
            await asSystem(observer.prisma).run.findUniqueOrThrow({ where: { id: runId } }),
          ).toMatchObject({
            status: "running",
            leaseOwner: "live-owner",
            leaseFence: 4,
            leaseExpiresAt: expiresAt,
          });
        }
        expect(await session()).toEqual(identity);
      } finally {
        host.disposeGoalWakes();
      }
    } finally {
      await jobs.close();
      await worker.prisma.$disconnect();
      await worker.pool.end();
    }
  }
}

type Owner = { spaceId: string; userId: string; botId: string; threadId: string };
/** Complete a second Goal belonging to the signed-in member before closing the same Space. */
async function stageOwnerDelivery(prisma: PrismaClient, chat: Owner) {
  const system = asSystem(prisma);
  const generation = 7n;
  const goalId = randomUUID();
  const address = `goal-claim-${goalId}@example.test`;
  const { userId, spaceId, botId, threadId } = chat;
  const membership = await system.spaceMember.findFirstOrThrow({ where: { userId, spaceId } });
  const identity = await system.messagingIdentity.create({
    data: { provider: "email", address, userId, spaceId, botId, lastInboundAt: new Date() },
  });
  const destination = {
    id: identity.id,
    address,
    provider: identity.provider,
    installationId: identity.installationId,
  };
  const artifactRef = randomUUID();
  const version = "1";
  const attachment = `${artifactRef}@${version}`;
  const bindingRef = randomUUID();
  const request = {
    destination,
    recipientKey: identity.id,
    attachment,
    audience: "owner",
    inputs: [attachment],
    connectionBindings: [{ sourceId: "mail", bindingRef }],
  };
  const requestHash = goalActionRequestDigest(request);
  const effectId = randomUUID();
  const completed = await system.$transaction(async (tx) => {
    await tx.goal.create({
      data: {
        id: goalId,
        spaceId: chat.spaceId,
        ownerId: chat.userId,
        membershipId: membership.id,
        botId: chat.botId,
        threadId,
        creationKey: goalId,
        creationHash: "hash",
        instructionRef: "instruction",
        policyRef: "policy",
        generation,
        grantEpoch: 9n,
        revision: 4n,
        phase: "running",
      },
    });
    await tx.connection.create({
      data: {
        id: bindingRef,
        spaceId: chat.spaceId,
        userId: chat.userId,
        connectorId: "mail",
        provider: "imap",
        displayName: "Mail",
        status: "connected",
      },
    });
    await tx.goalSource.create({
      data: { goalId, sourceId: "mail", mode: "append", bindingRef },
    });
    const anchor = {
      spaceId: chat.spaceId,
      botId: chat.botId,
      userId: chat.userId,
      threadId,
    };
    const task = await tx.task.create({
      data: { ...anchor, prompt: "Send result", status: "queued" },
    });
    const run = await tx.run.create({
      data: {
        ...anchor,
        taskId: task.id,
        status: "running",
        trigger: "goal",
        leaseOwner: "offline-delivery",
        leaseFence: 1,
        leaseExpiresAt: new Date(Date.now() + 300_000),
      },
    });
    await tx.goalBatch.create({
      data: { goalId, batchId: "b1", runId: run.id, state: "open", generation },
    });
    await tx.externalEffect.create({
      data: {
        id: effectId,
        spaceId: chat.spaceId,
        runId: run.id,
        kind: "send",
        status: "approved",
        idempotencyKey: effectId,
        request,
      },
    });
    const actionId = "a1";
    await tx.goalAction.create({
      data: {
        goalId,
        batchId: "b1",
        actionId,
        state: "approved",
        effectId,
        requestHash,
        grantEpoch: 9n,
        connectionVersion: 1n,
        attempt: 7n,
        expiresAt: new Date(Date.now() + 300_000),
      },
    });
    const body = "approved-body";
    const digest = createHash("sha256").update(body).digest("hex");
    await tx.artifact.create({
      data: {
        id: artifactRef,
        spaceId: chat.spaceId,
        botId: chat.botId,
        userId: chat.userId,
        memberUserId: chat.userId,
        runId: run.id,
        name: "result.txt",
        mimeType: "text/plain",
        size: Buffer.byteLength(body),
        hash: digest,
        storageKey: artifactRef,
      },
    });
    const attempt = await tx.attempt.create({
      data: { runId: run.id, fence: 1, status: "running" },
    });
    return {
      ...anchor,
      taskId: task.id,
      runId: run.id,
      attemptId: attempt.id,
      leaseOwner: "offline-delivery",
      leaseFence: 1,
      outcome: "completed" as const,
      blocks: [
        {
          kind: "file" as const,
          artifactId: artifactRef,
          name: "result.txt",
          mimeType: "text/plain",
          size: Buffer.byteLength(body),
        },
      ],
    };
  });
  const realtime = new InMemoryRealtimeFanout();
  try {
    const events = createThreadEvents(prisma, realtime);
    expect(
      await runAsSystem("finalize a pending delivery", () => events.finalizeRun(completed)),
    ).toBeTruthy();
  } finally {
    await realtime.close();
  }
  const row = await system.goalOutbox.findFirstOrThrow({ where: { goalId, channel: "external" } });
  expect(row).toMatchObject({
    recipientKey: identity.id,
    state: "pending",
    attempt: 0n,
    actionId: "a1",
  });
  return {
    goalId,
    generation,
    membershipId: membership.id,
    row: { ...row, workId: deliveryWorkId(goalId, row.deliveryKey) },
  };
}

/** Use the real outbound queue without opening a connection to a vendor. */
function offlineGoalMessaging(
  sendToThread: MessagingSurface["sendToThread"],
  threadId: string,
): MessagingSurface {
  return {
    describe: () => ({
      id: "fixture",
      contractVersion: "1",
      adapterVersion: "0.1.0",
      capabilities: { providers: [] },
    }),
    platforms: () => [
      {
        provider: "email",
        capabilities: { direct: true, files: true, groups: false, receipt: null },
      },
    ],
    handleWebhook: () => null,
    onInbound: () => undefined,
    acknowledge: async () => {},
    openDirectThread: async () => threadId,
    sendToThread,
  };
}

type ReceiptLookup = NonNullable<
  Parameters<typeof createRunRuntime>[2]["goalDeliveryReceiptLookup"]
>;
async function reconcileAcrossClosure(
  session: Owner,
  rpc: (procedure: string, json: unknown, status?: number) => Promise<unknown>,
  closeProducers: (lookup: ReceiptLookup) => Promise<void>,
) {
  const ownerUrl = process.env.DATABASE_MIGRATION_URL;
  if (!databaseUrl || !ownerUrl) throw new Error("J07 requires the integration database");
  const db = createDb(databaseUrl, { encryptContent: true });
  const reader = createDb(databaseUrl, { encryptContent: true });
  const receiver = createDb(ownerUrl);
  const jobs = new GraphileJobPublisher(db.pool);
  const table = `j07_registered_${randomUUID().replaceAll("-", "")}`;
  try {
    await receiver.pool.query(
      `CREATE TABLE "${table}" (send_key text NOT NULL, receipt uuid NOT NULL)`,
    );
    const { goalId, generation, row, membershipId } = await stageOwnerDelivery(db.prisma, session);
    const system = asSystem(reader.prisma);
    const sendKey = `goal-delivery:${row.deliveryKey}`;
    const read = () =>
      system.goalOutbox.findFirstOrThrow({ where: { goalId, channel: "external" } });
    const effects = async () =>
      (
        await receiver.pool.query<{ receipt: string }>(
          `SELECT receipt FROM "${table}" WHERE send_key = $1`,
          [sendKey],
        )
      ).rows;
    const accept = async (key: string) => {
      await receiver.pool.query(`INSERT INTO "${table}" VALUES ($1, $2)`, [key, randomUUID()]);
      throw new Error("Offline response lost after receiver commit");
    };
    const send = vi.fn<MessagingSurface["sendToThread"]>(async ({ idempotencyKey }) => {
      expect(idempotencyKey).toBe(sendKey);
      return accept(sendKey);
    });
    type Host = Parameters<typeof createRunRuntime>;
    type Lookup = ReceiptLookup;
    const lookup = vi.fn<Lookup>(async ({ idempotencyKey, destination }) => {
      expect(idempotencyKey).toBe(sendKey);
      expect(destination.id).toBe(row.recipientKey);
      const matches = await effects();
      return matches.length === 1 && matches[0]
        ? { providerHandle: matches[0].receipt, status: "accepted" }
        : undefined;
    });
    const backup = goalJobKey({
      stage: "delivery",
      workId: row.workId,
      generation: String(generation),
    });
    const { key } = backup;
    const queued = await reader.pool.query<{ name: string; payload: unknown }>(
      "SELECT t.identifier AS name, j.payload FROM graphile_worker._private_jobs j JOIN graphile_worker._private_tasks t ON t.id=j.task_id WHERE j.key=$1 AND j.attempts < j.max_attempts",
      [key],
    );
    expect(queued.rows).toHaveLength(1);
    const [job] = queued.rows;
    if (!job) throw new Error("Missing owner delivery backup");
    const saved = parseBackgroundJob(job.name, unwrapJobPayload(job.payload).payload);
    if (saved.name !== "goal.recover") throw new Error("Not a goal recovery job");
    const { payload } = saved;
    expect(payload).toEqual(backup.payload);
    const recover = async (
      producersEnabled: boolean,
      lookup?: Lookup,
      mode: "current" | "previous" | "unrecognized" = "current",
    ) => {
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
          messaging: offlineGoalMessaging(send, `dm-${goalId}`),
          artifacts: { get: async () => Buffer.from("approved-body") },
          goalDeliveryReceiptLookup: lookup,
          goalTrial: {
            spaceId: session.spaceId,
            producer: 1,
            api: 1,
            worker: mode === "previous" ? 2 : 1,
            allowedTools: ["read"],
            read: async () => ({ quoteMicros: "12345" }),
            producersEnabled,
          },
          goalTrialDeliverySpaceId: session.spaceId,
        } as unknown as Host[2],
      );
      try {
        const dispatch = host.jobHandlers["goal.recover"]!;
        if (mode === "unrecognized") {
          // A newer producer's payload reaches the untyped queue boundary.
          const future = JSON.parse(JSON.stringify({ ...payload, version: 2 }));
          return await dispatch(future);
        }
        await dispatch(payload);
      } finally {
        host.disposeGoalWakes();
      }
    };
    await recover(true);
    const original = await effects();
    expect(original).toEqual([{ receipt: expect.any(String) }]);
    const responsibility = async () => {
      const current = await system.goal.findUniqueOrThrow({
        where: { id: goalId, spaceId: session.spaceId },
      });
      const member = await system.spaceMember.findFirst({
        where: { id: current.membershipId, userId: current.ownerId, spaceId: session.spaceId },
      });
      if (!member) throw new Error("Uncertain delivery has no responsible Space member");
      return {
        owner: member.userId,
        membershipId: member.id,
        backups: (
          await reader.pool.query<{ key: string }>(
            "SELECT key FROM graphile_worker._private_jobs WHERE key = $1 AND attempts < max_attempts",
            [key],
          )
        ).rows,
      };
    };
    const expected = { owner: session.userId, membershipId, backups: [{ key }] };
    expect(await responsibility()).toEqual(expected);
    const held = await read();
    expect(held).toMatchObject({ state: "uncertain", attempt: 1n, receiptRef: null });
    let errors = 0;
    let ready = false;
    const missingReceipt = vi.fn<Lookup>(async ({ idempotencyKey }) => {
      expect(idempotencyKey).toBe(sendKey);
      if (++errors <= 2) throw new Error("temporary lookup outage");
      return undefined;
    });
    await closeProducers((request) => (ready ? lookup(request) : missingReceipt(request)));
    expect(await read()).toEqual(held);
    expect(await responsibility()).toEqual(expected);
    for (const mode of ["previous", "unrecognized"] as const) {
      await expect(
        recover(false, lookup, mode),
        "An incompatible consumer must hold the original delivery",
      ).rejects.toMatchObject({
        name: "RetryJobLaterError",
        held: true,
      });
      expect(await read()).toEqual(held);
      expect(await responsibility()).toEqual(expected);
      expect(lookup).not.toHaveBeenCalled();
      expect(send).toHaveBeenCalledOnce();
      expect(await effects()).toEqual(original);
    }
    const currentGoal = await system.goal.findUniqueOrThrow({ where: { id: goalId } });
    const query = {
      goalId,
      actionId: row.actionId,
      commandId: randomUUID(),
      resolution: "query",
      expectedRevision: String(currentGoal.revision),
    };
    await rpc(
      "goals/review",
      { ...query, expectedRevision: String(currentGoal.revision - 1n) },
      409,
    );
    expect(missingReceipt).not.toHaveBeenCalled();
    const committed = async () =>
      (
        await reader.pool.query(
          "SELECT id,run_at,attempts,last_error,payload FROM graphile_worker._private_jobs WHERE key=$1",
          [key],
        )
      ).rows;
    const initialBackup = await committed();
    expect(initialBackup).toHaveLength(1);
    for (let retry = 0; retry < 3; retry++) {
      expect(await rpc("goals/review", query)).toMatchObject({ delivery: "uncertain" });
      expect(missingReceipt).toHaveBeenCalledTimes(retry + 1);
      expect(await read()).toEqual(held);
      expect(await committed()).toEqual(initialBackup);
      expect(await responsibility()).toEqual(expected);
      expect(await effects()).toEqual(original);
    }
    ready = true;
    for (let retry = 0; retry < 2; retry++) {
      expect(await rpc("goals/review", query)).toMatchObject({ delivery: "accepted" });
      expect(await committed()).toEqual([]);
    }
    const channel = await system.messagingOutbound.findUniqueOrThrow({
      where: { idempotencyKey: sendKey },
    });
    expect(channel.providerHandle).toBe(original[0]?.receipt);
    expect(await read()).toMatchObject({
      state: "accepted",
      attempt: 1n,
      receiptRef: channel.id,
    });
    expect(lookup).toHaveBeenCalledOnce();
    expect(send).toHaveBeenCalledOnce();
    expect(await effects()).toEqual(original);

    expect(missingReceipt).toHaveBeenCalledTimes(3);
    return goalId;
  } finally {
    await receiver.pool.query(`DROP TABLE IF EXISTS "${table}"`);
    await jobs.close();
    await Promise.all([
      db.prisma.$disconnect(),
      reader.prisma.$disconnect(),
      receiver.prisma.$disconnect(),
    ]);
    await Promise.all([db.pool.end(), reader.pool.end(), receiver.pool.end()]);
  }
}
