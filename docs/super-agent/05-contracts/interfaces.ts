import type { AgentRunRequest } from "@rakazo/adapter-kit";
import {
  call,
  child,
  digest,
  draft,
  effect,
  envelope,
  graphVersion,
  id,
  intent,
  plan,
  review,
  runtimeEvent,
  step,
  ticket,
  version,
  visible,
  z,
} from "./schemas.ts";

const runInput = z.strictObject({
  runId: id,
  botId: id,
  threadId: id,
  prompt: z.string().trim().min(1).max(4096),
}) satisfies z.ZodType<Pick<AgentRunRequest, "runId" | "botId" | "threadId" | "prompt">>;

const runEvents = z
  .array(runtimeEvent)
  .min(2)
  .max(64)
  .refine(
    (events) =>
      events[0]?.type === "turn" &&
      events.at(-1)?.type === "done" &&
      events.slice(1, -1).every((item) => item.type === "text"),
  );

const tool = z.strictObject({
  capability: id,
  mode: z.enum(["read", "write"]),
  scopes: z.array(id).max(16),
});

export const customEvent = z.strictObject({
  type: z.literal("CUSTOM"),
  name: z.literal("rakazo.goal"),
  metadata: z.strictObject({ scope: id, runId: id, eventId: id, seq: version }),
  value: visible,
});

function command<I extends z.ZodType, O extends z.ZodType>(
  input: I,
  output: O,
  key: (value: z.output<I>) => (string | number)[],
) {
  return { kind: "command" as const, input, output, key };
}
function read<I extends z.ZodType, O extends z.ZodType>(input: I, output: O) {
  return { kind: "read" as const, input, output };
}

// 每行是一个可单独替换的服务边界。Mock 的传输字段留在 server.ts。
export const services = {
  "agentRuntime.run": command(runInput, runEvents, (p) => [p.runId]),
  "taskService.commitPlan": command(
    z.strictObject({
      taskId: id,
      goalId: id,
      batchId: id,
      generation: version,
      expectedVersion: version,
      draft,
    }),
    plan,
    (p) => [p.taskId, p.generation, p.expectedVersion],
  ),
  "taskPlanner.propose": read(intent, draft),
  "taskExecutor.startStep": command(
    z.strictObject(step),
    z.strictObject({
      taskId: id,
      planRevision: graphVersion,
      key: step.key,
      runId: id,
      attemptNo: z.int32().positive(),
      state: z.literal("running"),
    }),
    (p) => [p.taskId, p.planRevision, p.key, p.fence],
  ),
  "agentDelegation.acceptChild": command(
    child,
    z.strictObject({
      childRunId: id,
      evidenceKeys: z.array(id).max(32),
      disposition: z.enum(["joined", "partial", "failed"]),
    }),
    (p) => [p.childRunId],
  ),
  "eventStore.read": read(
    z.strictObject({
      goalId: id,
      after: envelope.shape.cursor.nullable(),
      limit: z.int32().min(1).max(100),
    }),
    z.strictObject({
      items: z.array(envelope).max(100),
      nextCursor: envelope.shape.cursor.nullable(),
    }),
  ),
  "agUiAdapter.project": read(envelope, customEvent),
  "computerProvider.perform": command(z.strictObject({ ticket, call }), effect, (p) => [
    p.call.actionId,
  ]),
  "connectorProvider.execute": command(call, effect, (p) => [p.actionId]),
  "toolRegistry.resolve": read(
    z.strictObject({
      runId: id,
      requested: z.array(id).min(1).max(32),
    }),
    z.strictObject({ tools: z.array(tool).max(32) }),
  ),
  "approvalService.answer": command(
    review,
    z.strictObject({
      runId: id,
      actionId: id,
      approvalVersion: version,
      decision: review.shape.decision,
    }),
    (p) => [p.goalId, p.commandId],
  ),
  "workspaceService.read": read(
    z.strictObject({
      workspaceRef: id,
      entryRef: id,
      maxBytes: z.int32().min(1).max(16384),
    }),
    z.strictObject({
      entryRef: id,
      utf8: z.string().max(16384),
      digest,
      bytes: z.int32().nonnegative(),
    }),
  ),
  "artifactService.publish": command(
    z.strictObject({
      runId: id,
      resultVersion: version,
      entryRef: id,
      expectedDigest: digest,
    }),
    z.strictObject({
      artifactRef: id,
      digest,
      bytes: z.int32().nonnegative(),
      resultVersion: version,
    }),
    (p) => [p.resultVersion],
  ),
  "memoryService.write": command(
    z.strictObject({
      documentRef: id,
      expectedRevision: version,
      proposalRef: id,
    }),
    z.strictObject({ kind: z.literal("memberNote"), documentRef: id, revision: version }),
    (p) => [p.documentRef, p.proposalRef],
  ),
};

export type Operation = keyof typeof services;
export type Input<K extends Operation> = z.output<(typeof services)[K]["input"]>;
export type Output<K extends Operation> = z.output<(typeof services)[K]["output"]>;
export type Services = {
  [K in Operation]: (input: Input<K>, signal: AbortSignal) => Promise<Output<K>>;
};

export const failure = z.strictObject({
  ok: z.literal(false),
  code: z.enum([
    "INVALID_INPUT",
    "INVALID_PLAN",
    "NOT_VISIBLE",
    "MISSING_SCOPE",
    "STALE_REVISION",
    "INTENT_CONFLICT",
    "ALREADY_ANSWERED",
    "RESOURCE_BUSY",
    "REAUTH_REQUIRED",
    "EVIDENCE_INVALID",
    "CANCELLED",
    "TIMEOUT",
    "INTERNAL",
  ]),
  retryable: z.boolean(),
});
export type Failure = z.output<typeof failure>;
export type Code = Failure["code"];
export type Reply<K extends Operation> =
  | { ok: true; value: Output<K>; replayed: boolean }
  | Failure;

export function replySchema<K extends Operation>(operation: K) {
  return z.discriminatedUnion("ok", [
    z.strictObject({
      ok: z.literal(true),
      value: services[operation].output,
      replayed: z.boolean(),
    }),
    failure,
  ]);
}
