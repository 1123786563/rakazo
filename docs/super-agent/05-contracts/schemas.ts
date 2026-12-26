import type { AgentRuntimeEvent } from "@rakazo/adapter-kit";
import type {
  AuthorizedCall,
  ChildResult,
  ComputerTicket,
  Delegation,
  EffectResult,
  EventEnvelope,
  Intent,
  PlanDraft,
  PlanView,
  Review,
} from "../06-contracts/types.ts";
import { layers, revision } from "../06-contracts/types.ts";
import { z } from "./zod.mjs";

export { z };
export const id = z
  .string()
  .min(1)
  .max(192)
  .regex(/^[A-Za-z0-9_][A-Za-z0-9_.:-]*$/);
export const digest = z.string().regex(/^[a-f0-9]{64}$/);
export const version = z.string().refine((value) => {
  try {
    revision(value);
    return true;
  } catch {
    return false;
  }
});
const date = z.iso.datetime({ offset: true });
const key = id.max(96);
const label = z.string().trim().min(1).max(240);
const keys = z.array(key).max(31);
const uniqueRefs = z
  .array(id)
  .min(1)
  .max(32)
  .refine((refs) => new Set(refs).size === refs.length);
export const graphVersion = z.int32().positive();
export const intent = z.strictObject({
  instruction: z.string().trim().min(1).max(4096),
  sourceSelections: uniqueRefs,
  constraints: z.array(label).max(16),
}) satisfies z.ZodType<Intent>;

export const draft = z
  .strictObject({
    criteriaRef: id,
    steps: z
      .array(
        z.strictObject({
          key,
          mode: z.enum(["direct", "tool", "delegate", "verify", "deliver"]),
          requires: keys,
          objectiveRef: id,
          sourceDigest: digest,
        }),
      )
      .min(1)
      .max(32),
  })
  .refine((value) => {
    try {
      layers(value);
      return true;
    } catch {
      return false;
    }
  }) satisfies z.ZodType<PlanDraft>;

export const plan = z.strictObject({
  goalId: id,
  taskId: id,
  revision: graphVersion,
  version,
  phase: z.enum(["draft", "active", "superseded", "verified", "partial", "failed", "cancelled"]),
  steps: z
    .array(
      z.strictObject({
        key,
        label,
        requires: keys,
        state: z.enum([
          "blocked",
          "ready",
          "running",
          "waiting",
          "succeeded",
          "failed",
          "cancelled",
          "uncertain",
        ]),
      }),
    )
    .min(1)
    .max(32),
}) satisfies z.ZodType<PlanView>;

export const epochs = {
  generation: version,
  grantEpoch: version,
  planRevision: graphVersion,
  fence: version,
};
export const step = { ...epochs, taskId: id, key, sourceDigest: digest };
export const order = z.strictObject({
  ...step,
  goalId: id,
  childRunId: id,
  objectiveRef: id,
  allowedTools: z.array(id).max(32),
  inputRefs: uniqueRefs,
  budgetMicros: version,
  expiresAt: date,
}) satisfies z.ZodType<Delegation>;

const candidate = z.strictObject({
  key,
  sourceRef: id,
  digest,
  observedAt: date,
  resultRef: id.optional(),
  verdict: z.literal("candidate"),
});
export const child = z
  .strictObject({
    ...step,
    childRunId: id,
    status: z.enum(["success", "partial", "error"]),
    evidence: z.array(candidate).max(32),
  })
  .refine(
    ({ status, evidence }) =>
      (status !== "success" || evidence.length > 0) &&
      new Set(evidence.map((item) => item.key)).size === evidence.length,
  ) satisfies z.ZodType<ChildResult>;

const approval = { messageId: id, actionId: id, previewDigest: digest, approvalVersion: version };
export const review = z.strictObject({
  ...approval,
  goalId: id,
  commandId: id,
  runId: id,
  decision: z.enum(["approve", "deny"]),
}) satisfies z.ZodType<Review>;

export const call = z.strictObject({
  actionId: id,
  actorRef: id,
  bindingRef: id,
  grantEpoch: version,
  connectionVersion: version,
  capability: id,
  payloadRef: id,
  requestHash: digest,
  idempotencyKey: id,
}) satisfies z.ZodType<AuthorizedCall>;

export const ticket = z.strictObject({
  computerId: id,
  runId: id,
  leaseId: id,
  controlEpoch: version,
  expiresAt: date,
  holder: z.enum(["agent", "user", "none"]),
}) satisfies z.ZodType<ComputerTicket>;

export const effect = z.discriminatedUnion("kind", [
  z.strictObject({ kind: z.enum(["accepted", "confirmed"]), receiptRef: id }),
  z.strictObject({ kind: z.literal("uncertain"), lookupRef: id.optional() }),
  z.strictObject({ kind: z.literal("failed"), code: id, retryable: z.boolean() }),
]) satisfies z.ZodType<EffectResult>;

export const visible = z.discriminatedUnion("kind", [
  z
    .strictObject({
      kind: z.literal("progress"),
      label,
      completed: z.int32().nonnegative(),
      total: z.int32().positive(),
    })
    .refine((p) => p.completed <= p.total),
  z.strictObject({ kind: z.literal("approval"), ...approval, expiresAt: date }),
  z.strictObject({
    kind: z.literal("result"),
    artifactRef: id.nullable(),
    outcome: z.enum(["verified", "partial", "failed", "cancelled", "uncertain"]),
  }),
  z.strictObject({
    kind: z.literal("delivery"),
    state: z.enum([
      "silent",
      "pending",
      "deferred",
      "sending",
      "accepted",
      "confirmed",
      "uncertain",
      "failed",
      "cancelled",
    ]),
  }),
]);

export const envelope = z.strictObject({
  schema: z.literal(1),
  eventId: id,
  goalId: id,
  revision: version,
  cursor: z.string().min(1).max(512),
  at: date,
  runId: id.optional(),
  stepKey: key.optional(),
  event: visible,
}) satisfies z.ZodType<EventEnvelope>;

export const runtimeEvent = z.discriminatedUnion("type", [
  z.strictObject({ type: z.literal("turn") }),
  z.strictObject({ type: z.literal("text"), text: z.string().min(1).max(4096) }),
  z.strictObject({ type: z.literal("done"), text: z.string().max(4096).optional() }),
]) satisfies z.ZodType<AgentRuntimeEvent>;

export const goalSignal = z.strictObject({ type: z.literal("goals") });
export const signalBody = z.strictObject({});
