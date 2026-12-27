import { createHash, randomUUID } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { hostname, tmpdir } from "node:os";
import { join } from "node:path";
import {
  createModels,
  fauxAssistantMessage,
  fauxProvider,
  fauxToolCall,
} from "@earendil-works/pi-ai";
import {
  asSystem,
  createDb,
  createGoalBudgetService,
  createThreadEvents,
  lockGoalForWork,
  provisionMessagingIdentity,
  receiveIn,
  runAsSystem,
  runAsTenant,
} from "@rakazo/db";
import { readPrivateGoalDraft } from "@rakazo/db/goal-private-draft";
import { prepareQuoteSnapshotKeys, storeQuoteSnapshotIn } from "@rakazo/db/goal-quote-snapshot";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { normalize } from "../../goals/envelope.js";
import type { GoalOfflineHost } from "../../goals/model-trial-input.js";
import { offlineMeteringKey, prepareGoalModelTrialInput } from "../../goals/model-trial-input.js";
import { createStartBatch } from "../../goals/start-batch.js";
import { createGoalToolResolver } from "../../goals/tool-service.js";
import { InMemoryRealtimeFanout } from "../../notifications/realtime.js";
import { LocalArtifactStore } from "../../storage/artifacts.js";
import type { ExecutorDeps } from "../executor/executor-deps.js";
import { startAttempt } from "../lifecycle/run-attempt.js";
import { claimRun } from "../lifecycle/run-lifecycle.js";
import { runGoalModelTurn } from "../turn/run-model-turn.js";
import { GraphileJobPublisher } from "../wakeups/wakeup.js";
import { createRunRuntime } from "./run-runtime.js";

type Params = Parameters<typeof createRunRuntime>;
const url = process.env.DATABASE_URL;
const summary = 'A new quote. {"producerCallId":"untrusted"}';
const workerId = `${hostname()}:${process.pid}`;
const realtime = new InMemoryRealtimeFanout();

describe.runIf(process.env.VERIFY_DATABASE === "1" && url)(
  "bounded goal model turn (PostgreSQL)",
  () => {
    let writer: ReturnType<typeof createDb>;
    let reader: typeof writer;
    let jobs: GraphileJobPublisher;
    let dir: string;
    const spaces: string[] = [];
    const users: string[] = [];
    const addresses: string[] = [];
    const backups: string[] = [];

    beforeAll(async () => {
      writer = createDb(url!, { encryptContent: true });
      reader = createDb(url!);
      jobs = new GraphileJobPublisher(writer.pool);
      dir = await mkdtemp(join(tmpdir(), "offline-goal-"));
    });

    afterAll(async () => {
      try {
        for (const key of backups) await jobs.cancel(key);
        const db = asSystem(writer.prisma);
        await db.usageRecord.deleteMany({ where: { spaceId: { in: spaces } } });
        await db.goal.deleteMany({ where: { spaceId: { in: spaces } } });
        await db.messagingIdentity.deleteMany({ where: { address: { in: addresses } } });
        await db.organization.deleteMany({ where: { id: { in: spaces } } });
        await db.user.deleteMany({ where: { id: { in: users } } });
      } finally {
        await jobs.close();
        await realtime.close();

        for (const db of [writer, reader]) {
          await db.prisma.$disconnect();
          await db.pool.end();
        }
        await rm(dir, { recursive: true, force: true });
      }
    });

    async function fixture() {
      const address = `${randomUUID()}@example.test`;
      const { spaceId, userId, botId } = await runAsSystem("seed a private goal trial", () =>
        provisionMessagingIdentity(writer.prisma, { provider: "email", address }),
      );
      spaces.push(spaceId);
      users.push(userId);
      addresses.push(address);
      const db = asSystem(writer.prisma);
      const inspect = asSystem(reader.prisma);
      const { id: memberId } = await db.spaceMember.findFirstOrThrow({
        where: { spaceId, userId },
      });
      const { id: threadId } = await db.thread.create({
        data: { spaceId, userId, memberUserId: userId, memberBotId: botId },
      });
      const goalId = randomUUID();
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
      const { id: bindingRef } = await db.connection.create({
        data: {
          spaceId,
          userId,
          connectorId: "mail",
          provider: "imap",
          displayName: "Inbox",
          status: "connected",
        },
      });
      const sourceId = randomUUID();
      await db.goalSource.create({ data: { goalId, sourceId, bindingRef, mode: "append" } });
      const keys = await runAsSystem("prepare a quote", () =>
        prepareQuoteSnapshotKeys(writer.prisma, spaceId, "write"),
      );
      const bytes = Buffer.from("A synthetic report");
      const binding = { goalId, sourceId, epoch: "1" };
      const open = async (id: string, quoteMicros = "24500000") => {
        const envelope = normalize(
          { ...binding, verified: true, mode: "append" },
          { id, body: bytes.toString() },
        );
        const opened = await runAsSystem("accept the quote and start a real batch", () =>
          writer.prisma.$transaction(async (tx) => {
            await lockGoalForWork(tx, goalId);
            const accepted = await receiveIn(tx, binding, envelope);
            if (accepted.code !== "accepted") throw new Error("missing input");
            const { seq } = accepted;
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
                eventKey: envelope.eventKey,
                payloadHash: envelope.payloadHash,
              },
              { quoteMicros, currency: "USD", quoteVersion: String(seq) },
            );
            const batch = await createStartBatch(jobs).startBatchIn(tx, {
              goalId,
              eventKey: envelope.eventKey,
              generation: "1",
              stage: "attempt",
            });
            if (!("runId" in batch)) throw new Error("no batch");
            return { ...batch, seq };
          }),
        );
        backups.push(opened.backupKey);
        const { runId, seq } = opened;
        const { batchId } = await inspect.goalBatch.findUniqueOrThrow({ where: { runId } });
        const scope = {
          goalId,
          spaceId,
          userId,
          memberId,
          batchId,
          generation: 1n,
          grantEpoch: 1n,
          runId,
          workerId,
          fence: 1,
          source: {
            seq,
            stepKey: JSON.stringify([sourceId, "1", String(seq)]),
            payloadHash: envelope.payloadHash,
          },
        };
        const metering = {
          payerRef: spaceId,
          fundingSource: "operator" as const,
          priceVersion: "fixture-price",
          upperMicros: 4n,
          window: {
            startsAt: new Date(0),
            endsAt: new Date(8e12),
            capMicros: 10n,
            currency: "USD",
          },
        };
        const key = offlineMeteringKey(spaceId, goalId);
        const currentOfflineMetering = new Map([[key, structuredClone(metering)]]);
        const nextClaim = {
          kind: "offline" as const,
          scope,
          metering,
          fixtureResponse: summary,
          quoteDraftKeys: writer.contentKeys,
        };
        const host: GoalOfflineHost = {
          currentOfflineMetering,
          limits: { maxOutputTokens: 128, timeoutMs: 5000 },
          nextClaim,
        };
        const artifacts = new LocalArtifactStore(dir);
        const read = vi.fn(async () => {
          throw new Error("a sealed quote cannot use the fallback read");
        });
        const ordinary = vi.fn(async () => {
          throw new Error("goal input must not enter the ordinary model loop");
        });
        const run = async (extra: Partial<Params[2]> = {}) => {
          const runtime = createRunRuntime(
            {
              dataDir: dir,
              defaultProvider: "fake",
              defaultModel: "example",
              webOrigin: "http://localhost:5173",
              encryptionKey: "test-key",
            } as Params[0],
            { stack: { connector: {} }, integrationSettings: {} } as unknown as Params[1],
            {
              pageRevisionRuntime: {},
              billingEnabled: true,
              prisma: writer.prisma,
              jobs,
              events: createThreadEvents(writer.prisma, realtime),
              secrets: [],
              realtime,
              artifacts,
              runtime: { run: ordinary },
              goalOfflineHost: host,
              goalTrial: {
                spaceId,
                producer: 1,
                api: 1,
                worker: 1,
                allowedTools: ["read"],
                read,
                quoteKeys: writer.contentKeys,
              },
              ...extra,
            } as unknown as Params[2],
          );
          try {
            if (!runtime.goal) throw new Error("missing goal executor");
            await runtime.goal.startAttempt({
              runId,
              batchId,
              generation: "1",
              backupKey: opened.backupKey,
            });
          } finally {
            runtime.disposeGoalWakes();
          }
          expect(ordinary).not.toHaveBeenCalled();
          expect(read).not.toHaveBeenCalled();
        };
        async function proposal() {
          const group = await db.chatGroup.create({
            data: { spaceId, userId, name: "Team", members: { create: { botId } } },
          });
          await db.thread.create({ data: { spaceId, userId, groupId: group.id } });
          const blob = await artifacts.put(
            { bytes, mimeType: "text/plain", name: "brief" },
            {
              operationId: runId,
              traceId: runId,
              spaceId,
              userId,
              signal: new AbortController().signal,
            },
          );
          const artifact = await db.artifact.create({
            data: {
              spaceId,
              userId,
              botId,
              runId,
              groupId: group.id,
              name: "brief",
              mimeType: "text/plain",
              size: bytes.length,
              hash: createHash("sha256").update(bytes).digest("hex"),
              storageKey: blob.id,
            },
          });
          const resolveGoalTool = createGoalToolResolver(writer.prisma, jobs, {
            spaceId,
            proposal: async () => "ask",
            async send() {
              throw new Error("Must not dispatch without approval");
            },
            async authorizeRecovered() {
              throw new Error("unexpected recovery");
            },
            async readCurrentPolicy() {
              return null;
            },
          });
          return {
            goalOfflineHost: { ...host, resolveApproval: resolveGoalTool },
            heldApprovalProposal: {
              goalId,
              actionId: "post",
              grantEpoch: 1n,
              connectionVersion: 1n,
              inputs: [envelope.payloadRef!],
              connectionBindings: [{ sourceId, bindingRef }],
              groupId: group.id,
              message: "Report ready",
              attachmentInputRef: envelope.payloadRef!,
              artifactId: artifact.id,
              artifactVersion: artifact.version,
              contentDigest: artifact.hash,
              expiresAt: "2099-01-01T00:00:00Z",
              currency: "USD",
            },
          };
        }
        const reservations = () => inspect.goalReservation.findMany({ where: { goalId } });
        const usage = () => inspect.usageRecord.findMany({ where: { runId } });
        const goal = () => inspect.goal.findUniqueOrThrow({ where: { id: goalId } });
        return {
          db,
          inspect,
          goalId,
          goal,
          spaceId,
          userId,
          runId,
          run,
          scope,
          key,
          currentOfflineMetering,
          nextClaim,
          host,
          usage,
          reservations,
          open,
          proposal,
        };
      };
      return open("first");
    }

    it("uses one committed reservation and seals the candidate with its real producer call", async () => {
      const f = await fixture();
      await f.run();
      const usage = await f.usage();
      expect(usage).toHaveLength(1);
      const { callId } = usage[0]!;
      expect(callId).toMatch(/^goal-offline:/);
      expect(usage[0]).toMatchObject({
        runId: f.runId,
        pricingVersion: "fixture-price",
        fundingSource: "operator",
        spaceId: f.spaceId,
        userId: f.userId,
        model: "offline-fixture",
        costUsd: null,
      });
      expect(await f.reservations()).toMatchObject([
        { callId, state: "unknown", upperMicros: 4n, payerRef: f.spaceId },
      ]);
      expect(await f.goal()).toMatchObject({
        phase: "idle",
        resultVersion: 1n,
        checkpointVersion: 2n,
      });
      const interpretations = () =>
        f.inspect.goalPrivateDraft.findMany({
          where: { goalId: f.goalId, stepKey: { startsWith: "interpret:" } },
        });
      const drafts = await interpretations();
      expect(drafts).toHaveLength(1);
      const candidate = drafts[0]!;
      expect(candidate.contentCiphertext).not.toContain(summary);
      const owner = { spaceId: f.spaceId, userId: f.userId };
      const content = await runAsTenant(owner, () =>
        readPrivateGoalDraft(writer.prisma, writer.contentKeys, owner, {
          goalId: f.goalId,
          ref: candidate.ref,
        }),
      );
      expect(JSON.parse(content)).toEqual({
        source: f.scope.source.stepKey,
        summary,
        producerCallId: callId,
      });
      await f.run();
      expect(await f.usage()).toEqual(usage);
      expect(await interpretations()).toEqual(drafts);
      const next = await f.open("next");
      await next.run();
      expect(await next.usage()).toEqual([]);
      expect(await interpretations()).toEqual(drafts);
      expect(await next.goal()).toMatchObject({
        phase: "idle",
        resultVersion: 1n,
        checkpointVersion: 2n,
      });
      const changed = await f.open("changed", "24600000");
      await changed.run();
      expect(await changed.usage()).toHaveLength(1);
      expect(await changed.goal()).toMatchObject({ resultVersion: 2n, checkpointVersion: 4n });
    });

    it.each(["held", "consumed", "settled", "unproven"] as const)(
      "reclaims a crashed worker's budget only with proof of pre-dispatch interruption (%s)",
      async (mode) => {
        const f = await fixture();
        const { spaceId, userId, runId } = f;
        const owner = { spaceId, userId };
        const workerId = "former-worker";
        const row = await f.inspect.run.findUniqueOrThrow({ where: { id: runId } });
        const claimed = await runAsTenant(owner, () =>
          claimRun({ prisma: writer.prisma, jobs } as unknown as ExecutorDeps, row, workerId, {
            batchId: f.scope.batchId,
            generation: "1",
          }),
        );
        if (!claimed) throw new Error("missing initial lease");
        const attempt = await runAsTenant(owner, () =>
          startAttempt(writer.prisma, runId, { workerId, fence: claimed.fence }),
        );
        const { leaseExpiresAt } = await f.inspect.run.findUniqueOrThrow({ where: { id: runId } });
        if (!attempt || !leaseExpiresAt) throw new Error("missing initial attempt");
        const scope = { ...f.scope, workerId, fence: claimed.fence, attemptId: attempt.id };
        const model = await prepareGoalModelTrialInput(
          {
            prisma: writer.prisma,
            goalOfflineHost: f.host,
            goalModelTrial: { ...f.nextClaim, scope },
          },
          {
            scope,
            leaseExpiresAt,
            metering: f.nextClaim.metering,
            decision: { kind: "interpret", input: "24500000" },
          },
          new AbortController().signal,
        );
        if (!model) throw new Error("missing initial model");
        const budget = createGoalBudgetService(writer.prisma);
        const prior = await runAsTenant(owner, async () => {
          const hold = { ...scope, ...scope.source };
          const call =
            mode === "unproven"
              ? {
                  ...model.budget,
                  callId: budget.offlineCallId(runId, randomUUID(), scope.source.stepKey),
                }
              : { ...model.budget, model: "earlier-fixture", provider: "earlier-provider" };
          const reservation = await budget.reserve(call, mode === "unproven" ? undefined : hold);
          if (reservation.code !== "held" || reservation.replayed)
            throw new Error("missing initial reservation");
          if (mode === "held")
            await expect(budget.consume(call)).rejects.toMatchObject({ code: "stale" });
          if (mode === "consumed" || mode === "settled")
            expect(await budget.consume(call, hold)).toBe(true);
          if (mode === "settled") await budget.settle(call, 2n);
          return reservation;
        });
        // No cleanup from the previous process. A real claim must advance the fence and retire it.
        await f.db.run.update({ where: { id: runId }, data: { leaseExpiresAt: new Date(0) } });
        f.scope.fence++;
        f.nextClaim.metering.upperMicros = 7n;
        f.nextClaim.metering.priceVersion = "new-price";
        f.currentOfflineMetering.set(f.key, structuredClone(f.nextClaim.metering));
        await f.run();
        expect(
          await f.inspect.attempt.findUniqueOrThrow({ where: { id: attempt.id } }),
        ).toMatchObject({ status: "interrupted" });
        if (prior.releaseUnconsumed)
          expect(await runAsTenant(owner, prior.releaseUnconsumed)).toBe(false);
        const reservations = await f.reservations();
        if (mode === "held") {
          expect(await f.goal()).toMatchObject({ phase: "idle", resultVersion: 1n });
          expect(reservations).toHaveLength(2);
          expect(reservations).toEqual(
            expect.arrayContaining([
              expect.objectContaining({ callId: prior.callId, upperMicros: 4n, state: "released" }),
              expect.objectContaining({
                state: "unknown",
                upperMicros: 7n,
                priceVersion: "new-price",
              }),
            ]),
          );
          expect(
            await f.inspect.goalBudgetWindow.findFirstOrThrow({ where: { goalId: f.goalId } }),
          ).toMatchObject({ heldMicros: 7n, spentMicros: 0n });
        } else {
          expect(await f.goal()).toMatchObject({ phase: "waiting_resource", resultVersion: 0n });
          expect(reservations).toMatchObject([
            {
              callId: prior.callId,
              state: mode === "settled" ? "settled" : mode === "consumed" ? "unknown" : "held",
            },
          ]);
          expect(await f.usage()).toHaveLength(1);
        }
      },
    );

    it("rolls back a candidate when its quote cannot be committed", async () => {
      const f = await fixture();
      await f.db.goalPrivateDraft.create({
        data: {
          goalId: f.goalId,
          stepKey: f.scope.source.stepKey,
          grantEpoch: 1n,
          ref: `goal-draft:${randomUUID()}`,
          contentCiphertext: "conflicting-fixture",
        },
      });
      await expect(f.run()).rejects.toThrow("Run setup failed; retrying");
      expect(await f.reservations()).toMatchObject([{ state: "unknown" }]);
      expect(await f.inspect.goalPrivateDraft.count({ where: { goalId: f.goalId } })).toBe(1);
      expect(await f.inspect.goalCheckpoint.count({ where: { goalId: f.goalId } })).toBe(0);
      expect(await f.goal()).toMatchObject({ checkpointVersion: 0n, resultVersion: 0n });
    });

    it.each(["payer", "source", "lease", "limit", "missing", "attempt"] as const)(
      "prevents a model dispatch on %s mismatch",
      async (mode) => {
        const f = await fixture();
        if (mode === "payer")
          f.currentOfflineMetering.set(f.key, { ...f.nextClaim.metering, payerRef: "other" });
        if (mode === "source") f.scope.source.payloadHash = "different";
        if (mode === "lease") f.scope.fence++;
        if (mode === "attempt") Object.assign(f.scope, { attemptId: "forged" });
        if (mode === "missing") f.currentOfflineMetering.clear();
        await f.run(
          mode === "limit"
            ? { goalOfflineHost: { ...f.host, limits: { maxOutputTokens: 0, timeoutMs: 5000 } } }
            : {},
        );
        expect(await f.usage()).toEqual([]);
        expect(await f.reservations()).toEqual([]);
        expect(await f.goal()).toMatchObject({
          phase: "waiting_resource",
          checkpointVersion: 0n,
          resultVersion: 0n,
        });
        expect(await f.inspect.run.findUniqueOrThrow({ where: { id: f.runId } })).toMatchObject({
          status: "queued",
          leaseOwner: null,
          leaseExpiresAt: null,
        });
      },
    );
    it("never falls back to an unsealed read when an explicit interpretation has no quote keys", async () => {
      const f = await fixture();
      const read = vi.fn(async () => ({ quoteMicros: "1" }));
      await f.run({
        goalTrial: {
          spaceId: f.spaceId,
          producer: 1,
          api: 1,
          worker: 1,
          allowedTools: ["read"],
          read,
        },
      });
      expect(read).not.toHaveBeenCalled();
      expect(await f.usage()).toEqual([]);
      expect(await f.goal()).toMatchObject({
        phase: "waiting_resource",
        resultVersion: 0n,
        checkpointVersion: 0n,
      });
    });
    it("releases an unconsumed hold if pricing disappears while reserving, then permits a fresh claim", async () => {
      const f = await fixture();
      await f.db.goalBudgetWindow.create({
        data: { goalId: f.goalId, ...f.nextClaim.metering.window },
      });
      let pending: Promise<void> | undefined;
      try {
        await f.inspect.$transaction(
          async (tx) => {
            await tx.$queryRaw`SELECT "goalId" FROM goal_budget_windows WHERE "goalId"=${f.goalId} FOR UPDATE`;
            pending = f.run();
            await vi.waitFor(
              async () => {
                const [row] = await tx.$queryRaw<[{ blocked: boolean }]>`
              SELECT EXISTS (SELECT 1 FROM pg_stat_activity WHERE pg_backend_pid()=ANY(pg_blocking_pids(pid))) AS blocked
            `;
                expect(row.blocked).toBe(true);
              },
              { timeout: 5000 },
            );
            f.currentOfflineMetering.clear();
          },
          { timeout: 12000 },
        );
      } finally {
        await pending;
      }
      expect(await f.reservations()).toMatchObject([{ state: "released", actualMicros: null }]);
      expect(
        await f.inspect.goalBudgetWindow.findFirstOrThrow({ where: { goalId: f.goalId } }),
      ).toMatchObject({ heldMicros: 0n, spentMicros: 0n });
      expect(await f.goal()).toMatchObject({ phase: "waiting_resource", checkpointVersion: 0n });
      f.scope.fence++;
      f.currentOfflineMetering.set(f.key, structuredClone(f.nextClaim.metering));
      await f.db.goal.update({ where: { id: f.goalId }, data: { phase: "ready" } });
      await f.run();
      expect(await f.goal()).toMatchObject({ phase: "idle", resultVersion: 1n });
      expect((await f.reservations()).map((r) => r.state).sort()).toEqual(["released", "unknown"]);
    }, 20000);
    it("keeps a consumed call unknown when model output cannot be used", async () => {
      const f = await fixture();
      f.nextClaim.fixtureResponse = "   ";
      await f.run();
      expect(await f.reservations()).toMatchObject([{ state: "unknown", actualMicros: null }]);
      expect(await f.usage()).toMatchObject([{ runId: f.runId, costUsd: null }]);
      expect(await f.goal()).toMatchObject({
        phase: "waiting_resource",
        checkpointVersion: 0n,
        resultVersion: 0n,
      });
    });
    it("journals exhausted budget without publishing a draft, calling a model or scheduling a retry", async () => {
      const f = await fixture();
      await f.db.goalBudgetWindow.create({
        data: { goalId: f.goalId, ...f.nextClaim.metering.window, spentMicros: 9n },
      });
      await f.run();
      expect(await f.usage()).toEqual([]);
      expect(await f.reservations()).toEqual([]);
      expect(await f.goal()).toMatchObject({
        phase: "budget",
        checkpointVersion: 0n,
        resultVersion: 0n,
      });
      expect(await f.inspect.run.findUniqueOrThrow({ where: { id: f.runId } })).toMatchObject({
        status: "queued",
        leaseOwner: null,
        leaseExpiresAt: null,
        wakeAt: null,
      });
      await f.run({ goalOfflineHost: undefined });
      expect(await f.inspect.attempt.count({ where: { runId: f.runId } })).toBe(1);
      expect(
        await f.inspect.goalJournal.findMany({ where: { goalId: f.goalId, subjectRef: f.runId } }),
      ).toMatchObject([{ reason: "insufficient_budget" }]);
      expect(await f.inspect.goalTimer.count({ where: { goalId: f.goalId } })).toBe(0);
    });
    it("requires an independent host policy before spending for a proposal", async () => {
      const f = await fixture();
      const config = await f.proposal();
      await f.run({
        heldApprovalProposal: config.heldApprovalProposal,
        resolveGoalTool: config.goalOfflineHost.resolveApproval,
      });
      expect(await f.usage()).toEqual([]);
      expect(await f.reservations()).toEqual([]);
      expect(await f.inspect.goalAction.count({ where: { goalId: f.goalId } })).toBe(0);
    });

    it("does not charge a second attempt after the first call is consumed but policy refuses the proposal", async () => {
      const f = await fixture();
      const config = await f.proposal();
      await f.run({ ...config, goalOfflineHost: { ...f.host, resolveApproval: async () => null } });
      const calls = await f.usage();
      expect(calls).toHaveLength(1);
      expect(await f.goal()).toMatchObject({ checkpointVersion: 0n, resultVersion: 0n });
      expect(await f.goal()).toMatchObject({ phase: "waiting_resource" });
      await f.db.goal.update({ where: { id: f.goalId }, data: { phase: "ready" } });
      f.scope.fence = 2;
      await f.run(config);
      expect(await f.inspect.attempt.count({ where: { runId: f.runId } })).toBe(2);
      expect(await f.usage()).toEqual(calls);
      expect(await f.inspect.goalAction.count({ where: { goalId: f.goalId } })).toBe(0);
    });

    it("passes only a configured proposal from the consumed call to the approval transaction", async () => {
      const f = await fixture();
      const config = await f.proposal();
      await f.run(config);
      const [entry] = await f.usage();
      expect(entry?.callId).toMatch(/^goal-offline:/);
      expect(await f.goal()).toMatchObject({ phase: "waiting_input" });
      const action = await f.inspect.goalAction.findFirstOrThrow({ where: { goalId: f.goalId } });
      expect(action).toMatchObject({ state: "pending", actionId: "post" });
      await f.run(config);
      expect(await f.inspect.goalAction.count({ where: { goalId: f.goalId } })).toBe(1);
      expect(await f.usage()).toEqual([entry]);
      const step = await f.inspect.goalCheckpoint.findFirstOrThrow({
        where: { goalId: f.goalId, version: 1n },
      });
      expect(step.progress).toMatchObject({
        producerCallId: entry!.callId,
        artifactRef: action.waitMessageId,
      });
      expect(
        await f.inspect.message.count({
          where: { thread: { groupId: config.heldApprovalProposal.groupId } },
        }),
      ).toBe(0);
    });
    it("stops at one stream when the offline model keeps asking for tools", async () => {
      const models = createModels();
      const faux = fauxProvider({ models: [{ id: "offline-fixture" }] });
      models.setProvider(faux.provider);
      const reply = fauxAssistantMessage([fauxToolCall("post_to_group", {})]);
      faux.setResponses([reply, reply]);
      const result = await runGoalModelTurn(
        {
          models,
          model: faux.getModel(),
          input: "24500000",
          limits: { maxOutputTokens: 128, timeoutMs: 5000 },
        },
        new AbortController().signal,
      );
      expect(result).toBeUndefined();
      expect(faux.state.callCount).toBe(1);
    });
  },
);
