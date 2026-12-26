import type { StepState } from "../06-contracts/types.ts";

type Evidence = "none" | "verified" | "confirmed_failure";
export interface StepFacts {
  current: StepState;
  requested: StepState;
  active: boolean;
  sameVersion: boolean;
  ownsFence: boolean;
  permission: boolean;
  allInputs: boolean;
  mayHaveWritten: boolean;
  cancelled: boolean;
  wakeAuthorized: boolean;
  evidence: Evidence;
}

export function transition(f: StepFacts): StepState | null {
  const next = f.requested;
  if (f.current === "uncertain") {
    // Reconciliation updates the original receipt only. It cannot revive an old graph.
    if (!f.sameVersion) return null;
    if (next === "succeeded" && f.evidence === "verified") return next;
    if (next === "failed" && f.evidence === "confirmed_failure") return next;
    return null;
  }
  if (!f.sameVersion || !f.active) return null;
  if (["succeeded", "failed", "cancelled"].includes(f.current)) return null;
  if (f.current === "running" && !f.ownsFence) return null;
  if (f.current === "running" && f.mayHaveWritten && f.evidence === "none") {
    return next === "uncertain" ? next : null;
  }
  if (f.cancelled) return next === "cancelled" ? next : null;
  if (!f.permission) return null;
  switch (f.current) {
    case "blocked":
      return next === "ready" && f.allInputs ? next : null;
    case "ready":
      return next === "running" && f.ownsFence && f.allInputs ? next : null;
    case "waiting":
      return next === "ready" && f.wakeAuthorized && f.allInputs ? next : null;
    case "running":
      if (next === "waiting" && !f.mayHaveWritten) return next;
      if (next === "succeeded" && f.evidence === "verified") return next;
      if (next === "failed" && f.evidence === "confirmed_failure") return next;
      return null;
    default:
      return null;
  }
}
