// Content-free goal change signal for subscribers that negotiated it. It carries no goal id, title
// or preview: receiving it only asks the client to re-read inside its current session's scope.

const GOAL_SIGNAL_MIN_VERSION = 1;

export type GoalSignal = { readonly type: "goals" };

/** What a client declares about itself when subscribing. Goals must be asked for explicitly. */
export type GoalSignalCapabilities = { readonly version: number; readonly goals?: boolean };

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function owns(object: Record<string, unknown>, key: string): boolean {
  return Object.hasOwn(object, key);
}

function hasNegotiatedGoals(capabilities: unknown): boolean {
  if (!isObject(capabilities) || !owns(capabilities, "version") || !owns(capabilities, "goals")) {
    return false;
  }
  const { version, goals } = capabilities;
  return (
    typeof version === "number" &&
    Number.isInteger(version) &&
    version >= GOAL_SIGNAL_MIN_VERSION &&
    goals === true
  );
}

function isGoalChange(change: unknown): change is Record<string, unknown> {
  return isObject(change) && owns(change, "type") && change.type === "goals";
}

// Frozen, so no consumer can turn a marker it hands on into a carrier of goal content.
const GOAL_SIGNAL: GoalSignal = Object.freeze({ type: "goals" });

/**
 * The `{type: "goals"}` marker for a subscriber that negotiated goals, or `null` to send nothing.
 * The marker is built from scratch so no field of the internal change can reach the wire.
 */
export function negotiateGoalSignal(capabilities: unknown, change: unknown): GoalSignal | null {
  if (!hasNegotiatedGoals(capabilities) || !isGoalChange(change)) return null;
  return GOAL_SIGNAL;
}
