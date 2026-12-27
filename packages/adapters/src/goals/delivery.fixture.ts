import { createHash, randomUUID } from "node:crypto";
import type { MessagingSurface } from "@rakazo/adapter-kit";
import { stableJsonValue } from "@rakazo/core/node/approval-effect-key";
import { goalActionRequestDigest } from "@rakazo/core/node/goal-action-key";
import type { PrismaClient } from "@rakazo/db";
import {
  asSystem,
  finalizeRun,
  MEASURED_COST_SOURCE,
  provisionMessagingIdentity,
  runAsSystem,
  runAsTenant,
  stageDeliveryIn,
} from "@rakazo/db";

/** Publish an owner's result, stage its approved delivery, then close the original batch. */
export async function stageOwnerDelivery(
  prisma: PrismaClient,
  options: {
    generation?: bigint;
    expiresAt?: Date;
    producerCallId?: string;
    automatic?: boolean;
  } = {},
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
  const version = options.automatic ? "1" : "4";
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
  const prepared = await system.$transaction(async (tx) => {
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
    const actionId = "a1";
    const previewDigest = `ap1:${requestHash}`;
    let waitMessageId: string | null = null;
    const { producerCallId } = options;
    if (producerCallId) {
      const { spaceId, botId, userId, threadId } = anchor;
      const runId = run.id;
      const { id: messageId } = await tx.message.create({
        data: {
          threadId,
          botId,
          runId,
          role: "bot",
          seq: 1,
          blocks: [
            {
              kind: "ask",
              text: "Send result?",
              status: "answered",
              answer: "allow",
              selectedIds: ["allow"],
              actions: [{ id: "allow", label: "Approve" }],
              approvalEffectId: effectId,
            },
          ],
        },
      });
      waitMessageId = messageId;
      const approval = {
        kind: "goal.answer.v1",
        goalId,
        runId,
        messageId,
        actionId,
        approvalVersion: "9",
        previewDigest,
        decision: "approve",
      };
      await tx.goalJournal.create({
        data: {
          goalId,
          commandKey: randomUUID(),
          revision: 2n,
          inputHash: createHash("sha256").update(stableJsonValue(approval)).digest("hex"),
          actorKind: "member",
          disposition: "ready",
          subjectRef: actionId,
          reason: "approve",
          ruleVersion: approval.approvalVersion,
        },
      });
      await tx.goalInbox.create({
        data: {
          goalId,
          batchId: "b1",
          seq: 1n,
          sourceId: "mail",
          epoch: 1n,
          generation,
          eventKey: "content",
          kind: "changed",
          payloadHash: requestHash,
          inputRef: attachment,
          state: "applied",
        },
      });
      await tx.goalCheckpoint.create({
        data: {
          goalId,
          batchId: "b1",
          version: 1n,
          generation,
          stepKey: `wait:${actionId}`,
          progress: {
            artifactRef: messageId,
            digest: previewDigest,
            inputs: request.inputs,
            inputRefs: [{ seq: "1", sourceId: "mail", epoch: "1", sourceVersion: null }],
            producerCallId,
          },
        },
      });
      await tx.goal.update({ where: { id: goalId }, data: { checkpointVersion: 1n } });
      const startsAt = new Date("2028-01-01");
      await tx.goalBudgetWindow.create({
        data: {
          goalId,
          startsAt,
          endsAt: new Date("2028-02-01"),
          currency: "USD",
          capMicros: 100n,
          spentMicros: 1n,
        },
      });
      await tx.goalReservation.create({
        data: {
          goalId,
          startsAt,
          callId: producerCallId,
          state: "settled",
          upperMicros: 10n,
          actualMicros: 1n,
          payerRef: "fixture",
          priceVersion: "1",
        },
      });
      await tx.usageRecord.create({
        data: {
          callId: producerCallId,
          runId,
          spaceId,
          botId,
          userId,
          provider: "fixture",
          model: "fixture",
          costSource: MEASURED_COST_SOURCE,
        },
      });
    }
    await tx.goalAction.create({
      data: {
        goalId,
        batchId: "b1",
        actionId,
        waitMessageId,
        intentRef: waitMessageId ? previewDigest : null,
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
    if (options.automatic) {
      const leaseOwner = "goal-result";
      const leaseFence = 1;
      await tx.goal.update({ where: { id: goalId }, data: { phase: "running" } });
      await tx.run.update({
        where: { id: run.id },
        data: { leaseOwner, leaseFence, leaseExpiresAt: new Date(Date.now() + 300_000) },
      });
      await tx.task.update({ where: { id: task.id }, data: { status: "running" } });
      const attempt = await tx.attempt.create({
        data: { runId: run.id, fence: leaseFence, status: "running" },
      });
      return {
        runId: run.id,
        taskId: task.id,
        attemptId: attempt.id,
        leaseOwner,
        leaseFence,
        file: {
          kind: "file" as const,
          artifactId: artifactRef,
          name: "result.txt",
          mimeType: "text/plain",
          size: Buffer.byteLength(body),
        },
      };
    }
    // A result counter starts at zero and advances one version per publication.
    for (let current = 1n; current <= BigInt(version); current++) {
      await tx.goal.update({ where: { id: goalId }, data: { resultVersion: current } });
    }
    await tx.goalCheckpoint.create({
      data: {
        goalId,
        batchId: "b1",
        generation,
        version: producerCallId ? 2n : 1n,
        stepKey: `result@${version}`,
        progress: { artifactRef, digest },
      },
    });
    await tx.goal.update({
      where: { id: goalId },
      data: { checkpointVersion: producerCallId ? 2n : 1n },
    });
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
    await tx.run.update({
      where: { id: run.id, status: "running" },
      data: { status: "completed" },
    });
    return { staged };
  });

  const session = { userId: chat.userId, spaceId: chat.spaceId };
  let row = prepared.staged;
  if (!row && prepared.file) {
    const { file, ...claim } = prepared;
    const completed = await runAsTenant(session, () =>
      finalizeRun(prisma, {
        ...claim,
        spaceId: chat.spaceId,
        botId: chat.botId,
        threadId: thread.id,
        outcome: "completed",
        blocks: [file],
        async onGoalClosedIn(_tx, closed) {
          row = closed.deliveries?.find((candidate) => candidate.channel === "external");
        },
      }),
    );
    if (!completed) throw new Error("Lost the result lease");
  }
  if (!row) throw new Error("Missing external delivery");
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
    session,
  };
}

/** Use the real outbound queue without opening a connection to a vendor. */
export function offlineGoalMessaging(
  sendToThread: MessagingSurface["sendToThread"],
  threadId: string,
): MessagingSurface {
  return {
    describe: () => ({
      id: "fixture",
      contractVersion: "1",
      adapterVersion: "0.1.0",
      capabilities: { providers: [] },
    }),
    platforms: () => [
      {
        provider: "email",
        capabilities: { direct: true, files: true, groups: false, receipt: null },
      },
    ],
    handleWebhook: () => null,
    onInbound: () => undefined,
    acknowledge: async () => {},
    openDirectThread: async () => threadId,
    sendToThread,
  };
}
