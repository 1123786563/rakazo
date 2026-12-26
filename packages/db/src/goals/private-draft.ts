import { randomUUID } from "node:crypto";
import type { Prisma, PrismaClient } from "../database/client.js";
import { currentDbContext, runAsSystemInTransaction } from "../database/row-security.js";
import { IsolationError } from "../database/scope.js";
import type { DataKey } from "../encryption/content-crypto.js";
import {
  ContentDecryptionError,
  ciphertextKeyId,
  decryptText,
  encryptText,
} from "../encryption/content-crypto.js";
import type { ContentKeyRing } from "../encryption/content-keys.js";
import type { StepReceipt } from "./checkpoint.js";
import { CheckpointConflictError, checkpointIn } from "./checkpoint.js";
import type { ResultClaim } from "./private-result.js";
import { assertPrivateResultDeadline, withPrivateResultAttempt } from "./private-result.js";
import type { GoalSession } from "./scope.js";
import { requireGoalScope } from "./scope.js";

type Draft = { stepKey: string; draftDigest: string; content: string };
type DraftKeys = Pick<ContentKeyRing, "all" | "current" | "encryptWrites">;

function location(
  ownerId: string,
  membershipId: string,
  goalId: string,
  grantEpoch: bigint,
  receipt: StepReceipt,
) {
  return {
    table: "goal_private_drafts",
    column: "contentCiphertext",
    rowId: JSON.stringify([
      membershipId,
      goalId,
      String(grantEpoch),
      receipt.stepKey,
      receipt.artifactRef,
      receipt.digest,
    ]),
    owner: ownerId,
  };
}

function openDraft(
  keys: DataKey[],
  spaceId: string,
  sealed: string,
  at: ReturnType<typeof location>,
) {
  const id = ciphertextKeyId(sealed);
  const key = keys.find((candidate) => candidate.id === id && candidate.spaceId === spaceId);
  if (!key) throw new IsolationError();
  try {
    return decryptText(key, at, sealed);
  } catch (error) {
    if (error instanceof ContentDecryptionError) throw new IsolationError();
    throw error;
  }
}

export async function preparePrivateGoalDraftKeys(ring: DraftKeys, spaceId: string) {
  if (!ring.encryptWrites) throw new IsolationError();
  const current = await ring.current(spaceId);
  if (current.spaceId !== spaceId) throw new IsolationError();
  return { current, keys: await ring.all(spaceId) };
}

export async function persistPrivateGoalDraftIn(
  tx: Prisma.TransactionClient,
  claim: ResultClaim,
  expectedVersion: bigint,
  draft: Draft,
  prepared: Awaited<ReturnType<typeof preparePrivateGoalDraftKeys>>,
) {
  if (
    typeof draft.content !== "string" ||
    !draft.content ||
    Buffer.byteLength(draft.content) > 8192 ||
    Buffer.from(draft.content).toString() !== draft.content
  ) {
    throw new TypeError("Invalid draft size or encoding");
  }
  const { goalId, batchId, holder, fence, grantEpoch } = claim;
  const { stepKey, draftDigest, content } = draft;
  return withPrivateResultAttempt(tx, claim, async ({ spaceId, ownerId, membershipId }) => {
    if (spaceId !== prepared.current.spaceId) throw new IsolationError();
    const existing = await tx.goalPrivateDraft.findUnique({
      where: { goalId_stepKey: { goalId, stepKey } },
    });
    const ref = existing?.ref ?? `goal-draft:${randomUUID()}`;
    const receipt = { stepKey, artifactRef: ref, digest: draftDigest };
    const at = location(ownerId, membershipId, goalId, grantEpoch, receipt);
    await assertPrivateResultDeadline(tx, goalId);
    if (existing) {
      if (existing.grantEpoch !== grantEpoch) throw new IsolationError();
      const saved = await tx.goalCheckpoint.findUnique({
        where: { goalId_stepKey: { goalId, stepKey } },
        select: { progress: true },
      });
      const progress = saved?.progress;
      if (
        !progress ||
        typeof progress !== "object" ||
        Array.isArray(progress) ||
        progress.artifactRef !== ref ||
        progress.digest !== draftDigest
      )
        throw new CheckpointConflictError();
      if (openDraft(prepared.keys, spaceId, existing.contentCiphertext, at) !== content)
        throw new CheckpointConflictError();
    }
    const ciphertext = existing ? undefined : encryptText(prepared.current, at, content);
    const version = await checkpointIn(
      tx,
      { goalId, batchId, holder },
      fence,
      expectedVersion,
      receipt,
    );
    if (ciphertext !== undefined) {
      await tx.goalPrivateDraft.create({
        data: { ref, goalId, stepKey, grantEpoch, contentCiphertext: ciphertext },
      });
    }
    return { receipt, version };
  });
}

export async function readPrivateGoalDraft(
  prisma: PrismaClient,
  ring: Pick<DraftKeys, "all">,
  owner: GoalSession,
  input: { goalId: string; ref: string },
) {
  const actor = currentDbContext();
  if (actor?.kind !== "tenant" || actor.spaceId !== owner.spaceId || actor.userId !== owner.userId)
    throw new IsolationError();
  const { goalId, ref } = input;
  if (!/^goal-draft:[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/.test(ref))
    throw new IsolationError();
  const keys = await ring.all(owner.spaceId);
  return prisma.$transaction(async (tx) => {
    const { threadId, memberId, botId } = await requireGoalScope(tx, owner, goalId);
    return runAsSystemInTransaction(tx, "read one goal draft for its owner", async () => {
      const [row] = await tx.$queryRaw<
        {
          stepKey: string;
          grantEpoch: bigint;
          contentCiphertext: string;
          digest: string;
        }[]
      >`
          SELECT d."stepKey", d."grantEpoch", d."contentCiphertext", c.progress->>'digest' AS digest
          FROM goals g
          JOIN goal_private_drafts d ON d."goalId" = g.id AND d."grantEpoch" = g."grantEpoch"
          JOIN goal_checkpoints c ON c."goalId" = g.id AND c."stepKey" = d."stepKey"
            AND c.progress->>'artifactRef' = d.ref AND jsonb_typeof(c.progress->'digest') = 'string'
          WHERE g.id = ${goalId} AND d.ref = ${ref} AND g."spaceId" = ${owner.spaceId}
            AND g."ownerId" = ${owner.userId} AND g."membershipId" = ${memberId}
            AND g."threadId" = ${threadId} AND g."botId" = ${botId} AND g.phase <> 'stopped'
          FOR SHARE OF g
        `;
      if (!row) throw new IsolationError();
      await assertPrivateResultDeadline(tx, goalId);
      return openDraft(
        keys,
        owner.spaceId,
        row.contentCiphertext,
        location(owner.userId, memberId, goalId, row.grantEpoch, {
          stepKey: row.stepKey,
          artifactRef: ref,
          digest: row.digest,
        }),
      );
    });
  });
}
