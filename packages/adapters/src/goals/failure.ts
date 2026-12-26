/**
 * Where failed work goes next, decided only by its structured code and what is known of
 * its external effect. `retry_now` hands it back to the current process once with the
 * durable backup advanced behind it; `retry_at` waits for the time a rate limit named;
 * `wait` holds it for a condition; `review` leaves it to a lookup or a person.
 */
export type RecoveryPolicy =
  | { kind: "retry_now"; backup: "advance_once" }
  | { kind: "retry_at"; at: Date; backup: "keep" }
  | { kind: "wait"; reason: "authorization" | "budget" | "rate_limit"; backup: "keep" }
  | { kind: "review"; backup: "keep" };

/**
 * Classify a failure from its code and the caller's evidence, never from a message.
 * Whether the effect may have happened is judged before any code: an effect that may be
 * already abroad is never resent, whatever the code says. Only `before_dispatch` proves
 * nothing was sent; every other state, and every code this build does not know, stays
 * with a person rather than starting work.
 */
export function classifyFailure(
  code: string,
  externalState: string,
  retryAt?: Date,
): RecoveryPolicy {
  if (externalState !== "before_dispatch") return { kind: "review", backup: "keep" };
  switch (code) {
    case "timeout":
      return { kind: "retry_now", backup: "advance_once" };
    case "rate_limited":
      if (!retryAt || Number.isNaN(retryAt.getTime())) {
        return { kind: "wait", reason: "rate_limit", backup: "keep" };
      }
      return { kind: "retry_at", at: retryAt, backup: "keep" };
    case "revoked":
      return { kind: "wait", reason: "authorization", backup: "keep" };
    case "over_budget":
      return { kind: "wait", reason: "budget", backup: "keep" };
    default:
      return { kind: "review", backup: "keep" };
  }
}
