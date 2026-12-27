import { createHash } from "node:crypto";
import { createAdapterContext } from "@rakazo/adapter-kit";
import { artifactPreviewKind } from "@rakazo/contracts";
import type { GoalSession } from "@rakazo/db";
import {
  artifactVisibilityFilters,
  contentEncryptionOf,
  IsolationError,
  runAsTenant,
  THREAD_LOCK_TRANSACTION_OPTIONS,
  withTransactionRetry,
} from "@rakazo/db";
import { readGoal } from "@rakazo/db/goal-queries";
import type { RouterDeps } from "../router.js";

const previewBytes = 256 * 1024;

export async function previewGoalResult(
  { prisma, artifacts }: Pick<RouterDeps, "prisma" | "artifacts">,
  session: GoalSession,
  {
    goalId,
    artifactRef,
    resultVersion,
  }: { goalId: string; artifactRef: string; resultVersion: string },
): Promise<{ content: string } | null> {
  if (!artifacts.getBounded) return null;
  const authorize = () =>
    withTransactionRetry(() =>
      runAsTenant(session, () =>
        prisma.$transaction(
          async (tx) => {
            const read = await readGoal(
              tx,
              session,
              goalId,
              undefined,
              contentEncryptionOf(prisma),
            );
            if (read.unchanged) return null;
            const result = read.snapshot.latestResult;
            if (result?.artifactRef !== artifactRef || result.version !== resultVersion)
              return null;
            const file = await tx.artifact.findFirst({
              where: {
                id: artifactRef,
                spaceId: session.spaceId,
                userId: session.userId,
                memberUserId: session.userId,
                groupId: null,
                AND: await artifactVisibilityFilters(tx, session),
              },
              select: { botId: true, storageKey: true, hash: true, size: true, mimeType: true },
            });
            if (!file || file.size <= 0 || file.size > previewBytes) return null;
            const kind = artifactPreviewKind(file.mimeType);
            return kind === "text" || kind === "markdown" ? file : null;
          },
          { ...THREAD_LOCK_TRANSACTION_OPTIONS, isolationLevel: "RepeatableRead" },
        ),
      ),
    );
  try {
    const file = await authorize();
    if (!file?.botId) return null;
    const context = createAdapterContext(session, file.botId, `goal-preview:${goalId}`);
    const bytes = await artifacts.getBounded(file.storageKey, context, file.size);
    if (
      bytes.byteLength !== file.size ||
      createHash("sha256").update(bytes).digest("hex") !== file.hash
    )
      return null;
    let content: string;
    try {
      content = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
    } catch {
      return null;
    }
    if (content.includes("\0")) return null;
    // Storage I/O runs outside the transaction. Recheck both ownership and the result before disclosure.
    const current = await authorize();
    return current?.hash === file.hash &&
      current.storageKey === file.storageKey &&
      current.botId === file.botId
      ? { content }
      : null;
  } catch (error) {
    if (error instanceof IsolationError) return null;
    throw error;
  }
}
