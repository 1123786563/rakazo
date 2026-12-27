import { createHash, randomUUID } from "node:crypto";
import { goalActionRequestDigest } from "@rakazo/core/node/goal-action-key";
import type { PrismaClient } from "@rakazo/db";
import { asSystem, provisionMessagingIdentity, runAsSystem, stageDeliveryIn } from "@rakazo/db";

/** Publish an owner's result, stage its approved delivery, then close the original batch. */
export async function stageOwnerDelivery(
  prisma: PrismaClient,
  options: { generation?: bigint; expiresAt?: Date } = {},
) {
  const system = asSystem(prisma);
  const generation = options.generation ?? 7n;
  const goalId = randomUUID();
  const address = `goal-claim-${goalId}@example.test`;
  const chat = await runAsSystem("goal claim fixture", () =>
    provisionMessagingIdentity(prisma, { provider: "email", address }),
  );
  const membership = await system.spaceMember.findFirstOrThrow({
    where: { spaceId: chat.spaceId, userId: chat.userId },
  });
  const identity = await system.messagingIdentity.findFirstOrThrow({
    where: { botId: chat.botId, userId: chat.userId },
  });
  const thread = await system.thread.upsert({
    where: { memberBotId_memberUserId: { memberBotId: chat.botId, memberUserId: chat.userId } },
    create: {
      spaceId: chat.spaceId,
      userId: chat.userId,
      memberBotId: chat.botId,
      memberUserId: chat.userId,
    },
    update: {},
  });
  const destination = {
    id: identity.id,
    address,
    provider: identity.provider,
    installationId: identity.installationId,
  };
  const artifactRef = randomUUID();
  const version = "4";
  const attachment = `${artifactRef}@${version}`;
  const bindingRef = randomUUID();
  const request = {
    destination,
    recipientKey: identity.id,
    attachment,
    audience: "owner",
    inputs: [attachment],
    connectionBindings: [{ sourceId: "mail", bindingRef }],
  };
  const requestHash = goalActionRequestDigest(request);
  const effectId = randomUUID();
  const row = await system.$transaction(async (tx) => {
    await tx.goal.create({
      data: {
        id: goalId,
        spaceId: chat.spaceId,
        ownerId: chat.userId,
        membershipId: membership.id,
        botId: chat.botId,
        threadId: thread.id,
        creationKey: goalId,
        creationHash: "hash",
        instructionRef: "instruction",
        policyRef: "policy",
        generation,
        grantEpoch: 9n,
        revision: 4n,
      },
    });
    await tx.connection.create({
      data: {
        id: bindingRef,
        spaceId: chat.spaceId,
        userId: chat.userId,
        connectorId: "mail",
        provider: "imap",
        displayName: "Mail",
        status: "connected",
      },
    });
    await tx.goalSource.create({
      data: { goalId, sourceId: "mail", mode: "append", bindingRef },
    });
    const anchor = {
      spaceId: chat.spaceId,
      botId: chat.botId,
      userId: chat.userId,
      threadId: thread.id,
    };
    const task = await tx.task.create({
      data: { ...anchor, prompt: "Send result", status: "queued" },
    });
    const run = await tx.run.create({
      data: { ...anchor, taskId: task.id, status: "running", trigger: "goal" },
    });
    await tx.goalBatch.create({
      data: { goalId, batchId: "b1", runId: run.id, state: "open", generation },
    });
    await tx.externalEffect.create({
      data: {
        id: effectId,
        spaceId: chat.spaceId,
        runId: run.id,
        kind: "send",
        status: "approved",
        idempotencyKey: effectId,
        request,
      },
    });
    await tx.goalAction.create({
      data: {
        goalId,
        batchId: "b1",
        actionId: "a1",
        state: "approved",
        effectId,
        requestHash,
        grantEpoch: 9n,
        connectionVersion: 1n,
        attempt: 7n,
        expiresAt: options.expiresAt ?? new Date(Date.now() + 300_000),
      },
    });
    const body = "approved-body";
    const digest = createHash("sha256").update(body).digest("hex");
    await tx.artifact.create({
      data: {
        id: artifactRef,
        spaceId: chat.spaceId,
        botId: chat.botId,
        userId: chat.userId,
        memberUserId: chat.userId,
        runId: run.id,
        name: "result.txt",
        mimeType: "text/plain",
        size: Buffer.byteLength(body),
        hash: digest,
        storageKey: artifactRef,
      },
    });
    // A result counter starts at zero and advances one version per publication.
    for (let current = 1n; current <= BigInt(version); current++) {
      await tx.goal.update({ where: { id: goalId }, data: { resultVersion: current } });
    }
    await tx.goalCheckpoint.create({
      data: {
        goalId,
        batchId: "b1",
        generation,
        version: 1n,
        stepKey: `result@${version}`,
        progress: { artifactRef, digest },
      },
    });
    await tx.goal.update({ where: { id: goalId }, data: { checkpointVersion: 1n } });
    const [staged] = await stageDeliveryIn(
      tx,
      { goalId, artifactRef, version },
      { recipientKey: identity.id, channels: ["external"] },
      { actionId: "a1" },
    );
    if (!staged) throw new Error("Could not stage the test delivery");
    await tx.goalBatch.update({
      where: { goalId_batchId: { goalId, batchId: "b1" } },
      data: { state: "closed" },
    });
    return staged;
  });

  return {
    goalId,
    generation,
    identity,
    destination,
    artifactRef,
    version,
    request,
    requestHash,
    effectId,
    row,
    session: { userId: chat.userId, spaceId: chat.spaceId },
  };
}
