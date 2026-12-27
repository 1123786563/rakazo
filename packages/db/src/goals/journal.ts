import { ClientError } from "@rakazo/core";
import type { Prisma } from "../database/client.js";
import { currentDbContext, runAsSystemInTransaction } from "../database/row-security.js";
import { IsolationError } from "../database/scope.js";
import { requireGoalScope } from "./scope.js";

/** A command's decision and the goal revision it lands on. */
export interface DecisionReceipt {
  phase: string;
  revision: bigint;
}

/** The decision as the caller gets it back: what this call wrote, or what an earlier call did. */
export interface RecordedDecision extends DecisionReceipt {
  /** `applied` when this call wrote it, `replayed` when the key had been recorded before. */
  code: "applied" | "replayed";
}

/** A command key sent again with another content. The first decision stays the recorded one. */
export class IdempotencyConflictError extends ClientError {
  constructor() {
    super(
      "CONFLICT",
      "This command was already recorded with a different content.",
      "idempotency_conflict",
    );
    this.name = "IdempotencyConflictError";
  }
}

/** A new command written against a version the goal has moved past. */
export class StaleRevisionError extends ClientError {
  constructor() {
    super("CONFLICT", "The goal changed since this command was written. Read it again.", "stale");
    this.name = "StaleRevisionError";
  }
}

/**
 * Records a goal command's decision in the caller's transaction, once per command key.
 *
 * Under a signed-in member's context the goal must be theirs, with the member instance and
 * the private chat it names, checked and locked as every goal writer does. That runs before
 * the receipt is looked up, so an old command does not give a former owner the receipts back.
 * A key recorded with the same input hash returns its first decision and changes nothing,
 * whatever version the goal has reached since. A key recorded with another hash is refused.
 * A new key must land on the revision after the goal's current one. The goal and its receipt
 * are written together, so a caller that rolls back leaves neither.
 *
 * The goal row stays locked until the caller's transaction ends, so call it where nothing
 * waits on an outside answer.
 */
export async function recordDecisionIn(
  tx: Prisma.TransactionClient,
  goalId: string,
  commandId: string,
  inputHash: string,
  receipt: DecisionReceipt,
): Promise<RecordedDecision> {
  const context = currentDbContext();
  const member = context?.kind === "tenant" ? context : undefined;
  if (member)
    await requireGoalScope(tx, { spaceId: member.spaceId, userId: member.userId }, goalId);
  // The request role may read a goal but not change it. The write runs as the system, on the
  // caller's own connection and transaction, after the scope check above.
  const write = <T>(fn: () => Promise<T>) =>
    member ? runAsSystemInTransaction(tx, "record a goal decision", fn) : fn();
  return write(async () => {
    const [goal] = await tx.$queryRaw<Array<{ revision: bigint }>>`
      SELECT "revision" FROM "goals" WHERE "id" = ${goalId} FOR UPDATE
    `;
    if (!goal) throw new IsolationError();
    const recorded = await tx.goalJournal.findUnique({
      where: { goalId_commandKey: { goalId, commandKey: commandId } },
      select: { revision: true, inputHash: true, disposition: true },
    });
    if (recorded) {
      if (recorded.inputHash !== inputHash) throw new IdempotencyConflictError();
      return { code: "replayed", phase: recorded.disposition, revision: recorded.revision };
    }
    if (receipt.revision !== goal.revision + 1n) throw new StaleRevisionError();
    await tx.goal.update({
      where: { id: goalId },
      data: { phase: receipt.phase, revision: receipt.revision },
    });
    await tx.goalJournal.create({
      data: {
        goalId,
        commandKey: commandId,
        revision: receipt.revision,
        inputHash,
        actorKind: member ? "member" : "system",
        disposition: receipt.phase,
      },
    });
    return { code: "applied", phase: receipt.phase, revision: receipt.revision };
  });
}
