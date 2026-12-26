import { canStartGoal } from "@rakazo/core";
import type { GoalTrial } from "../routes/goals.js";

export function goalTrialAllowsSpace(trial: GoalTrial | undefined, spaceId: string): boolean {
  return (
    !!trial &&
    canStartGoal(
      { trial: trial.spaceId === spaceId, required: trial.required },
      trial.producers,
      trial.consumers,
    ).allowed
  );
}
