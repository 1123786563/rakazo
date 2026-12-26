import { ClientError } from "@rakazo/core";
import type { Prisma } from "../database/client.js";
import { runAsSystemInTransaction } from "../database/row-security.js";
import { pendingAskIn } from "./message-blocks.js";

/** How many of a run's newest bot messages a card lookup scans. */
export const PENDING_ASK_SCAN = 50;

export async function findPendingAsk(
  tx: Prisma.TransactionClient,
  input: { threadId: string; runId: string },
) {
  const messages = await tx.message.findMany({
    where: {
      threadId: input.threadId,
      runId: input.runId,
      role: "bot",
    },
    orderBy: { seq: "desc" },
    take: PENDING_ASK_SCAN,
    select: { id: true, blocks: true },
  });
  for (const message of messages) {
    const pendingAsk = pendingAskIn(message);
    if (pendingAsk) return { messageId: message.id, pendingAsk: pendingAsk.ask };
  }
  return null;
}

/** A card a goal action waits on takes only its frozen decision (TASK-0108). It is read as the
 * system, so the refusal never depends on whether the answerer can still read the goal. */
export function goalCardIn(tx: Prisma.TransactionClient, messageId: string): Promise<boolean> {
  return runAsSystemInTransaction(tx, "refuse a legacy answer to a goal card", async () => {
    const [row] = await tx.$queryRaw<{ bypass: boolean; count: number }[]>`
      SELECT app_rls_bypass() AS bypass, (SELECT count(*)::int FROM goal_actions
        WHERE "waitMessageId" = ${messageId}) AS count`;
    // A missing system read would make a hidden goal card look like an ordinary question.
    if (row?.bypass === false) throw new Error("A legacy answer cannot check for a goal card.");
    return (row?.count ?? 0) > 0;
  });
}

export async function answerableAskIn(
  tx: Prisma.TransactionClient,
  message: Parameters<typeof pendingAskIn>[0],
) {
  const found = pendingAskIn(message);
  if (found && (await goalCardIn(tx, message.id))) {
    throw new ClientError("CONFLICT", "Use the goal approval card to answer.", "goal_card_answer");
  }
  return found;
}
