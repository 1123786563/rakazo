import * as z from "zod";
import { TimeZoneSchema } from "../account/preferences.js";
import { Id } from "../ids.js";

const MAX_REVISION = 9223372036854775807n;
const DECIMAL_REVISION = /^[1-9][0-9]{0,18}$/;
// Zod runs this only for strings, and BigInt throws on anything but whole digits, so test first.
const revision = z
  .string()
  .refine(
    (value) => DECIMAL_REVISION.test(value) && BigInt(value) <= MAX_REVISION,
    "Use a revision from 1 to 9223372036854775807",
  );

const wait = z.discriminatedUnion("kind", [
  z.object({
    kind: z.literal("approval"),
    actionId: Id,
    runId: Id,
    messageId: Id,
    approvalVersion: revision,
    previewDigest: z.string().min(1),
    expiresAt: z.string().min(1),
    preview: z.string(),
  }),
  z.object({ kind: z.literal("clarify"), runId: Id, messageId: Id, question: z.string() }),
  z.object({
    kind: z.enum(["device", "source", "budget"]),
    detail: z.string(),
    retryAt: z.string().nullable(),
  }),
  z.object({
    kind: z.literal("uncertain"),
    actionId: Id,
    recipientNumber: z.number().int().positive().optional(),
    lastEvidence: z.string().nullable(),
  }),
]);

// A stored list keeps only the items this version can interpret; the rest stay private.
const interpretable = <T>(item: z.ZodType<T>) =>
  z.array(z.unknown()).transform((items) => {
    const kept: T[] = [];
    for (const value of items) {
      const parsed = item.safeParse(value);
      if (parsed.success) kept.push(parsed.data);
    }
    return kept;
  });

/** Stored goal. A field missing from this shape is private and never reaches a viewer. */
const record = z.object({
  id: z.uuid(),
  revision,
  ownerId: Id,
  // A private goal lives in one direct chat and never falls back to a shared space.
  audience: z.enum(["private", "space"]),
  entryId: Id,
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
  title: z.string().min(1),
  lastProgress: z.object({ summary: z.string(), at: z.string().min(1) }).nullable(),
  upcoming: z.object({ at: z.string().min(1), timezone: TimeZoneSchema }).nullable(),
  waiting: interpretable(wait),
  latestResult: z
    .object({ version: revision, title: z.string(), artifactId: Id.nullable() })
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
  // What the recipient acknowledged, and for which result.
  deliveryReceipt: z
    .object({ version: revision, status: z.enum(["accepted", "confirmed"]) })
    .nullable(),
  budget: z.object({
    unit: z.string().min(1),
    cap: z.string().min(1),
    held: z.string().min(1),
    spent: z.string().min(1),
    unknownCalls: z.number().int().nonnegative(),
  }),
  allowedCommands: interpretable(
    z.enum(["pause", "resume", "stop", "review", "answer", "revise"]),
  ).transform((names) => [...new Set(names)]),
});

/** Who is asking, derived by the server from the session on every read. A client never sends it. */
const viewer = z.object({
  accountId: Id,
  entries: z.array(z.object({ kind: z.enum(["private", "space"]), id: Id })),
});

export type GoalRecord = z.output<typeof record>;
export type GoalViewer = z.output<typeof viewer>;
export type GoalWait = z.output<typeof wait>;
export type GoalView = {
  id: string;
  revision: string;
  title: string;
  phase: GoalRecord["phase"];
  lastProgress: GoalRecord["lastProgress"];
  upcoming: GoalRecord["upcoming"];
  waiting: GoalWait[];
  latestResult: { version: string; title: string; artifactRef: string | null } | null;
  delivery: GoalRecord["delivery"];
  budget: GoalRecord["budget"];
  allowedCommands: GoalRecord["allowedCommands"];
};
export type GoalNotFound = { readonly code: "not_found" };

const NOT_FOUND: GoalNotFound = Object.freeze({ code: "not_found" });

// Visible through a valid entry of the goal's own kind only; a private goal is its owner's alone.
function canSee(goal: GoalRecord, who: GoalViewer): boolean {
  return (
    who.entries.some(
      (entry) =>
        entry.kind === (goal.audience === "space" ? "space" : "private") &&
        entry.id === goal.entryId,
    ) &&
    (goal.audience === "space" || who.accountId === goal.ownerId)
  );
}

// Only the recipient's receipt for the current result proves a delivery. Anything less is unknown.
function proved(state: GoalRecord["delivery"], goal: GoalRecord): GoalRecord["delivery"] {
  if (state !== "confirmed" && state !== "accepted") return state;
  const receipt = goal.deliveryReceipt;
  const forCurrentResult = receipt !== null && receipt.version === goal.latestResult?.version;
  if (!forCurrentResult) return "uncertain";
  return state === "confirmed" && receipt.status === "accepted" ? "accepted" : state;
}

export function projectGoalView(stored: unknown, session: unknown): GoalView | GoalNotFound {
  const goal = record.nullable().parse(stored);
  const who = viewer.parse(session);
  if (goal === null || !canSee(goal, who)) return NOT_FOUND;
  const result = goal.latestResult;
  return {
    id: goal.id,
    revision: goal.revision,
    title: goal.title,
    phase: goal.phase,
    lastProgress: goal.lastProgress,
    upcoming: goal.upcoming,
    waiting: goal.waiting,
    latestResult: result && {
      version: result.version,
      title: result.title,
      artifactRef: result.artifactId,
    },
    delivery: proved(goal.delivery, goal),
    budget: goal.budget,
    allowedCommands: goal.allowedCommands,
  };
}

const label = z.string().min(1);
const destination = z.strictObject({ id: Id, label });
const approvalPreview = z.strictObject({
  destination,
  impact: z.discriminatedUnion("kind", [
    z.strictObject({ kind: z.literal("destination"), label }),
    z.strictObject({ kind: z.literal("recipients"), recipients: z.array(destination).min(1) }),
  ]),
  artifact: z.strictObject({ name: label, version: z.number().int().positive() }),
  amount: z.strictObject({
    micros: z.string().regex(/^(0|[1-9][0-9]*)$/),
    currency: z.string().regex(/^[A-Z]{3}$/),
  }),
  expiresAt: z.iso.datetime(),
  reversible: z.boolean(),
});

/** Read the frozen presentation only. The original wait still identifies the answer. */
export function readGoalApprovalPreview(wait: Extract<GoalWait, { kind: "approval" }>) {
  // A legacy preview is human text, even when it begins with punctuation.
  if (!wait.previewDigest.startsWith("ap1:")) return wait.preview;
  let stored: unknown;
  try {
    stored = JSON.parse(wait.preview);
  } catch {
    return null;
  }
  const result = approvalPreview.safeParse(stored);
  if (!result.success) return null;
  const { impact, destination, expiresAt } = result.data;
  if (Date.parse(expiresAt) !== Date.parse(wait.expiresAt)) return null;
  if (impact.kind === "destination" && impact.label !== destination.label) return null;
  if (
    impact.kind === "recipients" &&
    new Set(impact.recipients.map((r) => r.id)).size !== impact.recipients.length
  )
    return null;
  return result.data;
}
