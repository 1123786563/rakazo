import type { JobPublisher } from "@rakazo/adapter-kit";
import { createResumeReplay } from "@rakazo/adapters/goal-replay";
import type { GoalCommand } from "@rakazo/contracts";
import { toGoalCommand } from "@rakazo/contracts";
import { ClientError } from "@rakazo/core";
import type { createGoalDb, GoalSession, PrismaClient } from "@rakazo/db";
import { ZodError } from "zod";
import { trialControlPort } from "./create.js";
import type { GoalTrial } from "./trial-access.js";

type Caller = GoalSession | null | undefined;
type ControlPorts = Pick<ReturnType<typeof createGoalDb>["goals"], "command" | "revise">;

function parse(caller: Caller, input: unknown) {
  if (!caller?.spaceId || !caller.userId)
    throw new ClientError("UNAUTHORIZED", "Sign in to manage goals");
  const session = { userId: caller.userId, spaceId: caller.spaceId };
  let intent: GoalCommand;
  try {
    intent = toGoalCommand(input);
  } catch (error) {
    if (error instanceof ZodError)
      throw new ClientError("BAD_REQUEST", "Invalid goal command", "BAD_REQUEST", { cause: error });
    throw error;
  }
  const { goalId, commandId, expectedRevision } = intent;
  return {
    session,
    intent,
    header: { goalId, commandId, expectedRevision: BigInt(expectedRevision) },
  };
}

/** The command journal owns the first decision. A later read may already be newer. */
export function createGoalControls(
  goals: ControlPorts,
  replay?: (session: GoalSession, goalId: string, revision: bigint) => Promise<void>,
) {
  return {
    async command(caller: Caller, input: unknown) {
      const { session, intent, header } = parse(caller, input);
      if (intent.op === "revise")
        throw new ClientError("BAD_REQUEST", "Use revise to change a goal");
      const { receipt } = await goals.command(session, { ...header, op: intent.op });
      if (intent.op === "resume" && receipt.phase === "idle")
        await replay?.(session, header.goalId, receipt.revision);
      return { code: receipt.code, revision: String(receipt.revision), phase: receipt.phase };
    },
    async revise(caller: Caller, input: unknown) {
      const { session, intent, header } = parse(caller, input);
      if (intent.op !== "revise") throw new ClientError("BAD_REQUEST", "Expected a goal revision");
      const { instruction, budgetSelection, sourceSelections, schedule } = intent.patch;
      if (instruction !== undefined || budgetSelection !== undefined || schedule != null) {
        throw new ClientError(
          "BAD_REQUEST",
          "Only source changes and clearing the schedule are supported",
        );
      }
      const patch = {
        ...(sourceSelections === undefined ? {} : { sourceSelections }),
        ...(schedule === null ? { schedule: null } : {}),
      };
      const result = await goals.revise(session, { ...header, patch });
      return { revision: String(result.revision), changedSources: result.changedSources };
    },
  };
}

/** Assemble the control handlers for a host that owns the goal wake runtime. */
export function createScheduledGoalControls(
  prisma: PrismaClient,
  jobs: Pick<JobPublisher, "enqueue" | "enqueueIn" | "cancelIn">,
  refreshNearestWake?: () => Promise<void>,
  trial?: GoalTrial,
) {
  return createGoalControls(
    trialControlPort(prisma, jobs, trial?.activation, refreshNearestWake),
    trial?.replay ? createResumeReplay(prisma, jobs, trial.replay) : undefined,
  );
}
