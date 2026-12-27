import { createHash } from "node:crypto";
import { ClientError } from "@rakazo/core";
import type { Prisma } from "../database/client.js";
import { runAsSystemInTransaction } from "../database/row-security.js";
import { IsolationError } from "../database/scope.js";
import { IdempotencyConflictError, StaleRevisionError } from "./journal.js";
import type { GoalSession } from "./scope.js";
import { requireGoalScope } from "./scope.js";

type DeliveryReviewCommand = {
  readonly goalId: string;
  readonly actionId: string;
  readonly commandId: string;
  readonly expectedRevision: bigint;
} & (
  | { readonly resolution: "dismiss" }
  | { readonly resolution: "verify"; readonly evidenceRef: string }
);

type ReviewDecision = { readonly kind: "verified" | "uncertain"; readonly revision: bigint };
const reviewRule = "delivery_review_v1";

class InvalidDeliveryEvidenceError extends ClientError {
  constructor() {
    super(
      "BAD_REQUEST",
      "This receipt does not verify the original delivery.",
      "invalid_delivery_evidence",
    );
  }
}

function inputHash(command: DeliveryReviewCommand): string {
  return createHash("sha256")
    .update(
      JSON.stringify([
        reviewRule,
        command.goalId,
        command.actionId,
        command.expectedRevision.toString(),
        command.resolution,
        command.resolution === "verify" ? command.evidenceRef : null,
      ]),
    )
    .digest("hex");
}

export async function reviewDeliveryIn(
  tx: Prisma.TransactionClient,
  session: GoalSession,
  command: DeliveryReviewCommand,
): Promise<ReviewDecision> {
  await requireGoalScope(tx, session, command.goalId);
  return runAsSystemInTransaction(tx, "record a scoped delivery review", async () => {
    const [goal] = await tx.$queryRaw<Array<{ phase: string; revision: bigint }>>`
      SELECT "phase", "revision" FROM "goals" WHERE "id" = ${command.goalId} FOR UPDATE
    `;
    if (!goal) throw new IsolationError();
    const hash = inputHash(command);
    const recorded = await tx.goalJournal.findUnique({
      where: { goalId_commandKey: { goalId: command.goalId, commandKey: command.commandId } },
      select: { inputHash: true, revision: true, reason: true, ruleVersion: true },
    });
    if (recorded) {
      if (
        recorded.inputHash !== hash ||
        recorded.ruleVersion !== reviewRule ||
        (recorded.reason !== "verified" && recorded.reason !== "uncertain")
      )
        throw new IdempotencyConflictError();
      return { kind: recorded.reason, revision: recorded.revision };
    }
    if (goal.revision !== command.expectedRevision) throw new StaleRevisionError();

    const [action] = await tx.$queryRaw<
      Array<{
        state: string;
      }>
    >`
      SELECT "state" FROM "goal_actions"
      WHERE "goalId" = ${command.goalId} AND "actionId" = ${command.actionId}
      FOR UPDATE
    `;
    if (!action) throw new IsolationError();
    const kind = command.resolution === "verify" ? "verified" : "uncertain";
    if (command.resolution === "verify") {
      const [receipt] = await tx.$queryRaw<{ present: boolean }[]>`
        SELECT true AS present
        FROM goal_delivery_attempt_bindings b
        JOIN goal_outbox d ON d."goalId" = b."goalId" AND d."deliveryKey" = b."deliveryKey"
          AND d."recipientKey" = b."recipientKey" AND d.channel = b.channel
          AND d.generation = b.generation AND d."grantEpoch" = b."grantEpoch"
          AND d.attempt = b.attempt AND d."actionId" = b."actionId"
        JOIN goal_actions a ON a."goalId" = b."goalId" AND a."actionId" = b."actionId"
          AND a.attempt = b."actionAttempt" AND a."effectId" = b."effectId"
          AND a."grantEpoch" = b."grantEpoch"
        JOIN goals g ON g.id = b."goalId" AND g.generation = b.generation
          AND g."grantEpoch" = b."grantEpoch"
        WHERE b."goalId" = ${command.goalId} AND b."actionId" = ${command.actionId}
          AND b.channel = 'external' AND b."channelRowId" = ${command.evidenceRef}
          AND d.state = 'confirmed' AND d."receiptRef" = b."channelRowId"
        FOR SHARE OF d
      `;
      if (!receipt) throw new InvalidDeliveryEvidenceError();
      const verified = await tx.goalJournal.findFirst({
        where: {
          goalId: command.goalId,
          subjectRef: command.actionId,
          reason: "verified",
          ruleVersion: reviewRule,
        },
        orderBy: { revision: "asc" },
        select: { revision: true },
      });
      if (verified) return { kind, revision: verified.revision };
    } else if (action.state !== "uncertain") {
      throw new ClientError(
        "CONFLICT",
        "This delivery is no longer awaiting review.",
        "invalid_transition",
      );
    }

    const revision = goal.revision + 1n;
    await tx.goal.update({ where: { id: command.goalId }, data: { revision } });
    await tx.goalJournal.create({
      data: {
        goalId: command.goalId,
        commandKey: command.commandId,
        inputHash: hash,
        revision,
        actorKind: "member",
        disposition: goal.phase,
        subjectRef: command.actionId,
        reason: kind,
        ruleVersion: reviewRule,
      },
    });
    return { kind, revision };
  });
}
