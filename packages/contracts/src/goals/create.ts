import * as z from "zod";
import { TimeZoneSchema } from "../account/preferences.js";
import { Id } from "../ids.js";

/** What the server verified this account may grant a goal. A capability nobody listed stays closed. */
const GoalCapabilitySchema = z.enum(["outbound"]);
export type GoalCapability = z.infer<typeof GoalCapabilitySchema>;

const WHOLE_MICROS = /^(0|[1-9][0-9]{0,18})$/;
const MAX_MICROS = 9223372036854775807n;

const unique = <T>(values: T[]): T[] => [...new Set(values)];
// Zod still runs a refinement after an earlier check failed, so this takes any value and never throws.
const wholeMicros = () =>
  z.string().refine((value) => {
    if (typeof value !== "string" || !WHOLE_MICROS.test(value)) return false;
    return BigInt(value) <= MAX_MICROS;
  }, "Use whole micros from 0 to 9223372036854775807");

/** The wire shape of a create request. It checks shape only; `normalizeCreateGoal` adds the capability check. */
export const CreateGoalInputSchema = z.strictObject({
  commandId: z.uuid(),
  botId: Id,
  threadId: Id,
  instruction: z.string().trim().min(1),
  sourceSelections: z.array(Id).transform(unique),
  policySelection: z.strictObject({
    /** Reading the selected sources and drafting privately. Nothing here writes to a source. */
    mode: z.literal("read"),
    /** Sending results to people outside the goal. Needs the outbound capability. */
    outbound: z.strictObject({ recipients: z.array(Id).min(1).transform(unique) }).optional(),
  }),
  budgetSelection: z.strictObject({
    capMicros: wholeMicros(),
    currency: z.string().regex(/^[A-Z]{3}$/),
  }),
  schedule: z.strictObject({
    zone: TimeZoneSchema,
    at: z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/),
  }),
});
export type CreateGoalInput = z.input<typeof CreateGoalInputSchema>;
export type CreateGoalIntent = z.output<typeof CreateGoalInputSchema>;

/**
 * Parses a create request into an intent that holds only what the caller explicitly chose. Throws
 * when the request hides a field or asks for a capability that is not available. Never writes to
 * `input`.
 */
export function normalizeCreateGoal(
  input: unknown,
  availableCapabilities: readonly GoalCapability[],
): CreateGoalIntent {
  const available = new Set(z.array(GoalCapabilitySchema).parse(availableCapabilities));
  return CreateGoalInputSchema.superRefine((intent, ctx) => {
    if (intent.policySelection.outbound && !available.has("outbound")) {
      ctx.addIssue({
        code: "custom",
        path: ["policySelection", "outbound"],
        message: "Outbound delivery needs the outbound capability",
      });
    }
  }).parse(input);
}
