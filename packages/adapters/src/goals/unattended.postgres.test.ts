import { createHash, randomUUID } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createModels, fauxAssistantMessage, fauxProvider } from "@earendil-works/pi-ai";
import { goalJobKey, routineJobKey } from "@rakazo/adapter-kit";
import type { PrismaClient } from "@rakazo/db";
import {
  asSystem,
  createDb,
  createThreadEvents,
  goalChangesTopic,
  provisionMessagingIdentity,
  runAsSystem,
} from "@rakazo/db";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { InMemoryRealtimeFanout } from "../notifications/realtime.js";
import { routineTimerNonce } from "../routines/routine-coalescing.js";
import { createRunRuntime } from "../runs/assembly/run-runtime.js";
import { GraphileJobPublisher } from "../runs/wakeups/wakeup.js";
import { LocalArtifactStore } from "../storage/artifacts.js";
import type { GoalModelTrial, GoalOfflineHost } from "./model-trial-input.js";
import { offlineMeteringKey } from "./model-trial-input.js";

type RuntimeInput = Parameters<typeof createRunRuntime>;
const url = process.env.DATABASE_URL;
const describePostgres = process.env.VERIFY_DATABASE === "1" && url ? describe : describe.skip;
const scheduledAt = new Date("2026-01-15T09:00:00Z");
const everyMinutes = 60;
const interval = everyMinutes * 60_000;
const changes = [
  "revoked",
  "version",
  "precision",
  "error",
  "both",
  "currency",
  "malformed",
  "unchanged",
  "before-write",
] as const;
type HostChange = (typeof changes)[number];

describePostgres("idle watch to one bounded goal model call (PostgreSQL)", () => {
  let db: ReturnType<typeof createDb>;
  let system: PrismaClient;
  let writer: ReturnType<typeof createDb>;
  let jobs: GraphileJobPublisher;
  const jobKeys: string[] = [];
  const spaces: string[] = [];
  const users: string[] = [];
  const addresses: string[] = [];

  beforeAll(() => {
    db = createDb(url!);
    writer = createDb(url!, { encryptContent: true });
    system = asSystem(db.prisma);
    jobs = new GraphileJobPublisher(writer.pool);
  });

  afterAll(async () => {
    try {
      for (const key of jobKeys) await jobs.cancel(key);
      await system.usageRecord.deleteMany({ where: { spaceId: { in: spaces } } });
      await system.goal.deleteMany({ where: { spaceId: { in: spaces } } });
      await system.routine.deleteMany({ where: { spaceId: { in: spaces } } });
      await system.messagingIdentity.deleteMany({ where: { address: { in: addresses } } });
      await system.organization.deleteMany({ where: { id: { in: spaces } } });
      await system.user.deleteMany({ where: { id: { in: users } } });
    } finally {
      await jobs.close();
      await db.prisma.$disconnect();
      await db.pool.end();
      await writer.prisma.$disconnect();
      await writer.pool.end();
    }
  });

  async function fixture() {
    const id = randomUUID();
    jobKeys.push(routineJobKey(id));
    // Each case owns its Space so even a Task left without a Run is visible.
    const address = `goal-routine-${randomUUID()}@rakazo.test`;
    const { spaceId, userId, botId, threadId } = await runAsSystem("goal routine fixture", () =>
      provisionMessagingIdentity(db.prisma, { provider: "email", address }),
    );
    spaces.push(spaceId);
    users.push(userId);
    addresses.push(address);
    const member = await system.spaceMember.findFirstOrThrow({ where: { spaceId, userId } });
    const chat = await system.thread.create({
      data: { spaceId, userId, memberUserId: userId, memberBotId: botId },
    });
    const connection = await system.connection.create({
      data: {
        spaceId,
        userId,
        connectorId: "mail",
        provider: "imap",
        displayName: "Inbox",
        status: "connected",
      },
    });
    const goalId = randomUUID();
    await system.goal.create({
      data: {
        id: goalId,
        spaceId,
        ownerId: userId,
        membershipId: member.id,
        botId,
        threadId: chat.id,
        creationKey: goalId,
        creationHash: `hash-${goalId}`,
        instructionRef: `instruction-${goalId}`,
        policyRef: "read",
      },
    });
    await system.routine.create({
      data: {
        id,
        spaceId,
        userId,
        botId,
        threadId,
        name: "Report",
        prompt: "Check reports",
        crons: [],
        watch: { kind: "http", url: "https://example.com/status", everyMinutes },
        timezone: "UTC",
        active: true,
        nextRunAt: scheduledAt,
      },
    });
    let epoch = 2n;
    let nextEpoch = epoch;
    await system.goalSource.create({
      data: {
        goalId,
        sourceId: id,
        routineId: id,
        bindingRef: connection.id,
        epoch,
        mode: "append",
        enabled: true,
      },
    });
    const body = (version: string, amountMinor: string) =>
      JSON.stringify({ protocol: "synthetic-quote-v1", currency: "USD", version, amountMinor });
    let allowedVersion = "1";
    let response = new Response(body("1", "2450"));
    let changeDuringFetch: HostChange | undefined;
    let hostChange: HostChange | undefined;
    let authorizations = 0;
    let callsAtFetch = 0;
    const quoteSubscriptionFor: NonNullable<
      import("../routines/routine-watch.js").RoutineWatchDeps["quoteSubscriptionFor"]
    > = (target) => {
      if (
        target.routineId !== id ||
        target.spaceId !== spaceId ||
        target.userId !== userId ||
        target.botId !== botId ||
        target.url !== "https://example.com/status"
      )
        return;
      authorizations++;
      if (
        hostChange === "revoked" ||
        hostChange === "unchanged" ||
        hostChange === "malformed" ||
        (hostChange === "before-write" && authorizations > callsAtFetch + 1)
      )
        return;
      if (hostChange === "error") throw new Error(`host-secret ${target.url}`);
      return {
        protocol: "synthetic-quote-v1",
        currency: hostChange === "currency" ? "EUR" : "USD",
        minorDigits: hostChange === "precision" ? 3 : 2,
        quoteVersion: hostChange === "version" || hostChange === "both" ? "3" : allowedVersion,
        goalId,
        sourceId: id,
        bindingRef: connection.id,
        epoch,
      };
    };
    let rebindDuringFetch = false;
    let fetches = 0;
    let clock = scheduledAt;
    const deps = {
      prisma: writer.prisma,
      quoteSubscriptionFor,
      jobs,
      now: () => clock,
      http: {
        fetch: async () => {
          fetches++;
          hostChange = changeDuringFetch;
          callsAtFetch = authorizations;
          if (rebindDuringFetch) {
            rebindDuringFetch = false;
            // The in-flight request already has its authorization. Only a fresh fetch sees this epoch.
            const source = await system.goalSource.update({
              where: { routineId: id },
              data: { epoch: { increment: 1n } },
            });
            nextEpoch = source.epoch;
          }
          return response.clone();
        },
        resolveHostname: async () => [{ address: "203.0.113.10", family: 4 }],
      },
    };
    // Read through the other pool only after the writer has committed or rolled back.
    const scheduledWakes = async () =>
      (
        await db.pool.query<{
          id: string;
          revision: number;
          run_at: Date;
          payload: { routineId: string; scheduledFor: string };
        }>(
          "SELECT id, revision, run_at, payload FROM graphile_worker._private_jobs WHERE key = $1",
          [routineJobKey(id)],
        )
      ).rows;
    const stored = async () => ({
      routine: await system.routine.findUniqueOrThrow({ where: { id } }),
      inbox: await system.goalInbox.findMany({ where: { goalId } }),
      snapshots: await system.goalInboxQuoteSnapshot.count({ where: { goalId } }),
      backups: await scheduledWakes(),
      batches: await system.goalBatch.count({ where: { goalId } }),
      reservations: await system.goalReservation.count({ where: { goalId } }),
      actions: await system.goalAction.count({ where: { goalId } }),
      toolCalls: await system.event.count({ where: { spaceId, type: "agent.tool.called" } }),
      events: await system.event.count({ where: { spaceId } }),
      messages: await system.message.count({ where: { thread: { spaceId } } }),
      usage: await system.usageRecord.count({ where: { spaceId } }),
      deliveries: await system.goalOutbox.count({ where: { goalId } }),
      devices: await system.deviceInvocation.count({ where: { spaceId } }),
      computerRuns: await system.computerRun.count({ where: { spaceId } }),
      leases: await system.computerExecutionLease.count({ where: { computer: { spaceId } } }),
      running: await system.computer.count({ where: { spaceId, runningSince: { not: null } } }),
      runs: await system.run.count({ where: { spaceId } }),
      tasks: await system.task.count({ where: { spaceId } }),
    });
    return {
      id,
      goalId,
      spaceId,
      userId,
      memberId: member.id,
      bindingRef: connection.id,
      stored,
      deps,
      setClock(instant: Date) {
        epoch = nextEpoch;
        clock = new Date(instant.getTime() + 1_000);
      },
      get fetches() {
        return fetches;
      },
      get authorizations() {
        return authorizations;
      },
      changeQuote(options?: { rebindDuringFetch?: boolean; hostChange?: HostChange }) {
        rebindDuringFetch = options?.rebindDuringFetch ?? false;
        hostChange = undefined;
        changeDuringFetch = options?.hostChange;
        allowedVersion = "2";
        response = new Response(
          changeDuringFetch === "both"
            ? body("3", "2600")
            : changeDuringFetch === "currency"
              ? body("2", "2600").replace("USD", "EUR")
              : changeDuringFetch === "malformed"
                ? "{}"
                : changeDuringFetch === "unchanged"
                  ? body("1", "2450")
                  : body("2", "2600"),
        );
      },
    };
  }

  function next(instant: Date) {
    return new Date(instant.getTime() + 1_000 + interval);
  }

  it.each([
    ["continues the unattended watch after restart and publishes one changed draft", "full"],
    ["preserves a due occurrence while stopped and consumes it after restart", "stopped"],
    ["does not interpret the committed changed receipt without current permission", "denied"],
    ["refuses a permit from the preceding attempt for the same sealed quote", "renewed"],
  ] as const)(
    "%s",
    async (_, scenario) => {
      const f = await fixture();
      const dir = await mkdtemp(join(tmpdir(), "unattended-goal-"));
      const offline = fauxProvider({ models: [{ id: "offline-fixture" }] });
      const summary = "A changed offline quote.";
      offline.setResponses([() => fauxAssistantMessage(summary)]);
      const registry: ReturnType<typeof createModels> = Object.getPrototypeOf(createModels());
      const register = registry.setProvider;
      const registration = vi.spyOn(registry, "setProvider").mockImplementation(function (
        this: typeof registry,
        provider,
      ) {
        const watched =
          provider.id === offline.provider.id &&
          provider.getModels().some((model) => model.id === offline.getModel().id);
        register.call(this, watched ? offline.provider : provider);
      });
      const metering = {
        payerRef: f.spaceId,
        fundingSource: "operator" as const,
        priceVersion: "fixture-price",
        upperMicros: 4n,
        window: { startsAt: new Date(0), endsAt: new Date(8e12), capMicros: 10n, currency: "USD" },
      };
      let approvedHash: string | undefined;
      const holds: GoalModelTrial["scope"][] = [];
      const authorizeHeldTrial: NonNullable<GoalOfflineHost["authorizeHeldTrial"]> = ({
        scope,
      }) => {
        if (
          approvedHash === undefined ||
          scope.userId !== f.userId ||
          scope.memberId !== f.memberId ||
          scope.source.payloadHash !== approvedHash ||
          scope.source.stepKey !== JSON.stringify([f.id, "2", "1"]) ||
          scope.spaceId !== f.spaceId ||
          scope.goalId !== f.goalId ||
          scope.source.seq !== 1n ||
          scope.generation !== 1n ||
          scope.grantEpoch !== 1n
        )
          return;
        holds.push(scope);
        if (scenario === "denied" || (scenario === "renewed" && holds.length === 1)) return;
        return { metering, fixtureResponse: summary, quoteDraftKeys: writer.contentKeys };
      };
      const start = (realtime: InMemoryRealtimeFanout, previous?: GoalModelTrial) =>
        createRunRuntime(
          {
            dataDir: dir,
            defaultProvider: "fake",
            defaultModel: "example",
            webOrigin: "http://localhost:5173",
            encryptionKey: "test-key",
          } as RuntimeInput[0],
          { stack: { connector: {} }, integrationSettings: {} } as unknown as RuntimeInput[1],
          {
            ...f.deps,
            pageRevisionRuntime: {},
            billingEnabled: true,
            events: createThreadEvents(writer.prisma, realtime),
            secrets: [],
            realtime,
            artifacts: new LocalArtifactStore(dir),
            runtime: {
              run() {
                throw new Error("ordinary model loop");
              },
            },
            goalModelTrial: previous,
            goalOfflineHost: {
              authorizeHeldTrial,
              currentOfflineMetering: new Map([
                [offlineMeteringKey(f.spaceId, f.goalId), metering],
              ]),
              limits: { maxOutputTokens: 128, timeoutMs: 5000 },
            },
            goalTrial: {
              spaceId: f.spaceId,
              producer: 1,
              api: 1,
              worker: 1,
              allowedTools: ["read"],
              quoteKeys: writer.contentKeys,
              read() {
                throw new Error("The sealed quote must not use the ordinary read");
              },
            },
          } as unknown as RuntimeInput[2],
        );
      let realtime = new InMemoryRealtimeFanout();
      let runtime = start(realtime);
      const wake = async (at: Date) => {
        f.setClock(at);
        await runtime.jobHandlers["routine.wakeup"]({
          routineId: f.id,
          scheduledFor: at.toISOString(),
        });
      };
      try {
        let at = scheduledAt;
        const unsubscribe = await realtime.subscribe(
          goalChangesTopic({ spaceId: f.spaceId, memberId: f.memberId }),
          () => {},
        );
        try {
          await wake(at);
        } finally {
          await unsubscribe();
        }
        if (scenario === "stopped") {
          const due = next(at);
          const before = await f.stored();
          runtime.disposeGoalWakes();
          await realtime.close();
          f.setClock(due);
          const assertAdvanced = async () => {
            expect((await f.stored()).routine.nextRunAt).toEqual(next(due));
          };
          await expect(assertAdvanced()).rejects.toThrow();
          expect(await f.stored()).toMatchObject({
            routine: before.routine,
            backups: before.backups,
            inbox: [],
            runs: 0,
          });
          realtime = new InMemoryRealtimeFanout();
          runtime = start(realtime);
          await wake(due);
          await assertAdvanced();
          expect(f.fetches).toBe(2);
          expect(offline.state.callCount).toBe(0);
          return;
        }
        for (let hour = 1; scenario === "full" && hour <= 168; hour++) {
          at = next(at);
          await wake(at);
          if (hour === 84) {
            const before = await f.stored();
            runtime.disposeGoalWakes();
            await realtime.close();
            realtime = new InMemoryRealtimeFanout();
            runtime = start(realtime);
            const restarted = await f.stored();
            expect(restarted).toMatchObject({ routine: before.routine, backups: before.backups });
            const due = next(at);
            expect(restarted.backups).toMatchObject([
              { run_at: due, payload: { routineId: f.id, scheduledFor: due.toISOString() } },
            ]);
            const [job] = restarted.backups;
            if (!job) throw new Error("The persisted routine wake is missing");
            at = job.run_at;
            f.setClock(at);
            await runtime.jobHandlers["routine.wakeup"](job.payload);
            expect((await f.stored()).routine.nextRunAt).toEqual(next(at));
            hour++;
          }
        }
        if (scenario === "full") expect(f.fetches).toBe(169);
        expect(offline.state.callCount).toBe(0);
        if (scenario === "full")
          expect(await f.stored()).toMatchObject({
            routine: { nextRunAt: next(at), watchState: { outcome: "unchanged" } },
            inbox: [],
            snapshots: 0,
            runs: 0,
            batches: 0,
            usage: 0,
            reservations: 0,
            actions: 0,
            toolCalls: 0,
            devices: 0,
            computerRuns: 0,
            leases: 0,
            running: 0,
            deliveries: 0,
          });
        f.changeQuote();
        at = next(at);
        approvedHash = createHash("sha256")
          .update(routineTimerNonce(f.id, at.toISOString()), "utf8")
          .update(JSON.stringify(["26000000", "USD", "2"]))
          .digest("hex");
        await wake(at);
        expect(await f.stored()).toMatchObject({
          inbox: [{ seq: 1n, kind: "scheduled" }],
          snapshots: 1,
          runs: 1,
          batches: 1,
        });
        expect(holds).toHaveLength(1);
        const [first] = holds;
        if (!first) throw new Error("No request for the held attempt");
        const { runId, batchId, generation } = first;
        const attempts = () =>
          system.attempt.findMany({
            where: { runId },
            orderBy: { fence: "asc" },
            select: { id: true, fence: true },
          });
        expect(await attempts()).toEqual([{ id: first.attemptId, fence: first.fence }]);
        expect(await system.goalBatch.findUniqueOrThrow({ where: { runId } })).toMatchObject({
          goalId: f.goalId,
          batchId,
          generation,
        });
        if (scenario === "renewed") {
          const key = goalJobKey({
            stage: "attempt",
            workId: runId,
            generation: String(generation),
          }).key;
          const retry = async (previous?: GoalModelTrial) => {
            runtime.disposeGoalWakes();
            await realtime.close();
            realtime = new InMemoryRealtimeFanout();
            runtime = start(realtime, previous);
            if (!runtime.goal) throw new Error("The goal executor is disabled");
            // Only make the resource available. The production executor claims the new fence.
            const ready = await system.goal.updateMany({
              where: {
                id: f.goalId,
                phase: "waiting_resource",
                generation,
                grantEpoch: first.grantEpoch,
              },
              data: { phase: "ready" },
            });
            expect(ready.count).toBe(1);
            await runtime.goal.startAttempt({
              runId,
              batchId,
              generation: String(generation),
              backupKey: key,
            });
          };
          await retry({
            kind: "offline",
            scope: first,
            metering,
            fixtureResponse: summary,
            quoteDraftKeys: writer.contentKeys,
          });
          const taken = await attempts();
          expect(taken).toHaveLength(2);
          expect(taken[1]?.id).not.toBe(first.attemptId);
          expect(taken[1]?.fence).toBeGreaterThan(first.fence);
          expect(holds).toHaveLength(1);
          expect(offline.state.callCount).toBe(0);
          expect(await f.stored()).toMatchObject({
            usage: 0,
            reservations: 0,
            deliveries: 0,
            runs: 1,
            batches: 1,
            snapshots: 1,
          });
          expect(await system.goalPrivateDraft.count({ where: { goalId: f.goalId } })).toBe(0);
          await retry();
          const current = (await attempts()).at(-1);
          expect(holds).toHaveLength(2);
          expect(holds[1]).toMatchObject({
            source: first.source,
            runId,
            batchId,
            generation,
            attemptId: current?.id,
            fence: current?.fence,
          });
          expect(current?.fence).toBeGreaterThan(taken[1]!.fence);
        }
        if (scenario === "denied") {
          expect(offline.state.callCount).toBe(0);
          expect(await f.stored()).toMatchObject({ usage: 0, reservations: 0, deliveries: 0 });
          expect(await system.goalPrivateDraft.count({ where: { goalId: f.goalId } })).toBe(0);
          expect(await system.goal.findUniqueOrThrow({ where: { id: f.goalId } })).toMatchObject({
            resultVersion: 0n,
          });
          return;
        }
        expect(offline.state.callCount, "model calls after the authorized changed occurrence").toBe(
          1,
        );
        await wake(at);
        expect(offline.state.callCount).toBe(1);
        expect(await f.stored()).toMatchObject({
          inbox: [{ state: "applied" }],
          usage: 1,
          deliveries: 0,
        });
        const drafts = await system.goalPrivateDraft.findMany({
          where: { goalId: f.goalId },
          select: { stepKey: true },
        });
        expect(drafts).toEqual([{ stepKey: JSON.stringify([f.id, "2", "1"]) }]);
        expect(await system.goal.findUniqueOrThrow({ where: { id: f.goalId } })).toMatchObject({
          resultVersion: 1n,
        });
      } finally {
        runtime.disposeGoalWakes();
        registration.mockRestore();
        await realtime.close();
        await rm(dir, { recursive: true, force: true });
      }
    },
    600_000,
  );
});
