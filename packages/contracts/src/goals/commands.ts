import * as z from "zod";
import { CreateGoalInputSchema } from "./create.js";

const MAX_REVISION = 9223372036854775807n;
const DECIMAL_REVISION = /^[1-9][0-9]{0,18}$/;
const fields = CreateGoalInputSchema.shape;

// Zod runs this only for strings, and BigInt throws on anything but whole digits, so test first.
const expectedRevision = z
  .string()
  .refine(
    (value) => DECIMAL_REVISION.test(value) && BigInt(value) <= MAX_REVISION,
    "Use a revision from 1 to 9223372036854775807",
  );

const header = {
  goalId: z.uuid(),
  commandId: z.uuid(),
  expectedRevision,
};

const controlCommand = z.strictObject({
  ...header,
  op: z.enum(["pause", "resume", "stop"]),
});

const revisionCommand = z
  .strictObject({
    ...header,
    op: z.literal("revise"),
    instruction: fields.instruction.optional(),
    sourceSelections: fields.sourceSelections.optional(),
    budgetSelection: fields.budgetSelection.optional(),
    /** null removes the schedule, while leaving it out keeps the current one. */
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

const goalCommand = z.discriminatedUnion("op", [controlCommand, revisionCommand]);

export type GoalControlCommand = z.output<typeof controlCommand>;
type Revision = z.output<typeof revisionCommand>;

/** The fields a revise changes. Omitted keys are left untouched; schedule null clears it. */
export type GoalRevisionPatch = Omit<Revision, keyof GoalControlCommand>;

export type GoalRevisionCommand = Omit<GoalControlCommand, "op"> & {
  op: "revise";
  patch: GoalRevisionPatch;
};

export type GoalCommand = GoalControlCommand | GoalRevisionCommand;

/** The command the server runs for one user intent. Retries of the same intent keep its commandId. */
export function toGoalCommand(intent: unknown): GoalCommand {
  const command = goalCommand.parse(intent);
  if (command.op !== "revise") return command;
  const patch: GoalRevisionPatch = {};
  if (command.instruction !== undefined) patch.instruction = command.instruction;
  if (command.sourceSelections !== undefined) patch.sourceSelections = command.sourceSelections;
  if (command.budgetSelection !== undefined) patch.budgetSelection = command.budgetSelection;
  if (command.schedule !== undefined) patch.schedule = command.schedule;
  return {
    goalId: command.goalId,
    commandId: command.commandId,
    expectedRevision: command.expectedRevision,
    op: "revise",
    patch,
  };
}
