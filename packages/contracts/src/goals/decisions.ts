import * as z from "zod";
import { Id } from "../ids.js";

const MAX_VERSION = 9223372036854775807n;
const DECIMAL_VERSION = /^[1-9][0-9]{0,18}$/;

// Zod runs this only for strings, and BigInt throws on anything but whole digits, so test first.
const version = z
  .string()
  .refine(
    (value) => DECIMAL_VERSION.test(value) && BigInt(value) <= MAX_VERSION,
    "Use a version from 1 to 9223372036854775807",
  );

const commandHeader = { goalId: z.uuid(), commandId: z.uuid() };

/** The answer to one pending action card. The content comes from the server's frozen record. */
const answerIntent = z.strictObject({
  ...commandHeader,
  runId: Id,
  messageId: Id,
  actionId: Id,
  approvalVersion: version,
  previewDigest: z.string().min(1),
  decision: z.enum(["approve", "deny"]),
});

/** A check on an action that may or may not have happened. It never approves a resend. */
const reviewIntent = z
  .strictObject({
    ...commandHeader,
    expectedRevision: version,
    actionId: Id,
    /** A verify offers evidence, a query asks the receiver what happened. */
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

const markReadIntent = z.strictObject({ ...commandHeader, resultVersion: version });

type Review = z.output<typeof reviewIntent>;

export type GoalAnswer = z.output<typeof answerIntent> & { kind: "answer" };
export type GoalReview = Omit<Review, "evidenceRef"> & { kind: "review"; evidenceRef?: string };
export type GoalMarkRead = z.output<typeof markReadIntent> & { kind: "markRead" };
export type GoalDecision = GoalAnswer | GoalReview | GoalMarkRead;

/** The operation the server runs for one user intent on a goal. Reading a card never approves it. */
export function toGoalDecision(intent: unknown): GoalDecision {
  const decision = z.union([answerIntent, reviewIntent, markReadIntent]).parse(intent);
  if ("decision" in decision) return { kind: "answer", ...decision };
  if ("resolution" in decision) {
    const { evidenceRef, ...review } = decision;
    return evidenceRef === undefined
      ? { kind: "review", ...review }
      : { kind: "review", ...review, evidenceRef };
  }
  return { kind: "markRead", ...decision };
}
