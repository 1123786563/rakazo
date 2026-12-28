import type { GoalAnswerCommand, GoalAnswerDeps } from "@rakazo/adapters";
import { submitGoalAnswer } from "@rakazo/adapters";
import { ClientError } from "@rakazo/core";
import type { GoalSession, PrismaClient } from "@rakazo/db";
import { contentEncryptionOf, runAsTenant, THREAD_LOCK_TRANSACTION_OPTIONS } from "@rakazo/db";

export async function answerGoal(
  prisma: PrismaClient,
  jobs: GoalAnswerDeps["jobs"],
  attempts: Pick<GoalAnswerDeps, "startAttempt" | "approvalScope">,
  session: GoalSession,
  command: GoalAnswerCommand,
) {
  if (
    [command.runId, command.messageId, command.actionId, command.previewDigest].some((value) =>
      value.includes("\u0000"),
    )
  ) {
    throw new ClientError("BAD_REQUEST", "Invalid approval card.");
  }
  const { receipt } = await submitGoalAnswer(
    {
      jobs,
      approvalScope: attempts.approvalScope,
      async prepareContentKeys(spaceId) {
        await contentEncryptionOf(prisma)?.ring.all(spaceId);
      },
      transaction: (scope, work) =>
        runAsTenant(scope, () => prisma.$transaction(work, THREAD_LOCK_TRANSACTION_OPTIONS)),
      startAttempt: (intent) => attempts.startAttempt(intent),
    },
    session,
    command,
  );
  return { runId: receipt.runId, decision: receipt.decision, pendingRevision: receipt.revision };
}
