import type { JobPublisher } from "@rakazo/adapter-kit";
import type { Prisma } from "@rakazo/db";
import type { FollowUpTimer, FollowUpWake, FollowUpWakes } from "./timer.js";
import { createGoalTimers } from "./timer.js";

function matchesRegistration(wake: FollowUpWake, registration: FollowUpWake | undefined): boolean {
  return (
    registration !== undefined &&
    registration.goalId === wake.goalId &&
    registration.timerId === wake.timerId &&
    registration.version === wake.version &&
    registration.scheduledFor.getTime() === wake.scheduledFor.getTime()
  );
}

export function createGoalActivation(
  jobs: Pick<JobPublisher, "enqueueIn" | "cancelIn">,
  wakes: Pick<FollowUpWakes, "register">,
  now: () => Date = () => new Date(),
) {
  return {
    armInitialGoalIn(tx: Prisma.TransactionClient, timer: FollowUpTimer, firstAt: Date) {
      const snapshot = new Date(now().getTime());
      return createGoalTimers(jobs, () => snapshot).armFollowUpIn(tx, timer, "0", firstAt);
    },

    // The caller invokes this after commit and supplies a fresh, tenant-scoped read each time.
    async registerGoalActivation(
      wake: FollowUpWake,
      readRegistration: (wake: FollowUpWake) => Promise<FollowUpWake | undefined>,
    ): Promise<FollowUpWake | undefined> {
      if (!matchesRegistration(wake, await readRegistration(wake))) return undefined;
      wakes.register(wake);
      const registration = await readRegistration(wake);
      return matchesRegistration(wake, registration) ? registration : undefined;
    },
  };
}
