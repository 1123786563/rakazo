import type {
  GoalRefreshAction,
  GoalRefreshEvent,
  GoalRefreshFlight,
  GoalRefreshScope,
  GoalRefreshTrigger,
} from "@rakazo/core";
import { refreshAfterSignal } from "@rakazo/core";
import { describe, expect, it } from "vitest";
import { refreshAfterSignal as implementation } from "./refresh.js";

const current: GoalRefreshScope = ["server", "current-login", "space"];
const previous: GoalRefreshScope = ["server", "previous-login", "space"];

const event = (kind: GoalRefreshTrigger, scope: GoalRefreshScope): GoalRefreshEvent => ({
  kind,
  scope,
});

describe("shared goal refresh policy behind @rakazo/core", () => {
  it("is the E14 policy itself, not a copy", () => {
    expect(refreshAfterSignal).toBe(implementation);
  });

  it("reads once when the current space receives a signal while idle", () => {
    const idle: GoalRefreshFlight = null;
    const action: GoalRefreshAction = refreshAfterSignal(current, event("signal", current), idle);
    expect(action).toBe("read");
    // The reply that ends that read starts no second read.
    const done: GoalRefreshEvent = { kind: "reply", scope: current };
    expect(refreshAfterSignal(current, done, { scope: current, dirty: false })).toBe("ignore");
  });

  it("does not read for a signal scoped to a previous login", () => {
    const stale = event("signal", previous);
    expect(refreshAfterSignal(current, stale, null)).toBe("ignore");
    // Nor remember it as a trailing read behind the current login's read.
    expect(refreshAfterSignal(current, stale, { scope: current, dirty: false })).toBe("ignore");
  });

  it("reads now rather than carry a previous login's pending re-read", () => {
    const pending: GoalRefreshFlight = { scope: previous, dirty: true };
    expect(refreshAfterSignal(current, event("signal", current), pending)).toBe("read");
  });
});
