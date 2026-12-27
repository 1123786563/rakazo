import { createHash } from "node:crypto";
import type { JobPublisher } from "@rakazo/adapter-kit";
import { ClientError } from "@rakazo/core";
import type { PrismaClient } from "@rakazo/db";
import { IsolationError, runAsSystem } from "@rakazo/db";
import { prepareQuoteSnapshotKeys, storeQuoteSnapshotIn } from "@rakazo/db/goal-quote-snapshot";
import { inboundDeliveryClientNonce } from "../webhooks/inbound-delivery.js";
import { normalize } from "./envelope.js";
import { createPageIngest } from "./ingest.js";

export interface QuoteSubscription {
  readonly protocol: "synthetic-quote-v1";
  readonly currency: string;
  readonly minorDigits: number;
}

export function parseQuoteSnapshot(body: string, subscription: QuoteSubscription) {
  let value: unknown;
  try {
    value = JSON.parse(body);
  } catch {
    throw new ClientError("BAD_REQUEST", "Invalid quote snapshot.");
  }
  if (
    !value ||
    typeof value !== "object" ||
    Object.keys(value).length !== 4 ||
    !("protocol" in value) ||
    value.protocol !== subscription.protocol ||
    !("version" in value) ||
    typeof value.version !== "string" ||
    !/^[1-9][0-9]{0,18}$/.test(value.version) ||
    BigInt(value.version) > 2n ** 63n - 1n ||
    !("currency" in value) ||
    value.currency !== subscription.currency ||
    !("amountMinor" in value) ||
    typeof value.amountMinor !== "string" ||
    !/^(?:0|[1-9][0-9]{0,18})$/.test(value.amountMinor)
  )
    throw new ClientError("BAD_REQUEST", "Invalid quote snapshot.");

  const { minorDigits } = subscription;
  if (!Number.isInteger(minorDigits) || minorDigits < 0 || minorDigits > 6) {
    throw new TypeError("The quote subscription must specify exact minor units.");
  }
  const micros = BigInt(value.amountMinor) * 10n ** BigInt(6 - minorDigits);
  if (micros > 2n ** 63n - 1n)
    throw new ClientError("BAD_REQUEST", "Quote snapshot amount is out of range.");
  return {
    quoteMicros: micros.toString(),
    currency: subscription.currency,
    quoteVersion: value.version,
  };
}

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
  quoteSubscriptionFor?: (binding: {
    goalId: string;
    sourceId: string;
    epoch: bigint;
    bindingRef: string;
    spaceId: string;
    userId: string;
    botId: string;
    secretId: string;
    routineId: string;
  }) => QuoteSubscription | undefined,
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
      const binding = bindingRef
        ? { goalId, sourceId, epoch, bindingRef, spaceId, userId, botId, secretId, routineId }
        : undefined;
      const configured = binding && quoteSubscriptionFor?.(binding);
      const subscription = configured && { ...configured };
      const quote = subscription ? parseQuoteSnapshot(body, subscription) : undefined;
      const keys =
        quote &&
        (await runAsSystem("prepare verified quote snapshot keys", () =>
          prepareQuoteSnapshotKeys(prisma, spaceId, "write"),
        ));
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
            storeNewEventsIn:
              quote && bindingRef && keys
                ? async (tx, events) => {
                    const row = events.find((stored) => stored.eventKey === event.eventKey);
                    if (row)
                      await storeQuoteSnapshotIn(
                        keys,
                        tx,
                        {
                          goalId,
                          sourceId,
                          bindingRef,
                          epoch,
                          seq: row.seq,
                          eventKey: row.eventKey,
                          spaceId,
                          userId,
                          payloadHash: event.payloadHash,
                        },
                        quote,
                      );
                  }
                : undefined,
            async verifyIn(tx) {
              const current = await tx.$queryRaw<Array<{ id: string }>>`
            WITH locked AS MATERIALIZED (
            SELECT g."id",g."endsAt" FROM "goals" g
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
            FOR SHARE OF s,r,b,k,c
            ) SELECT id FROM locked WHERE "endsAt" IS NULL OR "endsAt" > (clock_timestamp() AT TIME ZONE 'UTC')`;
              if (!current.length) throw new IsolationError();
              if (subscription && binding) {
                const latest = quoteSubscriptionFor?.(binding);
                if (
                  latest?.protocol !== subscription.protocol ||
                  latest.currency !== subscription.currency ||
                  latest.minorDigits !== subscription.minorDigits
                )
                  throw new IsolationError();
              }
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
