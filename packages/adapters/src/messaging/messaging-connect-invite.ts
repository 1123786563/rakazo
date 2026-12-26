import type { AdapterContext, MessagingSurface } from "@rakazo/adapter-kit";
import type { PrismaClient } from "@rakazo/db";
import {
  accountDeactivated,
  crossSpaceCommunicationAllowed,
  isDatabaseUnavailable,
} from "@rakazo/db";
import { MessagingSendError } from "./chat-sdk-surface.js";

type ConnectInviteOutcome =
  | { kind: "sent"; handle: string; provider: string; transport?: string }
  | { kind: "failed" }
  | { kind: "held" };

/**
 * Delivers a connect invite while holding the connection row lock. Revoke's status update
 * blocks behind this lock, so it cannot commit (and delete the row) between the pending check
 * and the send. Only used for rare approval DMs.
 *
 * At most once: a provider error, or a failure once the provider call has started, settles the
 * row as failed, so it is never sent again and a YES or NO never answers a request that may not
 * have arrived. A lost invite is fine; reconnecting starts a fresh cycle. A database outage
 * before the provider call leaves the row to its backup job.
 */
export async function sendConnectInvite(
  deps: {
    prisma: Pick<PrismaClient, "$transaction">;
    messaging: Pick<MessagingSurface, "sendToThread">;
  },
  row: { id: string; body: string },
  threadId: string,
  provider: string,
  pair: { requesterBotId: string; targetBotId: string },
  context: AdapterContext,
): Promise<ConnectInviteOutcome> {
  let attempted = false;
  try {
    return await deps.prisma.$transaction(
      async (tx) => {
        const communicationAllowed = await crossSpaceCommunicationAllowed(
          tx,
          pair.requesterBotId,
          pair.targetBotId,
        );
        const locked = await tx.$queryRaw<Array<{ status: string }>>`
          SELECT status FROM agent_connections
          WHERE "requesterBotId" = ${pair.requesterBotId}
            AND "targetBotId" = ${pair.targetBotId}
          FOR UPDATE
        `;
        // An invite queued before its requester was deactivated is not sent for them.
        const requester = await tx.bot.findUnique({
          where: { id: pair.requesterBotId },
          select: { userId: true },
        });
        const requesterDeactivated = requester && (await accountDeactivated(tx, requester.userId));
        if (locked[0]?.status !== "pending" || !communicationAllowed || requesterDeactivated)
          return { kind: "failed" as const };
        const outbound = await tx.messagingOutbound.findUnique({
          where: { id: row.id },
          select: { id: true },
        });
        // Revoked between the claim and this lock.
        if (!outbound) return { kind: "failed" as const };
        attempted = true;
        const sent = await deps.messaging.sendToThread({ threadId, body: row.body }, context);
        return {
          kind: "sent" as const,
          handle: sent.handle,
          provider,
          ...(sent.transport ? { transport: sent.transport } : {}),
        };
      },
      { maxWait: 5_000, timeout: 20_000 },
    );
  } catch (error) {
    if (!attempted && isDatabaseUnavailable(error)) throw error;
    if (error instanceof MessagingSendError && error.paused) return { kind: "held" };
    return { kind: "failed" };
  }
}

export function connectInvitePair(
  idempotencyKey: string,
): { requesterBotId: string; targetBotId: string } | null {
  const match = /^connect:([^:]+):([^:]+)$/.exec(idempotencyKey);
  if (!match) return null;
  return { requesterBotId: match[1]!, targetBotId: match[2]! };
}
