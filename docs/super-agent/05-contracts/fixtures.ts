import { createHash } from "node:crypto";
import * as first from "../06-contracts/fixtures.ts";
import sources from "../07-experiments/assistant/sources.json" with { type: "json" };
import type { Code, Input, Operation } from "./interfaces.ts";
import { call, child, draft, envelope, order, review, ticket } from "./schemas.ts";

export const sha = (bytes: string | Uint8Array) => createHash("sha256").update(bytes).digest("hex");
export const now = Date.parse("2026-12-16T00:00:00Z");
export const records = new Map(sources.map((source) => [source.source, source]));
export const text = `${sources.map((s) => [s.company, s.date, s.update].join(" ")).join("\n")}\n`;
export const report = { entryRef: "report", digest: sha(text), bytes: Buffer.byteLength(text) };
export const run = {
  runId: "r1",
  botId: "bot1",
  threadId: "thread1",
  prompt: first.intent.instruction,
};
export const proposal = draft.parse({
  ...first.draft,
  steps: first.draft.steps.map((s) => ({
    ...s,
    mode: s.key === "A" ? "delegate" : s.mode,
    sourceDigest: sha(JSON.stringify(records.get(s.key) ?? s.objectiveRef)),
  })),
});
export const assignment = order.parse({
  ...first.order,
  sourceDigest: proposal.steps[0].sourceDigest,
});
export const returned = child.parse({
  ...first.child,
  sourceDigest: assignment.sourceDigest,
  evidence: [{ ...first.proof, digest: assignment.sourceDigest }],
});
export const preview = review.parse({
  ...first.review,
  actionId: "a3",
  previewDigest: sha(`inbox:${report.digest}`),
});
export const lease = ticket.parse(first.ticket);
export const save = call.parse({ ...first.call, requestHash: sha(`save:${report.digest}`) });
export const typeText = call.parse({
  ...first.call,
  actionId: "a2",
  bindingRef: "c1",
  capability: "computer.type",
  requestHash: sha(`type:${report.digest}`),
  idempotencyKey: "test-effect-2",
});
export const initial = [
  envelope.parse(first.frame()),
  envelope.parse({
    ...first.frame("e2"),
    event: {
      kind: "approval",
      actionId: preview.actionId,
      messageId: preview.messageId,
      approvalVersion: preview.approvalVersion,
      previewDigest: preview.previewDigest,
      expiresAt: lease.expiresAt,
    },
  }),
];
export const valid = {
  "agentRuntime.run": run,
  "taskService.commitPlan": {
    goalId: "g1",
    taskId: "t1",
    batchId: "b1",
    generation: "2",
    expectedVersion: "10",
    draft: proposal,
  },
  "taskPlanner.propose": { ...first.intent, constraints: [...first.intent.constraints] },
  "taskExecutor.startStep": {
    ...first.epochs,
    taskId: "t1",
    key: "B",
    sourceDigest: proposal.steps[1].sourceDigest,
  },
  "agentDelegation.acceptChild": returned,
  "eventStore.read": { goalId: "g1", after: null, limit: 1 },
  "agUiAdapter.project": initial[0],
  "computerProvider.perform": { ticket: lease, call: typeText },
  "connectorProvider.execute": save,
  "toolRegistry.resolve": { runId: "r1", requested: ["library.save", "library.read"] },
  "approvalService.answer": preview,
  "workspaceService.read": { workspaceRef: "workspace1", entryRef: report.entryRef, maxBytes: 512 },
  "artifactService.publish": {
    runId: "r1",
    resultVersion: "1",
    entryRef: report.entryRef,
    expectedDigest: report.digest,
  },
  "memoryService.write": { documentRef: "prefs", expectedRevision: "3", proposalRef: "consent1" },
} satisfies { [K in Operation]: Input<K> };

// 每个反例只替换指定的顶层字段。保留其他合法参数。
export const negative = {
  "agentRuntime.run": [{ threadId: "other" }, "NOT_VISIBLE"],
  "taskService.commitPlan": [{ expectedVersion: "9" }, "STALE_REVISION"],
  "taskPlanner.propose": [{ sourceSelections: ["D"] }, "MISSING_SCOPE"],
  "taskExecutor.startStep": [{ fence: "7" }, "STALE_REVISION"],
  "agentDelegation.acceptChild": [{ sourceDigest: sha("changed") }, "EVIDENCE_INVALID"],
  "eventStore.read": [{ after: "expired" }, "STALE_REVISION"],
  "agUiAdapter.project": [{ rawEvent: {} }, "INVALID_INPUT"],
  "computerProvider.perform": [{ ticket: { ...lease, controlEpoch: "2" } }, "STALE_REVISION"],
  "connectorProvider.execute": [{ connectionVersion: "6" }, "REAUTH_REQUIRED"],
  "toolRegistry.resolve": [{ requested: ["ungranted"] }, "MISSING_SCOPE"],
  "approvalService.answer": [{ previewDigest: sha("replaced") }, "STALE_REVISION"],
  "workspaceService.read": [{ entryRef: "other" }, "NOT_VISIBLE"],
  "artifactService.publish": [{ expectedDigest: sha("wrong") }, "EVIDENCE_INVALID"],
  "memoryService.write": [{ proposalRef: "web" }, "MISSING_SCOPE"],
} satisfies Record<Operation, [Record<string, unknown>, Code]>;
