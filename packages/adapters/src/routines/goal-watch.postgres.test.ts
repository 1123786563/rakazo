import { randomUUID } from "node:crypto";
import type { BackgroundJob, JobPublisher } from "@rakazo/adapter-kit";
import { routineWakeupJob } from "@rakazo/adapter-kit";
import type { PrismaClient } from "@rakazo/db";
import { asSystem, createDb, provisionMessagingIdentity, runAsSystem } from "@rakazo/db";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createRunExecutor } from "../runs/executor/executor.js";
import { GraphileJobPublisher } from "../runs/wakeups/wakeup.js";
import { sha256 } from "./routine-watch-reading.js";

const url = process.env.DATABASE_URL;
const describePostgres = process.env.VERIFY_DATABASE === "1" && url ? describe : describe.skip;
const scheduledAt = new Date("2026-01-15T09:00:00Z");
const everyMinutes = 60;
const interval = everyMinutes * 60_000;

describePostgres("goal-bound HTTP watches (PostgreSQL)", () => {
  let db: ReturnType<typeof createDb>;
  let system: PrismaClient;
  const spaces: string[] = [];
  const users: string[] = [];
  const addresses: string[] = [];

  beforeAll(() => {
    db = createDb(url!);
    system = asSystem(db.prisma);
  });

  afterAll(async () => {
    try {
      await system.goal.deleteMany({ where: { spaceId: { in: spaces } } });
      await system.routine.deleteMany({ where: { spaceId: { in: spaces } } });
      await system.messagingIdentity.deleteMany({ where: { address: { in: addresses } } });
      await system.organization.deleteMany({ where: { id: { in: spaces } } });
      await system.user.deleteMany({ where: { id: { in: users } } });
    } finally {
      await db.prisma.$disconnect();
      await db.pool.end();
    }
  });

  async function fixture() {
    const id = randomUUID();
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
        policyRef: `policy-${goalId}`,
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
    await system.goalSource.create({
      data: {
        goalId,
        sourceId: id,
        routineId: id,
        bindingRef: connection.id,
        epoch: 2n,
        mode: "append",
        enabled: true,
      },
    });
    let response = new Response("ready");
    const enqueued: BackgroundJob[] = [];
    const notify = async () => undefined;
    let failBackup = false;
    let signals = 0;
    const signal = async () => {
      signals++;
    };
    function worker(client: ReturnType<typeof createDb>) {
      let clock = scheduledAt;
      const publisher = new GraphileJobPublisher(client.pool);
      const executor = createRunExecutor({
        prisma: asSystem(client.prisma),
        jobs: {
          enqueue: async (job: BackgroundJob) => {
            enqueued.push(job);
          },
          enqueueIn: async (...args: Parameters<JobPublisher["enqueueIn"]>) => {
            await publisher.enqueueIn(...args);
            if (failBackup) throw new Error("wakeup rollback");
            enqueued.push(args[1]);
          },
          cancelIn: publisher.cancelIn.bind(publisher),
          cancel: notify,
          close: notify,
        },
        events: { notify: signal, publishSpaceChange: signal },
        now: () => clock,
        http: {
          fetch: async () => response.clone(),
          resolveHostname: async () => [{ address: "203.0.113.10", family: 4 }],
        },
      } as unknown as Parameters<typeof createRunExecutor>[0]);
      return async (instant: Date) => {
        clock = new Date(instant.getTime() + 1_000);
        return executor.wakeRoutine(id, instant.toISOString());
      };
    }
    const stored = async () => ({
      signals,
      routine: await system.routine.findUniqueOrThrow({ where: { id } }),
      inbox: await system.goalInbox.findMany({ where: { goalId } }),
      batches: await system.goalBatch.count({ where: { goalId } }),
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
      enqueued,
      stored,
      failBackup: (fail: boolean) => {
        failBackup = fail;
      },
      worker,
      respond: (body: string, status = 200) => {
        response = new Response(body, { status });
      },
      async resume(instant: Date) {
        await system.routine.update({ where: { id }, data: { active: true, nextRunAt: instant } });
      },
    };
  }

  function next(instant: Date) {
    return new Date(instant.getTime() + 1_000 + interval);
  }

  function checked(instant: Date) {
    return new Date(instant.getTime() + 1_000).toISOString();
  }

  it("keeps 168 hourly checks silent across a worker restart and commits the first change with its wakeup", async () => {
    const test = await fixture();
    const quiet = {
      inbox: [],
      batches: 0,
      runs: 0,
      tasks: 0,
      usage: 0,
      signals: 0,
      deliveries: 0,
      devices: 0,
      computerRuns: 0,
      leases: 0,
      running: 0,
    };
    const wakeups: BackgroundJob[] = [];
    let equalAt = scheduledAt;
    async function advance(wake: ReturnType<typeof test.worker>) {
      for (let hour = 0; hour < 84; hour++) {
        equalAt = next(equalAt);
        await expect(wake(equalAt)).resolves.toBeUndefined();
        wakeups.push(routineWakeupJob(test.id, next(equalAt)));
      }
    }
    const first = createDb(url!);
    try {
      const wake = test.worker(first);
      await expect(wake(scheduledAt)).resolves.toBeUndefined();
      const baseline = await test.stored();
      expect(baseline).toMatchObject({
        ...quiet,
        routine: {
          nextRunAt: next(scheduledAt),
          watchState: {
            outcome: "baseline",
            fingerprint: sha256("ready"),
            checkedAt: checked(scheduledAt),
          },
        },
      });
      wakeups.push(routineWakeupJob(test.id, baseline.routine.nextRunAt!));
      await advance(wake);
    } finally {
      await first.prisma.$disconnect();
      await first.pool.end();
    }
    const midway = await test.stored();
    expect(midway).toMatchObject({
      ...quiet,
      routine: {
        nextRunAt: next(equalAt),
        watchState: {
          outcome: "unchanged",
          fingerprint: sha256("ready"),
          checkedAt: checked(equalAt),
        },
      },
    });
    const wake = test.worker(db);
    await advance(wake);
    const equal = await test.stored();
    expect(equal).toMatchObject({
      ...quiet,
      routine: {
        nextRunAt: next(equalAt),
        watchState: {
          outcome: "unchanged",
          fingerprint: sha256("ready"),
          checkedAt: checked(equalAt),
        },
      },
    });

    const changeAt = equal.routine.nextRunAt!;
    test.respond("updated");
    const backup = async () =>
      (
        await db.pool.query<{ run_at: Date }>(
          "SELECT run_at FROM graphile_worker._private_jobs WHERE key = $1",
          [routineWakeupJob(test.id, next(changeAt)).replaceKey],
        )
      ).rows;
    test.failBackup(true);
    await expect(wake(changeAt)).rejects.toThrow("wakeup rollback");
    expect(await test.stored()).toEqual(equal);
    expect(await backup()).toEqual([]);
    test.failBackup(false);
    await expect(wake(changeAt)).resolves.toMatchObject({
      nextRunAt: next(changeAt),
      receipt: { code: "accepted", seq: 1n, start: true },
    });
    const changed = await test.stored();
    expect(changed).toMatchObject({
      ...quiet,
      routine: {
        nextRunAt: next(changeAt),
        watchState: {
          outcome: "changed",
          fingerprint: sha256("updated"),
          checkedAt: checked(changeAt),
        },
      },
      inbox: [
        {
          goalId: test.goalId,
          sourceId: test.id,
          kind: "scheduled",
          state: "ready",
          seq: 1n,
          eventKey: `routine-timer:${test.id}:${changeAt.toISOString()}`,
        },
      ],
    });
    await expect(wake(changeAt)).resolves.toBeUndefined();
    expect(await test.stored()).toEqual(changed);
    expect(await backup()).toEqual([{ run_at: next(changeAt) }]);
    expect(test.enqueued).toEqual([
      ...wakeups,
      { ...routineWakeupJob(test.id, next(changeAt)), keepExisting: true },
    ]);
  }, 30_000);

  it("preserves the last valid fingerprint across refusal and an equal read after resumption", async () => {
    const test = await fixture();
    const wake = test.worker(db);
    await wake(scheduledAt);
    const baseline = await test.stored();
    const refusalAt = baseline.routine.nextRunAt!;
    test.respond("forbidden", 403);
    await expect(wake(refusalAt)).resolves.toBeUndefined();
    const quiet = { inbox: [], batches: 0, runs: 0, tasks: 0, usage: 0 };
    expect(await test.stored()).toMatchObject({
      ...quiet,
      routine: {
        active: false,
        nextRunAt: null,
        watchState: {
          outcome: "failed",
          fingerprint: sha256("ready"),
          checkedAt: checked(refusalAt),
          detail: "HTTPS check returned status 403.",
        },
      },
    });
    expect(test.enqueued).toEqual([routineWakeupJob(test.id, refusalAt)]);

    // The production 403 path pauses. Resume the fixture with the saved observation intact.
    const recoveryAt = next(refusalAt);
    await test.resume(recoveryAt);
    test.respond("ready");
    await expect(wake(recoveryAt)).resolves.toBeUndefined();
    expect(await test.stored()).toMatchObject({
      ...quiet,
      routine: {
        nextRunAt: next(recoveryAt),
        watchState: {
          outcome: "unchanged",
          fingerprint: sha256("ready"),
          checkedAt: checked(recoveryAt),
        },
      },
    });
  });
});
