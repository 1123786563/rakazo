import { createHash, randomUUID } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { goalJobKey } from "@rakazo/adapter-kit";
import type { GoalAnswerCommand, GoalAnswerDeps } from "@rakazo/adapters";
import { submitGoalAnswer } from "@rakazo/adapters";
import { ClientError } from "@rakazo/core";
import { stableJsonValue } from "@rakazo/core/node/approval-effect-key";
import { deferred } from "@rakazo/core/test-async";
import {
  asSystem,
  contentEncryptionOf,
  createDb,
  createThreadEvents,
  goalChangesTopic,
  runAsTenant,
  spaceTakesWork,
} from "@rakazo/db";
import { unwrapJobPayload } from "@rakazo/logging";
import type { PoolClient } from "pg";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { InMemoryRealtimeFanout } from "../notifications/realtime.js";
import { createRunRuntime } from "../runs/assembly/run-runtime.js";
import { claimGoalRunIn } from "../runs/lifecycle/goal-claim.js";
import { startAttempt } from "../runs/lifecycle/run-attempt.js";
import { GraphileJobPublisher } from "../runs/wakeups/wakeup.js";
import { LocalArtifactStore } from "../storage/artifacts.js";

const databaseUrl = process.env.DATABASE_URL;
const describePostgres = process.env.VERIFY_DATABASE && databaseUrl ? describe : describe.skip;
const transactionOptions = { maxWait: 10_000, timeout: 20_000 };
const inputs = ["brief@2"];
const previewDigest = "frozen-preview";

describePostgres("submitGoalAnswer (PostgreSQL)", () => {
  const organizationId = randomUUID();
  const userId = randomUUID();
  const spaceId = randomUUID();
  const membershipId = randomUUID();
  let writer: ReturnType<typeof createDb>;
  let reader: ReturnType<typeof createDb>;
  let system: ReturnType<typeof createDb>["prisma"];
  let read: ReturnType<typeof createDb>["prisma"];
  let connectionId: string;
  let listener: PoolClient;
  const topic = goalChangesTopic({ spaceId, memberId: membershipId });
  const received: unknown[] = [];
  const marker = randomUUID();
  let barrier: (() => void) | undefined;

  async function signals() {
    const delivered = deferred();
    barrier = delivered.resolve;
    await reader.pool.query("SELECT pg_notify('rakazo_events', $1)", [marker]);
    await delivered.promise;
    return received.splice(0);
  }
  const keys: string[] = [];
  const tenant = { userId, spaceId };
  let jobs: GraphileJobPublisher;

  beforeAll(async () => {
    writer = createDb(databaseUrl!);
    reader = createDb(databaseUrl!);
    listener = await reader.pool.connect();
    listener.on("notification", ({ payload }) => {
      if (!payload) return;
      if (payload === marker) {
        barrier?.();
        return;
      }
      const envelope = JSON.parse(payload);
      if (envelope.topic === topic) received.push(JSON.parse(envelope.payload));
    });
    await listener.query("LISTEN rakazo_events");
    jobs = new GraphileJobPublisher(writer.pool);
    system = asSystem(writer.prisma);
    read = asSystem(reader.prisma);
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
      listener?.release(true);
      for (const db of [writer, reader]) {
        await db.prisma.$disconnect();
        await db.pool.end();
      }
    }
  });

  async function fixture({ readable = false } = {}) {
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
        trigger: "goal",
        leaseFence: 3,
        checkpoint: "original checkpoint",
      },
    });
    await system.attempt.create({
      data: { runId, fence: 3, status: "waiting_input", finishedAt: new Date() },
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
    const expiresAt = new Date(Date.now() + 60_000);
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
          policyRef: readable ? "read" : "policy",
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
      if (readable) {
        await tx.goalInbox.create({
          data: {
            goalId,
            batchId,
            sourceId: "mail",
            seq: 1n,
            epoch: 5n,
            generation: 3n,
            eventKey: "answer-input",
            kind: "change",
            payloadHash: "brief-hash",
            state: "attached",
          },
        });
      }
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

    const command: GoalAnswerCommand = {
      goalId,
      runId,
      messageId,
      actionId,
      commandId: randomUUID(),
      approvalVersion: "4",
      previewDigest,
      decision: "approve",
    };

    const backups = async () =>
      (
        await reader.pool.query<{ identifier: string; payload: unknown; runAt: Date }>(
          `select t.identifier, j.payload, j.run_at as "runAt"
          from graphile_worker._private_jobs j join graphile_worker._private_tasks t on t.id = j.task_id
          where j.key = $1`,
          [key],
        )
      ).rows;
    const committed = () =>
      read.goalJournal.findUnique({
        where: { goalId_commandKey: { goalId, commandKey: command.commandId } },
      });
    const transaction: GoalAnswerDeps["transaction"] = (session, work) =>
      runAsTenant(session, () => writer.prisma.$transaction(work, transactionOptions));
    const answerSignals: unknown[] = [];
    const wake = vi.fn<GoalAnswerDeps["startAttempt"]>(async (intent) => {
      expect(await committed()).toBeTruthy();
      // Capture the answer signal before the separate Run claim can signal its own change.
      answerSignals.push(...(await signals()));
      const workerId = randomUUID();
      const run = await read.run.findUniqueOrThrow({ where: { id: intent.runId } });
      const fence = run.leaseFence + 1;
      const claim = await system.$transaction(async (tx) => {
        if (!(await spaceTakesWork(tx, spaceId))) throw new Error("Space cannot take work");
        return claimGoalRunIn(tx, run, workerId, fence, intent, jobs);
      });
      expect(claim).toEqual({ kind: "claimed", backupKey: intent.backupKey, stage: "claim" });
      await startAttempt(system, run.id, { workerId, fence });
    });
    const deps: GoalAnswerDeps = {
      jobs,
      transaction,
      async prepareContentKeys(spaceId) {
        await contentEncryptionOf(writer.prisma)?.ring.all(spaceId);
      },
      startAttempt: wake,
    };
    await signals();
    return {
      command,
      answerSignals,
      key,
      payload,
      batchId,
      expiresAt,
      backups,
      committed,
      wake,
      deps,
      attempts: () => read.attempt.findMany({ where: { runId }, orderBy: { fence: "asc" } }),
      effects: () => read.externalEffect.findMany({ where: { runId } }),
      submit: (input = command) => submitGoalAnswer(deps, tenant, input),
    };
  }

  it("publishes to the answering member after commit and starts the original run once", async () => {
    const s = await fixture();
    const outcome = await s.submit();
    const journal = await s.committed();
    const { goalId, commandId, runId, messageId, actionId, decision } = s.command;
    expect(outcome).toEqual({
      receipt: {
        goalId,
        commandId,
        runId,
        messageId,
        actionId,
        decision,
        revision: journal?.revision.toString(),
      },
    });
    expect(outcome.receipt.revision).toMatch(/^\d+$/);
    expect(s.answerSignals).toEqual([{ type: "goals" }]);
    expect(await signals()).toEqual([{ type: "goals" }]);
    expect(s.wake).toHaveBeenCalledExactlyOnceWith({
      runId,
      batchId: s.batchId,
      generation: "3",
      backupKey: s.key,
    });
    expect(await s.attempts()).toEqual([
      expect.objectContaining({ runId, fence: 3, status: "waiting_input" }),
      expect.objectContaining({ runId, fence: 4, status: "running" }),
    ]);
    const run = await read.run.findUniqueOrThrow({ where: { id: runId } });
    expect(run.leaseFence).toBe(4);
  });

  it("replays the original receipt without publishing or waking again", async () => {
    const s = await fixture();
    const first = await s.submit({ ...s.command, goalId: s.command.goalId.toUpperCase() });
    expect(s.answerSignals).toEqual([{ type: "goals" }]);
    expect(await signals()).toEqual([{ type: "goals" }]);
    s.wake.mockClear();
    expect(await s.submit()).toEqual(first);
    expect(await signals()).toEqual([]);
    expect(s.wake).not.toHaveBeenCalled();
  });

  it("resumes the original run after denial without creating an effect", async () => {
    const s = await fixture();
    const outcome = await s.submit({ ...s.command, decision: "deny" });
    expect(outcome.receipt.decision).toBe("deny");
    expect(s.answerSignals).toEqual([{ type: "goals" }]);
    expect(await read.goalAction.findFirst({ where: { goalId: s.command.goalId } })).toMatchObject({
      state: "denied",
    });
    expect(await signals()).toEqual([{ type: "goals" }]);
    expect(s.wake).toHaveBeenCalledTimes(1);
    expect((await s.attempts()).at(-1)).toMatchObject({ fence: 4, status: "running" });
    expect(await s.effects()).toEqual([]);
  });

  it("propagates a stale domain rejection without any post-commit work", async () => {
    const s = await fixture();
    const failure = s.submit({ ...s.command, previewDigest: "stale-preview" });
    await expect(failure).rejects.toBeInstanceOf(ClientError);
    await expect(failure).rejects.toMatchObject({ kind: "CONFLICT", code: "stale" });
    expect(await signals()).toEqual([]);
    expect(s.wake).not.toHaveBeenCalled();
    expect(await s.committed()).toBeNull();
  });

  it("refuses a revoked approval without starting or publishing", async () => {
    const s = await fixture();
    await system.goal.update({
      where: { id: s.command.goalId },
      data: { grantEpoch: 6n },
    });
    await signals();
    await expect(s.submit()).rejects.toMatchObject({ kind: "CONFLICT", code: "invalidated" });
    expect(await signals()).toEqual([]);
    expect(s.wake).not.toHaveBeenCalled();
    expect(await s.committed()).toBeNull();
    expect(await s.effects()).toEqual([]);
    expect(await s.backups()).toEqual([expect.objectContaining({ runAt: s.expiresAt })]);
  });

  async function expectRecoveryBackup(s: Awaited<ReturnType<typeof fixture>>) {
    const rows = await s.backups();
    expect(rows).toEqual([expect.objectContaining({ identifier: "goal.recover" })]);
    expect(rows[0]?.runAt.getTime()).toBeGreaterThan(s.expiresAt.getTime());
    expect(unwrapJobPayload(rows[0]?.payload).payload).toEqual(s.payload);
    expect(await s.attempts()).toEqual([expect.objectContaining({ fence: 3 })]);
    expect(await read.run.findUnique({ where: { id: s.command.runId } })).toMatchObject({
      status: "queued",
    });
  }

  it("does not silence another goal in the same transaction or a later update", async () => {
    const first = await fixture();
    const peer = await fixture();
    await system.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT set_config('rakazo.answer_signal_after_commit', ${first.command.goalId}, true)`;
      await tx.$executeRaw`UPDATE goals SET revision = revision WHERE id = ${peer.command.goalId}`;
    });
    expect(await signals()).toEqual([{ type: "goals" }]);
    await system.$executeRaw`UPDATE goals SET revision = revision WHERE id = ${first.command.goalId}`;
    expect(await signals()).toEqual([{ type: "goals" }]);
  });

  it("wakes the committed run even when the separate notification transaction fails", async () => {
    const s = await fixture();
    let transactions = 0;
    const transaction: GoalAnswerDeps["transaction"] = (session, work) =>
      s.deps.transaction(session, async (tx) => {
        const result = await work(tx);
        if (++transactions === 2) throw new Error("notification rollback");
        return result;
      });
    const { receipt } = await submitGoalAnswer({ ...s.deps, transaction }, tenant, s.command);
    expect(transactions).toBe(2);
    expect(receipt.revision).toBe((await s.committed())?.revision.toString());
    expect(s.answerSignals).toEqual([]);
    expect(s.wake).toHaveBeenCalledTimes(1);
    expect(await s.attempts()).toHaveLength(2);
  });

  it("returns the receipt and keeps the committed recovery job when direct start throws", async () => {
    const s = await fixture();
    s.wake.mockRejectedValueOnce(new Error("direct start failed"));
    expect((await s.submit()).receipt.revision).toBe((await s.committed())?.revision.toString());
    expect(s.wake).toHaveBeenCalledTimes(1);
    expect(await signals()).toEqual([{ type: "goals" }]);
    await expectRecoveryBackup(s);
  });

  it("recovers the original run once if the submitter stops after T5 commits", async () => {
    const s = await fixture({ readable: true });
    const transaction: GoalAnswerDeps["transaction"] = async (session, work) => {
      await s.deps.transaction(session, work);
      throw new Error("stopped after T5 commit");
    };
    await expect(submitGoalAnswer({ ...s.deps, transaction }, tenant, s.command)).rejects.toThrow(
      "stopped after T5 commit",
    );
    expect(await s.committed()).toBeTruthy();
    expect(await signals()).toEqual([]);
    expect(s.wake).not.toHaveBeenCalled();
    await expectRecoveryBackup(s);
    const [backup] = await s.backups();
    const payload = unwrapJobPayload(backup?.payload).payload as typeof s.payload;
    const dataDir = await mkdtemp(join(tmpdir(), "goal-answer-recovery-"));
    const realtime = new InMemoryRealtimeFanout();
    const readQuote = vi.fn(async () => ({ quoteMicros: "1" }));
    type RuntimeParams = Parameters<typeof createRunRuntime>;
    try {
      const runtime = createRunRuntime(
        {
          dataDir,
          defaultProvider: "fake",
          defaultModel: "example",
          webOrigin: "http://localhost:5173",
          encryptionKey: "test-key",
        } as RuntimeParams[0],
        { stack: { connector: {} }, integrationSettings: {} } as unknown as RuntimeParams[1],
        {
          prisma: writer.prisma,
          jobs,
          realtime,
          events: createThreadEvents(writer.prisma, realtime),
          runtime: {
            run: () => {
              throw new Error("Unexpected model call");
            },
          },
          pageRevisionRuntime: {},
          artifacts: new LocalArtifactStore(dataDir),
          billingEnabled: true,
          goalTrial: {
            spaceId,
            producer: 1,
            api: 1,
            worker: 1,
            allowedTools: ["read"],
            read: readQuote,
          },
        } as unknown as RuntimeParams[2],
      );
      try {
        const recover = runtime.jobHandlers["goal.recover"];
        if (!recover) throw new Error("Missing goal.recover handler");
        await recover(payload);
        await recover(payload);
        expect(await s.attempts()).toEqual([
          expect.objectContaining({ fence: 3 }),
          expect.objectContaining({ fence: 4, status: "completed" }),
        ]);
        expect(readQuote).toHaveBeenCalledTimes(1);
        expect(await s.backups()).toEqual([]);
      } finally {
        runtime.disposeGoalWakes();
      }
    } finally {
      await realtime.close();
      await rm(dataDir, { recursive: true, force: true });
    }
  });

  it("exposes the receipt and the signal only after the answer transaction commits", async () => {
    const s = await fixture();
    let first = true;
    const transaction: GoalAnswerDeps["transaction"] = (session, work) => {
      if (!first) return s.deps.transaction(session, work);
      first = false;
      return s.deps.transaction(session, async (tx) => {
        const result = await work(tx);
        expect(await s.committed()).toBeNull();
        expect(await signals()).toEqual([]);
        expect(s.wake).not.toHaveBeenCalled();
        return result;
      });
    };
    const { receipt } = await submitGoalAnswer({ ...s.deps, transaction }, tenant, s.command);
    expect(receipt.revision).toBe((await s.committed())?.revision.toString());
    expect(s.answerSignals).toEqual([{ type: "goals" }]);
    expect(await signals()).toEqual([{ type: "goals" }]);
    expect(s.wake).toHaveBeenCalledTimes(1);
  });

  it("propagates a transaction rollback without publishing or waking", async () => {
    const s = await fixture();
    const failure = new Error("rollback after T5");
    const transaction: GoalAnswerDeps["transaction"] = (session, work) =>
      s.deps.transaction(session, async (tx) => {
        await work(tx);
        throw failure;
      });
    await expect(submitGoalAnswer({ ...s.deps, transaction }, tenant, s.command)).rejects.toBe(
      failure,
    );
    expect(await signals()).toEqual([]);
    expect(s.wake).not.toHaveBeenCalled();
    expect(await s.committed()).toBeNull();
    expect(await s.backups()).toEqual([expect.objectContaining({ runAt: s.expiresAt })]);
  });
});
