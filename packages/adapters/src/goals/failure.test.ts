import { describe, expect, it } from "vitest";
import type { RecoveryPolicy } from "./failure.js";
import { classifyFailure } from "./failure.js";

const at = new Date("2026-01-15T12:00:00Z");
const review: RecoveryPolicy = { kind: "review", backup: "keep" };

describe("classifyFailure", () => {
  it("hands a transient failure that provably changed nothing to the current process", () => {
    expect(classifyFailure("timeout", "before_dispatch")).toEqual({
      kind: "retry_now",
      backup: "advance_once",
    });
  });

  it("waits for the time a rate limit names instead of retrying now", () => {
    expect(classifyFailure("rate_limited", "before_dispatch", at)).toEqual({
      kind: "retry_at",
      at,
      backup: "keep",
    });
  });

  it("sends the same timeout to review once the effect is unknown", () => {
    expect(classifyFailure("timeout", "unknown_effect")).toEqual(review);
  });

  it("keeps revoked and over-budget work waiting, even when nothing was dispatched", () => {
    expect(classifyFailure("revoked", "before_dispatch")).toEqual({
      kind: "wait",
      reason: "authorization",
      backup: "keep",
    });
    expect(classifyFailure("over_budget", "before_dispatch")).toEqual({
      kind: "wait",
      reason: "budget",
      backup: "keep",
    });
  });

  it("never starts work for a code or a state it does not know", () => {
    expect(classifyFailure("region_closed", "before_dispatch")).toEqual(review);
    expect(classifyFailure("timeout", "accepted")).toEqual(review);
    // A message is text, not a code, even when it names one.
    expect(classifyFailure("timeout while reading the response", "before_dispatch")).toEqual(
      review,
    );
    expect(classifyFailure("Request timed out before dispatch", "before_dispatch")).toEqual(review);
  });

  it("takes only the exact dispatch state as proof that nothing was sent", () => {
    for (const state of [
      "BEFORE_DISPATCH",
      "before_dispatch ",
      "before_dispatch confirmed",
      "not sent",
      "unsent",
    ]) {
      expect(classifyFailure("timeout", state), state).toEqual(review);
    }
  });

  it("waits when a rate limit names no usable time", () => {
    const waiting: RecoveryPolicy = { kind: "wait", reason: "rate_limit", backup: "keep" };
    expect(classifyFailure("rate_limited", "before_dispatch")).toEqual(waiting);
    expect(classifyFailure("rate_limited", "before_dispatch", new Date("not a time"))).toEqual(
      waiting,
    );
  });

  it("judges what may have happened abroad before every code", () => {
    for (const code of ["timeout", "rate_limited", "revoked", "over_budget"]) {
      expect(classifyFailure(code, "unknown_effect", at), code).toEqual(review);
    }
  });
});
