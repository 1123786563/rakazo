import { randomUUID } from "node:crypto";
import { createRouterClient } from "@orpc/server";
import { goalJobKey } from "@rakazo/adapter-kit";
import { createGoalReschedule, createRunRuntime, GraphileJobPublisher } from "@rakazo/adapters";
import {
  asSystem,
  createDb,
  createGoalDb,
  provisionMessagingIdentity,
  runAsSystem,
} from "@rakazo/db";
import { afterAll, describe, expect, it, onTestFinished, vi } from "vitest";
import type { RouterDeps } from "../router.js";
import { createRouter } from "../router.js";
import { createScheduledGoalControls } from "./control.js";

const url = process.env.DATABASE_URL;
describe.runIf(process.env.VERIFY_DATABASE === "1" && url)("goal control scheduling", () => {
  const writer = createDb(url!);
  const reader = createDb(url!);
  const setup = asSystem(writer.prisma);
  const observed = asSystem(reader.prisma);
  const jobs = new GraphileJobPublisher(writer.pool);
  const spaces: string[] = [];
  const users: string[] = [];
  const addresses: string[] = [];
  const keys = new Set<string>();

  afterAll(async () => {
    try {
      for (const key of keys) await jobs.cancel(key);
      await setup.goal.deleteMany({ where: { spaceId: { in: spaces } } });
      await setup.messagingIdentity.deleteMany({ where: { address: { in: addresses } } });
      await setup.organization.deleteMany({ where: { id: { in: spaces } } });
      await setup.user.deleteMany({ where: { id: { in: users } } });
    } finally {
      await jobs.close();
      for (const db of [reader, writer]) {
        await db.prisma.$disconnect();
        await db.pool.end();
      }
    }
  });

  async function fixture() {
    const address = `${randomUUID()}@example.test`;
    const { spaceId, userId, botId } = await runAsSystem("prepare a scheduling fixture", () =>
      provisionMessagingIdentity(writer.prisma, { provider: "email", address }),
    );
    spaces.push(spaceId);
    users.push(userId);
    addresses.push(address);
    const { id: membershipId } = await setup.spaceMember.findFirstOrThrow({
      where: { spaceId, userId },
    });
    const { id: threadId } = await setup.thread.create({
      data: { spaceId, userId, memberBotId: botId, memberUserId: userId },
    });
    const goalId = randomUUID();
    const timerId = randomUUID();
    const due = new Date("2026-01-15T09:00:00Z");
    const sourceId = randomUUID();
    const rebindRef = randomUUID();
    const goalSource = { goalId_sourceId: { goalId, sourceId: timerId } };
    const workId = `${goalId}/${timerId}`;
    const job = (generation: string) => goalJobKey({ stage: "timer", workId, generation });
    for (const generation of ["2", "3", "4", "5"]) keys.add(job(generation).key);
    await setup.$transaction(async (tx) => {
      await tx.goal.create({
        data: {
          id: goalId,
          spaceId,
          ownerId: userId,
          membershipId,
          botId,
          threadId,
          creationKey: randomUUID(),
          creationHash: "fixture",
          instructionRef: "fixture",
          policyRef: "read",
          phase: "idle",
        },
      });
      await tx.connection.createMany({
        data: [timerId, sourceId, rebindRef].map((id) => ({
          id,
          spaceId,
          userId,
          connectorId: "mail",
          provider: "imap",
          displayName: "Inbox",
          status: "connected",
        })),
      });
      await tx.goalSource.createMany({
        data: [timerId, sourceId].map((id) => ({
          goalId,
          sourceId: id,
          bindingRef: id,
          mode: "append" as const,
        })),
      });
      // Seed an already armed generation with the authority that was current when it was armed.
      await tx.goalTimer.create({
        data: {
          goalId,
          timerId,
          dueAt: due,
          version: 2n,
          snapshotVersion: 2n,
          zone: "UTC",
          state: "armed",
          sourceEpoch: 1n,
          grantEpoch: 1n,
          bindingRef: timerId,
        },
      });
      await jobs.enqueueIn(tx, {
        name: "goal.recover",
        payload: job("2").payload,
        replaceKey: job("2").key,
        availableAt: new Date(due.getTime() + 30_000),
      });
    });
    async function state() {
      const goal = await observed.goal.findUniqueOrThrow({
        where: { id: goalId },
        select: {
          phase: true,
          revision: true,
          grantEpoch: true,
          nextSeq: true,
          _count: { select: { journals: true, batches: true } },
        },
      });
      const timer = await observed.goalTimer.findUniqueOrThrow({
        where: { goalId_timerId: { goalId, timerId } },
      });
      const inbox = await observed.goalInbox.findMany({
        where: { goalId },
        select: { kind: true, inputRef: true, eventKey: true },
      });
      const backups = await reader.pool.query<{ key: string }>(
        "select key from graphile_worker._private_jobs where key = any($1) order by key",
        [["2", "3", "4", "5"].map((version) => job(version).key)],
      );
      const goalCount = await observed.goal.count({ where: { spaceId } });
      return { goal, goalCount, timer, inbox, keys: backups.rows.map(({ key }) => key) };
    }
    const refresh = vi.fn(state);
    const scope = { spaceId, userId };
    const pause = { op: "pause" as const, goalId, commandId: randomUUID(), expectedRevision: "1" };
    const controls = createScheduledGoalControls(writer.prisma, jobs, async () => {
      await refresh();
    });
    function makeRuntime() {
      type Params = Parameters<typeof createRunRuntime>;
      return createRunRuntime(
        {
          defaultProvider: "fake",
          defaultModel: "example",
          webOrigin: "http://localhost:5173",
          encryptionKey: "test-key",
        } as Params[0],
        { stack: { connector: {} }, integrationSettings: {} } as unknown as Params[1],
        {
          prisma: writer.prisma,
          jobs,
          events: {},
          runtime: {},
          pageRevisionRuntime: {},
          billingEnabled: true,
          goalRecoveryEnabled: true,
        } as unknown as Params[2],
      );
    }
    async function fire(generation: string) {
      const runtime = makeRuntime();
      try {
        const handler = runtime.jobHandlers["goal.recover"];
        if (!handler) throw new Error("Missing goal recovery handler");
        await handler(job(generation).payload);
      } finally {
        runtime.disposeGoalWakes();
      }
    }
    return {
      goalId,
      goalSource,
      timerId,
      sourceId,
      rebindRef,
      due,
      scope,
      pause,
      controls,
      state,
      refresh,
      job,
      makeRuntime,
      fire,
    };
  }

  it.each([true, false])(
    "routes commands through the committed timer service with activation %s",
    async (enabled) => {
      const f = await fixture();
      const runtime = f.makeRuntime();
      onTestFinished(() => runtime.disposeGoalWakes());
      const current = { supported: [1] };
      const router = createRouter({
        prisma: writer.prisma,
        jobs,
        refreshGoalWake: async () => {
          await f.refresh();
          await runtime.refreshNearestWake();
        },
        goalTrial: {
          spaceId: f.scope.spaceId,
          required: 1,
          producers: [current],
          consumers: { api: [current], worker: [current] },
          activation: enabled
            ? {
                authorize: async () => null,
                register: () => {
                  throw Error("not an activation");
                },
              }
            : undefined,
        },
        env: {
          defaultProvider: "fake",
          defaultModel: "example",
          webOrigin: "http://localhost:5173",
          sandboxProvider: "fake",
        },
        events: {},
        dataDir: "/tmp/rakazo-schedule-test",
      } as unknown as RouterDeps);
      const client = createRouterClient(router, {
        context: { actor: { ...f.scope, email: "owner@example.test", isDeploymentOwner: false } },
      });
      await client.goals.command(f.pause);
      expect(await f.state()).toMatchObject({ timer: { version: 3n }, keys: [f.job("3").key] });
      const resume = {
        ...f.pause,
        op: "resume" as const,
        expectedRevision: "2",
        commandId: randomUUID(),
      };
      await client.goals.command(resume);
      await client.goals.command(resume);
      expect(f.refresh).toHaveBeenCalledTimes(2);
      expect(await f.refresh.mock.results[1]?.value).toMatchObject({
        timer: { version: 4n },
        keys: [f.job("4").key],
      });
      const occurrence = {
        eventKey: `timer:${f.timerId}:4:${f.due.toISOString()}`,
        inputRef: null,
        kind: "timer",
      };
      await vi.waitFor(
        async () =>
          expect(await f.state()).toMatchObject({
            timer: { version: 4n, state: "fired" },
            keys: [],
            inbox: [occurrence],
          }),
        { timeout: 5000 },
      );
      await f.fire("2");
      await f.fire("3");
      await f.fire("4");
      expect((await f.state()).inbox).toEqual([occurrence]);
    },
  );
  it("moves pause and resume to generations three and four and consumes only the current wake", async () => {
    const f = await fixture();
    await f.controls.command(f.scope, f.pause);
    const paused = await f.state();
    expect(paused).toMatchObject({
      goal: { phase: "paused" },
      timer: { version: 3n, dueAt: f.due, grantEpoch: 2n },
      keys: [f.job("3").key],
    });
    await f.fire("2");
    await f.fire("3");
    expect(await f.state()).toEqual(paused);

    const resume = { ...f.pause, op: "resume", expectedRevision: "2", commandId: randomUUID() };
    await f.controls.command(f.scope, resume);
    const resumed = await f.state();
    expect(resumed).toMatchObject({
      timer: { version: 4n, dueAt: f.due, grantEpoch: 3n },
      keys: [f.job("4").key],
    });
    await f.fire("2");
    await f.fire("3");
    expect(await f.state()).toEqual(resumed);
    await f.fire("4");
    const accepted = await f.state();
    expect(accepted).toMatchObject({ timer: { state: "fired" }, keys: [] });
    expect(accepted.inbox).toEqual([expect.objectContaining({ kind: "timer", inputRef: null })]);
    await f.fire("4");
    expect(await f.state()).toEqual(accepted);

    expect(await f.controls.command(f.scope, resume)).toMatchObject({ code: "replayed" });
    expect(f.refresh).toHaveBeenCalledTimes(2);
    expect(await f.refresh.mock.results[0]?.value).toEqual(paused);
    expect(await f.refresh.mock.results[1]?.value).toEqual(resumed);
  });

  it("rolls back the control receipt, rearm and replacement backup together", async () => {
    const f = await fixture();
    const refreshAfterCommit = vi.fn(async () => {});
    const { rescheduleIn } = createGoalReschedule(jobs, refreshAfterCommit);
    const { goals } = createGoalDb(writer.prisma, {
      async afterControlIn(tx, change, timers) {
        expect(await rescheduleIn(tx, change, timers)).toMatchObject({ version: "3" });
        throw new Error("rollback scheduling");
      },
      refreshAfterCommit,
    });
    const before = await f.state();
    await expect(goals.command(f.scope, { ...f.pause, expectedRevision: 1n })).rejects.toThrow(
      "rollback scheduling",
    );
    expect(await f.state()).toEqual(before);
    expect(refreshAfterCommit).not.toHaveBeenCalled();
  });

  it("rearms after a source change and preserves the generation on a display edit", async () => {
    const f = await fixture();
    const port = createGoalReschedule(jobs, async () => {
      await f.refresh();
    });
    const { goals } = createGoalDb(writer.prisma, { ...port, afterControlIn: port.rescheduleIn });
    const revise = { goalId: f.goalId, commandId: randomUUID(), expectedRevision: 1n };
    const result = await goals.revise(f.scope, {
      ...revise,
      patch: { sourceSelections: [{ ref: f.timerId, mode: "append" }] },
    });
    expect(result).toMatchObject({
      changedSources: [f.sourceId],
      continued: { timerId: f.timerId, version: "3", scheduledFor: f.due },
    });
    const rebound = await f.state();
    expect(rebound).toMatchObject({
      goal: { grantEpoch: 2n },
      timer: { version: 3n, grantEpoch: 2n },
      keys: [f.job("3").key],
    });
    await f.fire("2");
    expect(await f.state()).toEqual(rebound);
    const display = await goals.revise(f.scope, {
      ...revise,
      commandId: randomUUID(),
      expectedRevision: 2n,
      patch: { display: { title: "Schedule" } },
    });
    expect(display).toMatchObject({ changedSources: [], continued: { version: "3" } });
    expect(await f.state()).toMatchObject({ timer: rebound.timer, keys: rebound.keys });
  });

  it.each(["stop", "clear"] as const)(
    "%s leaves no armed wake and ignores the old callback",
    async (op) => {
      const f = await fixture();
      const port = createGoalReschedule(jobs, async () => {
        await f.refresh();
      });
      const { goals } = createGoalDb(writer.prisma, { ...port, afterControlIn: port.rescheduleIn });
      const header = { goalId: f.goalId, commandId: randomUUID(), expectedRevision: 1n };
      const result =
        op === "stop"
          ? await goals.command(f.scope, { ...header, op })
          : await goals.revise(f.scope, { ...header, patch: { schedule: null } });
      expect(result).toHaveProperty("continued", undefined);
      const cancelled = await f.state();
      expect(cancelled.timer.state).toBe("cancelled");
      expect(cancelled.keys).toEqual([]);
      expect(f.refresh).toHaveBeenCalledTimes(1);
      await f.fire("2");
      expect(await f.state()).toEqual(cancelled);
    },
  );

  it("keeps committed state when refresh fails and does not refresh on replay", async () => {
    const f = await fixture();
    const refresh = vi.fn(async () => {
      throw new Error("refresh failed");
    });
    const controls = createScheduledGoalControls(writer.prisma, jobs, refresh);
    await expect(controls.command(f.scope, f.pause)).rejects.toThrow("refresh failed");
    expect(await f.state()).toMatchObject({ goal: { phase: "paused" }, timer: { version: 3n } });
    expect(await controls.command(f.scope, f.pause)).toMatchObject({ code: "replayed" });
    expect(refresh).toHaveBeenCalledTimes(1);
  });

  it.each(["binding", "grant", "disabled", "disconnected"] as const)(
    "does not revive the old appointment after a %s change while paused",
    async (change) => {
      const f = await fixture();
      await f.controls.command(f.scope, f.pause);
      if (change === "grant") {
        await setup.goal.update({
          where: { id: f.goalId },
          data: { grantEpoch: { increment: 1n } },
        });
      } else if (change === "disconnected") {
        await setup.connection.update({
          where: { id: f.timerId },
          data: { status: "disconnected" },
        });
      } else {
        await setup.goalSource.update({
          where: f.goalSource,
          data:
            change === "disabled"
              ? { enabled: false }
              : { bindingRef: f.rebindRef, epoch: { increment: 1n } },
        });
      }
      await f.controls.command(f.scope, {
        ...f.pause,
        op: "resume",
        expectedRevision: "2",
        commandId: randomUUID(),
      });
      await f.fire("2");
      await f.fire("3");
      await f.fire("4");
      expect(await f.state()).toMatchObject({
        goalCount: 1,
        inbox: [],
        keys: [],
        timer: { state: "cancelled" },
      });
    },
  );

  it("keeps a resume awaiting review from scheduling another run", async () => {
    const f = await fixture();
    await f.controls.command(f.scope, f.pause);
    await setup.goalBatch.create({
      data: { goalId: f.goalId, batchId: "batch", generation: 1n, state: "closed" },
    });
    await setup.goalAction.create({
      data: {
        goalId: f.goalId,
        actionId: "pending-outcome",
        batchId: "batch",
        requestHash: "fixture",
        grantEpoch: 1n,
        connectionVersion: 1n,
        expiresAt: f.due,
        state: "uncertain",
      },
    });
    await expect(
      f.controls.command(f.scope, {
        ...f.pause,
        op: "resume",
        expectedRevision: "2",
        commandId: randomUUID(),
      }),
    ).resolves.toMatchObject({ phase: "review" });
    await f.fire("3");
    await f.fire("4");
    expect(await f.state()).toMatchObject({ goal: { phase: "review" }, keys: [], inbox: [] });
  });

  it("ignores a current callback once its one-off source is disabled", async () => {
    const f = await fixture();
    await setup.goalSource.update({
      where: f.goalSource,
      data: { enabled: false, epoch: { increment: 1n } },
    });
    const revoked = await f.state();
    await f.fire("2");
    expect(await f.state()).toEqual(revoked);
  });
  it.each(["grant epoch", "source epoch", "binding"] as const)(
    "rejects the unchanged wake after changing its %s",
    async (authority) => {
      const f = await fixture();
      if (authority === "grant epoch") {
        await setup.goal.update({
          where: { id: f.goalId },
          data: { grantEpoch: { increment: 1n } },
        });
      } else {
        await setup.goalSource.update({
          where: f.goalSource,
          data:
            authority === "source epoch"
              ? { epoch: { increment: 1n } }
              : { bindingRef: f.rebindRef },
        });
      }
      const changed = await f.state();
      await f.fire("2");
      expect(await f.state()).toEqual(changed);
    },
  );
});
