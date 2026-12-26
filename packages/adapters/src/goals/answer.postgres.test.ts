import { createHash, randomUUID } from "node:crypto";
import { goalJobKey } from "@rakazo/adapter-kit";
import { ClientError } from "@rakazo/core";
import { stableJsonValue } from "@rakazo/core/node/approval-effect-key";
import type { PrismaClient } from "@rakazo/db";
import {
  asSystem,
  commitGoalAnswerRunInput,
  contentEncryptionOf,
  createDb,
  publishGoalChangeIn,
  runAsTenant,
  spaceTakesWork,
} from "@rakazo/db";
import { unwrapJobPayload } from "@rakazo/logging";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { claimGoalRunIn } from "../runs/lifecycle/goal-claim.js";
import { startAttempt } from "../runs/lifecycle/run-attempt.js";
import { GraphileJobPublisher } from "../runs/wakeups/wakeup.js";
import type { GoalAnswerCommand, GoalAnswerDeps } from "./answer.js";
import { submitGoalAnswer } from "./answer.js";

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
  let system: PrismaClient;
  let read: PrismaClient;
  let connectionId: string;
  const keys: string[] = [];
  const tenant = { userId, spaceId };
  let jobs: GraphileJobPublisher;

  beforeAll(async () => {
    writer = createDb(databaseUrl!);
    reader = createDb(databaseUrl!);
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
      for (const db of [writer, reader]) {
        await db.prisma.$disconnect();
        await db.pool.end();
      }
    }
  });

  async function fixture() {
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
    const publishPersonalChange = vi.fn<GoalAnswerDeps["publishPersonalChange"]>(
      async (session, membership) => {
        expect(await committed()).toBeTruthy();
        await transaction(session, (tx) => publishGoalChangeIn(tx, membership));
      },
    );
    const wake = vi.fn<GoalAnswerDeps["startAttempt"]>(async (intent) => {
      expect(await committed()).toBeTruthy();
      const workerId = randomUUID();
      const run = await read.run.findUniqueOrThrow({ where: { id: intent.runId } });
      const fence = run.leaseFence + 1;
      const claim = await system.$transaction(async (tx) => {
        if (!(await spaceTakesWork(tx, spaceId))) throw new Error("Space cannot take work");
        return claimGoalRunIn(tx, run, workerId, fence, intent, jobs);
      });
      expect(claim).toEqual({ kind: "claimed", backupKey: intent.backupKey });
      await startAttempt(system, run.id, { workerId, fence });
    });
    const deps: GoalAnswerDeps = {
      jobs,
      transaction,
      async prepareContentKeys(spaceId) {
        await contentEncryptionOf(writer.prisma)?.ring.all(spaceId);
      },
      publishPersonalChange,
      startAttempt: wake,
    };
    return {
      command,
      key,
      payload,
      batchId,
      expiresAt,
      backups,
      committed,
      publishPersonalChange,
      wake,
      deps,
      attempts: () => read.attempt.findMany({ where: { runId } }),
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
    expect(s.publishPersonalChange).toHaveBeenCalledExactlyOnceWith(tenant, {
      spaceId,
      memberId: membershipId,
    });
    await expect(s.publishPersonalChange.mock.results[0]?.value).resolves.toBeUndefined();
    expect(s.wake).toHaveBeenCalledExactlyOnceWith({
      runId,
      batchId: s.batchId,
      generation: "3",
      backupKey: s.key,
    });
    expect(await s.attempts()).toEqual([
      expect.objectContaining({ runId, fence: 4, status: "running" }),
    ]);
  });

  it("replays the original receipt without publishing or waking again", async () => {
    const s = await fixture();
    const first = await s.submit();
    s.publishPersonalChange.mockClear();
    s.wake.mockClear();
    expect(await s.submit()).toEqual(first);
    expect(s.publishPersonalChange).not.toHaveBeenCalled();
    expect(s.wake).not.toHaveBeenCalled();
  });

  it("resumes the original run after denial without creating an effect", async () => {
    const s = await fixture();
    const outcome = await s.submit({ ...s.command, decision: "deny" });
    expect(outcome.receipt.decision).toBe("deny");
    expect(await read.goalAction.findFirst({ where: { goalId: s.command.goalId } })).toMatchObject({
      state: "denied",
    });
    expect(s.publishPersonalChange).toHaveBeenCalledTimes(1);
    expect(s.wake).toHaveBeenCalledTimes(1);
    expect(await s.attempts()).toEqual([expect.objectContaining({ fence: 4, status: "running" })]);
    expect(await s.effects()).toEqual([]);
  });

  it("propagates a stale domain rejection without any post-commit work", async () => {
    const s = await fixture();
    const failure = s.submit({ ...s.command, previewDigest: "stale-preview" });
    await expect(failure).rejects.toBeInstanceOf(ClientError);
    await expect(failure).rejects.toMatchObject({ kind: "CONFLICT", code: "stale" });
    expect(s.publishPersonalChange).not.toHaveBeenCalled();
    expect(s.wake).not.toHaveBeenCalled();
    expect(await s.committed()).toBeNull();
  });

  async function expectRecoveryBackup(s: Awaited<ReturnType<typeof fixture>>) {
    const rows = await s.backups();
    expect(rows).toEqual([expect.objectContaining({ identifier: "goal.recover" })]);
    expect(rows[0]?.runAt.getTime()).toBeGreaterThan(s.expiresAt.getTime());
    expect(unwrapJobPayload(rows[0]?.payload).payload).toEqual(s.payload);
    expect(await s.attempts()).toEqual([]);
    expect(await read.run.findUnique({ where: { id: s.command.runId } })).toMatchObject({
      status: "queued",
    });
  }

  it("returns the receipt and keeps the committed recovery job when direct start throws", async () => {
    const s = await fixture();
    s.wake.mockRejectedValueOnce(new Error("direct start failed"));
    expect((await s.submit()).receipt.revision).toBe((await s.committed())?.revision.toString());
    expect(s.wake).toHaveBeenCalledTimes(1);
    await expectRecoveryBackup(s);
  });

  it("leaves a recovery job if the submitter stops after T5 commits", async () => {
    const s = await fixture();
    const result = await s.deps.transaction(tenant, (tx) =>
      commitGoalAnswerRunInput(tx, { ...tenant, jobs, goalJobKey }, s.command),
    );
    expect(result.resume?.backupKey).toBe(s.key);
    expect(s.publishPersonalChange).not.toHaveBeenCalled();
    expect(s.wake).not.toHaveBeenCalled();
    await expectRecoveryBackup(s);
  });

  it("starts the run and returns the receipt when publication throws", async () => {
    const s = await fixture();
    s.publishPersonalChange.mockRejectedValueOnce(new Error("publication failed"));
    expect((await s.submit()).receipt.revision).toBe((await s.committed())?.revision.toString());
    expect(s.wake).toHaveBeenCalledTimes(1);
    expect(await s.attempts()).toEqual([expect.objectContaining({ fence: 4, status: "running" })]);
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
    expect(s.publishPersonalChange).not.toHaveBeenCalled();
    expect(s.wake).not.toHaveBeenCalled();
    expect(await s.committed()).toBeNull();
    expect(await s.backups()).toEqual([expect.objectContaining({ runAt: s.expiresAt })]);
  });
});
