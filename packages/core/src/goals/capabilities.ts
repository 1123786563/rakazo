/**
 * Where goals may start: only in a Space opened for a trial, and only for the goal contract
 * version it names. Production has no such scope.
 */
export type GoalTrialScope =
  | { trial?: boolean | null; required?: number | null }
  | null
  | undefined;

/** The goal contract versions a process speaks, as the server reported it. */
export type GoalCapability = { supported?: readonly number[] | null } | null | undefined;

/**
 * Why a goal cannot start. Only starting asks: a goal that exists is read and stopped whatever
 * the answer was when it started.
 */
export type GoalStartRefusal = "not_trial" | "unconfigured" | "version_mismatch";

export type GoalStartDecision = { allowed: true } | { allowed: false; reason: GoalStartRefusal };

/**
 * Whether a goal may start in `scope`. Goal work is written by `producers` (the API that takes
 * the command) and taken by `consumers` (the API and Worker processes that run it); it starts
 * only when every one of them speaks the required contract version. During an upgrade an old
 * process still runs beside the new one, so a side nobody has reported closes as well.
 */
export function canStartGoal(
  scope: GoalTrialScope,
  producers: readonly GoalCapability[] | null | undefined,
  consumers: readonly GoalCapability[] | null | undefined,
): GoalStartDecision {
  if (scope?.trial !== true) return { allowed: false, reason: "not_trial" };
  const required = scope.required;
  const reported = [...(producers ?? []), ...(consumers ?? [])].map((side) => side?.supported);
  if (
    typeof required !== "number" ||
    !producers?.length ||
    (consumers?.length ?? 0) < 2 ||
    reported.some((supported) => !supported)
  )
    return { allowed: false, reason: "unconfigured" };
  // The versions every side has in common must include the required one.
  return reported.some((supported) => !supported?.includes(required))
    ? { allowed: false, reason: "version_mismatch" }
    : { allowed: true };
}

/** What the server verified for a Space. */
export type GoalCapabilityServer = {
  /**
   * The client's own switch, or one in an acceptance environment. It opens nothing: only what the
   * server verified counts.
   */
  readonly clientFlag?: boolean;
  /** The action intersection allows the free, read-only actions, as `decideGoalActions` answers. */
  readonly read?: boolean;
  /**
   * The server was asked to let the goal act outside the Space. It counts only beside approval
   * recovery.
   */
  readonly externalAllowed?: boolean;
};

/** What an organization decided for a goal. */
export type GoalCapabilityPolicies = {
  /** A budget is set aside for paid work. */
  readonly budget?: boolean;
  /** A question or takeover waiting on a person is recovered after a restart and can be answered. */
  readonly approvalRecovery?: boolean;
};

/** A goal's capabilities in the order they open. */
export type GoalCapabilityKind = "read" | "paid" | "wait" | "outbound";

/**
 * Why a capability stays closed. Stable, so callers can show and log it. A capability that stands
 * on a closed one carries that one's reason.
 */
export type GoalCapabilityReason =
  | "deployment_closed"
  | "read_not_authorized"
  | "budget_undecided"
  | "approval_recovery_missing"
  | "external_not_allowed";

export type GoalCapabilities = {
  /** What a goal may do now, in opening order. */
  readonly enabled: readonly GoalCapabilityKind[];
  /** Why each closed capability is closed. An enabled one has no entry. */
  readonly reasons: Partial<Record<GoalCapabilityKind, GoalCapabilityReason>>;
};

const KINDS = ["read", "paid", "wait", "outbound"] satisfies readonly GoalCapabilityKind[];

/**
 * What a goal may do in `deployment`, the answer of `canStartGoal` for its Space. Each capability
 * opens only on what the server verified (`server`) and the organization decided (`policies`), and
 * a closed one names what is missing. Paid work stands on reading; outside work stands on waiting
 * for a person. Reading stays open while later steps are missing, so a goal's old state can still
 * be read.
 */
export function resolveGoalCapabilities(
  server: GoalCapabilityServer | null | undefined,
  deployment: GoalStartDecision | null | undefined,
  policies: GoalCapabilityPolicies | null | undefined,
): GoalCapabilities {
  const enabled: GoalCapabilityKind[] = [];
  const reasons: GoalCapabilities["reasons"] = {};
  const decide = (kind: GoalCapabilityKind, open: boolean, reason: GoalCapabilityReason) => {
    if (open) enabled.push(kind);
    else reasons[kind] = reason;
  };
  if (!deployment?.allowed) {
    for (const kind of KINDS) decide(kind, false, "deployment_closed");
    return { enabled, reasons };
  }
  const read = server?.read === true;
  const wait = policies?.approvalRecovery === true;
  decide("read", read, "read_not_authorized");
  decide(
    "paid",
    read && policies?.budget === true,
    read ? "budget_undecided" : "read_not_authorized",
  );
  decide("wait", wait, "approval_recovery_missing");
  decide(
    "outbound",
    wait && server?.externalAllowed === true,
    wait ? "external_not_allowed" : "approval_recovery_missing",
  );
  return { enabled, reasons };
}
