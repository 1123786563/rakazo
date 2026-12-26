import type { ModelCallObserver } from "@rakazo/adapter-kit";
import { ModelBudgetWaitError } from "./model-budget.js";

/** Why a model call cannot go ahead; never read an unknown amount as zero. */
export type BudgetWaitReason = "exhausted" | "unpriced" | "unknown_usage";

/** A wait names its reason; `retryAt` is the one time to resume, present only when it can help. */
export type BudgetWait = {
  readonly wait: BudgetWaitReason;
  readonly retryAt?: string;
};

function reasonOf(value: unknown): BudgetWaitReason {
  if (value === "exhausted" || value === "unpriced" || value === "unknown_usage") return value;
  throw new TypeError("A budget wait is exhausted, unpriced or unknown_usage");
}

function windowOf(value: unknown): string {
  const instant = typeof value === "string" ? new Date(value) : undefined;
  if (instant === undefined || Number.isNaN(instant.getTime())) {
    throw new TypeError("A next authorized window is an instant in UTC");
  }
  // With or without milliseconds is the same instant; another offset, a rollover or loose text is not.
  const canonical = instant.toISOString();
  if (canonical !== value && `${canonical.slice(0, 19)}Z` !== value) {
    throw new TypeError("A next authorized window is an instant in UTC");
  }
  return value as string;
}

/**
 * Decides why a model call waits and, only when an authorized window can end that wait, the
 * single time to resume. A used-up window waits for the next authorized one; with none, the call
 * stays waiting and nothing is topped up. A missing price or usage not yet reconciled keeps its
 * reason even when a later window exists: a window adds no price and does not clear an earlier
 * window's unknown cost. It only decides, registering no clock; the caller schedules `retryAt`.
 */
export function budgetWait(reason: BudgetWaitReason, nextAuthorizedWindow?: string): BudgetWait {
  const wait = reasonOf(reason);
  const retryAt = nextAuthorizedWindow === undefined ? undefined : windowOf(nextAuthorizedWindow);
  if (wait !== "exhausted" || retryAt === undefined) return Object.freeze({ wait });
  return Object.freeze({ wait, retryAt });
}

interface BudgetResumeIntent {
  key: string;
  retryAt: string;
}

/** The caller supplies authorized window facts and a durable, idempotent registration. */
export function withBudgetWait(
  observer: ModelCallObserver,
  resume: {
    authorizedWindow: () => Promise<BudgetResumeIntent | null>;
    register: (intent: BudgetResumeIntent) => Promise<void>;
  },
): ModelCallObserver {
  return {
    ...observer,
    async beforeCall(call) {
      try {
        return await observer.beforeCall(call);
      } catch (error) {
        if (!(error instanceof ModelBudgetWaitError) || error.reason !== "budget_wait") throw error;
        const window = await resume.authorizedWindow();
        const wait = budgetWait("exhausted", window?.retryAt);
        if (window && wait.retryAt) {
          await resume.register({ key: window.key, retryAt: wait.retryAt });
        }
        throw Object.assign(error, { budgetWait: wait });
      }
    },
  };
}
