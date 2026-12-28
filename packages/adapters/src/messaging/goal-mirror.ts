import { deliveryKey } from "@rakazo/core";
import type { MessagingDeliveryDeps } from "./messaging-outbound-queue.js";

export async function hasCommittedGoalDelivery(
  { prisma, messaging }: Pick<MessagingDeliveryDeps, "prisma" | "messaging">,
  runId: string,
): Promise<boolean> {
  const platforms = (await messaging.resolvePlatforms?.()) ?? messaging.platforms();
  const providers = platforms
    .filter(({ capabilities }) => capabilities.direct || capabilities.groups)
    .map(({ provider }) => provider);
  if (!providers.length) return false;
  const rows = await prisma.$queryRaw<
    Array<{ goalId: string; version: string; recipientKey: string; deliveryKey: string }>
  >`
      SELECT b."goalId", g."resultVersion"::text AS version, o."recipientKey", o."deliveryKey"
      FROM goal_batches b
      JOIN runs r ON r.id = b."runId" AND r.trigger = 'goal' AND r.status = 'completed'
      JOIN goals g ON g.id = b."goalId" AND g.generation = b.generation
        AND g."ownerId" = r."userId" AND g."spaceId" = r."spaceId"
        AND g."botId" = r."botId" AND g."threadId" = r."threadId"
      JOIN goal_actions a ON a."goalId" = b."goalId" AND a."batchId" = b."batchId"
        AND a."grantEpoch" = g."grantEpoch"
      JOIN external_effects e ON e.id = a."effectId" AND e."runId" = r.id AND e.kind = 'send'
      JOIN goal_outbox o ON o."goalId" = g.id AND o."actionId" = a."actionId"
        AND o.generation = b.generation AND o."grantEpoch" = g."grantEpoch"
        AND o.channel = 'external' AND o.state NOT IN ('failed', 'cancelled')
        AND o."recipientKey" = e.request->>'recipientKey'
      JOIN messaging_identities i ON i.id = o."recipientKey" AND i."spaceId" = g."spaceId"
        AND i."userId" = g."ownerId" AND i."botId" = g."botId"
        AND i.provider = ANY(${providers}::text[])
      JOIN goal_checkpoints c ON c."goalId" = g.id AND c."batchId" = b."batchId"
        AND c.generation = b.generation AND c."schemaVersion" = 1
        AND c."stepKey" = 'result@' || g."resultVersion"::text
        AND c.progress->>'artifactRef' = o."bodyRef"
      JOIN artifacts f ON f.id = o."bodyRef" AND f."runId" = r.id AND f.hash = c.progress->>'digest'
      WHERE b."runId" = ${runId} AND b.state = 'closed' AND g."resultVersion" > 0
        AND e.request->'inputs' = jsonb_build_array(o."bodyRef" || '@' || g."resultVersion"::text)
    `;
  return rows.some(
    (row) => row.deliveryKey === deliveryKey(row.goalId, row.version, row.recipientKey, "external"),
  );
}
