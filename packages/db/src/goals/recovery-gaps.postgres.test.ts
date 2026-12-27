import { randomUUID } from "node:crypto";
import { goalJobKey } from "@rakazo/adapter-kit";
import { ClientError } from "@rakazo/core";
import { deferred } from "@rakazo/core/test-async";
import { wrapJobPayload } from "@rakazo/logging";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import type { Prisma } from "../database/client.js";
import { createDb } from "../database/client.js";
import { asSystem, runAsSystem, runAsTenant } from "../database/row-security.js";
import type { RecoveryGapRef, RecoveryGapReport } from "./recovery-gaps.js";
import { createRecoveryGapReader } from "./recovery-gaps.js";

const url = process.env.DATABASE_URL;
const describePostgres = process.env.VERIFY_DATABASE === "1" && url ? describe : describe.skip;
const at = new Date("2026-01-15T10:00:00Z");
const earlier = new Date(at.getTime() - 60_000);
const later = new Date(at.getTime() + 60_000);
const expired = { status: "leased", leaseOwner: "worker", leaseFence: 8, leaseExpiresAt: earlier };

describePostgres("findRecoveryGaps (PostgreSQL)", () => {
  const reason = "inspect goal recovery test fixtures";
  let writer: ReturnType<typeof createDb>;
  let reader: ReturnType<typeof createDb>;
  let admin: ReturnType<typeof createDb>;
  let system: ReturnType<typeof createDb>["prisma"];
  let find: ReturnType<typeof createRecoveryGapReader>;
  const organizations: string[] = [];
  const users: string[] = [];
  const keys = new Set<string>();

  async function fixture(
    options: {
      goal?: Partial<Prisma.GoalUncheckedCreateInput>;
      run?: Partial<Prisma.RunUncheckedCreateInput>;
      batch?: Partial<Prisma.GoalBatchUncheckedCreateInput>;
      space?: Partial<Prisma.SpaceUncheckedCreateInput>;
    } = {},
    shared?: { organizationId: string; spaceId: string },
  ) {
    const id = randomUUID();
    const organizationId = shared?.organizationId ?? id;
    const spaceId = shared?.spaceId ?? id;
    const userId = id;
    users.push(userId);
    if (!shared) {
      organizations.push(organizationId);
      await system.organization.create({
        data: { id: organizationId, name: "Recovery", slug: organizationId, createdAt: at },
      });
      await system.space.create({ data: { id: spaceId, organizationId, name: "Recovery" } });
    }
    await system.user.create({
      data: { id: userId, name: "Owner", email: `${id}@example.test`, emailVerified: false },
    });
    await system.member.create({
      data: { id, organizationId, userId, role: "owner", createdAt: at },
    });
    await system.spaceMember.create({
      data: { id, organizationId, spaceId, userId, role: "owner", createdAt: at },
    });
    const { id: botId } = await system.bot.create({
      data: { spaceId, userId, name: "Planner", color: "blue" },
    });
    const { id: threadId } = await system.thread.create({
      data: { spaceId, userId, memberBotId: botId, memberUserId: userId },
    });
    const route = { spaceId, userId, botId, threadId };
    await system.goal.create({
      data: {
        id,
        spaceId,
        botId,
        threadId,
        ownerId: userId,
        membershipId: id,
        creationKey: id,
        creationHash: id,
        instructionRef: id,
        policyRef: id,
        generation: 4n,
        phase: "ready",
        ...options.goal,
      },
    });
    const { id: taskId } = await system.task.create({
      data: { ...route, prompt: "Test", status: "queued" },
    });
    const { id: runId } = await system.run.create({
      data: {
        ...route,
        taskId,
        status: "queued",
        trigger: "goal",
        createdAt: at,
        ...options.run,
      },
    });
    await system.goalBatch.create({
      data: { goalId: id, batchId: id, runId, generation: 4n, state: "open", ...options.batch },
    });
    if (options.space) await system.space.update({ where: { id: spaceId }, data: options.space });
    return { id, organizationId, spaceId, userId, botId, threadId, runId };
  }

  async function backup(
    workId: string,
    options: {
      generation?: string;
      payloadGeneration?: string;
      stage?: "timer";
      queue?: string;
    } = {},
    tx: Prisma.TransactionClient = system,
  ) {
    const input = {
      stage: options.stage ?? "attempt",
      workId,
      generation: options.generation ?? "4",
    };
    const { key } = goalJobKey(input);
    const { payload } = goalJobKey({
      ...input,
      generation: options.payloadGeneration ?? input.generation,
    });
    keys.add(key);
    await tx.$queryRaw`SELECT id FROM graphile_worker.add_job('goal.recover',
      ${JSON.stringify(wrapJobPayload(payload))}::json, queue_name => ${options.queue ?? null}::text,
      run_at => ${later.toISOString()}::timestamptz, job_key => ${key})`;
    return key;
  }

  const report = (asOf = at, limit?: number): Promise<RecoveryGapReport> =>
    runAsSystem(reason, () => find(asOf, limit));

  const snapshot = () =>
    runAsSystem(reason, async () => ({
      runs: await reader.prisma.$queryRaw`SELECT to_jsonb(r) AS row FROM runs r ORDER BY id`,
      jobs: await reader.prisma
        .$queryRaw`SELECT to_jsonb(j) AS row FROM graphile_worker._private_jobs j ORDER BY id`,
      goals: await reader.prisma.$queryRaw`SELECT id, phase FROM goals ORDER BY id`,
    }));

  beforeAll(() => {
    writer = createDb(url!);
    reader = createDb(url!, { poolMax: 1, applicationName: "recovery-gap-reader" });
    admin = createDb(process.env.DATABASE_MIGRATION_URL!);
    system = asSystem(writer.prisma);
    find = createRecoveryGapReader(reader.prisma);
  });

  afterEach(async () => {
    for (const key of keys) {
      await admin.pool.query(
        "UPDATE graphile_worker._private_jobs SET locked_at = NULL, locked_by = NULL WHERE key = $1",
        [key],
      );
      await system.$queryRaw`SELECT id FROM graphile_worker.remove_job(${key})`;
    }
    keys.clear();
    await system.goal.deleteMany({ where: { space: { organizationId: { in: organizations } } } });
    await system.organization.deleteMany({ where: { id: { in: organizations } } });
    await system.user.deleteMany({ where: { id: { in: users } } });
    organizations.length = 0;
    users.length = 0;
  });

  afterAll(async () => {
    for (const db of [writer, reader, admin]) {
      await db.prisma.$disconnect();
      await db.pool.end();
    }
  });

  const health = () => runAsSystem(reason, () => find(at, 1, 300));

  const effect = async (
    scene: Awaited<ReturnType<typeof fixture>>,
    status: "intended" | "denied" | "uncertain",
    updatedAt = at,
    result?: Prisma.InputJsonValue,
  ) => {
    const id = randomUUID();
    return system.externalEffect.create({
      data: {
        id,
        runId: scene.runId,
        spaceId: scene.spaceId,
        kind: "send",
        idempotencyKey: id,
        status,
        request: {},
        createdAt: updatedAt,
        updatedAt,
        result,
      },
    });
  };

  it("distinguishes no observations from an entirely protected sample", async () => {
    const empty = { missing: 0, unknown: 0, healthy: 0, waitingInput: 0, rejected: 0 };
    expect(await health()).toEqual({ count: 0, refs: [], health: empty });
    const ready = await fixture();
    await backup(ready.runId);
    await fixture({ run: { ...expired, leaseExpiresAt: later } });
    await fixture({ run: { wakeAt: later } });
    expect(await health()).toEqual({
      count: 0,
      refs: [],
      health: { ...empty, healthy: 2 },
    });
  });

  it("uses one anchored batch per bucket, without changing truncated repair results", async () => {
    const missing = await fixture();
    await fixture();
    const uncertain = await fixture();
    await effect(uncertain, "uncertain");
    await effect(uncertain, "denied");
    const denied = await fixture();
    await effect(denied, "denied");
    const covered = await fixture();
    await backup(covered.runId);
    await effect(covered, "denied", new Date(at.getTime() - 301_000));
    const timedOut = await fixture();
    await backup(timedOut.runId);
    await effect(timedOut, "denied", at, { expired: true });

    const waiting = await fixture({ goal: { phase: "running" }, run: { status: "waiting_input" } });
    const pending = await effect(waiting, "intended");
    const card = await system.message.create({
      data: {
        threadId: waiting.threadId,
        runId: waiting.runId,
        botId: waiting.botId,
        seq: 1,
        role: "bot",
        blocks: [
          { kind: "ask", text: "Approve?", status: "pending", approvalEffectId: pending.id },
        ],
      },
    });
    const requestHash = "a".repeat(64);
    const intentRef = `ap1:${requestHash}`;
    const actionId = "approve";
    await system.goalAction.create({
      data: {
        goalId: waiting.id,
        batchId: waiting.id,
        actionId,
        effectId: pending.id,
        requestHash,
        intentRef,
        grantEpoch: 1n,
        connectionVersion: 1n,
        expiresAt: later,
        waitMessageId: card.id,
        state: "pending",
      },
    });
    await system.goalCheckpoint.create({
      data: {
        goalId: waiting.id,
        batchId: waiting.id,
        generation: 4n,
        version: 1n,
        stepKey: `wait:${actionId}`,
        progress: { artifactRef: card.id, digest: intentRef },
      },
    });
    await system.goal.update({ where: { id: waiting.id }, data: { checkpointVersion: 1n } });
    const key = await backup(waiting.runId);
    await fixture({ goal: { phase: "waiting_input" }, run: { status: "waiting_input" } });

    const before = await snapshot();
    const result = await health();
    expect(result).toEqual({
      ...(await report(at, 1)),
      health: { missing: 2, unknown: 1, healthy: 2, waitingInput: 1, rejected: 1 },
    });
    expect(result.count).toBe(4);
    expect(result.refs).toHaveLength(1);
    expect(await snapshot()).toEqual(before);
    expect(await report(at, 100)).toMatchObject({
      refs: expect.arrayContaining([expect.objectContaining({ goal: missing.id })]),
    });

    const payload = (generation: string) =>
      JSON.stringify(
        wrapJobPayload(goalJobKey({ stage: "attempt", workId: waiting.runId, generation }).payload),
      );
    const updatePayload = (generation: string) =>
      admin.pool.query(
        "UPDATE graphile_worker._private_jobs SET payload = $1::json WHERE key = $2",
        [payload(generation), key],
      );
    await updatePayload("3");
    expect((await health()).health).toMatchObject({ waitingInput: 0, missing: 2 });
    await updatePayload("4");

    await system.$queryRaw`SELECT id FROM graphile_worker.add_job('approval.expire',
      ${payload("4")}::json,
      run_at => ${later.toISOString()}::timestamptz, job_key => ${key})`;
    expect((await health()).health).toMatchObject({ waitingInput: 0, missing: 2 });
    await backup(waiting.runId);
    expect((await health()).health).toMatchObject({ waitingInput: 1, missing: 2 });

    await admin.pool.query("UPDATE graphile_worker._private_jobs SET run_at = $1 WHERE key = $2", [
      earlier,
      key,
    ]);
    expect((await health()).health).toMatchObject({ waitingInput: 0, missing: 2 });
    await backup(waiting.runId);
    await system.message.update({
      where: { id: card.id },
      data: {
        blocks: [
          { kind: "ask", text: "Approve?", status: "answered", approvalEffectId: pending.id },
        ],
      },
    });
    expect((await health()).health).toMatchObject({ waitingInput: 0, missing: 2 });
  });

  it("reports only the uncovered runnable goal and observes only committed current-generation jobs", async () => {
    const leased = await fixture({
      goal: { phase: "running" },
      run: { ...expired, leaseExpiresAt: later },
    });
    await fixture({ goal: { phase: "paused" } }, leased);
    await fixture({ goal: { phase: "waiting_input" } }, leased);
    const gap = await fixture({}, leased);
    const missing = {
      count: 1,
      refs: [
        {
          goal: gap.id,
          stage: "attempt",
          kind: "missing_backup",
          generation: "4",
          batchId: gap.id,
          runId: gap.runId,
          dueAt: at,
        },
      ],
    };
    const check = async (expected: unknown) => {
      const before = await snapshot();
      expect(await report(at, 50)).toEqual(expected);
      expect(await snapshot()).toEqual(before);
    };
    await check(missing);
    await backup(gap.runId, { generation: "3" });
    await check(missing);
    const before = await snapshot();
    await expect(
      system.$transaction(async (tx) => {
        await backup(gap.runId, {}, tx);
        throw new Error("rollback");
      }),
    ).rejects.toThrow("rollback");
    expect(await snapshot()).toEqual(before);
    await check(missing);
    expect((await health()).health).toMatchObject({ missing: 1 });
    await backup(gap.runId);
    await check({ count: 0, refs: [] });
  });

  it("requires a usable default-queue attempt job with the expected payload", async () => {
    const cases = [
      { name: "future", covered: true },
      { name: "fresh final lock", covered: true, lock: "fresh", exhausted: true },
      { name: "abandoned lock", lock: "stale" },
      { name: "expired run with lock", run: expired, lock: "fresh" },
      { name: "expired run without lock", run: { ...expired, status: "running" }, covered: true },
      { name: "exhausted", exhausted: true },
      { name: "wrong payload", job: { payloadGeneration: "3" } },
      { name: "named queue", job: { queue: "other" } },
      { name: "infinite date", infinite: true },
      { name: "timer", job: { stage: "timer" as const } },
    ];
    const expected: { id: string; name: string; covered: boolean }[] = [];
    for (const test of cases) {
      const row = await fixture({ run: test.run });
      const key = await backup(row.runId, test.job);
      await admin.pool.query(
        `UPDATE graphile_worker._private_jobs
         SET attempts = CASE WHEN $2 THEN max_attempts ELSE attempts END,
             locked_at = CASE $3 WHEN 'fresh' THEN clock_timestamp()
                                 WHEN 'stale' THEN $5::timestamptz - interval '6 minutes' END,
             locked_by = CASE WHEN $3::text IS NOT NULL THEN 'fixture' END,
             run_at = CASE WHEN $4 THEN 'infinity'::timestamptz ELSE run_at END
         WHERE key = $1`,
        [key, test.exhausted ?? false, test.lock ?? null, test.infinite ?? false, at.toISOString()],
      );
      expected.push({ id: row.id, name: test.name, covered: test.covered ?? false });
    }
    const result = await report();
    expect(result.count).toBe(expected.filter(({ covered }) => !covered).length);
    for (const { id, name, covered } of expected) {
      expect(
        result.refs.some(({ goal }) => goal === id),
        name,
      ).toBe(!covered);
    }
  });

  it("filters anchors, phases and time boundaries and reports the effective due times", async () => {
    const expected = new Map<string, Date>();
    const cases: { options: Parameters<typeof fixture>[0]; due?: Date }[] = [
      { options: { run: { wakeAt: later } } },
      { options: { run: { wakeAt: at, createdAt: earlier } }, due: at },
      { options: { run: { ...expired, leaseExpiresAt: at } }, due: at },
      { options: { run: { wakeAt: null, createdAt: earlier } }, due: earlier },
      { options: { run: { ...expired, leaseOwner: null, leaseExpiresAt: later } }, due: at },
      { options: { run: { ...expired, leaseOwner: "   ", leaseExpiresAt: later } }, due: at },
      { options: { run: { ...expired, leaseFence: 0, leaseExpiresAt: later } }, due: at },
      { options: { run: { ...expired, leaseExpiresAt: null } }, due: at },
      { options: { goal: { endsAt: at } } },
      { options: { goal: { endsAt: new Date(at.getTime() + 1_000) } }, due: at },
      { options: { run: { createdAt: new Date(at.getTime() + 1_000) } } },
      { options: { batch: { generation: 3n } } },
      { options: { batch: { state: "closed" } } },
      { options: { batch: { runId: null } } },
      { options: { run: { status: "waiting_input" } } },
      { options: { run: { status: "waiting_takeover" } } },
      { options: { goal: { phase: "idle" } } },
      { options: { goal: { phase: "stopped" } } },
      { options: { space: { pausedAt: at } } },
      { options: { space: { deletingAt: at } } },
      { options: { run: { trigger: "chat" } } },
    ];
    for (const { options, due } of cases) {
      const row = await fixture(options);
      if (due) expected.set(row.id, due);
    }
    const missingMember = await fixture();
    await system.spaceMember.delete({ where: { id: missingMember.id } });
    const wrongChat = await fixture({}, missingMember);
    await system.thread.update({
      where: { id: wrongChat.threadId },
      data: { memberUserId: missingMember.userId },
    });
    const wrongBot = await fixture({}, missingMember);
    await system.run.update({
      where: { id: wrongBot.runId },
      data: { botId: missingMember.botId },
    });
    const result = await report();
    expect(result.count).toBe(expected.size);
    expect(new Map(result.refs.map(({ goal, dueAt }) => [goal, dueAt]))).toEqual(expected);
  });

  it("counts across spaces, sorts ties by goal and caps diagnostic references", async () => {
    const rows = [await fixture(), await fixture(), await fixture()];
    const [a, b, c] = rows.sort((x, y) => (x.id < y.id ? -1 : 1));
    if (!a || !b || !c) throw new Error("expected three fixtures");
    // Due order (b and c tie, then a) disagrees with goal order, so a report that sorts by goal
    // alone cannot pass. Wake times are set after the ids are known to keep that deterministic.
    await system.run.update({ where: { id: b.runId }, data: { wakeAt: earlier } });
    await system.run.update({ where: { id: c.runId }, data: { wakeAt: earlier } });
    await system.run.update({ where: { id: a.runId }, data: { wakeAt: at } });
    const ordered = [b.id, c.id, a.id];
    for (const limit of [1, 2, undefined]) {
      const result = await report(at, limit);
      expect(result.count).toBe(3);
      const refs: readonly RecoveryGapRef[] = result.refs;
      expect(refs.map(({ goal }) => goal)).toEqual(ordered.slice(0, limit ?? 3));
    }
  });

  it("rejects absent or tenant context and invalid arguments without changing data", async () => {
    const row = await fixture();
    const before = await snapshot();
    await expect(find(at)).rejects.toThrow("findRecoveryGaps requires system context");
    await expect(runAsTenant(row, () => find(at))).rejects.toBeInstanceOf(ClientError);
    await expect(runAsTenant(row, () => find(at))).rejects.toMatchObject({ code: "FORBIDDEN" });
    for (const limit of [0, 101, 1.5, NaN]) {
      await expect(report(at, limit)).rejects.toMatchObject({ code: "BAD_REQUEST" });
    }
    await expect(report(new Date(NaN))).rejects.toMatchObject({ code: "BAD_REQUEST" });
    await expect(runAsTenant(row, () => find(at, 1, 300))).rejects.toMatchObject({
      code: "FORBIDDEN",
    });
    for (const window of [0, 86_401, 1.5, NaN]) {
      await expect(runAsSystem(reason, () => find(at, 1, window))).rejects.toMatchObject({
        code: "BAD_REQUEST",
      });
    }
    expect(await snapshot()).toEqual(before);
  });

  it("reports the lease expiry committed while the reader waits on a conflicting run lock", async () => {
    const row = await fixture({
      run: { ...expired, leaseExpiresAt: new Date("2099-01-01T00:00:00Z") },
    });
    const locked = deferred<number>();
    const release = deferred<void>();
    const hold = system.$transaction(
      async (tx) => {
        const [backend] = await tx.$queryRaw<{ pid: number }[]>`
        SELECT pg_backend_pid() AS pid FROM runs WHERE id = ${row.runId} FOR UPDATE`;
        locked.resolve(backend!.pid);
        await release.promise;
        // The run turns due with this commit; the reader reports the committed expiry.
        const [updated] = await tx.$queryRaw<{ leaseExpiresAt: Date }[]>`
        UPDATE runs SET "leaseExpiresAt" = (clock_timestamp() AT TIME ZONE 'UTC')
        WHERE id = ${row.runId} RETURNING "leaseExpiresAt"`;
        return updated!.leaseExpiresAt;
      },
      { timeout: 30_000 },
    );
    const holder = await Promise.race([
      locked.promise,
      hold.then(() => {
        throw new Error("lock holder ended before acquiring the run");
      }),
    ]);
    const reading = runAsSystem(reason, () => find(undefined, 50));
    reading.catch(() => undefined);
    try {
      await vi.waitFor(
        async () => {
          const { rows } = await admin.pool.query(
            "SELECT pid FROM pg_stat_activity WHERE application_name = 'recovery-gap-reader' AND $1 = ANY(pg_blocking_pids(pid))",
            [holder],
          );
          expect(rows).toHaveLength(1);
        },
        { timeout: 4_000 },
      );
    } finally {
      release.resolve();
      await Promise.allSettled([hold, reading]);
    }
    const dueAt = await hold;
    expect(await reading).toMatchObject({ count: 1, refs: [{ goal: row.id, dueAt }] });
  }, 30_000);
});
