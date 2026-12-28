import type { ClosedBatch, Prisma } from "@rakazo/db";
import { GoalHandoffConflictError, runAsSystemInTransaction } from "@rakazo/db";
import type { GroupDecision } from "../../goals/approved-attempt.js";
import {
  groupDecisionDeclined,
  readGroupDecision,
  settleUnsentGroupIn,
} from "../../goals/approved-attempt.js";
import { lockReadableApprovalGroupIn } from "../../goals/approved-group-tool.js";
import { createGoalBackups } from "../../goals/backup.js";
import { claimedToolBackup } from "../../goals/dispatch-permission.js";
import { createHandoff } from "../../goals/handoff.js";
import { recordToolReceiptIn } from "../../goals/tool-receipt.js";
import type { GoalTrialDeps, RunHold } from "../lifecycle/run-attempt.js";
import { bindRunShutdown, readableGoalBatch } from "../lifecycle/run-attempt.js";
import { applyApprovedTool } from "../tools/run-tools.js";
import { wakeRun } from "../wakeups/wake-run.js";

function sameDecision(original: GroupDecision, current: GroupDecision) {
  return (
    current.goalId === original.goalId &&
    current.generation === original.generation &&
    current.batchId === original.batchId &&
    current.messageId === original.messageId &&
    current.actionId === original.actionId &&
    current.effectId === original.effectId &&
    current.requestHash === original.requestHash
  );
}

export async function runApprovedGroupAttempt(
  hold: RunHold,
  group: NonNullable<GoalTrialDeps["approvedGroup"]>,
) {
  const { deps, run, runId, workerId, fence } = hold;
  const { spaceId, threadId, botId, taskId } = run;
  const { grant, tools } = group;
  const controller = new AbortController();
  hold.abort.controller = controller;
  bindRunShutdown(hold, deps.shutdownSignal);
  const { signal } = controller;
  const original = await readGroupDecision(deps.prisma, runId, grant);
  if (!original || !hold.lease.valid || signal.aborted) return;
  const { goalId, batchId, generation, requestHash, actionId, messageId } = original;
  const declined = groupDecisionDeclined(original);
  let unsent = original.unsentReason ? original : undefined;
  let artifactRef = messageId;
  // A prior confirmation needs only a read of the original group message. Never
  // reacquire permission to dispatch it, or read the source that led to it.
  const proof = original.state === "confirmed" ? await tools.lookup?.(original) : undefined;
  if (original.state === "confirmed") {
    if (
      proof?.source !== "lookup" ||
      proof.outcome !== "applied" ||
      proof.receiptRef !== original.receiptRef
    )
      return;
    artifactRef = proof.receiptRef;
  } else if (!declined && !unsent) {
    const result = await applyApprovedTool(hold, tools, original, signal);
    if (result.kind === "effect") {
      if (result.state !== "confirmed" || !result.receiptRef) return;
      artifactRef = result.receiptRef;
    } else {
      // A card can expire or lose permission while its attachment is being checked.
      if (
        (original.state !== "approved" && original.state !== "sending") ||
        original.receiptRef !== null ||
        !hold.lease.valid ||
        signal.aborted
      )
        return;
      const current = await readGroupDecision(deps.prisma, runId, grant);
      if (
        !current?.unsentReason ||
        !sameDecision(original, current) ||
        (original.state === "sending" ? current.attempt !== original.attempt : current.attempt > 1n)
      )
        return;
      unsent = current;
    }
  }
  if (!hold.lease.valid || signal.aborted) return;
  let nextRunId: string | undefined;
  const changed = new Error("The answered goal action changed during completion");
  const finishing = deps.events.finalizeRun({
    spaceId,
    threadId,
    botId,
    runId,
    taskId,
    attemptId: hold.attempt.id,
    leaseOwner: workerId,
    leaseFence: fence,
    outcome: "completed",
    blocks: [],
    goalReceipt: { stepKey: `decision:${actionId}`, artifactRef, digest: requestHash },
    onGoalClosedIn: (tx: Prisma.TransactionClient, closed: ClosedBatch) =>
      runAsSystemInTransaction(tx, "close the answered group action", async () => {
        const latest = await readGroupDecision(tx, runId, grant, "closed");
        if (
          !latest ||
          closed.goalId !== goalId ||
          closed.batchId !== batchId ||
          closed.runId !== runId ||
          !sameDecision(original, latest)
        )
          throw changed;
        if (unsent) {
          // A bot settings write or a legacy claim backup may already have settled this attempt.
          if (
            !latest.unsentReason ||
            latest.attempt !== unsent.attempt ||
            (latest.state !== unsent.state &&
              latest.state !== "invalidated" &&
              !(unsent.state === "sending" && latest.state === "failed"))
          )
            throw changed;
          const settled = await settleUnsentGroupIn(tx, latest, grant, {
            runId,
            attemptId: hold.attempt.id,
            workerId,
            fence,
          });
          if (!settled) throw changed;
          if (latest.attempt > 0n)
            await deps.jobs.cancelIn(tx, claimedToolBackup(latest.effectId, latest.attempt).key);
        } else if (
          declined
            ? latest.state !== original.state
            : latest.state !== "confirmed" || latest.receiptRef !== artifactRef
        )
          throw changed;
        if (latest.state === "confirmed" && !(await lockReadableApprovalGroupIn(tx, grant)))
          throw changed;
        if (proof) {
          const receipt = await recordToolReceiptIn(tx, latest, proof);
          if (
            receipt.code !== "confirmed" ||
            receipt.recorded ||
            receipt.receiptRef !== artifactRef
          )
            throw changed;
        }
        await tx.goal.update({ where: { id: goalId }, data: { revision: { increment: 1n } } });
        await createGoalBackups(deps.jobs).releaseIn(tx, "attempt", runId, String(generation));
        // Revoking a post does not revoke unrelated work. Losing the source does.
        nextRunId = (await readableGoalBatch(tx, run, "closed"))
          ? await createHandoff(deps.jobs).closeAndHandoffIn(tx, closed, { singleRead: true })
          : undefined;
        // The room check and job removal can wait on locks past this worker's lease.
        const [live] = await tx.$queryRaw<{ id: string }[]>`
          SELECT r.id FROM runs r WHERE r.id=${runId} AND r."leaseOwner"=${workerId}
            AND r."leaseFence"=${fence} AND r."leaseExpiresAt" > (clock_timestamp() AT TIME ZONE 'UTC')
        `;
        if (!live || !hold.lease.valid || signal.aborted) throw changed;
      }),
  });
  const finalized = await finishing.catch((error: unknown) => {
    // Leave the original backup in charge after a stale decision or exhausted
    // handoff retries. Neither is a failure to set up the Run.
    if (error === changed || error instanceof GoalHandoffConflictError) return false;
    throw error;
  });
  if (!finalized) return;
  hold.stopHeartbeatAfterCompletion();
  if (nextRunId) await wakeRun(deps.jobs, nextRunId);
}
