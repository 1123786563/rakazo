import { oc } from "@orpc/contract";
import * as z from "zod";
import { TimeZoneSchema } from "../account/preferences.js";
import { Id } from "../ids.js";
import { CreateGoalInputSchema } from "./create.js";
import type { GoalView } from "./view.js";

const MAX_REVISION = 9223372036854775807n;
const DECIMAL_REVISION = /^[1-9][0-9]{0,18}$/;
// Zod runs this only for strings, and BigInt throws on anything but whole digits, so test first.
const revision = z
  .string()
  .refine(
    (value) => DECIMAL_REVISION.test(value) && BigInt(value) <= MAX_REVISION,
    "Use a revision from 1 to 9223372036854775807",
  );

const cursor = z.string().min(1);
const limit = z.number().int().min(1).max(50);
const header = { goalId: z.uuid(), commandId: z.uuid() };
const fields = CreateGoalInputSchema.shape;

const getInput = z.strictObject({ goalId: header.goalId, revision: revision.optional() });
const listInput = z.strictObject({
  filter: z.enum(["pending", "review", "running"]).optional(),
  after: cursor.optional(),
  limit,
});
const historyInput = z.strictObject({ goalId: header.goalId, after: cursor.optional(), limit });

// A control command carries no answer, check or revise patch.
const commandInput = z.strictObject({
  ...header,
  expectedRevision: revision,
  op: z.enum(["pause", "resume", "stop"]),
});
const reviseInput = z
  .strictObject({
    ...header,
    expectedRevision: revision,
    op: z.literal("revise"),
    instruction: fields.instruction.optional(),
    sourceSelections: fields.sourceSelections.optional(),
    budgetSelection: fields.budgetSelection.optional(),
    schedule: fields.schedule.nullable().optional(),
  })
  .superRefine((intent, ctx) => {
    if (
      intent.instruction === undefined &&
      intent.sourceSelections === undefined &&
      intent.budgetSelection === undefined &&
      intent.schedule === undefined
    ) {
      ctx.addIssue({ code: "custom", message: "A revise needs at least one change" });
    }
  });
// An answer is its own type: it has no `op`, so no routing can mistake it for a command.
const answerInput = z.strictObject({
  ...header,
  runId: Id,
  messageId: Id,
  actionId: Id,
  approvalVersion: revision,
  previewDigest: z.string().min(1),
  decision: z.enum(["approve", "deny"]),
});
const reviewInput = z
  .strictObject({
    ...header,
    expectedRevision: revision,
    actionId: Id,
    resolution: z.enum(["verify", "query"]),
    evidenceRef: Id.optional(),
  })
  .superRefine((intent, ctx) => {
    if (intent.resolution === "verify" && !intent.evidenceRef) {
      ctx.addIssue({
        code: "custom",
        path: ["evidenceRef"],
        message: "A verify needs evidence the server can check",
      });
    }
  });
const markReadInput = z.strictObject({ ...header, resultVersion: revision });

const goalWait = z.discriminatedUnion("kind", [
  z.strictObject({
    kind: z.literal("approval"),
    actionId: Id,
    runId: Id,
    messageId: Id,
    approvalVersion: revision,
    previewDigest: z.string().min(1),
    expiresAt: z.string().min(1),
    preview: z.string(),
  }),
  z.strictObject({ kind: z.literal("clarify"), runId: Id, messageId: Id, question: z.string() }),
  z.strictObject({
    kind: z.enum(["device", "source", "budget"]),
    detail: z.string(),
    retryAt: z.string().nullable(),
  }),
  z.strictObject({
    kind: z.literal("uncertain"),
    actionId: Id,
    recipientNumber: z.number().int().positive().optional(),
    lastEvidence: z.string().nullable(),
  }),
]);

/** The wire copy of a projected goal. It rejects any field the projection never emits. */
const goalView = z.strictObject({
  id: z.uuid(),
  revision,
  title: z.string().min(1),
  phase: z.enum([
    "idle",
    "ready",
    "running",
    "waiting_input",
    "waiting_resource",
    "paused",
    "budget",
    "review",
    "stopped",
  ]),
  lastProgress: z.strictObject({ summary: z.string(), at: z.string().min(1) }).nullable(),
  upcoming: z.strictObject({ at: z.string().min(1), timezone: TimeZoneSchema }).nullable(),
  waiting: z.array(goalWait),
  latestResult: z
    .strictObject({ version: revision, title: z.string(), artifactRef: Id.nullable() })
    .nullable(),
  delivery: z
    .enum([
      "silent",
      "pending",
      "deferred",
      "sending",
      "accepted",
      "confirmed",
      "uncertain",
      "failed",
      "cancelled",
    ])
    .nullable(),
  budget: z.strictObject({
    unit: z.string().min(1),
    cap: z.string().min(1),
    held: z.string().min(1),
    spent: z.string().min(1),
    unknownCalls: z.number().int().nonnegative(),
  }),
  allowedCommands: z.array(z.enum(["pause", "resume", "stop", "review", "answer", "revise"])),
}) satisfies z.ZodType<GoalView>;

/** What each of the nine operations accepts and returns, as the interfaces doc lists them. */
export const goalWire = {
  get: {
    input: getInput,
    output: z.union([goalView, z.strictObject({ unchanged: z.literal(true) })]),
  },
  preview: {
    input: z.strictObject({ goalId: header.goalId, artifactRef: Id, resultVersion: revision }),
    output: z.strictObject({ content: z.string().max(262144) }).nullable(),
  },
  list: {
    input: listInput,
    output: z.strictObject({
      items: z.array(goalView),
      nextCursor: cursor.nullable(),
      canCreateDraft: z.boolean().optional(),
    }),
  },
  history: {
    input: historyInput,
    output: z.strictObject({
      items: z.array(
        z.strictObject({
          at: z.string().min(1),
          step: z.string().min(1),
          reason: z.string().min(1),
          evidenceRef: Id.nullable(),
        }),
      ),
      nextCursor: cursor.nullable(),
    }),
  },
  create: { input: CreateGoalInputSchema, output: goalView },
  command: {
    input: commandInput,
    output: z.strictObject({
      code: z.enum(["applied", "replayed"]),
      revision,
      phase: goalView.shape.phase,
    }),
  },
  revise: { input: reviseInput, output: goalView },
  answer: {
    input: answerInput,
    output: z.strictObject({
      runId: Id,
      decision: z.enum(["approve", "deny"]),
      pendingRevision: revision,
    }),
  },
  review: {
    input: reviewInput,
    output: z.strictObject({
      actionId: Id,
      resolution: z.enum(["verify", "query"]),
      revision,
    }),
  },
  markRead: { input: markReadInput, output: z.strictObject({ resultVersion: revision }) },
};

export const goalDraftRpc = {
  draftPermit: oc.input(CreateGoalInputSchema.pick({ botId: true, threadId: true })).output(
    z
      .strictObject({
        version: revision,
        sources: z.array(Id),
        capMicros: fields.budgetSelection.shape.capMicros,
        currency: fields.budgetSelection.shape.currency,
        endsAt: z.iso.datetime(),
      })
      .nullable(),
  ),
  createPermittedDraft: oc
    .input(z.strictObject({ draft: CreateGoalInputSchema, draftPermitVersion: revision }))
    .output(goalView),
};

/** The reads. None of them takes a command id, so a server never allocates one for them. */
export const goalReadRpc = {
  get: oc.input(goalWire.get.input).output(goalWire.get.output),
  preview: oc.input(goalWire.preview.input).output(goalWire.preview.output),
  list: oc.input(goalWire.list.input).output(goalWire.list.output),
  history: oc.input(goalWire.history.input).output(goalWire.history.output),
};

/** The six writes. Each carries the caller's own command id and keeps it when retried. */
export const goalWriteRpc = {
  create: oc.input(goalWire.create.input).output(goalWire.create.output),
  command: oc.input(goalWire.command.input).output(goalWire.command.output),
  revise: oc.input(goalWire.revise.input).output(goalWire.revise.output),
  answer: oc.input(goalWire.answer.input).output(goalWire.answer.output),
  review: oc
    .input(
      z.strictObject({
        ...header,
        expectedRevision: revision,
        actionId: Id,
        resolution: z.literal("query"),
      }),
    )
    .output(
      goalWire.review.output.extend({
        resolution: z.literal("query"),
        delivery: goalView.shape.delivery,
      }),
    ),
  markRead: oc.input(goalWire.markRead.input).output(goalWire.markRead.output),
};

const goalOperation = z.enum([
  "get",
  "preview",
  "list",
  "history",
  "create",
  "command",
  "revise",
  "answer",
  "review",
  "markRead",
]);
export type GoalOperation = z.output<typeof goalOperation>;

const contracts = { ...goalReadRpc, ...goalWriteRpc };
type GoalContract = (typeof contracts)[GoalOperation];

/** The contract for only the operations a server has implemented. Nothing else gets announced. */
export function goalsRpcFragment(wired: readonly GoalOperation[]): {
  goals: Partial<Record<GoalOperation, GoalContract>>;
} {
  const goals: Partial<Record<GoalOperation, GoalContract>> = {};
  for (const op of wired) {
    const name = goalOperation.parse(op);
    goals[name] = contracts[name];
  }
  return { goals };
}

const READ_OPERATIONS: readonly GoalOperation[] = ["get", "preview", "list", "history"];

/** Reads never change anything; writes do, so only they carry a command id. */
export function goalOperationKind(op: unknown): "read" | "write" {
  return READ_OPERATIONS.includes(goalOperation.parse(op)) ? "read" : "write";
}

export type RoutedGoalCall =
  | { kind: "read"; op: "preview"; input: z.output<typeof goalWire.preview.input> }
  | { kind: "read"; op: "get"; input: z.output<typeof getInput> }
  | { kind: "read"; op: "list"; input: z.output<typeof listInput> }
  | { kind: "read"; op: "history"; input: z.output<typeof historyInput> }
  | {
      kind: "write";
      op: "create";
      commandId: string;
      input: z.output<typeof CreateGoalInputSchema>;
    }
  | { kind: "write"; op: "command"; commandId: string; input: z.output<typeof commandInput> }
  | { kind: "write"; op: "revise"; commandId: string; input: z.output<typeof reviseInput> }
  | { kind: "write"; op: "answer"; commandId: string; input: z.output<typeof answerInput> }
  | { kind: "write"; op: "review"; commandId: string; input: z.output<typeof reviewInput> }
  | { kind: "write"; op: "markRead"; commandId: string; input: z.output<typeof markReadInput> };
export type RoutedGoalWrite = Extract<RoutedGoalCall, { kind: "write" }>;

/** A write keeps the command id its caller chose; none is ever minted here. */
export function routeGoalCall(op: unknown, input: unknown): RoutedGoalCall {
  switch (goalOperation.parse(op)) {
    case "preview":
      return { kind: "read", op: "preview", input: goalWire.preview.input.parse(input) };
    case "get":
      return { kind: "read", op: "get", input: getInput.parse(input) };
    case "list":
      return { kind: "read", op: "list", input: listInput.parse(input) };
    case "history":
      return { kind: "read", op: "history", input: historyInput.parse(input) };
    case "create": {
      const intent = CreateGoalInputSchema.parse(input);
      return { kind: "write", op: "create", commandId: intent.commandId, input: intent };
    }
    case "command": {
      const intent = commandInput.parse(input);
      return { kind: "write", op: "command", commandId: intent.commandId, input: intent };
    }
    case "revise": {
      const intent = reviseInput.parse(input);
      return { kind: "write", op: "revise", commandId: intent.commandId, input: intent };
    }
    case "answer": {
      const intent = answerInput.parse(input);
      return { kind: "write", op: "answer", commandId: intent.commandId, input: intent };
    }
    case "review": {
      const intent = reviewInput.parse(input);
      return { kind: "write", op: "review", commandId: intent.commandId, input: intent };
    }
    case "markRead": {
      const intent = markReadInput.parse(input);
      return { kind: "write", op: "markRead", commandId: intent.commandId, input: intent };
    }
  }
}

/**
 * A retry is the same intent only when the command id, the operation and the content all match.
 * Reusing an id for anything else is a conflict, never a replay.
 */
export function classifyGoalRetry(
  first: RoutedGoalWrite,
  again: RoutedGoalWrite,
): "replay" | "conflict" | "new" {
  if (first.commandId !== again.commandId) return "new";
  return canonical([first.op, first.input]) === canonical([again.op, again.input])
    ? "replay"
    : "conflict";
}

function canonical(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonical).join(",")}]`;
  if (value && typeof value === "object") {
    const entries = Object.entries(value as Record<string, unknown>)
      .filter(([, item]) => item !== undefined)
      .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
    return `{${entries.map(([key, item]) => `${JSON.stringify(key)}:${canonical(item)}`).join(",")}}`;
  }
  return JSON.stringify(value);
}

/**
 * Whether a write's returned revision may replace what the client holds. A replay returns the
 * receipt of the original write, which is often older than what a later read already brought.
 */
export function acceptGoalRevision(held: string | null, offered: string): boolean {
  const next = revision.safeParse(offered);
  if (!next.success) return false;
  const current = revision.safeParse(held);
  return !current.success || BigInt(next.data) > BigInt(current.data);
}
