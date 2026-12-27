import type { GoalJobStage, JobPublisher } from "@rakazo/adapter-kit";
import type { NoWork, Prisma } from "@rakazo/db";
import { openBatchIn } from "@rakazo/db";
import { createGoalBackups } from "./backup.js";

const ATTEMPT_TIMEOUT_SECONDS = 300; // the running lease of an attempt
const BACKUP_MARGIN_SECONDS = 30; // plan margin; due = now + 330 s

/** What starting a batch needs: the goal, the event that arrived, its generation and stage. */
export interface StartBatchInput {
  readonly goalId: string;
  readonly eventKey: string;
  readonly generation: string;
  readonly stage: GoalJobStage;
}

/** What the caller does once its transaction commits: confirm the event, then wake the local run. */
export interface StartBatchAfterCommit {
  readonly confirm: { readonly goalId: string; readonly eventKey: string };
  readonly wakeRun: string;
}

/** The batch opened in the caller's transaction, with the key of the backup that covers its run. */
export interface StartBatch {
  readonly runId: string;
  readonly backupKey: string;
  readonly afterCommit: StartBatchAfterCommit;
}

export type StartBatchResult = StartBatch | NoWork;

/**
 * Binds opening a goal batch and the backup that takes its run over, so the two commit or roll
 * back together. The caller opens the transaction and calls `lockGoalForWork(tx, goalId)`, then
 * `receiveIn(...)`, then `startBatchIn(tx, inputs)`; after the commit it acts on `afterCommit`.
 * Nothing here enqueues outside `tx`, schedules `run.continue`, touches the network or confirms
 * the event: those stay after the commit, driven by `afterCommit`.
 */
export function createStartBatch(
  jobs: Pick<JobPublisher, "enqueueIn" | "cancelIn">,
  now: () => Date = () => new Date(),
): {
  startBatchIn(tx: Prisma.TransactionClient, inputs: StartBatchInput): Promise<StartBatchResult>;
} {
  const backups = createGoalBackups(jobs, now);
  return {
    /**
     * Opens the goal's next batch in `tx` and registers, in the same transaction, the
     * `goal.recover` backup of the opened run: its work id is the run's id, its generation the
     * one named and its due time the attempt's lease plus the margin after `now`. A goal that
     * may not work answers `noWork` unchanged and writes neither a batch nor a backup. A blank
     * event key is refused before anything is read. A refusal or failure of the backup raises
     * out of `tx`: the caller must let the error escape its transaction callback so the Task,
     * the Run, the batch and the receipt roll back together.
     */
    async startBatchIn(tx, inputs) {
      if (typeof inputs.eventKey !== "string" || inputs.eventKey === "") {
        throw new TypeError("Starting a batch needs an event key");
      }
      const batch = await openBatchIn(tx, inputs.goalId, inputs.generation, {
        separateQuotes: true,
      });
      if (batch.code === "noWork") return batch;
      const backupKey = await backups.coverIn(
        tx,
        inputs.stage,
        batch.runId,
        inputs.generation,
        ATTEMPT_TIMEOUT_SECONDS,
        BACKUP_MARGIN_SECONDS,
      );
      return {
        runId: batch.runId,
        backupKey,
        afterCommit: {
          confirm: { goalId: inputs.goalId, eventKey: inputs.eventKey },
          wakeRun: batch.runId,
        },
      };
    },
  };
}
