import { ClientError, deliveryKey } from "@rakazo/core";
import type { Prisma } from "../database/client.js";
import { runAsSystemInTransaction } from "../database/row-security.js";
import type { prepareDeliveryDestinationKeys } from "./delivery-attempt-binding.js";
import { recordDeliveryReceiptIn } from "./delivery-receipt.js";
import { deliveryPayloadHash, deliveryWorkId } from "./outbox.js";
import type { GoalSession } from "./scope.js";
import { requireGoalScope } from "./scope.js";
import { publishGoalChangeIn } from "./signal.js";

/** Only the channel's persisted receipt can advance an uncertain delivery. Never send again. */
export async function checkGoalDeliveryIn<T = never>(
  tx: Prisma.TransactionClient,
  session: GoalSession,
  input: { goalId: string; actionId: string; expectedRevision: string },
  keys: Awaited<ReturnType<typeof prepareDeliveryDestinationKeys>>,
  onUnresolvedIn?: (workId: string, generation: string) => Promise<T>,
): Promise<"confirmed" | "accepted" | "uncertain" | T> {
  const { goalId, actionId, expectedRevision } = input;
  const scope = await requireGoalScope(tx, session, goalId);
  return runAsSystemInTransaction(tx, "check a goal owner's current delivery receipt", async () => {
    const [goal] = await tx.$queryRaw<
      { revision: bigint; resultVersion: bigint; generation: bigint; grantEpoch: bigint }[]
    >`
      SELECT revision,"resultVersion",generation,"grantEpoch" FROM goals
      WHERE id=${goalId} AND "spaceId"=${session.spaceId} AND "ownerId"=${session.userId}
        AND "membershipId"=${scope.memberId} FOR UPDATE`;
    if (!goal || String(goal.revision) !== expectedRevision || !goal.resultVersion)
      throw new ClientError("CONFLICT", "Refresh this goal before checking delivery.");
    const version = String(goal.resultVersion);
    const rows = await tx.goalOutbox.findMany({
      where: {
        goalId,
        actionId,
        channel: "external",
        generation: goal.generation,
        grantEpoch: goal.grantEpoch,
      },
    });
    const row = rows.find(
      (r) =>
        r.deliveryKey === deliveryKey(goalId, version, r.recipientKey, "external") &&
        r.bodyRef &&
        r.payloadHash === deliveryPayloadHash(r.bodyRef, version),
    );
    if (!row || !["uncertain", "confirmed", "accepted"].includes(row.state))
      throw new ClientError("CONFLICT", "This delivery is no longer available for review.");
    const [proof] = await tx.$queryRaw<
      Array<{
        id: string;
        provider: string;
        address: string;
        installationId: string | null;
        threadId: string | null;
        channelRowId: string;
        providerHandle: string;
        deliveryStatus: string;
      }>
    >`
      SELECT i.id,i.provider,i.address,i."installationId",o."threadId",b."channelRowId",o."providerHandle",o."deliveryStatus"
      FROM goal_delivery_attempt_bindings b JOIN messaging_outbound o ON o.id=b."channelRowId"
      JOIN messaging_identities i ON i.id=b."recipientKey"
      WHERE b."goalId"=${goalId} AND b."deliveryKey"=${row.deliveryKey} AND b.channel='external'
        AND b."recipientKey"=${row.recipientKey} AND b."actionId"=${actionId} AND b.attempt=${row.attempt}
        AND b.generation=${goal.generation} AND b."grantEpoch"=${goal.grantEpoch}
        AND i."spaceId"=${session.spaceId} AND i."userId"=${session.userId} AND i."botId"=${scope.botId}
        AND o."providerHandle" IS NOT NULL AND o.status='sent'`;
    if (!proof) {
      // The caller may prepare or apply a receipt here, under the same owner and revision locks.
      if (onUnresolvedIn && row.state === "uncertain")
        return onUnresolvedIn(deliveryWorkId(goalId, row.deliveryKey), String(row.generation));
      return "uncertain" as const;
    }
    const {
      id,
      provider,
      address,
      installationId,
      threadId,
      providerHandle,
      channelRowId,
      deliveryStatus,
    } = proof;
    const status =
      deliveryStatus === "delivered" || deliveryStatus === "read" ? "confirmed" : "accepted";
    const result = await recordDeliveryReceiptIn(
      tx,
      channelRowId,
      {
        destination: { id, provider, address, installationId, ...(threadId ? { threadId } : {}) },
        providerHandle,
        status,
      },
      keys,
    );
    if (result === "refused") return "uncertain" as const;
    if (result === "applied" && status === "confirmed")
      await publishGoalChangeIn(tx, { spaceId: session.spaceId, memberId: scope.memberId });
    return row.state === "confirmed" ? ("confirmed" as const) : status;
  });
}
