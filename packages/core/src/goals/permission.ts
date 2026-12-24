/** What is authorized right now. A capability has to sit in every set to pass. */
export type GoalActionScope = {
  /** Actions the owner delegated to the goal. */
  readonly goal: readonly string[];
  /** Actions the current member may take. */
  readonly member: readonly string[];
  /** Actions the current connection can perform. Empty once it is revoked or disconnected. */
  readonly connection: readonly string[];
  /** Actions the tool in use may perform. */
  readonly tool: readonly string[];
};

/**
 * Rules that no capability set carries. Preferences are left out on purpose: skipping approvals
 * and the auto-review model are preferences, and neither can relax a refusal, a capability set or
 * a confirmation.
 */
export type GoalActionPolicy = {
  /** Actions a person confirms each time. An earlier approval does not stand in for it. */
  readonly confirm?: readonly string[];
  /** Actions refused outright. Nothing lifts a refusal. */
  readonly deny?: readonly string[];
  /**
   * Actions a person approved before, each entry naming that one action. An approval only says why
   * an allowed action may run. It never widens the scope.
   */
  readonly approved?: readonly string[];
};

/** `approval` is the `ask` of resolveActionApproval: a person answers before the action runs. */
export type GoalActionDecision = "allow" | "approval" | "deny";

/** Why a decision came out. Stable, so callers can switch on it and log it. */
export type GoalActionReason =
  | "allowed"
  | "approved"
  | "confirmation_required"
  | "explicit_deny"
  | "unknown_capability"
  | "not_delegated"
  | "member_not_authorized"
  | "connection_revoked"
  | "connection_not_authorized"
  | "tool_not_allowed"
  | "empty_batch";

export type GoalActionResult = {
  readonly decision: GoalActionDecision;
  readonly reason: GoalActionReason;
};

/**
 * Decide whether a delegated goal may run one action now: refused, waiting for a person, or free
 * to run. Refusals come first, then confirmation, then what runs on its own, so no later step can
 * carry an action an earlier one refused:
 *
 * 1. An explicit deny wins over everything.
 * 2. A capability that no set names is unknown and is refused.
 * 3. The capability has to be in all four sets of the scope. An empty set refuses.
 * 4. A capability in confirm waits for a person, whatever else allows it.
 *
 * An allow is not a dispatch permit. It says nothing about the frozen request, the goal's
 * authorization generation or the deadline, which the caller checks again under its lock.
 *
 * For scenario fields `{ goal, member, connection, tool, confirm, request }`, call
 * `decideGoalAction({ goal, member, connection, tool }, request, { confirm })`.
 */
export function decideGoalAction(
  scope: GoalActionScope,
  capability: string,
  policy: GoalActionPolicy,
): GoalActionResult {
  const granted = (actions: readonly string[]) => actions.includes(capability);
  if (policy.deny?.includes(capability)) return { decision: "deny", reason: "explicit_deny" };
  const named =
    granted(scope.goal) ||
    granted(scope.member) ||
    granted(scope.connection) ||
    granted(scope.tool) ||
    policy.confirm?.includes(capability) === true;
  if (!named) return { decision: "deny", reason: "unknown_capability" };
  if (!granted(scope.goal)) return { decision: "deny", reason: "not_delegated" };
  if (!granted(scope.member)) return { decision: "deny", reason: "member_not_authorized" };
  if (scope.connection.length === 0) return { decision: "deny", reason: "connection_revoked" };
  if (!granted(scope.connection)) return { decision: "deny", reason: "connection_not_authorized" };
  if (!granted(scope.tool)) return { decision: "deny", reason: "tool_not_allowed" };
  if (policy.confirm?.includes(capability))
    return { decision: "approval", reason: "confirmation_required" };
  return {
    decision: "allow",
    reason: policy.approved?.includes(capability) ? "approved" : "allowed",
  };
}

/**
 * Decide actions that run as one call. The strictest result decides, so an allowed action never
 * carries the rest, and a call that requests nothing is refused.
 */
export function decideGoalActions(
  scope: GoalActionScope,
  capabilities: readonly string[],
  policy: GoalActionPolicy,
): GoalActionResult {
  const parts = capabilities.map((capability) => decideGoalAction(scope, capability, policy));
  const refused = parts.find((part) => part.decision === "deny");
  if (refused) return refused;
  const pending = parts.find((part) => part.decision === "approval");
  if (pending) return pending;
  if (parts.length === 0) return { decision: "deny", reason: "empty_batch" };
  return {
    decision: "allow",
    reason: parts.every((part) => part.reason === "approved") ? "approved" : "allowed",
  };
}
