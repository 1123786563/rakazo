import { stableJsonValue } from "./approval-effect-key.js";

type GoalIntentInput = {
  botId: string;
  threadId: string;
  instruction: string;
  sourceSelections: string[];
  policySelection: Record<string, unknown>;
  budgetSelection: { capMicros: string; [key: string]: unknown };
  schedule: Record<string, unknown>;
} & Record<string, unknown>;

export function canonicalGoalIntent(validated: GoalIntentInput): string {
  return stableJsonValue({
    ...validated,
    sourceSelections: [...new Set(validated.sourceSelections)].sort(),
  });
}
