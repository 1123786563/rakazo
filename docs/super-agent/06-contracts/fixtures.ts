import type {
  AuthorizedCall,
  ChildResult,
  ComputerTicket,
  Delegation,
  Epochs,
  EventEnvelope,
  Evidence,
  Intent,
  PlanDraft,
  Review,
  Scope,
  Snapshot,
  StepDraft,
} from "./types.ts";

export const scope: Scope = ["demo", "session1", "s1", "g1"];
export const intent: Intent = {
  instruction: "比较三个已选更新，生成报告并在站内通知",
  sourceSelections: ["A", "B", "C"],
  constraints: ["2026-12-01/2026-12-16", "private"],
};
export const epochs: Epochs = { generation: "2", grantEpoch: "3", planRevision: 1, fence: "8" };
export const digest = "a".repeat(64);
export const draft: PlanDraft = {
  criteriaRef: "criteria-1",
  steps: [
    ...intent.sourceSelections.map(
      (id): StepDraft => ({
        key: id,
        mode: "tool",
        requires: [],
        objectiveRef: "read-" + id,
        sourceDigest: digest,
      }),
    ),
    {
      key: "compare",
      mode: "direct",
      requires: ["A", "B", "C"],
      objectiveRef: "comparison",
      sourceDigest: digest,
    },
    {
      key: "verify",
      mode: "verify",
      requires: ["compare"],
      objectiveRef: "dates",
      sourceDigest: digest,
    },
    {
      key: "deliver",
      mode: "deliver",
      requires: ["verify"],
      objectiveRef: "private-inbox",
      sourceDigest: digest,
    },
  ],
};
export const proof: Evidence = {
  key: "p1",
  sourceRef: "A",
  digest,
  observedAt: "2026-12-16T00:00:00Z",
  verdict: "candidate",
};
export const order: Delegation = {
  ...epochs,
  goalId: "g1",
  taskId: "t1",
  key: "A",
  sourceDigest: digest,
  childRunId: "r2",
  objectiveRef: "read-A",
  allowedTools: ["read"],
  inputRefs: ["A"],
  budgetMicros: "3000",
  expiresAt: "2026-12-17T00:00:00Z",
};
export const child: ChildResult = {
  ...epochs,
  taskId: "t1",
  key: "A",
  childRunId: "r2",
  sourceDigest: digest,
  evidence: [proof],
  status: "success",
};
export const review: Review = {
  goalId: "g1",
  commandId: "cmd1",
  runId: "r1",
  messageId: "m1",
  actionId: "a1",
  approvalVersion: "3",
  previewDigest: digest,
  decision: "approve",
};
export const call: AuthorizedCall = {
  actionId: "a1",
  actorRef: "member1",
  bindingRef: "b1",
  grantEpoch: "3",
  connectionVersion: "7",
  capability: "library.save",
  payloadRef: "file1",
  requestHash: digest,
  idempotencyKey: "test-effect-1",
};
export const ticket: ComputerTicket = {
  computerId: "c1",
  runId: "r1",
  leaseId: "lease1",
  controlEpoch: "3",
  holder: "agent",
  expiresAt: "2026-12-17T00:00:00Z",
};
export function snapshot(revision = "10"): Snapshot {
  return {
    scope: [...scope],
    revision,
    phase: "running",
    delivery: null,
    outcome: null,
    artifactRef: null,
    plan: {
      goalId: "g1",
      taskId: "t1",
      revision: 1,
      version: revision,
      phase: "active",
      steps: draft.steps.map((s) => ({
        key: s.key,
        label: s.mode === "tool" ? "核对材料" : "处理报告",
        state: s.requires.length ? "blocked" : "ready",
        requires: [...s.requires],
      })),
    },
  };
}
export function frame(eventId = "e1", revision = "10"): EventEnvelope {
  return {
    schema: 1,
    eventId,
    goalId: "g1",
    revision,
    cursor: "cursor-" + eventId,
    at: "2026-12-16T00:00:00Z",
    stepKey: "A",
    runId: "r1",
    event: { kind: "progress", label: "已核对一份材料", completed: 1, total: 3 },
  };
}
export function localReceiver() {
  const requests: string[] = [];
  const receipts = new Map<string, string>();
  return {
    requests,
    receipts,
    send(action: AuthorizedCall, loseReply = false) {
      requests.push(action.actionId);
      const previous = receipts.get(action.idempotencyKey);
      if (previous !== undefined && previous !== action.requestHash)
        throw new Error("INTENT_CONFLICT");
      receipts.set(action.idempotencyKey, action.requestHash);
      if (loseReply) throw new Error("EFFECT_UNKNOWN");
      return { kind: "accepted", receiptRef: action.actionId } as const;
    },
    lookup: (action: AuthorizedCall) => receipts.get(action.idempotencyKey) === action.requestHash,
  };
}
