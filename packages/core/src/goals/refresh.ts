// Refresh policy for bounded goal reads. Every explicit cause (first read, negotiated signal,
// reconnect, focus, foreground) reads through the same identity gate, and nothing reads on a timer.

/** The identity a bounded goal read runs for: the first three parts of `GoalScope`. */
export type GoalRefreshScope = readonly [server: string, login: string, space: string];

/** Every distinct cause that may ask for fresh goal data. */
export type GoalRefreshTrigger = "initial" | "signal" | "reconnect" | "focus" | "foreground";

/** What happened: a trigger, or the reply that ends the read in flight. Timers are not events. */
export type GoalRefreshEvent =
  | { readonly kind: GoalRefreshTrigger; readonly scope: GoalRefreshScope }
  | { readonly kind: "reply"; readonly scope: GoalRefreshScope };

/** The read one login has in flight, saved with its dirty bit until a reply ends it. */
export type GoalRefreshFlight = {
  readonly scope: GoalRefreshScope;
  readonly dirty: boolean;
} | null;

/** What the caller does now: read, remember one trailing read, or nothing. */
export type GoalRefreshAction = "read" | "markDirty" | "ignore";

const TRIGGERS: ReadonlySet<string> = new Set<GoalRefreshTrigger>([
  "initial",
  "signal",
  "reconnect",
  "focus",
  "foreground",
]);

function isScope(value: unknown): value is GoalRefreshScope {
  return (
    Array.isArray(value) &&
    value.length === 3 &&
    value.every((part) => typeof part === "string" && part.length > 0)
  );
}

function sameScope(a: GoalRefreshScope, b: GoalRefreshScope): boolean {
  return a[0] === b[0] && a[1] === b[1] && a[2] === b[2];
}

function flightFor(
  value: unknown,
  active: GoalRefreshScope,
): { readonly scope: GoalRefreshScope; readonly dirty: boolean } | null {
  if (typeof value !== "object" || value === null) return null;
  const { scope, dirty } = value as { scope?: unknown; dirty?: unknown };
  if (typeof dirty !== "boolean" || !isScope(scope) || !sameScope(scope, active)) return null;
  return { scope, dirty };
}

/**
 * Chooses what bounded goal reads do after an event for `active`: start a read, remember one
 * trailing read while the login's own read is in flight, or ignore the event. A read replaces and
 * abandons any flight of another login, whose late reply is then ignored. An event from another
 * server, login or space never reads and never reaches the active cache; a reply ends only a read
 * the active login has in flight, so a previous login's pending re-read is dropped too. Unknown
 * kinds, including timer ticks and polls, do nothing.
 */
export function refreshAfterSignal(
  active: GoalRefreshScope,
  event: GoalRefreshEvent,
  inFlight: GoalRefreshFlight,
): GoalRefreshAction {
  if (!isScope(active) || typeof event !== "object" || event === null) return "ignore";
  const { kind, scope } = event as { kind?: unknown; scope?: unknown };
  if (typeof kind !== "string" || !isScope(scope) || !sameScope(scope, active)) return "ignore";
  const flight = flightFor(inFlight, active);
  if (kind === "reply") return flight?.dirty ? "read" : "ignore";
  if (!TRIGGERS.has(kind)) return "ignore";
  if (flight === null) return "read";
  return flight.dirty ? "ignore" : "markDirty";
}
