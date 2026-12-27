import { createHash, randomUUID } from "node:crypto";
import { goalJobKey } from "@rakazo/adapter-kit";
import { stableJsonValue } from "@rakazo/core/node/approval-effect-key";
import { deferred } from "@rakazo/core/test-async";
import type { Prisma, PrismaClient } from "@rakazo/db";
import { asSystem, commitGoalAnswerRunInput, createDb, runAsTenant } from "@rakazo/db";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { GraphileJobPublisher } from "../runs/wakeups/wakeup.js";
import { expireGoalDecisionIn } from "./expire.js";
import { createGoalRecovery } from "./recover.js";

const databaseUrl = process.env.DATABASE_URL;
const describePostgres = process.env.VERIFY_DATABASE && databaseUrl ? describe : describe.skip;
const transactionOptions = { maxWait: 10_000, timeout: 20_000 };
const inputs = ["brief@2"];
const previewDigest = "frozen-preview";
type Decision = Parameters<typeof commitGoalAnswerRunInput>[2];
type Session = Parameters<typeof commitGoalAnswerRunInput>[1];

describePostgres("goal approval deadline T5 (PostgreSQL)", () => {
  const organizationId = randomUUID();
  const userId = randomUUID();
  const spaceId = randomUUID();
  const membershipId = randomUUID();
  let writer: ReturnType<typeof createDb>;
  let reader: ReturnType<typeof createDb>;
  let system: PrismaClient;
  let read: PrismaClient;
  let connectionId: string;
  const keys: string[] = [];
  const tenant = { userId, spaceId };
  let jobs: GraphileJobPublisher;
  let session: Session;

  beforeAll(async () => {
    writer = createDb(databaseUrl!);
    reader = createDb(databaseUrl!);
    system = asSystem(writer.prisma);
    read = asSystem(reader.prisma);
    jobs = new GraphileJobPublisher(writer.pool);
    session = { ...tenant, jobs, goalJobKey };
    const createdAt = new Date();
    await system.organization.create({
      data: { id: organizationId, name: "Goals", slug: organizationId, createdAt },
    });
    await system.space.create({ data: { id: spaceId, organizationId, name: "Goals" } });
    await system.user.create({
      data: { id: userId, name: "Planner", email: `${userId}@example.test`, emailVerified: false },
    });
    await system.member.create({
      data: { id: randomUUID(), organizationId, userId, role: "owner", createdAt },
    });
    await system.spaceMember.create({
      data: { id: membershipId, organizationId, spaceId, userId, role: "owner", createdAt },
    });
    ({ id: connectionId } = await system.connection.create({
      data: {
        ...tenant,
        connectorId: "mail",
        provider: "imap",
        displayName: "Inbox",
        status: "connected",
      },
    }));
  });

  afterAll(async () => {
    if (!writer || !reader) return;
    try {
      for (const key of keys) await jobs.cancelIn(system, key);
      await system.goal.deleteMany({ where: { spaceId } });
      await system.connection.deleteMany({ where: { spaceId } });
      await system.run.deleteMany({ where: { spaceId } });
      await system.task.deleteMany({ where: { spaceId } });
      await system.organization.deleteMany({ where: { id: organizationId } });
      await system.user.deleteMany({ where: { id: userId } });
    } finally {
      for (const db of [writer, reader]) {
        await db.prisma.$disconnect();
        await db.pool.end();
      }
    }
  });

  async function fixture(deadlineMs: number) {
    const goalId = randomUUID();
    const runId = randomUUID();
    const batchId = "batch";
    const actionId = "send";
    const { id: botId } = await system.bot.create({
      data: { ...tenant, name: "Planner", color: "blue" },
    });
    const { id: threadId } = await system.thread.create({
      data: { ...tenant, memberUserId: userId, memberBotId: botId },
    });
    const binding = { ...tenant, threadId, botId };
    const { id: taskId } = await system.task.create({
      data: { ...binding, prompt: "Check the frozen brief", status: "running" },
    });
    await system.run.create({
      data: {
        ...binding,
        id: runId,
        taskId,
        status: "waiting_input",
        trigger: "user",
        leaseFence: 3,
        checkpoint: "original checkpoint",
      },
    });
    const { id: messageId } = await system.message.create({
      data: {
        threadId,
        botId,
        runId,
        role: "bot",
        seq: 1,
        blocks: [
          {
            kind: "ask",
            text: "Send the brief?",
            status: "pending",
            actions: [
              { id: "allow", label: "Approve" },
              { id: "deny", label: "Deny" },
            ],
          },
        ],
      },
    });
    const { key, payload } = goalJobKey({ stage: "attempt", workId: runId, generation: "3" });
    const expiresAt = new Date((await readNow()).getTime() + deadlineMs);
    const connectionBindings = [{ sourceId: "mail", bindingRef: connectionId }];
    keys.push(key);
    await system.$transaction(async (tx) => {
      await tx.goal.create({
        data: {
          id: goalId,
          spaceId,
          ownerId: userId,
          membershipId,
          threadId,
          botId,
          creationKey: goalId,
          creationHash: "create",
          instructionRef: "brief",
          policyRef: "policy",
          phase: "running",
          generation: 3n,
          grantEpoch: 4n,
          checkpointVersion: 1n,
        },
      });
      await tx.goalBatch.create({
        data: { goalId, batchId, runId, generation: 3n, state: "open" },
      });
      await tx.goalSource.create({
        data: {
          goalId,
          sourceId: "mail",
          bindingRef: connectionId,
          epoch: 5n,
          mode: "append",
          enabled: true,
        },
      });
      await tx.goalCheckpoint.create({
        data: {
          goalId,
          batchId,
          version: 1n,
          generation: 3n,
          stepKey: `wait:${actionId}`,
          progress: {
            artifactRef: messageId,
            digest: previewDigest,
            inputs,
            inputRefs: [{ seq: "1", sourceId: "mail", epoch: "5", sourceVersion: null }],
            connectionBindings,
          },
        },
      });
      await tx.goalAction.create({
        data: {
          goalId,
          batchId,
          actionId,
          waitMessageId: messageId,
          intentRef: previewDigest,
          requestHash: createHash("sha256")
            .update(stableJsonValue({ inputs, connectionBindings }))
            .digest("hex"),
          grantEpoch: 4n,
          connectionVersion: 5n,
          expiresAt,
          state: "pending",
        },
      });
      await jobs.enqueueIn(tx, {
        name: "goal.recover",
        payload,
        replaceKey: key,
        availableAt: expiresAt,
      });
    });

    const command: Decision = {
      goalId,
      runId,
      messageId,
      actionId,
      commandId: randomUUID(),
      approvalVersion: "4",
      previewDigest,
      decision: "approve",
    };
    const transaction = <T>(work: (tx: Prisma.TransactionClient) => Promise<T>, db = writer) =>
      runAsTenant(tenant, () => db.prisma.$transaction(work, transactionOptions));
    const answer = (input = command) =>
      transaction((tx) => commitGoalAnswerRunInput(tx, session, input));
    const pending = {
      goalId,
      actionId,
      messageId,
      runId,
      approvalVersion: command.approvalVersion,
      previewDigest,
      commandId: randomUUID(),
    };
    const expire = (commandId = pending.commandId) =>
      transaction((tx) => expireGoalDecisionIn(tx, { session, ...pending, commandId }));

    const state = async () => ({
      goal: await read.goal.findUnique({ where: { id: goalId } }),
      actions: await read.goalAction.findMany({ where: { goalId } }),
      batches: await read.goalBatch.findMany({ where: { goalId } }),
      runs: await read.run.findMany({ where: { threadId } }),
      effects: await read.externalEffect.findMany({ where: { runId } }),
      message: await read.message.findUniqueOrThrow({
        where: { id: messageId },
        select: { blocks: true },
      }),
      events: await read.event.findMany({ where: { threadId }, orderBy: { seq: "asc" } }),
      journal: await read.goalJournal.findMany({ where: { goalId } }),
      backups: (
        await reader.pool.query<{ key: string; identifier: string; payload: unknown; runAt: Date }>(
          `select j.key, t.identifier, j.payload, j.run_at as "runAt"
         from graphile_worker._private_jobs j join graphile_worker._private_tasks t on t.id = j.task_id
         where j.key = $1`,
          [key],
        )
      ).rows,
    });
    return { command, pending, expiresAt, state, transaction, answer, expire };
  }

  async function readNow() {
    const { rows } = await reader.pool.query<{ now: Date }>("select clock_timestamp() as now");
    return rows[0]!.now;
  }

  function waitForWaiter(holder: number) {
    return vi.waitFor(
      async () => {
        const blocked = await reader.pool.query(
          "select pid from pg_stat_activity where wait_event_type = 'Lock' and $1::int = any(pg_blocking_pids(pid))",
          [holder],
        );
        expect(blocked.rows.length).toBeGreaterThan(0);
      },
      { timeout: 4_000, interval: 20 },
    );
  }

  async function waitUntilExpired(expiresAt: Date) {
    await reader.pool.query(
      "select pg_sleep(greatest(0, extract(epoch from ($1::timestamptz - clock_timestamp())) + 0.001))",
      [expiresAt.toISOString()],
    );
    expect((await readNow()).getTime()).toBeGreaterThanOrEqual(expiresAt.getTime());
  }

  it.each(["approve", "deny"] as const)(
    "preserves a committed %s when expiry arrives",
    async (decision) => {
      const s = await fixture(6_000);
      const answered = await s.answer({ ...s.command, decision });
      // Measure the commit before the independent reader walks all of the affected tables.
      expect((await readNow()).getTime()).toBeLessThan(s.expiresAt.getTime());
      const beforeExpiry = await s.state();
      expect(beforeExpiry.journal).toEqual([expect.objectContaining({ reason: decision })]);
      await waitUntilExpired(s.expiresAt);

      expect(await s.expire()).toMatchObject({ outcome: "resolved", receipt: answered.receipt });
      expect(await s.state()).toEqual(beforeExpiry);
      expect(answered.receipt.decision).toBe(decision);
    },
  );

  it("rearms a waiting run at the exact deadline, without the ordinary attempt margin", async () => {
    const s = await fixture(60_000);
    const recovery = createGoalRecovery({ prisma: writer.prisma, jobs });
    const { runId } = s.command;
    const { key } = goalJobKey({ stage: "attempt", workId: runId, generation: "3" });
    await system.$transaction((tx) => jobs.cancelIn(tx, key));
    expect((await s.state()).backups).toEqual([]);
    expect(await recovery.recover("attempt", runId, "3", await readNow())).toBe("rearm");
    const after = await s.state();
    expect(after.backups).toEqual([expect.objectContaining({ key, runAt: s.expiresAt })]);
    expect(after.actions[0]?.state).toBe("pending");
    expect(after.runs[0]?.status).toBe("waiting_input");
  });

  it("expires the original card through attempt recovery and protects the queued run", async () => {
    const s = await fixture(-1_000);
    const recovery = createGoalRecovery({ prisma: writer.prisma, jobs });
    const recover = async (generation: string) =>
      recovery.recover("attempt", s.command.runId, generation, await readNow());
    const before = await s.state();
    expect(await recover("2")).toBe("obsolete");
    expect(await s.state()).toEqual(before);
    expect(await recover("3")).toBe("claim");
    const after = await s.state();
    expect(after.actions[0]?.state).toBe("expired");
    expect(after.runs[0]?.status).toBe("queued");
    expect(after.journal).toEqual([expect.objectContaining({ reason: "expired" })]);
    expect(after.backups).toHaveLength(1);
    expect(after.backups[0]!.runAt.getTime()).toBeGreaterThan(s.expiresAt.getTime());
    expect(await recover("3")).toBe("claim");
    expect(await s.state()).toEqual(after);
  });

  it("leaves the protection in place when the expiry job runs early", async () => {
    const s = await fixture(60_000);
    const before = await s.state();

    expect(await s.expire()).toMatchObject({ outcome: "resolved", receipt: null });
    expect(await s.state()).toEqual(before);
  });

  it("refuses approval that starts before the deadline and gets the lock afterward", async () => {
    const s = await fixture(4_000);
    const before = await s.state();
    const holding = deferred<number>();
    const release = deferred<void>();
    const locker = system.$transaction(async (tx) => {
      await tx.$queryRaw`select id from goals where id = ${s.command.goalId} for update`;
      const [row] = await tx.$queryRaw<Array<{ pid: number }>>`select pg_backend_pid() as pid`;
      holding.resolve(row!.pid);
      await release.promise;
    }, transactionOptions);
    const holder = await Promise.race([
      holding.promise,
      locker.then(() => {
        throw new Error("Missing goal lock");
      }),
    ]);
    const refused = expect(s.answer()).rejects.toMatchObject({ kind: "CONFLICT", code: "expired" });
    try {
      await waitForWaiter(holder);
      expect((await readNow()).getTime()).toBeLessThan(s.expiresAt.getTime());
      await waitUntilExpired(s.expiresAt);
    } finally {
      release.resolve();
      await Promise.all([locker, refused]);
    }

    expect(await s.state()).toEqual(before);
    expect(await s.expire()).toMatchObject({ outcome: "expired" });
    expect((await s.state()).effects).toEqual([]);
  });

  it("records one expiry across concurrent approval and duplicate deadline jobs", async () => {
    const s = await fixture(-1_000);
    const before = await s.state();
    expect(before.backups).toEqual([expect.objectContaining({ runAt: s.expiresAt })]);
    const [, ...results] = await Promise.all([
      expect(s.answer()).rejects.toMatchObject({ kind: "CONFLICT", code: "expired" }),
      s.expire(),
      s.expire(randomUUID()),
    ]);
    const first = results.find(({ outcome }) => outcome === "expired");
    expect(results.map(({ outcome }) => outcome).sort()).toEqual(["expired", "resolved"]);

    const after = await s.state();
    expect(after.journal).toEqual([expect.objectContaining({ reason: "expired" })]);
    expect(after.actions).toEqual([expect.objectContaining({ state: "expired" })]);
    expect(after.message.blocks).toEqual([
      expect.objectContaining({ status: "answered", answer: "deny" }),
    ]);
    expect(after.events).toHaveLength(before.events.length + 1);
    expect(after.backups).not.toContainEqual(expect.objectContaining({ runAt: s.expiresAt }));
    expect(after.effects).toEqual([]);
    expect(await s.expire()).toMatchObject({
      outcome: "resolved",
      receipt: expect.objectContaining({ commandId: first?.receipt?.commandId, decision: "deny" }),
    });
    expect(await s.state()).toEqual(after);
  });

  it("rolls back the decision, card, event and deadline protection together", async () => {
    const s = await fixture(-1_000);
    const before = await s.state();
    const rollback = new Error("abort expiry transaction");

    await expect(
      s.transaction(async (tx) => {
        expect(await expireGoalDecisionIn(tx, { session, ...s.pending })).toMatchObject({
          outcome: "expired",
        });
        throw rollback;
      }),
    ).rejects.toBe(rollback);

    expect(await s.state()).toEqual(before);
    expect(await s.expire()).toMatchObject({ outcome: "expired" });
  });
});
