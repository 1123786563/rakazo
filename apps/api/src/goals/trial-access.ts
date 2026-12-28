import type { GoalReplayReader } from "@rakazo/adapters/goal-replay";
import type { GoalCapability } from "@rakazo/core";
import { canStartGoal } from "@rakazo/core";
import type { TrialActivation } from "./create.js";

type RuntimeInputs = Parameters<typeof import("@rakazo/adapters").createRunRuntime>[2];
type GoalRuntimeOptions = NonNullable<RuntimeInputs["goalRecoveryOptions"]>;

export interface GoalTrial extends TrialReports {
  readonly checkReceipt?: ReturnType<
    typeof import("@rakazo/adapters").createRunRuntime
  >["checkGoalReceipt"];
  readonly replay?: GoalReplayReader;
  readonly readOnlyGoal?: Omit<NonNullable<RuntimeInputs["readOnlyGoal"]>, "spaceId">;
  readonly tools?: GoalRuntimeOptions["tools"];
  readonly activation?: TrialActivation;
  readonly authorizeQuoteRoutine?: (target: {
    spaceId: string;
    userId: string;
    botId: string;
    url: string;
  }) => boolean;
}

export interface TrialReports {
  readonly spaceId: string;
  readonly required: number;
  readonly producers: readonly GoalCapability[];
  readonly consumers: {
    readonly api: readonly GoalCapability[];
    readonly worker: readonly GoalCapability[];
  };
}

export function goalTrialAllowsSpace(trial: TrialReports | undefined, spaceId: string) {
  return (
    !!trial?.consumers.api?.length &&
    !!trial.consumers.worker?.length &&
    canStartGoal({ trial: trial.spaceId === spaceId, required: trial.required }, trial.producers, [
      ...trial.consumers.api,
      ...trial.consumers.worker,
    ]).allowed
  );
}
