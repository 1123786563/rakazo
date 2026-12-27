import { ClientError } from "@rakazo/core";
import { z } from "zod";
import type { GoalRunClaim } from "../runs/lifecycle/goal-claim.js";

const claimSchema = z.strictObject({
  goalId: z.string().min(1),
  batchId: z.string().min(1),
  runId: z.string().min(1),
  generation: z.string().min(1),
  memberId: z.string().min(1),
  attemptId: z.string().min(1),
  holder: z.string().min(1),
  fence: z.number().int().positive(),
}) satisfies z.ZodType<GoalRunClaim>;

const receiptSchema = z.strictObject({
  stepKey: z.string().regex(/^[^\s\p{Cc}]{1,256}$/u),
  artifactRef: z.string().regex(/^[^\s\p{Cc}]{1,512}$/u),
  digest: z.string().regex(/^[^\s\p{Cc}]{1,128}$/u),
});

const outcomeSchema = z.discriminatedUnion("kind", [
  z.strictObject({ claim: claimSchema, kind: z.literal("unchanged") }),
  z.strictObject({ claim: claimSchema, kind: z.literal("draft"), receipt: receiptSchema }),
  z.strictObject({
    claim: claimSchema,
    kind: z.literal("wait"),
    reason: z.string().trim().min(1),
  }),
]);

type CurrentAttempt = {
  readonly claim: Readonly<z.infer<typeof claimSchema>>;
  readonly verifiedStep?: Readonly<z.infer<typeof receiptSchema>>;
};

const claimKeys = claimSchema.keyof().options;
const receiptKeys = receiptSchema.keyof().options;

/** Checks a handoff against the server's current attempt and independently verified step. */
export function validateReadOnlyOutcome(
  current: CurrentAttempt,
  candidate: unknown,
): z.infer<typeof outcomeSchema> {
  const parsed = outcomeSchema.safeParse(candidate);
  if (!parsed.success) {
    throw new ClientError("BAD_REQUEST", "The goal outcome is invalid.", "invalid_outcome");
  }

  const outcome = parsed.data;
  if (claimKeys.some((key) => outcome.claim[key] !== current.claim[key])) {
    throw new ClientError("CONFLICT", "The goal attempt has changed.", "stale_attempt");
  }

  if (outcome.kind === "draft") {
    const verified = current.verifiedStep;
    if (!verified || receiptKeys.some((key) => outcome.receipt[key] !== verified[key])) {
      throw new ClientError("CONFLICT", "The draft step has not been verified.", "unverified_step");
    }
  }

  return outcome;
}
