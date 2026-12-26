import { createHash } from "node:crypto";
import { ClientError } from "@rakazo/core";
import type { Prisma } from "../database/client.js";
import { currentDbContext, runAsSystemInTransaction } from "../database/row-security.js";
import { IsolationError } from "../database/scope.js";
import type { RecordedDecision } from "./journal.js";
import { recordDecisionIn, StaleRevisionError } from "./journal.js";
import type { GoalSession } from "./scope.js";
import { requireGoalScope } from "./scope.js";

/** A pause as a request sends it: the goal it names, its command key and the version it read. */
export interface PauseGoalCommand {
  readonly goalId: string;
  readonly commandId: string;
  readonly expectedRevision: bigint;
  readonly op: "pause";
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

// The digest a control command's key is bound to: its goal, its operation and the version it read.
function inputHashOf(pause: PauseGoalCommand): string {
  return createHash("sha256")
    .update(JSON.stringify([pause.goalId, pause.op, pause.expectedRevision.toString()]))
    .digest("hex");
}

/**
 * Pauses a goal in the caller's transaction: the phase becomes paused at the next revision and
 * the generation and grant epoch rise by one, so work and approvals that entered under the old
 * generation no longer match. The command's receipt is recorded once per command key.
 *
 * A key recorded before returns its first receipt and changes nothing, whatever the goal has
 * reached since; a key recorded with another content is refused. A new key must name the goal's
 * current revision: one written against a version the goal has left or has not reached is stale,
 * and a goal that cannot be paused where it is refuses with invalid_transition.
 *
 * Under a signed-in member's context the goal must be theirs, with the member instance and the
 * private chat it names, checked and locked as every goal writer does. The goal row stays locked
 * until the caller's transaction ends, so call it where nothing waits on an outside answer.
 */
export async function controlGoalIn(
  tx: Prisma.TransactionClient,
  scope: GoalSession,
  pause: PauseGoalCommand,
): Promise<RecordedDecision> {
  const underTenant = currentDbContext()?.kind === "tenant";
  if (underTenant) await requireGoalScope(tx, scope, pause.goalId);
  const goal = await tx.goal.findUnique({
    where: { id: pause.goalId },
    select: { phase: true, revision: true },
  });
  if (!goal) throw new IsolationError();
  const recorded = await tx.goalJournal.findUnique({
    where: { goalId_commandKey: { goalId: pause.goalId, commandKey: pause.commandId } },
    select: { commandKey: true },
  });
  if (!recorded) {
    if (pause.expectedRevision !== goal.revision) throw new StaleRevisionError();
    if (!PAUSABLE_PHASES.has(goal.phase)) throw new InvalidTransitionError(goal.phase, pause.op);
  }
  const decision = await recordDecisionIn(tx, pause.goalId, pause.commandId, inputHashOf(pause), {
    phase: "paused",
    revision: pause.expectedRevision + 1n,
  });
  if (decision.code === "applied") {
    const raise = () =>
      tx.goal.update({
        where: { id: pause.goalId },
        data: { generation: { increment: 1n }, grantEpoch: { increment: 1n } },
      });
    await (underTenant
      ? runAsSystemInTransaction(tx, "raise a paused goal's generation", raise)
      : raise());
  }
  return decision;
}
