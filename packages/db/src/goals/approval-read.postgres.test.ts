import { createHash, randomUUID } from "node:crypto";
import { goalJobKey } from "@rakazo/adapter-kit";
import { goalActionRequestDigest } from "@rakazo/core/node/goal-action-key";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { createDb } from "../database/client.js";
import { asSystem, runAsTenant } from "../database/row-security.js";
import { IsolationError } from "../database/scope.js";
import { appendEventInTransaction } from "../threads/events.js";
import { changeMessageBlocks } from "../threads/message-blocks.js";
import type { GoalDecision } from "./answer.js";
import { bindGoalAnswerEntries } from "./answer.js";
import {
  approvedDeliveryBindingsHoldIn,
  approvedGoalBindingsHoldIn,
  claimedGoalBindingsHoldIn,
  hasOnlyDeliveryInput,
} from "./approval-check.js";
import { readGoal } from "./read.js";
import { receiveIn } from "./receive.js";
import { requireGoalScope } from "./scope.js";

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

  type Post =
    | "fingerprint"
    | "revision"
    | "upload"
    | "extra"
    | "nested"
    | "family"
    | "source"
    | "ordinary"
    | "legacy-owner"
    | "owner";
  async function seedApproval({
    fault,
    rollback,
    post,
    approvalKind,
    policyRef = "policy",
  }: {
    fault?: "digest" | "message" | "expired";
    rollback?: Error;
    post?: Post;
    approvalKind?: string | null;
    policyRef?: string;
  } = {}) {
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
          policyRef,
          phase: post ? "waiting_input" : "running",
          generation,
          checkpointVersion: version,
          grantEpoch,
          revision,
          nextSeq: 1n,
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
      const ownerDelivery = post === "owner" || post === "legacy-owner";
      const name = ownerDelivery ? "private@brief.txt" : post ? "brief@team.txt" : "brief";
      const secondVersion = post && post !== "revision" && !ownerDelivery;
      const attachment = `${name}@${secondVersion ? 2 : 1}`;
      const hash = createHash("sha256").update("brief").digest("hex");
      const inputRef =
        !post || post === "revision" || post === "upload" ? attachment : `sha256:${hash}`;
      const binding = { goalId, sourceId, epoch: "1" };
      const receipt = await receiveIn(tx, binding, {
        goalId,
        sourceId,
        sourceEpoch: "1",
        eventKey: "brief",
        kind: "change",
        receivedAt: clock.now.toISOString(),
        stream: { mode: "append" },
        payloadHash: post === "upload" ? "legacy-event" : hash,
        payloadRef: inputRef,
      });
      if (receipt.code !== "accepted") throw new Error("Expected a received event");
      await tx.goalInbox.update({
        where: { goalId_seq: { goalId, seq: receipt.seq } },
        data: { batchId, state: "attached" },
      });
      const group = await tx.chatGroup.create({
        data: { spaceId, userId, name: "Team", members: { create: { botId } } },
      });
      await tx.thread.create({ data: { spaceId, userId, groupId: group.id } });
      const file = {
        spaceId,
        userId,
        ...(post === "upload" ? {} : { botId, runId: run.id }),
        ...(ownerDelivery ? { memberUserId: userId } : { groupId: group.id }),
        name,
        mimeType: "text/plain",
        size: 5,
        hash,
        storageKey: "synthetic/brief",
      };
      const root = await tx.artifact.create({ data: file });
      const artifact = secondVersion
        ? await tx.artifact.create({ data: { ...file, rootArtifactId: root.id, version: 2 } })
        : root;

      // Match the committed ask, effect, checkpoint and action written by the C24 staged wait.
      const identity = ownerDelivery
        ? await tx.messagingIdentity.upsert({
            where: { botId_userId: { botId, userId } },
            create: { spaceId, userId, botId, provider: "offline", address: "offline-owner" },
            update: {},
            select: { id: true, provider: true, address: true, installationId: true },
          })
        : undefined;
      const destination = identity
        ? { ...identity, label: identity.address }
        : { id: group.id, label: group.name };
      const artifactRevision = identity ? `${artifact.id}@1` : attachment;
      const deadline = `${expiresAt.toISOString().slice(0, 19)}Z`;
      const inputs =
        post === "extra" ? [inputRef, attachment] : [identity ? artifactRevision : inputRef];
      const amountMicros = post ? "0" : "10";
      const body = identity ? name : "Synthetic update";
      const connectionBindings = [{ sourceId, bindingRef: connection.id }];
      const request = {
        destination,
        artifact: artifactRevision,
        artifactId: artifact.id,
        artifactFamilyId: post === "family" ? artifact.id : root.id,
        artifactVersion: artifact.version,
        contentDigest: artifact.hash,
        message: body,
        amountMicros,
        currency: "USD",
        reversible: false,
        expiresAt: deadline,
        inputs,
        connectionBindings,
        recipient: destination.id,
        attachment: artifactRevision,
        devices: [],
        quoteMicros: Number(amountMicros),
        ...(identity && {
          tool: "send",
          audience: "owner",
          ...(post === "owner" && { approvalKind: "owner-delivery" }),
          recipientKey: identity.id,
          artifactName: name,
        }),
        ...(post &&
          post !== "ordinary" &&
          !identity && {
            tool: "post_to_group",
            args: { group_id: group.id, message: body },
          }),
        ...(approvalKind !== undefined && { approvalKind }),
        ...(post === "nested" && { nested: { attachment } }),
      };
      const requestHash = goalActionRequestDigest(request);
      const previewDigest = `ap1:${requestHash}`;
      const preview = JSON.stringify({
        destination: { id: destination.id, label: destination.label },
        impact: { kind: "destination", label: destination.label },
        artifact: { name: artifact.name, version: artifact.version },
        amount: { micros: amountMicros, currency: "USD" },
        expiresAt: deadline,
        reversible: false,
      });
      const effect = await tx.externalEffect.create({
        data: {
          spaceId,
          runId: run.id,
          kind: identity ? "send" : "post_to_group",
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
              text: destination.label,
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
            inputRefs: inputs.map((_, index) => ({
              sourceId,
              seq: post === "source" ? "2" : String(receipt.seq + BigInt(index)),
              epoch: "1",
              sourceVersion: null,
            })),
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
        actionId,
        approvalVersion: String(grantEpoch),
        artifactId: artifact.id,
        request,
        requestHash,
      };
    });
  }

  async function storedWait(card: Awaited<ReturnType<typeof seedApproval>>) {
    const db = asSystem(reader.prisma, reason);
    return Promise.all([
      db.goal.findUniqueOrThrow({ where: { id: card.goalId } }),
      db.goalBatch.findMany({ where: { goalId: card.goalId } }),
      db.goalAction.findMany({ where: { goalId: card.goalId } }),
      db.goalCheckpoint.findMany({ where: { goalId: card.goalId } }),
      db.run.findUniqueOrThrow({ where: { id: card.runId } }),
      db.externalEffect.findUniqueOrThrow({ where: { id: card.effectId } }),
      db.message.findMany({ where: { runId: card.runId }, orderBy: { seq: "asc" } }),
      db.event.count({ where: { runId: card.runId } }),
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
    const card = await seedApproval({ fault });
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
    await expect(seedApproval({ rollback })).rejects.toBe(rollback);
    expect(await counts()).toEqual(before);
  });

  type Card = Awaited<ReturnType<typeof seedApproval>>;

  function answer(
    card: Omit<GoalDecision, "commandId" | "decision">,
    decision: "approve" | "deny" = "approve",
    approvalScope?: Parameters<typeof readGoal>[5],
    jobs = { enqueueIn: async () => {}, cancelIn: async () => {} },
  ) {
    const { goalId, actionId, runId, messageId, previewDigest, approvalVersion } = card;
    const { commitGoalAnswerRunInput } = bindGoalAnswerEntries(appendEventInTransaction);
    return runAsTenant(session, () =>
      reader.prisma.$transaction((tx) =>
        commitGoalAnswerRunInput(
          tx,
          { ...session, approvalScope, goalJobKey, jobs },
          {
            goalId,
            actionId,
            runId,
            messageId,
            previewDigest,
            approvalVersion,
            commandId: randomUUID(),
            decision,
          },
        ),
      ),
    );
  }

  async function hostApproval(post: "fingerprint" | "revision" | "upload") {
    const card = await seedApproval({ post, policyRef: "read" });
    const grant = {
      goalId: card.goalId,
      spaceId,
      ownerId: userId,
      membershipId,
      botId,
      groupId: card.request.recipient,
      grantEpoch: card.approvalVersion,
    };
    const view = (scope = grant) =>
      runAsTenant(session, () =>
        reader.prisma.$transaction((tx) =>
          readGoal(tx, session, card.goalId, undefined, undefined, scope),
        ),
      );
    return { card, grant, view };
  }

  it("applies the same host grant to the pending card and to the locked answer", async () => {
    const { card, grant, view } = await hostApproval("fingerprint");
    const before = await storedWait(card);
    for (const change of [
      { groupId: randomUUID() },
      { botId: randomUUID() },
      { membershipId: randomUUID() },
      { grantEpoch: "99" },
    ]) {
      const stale = { ...grant, ...change };
      expect(await view(stale)).not.toHaveProperty("snapshot.pendingApproval");
      await expect(answer(card, "approve", stale)).rejects.toMatchObject({ code: "invalidated" });
    }
    expect(await storedWait(card)).toEqual(before);
    expect(await view(grant)).toHaveProperty("snapshot.pendingApproval.actionId", actionId);
    expect((await answer(card, "approve", grant)).receipt.decision).toBe("approve");
    expect((await bindings(card)).approved).toBe(true);
  });

  it("continues a pending owner approval created before per-run delivery grants", async () => {
    const card = await seedApproval({ post: "legacy-owner" });
    expect((await answer(card)).receipt.decision).toBe("approve");
    expect((await bindings(card)).delivery).toBe(true);
  });

  function ownerApproval(card: Card) {
    const grant = {
      kind: "owner-delivery" as const,
      spaceId,
      goalId: card.goalId,
      ownerId: userId,
      membershipId,
      botId,
      runId: card.runId,
      grantEpoch: card.approvalVersion,
      recipientKey: card.request.recipient,
      artifactId: card.artifactId,
      contentDigest: card.request.contentDigest,
      expiresAt: card.request.expiresAt,
    };
    const view = (scope: Parameters<typeof readGoal>[5] = grant) =>
      runAsTenant(session, () =>
        reader.prisma.$transaction((tx) =>
          readGoal(tx, session, card.goalId, undefined, undefined, scope),
        ),
      );
    return { grant, view };
  }

  it("answers a matching unmarked owner card without exposing it in the goal snapshot", async () => {
    const card = await seedApproval({ post: "legacy-owner" });
    const { grant, view } = ownerApproval(card);
    const before = await storedWait(card);
    for (const change of [
      { runId: randomUUID() },
      { membershipId: randomUUID() },
      { artifactId: randomUUID() },
      { recipientKey: randomUUID() },
    ]) {
      await expect(answer(card, "approve", { ...grant, ...change })).rejects.toMatchObject({
        code: "invalidated",
      });
    }
    expect(await storedWait(card)).toEqual(before);
    await expect(view()).resolves.not.toHaveProperty("snapshot.pendingApproval");
    expect((await answer(card, "approve", grant)).receipt.decision).toBe("approve");
    expect((await bindings(card)).delivery).toBe(true);
  });

  it("rejects malformed owner markers and excludes group effects from owner grants", async () => {
    const malformed = await seedApproval({ post: "legacy-owner", approvalKind: null });
    const { grant, view } = ownerApproval(malformed);
    await expect(view()).resolves.not.toHaveProperty("snapshot.pendingApproval");
    await expect(answer(malformed)).rejects.toMatchObject({ code: "invalidated" });
    await expect(answer(malformed, "approve", grant)).rejects.toMatchObject({
      code: "invalidated",
    });

    const group = await seedApproval({ post: "fingerprint", policyRef: "read" });
    const owner = ownerApproval(group);
    await expect(owner.view()).resolves.not.toHaveProperty("snapshot.pendingApproval");
    await expect(answer(group, "approve", owner.grant)).rejects.toMatchObject({
      code: "invalidated",
    });
  });

  it("requires the same owner deadline in the host grant, frozen request and action", async () => {
    const card = await seedApproval({ post: "owner" });
    const { grant, view } = ownerApproval(card);
    const later = new Date(card.expiresAt.getTime() + 60_000);
    const changedGrant = { ...grant, expiresAt: later.toISOString().replace(".000Z", "Z") };
    const before = await storedWait(card);
    await expect(view(changedGrant)).resolves.not.toHaveProperty("snapshot.pendingApproval");
    await expect(answer(card, "approve", changedGrant)).rejects.toMatchObject({
      code: "invalidated",
    });
    expect(await storedWait(card)).toEqual(before);

    await expect(view()).resolves.toHaveProperty("snapshot.pendingApproval.preview", card.preview);
    expect((await answer(card, "approve", grant)).receipt.decision).toBe("approve");
  });

  it("hides and refuses a new owner delivery card after the goal has a result", async () => {
    const card = await seedApproval({ post: "owner" });
    const { grant, view } = ownerApproval(card);
    await expect(view()).resolves.toHaveProperty("snapshot.pendingApproval.preview", card.preview);
    await system.goal.update({ where: { id: card.goalId }, data: { resultVersion: 1n } });
    const before = await storedWait(card);
    await expect(view()).resolves.not.toHaveProperty("snapshot.pendingApproval");
    await expect(answer(card, "approve", grant)).rejects.toMatchObject({ code: "invalidated" });
    expect(await storedWait(card)).toEqual(before);
  });

  it("requires a matching owner delivery grant and rechecks the private file before approving", async () => {
    const card = await seedApproval({ post: "owner" });
    const { grant, view } = ownerApproval(card);
    await expectNoApproval(card.goalId);
    await expect(answer(card)).rejects.toMatchObject({ code: "invalidated" });
    const { kind: _kind, ...ownerFields } = grant;
    const groupGrant = { ...ownerFields, groupId: grant.recipientKey };
    for (const wrongGrant of [groupGrant, { ...grant, runId: randomUUID() }]) {
      expect(await view(wrongGrant)).not.toHaveProperty("snapshot.pendingApproval");
      await expect(answer(card, "approve", wrongGrant)).rejects.toMatchObject({
        code: "invalidated",
      });
    }
    await expect(view()).resolves.toHaveProperty("snapshot.pendingApproval.preview", card.preview);
    await system.artifact.update({
      where: { id: card.artifactId },
      data: { memberUserId: null },
    });
    expect(await view()).not.toHaveProperty("snapshot.pendingApproval");
    await expect(answer(card, "approve", grant)).rejects.toMatchObject({ code: "invalidated" });
    await system.artifact.update({
      where: { id: card.artifactId },
      data: { memberUserId: userId },
    });
    expect((await answer(card, "approve", grant)).receipt.decision).toBe("approve");
    expect((await bindings(card)).delivery).toBe(true);
  });

  function bindings({ goalId, runId, effectId, requestHash }: Card) {
    const binding = { ...session, goalId, batchId, actionId, runId, effectId };
    return asSystem(reader.prisma, reason).$transaction(async (tx) => {
      await requireGoalScope(tx, session, goalId);
      await tx.$queryRaw`
        SELECT g.id FROM goals g JOIN goal_batches b ON b."goalId" = g.id
        JOIN runs r ON r.id = b."runId"
        JOIN goal_actions a ON a."goalId" = g.id AND a."batchId" = b."batchId"
        JOIN external_effects e ON e.id = a."effectId"
        WHERE g.id = ${goalId} AND e.id = ${effectId} FOR UPDATE
      `;
      return {
        approved: await approvedGoalBindingsHoldIn(tx, binding),
        claimed: await claimedGoalBindingsHoldIn(tx, {
          ...binding,
          attempt: 1n,
          requestHash,
          generation,
          grantEpoch,
          memberId: membershipId,
          threadId,
          botId,
        }),
        delivery: await approvedDeliveryBindingsHoldIn(tx, binding, undefined),
        stored: await approvedDeliveryBindingsHoldIn(tx, binding, {
          actionId,
          generation,
          grantEpoch,
        }),
      };
    });
  }

  it("keeps an uploaded revision answerable without granting it dispatch rights", async () => {
    const card = await seedApproval({ post: "upload" });
    expect(await read(card.goalId)).toHaveProperty(
      "snapshot.pendingApproval.preview",
      card.preview,
    );
    expect((await answer(card)).receipt.decision).toBe("approve");
    expect((await bindings(card)).approved).toBe(false);
  });

  it("leaves the original upload card pending for denial after a scoped approval fails", async () => {
    const { card, grant, view } = await hostApproval("upload");
    const before = await storedWait(card);
    const pending = await view();
    expect(pending).toHaveProperty("snapshot.pendingApproval.messageId", card.messageId);
    const jobs = { cancelIn: vi.fn(async () => {}), enqueueIn: vi.fn(async () => {}) };
    await expect(answer(card, "approve", grant, jobs)).rejects.toMatchObject({
      kind: "CONFLICT",
      code: "invalidated",
    });
    expect(jobs.cancelIn).not.toHaveBeenCalled();
    expect(jobs.enqueueIn).not.toHaveBeenCalled();
    expect(await storedWait(card)).toEqual(before);
    expect(await view()).toEqual(pending);
    await expect(answer(card, "deny", grant)).resolves.toMatchObject({
      receipt: { decision: "deny", messageId: card.messageId },
      resume: { runId: card.runId, batchId },
    });
    expect(await view()).not.toHaveProperty("snapshot.pendingApproval");
    expect(
      await system.externalEffect.findUniqueOrThrow({ where: { id: card.effectId } }),
    ).toMatchObject({ status: "denied" });
  });

  it("requires the scoped bot to own the root even when it produced the current version", async () => {
    const { card, grant } = await hostApproval("fingerprint");
    await system.artifact.update({
      where: { id: card.request.artifactFamilyId },
      data: { botId: null, runId: null },
    });
    const before = await storedWait(card);
    await expect(answer(card, "approve", grant)).rejects.toMatchObject({ code: "invalidated" });
    expect(await storedWait(card)).toEqual(before);
  });

  it("allows a scoped revision backed by the original run, bot and inbox digest", async () => {
    const { card, grant, view } = await hostApproval("revision");
    expect(await view()).toHaveProperty("snapshot.pendingApproval.messageId", card.messageId);
    await expect(answer(card, "approve", grant)).resolves.toMatchObject({
      receipt: { decision: "approve", messageId: card.messageId },
      resume: { runId: card.runId, batchId },
    });
    expect((await bindings(card)).approved).toBe(true);
  });

  it.each(["fingerprint", "revision"] as const)(
    "binds the received %s to the same group attachment through approval and claim",
    async (post) => {
      const card = await seedApproval({ post });
      const { goalId, runId, effectId, artifactId, request } = card;
      const current = await read(goalId);
      if (current.unchanged || !current.snapshot.pendingApproval)
        throw new Error("Missing group card");
      const pending = current.snapshot.pendingApproval;
      expect(pending).toMatchObject({
        actionId,
        runId,
        messageId: card.messageId,
        previewDigest: card.previewDigest,
        preview: card.preview,
      });
      if (post === "fingerprint")
        expect(hasOnlyDeliveryInput(request, request.attachment)).toBe(false);
      await expect(answer({ goalId, ...pending })).resolves.toMatchObject({
        receipt: { decision: "approve" },
        resume: { runId, batchId },
      });
      expect(await bindings(card)).toEqual({
        approved: true,
        claimed: false,
        delivery: false,
        stored: false,
      });
      await system.artifact.update({ where: { id: artifactId }, data: { runId: randomUUID() } });
      expect((await bindings(card)).approved).toBe(false);
      await system.$transaction(async (tx) => {
        await tx.artifact.update({ where: { id: artifactId }, data: { runId } });
        await tx.goalAction.update({
          where: { goalId_actionId: { goalId, actionId } },
          data: { state: "sending", attempt: 1n },
        });
        await tx.externalEffect.update({ where: { id: effectId }, data: { status: "executing" } });
      });
      expect((await bindings(card)).claimed).toBe(true);
      await system.goalInbox.update({
        where: { goalId_seq: { goalId, seq: 1n } },
        data: { payloadHash: "0".repeat(64) },
      });
      expect((await bindings(card)).claimed).toBe(false);
    },
  );

  async function expectRejected(card: Card) {
    const before = await storedWait(card);
    await expectNoApproval(card.goalId);
    await expect(answer(card)).rejects.toMatchObject({ kind: "CONFLICT", code: "stale" });
    expect(await storedWait(card)).toEqual(before);
  }

  it.each(["extra", "nested", "family", "source", "ordinary"] as const)(
    "refuses a digest with %s input evidence without recording a decision",
    async (post) => {
      const card = await seedApproval({ post });
      await expectRejected(card);
    },
  );

  it("refuses an updated hash under the frozen file name, id and version", async () => {
    const card = await seedApproval({ post: "fingerprint" });
    await system.artifact.update({
      where: { id: card.artifactId },
      data: { hash: createHash("sha256").update("other").digest("hex") },
    });
    await expectRejected(card);
  });

  it("refuses an approved state without the member's decision on the original card", async () => {
    const card = await seedApproval({ post: "fingerprint" });
    await system.goalAction.update({
      where: { goalId_actionId: { goalId: card.goalId, actionId } },
      data: { state: "approved" },
    });
    await system.externalEffect.update({
      where: { id: card.effectId },
      data: { status: "approved" },
    });
    const message = await system.message.findUniqueOrThrow({ where: { id: card.messageId } });
    const edited = changeMessageBlocks(message, (block) =>
      block.kind === "ask"
        ? { ...block, status: "answered", answer: "allow", selectedIds: ["allow"] }
        : block,
    );
    if (!edited) throw new Error("Missing approval block");
    await system.message.update({ where: { id: card.messageId }, data: { blocks: edited.stored } });
    expect((await bindings(card)).approved).toBe(false);
  });

  it("rejects a second attached event even when it repeats the same bytes", async () => {
    const card = await seedApproval({ post: "fingerprint" });
    const event = await system.goalInbox.findFirstOrThrow({ where: { goalId: card.goalId } });
    await system.goalInbox.create({ data: { ...event, seq: 2n, eventKey: "second" } });
    await expectRejected(card);
  });

  it("accepts the projected grant epoch when submitting a denial", async () => {
    const card = await seedApproval();
    const current = await read(card.goalId);
    if (current.unchanged || !current.snapshot.pendingApproval)
      throw new Error("Expected a pending approval");
    const pending = current.snapshot.pendingApproval;
    expect(pending.approvalVersion).toBe(grantEpoch.toString());
    expect(pending.approvalVersion).not.toBe(version.toString());
    const result = await answer({ goalId: card.goalId, ...pending }, "deny");
    expect(result.receipt.decision).toBe("deny");
    const after = await read(card.goalId);
    if (after.unchanged) throw new Error("Expected the updated goal");
    expect(after.snapshot.pendingApproval).toBeUndefined();
  });
});
