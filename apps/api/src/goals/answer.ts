import { ClientError } from "@rakazo/core";
// Temporary C28 types. Once C28 lands, import submitGoalAnswer and the needed types by name
// from @rakazo/adapters and bind its deps at the composition root.
export type GoalAnswerSession = { userId: string; spaceId: string };

export type GoalAnswerCommand = {
  goalId: string;
  commandId: string;
  runId: string;
  messageId: string;
  actionId: string;
  approvalVersion: string;
  previewDigest: string;
  decision: "approve" | "deny";
};

export type GoalAnswerReceipt = Pick<
  GoalAnswerCommand,
  "goalId" | "commandId" | "runId" | "messageId" | "actionId" | "decision"
> & { revision: string };

export type GoalAnswerOutcome = { receipt: GoalAnswerReceipt };

export type GoalAnswerSubmit = (
  session: GoalAnswerSession,
  command: GoalAnswerCommand,
) => Promise<GoalAnswerOutcome>;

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
