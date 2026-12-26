import { goalJobKey } from "@rakazo/adapter-kit";
import type { GoalAnswerReceipt, GoalAnswerSession, GoalResumeIntent, Prisma } from "@rakazo/db";
import { commitGoalAnswerRunInput, withTransactionRetry } from "@rakazo/db";
import { getLogger } from "@rakazo/logging";

export interface GoalAnswerCommand {
  readonly goalId: string;
  readonly runId: string;
  readonly messageId: string;
  readonly actionId: string;
  readonly commandId: string;
  readonly approvalVersion: string;
  readonly previewDigest: string;
  readonly decision: "approve" | "deny";
}

export interface GoalAnswerOutcome {
  readonly receipt: GoalAnswerReceipt;
}

type Session = Readonly<{ spaceId: string; userId: string }>;
type WakeIntent = Pick<GoalResumeIntent, "runId" | "batchId" | "generation" | "backupKey">;

export interface GoalAnswerDeps {
  readonly prepareContentKeys: (spaceId: string) => Promise<void>;
  readonly transaction: <T>(
    session: Session,
    work: (tx: Prisma.TransactionClient) => Promise<T>,
  ) => Promise<T>;
  readonly publishPersonalChange: (
    session: Session,
    membership: { spaceId: string; memberId: string },
  ) => Promise<void>;
  /** Directly claims and starts the original run using the same path as recovery. */
  readonly startAttempt: (intent: WakeIntent) => Promise<void>;
  readonly jobs: GoalAnswerSession["jobs"];
}

export async function submitGoalAnswer(
  deps: GoalAnswerDeps,
  session: Session,
  command: GoalAnswerCommand,
): Promise<GoalAnswerOutcome> {
  await deps.prepareContentKeys(session.spaceId);
  const { receipt, resume } = await withTransactionRetry(() =>
    deps.transaction(session, (tx) =>
      commitGoalAnswerRunInput(tx, { ...session, jobs: deps.jobs, goalJobKey }, command),
    ),
  );
  if (resume) await afterAnswerCommit(deps, session, resume);
  return { receipt };
}

async function afterAnswerCommit(deps: GoalAnswerDeps, session: Session, resume: GoalResumeIntent) {
  const { spaceId, memberId, runId, batchId, generation, backupKey } = resume;
  await Promise.all([
    (async () => {
      try {
        await deps.publishPersonalChange(session, { spaceId, memberId });
      } catch (error) {
        getLogger().error("goal answer signal failed", error, { "run.id": runId });
      }
    })(),
    (async () => {
      try {
        await deps.startAttempt({ runId, batchId, generation, backupKey });
      } catch (error) {
        getLogger().error("goal answer wake failed", error, { "run.id": runId });
      }
    })(),
  ]);
}
