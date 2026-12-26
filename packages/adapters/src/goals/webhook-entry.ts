import { createHash } from "node:crypto";
import type { JobPublisher } from "@rakazo/adapter-kit";
import { ClientError } from "@rakazo/core";
import type { PrismaClient } from "@rakazo/db";
import { IsolationError, runAsSystem } from "@rakazo/db";
import { inboundDeliveryClientNonce } from "../webhooks/inbound-delivery.js";
import { normalize } from "./envelope.js";
import { createPageIngest } from "./ingest.js";

interface VerifiedDelivery {
  spaceId: string;
  userId: string;
  botId: string;
  secretId: string;
  routineIds: readonly string[];
  eventId: string | undefined;
  body: string;
}

/** Receives a delivery after the protocol handler authenticated its bot and matched the routines. */
export function createGoalWebhookReceiver(
  prisma: PrismaClient,
  jobs: Pick<JobPublisher, "enqueue" | "enqueueIn" | "cancelIn">,
) {
  const pages = createPageIngest(prisma, jobs, {
    stage: "attempt",
    timeoutSeconds: 300,
    marginSeconds: 30,
  });
  return {
    async receive(delivery: VerifiedDelivery): Promise<{ receipt: string } | null> {
      const { spaceId, userId, botId, secretId, routineIds, eventId, body } = delivery;
      const targets = await runAsSystem("find a matched webhook subscription", () =>
        prisma.goalSource.findMany({
          where: { routineId: { in: [...routineIds] } },
          select: { goalId: true, sourceId: true, routineId: true, epoch: true, bindingRef: true },
          take: 2,
        }),
      );
      const [bound] = targets;
      if (!bound) return null;
      if (targets.length !== 1 || !bound.routineId) throw new IsolationError();
      if (!eventId)
        throw new ClientError("BAD_REQUEST", "A webhook delivery needs a stable event id.");
      const { goalId, sourceId, routineId, epoch, bindingRef } = bound;
      const event = normalize(
        { goalId, sourceId, epoch: String(epoch), mode: "append", verified: true },
        { id: inboundDeliveryClientNonce("webhook", botId, eventId), body },
      );
      // A source id may be shared across spaces. A webhook names one subscription only.
      const result = await runAsSystem("receive a verified goal webhook", () =>
        pages.ingest(
          {
            sourceId,
            events: [event],
          },
          {
            goalId,
            epoch: String(epoch),
            async verifyIn(tx) {
              const current = await tx.$queryRaw<Array<{ id: string }>>`
            SELECT g."id" FROM "goals" g
            JOIN "goal_sources" s ON s."goalId"=g."id"
            JOIN "routines" r ON r."id"=s."routineId" AND r."spaceId"=g."spaceId"
              AND r."botId"=g."botId" AND r."userId"=g."ownerId"
            JOIN "bots" b ON b."id"=g."botId" AND b."spaceId"=g."spaceId"
              AND b."userId"=g."ownerId"
            JOIN "secrets" k ON k."id"=b."webhookSecretId" AND k."kind"='webhook'
              AND k."spaceId"=g."spaceId" AND k."userId"=g."ownerId"
            JOIN "connections" c ON c."id"=s."bindingRef" AND c."spaceId"=g."spaceId"
              AND (c."userId" IS NULL OR c."userId"=g."ownerId")
            WHERE g."id"=${goalId} AND g."spaceId"=${spaceId} AND g."ownerId"=${userId}
              AND g."botId"=${botId} AND g."phase" NOT IN ('paused','stopped')
              AND b."archivedAt" IS NULL AND k."id"=${secretId}
              AND r."id"=${routineId} AND r."webhookEnabled" AND r."active"
              AND (r."memberUserId" IS NULL OR r."memberUserId"=g."ownerId")
              AND s."sourceId"=${sourceId} AND s."epoch"=${epoch} AND s."enabled"
              AND s."mode"='append' AND s."bindingRef"=${bindingRef} AND c."status"='connected'
            FOR SHARE OF s,r,b,k,c`;
              if (!current.length) throw new IsolationError();
            },
          },
        ),
      );
      const stored = result.receipt.targets[0]?.events[0];
      if (!stored) throw new IsolationError();
      // The sender cannot learn the internal goal, sequence number or binding generation.
      const receipt = createHash("sha256")
        .update(
          JSON.stringify([goalId, sourceId, String(epoch), stored.eventKey, String(stored.seq)]),
        )
        .digest("base64url");
      return { receipt };
    },
  };
}
