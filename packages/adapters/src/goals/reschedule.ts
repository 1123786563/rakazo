import type { JobPublisher } from "@rakazo/adapter-kit";
import type { createGoalDb } from "@rakazo/db";
import { runAsSystemInTransaction } from "@rakazo/db";
import { createGoalBackups } from "./backup.js";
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
  const backups = createGoalBackups(jobs);

  const rescheduleIn: RescheduleIn = async (tx, change, activeTimers) => {
    const [first] = activeTimers;
    if (first && change.kind === "revise" && change.changedSources.length === 0) {
      const { goalId, timerId, version, scheduledFor } = first;
      return { goalId, timerId, version, scheduledFor };
    }

    const { goalId } = change;
    const review = change.kind === "command" && change.review !== undefined;
    return runAsSystemInTransaction(tx, "reschedule accepted goal controls", async () => {
      // Only the accepted control may advance the grant. Never carry a timer across a rebind.
      const rows = await tx.$queryRaw<
        Array<{ timerId: string; version: string; eligible: boolean }>
      >`
        SELECT t."timerId", t.version::text,
          (t.state = 'armed' AND s.enabled AND t."snapshotVersion" = t.version
            AND t."grantEpoch" = g."grantEpoch" - 1 AND t."sourceEpoch" = s.epoch
            AND t."bindingRef" = s."bindingRef"
            AND EXISTS (SELECT 1 FROM connections c WHERE c.id = s."bindingRef"
              AND c."spaceId" = g."spaceId" AND (c."userId" IS NULL OR c."userId" = g."ownerId")
              AND c.status = 'connected' FOR SHARE)) IS TRUE AS eligible
        FROM goal_timers t
        JOIN goals g ON g.id = t."goalId"
        JOIN goal_sources s ON s."goalId" = t."goalId" AND s."sourceId" = t."timerId"
        WHERE t."goalId" = ${goalId} AND t.state IN ('armed', 'cancelled')
        ORDER BY t."timerId" FOR UPDATE OF s,t`;
      const eligible = new Set(
        rows.filter((timer) => !review && timer.eligible).map((timer) => timer.timerId),
      );
      const retired = rows.filter((timer) => !eligible.has(timer.timerId));
      if (retired.length) {
        await tx.goalTimer.updateMany({
          where: { goalId, state: "armed", timerId: { in: retired.map((timer) => timer.timerId) } },
          data: { state: "cancelled" },
        });
        for (const timer of retired) {
          await backups.releaseIn(tx, "timer", `${goalId}/${timer.timerId}`, timer.version);
        }
      }
      let nearest: FollowUpWake | undefined;
      for (const timer of activeTimers) {
        if (!eligible.has(timer.timerId)) continue;
        const wake = await armFollowUpIn(tx, timer, timer.version, timer.scheduledFor);
        nearest ??= wake;
      }
      return nearest;
    });
  };

  return { rescheduleIn, refreshAfterCommit: refreshNearestWake };
}
