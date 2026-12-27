import type { JobPublisher } from "@rakazo/adapter-kit";
import type { PrismaClient } from "@rakazo/db";
import { goalWebhookForTrial } from "../webhooks/webhook.js";
import type { TrialActivation } from "./create.js";
import type { GoalTrial } from "./trial-access.js";

export type GoalTrialConfig = Omit<GoalTrial, "activation"> & {
  readonly activation?: Pick<TrialActivation, "authorize">;
  readonly quoteSubscriptionFor?: Parameters<
    typeof import("@rakazo/adapters").createRunRuntime
  >[2]["quoteSubscriptionFor"];
};

/** Only a trial with complete producer and consumer reports can wake or recover work. */
export function configureGoalTrial(
  trial: GoalTrialConfig | undefined,
  prisma: PrismaClient,
  jobs: JobPublisher,
) {
  const webhook = goalWebhookForTrial(trial, prisma, jobs);
  const enabled = webhook && trial;
  return {
    webhook,
    runtime: {
      goalRecoveryEnabled: !!enabled,
      quoteSubscriptionFor: enabled?.quoteSubscriptionFor,
      readOnlyGoal: enabled?.readOnlyGoal
        ? { ...enabled.readOnlyGoal, spaceId: enabled.spaceId }
        : undefined,
      goalRecoveryOptions: enabled
        ? {
            spaceId: enabled.spaceId,
            tools: enabled.tools?.spaceId === enabled.spaceId ? enabled.tools : undefined,
          }
        : undefined,
    },
    router(register: TrialActivation["register"]): GoalTrial | undefined {
      if (!trial) return;
      const { activation } = trial;
      return {
        ...trial,
        authorizeQuoteRoutine: enabled?.quoteSubscriptionFor
          ? trial.authorizeQuoteRoutine?.bind(trial)
          : undefined,
        activation: activation && {
          async authorize(scope, intent) {
            const grant = await activation.authorize(scope, intent);
            return grant?.budget?.quoteSources && !enabled?.quoteSubscriptionFor ? null : grant;
          },
          register,
        },
      };
    },
  };
}
