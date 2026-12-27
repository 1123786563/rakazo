import { createHash, randomUUID } from "node:crypto";
import type { GoalJobPayload } from "@rakazo/adapter-kit";
import { goalJobKey } from "@rakazo/adapter-kit";
import { deferred, flush } from "@rakazo/core/test-async";
import {
  asSystem,
  createDb,
  isForeignKeyViolation,
  runAsTenant,
  withTransactionRetry,
} from "@rakazo/db";
import { unwrapJobPayload } from "@rakazo/logging";
import type { PoolClient } from "pg";
import { Pool } from "pg";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { GraphileJobPublisher } from "../runs/wakeups/wakeup.js";
import type { FollowUpTimer, FollowUpTimerRef, FollowUpWake } from "./timer.js";
import {
  createGoalTimers,
  FOLLOW_UP_BACKUP_MARGIN_SECONDS,
  FollowUpTimerConflictError,
  FollowUpWakes,
  MAX_ALARM_DELAY_MS,
  nearestFollowUpWake,
} from "./timer.js";

const at = (text: string) => new Date(text);
const TX_OPTIONS = { timeout: 30_000, maxWait: 15_000 };

async function rejected(promise: Promise<unknown>): Promise<unknown> {
  try {
    await promise;
  } catch (error) {
    return error;
  }
  throw new Error("Expected the promise to reject");
}

/** The Prisma error code and the PostgreSQL SQLSTATE Prisma's driver adapter carries. */
function adapterCode(error: unknown): {
  code?: string;
  originalCode?: string;
  originalMessage?: string;
} {
  const raw = error as {
    code?: string;
    meta?: {
      driverAdapterError?: { cause?: { originalCode?: string; originalMessage?: string } };
    };
  };
  return {
    code: raw?.code,
    originalCode: raw?.meta?.driverAdapterError?.cause?.originalCode,
    originalMessage: raw?.meta?.driverAdapterError?.cause?.originalMessage,
  };
}

function expectConflict(error: unknown): void {
  expect(error).toBeInstanceOf(FollowUpTimerConflictError);
  const conflict = error as FollowUpTimerConflictError;
  expect(conflict.name).toBe("FollowUpTimerConflictError");
  expect(conflict.kind).toBe("CONFLICT");
  expect(conflict.code).toBe("CONFLICT");
}

type FakeTimers = {
  armed: Array<{ handle: number; fire: () => void; milliseconds: number }>;
  cleared: number[];
  now: () => Date;
  setNow: (text: string) => void;
  setTimer: (fire: () => void, milliseconds: number) => ReturnType<typeof setTimeout>;
  clearTimer: (handle: ReturnType<typeof setTimeout>) => void;
  fireCurrent: () => void;
};

function fakeTimers(start = "2026-01-15T08:00:00.000Z"): FakeTimers {
  let clock = at(start);
  let next = 1;
  const armed: FakeTimers["armed"] = [];
  const cleared: number[] = [];
  return {
    armed,
    cleared,
    now: () => clock,
    setNow: (text) => {
      clock = at(text);
    },
    setTimer: (fire, milliseconds) => {
      const handle = next++;
      armed.push({ handle, fire, milliseconds });
      return handle as unknown as ReturnType<typeof setTimeout>;
    },
    clearTimer: (handle) => {
      const id = handle as unknown as number;
      cleared.push(id);
      const index = armed.findIndex((timer) => timer.handle === id);
      if (index >= 0) armed.splice(index, 1);
    },
    fireCurrent: () => {
      // A fired timer is spent, as with a real setTimeout.
      const current = armed.pop();
      if (!current) throw new Error("no armed fake timer");
      current.fire();
    },
  };
}

function wake(
  goalId: string,
  timerId: string,
  version: string,
  scheduledFor: string,
): FollowUpWake {
  return { goalId, timerId, version, scheduledFor: at(scheduledFor) };
}

describe("follow-up wakes", () => {
  it("sets one alarm for the nearest wake and keeps it when a later wake registers", () => {
    const timers = fakeTimers();
    const due: unknown[][] = [];
    const wakes = new FollowUpWakes({
      due: (...args: unknown[]) => {
        due.push(args);
      },
      now: timers.now,
      setTimer: timers.setTimer,
      clearTimer: timers.clearTimer,
    });

    wakes.register(wake("g1", "t1", "2", "2026-01-15T08:10:00.000Z"));
    expect(timers.armed).toHaveLength(1);
    expect(timers.armed[0]).toMatchObject({ milliseconds: 600_000 });
    const firstHandle = timers.armed[0]!.handle;

    wakes.register(wake("g1", "t2", "1", "2026-01-15T08:20:00.000Z"));
    expect(timers.armed).toHaveLength(1);
    expect(timers.armed[0]).toMatchObject({ handle: firstHandle, milliseconds: 600_000 });
    expect(timers.cleared).toEqual([]);

    // An earlier wake replaces the alarm, and the superseded callback is inert.
    const superseded = timers.armed[0]!.fire;
    wakes.register(wake("g2", "t9", "1", "2026-01-15T08:05:00.000Z"));
    expect(timers.armed).toHaveLength(1);
    expect(timers.armed[0]).toMatchObject({ milliseconds: 300_000 });
    expect(timers.cleared).toEqual([firstHandle]);
    superseded();
    expect(due).toEqual([]);

    // The nearest passes the timer identity, the generation and the original due instant.
    timers.setNow("2026-01-15T08:05:00.000Z");
    timers.fireCurrent();
    expect(due).toEqual([[{ goalId: "g2", timerId: "t9" }, "1", at("2026-01-15T08:05:00.000Z")]]);
    expect(timers.armed).toHaveLength(1);
    expect(timers.armed[0]).toMatchObject({ milliseconds: 300_000 });
    timers.setNow("2026-01-15T08:10:00.000Z");
    timers.fireCurrent();
    expect(due[1]).toEqual([{ goalId: "g1", timerId: "t1" }, "2", at("2026-01-15T08:10:00.000Z")]);
    expect(timers.armed[0]).toMatchObject({ milliseconds: 600_000 });
    timers.setNow("2026-01-15T08:20:00.000Z");
    timers.fireCurrent();
    expect(due[2]).toEqual([{ goalId: "g1", timerId: "t2" }, "1", at("2026-01-15T08:20:00.000Z")]);
    expect(timers.armed).toEqual([]);
  });

  it("replaces the same timer's older generation and never calls the superseded one", () => {
    const timers = fakeTimers();
    const due: unknown[][] = [];
    const wakes = new FollowUpWakes({
      due: (...args: unknown[]) => {
        due.push(args);
      },
      now: timers.now,
      setTimer: timers.setTimer,
      clearTimer: timers.clearTimer,
    });

    wakes.register(wake("g1", "t1", "2", "2026-01-15T08:05:00.000Z"));
    const generationTwo = timers.armed[0]!.fire;
    wakes.register(wake("g1", "t1", "3", "2026-01-15T08:15:00.000Z"));
    expect(timers.armed).toHaveLength(1);
    expect(timers.armed[0]).toMatchObject({ milliseconds: 900_000 });
    expect(timers.cleared).toHaveLength(1);

    generationTwo();
    expect(due).toEqual([]);
    timers.setNow("2026-01-15T08:15:00.000Z");
    timers.fireCurrent();
    expect(due).toEqual([[{ goalId: "g1", timerId: "t1" }, "3", at("2026-01-15T08:15:00.000Z")]]);
    expect(timers.armed).toEqual([]);
  });

  it("orders equal instants by goal id and then timer id", () => {
    const timers = fakeTimers();
    const due: unknown[][] = [];
    const wakes = new FollowUpWakes({
      due: (...args: unknown[]) => {
        due.push(args);
      },
      now: timers.now,
      setTimer: timers.setTimer,
      clearTimer: timers.clearTimer,
    });

    // Distinct versions make the firing order visible: goal id first, then timer id.
    wakes.register(wake("g2", "t1", "5", "2026-01-15T08:10:00.000Z"));
    wakes.register(wake("g1", "t9", "7", "2026-01-15T08:10:00.000Z"));
    wakes.register(wake("g1", "t2", "9", "2026-01-15T08:10:00.000Z"));
    expect(timers.armed).toHaveLength(1);
    timers.setNow("2026-01-15T08:10:00.000Z");
    for (const expected of [
      { goalId: "g1", timerId: "t2", version: "9" },
      { goalId: "g1", timerId: "t9", version: "7" },
      { goalId: "g2", timerId: "t1", version: "5" },
    ]) {
      timers.fireCurrent();
      expect(due[due.length - 1]).toEqual([
        { goalId: expected.goalId, timerId: expected.timerId },
        expected.version,
        at("2026-01-15T08:10:00.000Z"),
      ]);
    }
    expect(timers.armed).toEqual([]);
  });

  it("arms with zero delay once a registered wake is already due", () => {
    const timers = fakeTimers("2026-01-15T08:10:00.000Z");
    const wakes = new FollowUpWakes({
      due: () => undefined,
      now: timers.now,
      setTimer: timers.setTimer,
      clearTimer: timers.clearTimer,
    });
    wakes.register(wake("g1", "t1", "1", "2026-01-15T08:05:00.000Z"));
    expect(timers.armed).toHaveLength(1);
    expect(timers.armed[0]).toMatchObject({ milliseconds: 0 });
  });

  it("caps a far-future alarm and re-arms in bounded steps until the wake is due", () => {
    const timers = fakeTimers();
    const due: unknown[][] = [];
    const wakes = new FollowUpWakes({
      due: (...args: unknown[]) => {
        due.push(args);
      },
      now: timers.now,
      setTimer: timers.setTimer,
      clearTimer: timers.clearTimer,
    });

    wakes.register(wake("g1", "t1", "1", "2026-02-16T08:00:00.000Z"));
    expect(timers.armed).toHaveLength(1);
    expect(timers.armed[0]).toMatchObject({ milliseconds: MAX_ALARM_DELAY_MS });

    // Node would fire a longer delay at once; the clamped alarm re-arms with what is left.
    timers.setNow("2026-02-08T08:00:00.000Z");
    timers.fireCurrent();
    expect(due).toEqual([]);
    expect(timers.armed).toHaveLength(1);
    expect(timers.armed[0]).toMatchObject({ milliseconds: 8 * 24 * 60 * 60 * 1000 });

    timers.setNow("2026-02-16T08:00:00.000Z");
    timers.fireCurrent();
    expect(due).toEqual([[{ goalId: "g1", timerId: "t1" }, "1", at("2026-02-16T08:00:00.000Z")]]);
    expect(timers.armed).toEqual([]);
  });

  it("re-arms an alarm that fires early without calling due or losing its wake", () => {
    const timers = fakeTimers();
    const due: unknown[][] = [];
    const wakes = new FollowUpWakes({
      due: (...args: unknown[]) => {
        due.push(args);
      },
      now: timers.now,
      setTimer: timers.setTimer,
      clearTimer: timers.clearTimer,
    });

    wakes.register(wake("g1", "t1", "1", "2026-01-15T09:00:00.000Z"));
    timers.fireCurrent();
    expect(due).toEqual([]);
    expect(timers.armed).toHaveLength(1);
    expect(timers.armed[0]).toMatchObject({ milliseconds: 60 * 60 * 1000 });

    // The wake is still registered: a later timer leaves the re-armed alarm in place.
    wakes.register(wake("g1", "t2", "1", "2026-01-15T10:00:00.000Z"));
    expect(timers.armed).toHaveLength(1);
    expect(timers.cleared).toEqual([]);

    timers.setNow("2026-01-15T09:00:00.000Z");
    timers.fireCurrent();
    expect(due).toEqual([[{ goalId: "g1", timerId: "t1" }, "1", at("2026-01-15T09:00:00.000Z")]]);
    expect(timers.armed).toHaveLength(1);
    expect(timers.armed[0]).toMatchObject({ milliseconds: 60 * 60 * 1000 });
  });

  it("arms the next nearest wake before a slow due handler settles", () => {
    const timers = fakeTimers();
    const due: Array<[FollowUpTimerRef, string, Date]> = [];
    const settled = deferred();
    const wakes = new FollowUpWakes({
      due: (timer, version, scheduledFor) => {
        due.push([timer, version, scheduledFor]);
        return settled.promise;
      },
      now: timers.now,
      setTimer: timers.setTimer,
      clearTimer: timers.clearTimer,
    });

    wakes.register(wake("g1", "t1", "1", "2026-01-15T08:05:00.000Z"));
    wakes.register(wake("g1", "t2", "1", "2026-01-15T08:10:00.000Z"));
    timers.setNow("2026-01-15T08:05:00.000Z");
    timers.fireCurrent();
    // The second wake's alarm exists before the due promise settles.
    expect(due).toEqual([[{ goalId: "g1", timerId: "t1" }, "1", at("2026-01-15T08:05:00.000Z")]]);
    expect(timers.armed).toHaveLength(1);
    expect(timers.armed[0]).toMatchObject({ milliseconds: 300_000 });

    settled.resolve();
    timers.setNow("2026-01-15T08:10:00.000Z");
    timers.fireCurrent();
    expect(due).toHaveLength(2);
    expect(timers.armed).toEqual([]);
  });

  it("keeps the armed wake when an older generation or a repeat registers", () => {
    const timers = fakeTimers();
    const due: Array<[FollowUpTimerRef, string, Date]> = [];
    const wakes = new FollowUpWakes({
      due: (timer, version, scheduledFor) => {
        due.push([timer, version, scheduledFor]);
      },
      now: timers.now,
      setTimer: timers.setTimer,
      clearTimer: timers.clearTimer,
    });

    wakes.register(wake("g1", "t1", "2", "2026-01-15T08:10:00.000Z"));
    // A stale read of the older generation never moves the alarm.
    wakes.register(wake("g1", "t1", "1", "2026-01-15T08:05:00.000Z"));
    expect(timers.armed).toHaveLength(1);
    expect(timers.armed[0]).toMatchObject({ milliseconds: 600_000 });
    expect(timers.cleared).toEqual([]);
    // Repeating the armed registration changes nothing either.
    wakes.register(wake("g1", "t1", "2", "2026-01-15T08:10:00.000Z"));
    expect(timers.armed).toHaveLength(1);

    timers.setNow("2026-01-15T08:10:00.000Z");
    timers.fireCurrent();
    expect(due).toEqual([[{ goalId: "g1", timerId: "t1" }, "2", at("2026-01-15T08:10:00.000Z")]]);
    expect(timers.armed).toEqual([]);
  });

  it("logs a failing due call and still arms the next nearest wake", async () => {
    const timers = fakeTimers();
    const due: unknown[][] = [];
    const wakes = new FollowUpWakes({
      due: (_timer, version, scheduledFor) => {
        due.push([version, scheduledFor]);
        return Promise.reject(new Error("runtime read failed"));
      },
      now: timers.now,
      setTimer: timers.setTimer,
      clearTimer: timers.clearTimer,
    });
    wakes.register(wake("g1", "t1", "1", "2026-01-15T08:05:00.000Z"));
    wakes.register(wake("g1", "t2", "1", "2026-01-15T08:10:00.000Z"));
    timers.setNow("2026-01-15T08:05:00.000Z");
    timers.fireCurrent();
    await flush();
    expect(due).toEqual([["1", at("2026-01-15T08:05:00.000Z")]]);
    expect(timers.armed).toHaveLength(1);
    expect(timers.armed[0]).toMatchObject({ milliseconds: 300_000 });
  });

  it("clears the alarm and forgets wakes on dispose, and a cleared callback is inert", () => {
    const timers = fakeTimers();
    const due: unknown[][] = [];
    const wakes = new FollowUpWakes({
      due: (...args: unknown[]) => {
        due.push(args);
      },
      now: timers.now,
      setTimer: timers.setTimer,
      clearTimer: timers.clearTimer,
    });
    wakes.register(wake("g1", "t1", "1", "2026-01-15T08:05:00.000Z"));
    const pending = timers.armed[0]!.fire;
    wakes.dispose();
    expect(timers.armed).toEqual([]);
    pending();
    expect(due).toEqual([]);

    wakes.register(wake("g1", "t1", "2", "2026-01-15T08:07:00.000Z"));
    expect(timers.armed).toHaveLength(1);
    timers.setNow("2026-01-15T08:07:00.000Z");
    timers.fireCurrent();
    expect(due).toEqual([[{ goalId: "g1", timerId: "t1" }, "2", at("2026-01-15T08:07:00.000Z")]]);
  });
});

const databaseUrl = process.env.DATABASE_URL;
const migrationUrl = process.env.DATABASE_MIGRATION_URL;
const describePostgres =
  process.env.VERIFY_DATABASE && databaseUrl && migrationUrl ? describe : describe.skip;

const DUE_1 = at("2026-01-16T09:00:00.000Z");
const DUE_2 = at("2026-01-16T08:00:00.000Z");
const DUE_A = at("2026-01-16T07:00:00.000Z");
const DUE_B = at("2026-01-16T06:00:00.000Z");

type BackupRow = {
  key: string;
  identifier: string;
  queueName: string | null;
  payload: GoalJobPayload;
  runAt: Date;
  attempts: number;
  lastError: string | null;
};

describePostgres("follow-up timers (PostgreSQL)", () => {
  const db = createDb(databaseUrl!);
  const observer = createDb(databaseUrl!);
  const system = asSystem(db.prisma);
  const observed = asSystem(observer.prisma);
  const writerPool = new Pool({ connectionString: databaseUrl, max: 4 });
  const reader = new Pool({ connectionString: databaseUrl, max: 2 });
  const rawPool = new Pool({ connectionString: migrationUrl!, max: 10 });
  const publisher = new GraphileJobPublisher(writerPool);
  const suffix = randomUUID();
  const organization = `goal-timer-adapter-org-${suffix}`;
  const space = `goal-timer-adapter-space-${suffix}`;
  const userIds: string[] = [];
  const routineIds: string[] = [];
  const keys = new Set<string>();
  let ada: { userId: string; membershipId: string; threadId: string };
  let botId = "";
  let bindingRef = "";
  let clock = at("2026-01-15T08:00:00.000Z");
  const timers = createGoalTimers(publisher, () => clock);

  const goalId = (name: string) => `goal-timer-adapter-${name}-${suffix}`;

  function timerKey(name: string, timerId: string, generation: string): string {
    const built = goalJobKey({
      stage: "timer",
      workId: `${name}/${timerId}`,
      generation,
    }).key;
    keys.add(built);
    return built;
  }

  /** Reads rows through the reader pool, another connection from the writer's. */
  async function rowsByKey(backupKey: string): Promise<BackupRow[]> {
    const result = await reader.query<{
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
  }

  async function queueCounts(): Promise<number> {
    const result = await reader.query<{ total: string }>(
      "select count(*)::text as total from graphile_worker._private_jobs",
    );
    return Number(result.rows[0]!.total);
  }

  /** Every timer row of one goal, read on the second connection. */
  const storedTimers = (goal: string) =>
    observed.goalTimer.findMany({
      where: { goalId: goal },
      orderBy: { timerId: "asc" },
      select: { goalId: true, timerId: true, version: true, dueAt: true, zone: true, state: true },
    });

  /** A goal of Ada's with one one-off source and no timer yet. */
  async function newSource(name: string, sourceId = "once", id?: string) {
    const goal = id ?? goalId(name);
    await system.goal.create({
      data: {
        id: goal,
        spaceId: space,
        ownerId: ada.userId,
        membershipId: ada.membershipId,
        botId,
        threadId: ada.threadId,
        creationKey: `k-${goal}`,
        creationHash: `hash-${goal}`,
        instructionRef: `instruction-${goal}`,
        policyRef: `policy-${goal}`,
      },
    });
    await system.goalSource.create({
      data: { goalId: goal, sourceId, bindingRef, routineId: null, mode: "delta" },
    });
    return { goal, timerId: sourceId };
  }

  async function bindSource(goal: string, sourceId: string, routineId: string | null = null) {
    await system.goalSource.create({
      data: { goalId: goal, sourceId, bindingRef, routineId, mode: "delta" },
    });
  }

  const timerOf = (goal: string, timerId: string, zone = "UTC") => ({
    goalId: goal,
    timerId,
    zone,
  });

  async function addRoutine(name: string): Promise<string> {
    const routine = await system.routine.create({
      data: {
        spaceId: space,
        botId,
        userId: ada.userId,
        name,
        prompt: `Prompt of ${name}`,
        crons: [],
      },
      select: { id: true },
    });
    routineIds.push(routine.id);
    return routine.id;
  }

  type SourceState = {
    timers: Array<{ timerId: string; version: string; state: string; dueAt: string }>;
    source: { exists: boolean; routineId: string | null };
    jobs: Array<{ key: string; runAt: string }>;
  };

  /** The timer rows, source binding and queued backup jobs of one goal's source. */
  async function stateOf(goal: string, timerId = "once"): Promise<SourceState> {
    const timers = await observed.goalTimer.findMany({
      where: { goalId: goal },
      orderBy: { timerId: "asc" },
      select: { timerId: true, version: true, state: true, dueAt: true },
    });
    const source = await observed.goalSource.findUnique({
      where: { goalId_sourceId: { goalId: goal, sourceId: timerId } },
      select: { routineId: true },
    });
    const jobs = await rawPool.query<{ key: string; run_at: Date }>(
      "select key, run_at from graphile_worker._private_jobs where key like $1 order by key",
      [`%${goal}%`],
    );
    return {
      timers: timers.map((row) => ({
        timerId: row.timerId,
        version: row.version.toString(),
        state: row.state,
        dueAt: row.dueAt.toISOString(),
      })),
      source: { exists: Boolean(source), routineId: source?.routineId ?? null },
      jobs: jobs.rows.map((row) => ({ key: row.key, runAt: new Date(row.run_at).toISOString() })),
    };
  }

  const backupKey = (goal: string, timerId: string, generation: string): string =>
    timerKey(goal, timerId, generation);

  function backupRunAt(dueAt: Date): string {
    return new Date(dueAt.getTime() + FOLLOW_UP_BACKUP_MARGIN_SECONDS * 1000).toISOString();
  }

  async function transactionPid(tx: {
    $queryRaw<T = unknown>(query: TemplateStringsArray, ...values: unknown[]): Promise<T>;
  }): Promise<number> {
    const rows = await tx.$queryRaw<
      Array<{ pid: number | bigint }>
    >`select pg_backend_pid() as pid`;
    return Number(rows[0]!.pid);
  }

  async function rawSession(): Promise<{ client: PoolClient; pid: number }> {
    const client = await rawPool.connect();
    const { rows } = await client.query<{ pid: number }>("select pg_backend_pid() as pid");
    return { client, pid: rows[0]!.pid };
  }

  /** Polls pg_stat_activity (never a fixed sleep for correctness) until the holder blocks the waiter. */
  async function waitBlockedBy(waiterPid: number, blockerPid: number): Promise<void> {
    await vi.waitFor(
      async () => {
        const { rows } = await rawPool.query<{
          wait_event_type: string | null;
          blockers: number[];
        }>(
          "select wait_event_type, pg_blocking_pids(pid) as blockers from pg_stat_activity where pid = $1",
          [waiterPid],
        );
        const row = rows[0];
        expect(row?.wait_event_type).toBe("Lock");
        expect(row?.blockers ?? []).toContain(blockerPid);
      },
      { timeout: 15_000, interval: 20 },
    );
  }

  beforeAll(async () => {
    await system.organization.create({
      data: {
        id: organization,
        name: "Goal timer adapter",
        slug: organization,
        createdAt: new Date(),
      },
    });
    await system.space.create({ data: { id: space, organizationId: organization, name: "Goals" } });
    const userId = `goal-timer-adapter-ada-${suffix}`;
    userIds.push(userId);
    await system.user.create({
      data: { id: userId, name: "Ada", email: `${userId}@example.test`, emailVerified: false },
    });
    await system.member.create({
      data: {
        id: randomUUID(),
        organizationId: organization,
        userId,
        role: "owner",
        createdAt: new Date(),
      },
    });
    botId = (
      await system.bot.create({ data: { spaceId: space, userId, name: "Planner", color: "blue" } })
    ).id;
    const membership = await system.spaceMember.create({
      data: {
        id: randomUUID(),
        organizationId: organization,
        spaceId: space,
        userId,
        role: "owner",
        createdAt: new Date(),
      },
    });
    const thread = await system.thread.create({
      data: { spaceId: space, userId, memberBotId: botId, memberUserId: userId },
    });
    ada = { userId, membershipId: membership.id, threadId: thread.id };
    bindingRef = (
      await system.connection.create({
        data: {
          spaceId: space,
          userId,
          connectorId: "mail",
          provider: "imap",
          displayName: "Inbox",
          status: "connected",
        },
        select: { id: true },
      })
    ).id;
  });

  beforeEach(() => {
    clock = at("2026-01-15T08:00:00.000Z");
  });

  afterEach(async () => {
    const mine = [...keys];
    keys.clear();
    for (const backupKey of mine) await publisher.cancel(backupKey);
    const routines = routineIds.splice(0);
    if (routines.length) await system.routine.deleteMany({ where: { id: { in: routines } } });
    await system.goal.deleteMany({ where: { spaceId: space } });
  });

  afterAll(async () => {
    try {
      await system.goal.deleteMany({ where: { spaceId: space } });
      await system.organization.deleteMany({ where: { id: organization } });
      await system.user.deleteMany({ where: { id: { in: userIds } } });
    } finally {
      await publisher.close();
      await reader.end();
      await rawPool.end();
      await writerPool.end();
      await db.prisma.$disconnect();
      await db.pool.end();
      await observer.prisma.$disconnect();
      await observer.pool.end();
    }
  });

  it("creates generation 1 with its backup and reads both back after commit", async () => {
    const { goal, timerId } = await newSource("create");
    clock = at("2026-01-15T08:00:00.000Z");
    const dueAt = at("2026-01-16T09:00:00.000Z");
    const key = timerKey(goal, timerId, "1");

    const wake = await system.$transaction((tx) =>
      timers.armFollowUpIn(tx, timerOf(goal, timerId), "0", dueAt),
    );

    expect(key).toBe(`goal.job:["timer","${goal}/${timerId}","1"]`);
    expect(wake).toEqual({ goalId: goal, timerId, version: "1", scheduledFor: dueAt });
    expect(wake.scheduledFor).not.toBe(dueAt);
    expect(await storedTimers(goal)).toEqual([
      { goalId: goal, timerId, version: 1n, dueAt, zone: "UTC", state: "armed" },
    ]);
    expect(await rowsByKey(key)).toEqual([
      {
        key,
        identifier: "goal.recover",
        queueName: null,
        payload: { version: 1, stage: "timer", workId: `${goal}/${timerId}`, generation: "1" },
        runAt: at("2026-01-16T09:00:30.000Z"),
        attempts: 0,
        lastError: null,
      },
    ]);
  });

  it("leaves zero timer rows and zero job rows when the arming transaction rolls back", async () => {
    const { goal, timerId } = await newSource("rollback");
    const key = timerKey(goal, timerId, "1");
    const before = await queueCounts();

    const failing = system.$transaction(async (tx) => {
      const wake = await timers.armFollowUpIn(
        tx,
        timerOf(goal, timerId),
        "0",
        at("2026-01-16T09:00:00.000Z"),
      );
      expect(wake.version).toBe("1");
      throw new Error("business rollback after arming a timer");
    });

    await expect(failing).rejects.toThrow("business rollback after arming a timer");
    expect(await storedTimers(goal)).toEqual([]);
    expect(await rowsByKey(key)).toEqual([]);
    expect(await queueCounts()).toBe(before);
  });

  it("brings tomorrow's follow-up forward to today, swaps the backup and refuses the stale generation", async () => {
    const { goal, timerId } = await newSource("scene");
    const timer = timerOf(goal, timerId);
    const tomorrow = at("2026-01-16T09:00:00.000Z");
    const today = at("2026-01-15T09:00:00.000Z");
    const gen1 = timerKey(goal, timerId, "1");
    const gen2 = timerKey(goal, timerId, "2");
    const gen3 = timerKey(goal, timerId, "3");

    await system.$transaction((tx) => timers.armFollowUpIn(tx, timer, "0", tomorrow));
    expect(
      await system.$transaction((tx) => timers.armFollowUpIn(tx, timer, "1", tomorrow)),
    ).toEqual({ goalId: goal, timerId, version: "2", scheduledFor: tomorrow });
    expect(await rowsByKey(gen1)).toEqual([]);
    expect(await rowsByKey(gen2)).toEqual([
      expect.objectContaining({
        runAt: at("2026-01-16T09:00:30.000Z"),
        payload: { version: 1, stage: "timer", workId: `${goal}/${timerId}`, generation: "2" },
      }),
    ]);

    const wake = await system.$transaction((tx) => timers.armFollowUpIn(tx, timer, "2", today));
    expect(wake).toEqual({ goalId: goal, timerId, version: "3", scheduledFor: today });
    expect(await storedTimers(goal)).toEqual([
      { goalId: goal, timerId, version: 3n, dueAt: today, zone: "UTC", state: "armed" },
    ]);
    expect(await rowsByKey(gen1)).toEqual([]);
    expect(await rowsByKey(gen2)).toEqual([]);
    expect(await rowsByKey(gen3)).toEqual([
      {
        key: gen3,
        identifier: "goal.recover",
        queueName: null,
        payload: { version: 1, stage: "timer", workId: `${goal}/${timerId}`, generation: "3" },
        runAt: at("2026-01-15T09:00:30.000Z"),
        attempts: 0,
        lastError: null,
      },
    ]);

    const before = await queueCounts();
    const repeat = system.$transaction((tx) =>
      timers.armFollowUpIn(tx, timer, "2", at("2026-01-15T08:30:00.000Z")),
    );
    await expect(repeat).rejects.toBeInstanceOf(FollowUpTimerConflictError);
    await expect(repeat).rejects.toMatchObject({ kind: "CONFLICT" });
    expect(await storedTimers(goal)).toEqual([
      { goalId: goal, timerId, version: 3n, dueAt: today, zone: "UTC", state: "armed" },
    ]);
    expect(await rowsByKey(gen2)).toEqual([]);
    expect(await rowsByKey(gen3)).toMatchObject([{ runAt: at("2026-01-15T09:00:30.000Z") }]);
    expect(await queueCounts()).toBe(before);
  });

  it("keeps the armed row and its backup intact when a replace rolls back", async () => {
    const { goal, timerId } = await newSource("replace-rollback");
    const timer = timerOf(goal, timerId);
    const tomorrow = at("2026-01-16T09:00:00.000Z");
    const gen1 = timerKey(goal, timerId, "1");
    const gen2 = timerKey(goal, timerId, "2");
    await system.$transaction((tx) => timers.armFollowUpIn(tx, timer, "0", tomorrow));
    const before = await queueCounts();

    const failing = system.$transaction(async (tx) => {
      const wake = await timers.armFollowUpIn(tx, timer, "1", at("2026-01-15T09:00:00.000Z"));
      expect(wake.version).toBe("2");
      throw new Error("business rollback after rescheduling a timer");
    });

    await expect(failing).rejects.toThrow("business rollback after rescheduling a timer");
    expect(await storedTimers(goal)).toEqual([
      { goalId: goal, timerId, version: 1n, dueAt: tomorrow, zone: "UTC", state: "armed" },
    ]);
    expect(await rowsByKey(gen1)).toMatchObject([{ runAt: at("2026-01-16T09:00:30.000Z") }]);
    expect(await rowsByKey(gen2)).toEqual([]);
    expect(await queueCounts()).toBe(before);
  });

  it("registers the committed nearest wake and lets only the new generation fire", async () => {
    const { goal, timerId } = await newSource("flow");
    const timer = timerOf(goal, timerId);
    const tomorrow = at("2026-01-16T09:00:00.000Z");
    const today = at("2026-01-15T09:00:00.000Z");
    const fake = fakeTimers();
    const due: unknown[][] = [];
    const wakes = new FollowUpWakes({
      due: (...args: unknown[]) => {
        due.push(args);
      },
      now: fake.now,
      setTimer: fake.setTimer,
      clearTimer: fake.clearTimer,
    });

    const first = await system.$transaction((tx) => timers.armFollowUpIn(tx, timer, "0", tomorrow));
    wakes.register(first);
    const generationOne = fake.armed[0]!.fire;
    expect(fake.armed[0]).toMatchObject({ milliseconds: 25 * 60 * 60 * 1000 });

    // A rolled-back reschedule registers nothing: the caller only registers a committed wake.
    await expect(
      system.$transaction(async (tx) => {
        await timers.armFollowUpIn(tx, timer, "1", today);
        throw new Error("rollback after arming");
      }),
    ).rejects.toThrow("rollback after arming");
    expect(fake.armed).toHaveLength(1);

    const rescheduled = await system.$transaction((tx) =>
      timers.armFollowUpIn(tx, timer, "1", today),
    );
    wakes.register(rescheduled);
    expect(fake.armed).toHaveLength(1);
    expect(rescheduled.version).toBe("2");
    expect(fake.armed[0]).toMatchObject({ milliseconds: 60 * 60 * 1000 });

    generationOne();
    expect(due).toEqual([]);
    fake.setNow("2026-01-15T09:00:00.000Z");
    fake.fireCurrent();
    expect(due).toEqual([[{ goalId: goal, timerId }, "2", today]]);
    expect(await nearestFollowUpWake(observed)).toEqual(rescheduled);
    wakes.dispose();
  });

  it("refuses replace of a missing row, wrong generation, fired and cancelled rows, with no write", async () => {
    const missing = await newSource("replace-missing");
    expectConflict(
      await rejected(
        system.$transaction((tx) =>
          timers.armFollowUpIn(tx, timerOf(missing.goal, missing.timerId), "1", DUE_2),
        ),
      ),
    );
    expect(await stateOf(missing.goal, missing.timerId)).toEqual({
      timers: [],
      source: { exists: true, routineId: null },
      jobs: [],
    });

    const { goal, timerId } = await newSource("replace-states");
    timerKey(goal, timerId, "1");
    const first = await system.$transaction((tx) =>
      timers.armFollowUpIn(tx, timerOf(goal, timerId), "0", DUE_1),
    );
    expect(first).toEqual({ goalId: goal, timerId, version: "1", scheduledFor: DUE_1 });
    const second = await system.$transaction((tx) =>
      timers.armFollowUpIn(tx, timerOf(goal, timerId), "1", DUE_2),
    );
    expect(second).toEqual({ goalId: goal, timerId, version: "2", scheduledFor: DUE_2 });

    // The version the caller expects is the condition of the update, not the stored one.
    for (const wrong of ["0", "1", "3", "999"]) {
      expectConflict(
        await rejected(
          system.$transaction((tx) =>
            timers.armFollowUpIn(tx, timerOf(goal, timerId), wrong, DUE_A),
          ),
        ),
      );
    }
    expect(await stateOf(goal, timerId)).toEqual({
      timers: [{ timerId, version: "2", state: "armed", dueAt: DUE_2.toISOString() }],
      source: { exists: true, routineId: null },
      jobs: [{ key: backupKey(goal, timerId, "2"), runAt: backupRunAt(DUE_2) }],
    });

    // A fired or cancelled row is not armed; its state and backup stay as they are.
    for (const state of ["fired", "cancelled"]) {
      await system.goalTimer.update({
        where: { goalId_timerId: { goalId: goal, timerId } },
        data: { state },
      });
      expectConflict(
        await rejected(
          system.$transaction((tx) => timers.armFollowUpIn(tx, timerOf(goal, timerId), "2", DUE_A)),
        ),
      );
      expect(await stateOf(goal, timerId)).toEqual({
        timers: [{ timerId, version: "2", state, dueAt: DUE_2.toISOString() }],
        source: { exists: true, routineId: null },
        jobs: [{ key: backupKey(goal, timerId, "2"), runAt: backupRunAt(DUE_2) }],
      });
    }
  });

  it("refuses create over an existing row, a missing source or a source holding a routine", async () => {
    // The raw Prisma error shapes the conversion relies on, then the converted refusals.
    const { goal: duplicate, timerId } = await newSource("create-duplicate");
    timerKey(duplicate, timerId, "1");
    await system.$transaction((tx) =>
      timers.armFollowUpIn(tx, timerOf(duplicate, timerId), "0", DUE_1),
    );
    const rawDuplicate = await rejected(
      system.goalTimer.create({
        data: {
          goalId: duplicate,
          timerId,
          version: 1n,
          dueAt: DUE_1,
          zone: "UTC",
          state: "armed",
        },
      }),
    );
    expect(adapterCode(rawDuplicate)).toEqual({
      code: "P2002",
      originalCode: "23505",
      originalMessage: 'duplicate key value violates unique constraint "goal_timers_pkey"',
    });

    for (const state of ["armed", "fired", "cancelled"]) {
      await system.goalTimer.update({
        where: { goalId_timerId: { goalId: duplicate, timerId } },
        data: { state },
      });
      expectConflict(
        await rejected(
          system.$transaction((tx) =>
            timers.armFollowUpIn(tx, timerOf(duplicate, timerId), "0", DUE_2),
          ),
        ),
      );
      expect(await stateOf(duplicate, timerId)).toEqual({
        timers: [{ timerId, version: "1", state, dueAt: DUE_1.toISOString() }],
        source: { exists: true, routineId: null },
        jobs: [{ key: backupKey(duplicate, timerId, "1"), runAt: backupRunAt(DUE_1) }],
      });
    }

    const missingGoal = goalId("no-such");
    const rawMissing = await rejected(
      system.goalTimer.create({
        data: {
          goalId: missingGoal,
          timerId: "once",
          version: 1n,
          dueAt: DUE_1,
          zone: "UTC",
          state: "armed",
        },
      }),
    );
    expect(adapterCode(rawMissing)).toEqual({
      code: "P2003",
      originalCode: "23503",
      originalMessage:
        'insert or update on table "goal_timers" violates foreign key constraint "goal_timers_goalId_timerId_fkey"',
    });
    expect(isForeignKeyViolation(rawMissing)).toBe(true);
    expectConflict(
      await rejected(
        system.$transaction((tx) =>
          timers.armFollowUpIn(tx, timerOf(missingGoal, "once"), "0", DUE_1),
        ),
      ),
    );

    const { goal: routineGoal, timerId: routineTimer } = await newSource("create-routine");
    const routineId = await addRoutine("B13 routine");
    await system.goalSource.update({
      where: { goalId_sourceId: { goalId: routineGoal, sourceId: routineTimer } },
      data: { routineId },
    });
    const rawRoutine = await rejected(
      system.goalTimer.create({
        data: {
          goalId: routineGoal,
          timerId: routineTimer,
          version: 1n,
          dueAt: DUE_1,
          zone: "UTC",
          state: "armed",
        },
      }),
    );
    expect(adapterCode(rawRoutine)).toEqual({
      code: "P2003",
      originalCode: "23503",
      originalMessage: "A goal timer needs a source without a routine",
    });
    expect(isForeignKeyViolation(rawRoutine)).toBe(true);
    expectConflict(
      await rejected(
        system.$transaction((tx) =>
          timers.armFollowUpIn(tx, timerOf(routineGoal, routineTimer), "0", DUE_1),
        ),
      ),
    );
    expect(await stateOf(routineGoal, routineTimer)).toEqual({
      timers: [],
      source: { exists: true, routineId },
      jobs: [],
    });
    expect(await stateOf(missingGoal)).toEqual({
      timers: [],
      source: { exists: false, routineId: null },
      jobs: [],
    });
  });

  it("refuses a tenant-context replace through row security and a tenant insert by RLS", async () => {
    const { goal, timerId } = await newSource("tenant");
    timerKey(goal, timerId, "1");
    await system.$transaction((tx) => timers.armFollowUpIn(tx, timerOf(goal, timerId), "0", DUE_1));

    // The request role reads the timer of its own goal...
    const seen = await runAsTenant({ spaceId: space, userId: ada.userId }, () =>
      db.prisma.goalTimer.findMany({
        where: { goalId: goal },
        select: { version: true, state: true },
      }),
    );
    expect(seen).toEqual([{ version: 1n, state: "armed" }]);

    // ...but its replace updates 0 rows, so the affected-row check refuses it.
    const replaceError = await rejected(
      runAsTenant({ spaceId: space, userId: ada.userId }, () =>
        db.prisma.$transaction((tx) =>
          timers.armFollowUpIn(tx, timerOf(goal, timerId), "1", DUE_2),
        ),
      ),
    );
    expectConflict(replaceError);

    // A tenant insert hits the policy itself: 42501 surfaced by Prisma as P2039, not a conflict.
    const other = await newSource("tenant-insert");
    const insertError = await rejected(
      runAsTenant({ spaceId: space, userId: ada.userId }, () =>
        db.prisma.$transaction((tx) =>
          timers.armFollowUpIn(tx, timerOf(other.goal, other.timerId), "0", DUE_1),
        ),
      ),
    );
    expect(insertError).not.toBeInstanceOf(FollowUpTimerConflictError);
    expect(adapterCode(insertError)).toEqual({
      code: "P2039",
      originalCode: "42501",
      originalMessage: 'new row violates row-level security policy for table "goal_timers"',
    });
    expect(await stateOf(goal, timerId)).toEqual({
      timers: [{ timerId, version: "1", state: "armed", dueAt: DUE_1.toISOString() }],
      source: { exists: true, routineId: null },
      jobs: [{ key: backupKey(goal, timerId, "1"), runAt: backupRunAt(DUE_1) }],
    });
    expect(await stateOf(other.goal, other.timerId)).toEqual({
      timers: [],
      source: { exists: true, routineId: null },
      jobs: [],
    });
  });

  it("stores the zone a timer is armed in and follows the zone it is rescheduled in", async () => {
    const { goal, timerId } = await newSource("zone");
    timerKey(goal, timerId, "1");
    timerKey(goal, timerId, "2");
    await system.$transaction((tx) =>
      timers.armFollowUpIn(tx, timerOf(goal, timerId, "Asia/Tokyo"), "0", DUE_1),
    );
    expect(await storedTimers(goal)).toEqual([
      { goalId: goal, timerId, version: 1n, dueAt: DUE_1, zone: "Asia/Tokyo", state: "armed" },
    ]);
    await system.$transaction((tx) =>
      timers.armFollowUpIn(tx, timerOf(goal, timerId, "America/New_York"), "1", DUE_2),
    );
    expect(await storedTimers(goal)).toEqual([
      {
        goalId: goal,
        timerId,
        version: 2n,
        dueAt: DUE_2,
        zone: "America/New_York",
        state: "armed",
      },
    ]);
  });

  it("reads the nearest armed timer, ties by goal and timer id, and skips fired or cancelled rows", async () => {
    expect(await nearestFollowUpWake(observed)).toBeUndefined();

    const a = await newSource("tie-a", "t9");
    const b = await newSource("tie-b", "t1");
    await bindSource(a.goal, "t2");
    const late = await newSource("late", "t1");
    const fired = await newSource("fired", "t1");
    const cancelled = await newSource("cancelled", "t1");
    const armedAt = at("2026-01-15T10:00:00.000Z");
    const tieAt = at("2026-01-15T09:00:00.000Z");
    const rows = [
      { goalId: a.goal, timerId: "t9", version: 2n, dueAt: tieAt, zone: "UTC", state: "armed" },
      { goalId: a.goal, timerId: "t2", version: 4n, dueAt: tieAt, zone: "UTC", state: "armed" },
      { goalId: b.goal, timerId: "t1", version: 1n, dueAt: tieAt, zone: "UTC", state: "armed" },
      {
        goalId: late.goal,
        timerId: "t1",
        version: 1n,
        dueAt: armedAt,
        zone: "UTC",
        state: "armed",
      },
      {
        goalId: fired.goal,
        timerId: "t1",
        version: 1n,
        dueAt: at("2026-01-15T07:00:00.000Z"),
        zone: "UTC",
        state: "fired",
      },
      {
        goalId: cancelled.goal,
        timerId: "t1",
        version: 1n,
        dueAt: at("2026-01-15T07:30:00.000Z"),
        zone: "UTC",
        state: "cancelled",
      },
    ];
    for (const row of rows) await system.goalTimer.create({ data: row });

    const expected = (row: (typeof rows)[number]) => ({
      goalId: row.goalId,
      timerId: row.timerId,
      version: row.version.toString(),
      scheduledFor: row.dueAt,
    });
    expect(await nearestFollowUpWake(observed)).toEqual(expected(rows[1]!));
    expect(await nearestFollowUpWake(system)).toEqual(expected(rows[1]!));

    await system.goalTimer.update({
      where: { goalId_timerId: { goalId: a.goal, timerId: "t2" } },
      data: { state: "fired" },
    });
    expect(await nearestFollowUpWake(observed)).toEqual(expected(rows[0]!));

    await system.goalTimer.update({
      where: { goalId_timerId: { goalId: a.goal, timerId: "t9" } },
      data: { state: "cancelled" },
    });
    expect(await nearestFollowUpWake(observed)).toEqual(expected(rows[2]!));

    await system.goalTimer.update({
      where: { goalId_timerId: { goalId: b.goal, timerId: "t1" } },
      data: { state: "fired" },
    });
    expect(await nearestFollowUpWake(observed)).toEqual(expected(rows[3]!));

    await system.goalTimer.update({
      where: { goalId_timerId: { goalId: late.goal, timerId: "t1" } },
      data: { state: "cancelled" },
    });
    expect(await nearestFollowUpWake(observed)).toBeUndefined();
  });

  it("two concurrent replaces of generation 2 leave one version 3 and one generation-3 backup", async () => {
    const { goal, timerId } = await newSource("replace-replace");
    timerKey(goal, timerId, "1");
    timerKey(goal, timerId, "2");
    timerKey(goal, timerId, "3");
    await system.$transaction((tx) => timers.armFollowUpIn(tx, timerOf(goal, timerId), "0", DUE_1));
    await system.$transaction((tx) => timers.armFollowUpIn(tx, timerOf(goal, timerId), "1", DUE_2));

    const firstPid = deferred<number>();
    const armed = deferred();
    const release = deferred();
    const first = system.$transaction(async (tx) => {
      firstPid.resolve(await transactionPid(tx));
      const wake = await timers.armFollowUpIn(tx, timerOf(goal, timerId), "2", DUE_A);
      armed.resolve();
      await release.promise;
      return wake;
    }, TX_OPTIONS);
    const holderPid = await firstPid.promise;
    await armed.promise;

    const secondPid = deferred<number>();
    const second = rejected(
      system.$transaction(async (tx) => {
        secondPid.resolve(await transactionPid(tx));
        return timers.armFollowUpIn(tx, timerOf(goal, timerId), "2", DUE_B);
      }, TX_OPTIONS),
    );
    await waitBlockedBy(await secondPid.promise, holderPid);
    release.resolve();

    expect(await first).toEqual({ goalId: goal, timerId, version: "3", scheduledFor: DUE_A });
    expectConflict(await second);
    expect(await stateOf(goal, timerId)).toEqual({
      timers: [{ timerId, version: "3", state: "armed", dueAt: DUE_A.toISOString() }],
      source: { exists: true, routineId: null },
      jobs: [{ key: backupKey(goal, timerId, "3"), runAt: backupRunAt(DUE_A) }],
    });
  }, 20_000);

  it("replace racing a state change to fired lets the first committer win", async () => {
    // Replace holds the row first; the raw fired update then updates 0 rows.
    const replaceFirst = await newSource("replace-fired-r");
    timerKey(replaceFirst.goal, replaceFirst.timerId, "1");
    timerKey(replaceFirst.goal, replaceFirst.timerId, "2");
    timerKey(replaceFirst.goal, replaceFirst.timerId, "3");
    await system.$transaction((tx) =>
      timers.armFollowUpIn(tx, timerOf(replaceFirst.goal, replaceFirst.timerId), "0", DUE_1),
    );
    await system.$transaction((tx) =>
      timers.armFollowUpIn(tx, timerOf(replaceFirst.goal, replaceFirst.timerId), "1", DUE_2),
    );
    const replacePid = deferred<number>();
    const armed = deferred();
    const release = deferred();
    const replaceTx = system.$transaction(async (tx) => {
      replacePid.resolve(await transactionPid(tx));
      const wake = await timers.armFollowUpIn(
        tx,
        timerOf(replaceFirst.goal, replaceFirst.timerId),
        "2",
        DUE_A,
      );
      armed.resolve();
      await release.promise;
      return wake;
    }, TX_OPTIONS);
    const holderPid = await replacePid.promise;
    await armed.promise;
    const firedSession = await rawSession();
    try {
      await firedSession.client.query("BEGIN");
      const firedUpdate = firedSession.client.query(
        `UPDATE "goal_timers" SET state = 'fired'
         WHERE "goalId" = $1 AND "timerId" = $2 AND version = 2 AND state = 'armed'`,
        [replaceFirst.goal, replaceFirst.timerId],
      );
      await waitBlockedBy(firedSession.pid, holderPid);
      release.resolve();
      expect(await replaceTx).toEqual({
        goalId: replaceFirst.goal,
        timerId: replaceFirst.timerId,
        version: "3",
        scheduledFor: DUE_A,
      });
      const firedResult = await firedUpdate;
      expect(firedResult.rowCount).toBe(0);
      await firedSession.client.query("COMMIT");
    } finally {
      firedSession.client.release();
    }
    expect(await stateOf(replaceFirst.goal, replaceFirst.timerId)).toEqual({
      timers: [
        { timerId: replaceFirst.timerId, version: "3", state: "armed", dueAt: DUE_A.toISOString() },
      ],
      source: { exists: true, routineId: null },
      jobs: [
        { key: backupKey(replaceFirst.goal, replaceFirst.timerId, "3"), runAt: backupRunAt(DUE_A) },
      ],
    });

    // The raw fired update commits first; the replace's affected-row count is then zero.
    const firedFirst = await newSource("replace-fired-f");
    timerKey(firedFirst.goal, firedFirst.timerId, "1");
    timerKey(firedFirst.goal, firedFirst.timerId, "2");
    await system.$transaction((tx) =>
      timers.armFollowUpIn(tx, timerOf(firedFirst.goal, firedFirst.timerId), "0", DUE_1),
    );
    await system.$transaction((tx) =>
      timers.armFollowUpIn(tx, timerOf(firedFirst.goal, firedFirst.timerId), "1", DUE_2),
    );
    const firedHolder = await rawSession();
    try {
      await firedHolder.client.query("BEGIN");
      const fired = await firedHolder.client.query(
        `UPDATE "goal_timers" SET state = 'fired'
         WHERE "goalId" = $1 AND "timerId" = $2 AND version = 2 AND state = 'armed'`,
        [firedFirst.goal, firedFirst.timerId],
      );
      expect(fired.rowCount).toBe(1);
      const waiterPid = deferred<number>();
      const replaceAttempt = rejected(
        system.$transaction(async (tx) => {
          waiterPid.resolve(await transactionPid(tx));
          return timers.armFollowUpIn(tx, timerOf(firedFirst.goal, firedFirst.timerId), "2", DUE_B);
        }, TX_OPTIONS),
      );
      await waitBlockedBy(await waiterPid.promise, firedHolder.pid);
      await firedHolder.client.query("COMMIT");
      expectConflict(await replaceAttempt);
    } finally {
      firedHolder.client.release();
    }
    expect(await stateOf(firedFirst.goal, firedFirst.timerId)).toEqual({
      timers: [
        {
          timerId: firedFirst.timerId,
          version: "2",
          state: "fired",
          dueAt: DUE_2.toISOString(),
        },
      ],
      source: { exists: true, routineId: null },
      jobs: [
        { key: backupKey(firedFirst.goal, firedFirst.timerId, "2"), runAt: backupRunAt(DUE_2) },
      ],
    });
  }, 20_000);

  it("create racing a source bind: the first committer holds and the second refuses", async () => {
    // Bind commits first: the timer's trigger reads the bound routine and refuses.
    const bindFirst = await newSource("bind-first");
    const routineA = await addRoutine("B13 bind A");
    const bind = await rawSession();
    try {
      await bind.client.query("BEGIN");
      await bind.client.query(
        `UPDATE "goal_sources" SET "routineId" = $1 WHERE "goalId" = $2 AND "sourceId" = $3`,
        [routineA, bindFirst.goal, bindFirst.timerId],
      );
      const armPid = deferred<number>();
      const arm = rejected(
        system.$transaction(async (tx) => {
          armPid.resolve(await transactionPid(tx));
          return timers.armFollowUpIn(tx, timerOf(bindFirst.goal, bindFirst.timerId), "0", DUE_1);
        }, TX_OPTIONS),
      );
      await waitBlockedBy(await armPid.promise, bind.pid);
      await bind.client.query("COMMIT");
      expectConflict(await arm);
    } finally {
      bind.client.release();
    }
    expect(await stateOf(bindFirst.goal, bindFirst.timerId)).toEqual({
      timers: [],
      source: { exists: true, routineId: routineA },
      jobs: [],
    });

    // Create commits first: the bind trigger sees the timer (23503) and refuses.
    const armFirst = await newSource("arm-first");
    timerKey(armFirst.goal, armFirst.timerId, "1");
    const routineB = await addRoutine("B13 bind B");
    const armPid = deferred<number>();
    const armed = deferred();
    const release = deferred();
    const arm = system.$transaction(async (tx) => {
      armPid.resolve(await transactionPid(tx));
      const wake = await timers.armFollowUpIn(
        tx,
        timerOf(armFirst.goal, armFirst.timerId),
        "0",
        DUE_1,
      );
      armed.resolve();
      await release.promise;
      return wake;
    }, TX_OPTIONS);
    const holderPid = await armPid.promise;
    await armed.promise;
    const binder = await rawSession();
    try {
      await binder.client.query("BEGIN");
      // The handler is attached now: the statement fails while the test still awaits `arm`.
      const bindUpdate = rejected(
        binder.client.query(
          `UPDATE "goal_sources" SET "routineId" = $1 WHERE "goalId" = $2 AND "sourceId" = $3`,
          [routineB, armFirst.goal, armFirst.timerId],
        ),
      );
      await waitBlockedBy(binder.pid, holderPid);
      release.resolve();
      expect(await arm).toEqual({
        goalId: armFirst.goal,
        timerId: armFirst.timerId,
        version: "1",
        scheduledFor: DUE_1,
      });
      const bindError = await bindUpdate;
      expect(bindError).toMatchObject({
        code: "23503",
        message: "A source that holds a goal timer takes no routine",
      });
      await binder.client.query("ROLLBACK");
    } finally {
      binder.client.release();
    }
    expect(await stateOf(armFirst.goal, armFirst.timerId)).toEqual({
      timers: [
        { timerId: armFirst.timerId, version: "1", state: "armed", dueAt: DUE_1.toISOString() },
      ],
      source: { exists: true, routineId: null },
      jobs: [
        {
          key: backupKey(armFirst.goal, armFirst.timerId, "1"),
          runAt: backupRunAt(DUE_1),
        },
      ],
    });
  }, 20_000);

  it("source delete racing create: both commit orders leave no timer behind", async () => {
    // Delete commits first: the timer's foreign key finds no source and the create refuses.
    const deleteFirst = await newSource("delete-first");
    const deleter = await rawSession();
    try {
      await deleter.client.query("BEGIN");
      await deleter.client.query(
        `DELETE FROM "goal_sources" WHERE "goalId" = $1 AND "sourceId" = $2`,
        [deleteFirst.goal, deleteFirst.timerId],
      );
      const armPid = deferred<number>();
      const arm = rejected(
        system.$transaction(async (tx) => {
          armPid.resolve(await transactionPid(tx));
          return timers.armFollowUpIn(
            tx,
            timerOf(deleteFirst.goal, deleteFirst.timerId),
            "0",
            DUE_1,
          );
        }, TX_OPTIONS),
      );
      await waitBlockedBy(await armPid.promise, deleter.pid);
      await deleter.client.query("COMMIT");
      expectConflict(await arm);
    } finally {
      deleter.client.release();
    }
    expect(await stateOf(deleteFirst.goal, deleteFirst.timerId)).toEqual({
      timers: [],
      source: { exists: false, routineId: null },
      jobs: [],
    });

    // Create commits first: the delete waits on the trigger's shared lock, then cascades the
    // timer row; the backup job is not part of the cascade and stays queued.
    const armFirst = await newSource("delete-second");
    timerKey(armFirst.goal, armFirst.timerId, "1");
    const armPid = deferred<number>();
    const armed = deferred();
    const release = deferred();
    const arm = system.$transaction(async (tx) => {
      armPid.resolve(await transactionPid(tx));
      const wake = await timers.armFollowUpIn(
        tx,
        timerOf(armFirst.goal, armFirst.timerId),
        "0",
        DUE_1,
      );
      armed.resolve();
      await release.promise;
      return wake;
    }, TX_OPTIONS);
    const holderPid = await armPid.promise;
    await armed.promise;
    const deleter2 = await rawSession();
    try {
      await deleter2.client.query("BEGIN");
      const deletion = deleter2.client.query(
        `DELETE FROM "goal_sources" WHERE "goalId" = $1 AND "sourceId" = $2`,
        [armFirst.goal, armFirst.timerId],
      );
      await waitBlockedBy(deleter2.pid, holderPid);
      release.resolve();
      expect(await arm).toEqual({
        goalId: armFirst.goal,
        timerId: armFirst.timerId,
        version: "1",
        scheduledFor: DUE_1,
      });
      expect((await deletion).rowCount).toBe(1);
      await deleter2.client.query("COMMIT");
    } finally {
      deleter2.client.release();
    }
    expect(await stateOf(armFirst.goal, armFirst.timerId)).toEqual({
      timers: [],
      source: { exists: false, routineId: null },
      jobs: [
        {
          key: backupKey(armFirst.goal, armFirst.timerId, "1"),
          runAt: backupRunAt(DUE_1),
        },
      ],
    });
  }, 20_000);

  // A source deleted and re-inserted under the same id with a routine while the create waits.
  // Left to the insert's trigger alone, READ COMMITTED reads the old row and the foreign key
  // passes the new one, so routine and timer would coexist. This refusal is raised by the
  // insert's trigger, so the transaction is already aborted when it is caught: a recording
  // write in it fails with 25P02 and the caller must start a new transaction for its receipt.
  it("refuses a create whose source is deleted and re-inserted with a routine while it waits (READ COMMITTED)", async () => {
    const { goal, timerId } = await newSource("a06-delreinsert");
    const routineId = await addRoutine("B13 A06 routine");
    const holder = await rawSession();
    try {
      await holder.client.query("BEGIN");
      await holder.client.query(
        `DELETE FROM "goal_sources" WHERE "goalId" = $1 AND "sourceId" = $2`,
        [goal, timerId],
      );
      await holder.client.query(
        `INSERT INTO "goal_sources" ("goalId", "sourceId", "bindingRef", "routineId", "mode")
         VALUES ($1, $2, $3, $4, 'delta')`,
        [goal, timerId, bindingRef, routineId],
      );
      const armPid = deferred<number>();
      const refusals: unknown[] = [];
      const arm = system.$transaction(async (tx) => {
        armPid.resolve(await transactionPid(tx));
        await timers
          .armFollowUpIn(tx, timerOf(goal, timerId), "0", DUE_1)
          .catch((error: unknown) => {
            refusals.push(error);
          });
        // This transaction is aborted by the trigger's error, so a recording write in it
        // cannot run: the caller must start a new transaction for its receipt.
        const aborted = await rejected(tx.$queryRaw`select 1 as one`);
        expect(adapterCode(aborted)?.originalCode).toBe("25P02");
      }, TX_OPTIONS);
      await waitBlockedBy(await armPid.promise, holder.pid);
      await holder.client.query("COMMIT");
      await arm;
      expect(refusals).toHaveLength(1);
      expectConflict(refusals[0]);
    } finally {
      holder.client.release();
    }
    expect(await stateOf(goal, timerId)).toEqual({
      timers: [],
      source: { exists: true, routineId },
      jobs: [],
    });
  }, 20_000);

  it("refuses a create on a source that holds a routine before any write, leaving the caller's transaction usable", async () => {
    const { goal, timerId } = await newSource("routine-refusal");
    const routineId = await addRoutine("B13 routine refusal");
    await system.goalSource.update({
      where: { goalId_sourceId: { goalId: goal, sourceId: timerId } },
      data: { routineId },
    });
    const refusals: unknown[] = [];
    // A caller that records the refusal in the same transaction must still be able to write.
    const usable = await system.$transaction(async (tx) => {
      await timers.armFollowUpIn(tx, timerOf(goal, timerId), "0", DUE_1).catch((error: unknown) => {
        refusals.push(error);
      });
      const rows = await tx.$queryRaw<{ one: number }[]>`select 1 as one`;
      return rows.length;
    });
    expect(usable).toBe(1);
    expect(refusals).toHaveLength(1);
    expectConflict(refusals[0]);
    expect(await stateOf(goal, timerId)).toEqual({
      timers: [],
      source: { exists: true, routineId },
      jobs: [],
    });
  });

  for (const isolation of ["RepeatableRead", "Serializable"] as const) {
    const sqlIsolation = isolation === "RepeatableRead" ? "REPEATABLE READ" : "SERIALIZABLE";

    it(`bind before create under ${isolation}: create's source read fails with a retryable 40001 before any write`, async () => {
      const { goal, timerId } = await newSource(`bind-${isolation}`);
      const routineId = await addRoutine(`B13 ${isolation} bind`);
      const bind = await rawSession();
      try {
        await bind.client.query(`BEGIN ISOLATION LEVEL ${sqlIsolation}`);
        await bind.client.query(
          `UPDATE "goal_sources" SET "routineId" = $1 WHERE "goalId" = $2 AND "sourceId" = $3`,
          [routineId, goal, timerId],
        );
        const armPid = deferred<number>();
        const arm = rejected(
          system.$transaction(
            async (tx) => {
              armPid.resolve(await transactionPid(tx));
              return timers.armFollowUpIn(tx, timerOf(goal, timerId), "0", DUE_1);
            },
            { ...TX_OPTIONS, isolationLevel: isolation },
          ),
        );
        await waitBlockedBy(await armPid.promise, bind.pid);
        await bind.client.query("COMMIT");
        const armError = await arm;
        expect(armError).not.toBeInstanceOf(FollowUpTimerConflictError);
        expect(adapterCode(armError)).toEqual({
          code: "P2010",
          originalCode: "40001",
          originalMessage: "could not serialize access due to concurrent update",
        });
      } finally {
        bind.client.release();
      }
      expect(await stateOf(goal, timerId)).toEqual({
        timers: [],
        source: { exists: true, routineId },
        jobs: [],
      });

      // The caller reruns the whole transaction, which now reads the routine and refuses.
      const rerun = rejected(
        withTransactionRetry(() =>
          system.$transaction((tx) => timers.armFollowUpIn(tx, timerOf(goal, timerId), "0", DUE_1)),
        ),
      );
      expectConflict(await rerun);
      expect(await stateOf(goal, timerId)).toEqual({
        timers: [],
        source: { exists: true, routineId },
        jobs: [],
      });
    }, 20_000);
  }

  it("create before bind under Serializable: the bind fails with 40001 and the timer stays alone", async () => {
    const { goal, timerId } = await newSource("arm-Serializable");
    timerKey(goal, timerId, "1");
    const routineId = await addRoutine("B13 Serializable arm");
    const armPid = deferred<number>();
    const armed = deferred();
    const release = deferred();
    const arm = system.$transaction(
      async (tx) => {
        armPid.resolve(await transactionPid(tx));
        const wake = await timers.armFollowUpIn(tx, timerOf(goal, timerId), "0", DUE_1);
        armed.resolve();
        await release.promise;
        return wake;
      },
      { ...TX_OPTIONS, isolationLevel: "Serializable" },
    );
    const holderPid = await armPid.promise;
    await armed.promise;
    const bind = await rawSession();
    try {
      await bind.client.query("BEGIN ISOLATION LEVEL SERIALIZABLE");
      const bindUpdate = rejected(
        bind.client.query(
          `UPDATE "goal_sources" SET "routineId" = $1 WHERE "goalId" = $2 AND "sourceId" = $3`,
          [routineId, goal, timerId],
        ),
      );
      await waitBlockedBy(bind.pid, holderPid);
      release.resolve();
      expect(await arm).toEqual({ goalId: goal, timerId, version: "1", scheduledFor: DUE_1 });
      const bindError = await bindUpdate;
      expect(bindError).toMatchObject({
        code: "40001",
        message: "could not serialize access due to read/write dependencies among transactions",
      });
      await bind.client.query("ROLLBACK");
    } finally {
      bind.client.release();
    }
    expect(await stateOf(goal, timerId)).toEqual({
      timers: [{ timerId, version: "1", state: "armed", dueAt: DUE_1.toISOString() }],
      source: { exists: true, routineId: null },
      jobs: [{ key: backupKey(goal, timerId, "1"), runAt: backupRunAt(DUE_1) }],
    });
  }, 20_000);

  it("refuses malformed inputs with TypeError before writing any row or job", async () => {
    const { goal, timerId } = await newSource("refuse");
    const dueAt = at("2026-01-16T09:00:00.000Z");
    const before = await queueCounts();
    type Tx = Parameters<typeof timers.armFollowUpIn>[0];
    const badTimer = (over: Record<string, unknown>) =>
      ({ goalId: goal, timerId, zone: "UTC", ...over }) as unknown as FollowUpTimer;
    const refused = async (run: (tx: Tx) => Promise<unknown>) => {
      await expect(system.$transaction((tx) => run(tx))).rejects.toThrow(TypeError);
    };
    const cases: Array<(tx: Tx) => Promise<unknown>> = [
      (tx) => timers.armFollowUpIn(tx, timerOf(goal, timerId), "01", dueAt),
      (tx) => timers.armFollowUpIn(tx, timerOf(goal, timerId), "-1", dueAt),
      (tx) => timers.armFollowUpIn(tx, timerOf(goal, timerId), "1.5", dueAt),
      (tx) => timers.armFollowUpIn(tx, timerOf(goal, timerId), "", dueAt),
      (tx) => timers.armFollowUpIn(tx, timerOf(goal, timerId), 0 as unknown as string, dueAt),
      (tx) => timers.armFollowUpIn(tx, timerOf(goal, timerId), "9223372036854775807", dueAt),
      (tx) => timers.armFollowUpIn(tx, timerOf(goal, timerId), "9999999999999999999", dueAt),
      (tx) => timers.armFollowUpIn(tx, timerOf(goal, timerId), "0", at("nope")),
      (tx) =>
        timers.armFollowUpIn(
          tx,
          timerOf(goal, timerId),
          "0",
          "2026-01-16T09:00:00.000Z" as unknown as Date,
        ),
      (tx) => timers.armFollowUpIn(tx, null as unknown as FollowUpTimer, "0", dueAt),
      (tx) => timers.armFollowUpIn(tx, badTimer({ zone: undefined }), "0", dueAt),
      (tx) => timers.armFollowUpIn(tx, badTimer({ zone: "" }), "0", dueAt),
      (tx) => timers.armFollowUpIn(tx, badTimer({ goalId: "" }), "0", dueAt),
      (tx) => timers.armFollowUpIn(tx, badTimer({ timerId: 7 }), "0", dueAt),
      (tx) => timers.armFollowUpIn(tx, timerOf(goal, "t 1"), "0", dueAt),
      (tx) => timers.armFollowUpIn(tx, timerOf(`${goal}/x`, timerId), "0", dueAt),
      (tx) => timers.armFollowUpIn(tx, timerOf(goal, "t.1"), "0", dueAt),
      (tx) => timers.armFollowUpIn(tx, timerOf(goal, "t".repeat(190)), "0", dueAt),
    ];
    for (const run of cases) await refused(run);
    expect(await storedTimers(goal)).toEqual([]);
    expect(await queueCounts()).toBe(before);

    // The same checks hold against an existing armed row, leaving it and its backup untouched.
    const gen1 = timerKey(goal, timerId, "1");
    const gen2 = timerKey(goal, timerId, "2");
    await system.$transaction((tx) => timers.armFollowUpIn(tx, timerOf(goal, timerId), "0", dueAt));
    for (const run of [
      (tx: Tx) => timers.armFollowUpIn(tx, timerOf(goal, timerId), "01", dueAt),
      (tx: Tx) => timers.armFollowUpIn(tx, timerOf(goal, timerId), "1", at("nope")),
      (tx: Tx) => timers.armFollowUpIn(tx, timerOf(goal, "bad id"), "1", dueAt),
    ]) {
      await refused(run);
    }
    // An invalid clock is refused the same way, before any write: a caller that catches the
    // TypeError and commits still has the armed row and its backup as they were.
    const broken = createGoalTimers(publisher, () => new Date("nope"));
    const clockRefusals: unknown[] = [];
    await system.$transaction(async (tx) => {
      await broken.armFollowUpIn(tx, timerOf(goal, timerId), "1", dueAt).catch((error: unknown) => {
        clockRefusals.push(error);
      });
      await tx.$queryRaw`select 1`;
    });
    expect(clockRefusals).toHaveLength(1);
    expect(clockRefusals[0]).toBeInstanceOf(TypeError);
    expect(await storedTimers(goal)).toEqual([
      { goalId: goal, timerId, version: 1n, dueAt, zone: "UTC", state: "armed" },
    ]);
    expect(await rowsByKey(gen1)).toMatchObject([{ runAt: at("2026-01-16T09:00:30.000Z") }]);
    expect(await rowsByKey(gen2)).toEqual([]);
    expect(await queueCounts()).toBe(before + 1);
  });

  async function prepareWake(name: string, mode = "delta", sourceId = "once", id?: string) {
    const { goal, timerId } = await newSource(name, sourceId, id);
    const ref = { goalId: goal, timerId };
    await system.goal.update({ where: { id: goal }, data: { generation: 7n } });
    await system.goalSource.update({
      where: { goalId_sourceId: { goalId: goal, sourceId: timerId } },
      data: { mode, epoch: 4n },
    });
    const takeover = goalJobKey({ stage: "attempt", workId: goal, generation: "7" });
    keys.add(takeover.key);
    const key = timerKey(goal, timerId, "3");
    const due = await system.$transaction(async (tx) => {
      const [row] = await tx.$queryRaw<Array<{ at: Date }>>`SELECT clock_timestamp() AS at`;
      for (const version of ["0", "1", "2"]) {
        await timers.armFollowUpIn(tx, timerOf(goal, timerId), version, row!.at);
      }
      return row!.at;
    });
    return { goal, ref, due, key, takeover };
  }

  const inboxOf = (goalId: string) => observed.goalInbox.findMany({ where: { goalId } });

  it("fireIn accepts one occurrence across competing sessions and transfers protection", async () => {
    const { goal, ref, due, key, takeover } = await prepareWake("fire");
    // Both sessions enter the same scheduled occurrence before either can commit.
    const together = deferred();
    const sessions = new Set<number>();
    const compete = () =>
      system.$transaction(async (tx) => {
        sessions.add(await transactionPid(tx));
        if (sessions.size === 2) together.resolve();
        await together.promise;
        return timers.fireIn(tx, ref, "3", due);
      }, TX_OPTIONS);
    const results = await Promise.all([compete(), compete()]);
    expect(results.sort()).toEqual(["accepted", "stale"]);
    expect(await storedTimers(goal)).toMatchObject([{ state: "fired", version: 3n, dueAt: due }]);
    const inbox = await inboxOf(goal);
    expect(inbox).toMatchObject([
      {
        seq: 1n,
        epoch: 4n,
        generation: 7n,
        sourceId: ref.timerId,
        kind: "timer",
        eventKey: `timer:${ref.timerId}:3:${due.toISOString()}`,
        state: "ready",
        sourceVersion: 1n,
        inputRef: null,
      },
    ]);
    expect(inbox[0]!.receivedAt.getTime()).toBeGreaterThanOrEqual(due.getTime());
    expect(await observed.goalSource.findMany({ where: { goalId: goal } })).toMatchObject([
      { cursorVersion: 1n },
    ]);
    expect(await rowsByKey(key)).toEqual([]);
    expect(await rowsByKey(takeover.key)).toMatchObject([
      {
        identifier: "goal.recover",
        payload: takeover.payload,
        runAt: new Date(inbox[0]!.receivedAt.getTime() + 330_000),
      },
    ]);
  }, 20_000);

  it("fireIn one second early restores a spent backup even with a fast local clock", async () => {
    const { goal, ref, key } = await prepareWake("early");
    await publisher.cancel(key);
    clock = at("2099-01-01T00:00:00Z");
    const { result, due } = await system.$transaction(async (tx) => {
      const [row] = await tx.$queryRaw<Array<{ dueAt: Date }>>`
        UPDATE "goal_timers" SET "dueAt" = clock_timestamp() + interval '1 second'
        WHERE "goalId" = ${goal} RETURNING "dueAt"`;
      const due = row!.dueAt;
      return { result: await timers.fireIn(tx, ref, "3", due), due };
    });
    expect(result).toBe("early");
    expect(await inboxOf(goal)).toEqual([]);
    expect(await stateOf(goal)).toMatchObject({
      timers: [{ state: "armed", version: "3", dueAt: due.toISOString() }],
      jobs: [{ key, runAt: backupRunAt(due) }],
    });
  });

  it("fireIn refuses the old version at the same instant and a changed instant at the same version", async () => {
    const { goal, ref, due } = await prepareWake("stale");
    const before = await stateOf(goal);
    for (const [version, scheduled] of [
      ["2", due],
      ["3", new Date(due.getTime() - 1)],
    ] as const) {
      expect(await system.$transaction((tx) => timers.fireIn(tx, ref, version, scheduled))).toBe(
        "stale",
      );
    }
    expect(await stateOf(goal)).toEqual(before);
    expect(await inboxOf(goal)).toEqual([]);
  });

  it("fireIn leaves paused, stopped, expired, disabled and cancelled follow-ups alone", async () => {
    for (const reason of ["paused", "stopped", "expired", "disabled", "cancelled"]) {
      const { goal, ref, due } = await prepareWake(reason);
      if (reason === "cancelled") {
        await system.goalTimer.updateMany({
          where: { goalId: goal },
          data: { state: "cancelled" },
        });
      } else if (reason === "disabled") {
        await system.goalSource.updateMany({ where: { goalId: goal }, data: { enabled: false } });
      } else {
        await system.goal.update({
          where: { id: goal },
          data: reason === "expired" ? { endsAt: new Date(due.getTime() - 1) } : { phase: reason },
        });
      }
      const before = await stateOf(goal);
      expect(await system.$transaction((tx) => timers.fireIn(tx, ref, "3", due))).toBe("stale");
      expect(await stateOf(goal)).toEqual(before);
      expect(await inboxOf(goal)).toEqual([]);
    }
  });

  it("fireIn refuses a follow-up of a deactivated account or in a paused Space", async () => {
    const owner = await prepareWake("deactivated");
    await system.user.update({ where: { id: ada.userId }, data: { deactivatedAt: new Date() } });
    try {
      const before = await stateOf(owner.goal);
      expect(await system.$transaction((tx) => timers.fireIn(tx, owner.ref, "3", owner.due))).toBe(
        "stale",
      );
      expect(await stateOf(owner.goal)).toEqual(before);
      expect(await inboxOf(owner.goal)).toEqual([]);
    } finally {
      await system.user.update({ where: { id: ada.userId }, data: { deactivatedAt: null } });
    }
    const paused = await prepareWake("space-paused");
    await system.space.update({ where: { id: space }, data: { pausedAt: new Date() } });
    try {
      const before = await stateOf(paused.goal);
      expect(
        await system.$transaction((tx) => timers.fireIn(tx, paused.ref, "3", paused.due)),
      ).toBe("stale");
      expect(await stateOf(paused.goal)).toEqual(before);
      expect(await inboxOf(paused.goal)).toEqual([]);
    } finally {
      await system.space.update({ where: { id: space }, data: { pausedAt: null } });
    }
  });

  it("fireIn refuses a follow-up due at the deadline and one left unfired past it", async () => {
    // `at`: the goal is still open and the follow-up is due exactly when it ends. `past`: the
    // follow-up was due before the deadline, but its wake arrives after it.
    for (const [name, shift, endsAfterDue] of [
      ["deadline-at", "1 hour", 0],
      ["deadline-past", "-1 hour", 30 * 60_000],
    ] as const) {
      const { goal, ref } = await prepareWake(name);
      const due = await system.$transaction(async (tx) => {
        const [row] = await tx.$queryRaw<Array<{ dueAt: Date }>>`
          UPDATE "goal_timers" SET "dueAt" = clock_timestamp() + ${shift}::interval
          WHERE "goalId" = ${goal} RETURNING "dueAt"`;
        return row!.dueAt;
      });
      await system.goal.update({
        where: { id: goal },
        data: { endsAt: new Date(due.getTime() + endsAfterDue) },
      });
      const before = await stateOf(goal);
      expect(await system.$transaction((tx) => timers.fireIn(tx, ref, "3", due))).toBe("stale");
      expect(await stateOf(goal)).toEqual(before);
      expect(await inboxOf(goal)).toEqual([]);
    }
  });

  it("fireIn keys the inbox row by digest once the occurrence no longer fits its key", async () => {
    // A job id of 192 characters leaves room for an occurrence only while the timer id is short;
    // one character more and the inbox's 192-octet key is the occurrence's digest.
    for (const [tag, length, keyed] of [
      ["a", 159, "occurrence"],
      ["b", 160, "digest"],
    ] as const) {
      const { goal, ref, due } = await prepareWake(
        `long-${tag}`,
        "delta",
        "t".repeat(length),
        `gt-long-${suffix.slice(0, 8)}-${tag}`,
      );
      expect(await system.$transaction((tx) => timers.fireIn(tx, ref, "3", due))).toBe("accepted");
      const occurrence = `timer:${ref.timerId}:3:${due.toISOString()}`;
      expect(occurrence.length).toBe(33 + length);
      const eventKey =
        keyed === "occurrence"
          ? occurrence
          : `timer-sha256:${createHash("sha256").update(occurrence).digest("hex")}`;
      expect(await inboxOf(goal)).toMatchObject([{ state: "ready", eventKey }]);
    }
  });

  it("fireIn rolls back the inbox, sequence, timer and both jobs together before retry", async () => {
    const { goal, ref, due } = await prepareWake("retry", "append");
    const before = await stateOf(goal);
    let first: unknown;
    await expect(
      system.$transaction(async (tx) => {
        first = await timers.fireIn(tx, ref, "3", due);
        throw new Error("abort after fire");
      }),
    ).rejects.toThrow("abort after fire");
    // The rolled-back call had accepted: what is gone was written, not never attempted.
    expect(first).toBe("accepted");
    expect(await stateOf(goal)).toEqual(before);
    expect(await inboxOf(goal)).toEqual([]);
    expect(await system.$transaction((tx) => timers.fireIn(tx, ref, "3", due))).toBe("accepted");
    expect(await inboxOf(goal)).toMatchObject([{ seq: 1n, state: "ready", sourceVersion: null }]);
  });

  it("fireIn reads the database clock after waiting for the timer lock", async () => {
    const { goal, ref } = await prepareWake("waiting");
    const holder = await rawSession();
    try {
      await holder.client.query("BEGIN");
      const { rows } = await holder.client.query<{ dueAt: Date }>(
        `UPDATE "goal_timers" SET "dueAt" = clock_timestamp() + interval '1 second'
         WHERE "goalId" = $1 RETURNING "dueAt"`,
        [goal],
      );
      const due = rows[0]!.dueAt;
      const pid = deferred<number>();
      const pending = system.$transaction(async (tx) => {
        pid.resolve(await transactionPid(tx));
        return timers.fireIn(tx, ref, "3", due);
      }, TX_OPTIONS);
      const waiter = await pid.promise;
      await Promise.race([waitBlockedBy(waiter, holder.pid), pending]);
      await vi.waitFor(
        async () => {
          const result = await holder.client.query("SELECT clock_timestamp() >= $1 AS due", [due]);
          expect(result.rows[0].due).toBe(true);
        },
        { timeout: 10_000 },
      );
      await holder.client.query("COMMIT");
      expect(await pending).toBe("accepted");
      expect(await inboxOf(goal)).toMatchObject([{ state: "ready" }]);
    } finally {
      await holder.client.query("ROLLBACK");
      holder.client.release();
    }
  }, 20_000);
});
