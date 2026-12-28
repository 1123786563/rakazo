import type { JobPublisher } from "@rakazo/adapter-kit";
import { messagingSendJob, messagingSendJobKey } from "@rakazo/adapter-kit";
import type { Prisma } from "@rakazo/db";
import type { OutboundLane } from "./messaging-delivery-status.js";
import { laneWhere, lockLane } from "./messaging-delivery-status.js";

export const GOAL_DELIVERY_KEY_PREFIX = "goal-delivery:";

/** Statuses of a message waiting for a send. */
export const WAITING = ["pending", "retry"];

/**
 * The send order every sender agrees on: rows carry explicit per-part createdAt values, and id
 * breaks the ties that remain so two senders never order one conversation's rows differently.
 */
export const SEND_ORDER: Prisma.MessagingOutboundOrderByWithRelationInput[] = [
  { createdAt: "asc" },
  { id: "asc" },
];

// Either the original send job or goal recovery can reach the restored row first.
// The old snapshot cannot show whether it went out. Retain it for receipt lookup.
export async function sealRestoredHandoffsIn(
  tx: Prisma.TransactionClient,
  jobs: Pick<JobPublisher, "cancelIn">,
  scope: { spaceId: string; lane: OutboundLane } | { id: string; updatedAt: Date; status: string },
) {
  const rows = await tx.messagingOutbound.updateManyAndReturn({
    where: {
      idempotencyKey: { startsWith: GOAL_DELIVERY_KEY_PREFIX },
      status: { in: WAITING },
      claimedAt: null,
      providerHandle: null,
      AND:
        "lane" in scope
          ? {
              ...laneWhere(scope.lane),
              goalDeliveryAttempt: { delivery: { goal: { spaceId: scope.spaceId } } },
            }
          : { id: scope.id, updatedAt: scope.updatedAt, status: scope.status },
    },
    data: { status: "sent" },
    select: { id: true, updatedAt: true },
  });
  for (const row of rows) await jobs.cancelIn(tx, messagingSendJobKey(row.id));
  return rows;
}

export type OutboundRow = Omit<Prisma.MessagingOutboundCreateManyInput, "createdAt">;

export type LaneRow = {
  id: string;
  idempotencyKey: string;
  kind: string;
  identityId: string | null;
  threadId: string | null;
  body: string;
  status: string;
  providerHandle: string | null;
  sourceMessageId: string | null;
  createdAt: Date;
  updatedAt: Date;
};

export const LANE_ROW = {
  id: true,
  idempotencyKey: true,
  kind: true,
  identityId: true,
  threadId: true,
  body: true,
  status: true,
  providerHandle: true,
  sourceMessageId: true,
  createdAt: true,
  updatedAt: true,
} as const;

export async function recordOutboundIn(
  tx: Prisma.TransactionClient,
  lane: OutboundLane,
  rows: OutboundRow[],
  options: { replace?: boolean },
  jobs: Pick<JobPublisher, "enqueueIn">,
  backupDelayMs: number,
): Promise<string[]> {
  if (rows.length === 0) return [];
  const now = await lockLane(tx, lane);
  if (options.replace) {
    await tx.messagingOutbound.deleteMany({
      where: { idempotencyKey: { in: rows.map((row) => row.idempotencyKey) } },
    });
  }
  const latest = await tx.messagingOutbound.aggregate({
    _max: { createdAt: true },
    where: laneWhere(lane),
  });
  const base = Math.max(now.getTime(), (latest._max.createdAt?.getTime() ?? 0) + 1);
  const created = await tx.messagingOutbound.createManyAndReturn({
    data: rows.map((row, index) => ({ ...row, createdAt: new Date(base + index) })),
    skipDuplicates: true,
    select: { id: true },
  });
  const backupAt = new Date(Date.now() + backupDelayMs);
  for (const { id } of created) {
    await jobs.enqueueIn(tx, messagingSendJob(id, backupAt));
  }
  return created.map(({ id }) => id);
}

export function laneOf(row: {
  identityId: string | null;
  threadId: string | null;
}): OutboundLane | null {
  if (row.identityId) return { identityId: row.identityId };
  if (row.threadId) return { identityId: null, threadId: row.threadId };
  return null;
}
