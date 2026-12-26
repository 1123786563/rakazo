import type { JobPublisher } from "@rakazo/adapter-kit";
import type { AppliedGoalChange, Prisma } from "@rakazo/db";
import { accountDeactivated, runAsSystemInTransaction } from "@rakazo/db";
import { createGoalBackups } from "./backup.js";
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

    // Only a committed read-only activation can carry its original appointment across a
    // pause/resume pair. Changing the source or revoking an additional grant breaks the pair.
    async afterControlIn(tx: Prisma.TransactionClient, change: AppliedGoalChange) {
      const { goalId } = change;
      return runAsSystemInTransaction(tx, "maintain a trial goal's first appointment", async () => {
        const rows = await tx.$queryRaw<
          Array<
            FollowUpTimer & {
              version: string;
              scheduledFor: Date;
              spaceId: string;
              userId: string;
              state: string;
              resumable: boolean;
            }
          >
        >`
          SELECT t."goalId",t."timerId",t.zone,t.version::text,t.state,
            t."dueAt" AT TIME ZONE 'UTC' AS "scheduledFor",g."spaceId",g."ownerId" AS "userId",
            (g.phase='idle' AND g."policyRef"='read' AND t.state='armed' AND s.enabled
              AND s."routineId" IS NULL AND t."sourceEpoch"=s.epoch
              AND t."bindingRef"=s."bindingRef" AND t."snapshotVersion"=t.version
              AND t."grantEpoch"=g."grantEpoch"-2
              AND (g."endsAt" IS NULL OR g."endsAt">(GREATEST(clock_timestamp(),t."dueAt") AT TIME ZONE 'UTC'))
              AND EXISTS (SELECT 1 FROM connections c
                WHERE c.id=s."bindingRef" AND c."spaceId"=g."spaceId" AND c.status='connected'
                AND (c."userId" IS NULL OR c."userId"=g."ownerId") FOR SHARE)
            ) AS resumable
          FROM goals g JOIN goal_journal j ON j."goalId"=g.id
            AND j."commandKey"='activate:'||g."creationKey" AND j."inputHash"=g."creationHash"
            AND j.disposition='applied' AND j."actorKind"='member' AND length(trim(j."subjectRef"))>0
          JOIN goal_timers t ON t."goalId"=g.id AND t.state IN ('armed','cancelled')
            AND j.reason=to_char(t."dueAt" AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')
          JOIN goal_sources s ON s."goalId"=g.id AND s."sourceId"=t."timerId"
          WHERE g.id=${goalId}
          ORDER BY t."timerId" FOR UPDATE OF s,t
        `;
        const resume = change.kind === "command" && change.op === "resume" && change.wake;
        for (const timer of rows) {
          if (change.kind === "revise" && !change.changedSources.length && timer.state === "armed")
            continue;
          if (
            resume &&
            rows.length === 1 &&
            timer.resumable &&
            !(await accountDeactivated(tx, timer.userId))
          ) {
            const wake = await createGoalTimers(jobs, now).armFollowUpIn(
              tx,
              timer,
              timer.version,
              timer.scheduledFor,
            );
            return { wake, scope: { spaceId: timer.spaceId, userId: timer.userId } };
          }
          await createGoalBackups(jobs, now).releaseIn(
            tx,
            "timer",
            `${goalId}/${timer.timerId}`,
            timer.version,
          );
        }
        return undefined;
      });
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
