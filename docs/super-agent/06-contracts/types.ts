/** 设计期可执行样本。AO 公共投影合入后直接引用对应共享类型。 */
export type Id = string;
export type Revision = string;
export type Scope = readonly [server: string, login: string, space: Id, goal: Id];
export type GoalPhase =
  | "idle"
  | "ready"
  | "running"
  | "waiting_input"
  | "waiting_resource"
  | "paused"
  | "budget"
  | "review"
  | "stopped";
export type PlanPhase =
  | "draft"
  | "active"
  | "superseded"
  | "verified"
  | "partial"
  | "failed"
  | "cancelled";
export type StepState =
  | "blocked"
  | "ready"
  | "running"
  | "waiting"
  | "succeeded"
  | "failed"
  | "cancelled"
  | "uncertain";
export type StepMode = "direct" | "tool" | "delegate" | "verify" | "deliver";
export type Outcome = "verified" | "partial" | "failed" | "cancelled" | "uncertain";
export type Delivery =
  | "silent"
  | "pending"
  | "deferred"
  | "sending"
  | "accepted"
  | "confirmed"
  | "uncertain"
  | "failed"
  | "cancelled";
export type GoalCommand = {
  goalId: Id;
  commandId: Id;
  expectedRevision: Revision;
  op: "pause" | "resume" | "stop";
};
export type Review = {
  goalId: Id;
  commandId: Id;
  runId: Id;
  messageId: Id;
  actionId: Id;
  approvalVersion: Revision;
  previewDigest: string;
  decision: "approve" | "deny";
};
export interface Epochs {
  generation: Revision;
  grantEpoch: Revision;
  planRevision: number;
  fence: Revision;
}
export interface StepDraft {
  key: string;
  mode: StepMode;
  requires: string[];
  objectiveRef: Id;
  sourceDigest: string;
}
export interface PlanDraft {
  criteriaRef: Id;
  steps: StepDraft[];
}
export interface PlanView {
  goalId: Id;
  taskId: Id;
  revision: number;
  version: Revision;
  phase: PlanPhase;
  steps: Array<{ key: string; state: StepState; label: string; requires: string[] }>;
}
export interface Snapshot {
  scope: Scope;
  revision: Revision;
  phase: GoalPhase;
  plan: PlanView | null;
  delivery: Delivery | null;
  outcome: Outcome | null;
  artifactRef: Id | null;
}
export interface Delegation extends Epochs {
  goalId: Id;
  taskId: Id;
  key: string;
  childRunId: Id;
  objectiveRef: Id;
  sourceDigest: string;
  allowedTools: string[];
  inputRefs: Id[];
  budgetMicros: Revision;
  expiresAt: string;
}
export interface Evidence {
  key: string;
  sourceRef: Id;
  digest: string;
  observedAt: string;
  resultRef?: Id;
  verdict: "candidate" | "verified" | "rejected";
}
export interface ChildResult extends Epochs {
  taskId: Id;
  key: string;
  childRunId: Id;
  sourceDigest: string;
  evidence: Evidence[];
  status: "success" | "partial" | "error";
}
export type EffectResult =
  | { kind: "accepted" | "confirmed"; receiptRef: Id }
  | { kind: "failed"; code: string; retryable: boolean }
  | { kind: "uncertain"; lookupRef?: Id };
export type Change = { topic: "goal"; goalId: Id } | { topic: "goal-list" };
export type SignalBody = Readonly<Record<string, never>>;
export type VisibleEvent =
  | { kind: "progress"; label: string; completed: number; total: number }
  | {
      kind: "approval";
      messageId: Id;
      actionId: Id;
      previewDigest: string;
      approvalVersion: Revision;
      expiresAt: string;
    }
  | { kind: "result"; outcome: Outcome; artifactRef: Id | null }
  | { kind: "delivery"; state: Delivery };
export interface EventEnvelope {
  schema: 1;
  eventId: Id;
  goalId: Id;
  revision: Revision;
  cursor: string;
  at: string;
  runId?: Id;
  stepKey?: string;
  event: VisibleEvent;
}
export interface Intent {
  instruction: string;
  sourceSelections: Id[];
  constraints: readonly string[];
}
export interface Planner {
  propose(input: Intent, signal: AbortSignal): Promise<unknown>;
}
export interface AuthorizedCall {
  actionId: Id;
  actorRef: Id;
  bindingRef: Id;
  grantEpoch: Revision;
  connectionVersion: Revision;
  capability: string;
  payloadRef: Id;
  requestHash: string;
  idempotencyKey: string;
}
export interface ConnectorPort {
  discover(
    bindingRef: Id,
    signal: AbortSignal,
  ): Promise<readonly { capability: string; mode: "read" | "write"; scopes: string[] }[]>;
  execute(call: AuthorizedCall, signal: AbortSignal): Promise<EffectResult>;
  lookup?(actionId: Id, signal: AbortSignal): Promise<EffectResult>;
}
export interface ComputerTicket {
  computerId: Id;
  runId: Id;
  leaseId: Id;
  controlEpoch: Revision;
  expiresAt: string;
  holder: "agent" | "user" | "none";
}
export interface ComputerPort {
  acquire(runId: Id, signal: AbortSignal): Promise<ComputerTicket>;
  transfer(ticket: ComputerTicket, holder: "agent" | "user"): Promise<ComputerTicket>;
  view(ticket: ComputerTicket): Promise<{ streamRef: Id; expiresAt: string }>;
  perform(ticket: ComputerTicket, call: AuthorizedCall, signal: AbortSignal): Promise<EffectResult>;
  release(ticket: ComputerTicket): Promise<void>;
}
export function revision(value: unknown): bigint {
  if (
    typeof value !== "string" ||
    !/^[1-9][0-9]{0,18}$/.test(value) ||
    BigInt(value) > 9223372036854775807n
  )
    throw new RangeError("invalid_revision");
  return BigInt(value);
}
export function layers(draft: PlanDraft): string[][] {
  if (!draft.steps.length || draft.steps.length > 32) throw new Error("plan_size");
  const graph = new Map(draft.steps.map((s) => [s.key, s.requires]));
  if (
    graph.size !== draft.steps.length ||
    draft.steps.some(
      (s) =>
        !s.key ||
        s.key.length > 96 ||
        s.requires.some((k) => !graph.has(k)) ||
        new Set(s.requires).size !== s.requires.length,
    )
  )
    throw new Error("invalid_step");
  const result: string[][] = [];
  while (graph.size) {
    const ready = [...graph]
      .filter(([, needs]) => needs.every((k) => !graph.has(k)))
      .map(([key]) => key)
      .sort();
    if (!ready.length) throw new Error("plan_cycle");
    result.push(ready);
    for (const key of ready) graph.delete(key);
  }
  return result;
}
