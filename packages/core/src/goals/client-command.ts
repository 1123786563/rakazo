import type { GoalScope, GoalSnapshot, GoalSnapshotDecision } from "./revision.js";
import { chooseGoalSnapshot } from "./revision.js";

/** Who is acting: server, login and space. A pending command belongs to one account. */
export type ClientScope = readonly [server: string, login: string, space: string];

/** One confirmed user intent: the goal, the command id, the revision the user saw and the operation. */
export type ClientCommandIntent = {
  readonly goalId: string;
  readonly commandId: string;
  readonly expectedRevision: string;
  readonly op: string;
  readonly previewDigest?: string;
  readonly [field: string]: unknown;
};

/** Stored while the client waits for the first receipt of one sent command. */
export type PendingClientCommand = {
  readonly scope: ClientScope;
  readonly request: ClientCommandIntent;
};

export type ClientCommandPlan =
  | {
      readonly action: "send";
      readonly pending: PendingClientCommand;
      readonly request: ClientCommandIntent;
    }
  | {
      readonly action: "replay";
      readonly pending: PendingClientCommand;
      readonly request: ClientCommandIntent;
    }
  | { readonly action: "refresh"; readonly pending: null };

export type ClientReply =
  | { readonly kind: "receipt"; readonly commandId: string; readonly revision: string }
  | { readonly kind: "stale" };

export type ClientSettlement = {
  /** The marker to keep: cleared by the first receipt or by a stale answer. */
  readonly pending: PendingClientCommand | null;
  /** Whether the client must read the goal again before taking another intent. */
  readonly readBack: boolean;
  /** How the projection treats the revision this reply carries. */
  readonly decision: GoalSnapshotDecision | null;
};

function copy<T>(value: T): T {
  if (Array.isArray(value)) return value.map(copy) as T;
  if (value !== null && typeof value === "object")
    return Object.fromEntries(
      Object.entries(value as object).map(([key, item]) => [key, copy(item)]),
    ) as T;
  return value;
}

function deepFreeze<T>(value: T): T {
  if (value !== null && typeof value === "object") {
    Object.freeze(value);
    for (const item of Object.values(value as object)) deepFreeze(item);
  }
  return value;
}

/** Key-order independent text of an intent, so the same content always compares equal. */
function canonical(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonical).join(",")}]`;
  if (value !== null && typeof value === "object")
    return `{${Object.entries(value as object)
      .filter(([, item]) => item !== undefined)
      .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
      .map(([key, item]) => `${JSON.stringify(key)}:${canonical(item)}`)
      .join(",")}}`;
  return JSON.stringify(value) ?? "undefined";
}

function sameScope(a: ClientScope, b: ClientScope): boolean {
  return a.length === b.length && a[0] === b[0] && a[1] === b[1] && a[2] === b[2];
}

/**
 * Decides what the client does with one user intent. With no pending command it freezes the intent
 * and sends it. While a command is pending, only the identical intent in the same account replays
 * with the same command id; any other account or intent clears the marker and reads back first.
 */
export function prepareClientCommand(
  scope: ClientScope,
  intent: ClientCommandIntent,
  pending?: PendingClientCommand | null,
): ClientCommandPlan {
  if (!pending) {
    const request = deepFreeze(copy(intent));
    return {
      action: "send",
      pending: Object.freeze({ scope: deepFreeze(copy(scope)), request }),
      request,
    };
  }
  if (!sameScope(pending.scope, scope) || canonical(pending.request) !== canonical(intent))
    return { action: "refresh", pending: null };
  return { action: "replay", pending, request: pending.request };
}

/**
 * Applies the answer that arrived for the pending command. The first receipt clears the marker, a
 * stale answer clears it and asks for a read-back, and no reply replaces a newer projection.
 */
export function settleClientCommand(
  activeScope: GoalScope,
  pending: PendingClientCommand | null | undefined,
  reply: ClientReply,
  current: GoalSnapshot | null | undefined,
): ClientSettlement {
  if (reply.kind === "stale") return { pending: null, readBack: true, decision: null };
  if (!pending || pending.request.commandId !== reply.commandId)
    return { pending: pending ?? null, readBack: false, decision: "discard" };
  const incoming: GoalSnapshot = {
    scope: [...pending.scope, pending.request.goalId],
    revision: reply.revision,
  };
  return {
    pending: null,
    readBack: false,
    decision: chooseGoalSnapshot(activeScope, current, incoming),
  };
}
