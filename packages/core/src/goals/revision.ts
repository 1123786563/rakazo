export type GoalScope = readonly [server: string, login: string, space: string, goal: string];

export type GoalSnapshotDecision = "accept" | "discard" | "clear";

/** What `chooseGoalSnapshot` compares; callers keep the snapshot's own payload and string revision. */
export interface GoalSnapshot {
  readonly scope: GoalScope;
  readonly revision: string;
}

const MAX_REVISION = 9223372036854775807n;

function parseRevision(value: string): bigint | null {
  if (typeof value !== "string" || !/^[1-9][0-9]{0,18}$/.test(value)) return null;
  const revision = BigInt(value);
  return revision <= MAX_REVISION ? revision : null;
}

function sameScope(a: GoalScope, b: GoalScope): boolean {
  return a.length === b.length && a[0] === b[0] && a[1] === b[1] && a[2] === b[2] && a[3] === b[3];
}

export function chooseGoalSnapshot(
  activeScope: GoalScope,
  current: GoalSnapshot | null | undefined,
  incoming: GoalSnapshot,
): GoalSnapshotDecision {
  const currentInScope = current != null && sameScope(current.scope, activeScope);
  const incomingInScope = sameScope(incoming.scope, activeScope);
  const incomingRevision = incomingInScope ? parseRevision(incoming.revision) : null;

  if (current != null && !currentInScope) {
    return incomingRevision === null ? "clear" : "accept";
  }
  if (incomingRevision === null) return "discard";
  if (!currentInScope || current == null) return "accept";
  const currentRevision = parseRevision(current.revision);
  return currentRevision !== null && currentRevision >= incomingRevision ? "discard" : "accept";
}
