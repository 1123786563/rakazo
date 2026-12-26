import type {
  GoalAnswerCommand,
  GoalAnswerDeps,
  GoalAnswerOutcome,
  GoalAttemptStart,
} from "@rakazo/adapters";
import { submitGoalAnswer } from "@rakazo/adapters";
import { ClientError } from "@rakazo/core";
import type { PrismaClient } from "@rakazo/db";
import {
  contentEncryptionOf,
  runAsTenant,
  THREAD_LOCK_TRANSACTION_OPTIONS,
  withTransactionRetry,
} from "@rakazo/db";
import { publishGoalChangeIn } from "@rakazo/db/goal-read-position";

type GoalAnswerSession = Readonly<{ userId: string; spaceId: string }>;

export interface GoalAnswerRuntime {
  readonly goal?: { readonly startAttempt: (intent: GoalAttemptStart) => Promise<void> };
}

export type GoalAnswerSubmit = (
  session: GoalAnswerSession,
  command: GoalAnswerCommand,
) => Promise<GoalAnswerOutcome>;

/** The composition root uses this service to bind deps.goalAnswer. */
export function createGoalAnswerService({
  prisma,
  jobs,
  runtime,
}: {
  prisma: PrismaClient;
  jobs: GoalAnswerDeps["jobs"];
  runtime: GoalAnswerRuntime;
}): GoalAnswerSubmit {
  const deps: GoalAnswerDeps = {
    jobs,
    async prepareContentKeys(spaceId) {
      await contentEncryptionOf(prisma)?.ring.all(spaceId);
    },
    transaction: (session, work) =>
      runAsTenant(session, () => prisma.$transaction(work, THREAD_LOCK_TRANSACTION_OPTIONS)),
    publishPersonalChange: (session, membership) =>
      runAsTenant(session, () =>
        withTransactionRetry(() =>
          prisma.$transaction((tx) => publishGoalChangeIn(tx, membership)),
        ),
      ),
    startAttempt: async (intent) => {
      const goal = runtime.goal;
      if (!goal) throw new ClientError("FORBIDDEN", "Goal answers are disabled for this Space.");
      await goal.startAttempt(intent);
    },
  };
  return (session, command) => submitGoalAnswer(deps, session, command);
}

export function createGoalAnswer({ submit }: { submit: GoalAnswerSubmit }) {
  return async function answer(caller: GoalAnswerSession, input: GoalAnswerCommand) {
    const {
      goalId,
      runId,
      messageId,
      actionId,
      commandId,
      approvalVersion,
      previewDigest,
      decision,
    } = input;
    if (previewDigest.includes("\u0000")) {
      throw new ClientError("BAD_REQUEST", "Invalid approval preview digest");
    }
    const session = { userId: caller.userId, spaceId: caller.spaceId };
    const { receipt } = await submit(session, {
      goalId,
      runId,
      messageId,
      actionId,
      commandId,
      approvalVersion,
      previewDigest,
      decision,
    });
    return { runId: receipt.runId, decision: receipt.decision, pendingRevision: receipt.revision };
  };
}
