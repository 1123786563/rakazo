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
    !consumers?.length ||
    reported.some((supported) => !supported)
  )
    return { allowed: false, reason: "unconfigured" };
  // The versions every side has in common must include the required one.
  return reported.some((supported) => !supported?.includes(required))
    ? { allowed: false, reason: "version_mismatch" }
    : { allowed: true };
}
