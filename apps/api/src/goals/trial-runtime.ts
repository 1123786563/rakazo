import type { JobPublisher } from "@rakazo/adapter-kit";
import type { PrismaClient } from "@rakazo/db";
import { goalWebhookForTrial } from "../webhooks/webhook.js";
import type { TrialActivation } from "./create.js";
import type { GoalTrial } from "./trial-access.js";

type RuntimeOptions = Parameters<typeof import("@rakazo/adapters").createRunRuntime>[2];

export type GoalTrialConfig = Omit<GoalTrial, "activation" | "checkReceipt"> & {
  readonly activation?: Pick<TrialActivation, "authorize">;
  readonly quoteSubscriptionFor?: RuntimeOptions["quoteSubscriptionFor"];
  /** Read a previous attempt on the owner's request. No new delivery is authorized. */
  readonly receiptLookup?: RuntimeOptions["goalDeliveryReceiptLookup"];
};

/** A closed trial can retain an explicit receipt reader, never a second sender. */
export function configureGoalTrial(
  trial: GoalTrialConfig | undefined,
  prisma: PrismaClient,
  jobs: JobPublisher,
) {
  const webhook = goalWebhookForTrial(trial, prisma, jobs);
  const enabled = webhook && trial;
  const drain =
    trial &&
    !enabled &&
    trial.spaceId &&
    trial.required === 1 &&
    trial.consumers.api?.length &&
    trial.consumers.api.every((api) => api?.supported?.includes(trial.required))
      ? trial.receiptLookup
      : undefined;
  return {
    webhook,
    runtime: {
      goalReceiptDrain:
        drain && trial ? { spaceId: trial.spaceId, lookupReceipt: drain } : undefined,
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
    router(
      register: TrialActivation["register"],
      checkReceipt: GoalTrial["checkReceipt"],
    ): GoalTrial | undefined {
      if (!trial) return;
      const { activation, receiptLookup: _receipts, ...reports } = trial;
      return {
        ...reports,
        checkReceipt: drain ? checkReceipt : undefined,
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
