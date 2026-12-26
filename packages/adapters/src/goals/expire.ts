import type { Prisma } from "@rakazo/db";
import { expireOrAnswerIn } from "../approvals/approval-expiry.js";

/** Resolves an exact goal card in its deadline job's transaction. */
export function expireGoalDecisionIn(
  tx: Prisma.TransactionClient,
  pending: Parameters<typeof expireOrAnswerIn>[1],
): ReturnType<typeof expireOrAnswerIn> {
  return expireOrAnswerIn(tx, pending, async () => {
    const [row] = await tx.$queryRaw<[{ now: Date }]>`SELECT clock_timestamp() AS "now"`;
    return row.now;
  });
}
