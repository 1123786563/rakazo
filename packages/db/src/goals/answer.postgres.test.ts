import { createHash, randomUUID } from "node:crypto";
import { goalJobKey } from "@rakazo/adapter-kit";
import { stableJsonValue } from "@rakazo/core/node/approval-effect-key";
import { deferred } from "@rakazo/core/test-async";
import { unwrapJobPayload, wrapJobPayload } from "@rakazo/logging";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import type { Prisma, PrismaClient } from "../database/client.js";
import { createDb } from "../database/client.js";
import { asSystem, runAsTenant } from "../database/row-security.js";
import {
  answerRunInput,
  commitGoalAnswerRunInput,
  expireGoalAnswerIn,
  retireWaitingQuestionInTransaction,
} from "../threads/thread-ask.js";
import { validateApprovalIn } from "./approval-check.js";

const databaseUrl = process.env.DATABASE_URL;
const describePostgres = process.env.VERIFY_DATABASE && databaseUrl ? describe : describe.skip;
const transactionOptions = { maxWait: 10_000, timeout: 20_000 };
const inputs = ["brief@2"];
const previewDigest = "frozen-preview";
type Decision = Parameters<typeof commitGoalAnswerRunInput>[2];
type Session = Parameters<typeof commitGoalAnswerRunInput>[1];

const jobs: Session["jobs"] = {
  async cancelIn(tx, key) {
    await tx.$executeRawUnsafe("select graphile_worker.remove_job($1::text)", key);
  },
  async enqueueIn(tx, job) {
    await tx.$executeRawUnsafe(
      `select graphile_worker.add_job($1::text, $2::json, run_at => $3::timestamptz, job_key => $4::text)`,
      job.name,
      JSON.stringify(wrapJobPayload(job.payload)),
      job.availableAt.toISOString(),
      job.replaceKey,
    );
  },
};

describePostgres("goal answer T5 (PostgreSQL)", () => {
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
  const session: Session = { ...tenant, jobs, goalJobKey };

  beforeAll(async () => {
    writer = createDb(databaseUrl!);
    reader = createDb(databaseUrl!);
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

  async function fixture({
    ordinary = false,
    deadlineMs = 3_600_000,
    c24 = false,
    checkpointInputs = inputs,
    bound = false,
    wrongCardEffect = false,
    bindings = "original",
  }: {
    ordinary?: boolean;
    deadlineMs?: number;
    c24?: boolean;
    checkpointInputs?: string[];
    bound?: boolean;
    wrongCardEffect?: boolean;
    bindings?: "original" | "missing" | "empty" | "extra" | "duplicate";
  } = {}) {
    const connectionBindings = [{ sourceId: "mail", bindingRef: connectionId }];
    const originalBinding = connectionBindings[0]!;
    const savedBindings = {
      original: connectionBindings,
      missing: undefined,
      empty: [],
      extra: [...connectionBindings, { ...originalBinding, sourceId: "extra" }],
      duplicate: [...connectionBindings, originalBinding],
    }[bindings];
    const goalId = randomUUID();
    const runId = randomUUID();
    const batchId = "batch";
    const actionId = "send";
    const now = await readNow();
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
    await system.attempt.create({
      data: { runId, fence: 3, status: "waiting_input", finishedAt: now },
    });
    const request = { body: "Frozen brief", inputs, connectionBindings };
    const effect = bound
      ? await system.externalEffect.create({
          data: {
            spaceId,
            runId,
            kind: "post_to_group",
            idempotencyKey: randomUUID(),
            status: "intended",
            request,
          },
          select: { id: true },
        })
      : null;
    const { id: messageId } = await system.message.create({
      data: {
        threadId,
        botId,
        runId,
        role: "bot",
        seq: 1,
        blocks: ordinary
          ? [{ kind: "ask", text: "Where?", status: "pending" }]
          : [
              { kind: "text", text: "Frozen brief" },
              {
                kind: "ask",
                text: "Send the brief?",
                status: "pending",
                ...(effect && { approvalEffectId: wrongCardEffect ? randomUUID() : effect.id }),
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
    if (!ordinary) {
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
            progress: c24
              ? { artifactRef: messageId, digest: previewDigest }
              : {
                  artifactRef: messageId,
                  digest: previewDigest,
                  inputs: checkpointInputs,
                  inputRefs: [{ seq: "1", sourceId: "mail", epoch: "5", sourceVersion: null }],
                  ...(savedBindings && { connectionBindings: savedBindings }),
                },
          },
        });
        await tx.goalAction.create({
          data: {
            goalId,
            batchId,
            actionId,
            waitMessageId: messageId,
            effectId: effect?.id,
            intentRef: previewDigest,
            requestHash: c24
              ? previewDigest
              : createHash("sha256")
                  .update(stableJsonValue(bound ? request : { inputs, connectionBindings }))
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
    }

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
    const legacyInput = {
      spaceId,
      threadId,
      runId,
      messageId,
      answeredByUserId: userId,
      answer: "allow",
    };
    const transaction = <T>(work: (tx: Prisma.TransactionClient) => Promise<T>, db = writer) =>
      runAsTenant(tenant, () => db.prisma.$transaction(work, transactionOptions));
    const answer = (input = command, publisher = jobs) =>
      transaction((tx) => commitGoalAnswerRunInput(tx, { ...session, jobs: publisher }, input));
    const state = async () => ({
      goal: await read.goal.findUnique({ where: { id: goalId } }),
      actions: await read.goalAction.findMany({ where: { goalId } }),
      batches: await read.goalBatch.findMany({ where: { goalId } }),
      runs: await read.run.findMany({ where: { threadId } }),
      attempts: await read.attempt.findMany({ where: { runId } }),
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
    return {
      command,
      legacyInput,
      binding,
      batchId,
      key,
      payload,
      expiresAt,
      state,
      transaction,
      answer,
    };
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

  it("records approval and replaces deadline protection on the original run and batch", async () => {
    const s = await fixture();
    const before = await s.state();
    const { goalId, messageId, runId, actionId, commandId } = s.command;
    const now = (await readNow()).getTime();
    const receipt = {
      goalId,
      messageId,
      runId,
      actionId,
      commandId,
      decision: "approve",
      revision: "2",
    };
    const result = await s.answer();
    const after = await s.state();
    expect(after.goal).toMatchObject({ phase: "ready", revision: 2n });
    expect(after.actions).toEqual([{ ...before.actions[0], state: "approved" }]);
    expect(after.batches).toEqual(before.batches);
    expect(after.batches).toMatchObject([{ batchId: s.batchId, runId, state: "open" }]);
    expect(after.runs).toMatchObject([
      {
        id: runId,
        status: "queued",
        taskId: before.runs[0]?.taskId,
        checkpoint: "original checkpoint",
        leaseFence: 3,
      },
    ]);
    expect(after.attempts).toEqual(before.attempts);
    expect(after.message.blocks).toMatchObject([
      { kind: "text", text: "Frozen brief" },
      { kind: "ask", status: "answered", answer: "allow", selectedIds: ["allow"] },
    ]);
    expect(after.events).toMatchObject([
      {
        runId,
        type: "thread.message.updated",
        payload: { messageId, blocks: after.message.blocks },
      },
    ]);
    expect(after.journal).toMatchObject([
      {
        goalId,
        commandKey: commandId,
        revision: 2n,
        actorKind: "member",
        disposition: "ready",
        subjectRef: actionId,
        reason: "approve",
        ruleVersion: "4",
      },
    ]);
    expect(before.backups).toMatchObject([{ key: s.key, runAt: s.expiresAt }]);
    expect(after.backups).toMatchObject([{ key: s.key, identifier: "goal.recover" }]);
    const backup = after.backups[0]!;
    expect(unwrapJobPayload(backup.payload).payload).toEqual(s.payload);
    expect(backup.runAt.getTime()).toBeGreaterThanOrEqual(now + 330_000);
    expect(backup.runAt.getTime()).toBeLessThanOrEqual((await readNow()).getTime() + 330_000);
    expect(result).toEqual({
      receipt,
      resume: {
        goalId,
        spaceId,
        memberId: membershipId,
        threadId: s.binding.threadId,
        seq: after.events[0]?.seq,
        batchId: s.batchId,
        runId,
        generation: "3",
        backupKey: s.key,
      },
    });
  });

  it("replays the first receipt after the goal advances and rejects a changed command", async () => {
    const s = await fixture();
    const first = await s.answer();
    await system.goal.update({
      where: { id: s.command.goalId },
      data: { revision: 3n, phase: "paused" },
    });
    const before = await s.state();
    await expect(s.answer()).resolves.toEqual({ receipt: first.receipt, resume: null });
    await expect(s.answer({ ...s.command, decision: "deny" })).rejects.toMatchObject({
      kind: "CONFLICT",
      code: "idempotency_conflict",
    });
    expect(await s.state()).toEqual(before);
  });

  it("records denial and resumes once, refusing a new command for the answered card", async () => {
    const s = await fixture({ bound: true });
    const denial = { ...s.command, decision: "deny" } as const;
    await expect(s.answer(denial)).resolves.toMatchObject({
      receipt: { decision: "deny" },
      resume: { runId: s.command.runId },
    });
    const before = await s.state();
    expect(before.actions).toMatchObject([{ state: "denied" }]);
    expect(before.effects).toMatchObject([{ status: "denied" }]);
    expect(before.journal).toMatchObject([{ reason: "deny" }]);
    expect(before.runs).toMatchObject([{ status: "queued" }]);
    await expect(s.answer({ ...s.command, commandId: randomUUID() })).rejects.toMatchObject({
      kind: "CONFLICT",
      code: "already_resolved",
    });
    expect(await s.state()).toEqual(before);
  });

  it("rolls back the answer, receipt and removed deadline if enqueue throws", async () => {
    const s = await fixture({ bound: true });
    const before = await s.state();
    const committed: unknown[] = [];
    await expect(
      s
        .answer(s.command, {
          ...jobs,
          enqueueIn: async () => {
            throw new Error("before resume backup");
          },
        })
        .then((intent) => committed.push(intent)),
    ).rejects.toThrow("before resume backup");
    expect(committed).toEqual([]);
    expect(await s.state()).toEqual(before);
    await expect(s.answer()).resolves.toMatchObject({ resume: { backupKey: s.key } });
  });

  it("serializes two opposite decisions from separate connections", async () => {
    const s = await fixture();
    const holding = deferred<number>();
    const release = deferred<void>();
    const winner = s.transaction(async (tx) => {
      const [pid] = await tx.$queryRaw<Array<{ pid: number }>>`select pg_backend_pid() as pid`;
      const result = await commitGoalAnswerRunInput(tx, session, s.command);
      holding.resolve(pid!.pid);
      await release.promise;
      return result;
    });
    const holder = await Promise.race([
      holding.promise,
      winner.then(() => {
        throw new Error("Missing winner lock");
      }),
    ]);
    const loser = s.transaction(
      (tx) =>
        commitGoalAnswerRunInput(tx, session, {
          ...s.command,
          decision: "deny",
          commandId: randomUUID(),
        }),
      reader,
    );
    const denied = expect(loser).rejects.toMatchObject({ code: "already_resolved" });
    try {
      await waitForWaiter(holder);
    } finally {
      release.resolve();
      await Promise.all([winner, denied]);
    }
    expect(await s.state()).toMatchObject({
      goal: { revision: 2n },
      actions: [{ state: "approved" }],
      journal: [{ commandKey: s.command.commandId, reason: "approve" }],
      events: [{ type: "thread.message.updated" }],
      backups: [{ key: s.key }],
    });
  });

  it("refuses goal cards on both legacy paths and still answers an ordinary question", async () => {
    const s = await fixture();
    const before = await s.state();
    await expect(
      runAsTenant(tenant, () => answerRunInput(writer.prisma, s.legacyInput)),
    ).rejects.toMatchObject({
      kind: "CONFLICT",
      code: "goal_card_answer",
    });
    await expect(
      s.transaction(async (tx) => {
        await tx.$queryRaw`select id from threads where id = ${s.binding.threadId} for update`;
        return retireWaitingQuestionInTransaction(tx, {
          ...s.binding,
          runId: s.command.runId,
          answer: "Change plans",
          answerMessageId: randomUUID(),
        });
      }),
    ).resolves.toBe(false);
    expect(await s.state()).toEqual(before);

    const ordinary = await fixture({ ordinary: true });
    await expect(
      runAsTenant(tenant, () =>
        answerRunInput(writer.prisma, {
          ...ordinary.legacyInput,
          answer: "Berlin",
        }),
      ),
    ).resolves.toBe(true);
    expect((await ordinary.state()).message.blocks).toMatchObject([
      { status: "answered", answer: "Berlin" },
    ]);
  });

  it("refuses expired and revoked-and-regranted approvals without any write", async () => {
    const expired = await fixture({ deadlineMs: -1 });
    const expiredBefore = await expired.state();
    await expect(expired.answer()).rejects.toMatchObject({ kind: "CONFLICT", code: "expired" });
    expect(await expired.state()).toEqual(expiredBefore);

    const revoked = await fixture();
    await system.goal.update({ where: { id: revoked.command.goalId }, data: { grantEpoch: 6n } });
    const revokedBefore = await revoked.state();
    await expect(revoked.answer()).rejects.toMatchObject({ kind: "CONFLICT", code: "invalidated" });
    expect(await revoked.state()).toEqual(revokedBefore);
  });

  it("refuses each mismatched run, message, action, version and digest without any write", async () => {
    const s = await fixture();
    const before = await s.state();
    const mismatches = [
      { runId: randomUUID() },
      { messageId: randomUUID() },
      { actionId: "other" },
      { approvalVersion: "3" },
      { previewDigest: "other" },
    ];
    for (const mismatch of mismatches) {
      await expect(s.answer({ ...s.command, ...mismatch })).rejects.toMatchObject({
        kind: "CONFLICT",
        code: "stale",
      });
      expect(await s.state()).toEqual(before);
    }
  });

  it("refuses the C24 card when its frozen request was never persisted", async () => {
    const s = await fixture({ c24: true });
    const before = await s.state();
    await expect(s.answer()).rejects.toMatchObject({ kind: "CONFLICT", code: "stale" });
    expect(await s.state()).toEqual(before);
  });

  it.each(["Asia/Shanghai", "America/Los_Angeles"])(
    "approves a bound effect using the entire frozen request in %s",
    async (timeZone) => {
      const s = await fixture({ bound: true });
      await expect(
        s.transaction(async (tx) => {
          await tx.$queryRaw`SELECT set_config('TimeZone', ${timeZone}, true)`;
          return commitGoalAnswerRunInput(tx, session, s.command);
        }),
      ).resolves.toMatchObject({ receipt: { decision: "approve" } });
      expect((await s.state()).effects).toMatchObject([{ status: "approved" }]);
    },
  );

  it("refuses a card that names another effect without writing", async () => {
    const s = await fixture({ bound: true, wrongCardEffect: true });
    const before = await s.state();
    await expect(s.answer()).rejects.toMatchObject({ kind: "CONFLICT", code: "stale" });
    expect(await s.state()).toEqual(before);
  });

  it("refuses the bound effect if it belongs to another run without writing", async () => {
    const s = await fixture({ bound: true });
    const other = await fixture({ ordinary: true });
    const effectId = (await s.state()).actions[0]?.effectId;
    if (!effectId) throw new Error("Missing bound effect");
    await system.externalEffect.update({
      where: { id: effectId },
      data: { runId: other.command.runId },
    });
    const before = await s.state();
    await expect(s.answer()).rejects.toMatchObject({ kind: "CONFLICT", code: "stale" });
    expect(await s.state()).toEqual(before);
  });

  it.each([
    ["missing", "stale"],
    ["empty", "invalidated"],
    ["extra", "invalidated"],
    ["duplicate", "invalidated"],
  ] as const)("refuses %s frozen bindings without writing", async (bindings, code) => {
    const s = await fixture({ bound: true, bindings });
    const before = await s.state();
    await expect(s.answer()).rejects.toMatchObject({ kind: "CONFLICT", code });
    expect(await s.state()).toEqual(before);
  });

  it("refuses a same-epoch rebind to another connected inbox without writing", async () => {
    const s = await fixture();
    const alternate = await system.connection.create({
      data: {
        ...tenant,
        connectorId: "mail",
        provider: "imap",
        displayName: "Alternate inbox",
        status: "connected",
      },
    });
    await system.goalSource.updateMany({
      where: { goalId: s.command.goalId },
      data: { bindingRef: alternate.id },
    });
    const before = await s.state();
    await expect(s.answer()).rejects.toMatchObject({ kind: "CONFLICT", code: "invalidated" });
    expect(await s.state()).toEqual(before);
  });

  it("uses the original waiting checkpoint after a later step advances", async () => {
    const s = await fixture();
    await system.$transaction(async (tx) => {
      const current = await tx.goalCheckpoint.findFirstOrThrow({
        where: { goalId: s.command.goalId, version: 1n },
      });
      await tx.goalCheckpoint.create({
        data: {
          goalId: current.goalId,
          batchId: current.batchId,
          generation: current.generation,
          version: 2n,
          stepKey: "advanced",
          progress: { ...(current.progress as Prisma.JsonObject), inputs: ["brief@3"] },
        },
      });
      await tx.goal.update({
        where: { id: current.goalId },
        data: { checkpointVersion: 2n },
      });
    });
    await expect(s.answer()).resolves.toMatchObject({ receipt: { decision: "approve" } });
  });

  it("refuses input revisions that disagree with the original request digest", async () => {
    const s = await fixture({ checkpointInputs: ["brief@3"] });
    const before = await s.state();
    await expect(s.answer()).rejects.toMatchObject({ kind: "CONFLICT", code: "stale" });
    expect(await s.state()).toEqual(before);
  });

  it.each([true, false])(
    "ends the batch when the goal expires before the card (bound %s)",
    async (bound) => {
      const s = await fixture({ bound });
      const { decision: _, ...pending } = s.command;
      const endsAt = new Date(0);
      await system.goal.update({ where: { id: pending.goalId }, data: { endsAt } });
      const before = await s.state();
      await expect(s.answer()).rejects.toMatchObject({ kind: "CONFLICT", code: "expired" });
      expect(await s.state()).toEqual(before);
      const expire = () =>
        s.transaction((tx) => expireGoalAnswerIn(tx, session, pending, async () => endsAt));
      const first = await expire();
      expect(first).toMatchObject({
        outcome: "expired",
        resume: null,
        receipt: { decision: "deny" },
      });
      const after = await s.state();
      expect(after.goal?.phase).toBe("stopped");
      expect(after.effects).toMatchObject(
        bound ? [{ status: "denied", result: { expired: true } }] : [],
      );
      expect(after.actions).toMatchObject([{ state: "expired" }]);
      expect(after.runs).toMatchObject([{ status: "cancelled" }]);
      expect(after.batches).toMatchObject([{ state: "aborted" }]);
      expect(after.backups).toEqual([]);
      expect(await expire()).toEqual({ outcome: "resolved", resume: null, receipt: first.receipt });
      expect(await s.state()).toEqual(after);
    },
  );

  it("expires the original card once and returns the persisted receipt on replay", async () => {
    const s = await fixture({ c24: true, bound: true });
    const pending = { ...s.command, commandId: randomUUID() };
    const { decision: _decision, ...expiry } = pending;
    const expire = (now: Date) =>
      s.transaction((tx) => expireGoalAnswerIn(tx, session, expiry, async () => now));
    const before = await s.state();
    await expect(expire(new Date(s.expiresAt.getTime() - 1))).resolves.toEqual({
      outcome: "resolved",
      receipt: null,
      resume: null,
    });
    expect(await s.state()).toEqual(before);
    const first = await expire(s.expiresAt);
    expect(first).toMatchObject({ outcome: "expired", receipt: { decision: "deny" } });
    const after = await s.state();
    expect(after.actions).toMatchObject([{ state: "expired" }]);
    expect(after.effects).toMatchObject([{ status: "denied", result: { expired: true } }]);
    expect(after.journal).toMatchObject([{ reason: "expired" }]);
    expect(after.backups).toMatchObject([
      { key: s.key, runAt: new Date(s.expiresAt.getTime() + 330_000) },
    ]);
    expect(after.runs).toMatchObject([{ status: "queued" }]);
    expect(after.message.blocks).toMatchObject([{}, { status: "answered", answer: "deny" }]);
    await expect(expire(s.expiresAt)).resolves.toEqual({
      outcome: "resolved",
      receipt: first.receipt,
      resume: null,
    });
    expect(await s.state()).toEqual(after);
  });

  it("takes the deadline reading after waiting for the connection lock", async () => {
    const s = await fixture({ deadlineMs: 4_000 });
    const before = await s.state();
    const holding = deferred<number>();
    const release = deferred<void>();
    const locker = system.$transaction(async (tx) => {
      await tx.$queryRaw`select id from connections where id = ${connectionId} for update`;
      const [row] = await tx.$queryRaw<Array<{ pid: number }>>`select pg_backend_pid() as pid`;
      holding.resolve(row!.pid);
      await release.promise;
    }, transactionOptions);
    const holder = await Promise.race([
      holding.promise,
      locker.then(() => {
        throw new Error("Missing connection lock");
      }),
    ]);
    const answer = s.transaction((tx) => commitGoalAnswerRunInput(tx, session, s.command), reader);
    const refused = expect(answer).rejects.toMatchObject({ kind: "CONFLICT", code: "expired" });
    try {
      await waitForWaiter(holder);
      expect((await readNow()).getTime()).toBeLessThan(s.expiresAt.getTime());
      await writer.pool.query(
        "select pg_sleep(greatest(0, extract(epoch from ($1::timestamptz - clock_timestamp())) + 0.001))",
        [s.expiresAt.toISOString()],
      );
    } finally {
      release.resolve();
      await Promise.all([locker, refused]);
    }
    expect(await s.state()).toEqual(before);
  });

  it("refuses approval at the exact millisecond stored by PostgreSQL", async () => {
    const s = await fixture();
    const before = await s.state();
    const verdict = await system.$transaction(
      (tx) =>
        validateApprovalIn(
          tx,
          session,
          {
            member: membershipId,
            messageId: s.command.messageId,
            actionId: s.command.actionId,
            previewDigest,
          },
          {
            inputs,
            connectionBindings: [{ sourceId: "mail", bindingRef: connectionId }],
            generation: "3",
            grantEpoch: "4",
            connectionVersion: "5",
          },
          async () => {
            const [row] = await tx.$queryRaw<Array<{ expiresAt: Date }>>`
            select "expiresAt" from goal_actions
            where "goalId" = ${s.command.goalId} and "actionId" = ${s.command.actionId}
          `;
            return row!.expiresAt;
          },
        ),
      transactionOptions,
    );
    expect(verdict).toEqual({ outcome: "invalidated", reason: "expired" });
    expect(await s.state()).toEqual(before);
  });

  it("hides a recorded answer after membership ends even on exact replay", async () => {
    const s = await fixture();
    await s.answer();
    await system.spaceMember.delete({ where: { id: membershipId } });
    const before = await s.state();
    await expect(s.answer()).rejects.toMatchObject({ kind: "NOT_FOUND", code: "not_found" });
    expect(await s.state()).toEqual(before);
  });
});
