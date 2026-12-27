import { randomUUID } from "node:crypto";
import { goalJobKey } from "@rakazo/adapter-kit";
import { deferred } from "@rakazo/core/test-async";
import { asSystem, bindSourceIn, createDb } from "@rakazo/db";
import { Pool } from "pg";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { GraphileJobPublisher } from "../runs/wakeups/wakeup.js";
import type { FollowUpTimer, FollowUpWake } from "./timer.js";
import { createGoalTimers, FollowUpTimerConflictError } from "./timer.js";

const databaseUrl = process.env.DATABASE_URL;
const describePostgres =
  process.env.VERIFY_DATABASE === "1" && databaseUrl ? describe : describe.skip;

const due = new Date("2026-01-16T09:00:00.000Z");
const nextDue = new Date("2026-01-16T10:00:00.000Z");
const options = { timeout: 20_000 };

type Authority = {
  sourceEpoch: bigint | null;
  grantEpoch: bigint | null;
  bindingRef: string | null;
  snapshotVersion: bigint | null;
};

describePostgres("follow-up timer authority (PostgreSQL)", () => {
  const db = createDb(databaseUrl!);
  const competing = createDb(databaseUrl!);
  const observer = createDb(databaseUrl!);
  const system = asSystem(db.prisma);
  const other = asSystem(competing.prisma);
  const observed = asSystem(observer.prisma);
  const writerPool = new Pool({ connectionString: databaseUrl, max: 4 });
  const reader = new Pool({ connectionString: databaseUrl, max: 2 });
  const publisher = new GraphileJobPublisher(writerPool);
  const timers = createGoalTimers(publisher, () => new Date("2026-01-15T08:00:00.000Z"));
  const suffix = randomUUID();
  const organization = `goal-timer-authority-org-${suffix}`;
  const space = `goal-timer-authority-space-${suffix}`;
  const userId = `goal-timer-authority-ada-${suffix}`;
  let ada: { userId: string; membershipId: string; threadId: string };
  let botId: string;
  let c1: string;
  let c2: string;

  async function newSource(name: string) {
    const goal = `goal-timer-authority-${name}-${suffix}`;
    const sourceId = c1;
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
        grantEpoch: 7n,
      },
    });
    await system.goalSource.create({
      data: { goalId: goal, sourceId, bindingRef: c1, routineId: null, mode: "delta", epoch: 4n },
    });
    return { goalId: goal, timerId: sourceId, zone: "UTC" };
  }

  beforeAll(async () => {
    await system.organization.create({
      data: {
        id: organization,
        name: "Goal timer authority",
        slug: organization,
        createdAt: new Date(),
      },
    });
    await system.space.create({ data: { id: space, organizationId: organization, name: "Goals" } });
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
    [c1, c2] = (await Promise.all(
      ["Inbox", "Second inbox"].map(
        async (displayName) =>
          (
            await system.connection.create({
              data: {
                spaceId: space,
                userId,
                connectorId: "mail",
                provider: "imap",
                displayName,
                status: "connected",
              },
              select: { id: true },
            })
          ).id,
      ),
    )) as [string, string];
  });

  async function jobsOf(ref?: FollowUpTimer) {
    const result = await reader.query(
      "select * from graphile_worker._private_jobs where strpos(key, $1) > 0 order by key",
      [ref?.goalId ?? suffix],
    );
    return result.rows;
  }

  afterAll(async () => {
    try {
      for (const job of await jobsOf()) await publisher.cancel(job.key);
      await system.goal.deleteMany({ where: { spaceId: space } });
      await system.organization.deleteMany({ where: { id: organization } });
      await system.user.deleteMany({ where: { id: userId } });
    } finally {
      await publisher.close();
      await reader.end();
      await writerPool.end();
      for (const connection of [db, competing, observer]) {
        await connection.prisma.$disconnect();
        await connection.pool.end();
      }
    }
  });

  const arm = (ref: FollowUpTimer, version = "0", scheduledFor = due) =>
    system.$transaction((tx) => timers.armFollowUpIn(tx, ref, version, scheduledFor));

  const fire = (wake: FollowUpWake, writer = system) =>
    writer.$transaction((tx) => timers.fireIn(tx, wake, wake.version, wake.scheduledFor), options);

  const rowsOf = (ref: FollowUpTimer) =>
    observed.$queryRaw<Array<{ row: unknown }>>`
      SELECT to_jsonb(t) AS "row" FROM goal_timers t WHERE "goalId" = ${ref.goalId}
    `;

  const authorityOf = (ref: FollowUpTimer) =>
    observed.$queryRaw<Authority[]>`
      SELECT "sourceEpoch", "grantEpoch", "bindingRef", "snapshotVersion" FROM goal_timers
      WHERE "goalId" = ${ref.goalId} AND "timerId" = ${ref.timerId}
    `;

  const sourceOf = (ref: FollowUpTimer) =>
    observed.goalSource.findUniqueOrThrow({
      where: { goalId_sourceId: { goalId: ref.goalId, sourceId: ref.timerId } },
    });

  const goalOf = (ref: FollowUpTimer) =>
    observed.goal.findUniqueOrThrow({ where: { id: ref.goalId } });

  const inboxOf = (ref: Pick<FollowUpWake, "goalId">) =>
    observed.goalInbox.findMany({ where: { goalId: ref.goalId } });

  const rebind = (tx: Parameters<typeof bindSourceIn>[0], ref: FollowUpTimer) =>
    bindSourceIn(
      tx,
      { goalId: ref.goalId, memberId: ada.membershipId, threadId: ada.threadId, botId },
      [{ ref: ref.timerId, mode: "delta" }],
    );

  async function expectStaleWithoutWrites(ref: FollowUpTimer, wake: FollowUpWake) {
    const before = await rowsOf(ref);
    const jobs = await jobsOf(ref);
    expect(await fire(wake)).toBe("stale");
    expect(await inboxOf(ref)).toEqual([]);
    expect(await rowsOf(ref)).toEqual(before);
    expect(await jobsOf(ref)).toEqual(jobs);
  }

  async function expectOneOccurrence(wake: FollowUpWake, epoch: bigint) {
    expect(await inboxOf(wake)).toMatchObject([
      {
        sourceId: wake.timerId,
        epoch,
        kind: "timer",
        eventKey: `timer:${wake.timerId}:${wake.version}:${wake.scheduledFor.toISOString()}`,
        state: "ready",
        inputRef: null,
      },
    ]);
  }

  it("keeps the same due instant and the caller's local zone across registration and firing", async () => {
    const ref = await newSource("different-zone");
    const registered = await system.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT set_config('TimeZone','Asia/Kathmandu',true)`;
      const wake = await timers.armFollowUpIn(tx, ref, "0", due);
      const [row] = await tx.$queryRaw<
        [{ zone: string }]
      >`SELECT current_setting('TimeZone') AS zone`;
      expect(row.zone).toBe("Asia/Kathmandu");
      return wake;
    }, options);
    const fired = await system.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT set_config('TimeZone','America/New_York',true)`;
      return timers.fireIn(tx, registered, registered.version, registered.scheduledFor);
    }, options);
    expect(fired).toBe("accepted");
    await expectOneOccurrence(registered, 4n);
  });

  it("Record registration authority and accept just one competing wake", async () => {
    const ref = await newSource("p1");
    const wake = await arm(ref);
    const results = await Promise.all([fire(wake), fire(wake, other)]);
    expect(results.sort()).toEqual(["accepted", "stale"]);
    await expectOneOccurrence(wake, 4n);
    expect(await rowsOf(ref)).toMatchObject([{ row: { state: "fired", version: 1 } }]);
    expect(await authorityOf(ref)).toEqual([
      { sourceEpoch: 4n, grantEpoch: 7n, bindingRef: c1, snapshotVersion: 1n },
    ]);
  });

  it("Refuse a same-generation connection swap and accept a newly registered wake", async () => {
    const ref = await newSource("p2");
    const original = await arm(ref);
    await system.$executeRaw`
      UPDATE goal_sources SET "bindingRef" = ${c2}
      WHERE "goalId" = ${ref.goalId} AND "sourceId" = ${ref.timerId}
    `;
    expect(await sourceOf(ref)).toMatchObject({ epoch: 4n, bindingRef: c2 });
    await expectStaleWithoutWrites(ref, original);
    expect(await rowsOf(ref)).toMatchObject([{ row: { state: "armed", version: 1 } }]);
    const replacement = await arm(ref, original.version, nextDue);
    expect(replacement.version).toBe("2");
    expect(await authorityOf(ref)).toEqual([
      { sourceEpoch: 4n, grantEpoch: 7n, bindingRef: c2, snapshotVersion: 2n },
    ]);
    await expectStaleWithoutWrites(ref, original);
    expect(await fire(replacement)).toBe("accepted");
    expect(await fire(replacement)).toBe("stale");
    await expectOneOccurrence(replacement, 4n);
  });

  it("Refuse the old wake after pausing and resuming the goal", async () => {
    const ref = await newSource("p3");
    const wake = await arm(ref);
    // The control entry is not exported from the database package yet. A pause and a resume each
    // write the same rows under the goal lock: the phase moves and both generations rise.
    for (const phase of ["paused", "idle"]) {
      await system.$transaction(async (tx) => {
        await tx.$executeRaw`SELECT "id" FROM "goals" WHERE "id" = ${ref.goalId} FOR UPDATE`;
        await tx.goal.update({
          where: { id: ref.goalId },
          data: {
            phase,
            revision: { increment: 1n },
            generation: { increment: 1n },
            grantEpoch: { increment: 1n },
          },
        });
      });
    }
    expect(await goalOf(ref)).toMatchObject({ phase: "idle", grantEpoch: 9n });
    await expectStaleWithoutWrites(ref, wake);
  });

  it("Refuse a wake from before rebinding and accept the next registration", async () => {
    const ref = await newSource("p4");
    const original = await arm(ref);
    await system.$transaction((tx) => rebind(tx, ref));
    expect(await sourceOf(ref)).toMatchObject({ epoch: 5n, bindingRef: c1 });
    await expectStaleWithoutWrites(ref, original);
    const replacement = await arm(ref, original.version, nextDue);
    expect(await authorityOf(ref)).toEqual([
      { sourceEpoch: 5n, grantEpoch: 7n, bindingRef: c1, snapshotVersion: 2n },
    ]);
    expect(await fire(replacement)).toBe("accepted");
    expect(await fire(replacement)).toBe("stale");
    await expectOneOccurrence(replacement, 5n);
  });

  it("Refuse generation two and accept generation three after consecutive registrations", async () => {
    const ref = await newSource("p5");
    await arm(ref);
    const second = await arm(ref, "1");
    const third = await arm(ref, "2");
    expect([second.version, third.version]).toEqual(["2", "3"]);
    await expectStaleWithoutWrites(ref, second);
    expect(await fire(third)).toBe("accepted");
    await expectOneOccurrence(third, 4n);
    expect(await authorityOf(ref)).toEqual([
      { sourceEpoch: 4n, grantEpoch: 7n, bindingRef: c1, snapshotVersion: 3n },
    ]);
  });

  it("Refuse an armed row without a snapshot until a fresh registration", async () => {
    const ref = await newSource("p6");
    await system.$executeRaw`
      INSERT INTO goal_timers
        ("goalId", "timerId", "version", "dueAt", "zone", "state", "sourceEpoch", "grantEpoch", "bindingRef")
      VALUES (${ref.goalId}, ${ref.timerId}, 1, ${due}, 'UTC', 'armed', NULL, NULL, NULL)
    `;
    await expectStaleWithoutWrites(ref, { ...ref, version: "1", scheduledFor: due });
    const replacement = await arm(ref, "1", nextDue);
    expect(await authorityOf(ref)).toEqual([
      { sourceEpoch: 4n, grantEpoch: 7n, bindingRef: c1, snapshotVersion: 2n },
    ]);
    expect(await fire(replacement)).toBe("accepted");
    await expectOneOccurrence(replacement, 4n);
  });

  it("Roll back a grant change and preserve the timer and backup on a version conflict", async () => {
    const ref = await newSource("p7");
    const wake = await arm(ref);
    const before = await rowsOf(ref);
    const jobs = await jobsOf(ref);
    expect(jobs.map((job) => job.key)).toEqual([
      goalJobKey({
        stage: "timer",
        workId: `${ref.goalId}/${ref.timerId}`,
        generation: wake.version,
      }).key,
    ]);

    await expect(
      system.$transaction(async (tx) => {
        await tx.goal.update({
          where: { id: ref.goalId },
          data: { grantEpoch: { increment: 1n } },
        });
        return timers.armFollowUpIn(tx, ref, "2", nextDue);
      }),
    ).rejects.toBeInstanceOf(FollowUpTimerConflictError);

    expect((await goalOf(ref)).grantEpoch).toBe(7n);
    expect(await rowsOf(ref)).toEqual(before);
    expect(await jobsOf(ref)).toEqual(jobs);
  });

  it("Roll back a newly armed timer and its backup with the surrounding transaction", async () => {
    const ref = await newSource("p8");
    const rollback = new Error("Abort the surrounding transaction");
    await expect(
      system.$transaction(async (tx) => {
        await timers.armFollowUpIn(tx, ref, "0", due);
        throw rollback;
      }),
    ).rejects.toBe(rollback);
    expect(await rowsOf(ref)).toEqual([]);
    expect(await jobsOf(ref)).toEqual([]);
  });

  it("Keep the registration snapshot when a concurrent rebind waits and then advances the epoch", async () => {
    const ref = await newSource("p9");
    const armed = deferred<number>();
    const release = deferred();
    const holder = system.$transaction(async (tx) => {
      const [{ pid }] = await tx.$queryRaw<[{ pid: number }]>`SELECT pg_backend_pid() AS pid`;
      const wake = await timers.armFollowUpIn(tx, ref, "0", due);
      armed.resolve(pid);
      await release.promise;
      return wake;
    }, options);

    const rebound = deferred<number>();
    const holderPid = Promise.race([armed.promise, holder.then(() => armed.promise)]);
    const waiter = holderPid.then(() =>
      other.$transaction(async (tx) => {
        const [{ pid }] = await tx.$queryRaw<[{ pid: number }]>`SELECT pg_backend_pid() AS pid`;
        rebound.resolve(pid);
        await rebind(tx, ref);
      }, options),
    );

    try {
      const [blockerPid, waiterPid] = await Promise.all([
        holderPid,
        Promise.race([rebound.promise, waiter.then(() => rebound.promise)]),
      ]);
      expect(waiterPid).not.toBe(blockerPid);
      await vi.waitFor(
        async () => {
          const { rows } = await reader.query<{ blockers: number[] }>(
            "select pg_blocking_pids($1) as blockers",
            [waiterPid],
          );
          expect(rows[0]?.blockers).toContain(blockerPid);
        },
        { timeout: 5_000 },
      );
    } finally {
      release.resolve();
      await Promise.all([holder, waiter]);
    }

    expect(await sourceOf(ref)).toMatchObject({ epoch: 5n, bindingRef: c1 });
    await expectStaleWithoutWrites(ref, await holder);
    expect(await authorityOf(ref)).toEqual([
      { sourceEpoch: 4n, grantEpoch: 7n, bindingRef: c1, snapshotVersion: 1n },
    ]);
  });

  it("Read the authorization under the goal lock while a control change is still open", async () => {
    const ref = await newSource("p11");
    const raised = deferred<number>();
    const release = deferred();
    // What a control command writes under the goal lock before it commits.
    const control = system.$transaction(async (tx) => {
      const [{ pid }] = await tx.$queryRaw<[{ pid: number }]>`SELECT pg_backend_pid() AS pid`;
      await tx.goal.update({
        where: { id: ref.goalId },
        data: { grantEpoch: { increment: 1n } },
      });
      raised.resolve(pid);
      await release.promise;
    }, options);

    const registering = deferred<number>();
    const controlPid = Promise.race([raised.promise, control.then(() => raised.promise)]);
    const waiter = controlPid.then(() =>
      other.$transaction(async (tx) => {
        const [{ pid }] = await tx.$queryRaw<[{ pid: number }]>`SELECT pg_backend_pid() AS pid`;
        registering.resolve(pid);
        await timers.armFollowUpIn(tx, ref, "0", due);
      }, options),
    );

    try {
      const [blockerPid, waiterPid] = await Promise.all([
        controlPid,
        Promise.race([registering.promise, waiter.then(() => registering.promise)]),
      ]);
      expect(waiterPid).not.toBe(blockerPid);
      await vi.waitFor(
        async () => {
          const { rows } = await reader.query<{ blockers: number[] }>(
            "select pg_blocking_pids($1) as blockers",
            [waiterPid],
          );
          expect(rows[0]?.blockers).toContain(blockerPid);
        },
        { timeout: 5_000 },
      );
    } finally {
      release.resolve();
      await Promise.all([control, waiter]);
    }

    expect(await authorityOf(ref)).toEqual([
      { sourceEpoch: 4n, grantEpoch: 8n, bindingRef: c1, snapshotVersion: 1n },
    ]);
    expect(await fire({ ...ref, version: "1", scheduledFor: due })).toBe("accepted");
    await expectOneOccurrence({ ...ref, version: "1", scheduledFor: due }, 4n);
  });

  it("Allow legacy timer writes and reject malformed authority snapshots", async () => {
    const ref = await newSource("p10");
    await system.$executeRaw`
      INSERT INTO goal_timers ("goalId", "timerId", "version", "dueAt", "zone", "state")
      VALUES (${ref.goalId}, ${ref.timerId}, 1, ${due}, 'UTC', 'armed')
    `;
    expect(
      await system.$executeRaw`
      UPDATE goal_timers SET "version" = 2, "dueAt" = ${nextDue}
      WHERE "goalId" = ${ref.goalId} AND "timerId" = ${ref.timerId}
    `,
    ).toBe(1);
    const empty = [
      { sourceEpoch: null, grantEpoch: null, bindingRef: null, snapshotVersion: null },
    ];
    expect(await authorityOf(ref)).toEqual(empty);
    expect(await rowsOf(ref)).toMatchObject([{ row: { state: "armed", version: 2 } }]);

    for (const [sourceEpoch, grantEpoch, bindingRef, snapshotVersion] of [
      [4n, 7n, null, 2n],
      [null, 7n, c1, 2n],
      [4n, null, c1, 2n],
      [0n, 7n, c1, 2n],
      [4n, -1n, c1, 2n],
      [4n, 7n, "   ", 2n],
      [4n, 7n, "\t\n", 2n],
      [4n, 7n, c1, null],
      [4n, 7n, c1, 0n],
      [4n, 7n, c1, -1n],
      [null, null, null, 2n],
    ] as const) {
      await expect(system.$executeRaw`
        UPDATE goal_timers SET "sourceEpoch" = ${sourceEpoch}::bigint,
          "grantEpoch" = ${grantEpoch}::bigint, "bindingRef" = ${bindingRef}::text,
          "snapshotVersion" = ${snapshotVersion}::bigint
        WHERE "goalId" = ${ref.goalId} AND "timerId" = ${ref.timerId}
      `).rejects.toMatchObject({
        meta: { driverAdapterError: { cause: { originalCode: "23514" } } },
      });
    }
    expect(await authorityOf(ref)).toEqual(empty);
  });

  it("Refuse a new generation a legacy reschedule leaves without its own registration", async () => {
    const ref = await newSource("p12");
    const original = await arm(ref);
    const snapshot = { sourceEpoch: 4n, grantEpoch: 7n, bindingRef: c1, snapshotVersion: 1n };
    expect(original.version).toBe("1");
    expect(await authorityOf(ref)).toEqual([snapshot]);

    expect(
      await system.$executeRaw`
        UPDATE goal_timers SET "version" = 2, "dueAt" = ${nextDue}, "zone" = 'UTC'
        WHERE "goalId" = ${ref.goalId} AND "timerId" = ${ref.timerId}
      `,
    ).toBe(1);
    expect(await authorityOf(ref)).toEqual([snapshot]);
    await expectStaleWithoutWrites(ref, original);
    await expectStaleWithoutWrites(ref, { ...ref, version: "2", scheduledFor: nextDue });

    const replacement = await arm(ref, "2", nextDue);
    expect(replacement.version).toBe("3");
    expect(await authorityOf(ref)).toEqual([{ ...snapshot, snapshotVersion: 3n }]);
    expect(await fire(replacement)).toBe("accepted");
    await expectOneOccurrence(replacement, 4n);
  });
});
