import { goalJobKey } from "@rakazo/adapter-kit";
import type { GoalAnswerReceipt, GoalAnswerSession, GoalResumeIntent, Prisma } from "@rakazo/db";
import { commitGoalAnswerRunInput, publishGoalChangeIn, withTransactionRetry } from "@rakazo/db";
import { getLogger } from "@rakazo/logging";

type GoalAttemptStart = Pick<GoalResumeIntent, "runId" | "batchId" | "generation" | "backupKey">;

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

export interface GoalAnswerDeps {
  readonly approvalScope?: GoalAnswerSession["approvalScope"];
  readonly prepareContentKeys: (spaceId: string) => Promise<void>;
  readonly transaction: <T>(
    session: Session,
    work: (tx: Prisma.TransactionClient) => Promise<T>,
  ) => Promise<T>;
  /** Directly claims and starts the original run using the same path as recovery. */
  readonly startAttempt: (intent: GoalAttemptStart) => Promise<void>;
  readonly jobs: GoalAnswerSession["jobs"];
}

export async function submitGoalAnswer(
  deps: GoalAnswerDeps,
  session: Session,
  command: GoalAnswerCommand,
): Promise<GoalAnswerOutcome> {
  await deps.prepareContentKeys(session.spaceId);
  const { receipt, resume } = await withTransactionRetry(() =>
    deps.transaction(session, async (tx) => {
      await tx.$executeRaw`SELECT set_config('rakazo.answer_signal_after_commit', ${command.goalId.toLowerCase()}, true)`;
      return commitGoalAnswerRunInput(
        tx,
        { ...session, approvalScope: deps.approvalScope, jobs: deps.jobs, goalJobKey },
        command,
      );
    }),
  );
  if (resume) await afterAnswerCommit(deps, session, resume);
  return { receipt };
}

async function afterAnswerCommit(deps: GoalAnswerDeps, session: Session, resume: GoalResumeIntent) {
  const { runId, batchId, generation, backupKey } = resume;
  try {
    await deps.transaction(session, (tx) =>
      publishGoalChangeIn(tx, { spaceId: resume.spaceId, memberId: resume.memberId }),
    );
  } catch (error) {
    getLogger().error("goal answer notification failed", error, { "run.id": runId });
  }
  try {
    await deps.startAttempt({ runId, batchId, generation, backupKey });
  } catch (error) {
    getLogger().error("goal answer wake failed", error, { "run.id": runId });
  }
}
