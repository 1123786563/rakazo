import type { GoalJobStage, JobPublisher, JobTransaction } from "@rakazo/adapter-kit";
import { goalJobKey } from "@rakazo/adapter-kit";

function finiteSecondsOf(value: number, label: string): number {
  if (!Number.isFinite(value)) {
    throw new TypeError(`${label} is a finite number of seconds`);
  }
  return value * 1000;
}

function instantOf(value: Date, label: string): Date {
  if (Number.isNaN(value.getTime())) {
    throw new TypeError(`${label} is a valid Date`);
  }
  return value;
}

/**
 * The backup jobs of goal work stages, bound once to `jobs` (and a clock) so callers only pass
 * `tx`, the stage, the work id and the generation. Import with `../goals/backup.js` (from
 * `runs/...`) or `./backup.js` (from `goals/`).
 */
export function createGoalBackups(
  jobs: Pick<JobPublisher, "enqueueIn" | "cancelIn">,
  now: () => Date = () => new Date(),
) {
  return {
    /**
     * Registers, in `tx`, the `goal.recover` job that re-reads one stage of one work id's one
     * generation after `timeout` plus `margin` seconds, measured from `now` (the plan's
     * `timeoutSeconds` and `marginSeconds`). The backup stays on the default unnamed queue so
     * one held job never delays another goal's backup.
     *
     * The key names stage, work id and generation: covering again replaces that generation's
     * backup (resetting `run_at`, `attempts` and its error), another stage or generation is
     * another key. Pass `timeout` 0 to protect a base instant plus `margin` alone. Nothing is
     * queued when `tx` rolls back. Refusals (bad tuple, non-finite durations, invalid clock) are
     * `TypeError`s raised before anything is written.
     */
    async coverIn(
      tx: JobTransaction,
      stage: GoalJobStage,
      workId: string,
      generation: string,
      timeout: number,
      margin: number,
    ): Promise<string> {
      const spanMs = finiteSecondsOf(timeout, "timeout") + finiteSecondsOf(margin, "margin");
      const { key, payload } = goalJobKey({ stage, workId, generation });
      const dueAt = new Date(instantOf(now(), "now").getTime() + spanMs);
      if (Number.isNaN(dueAt.getTime())) {
        throw new TypeError("The backup's due time is out of range");
      }
      await jobs.enqueueIn(tx, {
        name: "goal.recover",
        payload,
        replaceKey: key,
        availableAt: dueAt,
      });
      return key;
    },

    /**
     * Brings this generation's backup due at the current time for a failure known to have run
     * nothing (never for an external effect whose outcome is uncertain). Only this stage,
     * work id and generation's key is replaced.
     */
    async dueNowIn(
      tx: JobTransaction,
      stage: GoalJobStage,
      workId: string,
      generation: string,
    ): Promise<string> {
      const { key, payload } = goalJobKey({ stage, workId, generation });
      const at = instantOf(now(), "now");
      await jobs.enqueueIn(tx, {
        name: "goal.recover",
        payload,
        replaceKey: key,
        availableAt: new Date(at.getTime()),
      });
      return key;
    },

    /**
     * Deletes exactly this stage, work id and generation's backup in `tx`, when the work
     * finishes normally or hands over to a successor generation that already has its own
     * backup. Never deletes by work id or key prefix.
     */
    async releaseIn(
      tx: JobTransaction,
      stage: GoalJobStage,
      workId: string,
      generation: string,
    ): Promise<void> {
      const { key } = goalJobKey({ stage, workId, generation });
      await jobs.cancelIn(tx, key);
    },
  };
}
