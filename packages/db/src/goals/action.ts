import { ClientError } from "@rakazo/core";
import { goalActionRequestDigest } from "@rakazo/core/node/goal-action-key";
import type { Prisma } from "../database/client.js";
import { JsonObject } from "../database/json-column.js";
import { currentDbContext, runAsSystemInTransaction } from "../database/row-security.js";
import { IsolationError } from "../database/scope.js";
import { withUtcDatesIn } from "../database/utc.js";
import { requireGoalScope } from "./scope.js";

/** The send of one business action of a goal, frozen before anything leaves the process. */
export interface GoalActionIntent {
  readonly goalId: string;
  /** The batch whose run performs the action; the effect is a record of that same run. */
  readonly batchId: string;
  /** The stable number of the business action, the same on every attempt. */
  readonly actionId: string;
  /** `goalActionRequestDigest` of the exact request the effect sends. */
  readonly requestHash: string;
  /** The policy version the action was authorized under, kept as the goal's grant epoch. */
  readonly policyVersion: bigint;
  readonly connectionVersion: bigint;
  /** The last moment the action may be claimed. It is kept from the first write. */
  readonly expiresAt: Date;
  /** Controlled reference to the frozen request and its proof. */
  readonly intentRef?: string | null;
}

/** The recorded external effect the action is the send of. */
export interface GoalActionEffect {
  readonly effectId: string;
}

/** An action number, an effect or a frozen request that does not match what is recorded. */
export class GoalActionConflictError extends ClientError {
  constructor() {
    super(
      "CONFLICT",
      "This action was already recorded with a different content or effect.",
      "idempotency_conflict",
    );
    this.name = "GoalActionConflictError";
  }
}

/** An intent that cannot name an action: an empty number, a blank reference or no deadline. */
export class GoalActionInvalidError extends ClientError {
  constructor() {
    super(
      "BAD_REQUEST",
      "An action needs a number, a readable reference when it has one, and a real deadline.",
    );
    this.name = "GoalActionInvalidError";
  }
}

/** An action that arrives after the moment it was allowed to be claimed until. */
export class GoalActionExpiredError extends ClientError {
  constructor() {
    super("CONFLICT", "The action's deadline has passed, so it cannot be staged.", "expired");
    this.name = "GoalActionExpiredError";
  }
}

type RecordedAction = {
  batchId: string;
  effectId: string | null;
  requestHash: string;
  intentRef: string | null;
  grantEpoch: bigint;
  connectionVersion: bigint;
  expiresAt: Date;
};

type SentEffect = { request: unknown };

/** Whether a text that must name something, when it is there at all, says nothing. */
const isBlank = (value: string | null | undefined) =>
  value !== null && value !== undefined && value.trim() === "";

/** Whether `intent` and `effect` are not what `recorded` was written with. */
function differsFromFirst(
  recorded: RecordedAction,
  intent: GoalActionIntent,
  effect: GoalActionEffect,
): boolean {
  return (
    recorded.batchId !== intent.batchId ||
    recorded.requestHash !== intent.requestHash ||
    recorded.grantEpoch !== intent.policyVersion ||
    recorded.connectionVersion !== intent.connectionVersion ||
    recorded.expiresAt.getTime() !== intent.expiresAt.getTime() ||
    recorded.intentRef !== (intent.intentRef ?? null) ||
    (recorded.effectId !== null && recorded.effectId !== effect.effectId)
  );
}

/** Whether the request the effect sends is the request object the intent froze. */
function sendsFrozenRequest(effect: SentEffect, intent: GoalActionIntent): boolean {
  const request = JsonObject.safeParse(effect.request);
  return request.success && goalActionRequestDigest(request.data) === intent.requestHash;
}

/**
 * The effect, with the request it sends, locked together with the batch it must be a record
 * of. Both locks hold until the caller's transaction ends, so what was checked here is still
 * true when the action is written. An effect of another goal's run, a batch without a run or a
 * number nothing carries is not this goal's to name: it is not found for it.
 */
async function lockEffectOfBatchRun(
  tx: Prisma.TransactionClient,
  intent: GoalActionIntent,
  effectId: string,
): Promise<SentEffect> {
  const [batch] = await tx.$queryRaw<Array<{ runId: string | null }>>`
    SELECT "runId" FROM "goal_batches"
    WHERE "goalId" = ${intent.goalId} AND "batchId" = ${intent.batchId}
    FOR SHARE
  `;
  const [effect] = await tx.$queryRaw<Array<{ runId: string; request: unknown }>>`
    SELECT "runId", "request" FROM "external_effects" WHERE "id" = ${effectId} FOR SHARE
  `;
  if (effect && batch?.runId === effect.runId) return effect;
  throw new IsolationError();
}

/**
 * Records the send of a goal's action in the caller's transaction, once per action number, and
 * hands back that number.
 *
 * The action goes in as approved: it was authorized before this call, nothing waits on a card, and
 * a card that waits is bound by the transaction that shows it. It names its effect, the digest of
 * the request that effect sends, the policy and connection versions it was authorized under and
 * its deadline, and all of that stays as it was first written. A later attempt with the same
 * content and the same effect finds the first record and changes nothing; one with anything else
 * is refused. The effect must be a record of the batch's own run, it must send the frozen
 * request, and it belongs to one action.
 *
 * Under a signed-in member's context the goal must be theirs, checked and locked as every goal
 * writer does, before the action is looked up. The write runs as the system on the caller's own
 * connection and transaction. Nothing is published here: a caller that rolls back leaves no
 * action, so a success signal belongs after its commit.
 *
 * The goal stays locked until the caller's transaction ends, and a first write also holds the
 * batch and the effect, so what was checked is still true when the row goes in. A later attempt
 * only reads back: it takes the goal's lock and reads what was recorded. Call it where nothing
 * waits on an outside answer.
 */
export async function stageGoalActionIn(
  tx: Prisma.TransactionClient,
  intent: GoalActionIntent,
  effect: GoalActionEffect,
): Promise<string> {
  const context = currentDbContext();
  const member = context?.kind === "tenant" ? context : undefined;
  // Checked before any row is touched, and whatever the caller may see: it is the intent itself
  // that is unusable, and the database would only refuse it as a bare constraint error.
  if (
    isBlank(intent.actionId) ||
    isBlank(intent.intentRef) ||
    Number.isNaN(intent.expiresAt.getTime())
  )
    throw new GoalActionInvalidError();
  if (member)
    await requireGoalScope(tx, { spaceId: member.spaceId, userId: member.userId }, intent.goalId);
  const write = <T>(fn: () => Promise<T>) =>
    member ? runAsSystemInTransaction(tx, "stage a goal action", fn) : fn();
  return write(async () => {
    // Writers of a goal's actions take its row first, so two attempts on one number meet in order.
    const [goal] = await tx.$queryRaw<Array<{ id: string }>>`
      SELECT "id" FROM "goals" WHERE "id" = ${intent.goalId} FOR UPDATE
    `;
    if (!goal) throw new IsolationError();
    const recorded = await tx.goalAction.findUnique({
      where: { goalId_actionId: { goalId: intent.goalId, actionId: intent.actionId } },
      select: {
        batchId: true,
        effectId: true,
        requestHash: true,
        intentRef: true,
        grantEpoch: true,
        connectionVersion: true,
        expiresAt: true,
      },
    });
    if (recorded) {
      if (differsFromFirst(recorded, intent, effect)) throw new GoalActionConflictError();
      // The effect it still names must still send the frozen request. An action whose effect
      // is gone is read back as it is; another is named by a later step.
      if (recorded.effectId === effect.effectId) {
        const [sent] = await tx.$queryRaw<Array<SentEffect>>`
          SELECT "request" FROM "external_effects" WHERE "id" = ${effect.effectId}
        `;
        if (sent && !sendsFrozenRequest(sent, intent)) throw new GoalActionConflictError();
      }
      return intent.actionId;
    }
    const sent = await lockEffectOfBatchRun(tx, intent, effect.effectId);
    // The deadline is judged on the clock read once the goal, the batch and the effect are held:
    // the wait for any of them may itself have used up the time left.
    const [clock] = await tx.$queryRaw<Array<{ now: Date }>>`
      SELECT clock_timestamp() AT TIME ZONE 'UTC' AS "now"
    `;
    if (!clock) throw new Error("the database returned no clock");
    if (intent.expiresAt.getTime() <= clock.now.getTime()) throw new GoalActionExpiredError();
    if (!sendsFrozenRequest(sent, intent)) throw new GoalActionConflictError();
    const bound = await tx.goalAction.findFirst({
      where: { effectId: effect.effectId },
      select: { actionId: true },
    });
    if (bound) throw new GoalActionConflictError();
    await withUtcDatesIn(tx, () =>
      tx.goalAction.create({
        data: {
          goalId: intent.goalId,
          actionId: intent.actionId,
          batchId: intent.batchId,
          effectId: effect.effectId,
          requestHash: intent.requestHash,
          intentRef: intent.intentRef ?? null,
          grantEpoch: intent.policyVersion,
          connectionVersion: intent.connectionVersion,
          expiresAt: intent.expiresAt,
          state: "approved",
        },
      }),
    );
    return intent.actionId;
  });
}
