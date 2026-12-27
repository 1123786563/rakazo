import type { JobPublisher } from "@rakazo/adapter-kit";
import { messagingSendJob } from "@rakazo/adapter-kit";
import type { Prisma } from "@rakazo/db";
import type { OutboundLane } from "./messaging-delivery-status.js";
import { laneWhere, lockLane } from "./messaging-delivery-status.js";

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
