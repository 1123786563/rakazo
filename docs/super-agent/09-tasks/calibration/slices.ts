import type {
  ChildResult,
  Delegation,
  Delivery,
  EffectResult,
  Outcome,
} from "../../06-contracts/types.ts";
import { revision } from "../../06-contracts/types.ts";
export function calendarGaps(dates: string[]) {
  const days = dates
    .map((key) => {
      if (!/^\d{4}-\d{2}-\d{2}$/.test(key)) throw new RangeError("date");
      const date = new Date(key + "T00:00:00Z");
      if (!Number.isFinite(date.valueOf()) || date.toISOString().slice(0, 10) !== key)
        throw new RangeError("date");
      return date.valueOf() / 86400000;
    })
    .sort((a, b) => a - b);
  return days.slice(1).map((d, i) => d - days[i]);
}
export function compareRevision(a: string, b: string) {
  const left = revision(a),
    right = revision(b);
  return left === right ? 0 : left < right ? -1 : 1;
}
export function checkChild(order: Delegation, result: ChildResult) {
  const keys = [
    "taskId",
    "key",
    "childRunId",
    "sourceDigest",
    "generation",
    "grantEpoch",
    "planRevision",
    "fence",
  ] as const;
  return keys.every((key) => order[key] === result[key]) ? "accept" : "quarantine";
}
export function classifyWrite(error: {
  status?: number;
  phase: "preflight" | "submitted" | "unknown";
}): EffectResult {
  if (error.phase !== "preflight") return { kind: "uncertain" };
  if (error.status === 429) return { kind: "failed", code: "rate_limit", retryable: true };
  return { kind: "failed", code: "not_sent", retryable: false };
}
export function offlineView(input: { activeScope: string; draftScope: string; draft: string }) {
  return {
    draft: input.activeScope === input.draftScope ? input.draft : "",
    canApprove: false,
    reconnectAction: "refresh",
  };
}
export function resultFields(input: {
  outcome: Outcome;
  delivery: Delivery;
  sources: string[];
  missing: string[];
}) {
  return {
    sources: input.sources,
    missing: input.missing,
    verified: input.outcome === "verified" && input.missing.length === 0,
    notification:
      input.delivery === "confirmed"
        ? "已送达"
        : input.delivery === "uncertain"
          ? "通知待核对"
          : "未确认送达",
  };
}
