import { createHash } from "node:crypto";
import { ClientError } from "@rakazo/core";
import type { Prisma } from "../database/client.js";
import { currentDbContext, runAsSystemInTransaction } from "../database/row-security.js";
import { IsolationError } from "../database/scope.js";
import { cancelOpenGoalRunIn } from "../runs/cancel-runs.js";
import type { DecisionReceipt, RecordedDecision } from "./journal.js";
import { recordDecisionIn, StaleRevisionError } from "./journal.js";
import type { GoalSession } from "./scope.js";
import { requireGoalScope } from "./scope.js";

/**
 * A control command as a request sends it: the goal it names, its command key, the version it
 * read and the one thing it asks. It carries nothing about what may be pending and no way to ask
 * for a check to be skipped: the database decides that under the goal's lock.
 */
export interface ControlGoalCommand {
  readonly goalId: string;
  readonly commandId: string;
  readonly expectedRevision: bigint;
  readonly op: "pause" | "resume" | "stop";
}

/**
 * The phases a pause may leave. Every phase that is not the end can be paused, except one that
 * is already paused: a pause there asks for what the goal already is. Any other phase refuses
 * with `invalid_transition`.
 */
const PAUSABLE_PHASES: ReadonlySet<string> = new Set([
  "idle",
  "ready",
  "running",
  "waiting_input",
  "waiting_resource",
  "budget",
  "review",
]);

/** A control command the goal's phase does not allow, such as a pause once it has stopped. */
export class InvalidTransitionError extends ClientError {
  constructor(phase: string, op: string) {
    super("CONFLICT", `The goal is ${phase} and cannot ${op}.`, "invalid_transition");
    this.name = "InvalidTransitionError";
  }
}

/** What a control command gives back: its receipt, and what its caller owes after it commits. */
export interface ControlResult {
  /** The decision this call wrote, or the first decision recorded under its command key. */
  readonly receipt: RecordedDecision;
  /**
   * The one wake a resume hands back when it found nothing of unknown outcome: the goal and the
   * generation the resume gave it. The caller wakes that generation after its transaction
   * commits; nothing here starts work while the transaction is open.
   */
  readonly wake?: { readonly goalId: string; readonly generation: bigint };
  /**
   * Why an applied resume left the goal in `review` instead of waking it: an action of the goal
   * may already have taken effect, so no new work starts until someone checks it.
   */
  readonly review?: "uncertain_effect";
}

// The digest a control command's key is bound to: its goal, its operation and the version it read.
function inputHashOf(command: ControlGoalCommand): string {
  return createHash("sha256")
    .update(JSON.stringify([command.goalId, command.op, command.expectedRevision.toString()]))
    .digest("hex");
}

/**
 * Ends the work a stop leaves behind: actions waiting for an answer or approved but not yet sent
 * are invalidated, armed timers are cancelled, and deliveries not yet dispatched are cancelled.
 * Actions and deliveries being sent, of unknown outcome or settled, fired timers and every
 * completed row stay as they were for reconciliation. Nothing is deleted and no ledger is touched.
 */
export async function endUnstartedWorkIn(
  tx: Prisma.TransactionClient,
  goalId: string,
): Promise<void> {
  await tx.$executeRaw`
    UPDATE "goal_actions" SET "state" = 'invalidated'
    WHERE "goalId" = ${goalId} AND "state" IN ('pending', 'approved')`;
  await tx.$executeRaw`
    UPDATE "goal_timers" SET "state" = 'cancelled'
    WHERE "goalId" = ${goalId} AND "state" = 'armed'`;
  await tx.$executeRaw`
    UPDATE "goal_outbox" SET "state" = 'cancelled'
    WHERE "goalId" = ${goalId} AND "state" IN ('pending', 'deferred')`;
}

/**
 * Pauses, resumes or stops a goal in the caller's transaction: the receipt says what the command
 * wrote, and a resume that found nothing unknown hands back the one wake its caller consumes
 * after the transaction commits. The goal's row is locked before anything is read, so every
 * check sees the goal as it is when the command gets to act.
 *
 * A pause moves a goal that is neither paused nor stopped to `paused`. A resume moves a paused
 * goal to `idle` and hands back a wake naming the new generation; when one of the goal's actions
 * is still being sent or its outcome is unknown, the resume stops the goal in `review` instead,
 * names that reason and hands back no wake. A stop moves a goal that has not stopped to
 * `stopped` from any phase: with the raise it invalidates unanswered or approved-but-unsent
 * actions, cancels armed timers and cancels deliveries not yet dispatched, while actions and
 * deliveries being sent, of unknown outcome or settled, fired timers and every completed row
 * stay as they were. A stopped goal refuses a pause, resume or stop with `invalid_transition`,
 * and a goal that is not paused refuses a resume the same way. Each applied command raises the
 * generation and grant epoch by one, so work and approvals that entered under the old generation
 * no longer match; the wake names the generation the resume raised. Only a resume hands back a
 * wake or a review reason; a pause or a stop hands back its receipt alone.
 *
 * The command's receipt is recorded once per command key. A key recorded before returns its
 * first receipt and changes nothing, whatever the goal has reached since, and neither a replay
 * nor a refusal hands back a wake. A key recorded with another content is refused. A new key
 * must name the goal's current revision: one written against a version the goal has left or has
 * not reached is stale, and a goal that cannot take the command where it is refuses with
 * invalid_transition.
 *
 * Under a signed-in member's context the goal must be theirs, with the member instance, the bot
 * and the private chat it names as they are now, checked and locked as every goal writer does.
 * The goal row stays locked until the caller's transaction ends, so call it where nothing waits
 * on an outside answer, and act on `wake` only after the transaction commits.
 */
export async function controlGoalIn(
  tx: Prisma.TransactionClient,
  scope: GoalSession,
  command: ControlGoalCommand,
): Promise<ControlResult> {
  // An operation this function does not know is malformed input, never taken for another one.
  if (command.op !== "pause" && command.op !== "resume" && command.op !== "stop")
    throw new TypeError("A control command is a pause, a resume or a stop.");
  const underTenant = currentDbContext()?.kind === "tenant";
  if (underTenant) await requireGoalScope(tx, scope, command.goalId);
  // The request role may read a goal but not change it. The lock and the writes run as the
  // system, on the caller's own connection and transaction, after the scope check above.
  const write = <T>(fn: () => Promise<T>) =>
    underTenant ? runAsSystemInTransaction(tx, "apply a goal control command", fn) : fn();

  const [goal] = await write(
    () => tx.$queryRaw<Array<{ phase: string; revision: bigint; generation: bigint }>>`
    SELECT "phase", "revision", "generation" FROM "goals" WHERE "id" = ${command.goalId} FOR UPDATE
  `,
  );
  if (!goal) throw new IsolationError();
  const recorded = await tx.goalJournal.findUnique({
    where: { goalId_commandKey: { goalId: command.goalId, commandKey: command.commandId } },
    select: { commandKey: true },
  });
  let receipt: DecisionReceipt = { phase: goal.phase, revision: goal.revision };
  let review: ControlResult["review"];
  if (!recorded) {
    if (command.expectedRevision !== goal.revision) throw new StaleRevisionError();
    if (command.op === "stop") {
      if (goal.phase === "stopped") throw new InvalidTransitionError(goal.phase, command.op);
      receipt = { phase: "stopped", revision: command.expectedRevision + 1n };
    } else if (command.op === "pause") {
      if (!PAUSABLE_PHASES.has(goal.phase))
        throw new InvalidTransitionError(goal.phase, command.op);
      receipt = { phase: "paused", revision: command.expectedRevision + 1n };
    } else {
      if (goal.phase !== "paused") throw new InvalidTransitionError(goal.phase, command.op);
      // Both independent outbound attempts and actions may still take effect.
      const [unsettled] = await write(
        () => tx.$queryRaw<Array<{ pending: number }>>`
        SELECT 1 AS pending FROM goal_actions
        WHERE "goalId" = ${command.goalId} AND state IN ('sending', 'uncertain')
        UNION ALL
        SELECT 1 FROM goal_outbox
        WHERE "goalId" = ${command.goalId} AND channel='external' AND state IN ('sending','uncertain')
        LIMIT 1
      `,
      );
      if (unsettled) review = "uncertain_effect";
      receipt = {
        phase: unsettled ? "review" : "idle",
        revision: command.expectedRevision + 1n,
      };
    }
  }
  const decision = await recordDecisionIn(
    tx,
    command.goalId,
    command.commandId,
    inputHashOf(command),
    receipt,
  );
  if (decision.code !== "applied") return { receipt: decision };
  const raise = () =>
    tx.goal.update({
      where: { id: command.goalId },
      data: { generation: { increment: 1n }, grantEpoch: { increment: 1n } },
    });
  await write(raise);
  await write(() => cancelOpenGoalRunIn(tx, command.goalId));
  if (command.op === "stop") {
    await write(() => endUnstartedWorkIn(tx, command.goalId));
    return { receipt: decision };
  }
  if (command.op === "pause") return { receipt: decision };
  if (review) return { receipt: decision, review };
  return {
    receipt: decision,
    wake: { goalId: command.goalId, generation: goal.generation + 1n },
  };
}
