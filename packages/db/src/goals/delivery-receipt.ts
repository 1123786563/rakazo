import type { Prisma } from "../database/client.js";
import { currentDbContext } from "../database/row-security.js";
import { IsolationError } from "../database/scope.js";
import type { prepareDeliveryDestinationKeys } from "./delivery-attempt-binding.js";
import {
  matchesDeliveryDestinationIn,
  readDeliveryAttemptBindingIn,
} from "./delivery-attempt-binding.js";

interface VerifiedDeliveryReceipt {
  readonly destination: {
    readonly id: string;
    readonly provider: string;
    readonly address: string;
    readonly installationId: string | null;
    /** The original channel thread for a group or team send. */
    readonly threadId?: string;
  };
  readonly providerHandle: string;
  readonly status: "accepted" | "confirmed";
}

/** Merge evidence from the verified channel path into its bound delivery. */
export async function recordDeliveryReceiptIn(
  tx: Prisma.TransactionClient,
  channelRowId: string,
  proof: VerifiedDeliveryReceipt,
  keys: Awaited<ReturnType<typeof prepareDeliveryDestinationKeys>>,
): Promise<"applied" | "unchanged" | "refused"> {
  if (currentDbContext()?.kind !== "system") throw new IsolationError();
  const { destination, providerHandle, status } = proof;
  if (
    ![
      channelRowId,
      destination.id,
      destination.address,
      destination.provider,
      providerHandle,
    ].every((value) => typeof value === "string" && value.trim() !== "") ||
    (status !== "accepted" && status !== "confirmed")
  )
    return "refused";

  const binding = await readDeliveryAttemptBindingIn(tx, channelRowId);
  if (
    binding?.channel !== "external" ||
    binding.recipientKey !== destination.id ||
    binding.actionId === null ||
    binding.actionAttempt === null ||
    binding.effectId === null
  )
    return "refused";

  const { goalId, deliveryKey, recipientKey, channel, generation, grantEpoch, attempt, actionId } =
    binding;
  const [goal] = await tx.$queryRaw<{ id: string }[]>`
    SELECT id FROM goals WHERE id = ${goalId}
      AND generation = ${generation} AND "grantEpoch" = ${grantEpoch}
      AND "spaceId" = ${keys.spaceId}
    FOR UPDATE
  `;
  if (!goal || !(await matchesDeliveryDestinationIn(tx, keys, binding, destination)))
    return "refused";

  const [action] = await tx.$queryRaw<{ actionId: string }[]>`
    SELECT "actionId" FROM goal_actions
    WHERE "goalId" = ${goalId} AND "actionId" = ${actionId}
      AND attempt = ${binding.actionAttempt} AND "effectId" = ${binding.effectId}
      AND "grantEpoch" = ${grantEpoch}
      AND state IN ('approved', 'sending', 'uncertain', 'confirmed')
    FOR UPDATE
  `;
  if (!action) return "refused";

  const [delivery] = await tx.$queryRaw<{ state: string; receiptRef: string | null }[]>`
    SELECT d.state, d."receiptRef" FROM goal_outbox d
    JOIN goals g ON g.id = d."goalId"
    JOIN space_members m ON m.id = g."membershipId" AND m."spaceId" = g."spaceId"
      AND m."userId" = g."ownerId"
    JOIN messaging_identities i ON i.id = d."recipientKey" AND i."spaceId" = g."spaceId"
      AND i."userId" = g."ownerId" AND i."botId" = g."botId"
    JOIN messaging_outbound o ON o.id = ${channelRowId}
    WHERE d."goalId" = ${goalId} AND d."deliveryKey" = ${deliveryKey}
      AND d."recipientKey" = ${recipientKey} AND d.channel = ${channel}
      AND d.generation = ${generation} AND d."grantEpoch" = ${grantEpoch}
      AND d.attempt = ${attempt} AND d."actionId" = ${actionId}
      AND d.state IN ('sending', 'uncertain', 'accepted', 'confirmed')
      AND i.provider = ${destination.provider} AND i.address = ${destination.address}
      AND i."installationId" IS NOT DISTINCT FROM ${destination.installationId}::text
      AND o."idempotencyKey" = ${`goal-delivery:${deliveryKey}`}
      AND ((o.kind = 'dm' AND o."identityId" = i.id AND o."threadId" IS NULL
            AND ${destination.threadId ?? null}::text IS NULL)
        OR (o.kind IN ('group', 'team') AND o."identityId" IS NULL
            AND o."threadId" = ${destination.threadId ?? null}::text))
      AND o.status = 'sent' AND o.provider = ${destination.provider}
      AND o."providerHandle" = ${providerHandle}
      AND ((${status} = 'accepted' AND o."deliveryStatus" IN ('accepted', 'sent', 'delivered', 'read'))
        OR (o."deliveryStatus" IN ('delivered', 'read') AND o."deliveredAt" IS NOT NULL))
    FOR UPDATE OF d FOR SHARE OF m, i, o
  `;
  if (!delivery || (delivery.receiptRef !== null && delivery.receiptRef !== channelRowId))
    return "refused";
  if (delivery.state === "confirmed" || delivery.state === status) return "unchanged";

  await tx.goalOutbox.update({
    where: {
      goalId_deliveryKey_recipientKey_channel: { goalId, deliveryKey, recipientKey, channel },
    },
    data: { state: status, receiptRef: channelRowId, leaseUntil: null },
  });
  return "applied";
}
