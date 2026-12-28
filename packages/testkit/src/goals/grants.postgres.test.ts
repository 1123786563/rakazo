import { createHash, randomUUID } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { hostname, tmpdir } from "node:os";
import { join } from "node:path";
import type { GoalAnswerCommand } from "@rakazo/adapters";
import {
  createRunRuntime,
  GraphileJobPublisher,
  InMemoryRealtimeFanout,
  LocalArtifactStore,
  runRuntimeEnvFromProcess,
  submitGoalAnswer,
} from "@rakazo/adapters";
import { createPageIngest } from "@rakazo/adapters/goal-replay";
import { goalActionKey } from "@rakazo/core/node/goal-action-key";
import {
  asSystem,
  createDb,
  createGoalDb,
  createThreadEvents,
  ensureMemberThread,
  runAsSystem,
  runAsTenant,
} from "@rakazo/db";
import { prepareQuoteSnapshotKeys, storeQuoteSnapshotIn } from "@rakazo/db/goal-quote-snapshot";
import { afterAll, beforeAll, describe, expect, it, onTestFinished, vi } from "vitest";
import { sessionCookieHeader } from "../index.js";

type App = Awaited<ReturnType<typeof import("@rakazo/api/app").createApp>>["app"];
type Params = Parameters<typeof createRunRuntime>;
const origin = "http://127.0.0.1:5173";
const url = process.env.DATABASE_URL;
async function sessions(app: App) {
  const email = `answer-crash-${randomUUID()}@rakazo.test`;
  const body = JSON.stringify({ email, password: "test-password-123", name: "Answer User" });
  const headers = { "content-type": "application/json", origin };
  const phone = await app.request("/api/auth/sign-up/email", { method: "POST", headers, body });
  const desktop = await app.request("/api/auth/sign-in/email", { method: "POST", headers, body });
  expect(phone.ok).toBe(true);
  expect(desktop.ok).toBe(true);
  const cookies = [sessionCookieHeader(phone), sessionCookieHeader(desktop)];
  expect(cookies[0]).toBeTruthy();
  expect(cookies[1]).toBeTruthy();
  expect(cookies[0]).not.toBe(cookies[1]);
  return cookies;
}

async function rpc<T>(app: App, cookie: string, proc: string, input: unknown): Promise<T> {
  const response = await app.request(`/rpc/${proc}`, {
    method: "POST",
    headers: { "content-type": "application/json", origin, cookie },
    body: JSON.stringify({ json: input }),
  });
  const payload = (await response.json()) as { json: T; error?: unknown };
  expect(response.ok, `${proc}: ${JSON.stringify(payload.error)}`).toBe(true);
  expect(payload.error).toBeUndefined();
  return payload.json;
}

describe.runIf(process.env.VERIFY_DATABASE === "1" && url)(
  "approval authority changes around the answer (PostgreSQL)",
  () => {
    let writer: ReturnType<typeof createDb>;
    let observer: typeof writer;
    let app: Awaited<ReturnType<typeof import("@rakazo/api/app").createApp>>;
    let jobs: GraphileJobPublisher;
    let dir: string;
    const realtime = new InMemoryRealtimeFanout();
    beforeAll(async () => {
      dir = await mkdtemp(join(tmpdir(), "answer-crash-"));
      writer = createDb(url!, { encryptContent: true });
      observer = createDb(url!, { encryptContent: true });
      jobs = new GraphileJobPublisher(writer.pool);
      const { createApp } = await import("@rakazo/api/app");
      app = await createApp({
        databaseUrl: url!,
        prisma: writer.prisma,
        dataDir: dir,
        webOrigin: origin,
        authUrl: origin,
        sandboxProvider: "fake",
        agentRuntime: "scripted",
        wakeupDriver: "graphile",
        signupsEnabled: "true",
        contentEncryption: true,
        encryptionKey: "offline-goal-answer-crash-fixture",
      });
    }, 90000);
    afterAll(async () => {
      await app?.stop();
      await jobs?.close();
      await realtime.close();
      for (const db of [writer, observer])
        if (db) {
          await db.prisma.$disconnect();
          await db.pool.end();
        }
      if (dir) await rm(dir, { recursive: true, force: true });
    });

    async function waiting(lifetimeMs?: number) {
      const cookies = await sessions(app.app);
      const { spaceId, userId } = await rpc<{ spaceId: string; userId: string }>(
        app.app,
        cookies[0]!,
        "me",
        {},
      );
      const tenant = { spaceId, userId };
      const db = asSystem(writer.prisma);
      const inspect = asSystem(observer.prisma);
      const { id: memberId } = await db.spaceMember.findFirstOrThrow({ where: tenant });
      const { id: botId } = await db.bot.create({
        data: {
          ...tenant,
          name: "Planner",
          color: "blue",
          access: "space",
          conversationMode: "private",
        },
      });
      const { id: peer } = await db.bot.create({
        data: { ...tenant, name: "Receiver", color: "blue", access: "space" },
      });
      const threadId = await ensureMemberThread(db, { ...tenant, botId });
      const { id: groupId } = await db.chatGroup.create({
        data: {
          ...tenant,
          name: "Team",
          members: { create: [botId, peer].map((botId) => ({ botId })) },
        },
      });
      const { id: groupThread } = await db.thread.create({ data: { ...tenant, groupId } });
      const goalId = randomUUID();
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
      const sourceId = randomUUID();
      await db.goalSource.create({ data: { goalId, sourceId, bindingRef, mode: "append" } });
      async function openApproval() {
        const { generation, grantEpoch } = await inspect.goal.findUniqueOrThrow({
          where: { id: goalId },
        });
        const bytes = Buffer.from(`A synthetic report for generation ${generation}`);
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
                eventKey: `generation-${generation}`,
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
          window: {
            startsAt: new Date(0),
            endsAt: new Date(8e12),
            capMicros: 10n,
            currency: "USD",
          },
        };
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
              generation,
              grantEpoch,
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
            return { scope: { allowed: [], requiresApproval: ["post_to_group"], disabled: [] } };
          },
        };
        const deadline =
          lifetimeMs === undefined
            ? new Date("2099-01-01T00:00:00Z")
            : new Date(Math.ceil((Date.now() + lifetimeMs) / 1000) * 1000);
        const proposal = {
          goalId,
          actionId: goalActionKey(
            goalId,
            "post_to_group",
            { groupId, artifactId: artifact.id },
            "1",
          ),
          grantEpoch,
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
          await trial.goal.startAttempt({
            runId,
            batchId,
            generation: String(generation),
            backupKey,
          });
        } finally {
          trial.disposeGoalWakes();
        }
        expect(ordinary).not.toHaveBeenCalled();
        expect(await inspect.goal.findUniqueOrThrow({ where: { id: goalId } })).toMatchObject({
          phase: "waiting_input",
        });
        const view = await createGoalDb(observer.prisma).goals.get(tenant, { goalId });
        if (!("snapshot" in view) || !view.snapshot.pendingApproval)
          throw new Error("missing pending approval");
        const { messageId, actionId, approvalVersion, previewDigest } =
          view.snapshot.pendingApproval;
        const command: GoalAnswerCommand = {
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
          grantEpoch: String(grantEpoch),
        };
        const capability = { supported: [1] };
        const env = runRuntimeEnvFromProcess({
          NODE_ENV: "test",
          DATA_DIR: dir,
          RAKAZO_GOAL_APPROVED_GROUP_TRIAL: JSON.stringify({
            grant,
            required: 1,
            producers: [capability],
            consumers: { api: [capability], worker: [capability] },
          }),
        });
        const restart = () => {
          const host = createRunRuntime(env, services, {
            ...deps,
            prisma: observer.prisma,
            events: createThreadEvents(observer.prisma, realtime),
          } as unknown as Params[2]);
          onTestFinished(() => host.disposeGoalWakes());
          return host;
        };
        return {
          inspect,
          deadline,
          threadId,
          tenant,
          command,
          runId,
          batchId,
          backupKey,
          groupThread,
          goalId,
          botId,
          cookies,
          restart,
          grant,
          groupId,
          sourceId,
          bindingRef,
        };
      }
      return { ...(await openApproval()), openApproval };
    }

    function submitter(
      f: Pick<Awaited<ReturnType<typeof waiting>>, "restart" | "tenant" | "command">,
    ) {
      const host = f.restart().goal;
      if (!host) throw new Error("Missing approval service");
      return () =>
        submitGoalAnswer(
          {
            jobs,
            approvalScope: host.approvalScope,
            startAttempt: host.startAttempt,
            prepareContentKeys: async (id) => {
              await writer.contentKeys.all(id);
            },
            transaction: (actor, work) =>
              runAsTenant(actor, () => writer.prisma.$transaction(work, { timeout: 30_000 })),
          },
          f.tenant,
          f.command,
        );
    }

    it("sends once from a fresh preview and replays the same answer", async () => {
      const f = await waiting();
      const submit = submitter(f);
      const receipt = await submit();
      expect(receipt.receipt.decision).toBe("approve");
      expect(await submit()).toEqual(receipt);
      expect(await f.inspect.message.count({ where: { threadId: f.groupThread } })).toBe(1);
    }, 90000);

    it("rejects an answer after a goal lock holds it past the deadline", async () => {
      const f = await waiting(12_000);
      const submit = submitter(f);
      const readDecisionState = async () => ({
        action: await f.inspect.goalAction.findUniqueOrThrow({
          where: { goalId_actionId: { goalId: f.goalId, actionId: f.command.actionId } },
        }),
        run: await f.inspect.run.findUniqueOrThrow({ where: { id: f.runId } }),
        attempts: await f.inspect.attempt.findMany({ where: { runId: f.runId } }),
        backups: (
          await observer.pool.query(
            "SELECT id, run_at, attempts, payload FROM graphile_worker._private_jobs WHERE key=$1",
            [f.backupKey],
          )
        ).rows,
      });
      const before = await readDecisionState();
      let result: Promise<unknown> | undefined;
      await runAsSystem("hold the approval goal row", () =>
        observer.prisma.$transaction(
          async (tx) => {
            const locked = await tx.$queryRaw<{ pid: number }[]>`
            SELECT pg_backend_pid() AS pid FROM goals WHERE id = ${f.goalId} FOR UPDATE
          `;
            expect(locked).toHaveLength(1);
            expect(Date.now()).toBeLessThan(f.deadline.getTime());
            result = submit().then(
              () => ({ accepted: true }),
              (error: unknown) => ({ error }),
            );
            await vi.waitFor(
              async () => {
                const { rows } = await observer.pool.query<{ blocked: boolean }>(
                  "SELECT EXISTS (SELECT 1 FROM pg_stat_activity WHERE $1 = ANY(pg_blocking_pids(pid))) AS blocked",
                  [locked[0]!.pid],
                );
                expect(rows[0]?.blocked).toBe(true);
              },
              { timeout: 3000 },
            );
            await new Promise<void>((resolve) =>
              setTimeout(resolve, Math.max(0, f.deadline.getTime() - Date.now() + 50)),
            );
          },
          { timeout: 30_000 },
        ),
      );
      expect(await result).toMatchObject({ error: { code: "expired" } });
      expect(await readDecisionState()).toEqual(before);
      expect(await f.inspect.message.count({ where: { threadId: f.groupThread } })).toBe(0);
    }, 90000);

    const changes = ["member", "recipient", "source", "connection", "price", "regrant"] as const;
    const positions = ["waiting", "beforeClaim"] as const;
    it.each(positions.flatMap((position) => changes.map((change) => [position, change] as const)))(
      "leaves the receiver empty at %s after a change to %s",
      async (position, change) => {
        const f = await waiting();
        const runtime = f.restart();
        if (!runtime.goal) throw new Error("Missing runtime approval service");
        const db = asSystem(writer.prisma);
        const source = { goalId_sourceId: { goalId: f.goalId, sourceId: f.sourceId } };
        const mutate = async () => {
          switch (change) {
            case "member":
              await db.spaceMember.delete({ where: { id: f.grant.membershipId } });
              break;
            case "recipient":
              await db.chatGroup.update({ where: { id: f.groupId }, data: { name: "Renamed" } });
              break;
            case "source":
              await db.goalSource.update({ where: source, data: { enabled: false } });
              break;
            case "connection":
              await db.connection.update({
                where: { id: f.bindingRef },
                data: { status: "disconnected" },
              });
              break;
            case "price": {
              // This trial approves only free posts. A different amount may never inherit
              // the original decision, even if every recipient and attachment stayed put.
              const { effectId } = await f.inspect.goalAction.findUniqueOrThrow({
                where: { goalId_actionId: { goalId: f.goalId, actionId: f.command.actionId } },
                select: { effectId: true },
              });
              if (!effectId) throw new Error("Missing quoted effect");
              const { request } = await f.inspect.externalEffect.findUniqueOrThrow({
                where: { id: effectId },
                select: { request: true },
              });
              if (!request || typeof request !== "object" || Array.isArray(request))
                throw new Error("Missing frozen request");
              expect(request).toMatchObject({ quoteMicros: 0, amountMicros: "0", currency: "USD" });
              const updated = { ...request, quoteMicros: 1, amountMicros: "1" };
              await db.externalEffect.update({
                where: { id: effectId },
                data: { request: updated },
              });
              expect(
                (
                  await f.inspect.externalEffect.findUniqueOrThrow({
                    where: { id: effectId },
                    select: { request: true },
                  })
                ).request,
              ).toEqual(updated);
              break;
            }
            case "regrant": {
              const goals = createGoalDb(writer.prisma).goals;
              for (const op of ["pause", "resume"] as const) {
                const before = await f.inspect.goal.findUniqueOrThrow({ where: { id: f.goalId } });
                await goals.command(f.tenant, {
                  goalId: f.goalId,
                  commandId: randomUUID(),
                  expectedRevision: before.revision,
                  op,
                });
                expect(
                  await f.inspect.goal.findUniqueOrThrow({ where: { id: f.goalId } }),
                ).toMatchObject({
                  grantEpoch: before.grantEpoch + 1n,
                  generation: before.generation + 1n,
                });
              }
              break;
            }
          }
        };
        const startAttempt = vi.fn(
          async (...args: Parameters<typeof runtime.goal.startAttempt>) => {
            await mutate();
            await runtime.goal!.startAttempt(...args);
          },
        );
        const submit = () =>
          submitGoalAnswer(
            {
              jobs,
              approvalScope: runtime.goal!.approvalScope,
              startAttempt,
              prepareContentKeys: async (id) => {
                await writer.contentKeys.all(id);
              },
              transaction: (actor, work) =>
                runAsTenant(actor, () => writer.prisma.$transaction(work)),
            },
            f.tenant,
            f.command,
          );
        if (position === "waiting") {
          await mutate();
          await expect(submit()).rejects.toMatchObject({
            code: expect.stringMatching(/^(not_found|invalidated|stale)$/),
          });
          expect(startAttempt).not.toHaveBeenCalled();
        } else {
          await expect(submit()).resolves.toMatchObject({ receipt: { decision: "approve" } });
          expect(startAttempt).toHaveBeenCalledExactlyOnceWith(
            expect.objectContaining({ runId: f.runId, batchId: f.batchId }),
          );
          // The answer service catches kickoff errors. Observe the original promise here.
          await expect(startAttempt.mock.results[0]!.value).resolves.toBeUndefined();
        }
        expect(await f.inspect.message.findMany({ where: { threadId: f.groupThread } })).toEqual(
          [],
        );
        expect(await f.inspect.goalAction.findMany({ where: { goalId: f.goalId } })).toMatchObject([
          { attempt: 0n, receiptRef: null },
        ]);
        if (change === "regrant") {
          const fresh = await f.openApproval();
          expect(fresh.goalId).toBe(f.goalId);
          expect(fresh.command.previewDigest).not.toBe(f.command.previewDigest);
          const approve = submitter(fresh);
          const receipt = await approve();
          expect(receipt.receipt.decision).toBe("approve");
          expect(await approve()).toEqual(receipt);
          expect(await f.inspect.message.count({ where: { threadId: f.groupThread } })).toBe(1);
        }
      },
      90000,
    );
  },
);
