import { createHash, randomUUID } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { hostname, tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import type { MessagingSurface } from "@rakazo/adapter-kit";
import { goalJobKey } from "@rakazo/adapter-kit";
import {
  createRunRuntime,
  GraphileJobPublisher,
  InMemoryRealtimeFanout,
  LocalArtifactStore,
  runRuntimeEnvFromProcess,
  submitGoalAnswer,
} from "@rakazo/adapters";
import { createPageIngest } from "@rakazo/adapters/goal-replay";
import { deliveryKey } from "@rakazo/core";
import { deferred } from "@rakazo/core/test-async";
import type { GoalBudgetRequest, GoalTraceScope } from "@rakazo/db";
import {
  asSystem,
  contentEncryptionOf,
  createDb,
  createGoalBudgetService,
  createThreadEvents,
  deliveryWorkId,
  provisionMessagingIdentity,
  readBudgetView,
  runAsSystem,
  runAsTenant,
  THREAD_LOCK_TRANSACTION_OPTIONS,
  traceGoal,
} from "@rakazo/db";
import { readGoal } from "@rakazo/db/goal-queries";
import { prepareQuoteSnapshotKeys, storeQuoteSnapshotIn } from "@rakazo/db/goal-quote-snapshot";
import { expect, it, vi } from "vitest";

const databaseUrl = process.env.DATABASE_URL;
type Compare = NonNullable<
  NonNullable<ReturnType<typeof createRunRuntime>["goal"]>["compareModel"]
>;
type Held = NonNullable<Parameters<ReturnType<typeof createGoalBudgetService>["reserve"]>[1]>;
type OfflineHost = NonNullable<Params[2]["goalOfflineHost"]>;
type Response = NonNullable<
  NonNullable<OfflineHost["nextClaim"]>["comparisons"]
>[number]["respond"];
type Session = GoalTraceScope & { callId: string };

async function raceForBudget(
  writer: ReturnType<typeof createDb>,
  reader: ReturnType<typeof createDb>,
  scope: GoalTraceScope,
  sibling: Session,
  held: Held,
  compare: Compare,
  calls: string[],
  transmissions: string[],
  input: Omit<GoalBudgetRequest, "callId">,
) {
  const { goalId } = scope;
  const service = createGoalBudgetService(writer.prisma);
  const clock = async () =>
    (await asSystem(reader.prisma).$queryRaw<[{ now: Date }]>`SELECT clock_timestamp() AS now`)[0]
      .now;
  function read(scope: GoalTraceScope, attemptKey: string, tenant = scope) {
    return runAsTenant(tenant, () =>
      reader.prisma.$transaction(
        async (tx) => {
          await tx.$executeRaw`SET TRANSACTION READ ONLY`;
          return traceGoal(tx, scope, { kind: "budget_wait", attemptKey });
        },
        { isolationLevel: "RepeatableRead" },
      ),
    );
  }

  const invoke = (callId: string) => runAsTenant(scope, () => compare(callId));
  expect(await invoke(randomUUID())).toEqual({ kind: "wait" });
  expect(transmissions).toEqual([]);
  const results = await Promise.all(calls.map(invoke));
  expect(results.map((r) => r.kind).sort()).toEqual(["budget_wait", "sent"]);
  const losing = results.findIndex((r) => r.kind === "budget_wait");
  const attemptKey = calls[losing]!;
  const winnerKey = calls[1 - losing]!;
  expect(results[losing]).toMatchObject({ attemptKey, reason: "insufficient_budget" });
  expect(results[1 - losing]).toMatchObject({ producerCallId: winnerKey });
  expect(transmissions).toEqual([winnerKey]);
  const denial = await read(scope, attemptKey);
  expect(denial).toMatchObject({
    kind: "budget_wait",
    attemptKey,
    refusal: { reason: "insufficient_budget" },
  });
  expect(await invoke(attemptKey)).toEqual(results[losing]);
  expect(await invoke(winnerKey)).toEqual({ kind: "wait" });
  expect(transmissions).toEqual([winnerKey]);
  const winner = { ...input, callId: winnerKey };
  const view = (startsAt: Date) =>
    runAsTenant(scope, () =>
      reader.prisma.$transaction((tx) =>
        readBudgetView(tx, scope, { startsAt: startsAt.toISOString() }, input.payerRef),
      ),
    );
  const original = await view(input.window.startsAt);
  expect(original).toMatchObject({ held: 8n, spent: 0n, available: 2n, unknownCount: 2 });
  // The delayed bill must land in the original window, even when a new one is active.
  const boundary = input.window.endsAt;
  await delay(Math.max(0, boundary.getTime() - (await clock()).getTime() + 25));
  expect((await clock()).getTime()).toBeGreaterThanOrEqual(boundary.getTime());
  const next = {
    ...input,
    callId: randomUUID(),
    window: { ...input.window, startsAt: boundary, endsAt: new Date(boundary.getTime() + 60000) },
  };
  expect(await runAsTenant(scope, () => service.reserve(next, held))).toMatchObject({
    code: "held",
    replayed: false,
  });
  const fresh = await view(boundary);
  expect(fresh).toMatchObject({ held: 4n, spent: 0n, available: 6n, unknownCount: 0 });
  await expect(
    runAsTenant(scope, () => service.settle({ ...winner, payerRef: "different" }, 11n)),
  ).rejects.toMatchObject({ code: "attribution_mismatch" });
  expect(await view(input.window.startsAt)).toEqual(original);
  const settle = () => runAsTenant(scope, () => service.settle(winner, 11n));
  const settlement = await settle();
  expect(settlement).toMatchObject({
    code: "settled",
    callId: winnerKey,
    payerRef: input.payerRef,
    actualMicros: 11n,
  });
  if (settlement.code !== "settled") throw new Error("Expected settlement");
  expect(new Date(settlement.startsAt)).toEqual(input.window.startsAt);
  expect(await settle()).toEqual(settlement);
  expect(await view(input.window.startsAt)).toMatchObject({
    held: 4n,
    spent: 11n,
    available: 0n,
    unknownCount: 1,
    estimateDifference: 7n,
  });
  expect(await view(boundary)).toEqual(fresh);
  expect(await invoke(attemptKey)).toEqual(results[losing]);
  expect(transmissions).toEqual([winnerKey]);
  expect(
    await asSystem(reader.prisma).usageRecord.findUniqueOrThrow({ where: { callId: winnerKey } }),
  ).toMatchObject({
    runId: input.runId,
    costSource: "goal-measured",
    costUsd: 0.000011,
    pricingVersion: input.priceVersion,
  });

  expect(await read(scope, attemptKey)).toEqual(denial);
  expect(await read(scope, calls[1 - losing]!)).toEqual({
    kind: "broken",
    at: "journal",
    key: "attemptKey",
    reason: "missing",
  });
  expect(sibling.goalId).not.toBe(goalId);
  expect(await read(sibling, attemptKey)).toEqual({
    kind: "broken",
    at: "journal",
    key: "attemptKey",
    reason: "missing",
  });
  await expect(read(scope, attemptKey, sibling)).rejects.toThrow(/^Resource not found$/);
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

type Params = Parameters<typeof createRunRuntime>;
const testOwner = it.runIf(process.env.VERIFY_DATABASE === "1" && databaseUrl);

testOwner(
  "traces only the losing attempt and keeps the late bill in its original window",
  async () => {
    const foreign = await ownerRun("withdrawn");
    if (!foreign) throw new Error("Missing a distinct goal");
    await ownerRun("budget", foreign);
  },
  90000,
);
testOwner(
  "ties the delivery to its producing call, not a sibling or a different goal",
  async () => {
    const foreign = await ownerRun("rebound");
    if (!foreign) throw new Error("Missing a distinct goal");
    await ownerRun("enabled", foreign);
  },
  90000,
);
testOwner(
  "does not deliver an owner result after the artifact changes",
  async () => {
    await ownerRun("newer");
  },
  90000,
);

testOwner.each(["timeout", "revoke"] as const)(
  "binds comparison input and aborts the in-flight request (%s)",
  async (mode) => {
    await ownerRun(mode);
  },
  60000,
);
async function ownerRun(
  grant: "enabled" | "withdrawn" | "rebound" | "newer" | "budget" | "timeout" | "revoke",
  foreign?: Session,
): Promise<Session | undefined> {
  const dir = await mkdtemp(join(tmpdir(), "goal-owner-delivery-"));
  const writer = createDb(databaseUrl!, { encryptContent: true });
  const reader = createDb(databaseUrl!, { encryptContent: true });
  const receiver = createDb(process.env.DATABASE_MIGRATION_URL!);
  const realtime = new InMemoryRealtimeFanout();
  const jobs = new GraphileJobPublisher(writer.pool);
  const table = `original_receipt_${randomUUID().replaceAll("-", "")}`;
  try {
    const prisma = writer.prisma;
    const system = asSystem(prisma);

    const goalId = randomUUID();
    const address = `goal-claim-${goalId}@example.test`;
    const chat = await runAsSystem("goal claim fixture", () =>
      provisionMessagingIdentity(prisma, { provider: "email", address }),
    );
    const membership = await system.spaceMember.findFirstOrThrow({
      where: { spaceId: chat.spaceId, userId: chat.userId },
    });
    const identity = await system.messagingIdentity.findFirstOrThrow({
      where: { botId: chat.botId, userId: chat.userId },
    });
    const thread = await system.thread.upsert({
      where: { memberBotId_memberUserId: { memberBotId: chat.botId, memberUserId: chat.userId } },
      create: {
        spaceId: chat.spaceId,
        userId: chat.userId,
        memberBotId: chat.botId,
        memberUserId: chat.userId,
      },
      update: {},
    });
    const destination = {
      id: identity.id,
      address,
      provider: identity.provider,
      installationId: identity.installationId,
    };
    const db = system,
      inspect = asSystem(reader.prisma);
    const { botId, userId, spaceId } = chat;
    const threadId = thread.id;
    const tenant = { spaceId, userId },
      memberId = membership.id,
      sourceId = randomUUID();
    const artifactId = randomUUID();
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
    const payloadRef = `${artifactId}@1`;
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
    // Hold the external file read to let another metered call finish on this
    // still-active Run. The bytes always come from the real artifact store.
    const competing =
      grant === "enabled" || grant === "budget" || grant === "timeout" || grant === "revoke";
    const reading = deferred<void>();
    const resume = deferred<void>();
    const artifacts = new (class extends LocalArtifactStore {
      override async getBounded(...args: Parameters<LocalArtifactStore["getBounded"]>) {
        const data = await super.getBounded(...args);
        if (competing) {
          reading.resolve();
          await resume.promise;
        }
        return data;
      }
    })(dir);
    const blob = await artifacts.put(
      { bytes, mimeType: "text/plain", name: "brief" },
      { operationId: runId, traceId: runId, ...tenant, signal: new AbortController().signal },
    );
    const artifact = await db.artifact.create({
      data: {
        ...tenant,
        botId,
        runId,
        id: artifactId,
        memberUserId: userId,
        name: "brief",
        mimeType: "text/plain",
        size: bytes.length,
        hash: payloadHash,
        storageKey: blob.id,
      },
    });
    const clock = (await inspect.$queryRaw<[{ now: Date }]>`SELECT clock_timestamp() AS now`)[0]
      .now;
    const boundary = new Date(grant === "budget" ? clock.getTime() + 15000 : 8e12);
    const metering = {
      payerRef: spaceId,
      fundingSource: "operator",
      priceVersion: "fixture-price",
      upperMicros: 4n,
      window: { startsAt: new Date(0), endsAt: boundary, capMicros: 10n, currency: "USD" },
    };
    const siblingId = randomUUID();
    const calls = grant === "budget" ? [randomUUID(), randomUUID()] : [siblingId];
    const transmissions: string[] = [];
    const aborted = vi.fn();
    const transmitted = deferred<void>();
    const authorization = new AbortController();
    const respond: Response = async ({
      callId,
      input,
      model,
      provider,
      signal,
      maxOutputTokens,
    }) => {
      expect(input).toBe("24500000");
      expect({ model, provider, maxOutputTokens }).toEqual({
        model: "offline-fixture",
        provider: "faux",
        maxOutputTokens: 128,
      });
      expect(signal.aborted).toBe(false);
      transmissions.push(callId);
      transmitted.resolve();
      if (grant === "timeout" || grant === "revoke") {
        await new Promise<void>((resolve) =>
          signal.addEventListener(
            "abort",
            () => {
              aborted(callId);
              resolve();
            },
            { once: true },
          ),
        );
      }
      return "Comparison result";
    };
    const comparisons = calls.map((callId) => ({ callId, respond, signal: authorization.signal }));
    const host = {
      currentOfflineMetering: new Map([
        [JSON.stringify([spaceId, goalId, "offline-fixture"]), structuredClone(metering)],
      ]),
      limits: { maxOutputTokens: 128, timeoutMs: grant === "timeout" ? 2000 : 15000 },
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
        comparisons: competing ? comparisons : undefined,
        quoteDraftKeys: writer.contentKeys,
      },
      ownerDelivery: {
        kind: "owner-delivery",
        goalId,
        spaceId,
        ownerId: userId,
        membershipId: memberId,
        botId,
        runId,
        grantEpoch: "1",
        recipientKey: identity.id,
        artifactId,
        contentDigest: artifact.hash,
        expiresAt: new Date(Date.now() + 300000).toISOString().replace(/\.\d{3}Z$/, "Z"),
      },
    };
    const key = deliveryKey(goalId, "1", identity.id, "external");
    const sendKey = `goal-delivery:${key}`;
    await receiver.pool.query(
      `CREATE TABLE "${table}" (send_key text NOT NULL, receipt uuid NOT NULL)`,
    );
    const effects = async () =>
      (
        await receiver.pool.query<{ receipt: string }>(
          `SELECT receipt FROM "${table}" WHERE send_key=$1`,
          [sendKey],
        )
      ).rows;
    const send = vi.fn<MessagingSurface["sendToThread"]>(async ({ idempotencyKey }) => {
      expect(idempotencyKey).toBe(sendKey);
      expect((await inspect.run.findUniqueOrThrow({ where: { id: runId } })).status).toBe(
        "completed",
      );
      await receiver.pool.query(`INSERT INTO "${table}" VALUES ($1,$2)`, [sendKey, randomUUID()]);
      throw new Error("Offline receiver committed before the reply was lost");
    });
    const lookup = vi.fn<NonNullable<Params[2]["goalDeliveryReceiptLookup"]>>(async (request) => {
      expect(request).toEqual({ idempotencyKey: sendKey, destination });
      const [match, duplicate] = await effects();
      return match && !duplicate
        ? { providerHandle: match.receipt, status: "accepted" }
        : undefined;
    });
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
    const runtime = (goalOfflineHost?: typeof host) =>
      createRunRuntime(runRuntimeEnvFromProcess({ NODE_ENV: "test", DATA_DIR: dir }), services, {
        ...deps,
        goalOfflineHost,
        goalTrialDeliverySpaceId: spaceId,
        messaging: offlineGoalMessaging(send, `dm-${goalId}`),
        goalDeliveryReceiptLookup: lookup,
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
      } as unknown as Params[2]);

    let trial = runtime(host);
    try {
      const attempts = trial.goal;
      if (!attempts) throw new Error("Missing authorized host");
      const started = attempts.startAttempt({ runId, batchId, generation: "1", backupKey });
      if (competing) {
        try {
          await Promise.race([
            reading.promise,
            started.then(() => {
              throw new Error("Owner result was not read");
            }),
          ]);
          const compare = attempts.compareModel;
          if (!compare) throw new Error("Missing authorized offline comparisons");
          const { source, ...binding } = host.nextClaim.scope;
          const attempt = await inspect.attempt.findFirstOrThrow({
            where: { runId, fence: binding.fence, status: "running" },
          });
          const held = { ...binding, ...source, attemptId: attempt.id };
          const input = {
            ...tenant,
            goalId,
            runId,
            ...metering,
            fundingSource: "operator" as const,
            provider: "faux",
            model: "offline-fixture",
          };
          if (grant === "timeout" || grant === "revoke") {
            const change = randomUUID();
            comparisons.push({ callId: change, respond, signal: authorization.signal });
            const run = (id: string) => runAsTenant(tenant, () => compare(id));
            expect(await run(change)).toEqual({ kind: "wait" });
            host.limits.maxOutputTokens++;
            expect(await run(siblingId)).toEqual({ kind: "wait" });
            host.limits.maxOutputTokens--;
            expect(await inspect.usageRecord.count({ where: { runId } })).toBe(1);
            expect(transmissions).toEqual([]);
            const pending = run(siblingId);
            if (grant === "revoke") {
              await Promise.race([
                transmitted.promise,
                pending.then(() => {
                  throw new Error("Comparison was not sent");
                }),
              ]);
              authorization.abort();
              expect(aborted.mock.calls).toEqual([[siblingId]]);
            }
            expect(await pending).toEqual({ kind: "wait" });
            expect(aborted.mock.calls).toEqual([[siblingId]]);
            expect(await run(siblingId)).toEqual({ kind: "wait" });
            expect(transmissions).toEqual([siblingId]);
            expect(
              await inspect.goalReservation.findUniqueOrThrow({ where: { callId: siblingId } }),
            ).toMatchObject({ state: "unknown", actualMicros: null });
          } else if (grant === "budget") {
            if (!foreign) throw new Error("Missing separate tenant");
            await raceForBudget(
              writer,
              reader,
              { ...tenant, goalId },
              foreign,
              held,
              compare,
              calls,
              transmissions,
              input,
            );
          } else {
            const second = { ...input, callId: siblingId };
            const dispatched = await runAsTenant(tenant, () => compare(siblingId));
            expect(dispatched).toMatchObject({
              kind: "sent",
              producerCallId: siblingId,
              summary: "Comparison result",
            });
            expect(transmissions).toEqual([siblingId]);
            await runAsTenant(tenant, () => createGoalBudgetService(prisma).settle(second, 1n));
          }
        } finally {
          resume.resolve();
          await started;
        }
        expect(await runAsTenant(tenant, () => attempts.compareModel!(calls[0]!))).toEqual({
          kind: "wait",
        });
      } else await started;
      if (grant === "budget" || grant === "timeout" || grant === "revoke") {
        expect(send).not.toHaveBeenCalled();
        return;
      }
      expect(await inspect.goal.findUniqueOrThrow({ where: { id: goalId } })).toMatchObject({
        phase: "waiting_input",
      });
      expect(await effects()).toEqual([]);
      const session = { ...tenant, goalId };
      const view = (scope: Parameters<typeof readGoal>[5]) =>
        runAsTenant(tenant, () =>
          reader.prisma.$transaction(
            (tx) =>
              readGoal(tx, tenant, goalId, undefined, contentEncryptionOf(reader.prisma), scope),
            THREAD_LOCK_TRANSACTION_OPTIONS,
          ),
        );
      const scope = attempts.approvalScope;
      if (!scope || !("recipientKey" in scope)) throw new Error("Missing owner delivery scope");
      const current = await view(scope);
      if (current.unchanged || !current.snapshot.pendingApproval)
        throw new Error("Missing approval card");
      const card = current.snapshot.pendingApproval;
      expect(card.runId).toBe(runId);
      expect(JSON.parse(card.preview)).toMatchObject({
        destination: { id: identity.id, label: address },
        artifact: { name: "brief", version: 1 },
        amount: { micros: "0", currency: "USD" },
      });
      const command = {
        goalId,
        runId,
        actionId: card.actionId,
        messageId: card.messageId,
        previewDigest: card.previewDigest,
        approvalVersion: card.approvalVersion,
        decision: "approve" as const,
        commandId: randomUUID(),
      };
      const startAttempt = vi.fn(async (intent: Parameters<typeof attempts.startAttempt>[0]) => {
        if (grant === "rebound") {
          await db.messagingIdentity.update({
            where: { id: identity.id },
            data: { address: `elsewhere-${goalId}@example.test` },
          });
        }
        if (grant === "newer") {
          await db.artifact.create({
            data: {
              ...tenant,
              botId,
              runId,
              memberUserId: userId,
              name: "revised",
              mimeType: "text/plain",
              size: bytes.length,
              hash: payloadHash,
              storageKey: blob.id,
              rootArtifactId: artifactId,
              version: 2,
            },
          });
        }
        if (grant === "withdrawn") {
          trial.disposeGoalWakes();
          trial = runtime();
          if (!trial.goal) throw new Error("Missing restart host");
          return trial.goal.startAttempt(intent);
        }
        return attempts.startAttempt(intent);
      });
      const answer = (approvalScope: typeof attempts.approvalScope) =>
        submitGoalAnswer(
          {
            jobs,
            approvalScope,
            async prepareContentKeys(spaceId) {
              await contentEncryptionOf(prisma)?.ring.all(spaceId);
            },
            transaction: (owner, work) =>
              runAsTenant(owner, () => prisma.$transaction(work, THREAD_LOCK_TRANSACTION_OPTIONS)),
            startAttempt,
          },
          tenant,
          command,
        );
      const absent = await view(undefined);
      expect(absent.unchanged || absent.snapshot.pendingApproval).toBeFalsy();
      const wrong = { ...scope, recipientKey: randomUUID() };
      const hidden = await view(wrong);
      expect(hidden.unchanged || hidden.snapshot.pendingApproval).toBeFalsy();
      await expect(answer(wrong)).rejects.toMatchObject({ code: "invalidated" });
      await expect(answer(undefined)).rejects.toMatchObject({ code: "invalidated" });
      await expect(answer({ ...scope, grantEpoch: "2" })).rejects.toMatchObject({
        code: "invalidated",
      });
      await expect(answer({ ...scope, artifactId: randomUUID() })).rejects.toMatchObject({
        code: "invalidated",
      });
      expect(send).not.toHaveBeenCalled();
      expect(startAttempt).not.toHaveBeenCalled();
      expect(await inspect.goalAction.count({ where: { goalId, state: "pending" } })).toBe(1);
      expect(await inspect.goalOutbox.count({ where: { goalId } })).toBe(0);
      const usage = await inspect.usageRecord.findMany({ where: { runId } });
      expect(usage).toHaveLength(grant === "enabled" ? 2 : 1);
      const measured = usage.find((row) => row.callId !== siblingId);
      if (!measured?.callId) throw new Error("No model record");
      const call = {
        ...session,
        runId,
        callId: measured.callId,
        provider: measured.provider,
        model: measured.model,
        payerRef: metering.payerRef,
        priceVersion: metering.priceVersion,
        upperMicros: 4n,
        fundingSource: "operator" as const,
      };
      await runAsTenant(tenant, () => createGoalBudgetService(prisma).settle(call, 3n));
      const first = await answer(scope);
      expect(first.receipt).toMatchObject({ runId, decision: "approve" });
      expect(startAttempt).toHaveBeenCalledExactlyOnceWith(
        expect.objectContaining({ runId, batchId }),
      );
      await expect(startAttempt.mock.results[0]!.value).resolves.toBeUndefined();
      if (grant !== "enabled") {
        expect(await inspect.goalAction.count({ where: { goalId, state: "approved" } })).toBe(1);
        expect(await inspect.goalOutbox.count({ where: { goalId, channel: "external" } })).toBe(0);
        expect(await effects()).toEqual([]);
        expect(send).not.toHaveBeenCalled();
        expect(lookup).not.toHaveBeenCalled();
        expect(await inspect.run.findUniqueOrThrow({ where: { id: runId } })).toMatchObject({
          status: "queued",
        });
        return { ...session, callId: measured.callId };
      }
      const read = () =>
        inspect.goalOutbox.findFirstOrThrow({ where: { goalId, channel: "external" } });
      await vi.waitFor(async () => expect(await effects()).toHaveLength(1), { timeout: 10000 });
      expect(await read()).toMatchObject({ state: "uncertain", attempt: 1n });
      expect(await inspect.usageRecord.count({ where: { runId } })).toBe(2);
      const original = await effects();
      const delivery = { deliveryKey: key, recipientKey: identity.id, channel: "external" };
      const payload = goalJobKey({
        stage: "delivery",
        workId: deliveryWorkId(goalId, key),
        generation: "1",
      }).payload;
      await trial.jobHandlers["goal.recover"]!(payload);
      await trial.jobHandlers["goal.recover"]!(payload);
      expect((await answer(scope)).receipt).toEqual(first.receipt);
      expect(send).toHaveBeenCalledOnce();
      expect(lookup).toHaveBeenCalledOnce();
      expect(await effects()).toEqual(original);
      const channel = await inspect.messagingOutbound.findUniqueOrThrow({
        where: { idempotencyKey: sendKey },
      });
      expect(channel.providerHandle).toBe(original[0]!.receipt);
      expect(await read()).toMatchObject({ state: "accepted", receiptRef: channel.id });
      const trace = (callId: string, request = delivery) =>
        runAsTenant(tenant, () =>
          reader.prisma.$transaction(
            async (tx) => {
              await tx.$executeRaw`SET TRANSACTION READ ONLY`;
              return traceGoal(tx, session, { kind: "delivery", delivery: request, callId });
            },
            { isolationLevel: "RepeatableRead" },
          ),
        );
      expect(await trace(call.callId)).toMatchObject({
        kind: "chain",
        approval: { op: "approve" },
        inputs: [{ version: payloadRef }],
        journal: [{ commandKey: command.commandId }],
        reservation: { op: "settled" },
        usage: { op: "measured", reference: measured.id },
        delivery: { op: "accepted", reference: channel.id },
      });
      if (!foreign || foreign.goalId === goalId) throw new Error("Missing a different paid goal");
      expect(
        await inspect.usageRecord.findUniqueOrThrow({ where: { callId: siblingId } }),
      ).toMatchObject({ runId, costSource: "goal-measured" });
      for (const otherCall of [siblingId, foreign.callId]) {
        expect(otherCall).not.toBe(call.callId);
        expect(await trace(otherCall)).toMatchObject({
          kind: "broken",
          at: "reservation",
          key: "callId",
          reason: "mismatch",
        });
      }
      expect(await trace(call.callId, { ...delivery, deliveryKey: randomUUID() })).toMatchObject({
        kind: "broken",
        at: "delivery",
        key: "deliveryKey",
        reason: "missing",
      });
      expect(ordinary).not.toHaveBeenCalled();
    } finally {
      trial.disposeGoalWakes();
    }
  } finally {
    await receiver.pool.query(`DROP TABLE IF EXISTS "${table}"`);
    await jobs.close();
    await realtime.close();
    for (const db of [writer, reader, receiver]) {
      await db.prisma.$disconnect();
      await db.pool.end();
    }
    await rm(dir, { recursive: true, force: true });
  }
}
