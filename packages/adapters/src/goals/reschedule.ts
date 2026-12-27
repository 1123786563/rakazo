import type { JobPublisher } from "@rakazo/adapter-kit";
import type { createGoalDb } from "@rakazo/db";
import { runAsSystemInTransaction } from "@rakazo/db";
import type { FollowUpWake } from "./timer.js";
import { createGoalTimers } from "./timer.js";

type Continuation = NonNullable<Parameters<typeof createGoalDb<FollowUpWake | undefined>>[1]>;
type RescheduleIn = Continuation["afterControlIn"];

/** Rearm the remaining timers in the accepted control transaction and refresh from committed state. */
export function createGoalReschedule(
  jobs: Pick<JobPublisher, "enqueueIn" | "cancelIn">,
  refreshNearestWake: () => Promise<void>,
) {
  const { armFollowUpIn } = createGoalTimers(jobs);

  const rescheduleIn: RescheduleIn = async (tx, controlReceipt, activeTimers) => {
    const [first] = activeTimers;
    if (!first) return undefined;

    if (controlReceipt.kind === "revise" && controlReceipt.changedSources.length === 0) {
      const { goalId, timerId, version, scheduledFor } = first;
      return { goalId, timerId, version, scheduledFor };
    }

    // A source change increments the goal-wide grant epoch, including for unchanged timers.
    return runAsSystemInTransaction(tx, "rearm timers for an accepted goal control", async () => {
      let nearest: FollowUpWake | undefined;
      for (const timer of activeTimers) {
        const wake = await armFollowUpIn(tx, timer, timer.version, timer.scheduledFor);
        nearest ??= wake;
      }
      return nearest;
    });
  };

  return { rescheduleIn, refreshAfterCommit: refreshNearestWake };
}
