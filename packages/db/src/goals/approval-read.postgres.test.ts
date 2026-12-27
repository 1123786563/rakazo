import { randomUUID } from "node:crypto";
import { goalJobKey } from "@rakazo/adapter-kit";
import { goalActionRequestDigest } from "@rakazo/core/node/goal-action-key";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createDb } from "../database/client.js";
import { asSystem, runAsTenant } from "../database/row-security.js";
import { IsolationError } from "../database/scope.js";
import { appendEventInTransaction } from "../threads/events.js";
import { bindGoalAnswerEntries } from "./answer.js";
import { readGoal } from "./read.js";

const url = process.env.DATABASE_URL;
const describePostgres = process.env.VERIFY_DATABASE && url ? describe : describe.skip;
const revision = 13n;
const version = 2n;
const grantEpoch = 7n;
const generation = 3n;
const actionId = "post-brief";
const batchId = "approval-batch";
const reason = "goal approval read test";

describePostgres("readGoal pending approval (PostgreSQL)", () => {
  const organizationId = randomUUID();
  const spaceId = randomUUID();
  const otherSpaceId = randomUUID();
  const userId = randomUUID();
  const session = { spaceId, userId };
  let writer: ReturnType<typeof createDb>;
  let reader: ReturnType<typeof createDb>;
  let system: ReturnType<typeof createDb>["prisma"];
  let membershipId: string;
  let botId: string;
  let threadId: string;

  function join(spaceId: string) {
    return system.spaceMember.create({
      data: {
        id: randomUUID(),
        organizationId,
        spaceId,
        userId,
        role: "member",
        createdAt: new Date(),
      },
    });
  }

  beforeAll(async () => {
    writer = createDb(url!);
    reader = createDb(url!);
    system = asSystem(writer.prisma, reason);
    await system.organization.create({
      data: { id: organizationId, slug: organizationId, name: "Approvals", createdAt: new Date() },
    });
    await system.user.create({
      data: { id: userId, name: "Member", email: `${userId}@example.test`, emailVerified: false },
    });
    await system.member.create({
      data: { id: randomUUID(), organizationId, userId, role: "member", createdAt: new Date() },
    });
    for (const id of [spaceId, otherSpaceId]) {
      await system.space.create({ data: { id, organizationId, name: "Approvals" } });
    }
    membershipId = (await join(spaceId)).id;
    await join(otherSpaceId);
    botId = (
      await system.bot.create({
        data: { spaceId, userId, name: "Planner", color: "blue" },
      })
    ).id;
    threadId = (
      await system.thread.create({
        data: { spaceId, userId, memberUserId: userId, memberBotId: botId },
      })
    ).id;
  });

  afterAll(async () => {
    if (!writer) return;
    try {
      await system.goal.deleteMany({ where: { spaceId } });
      await system.organization.deleteMany({ where: { id: organizationId } });
      await system.user.deleteMany({ where: { id: userId } });
    } finally {
      await Promise.all([writer.prisma.$disconnect(), reader.prisma.$disconnect()]);
      await Promise.all([writer.pool.end(), reader.pool.end()]);
    }
  });

  function read(goalId: string, knownRevision?: bigint, identity = session) {
    return runAsTenant(identity, () =>
      reader.prisma.$transaction((tx) => readGoal(tx, identity, goalId, knownRevision)),
    );
  }

  async function seedApproval(fault?: "digest" | "message" | "expired", rollback?: Error) {
    const goalId = randomUUID();
    const [clock] = await system.$queryRaw<Array<{ now: Date }>>`SELECT clock_timestamp() AS now`;
    if (!clock) throw new Error("expected database time");
    const expiresAt = new Date(
      Math.floor(clock.now.getTime() / 1000) * 1000 + (fault === "expired" ? -60_000 : 3_600_000),
    );
    return system.$transaction(async (tx) => {
      await tx.goal.create({
        data: {
          id: goalId,
          spaceId,
          ownerId: userId,
          membershipId,
          botId,
          threadId,
          creationKey: goalId,
          creationHash: "fixture",
          instructionRef: "instruction",
          policyRef: "policy",
          phase: "running",
          generation,
          checkpointVersion: version,
          grantEpoch,
          revision,
          nextSeq: 2n,
        },
      });
      const task = await tx.task.create({
        data: { spaceId, botId, threadId, userId, prompt: "Post the brief", status: "running" },
      });
      const run = await tx.run.create({
        data: {
          spaceId,
          botId,
          threadId,
          userId,
          taskId: task.id,
          trigger: "goal",
          status: "waiting_input",
          leaseFence: 4,
        },
      });
      await tx.attempt.create({
        data: { runId: run.id, fence: 4, status: "waiting_input", finishedAt: clock.now },
      });
      await tx.goalBatch.create({
        data: { goalId, batchId, runId: run.id, generation, state: "open" },
      });
      const connection = await tx.connection.create({
        data: {
          spaceId,
          userId,
          connectorId: "mail",
          provider: "imap",
          displayName: "Inbox",
          status: "connected",
        },
      });
      const sourceId = "inbox";
      await tx.goalSource.create({
        data: {
          goalId,
          sourceId,
          bindingRef: connection.id,
          mode: "append",
          epoch: 1n,
          enabled: true,
        },
      });
      const attachment = "brief@1";
      await tx.goalInbox.create({
        data: {
          goalId,
          batchId,
          generation,
          sourceId,
          seq: 1n,
          epoch: 1n,
          eventKey: "brief",
          kind: "change",
          payloadHash: "hash",
          inputRef: attachment,
          state: "attached",
        },
      });
      const group = await tx.chatGroup.create({
        data: { spaceId, userId, name: "Team", members: { create: { botId } } },
      });
      await tx.thread.create({ data: { spaceId, userId, groupId: group.id } });
      const artifact = await tx.artifact.create({
        data: {
          spaceId,
          userId,
          groupId: group.id,
          name: "brief",
          mimeType: "text/plain",
          size: 5,
          hash: "a".repeat(64),
          storageKey: "synthetic/brief",
        },
      });

      // Match the committed ask, effect, checkpoint and action written by the C24 staged wait.
      const destination = { id: group.id, label: group.name };
      const deadline = `${expiresAt.toISOString().slice(0, 19)}Z`;
      const inputs = [attachment];
      const connectionBindings = [{ sourceId, bindingRef: connection.id }];
      const request = {
        destination,
        artifact: attachment,
        artifactId: artifact.id,
        artifactFamilyId: artifact.id,
        artifactVersion: artifact.version,
        contentDigest: artifact.hash,
        message: "Synthetic update",
        amountMicros: "10",
        currency: "USD",
        reversible: false,
        expiresAt: deadline,
        inputs,
        connectionBindings,
        recipient: group.id,
        attachment,
        devices: [],
        quoteMicros: 10,
      };
      const requestHash = goalActionRequestDigest(request);
      const previewDigest = `ap1:${requestHash}`;
      const preview = JSON.stringify({
        destination,
        impact: { kind: "destination", label: group.name },
        artifact: { name: artifact.name, version: artifact.version },
        amount: { micros: "10", currency: "USD" },
        expiresAt: deadline,
        reversible: false,
      });
      const effect = await tx.externalEffect.create({
        data: {
          spaceId,
          runId: run.id,
          kind: "post_to_group",
          status: "intended",
          request,
          idempotencyKey: `goal-wait:${goalActionRequestDigest({ goalId, actionId })}`,
        },
      });
      const thread = await tx.thread.update({
        where: { id: threadId },
        data: { nextMessageSeq: { increment: 1 } },
      });
      const message = await tx.message.create({
        data: {
          threadId,
          botId,
          runId: fault === "message" ? null : run.id,
          seq: thread.nextMessageSeq - 1,
          role: "bot",
          blocks: [
            {
              kind: "ask",
              text: group.name,
              detail: preview,
              detailFormat: "text",
              status: "pending",
              approvalEffectId: effect.id,
              actions: [
                { id: "allow", label: "Approve" },
                { id: "deny", label: "Deny" },
              ],
            },
          ],
        },
      });
      await tx.goalCheckpoint.create({
        data: {
          goalId,
          version,
          generation,
          batchId,
          stepKey: `wait:${actionId}`,
          progress: {
            producerCallId: "fixture-producer",
            inputs,
            connectionBindings,
            inputRefs: [{ sourceId, seq: "1", epoch: "1", sourceVersion: null }],
            artifactRef: message.id,
            digest: fault === "digest" ? `ap1:${"0".repeat(64)}` : previewDigest,
          },
        },
      });
      await tx.goalAction.create({
        data: {
          goalId,
          actionId,
          batchId,
          requestHash,
          effectId: effect.id,
          intentRef: previewDigest,
          grantEpoch,
          connectionVersion: 1n,
          expiresAt,
          waitMessageId: message.id,
          state: "pending",
        },
      });
      if (rollback) throw rollback;
      return {
        goalId,
        runId: run.id,
        messageId: message.id,
        preview,
        previewDigest,
        expiresAt,
        effectId: effect.id,
      };
    });
  }

  async function storedWait(card: Awaited<ReturnType<typeof seedApproval>>) {
    const db = asSystem(reader.prisma, reason);
    return Promise.all([
      db.goal.findUniqueOrThrow({ where: { id: card.goalId } }),
      db.goalAction.findMany({ where: { goalId: card.goalId } }),
      db.goalCheckpoint.findMany({ where: { goalId: card.goalId } }),
      db.run.findUniqueOrThrow({ where: { id: card.runId } }),
      db.externalEffect.findUniqueOrThrow({ where: { id: card.effectId } }),
      db.message.findMany({ where: { runId: card.runId }, orderBy: { seq: "asc" } }),
      db.goalJournal.count({ where: { goalId: card.goalId } }),
      db.goalOutbox.count({ where: { goalId: card.goalId } }),
    ]);
  }

  async function expectNoApproval(goalId: string, knownRevision?: bigint) {
    const result = await read(goalId, knownRevision);
    expect(result).toMatchObject({ unchanged: false, snapshot: { id: goalId, revision } });
    if (result.unchanged) throw new Error("expected a fresh goal snapshot");
    expect(result.snapshot).not.toHaveProperty("pendingApproval");
  }

  it("returns the exact committed approval to its owner without deciding or dispatching it", async () => {
    const card = await seedApproval();
    const before = await storedWait(card);
    const result = await read(card.goalId);
    expect(result).toMatchObject({ unchanged: false, snapshot: { id: card.goalId, revision } });
    if (result.unchanged) throw new Error("expected a fresh goal snapshot");
    expect(result.snapshot).toHaveProperty("pendingApproval", {
      kind: "approval",
      actionId,
      runId: card.runId,
      messageId: card.messageId,
      approvalVersion: grantEpoch.toString(),
      previewDigest: card.previewDigest,
      expiresAt: card.expiresAt.toISOString(),
      preview: card.preview,
    });
    expect(await storedWait(card)).toEqual(before);
    await expect(
      read(card.goalId, revision, { userId, spaceId: otherSpaceId }),
    ).rejects.toBeInstanceOf(IsolationError);
  });

  it.each(["digest", "message", "expired"] as const)("omits the approval for %s", async (fault) => {
    const card = await seedApproval(fault);
    await expectNoApproval(card.goalId);
    if (fault === "expired") await expectNoApproval(card.goalId, revision);
  });

  it("re-reads an action consumed at the revision under which the card was seen", async () => {
    const card = await seedApproval();
    expect(await read(card.goalId)).toHaveProperty("snapshot.pendingApproval.actionId", actionId);
    await system.goalAction.update({
      where: { goalId_actionId: { goalId: card.goalId, actionId } },
      data: { state: "denied" },
    });
    await expectNoApproval(card.goalId);
    await expectNoApproval(card.goalId, revision);
  });

  it("omits the approval after its source connection is revoked at the same revision", async () => {
    const card = await seedApproval();
    expect(await read(card.goalId, revision)).toHaveProperty(
      "snapshot.pendingApproval.actionId",
      actionId,
    );
    const source = await system.goalSource.findFirstOrThrow({
      where: { goalId: card.goalId },
    });
    await system.connection.update({
      where: { id: source.bindingRef },
      data: { status: "revoked" },
    });
    await expectNoApproval(card.goalId, revision);
  });

  it("omits the approval when its grant epoch is revoked", async () => {
    const card = await seedApproval();
    await system.goal.update({
      where: { id: card.goalId },
      data: { grantEpoch: { increment: 1n } },
    });
    await expectNoApproval(card.goalId);
  });

  it("refuses access after departure or rejoining with a different membership", async () => {
    const card = await seedApproval();
    await system.spaceMember.delete({ where: { id: membershipId } });
    try {
      await expect(read(card.goalId, revision)).rejects.toBeInstanceOf(IsolationError);
    } finally {
      membershipId = (await join(spaceId)).id;
    }
    await expect(read(card.goalId, revision)).rejects.toBeInstanceOf(IsolationError);
  });

  it("leaves no approval rows when the staged write rolls back", async () => {
    const db = asSystem(reader.prisma, reason);
    const counts = () =>
      Promise.all([
        db.goal.count({ where: { spaceId } }),
        db.goalCheckpoint.count({ where: { batch: { goal: { spaceId } } } }),
        db.goalAction.count({ where: { batch: { goal: { spaceId } } } }),
        db.externalEffect.count({ where: { spaceId } }),
        db.message.count({ where: { threadId } }),
      ]);
    const before = await counts();
    const rollback = new Error("roll back staged approval");
    await expect(seedApproval(undefined, rollback)).rejects.toBe(rollback);
    expect(await counts()).toEqual(before);
  });

  it("accepts the projected grant epoch when submitting a denial", async () => {
    const card = await seedApproval();
    const current = await read(card.goalId);
    if (current.unchanged || !current.snapshot.pendingApproval)
      throw new Error("Expected a pending approval");
    const { actionId, runId, messageId, approvalVersion, previewDigest } =
      current.snapshot.pendingApproval;
    expect(approvalVersion).toBe(grantEpoch.toString());
    expect(approvalVersion).not.toBe(version.toString());

    const { commitGoalAnswerRunInput } = bindGoalAnswerEntries(appendEventInTransaction);
    const result = await runAsTenant(session, () =>
      reader.prisma.$transaction((tx) =>
        commitGoalAnswerRunInput(
          tx,
          {
            ...session,
            goalJobKey,
            jobs: { enqueueIn: async () => {}, cancelIn: async () => {} },
          },
          {
            goalId: card.goalId,
            actionId,
            runId,
            messageId,
            approvalVersion,
            previewDigest,
            commandId: randomUUID(),
            decision: "deny",
          },
        ),
      ),
    );
    expect(result.receipt.decision).toBe("deny");
    const after = await read(card.goalId);
    if (after.unchanged) throw new Error("Expected the updated goal");
    expect(after.snapshot.pendingApproval).toBeUndefined();
  });
});
