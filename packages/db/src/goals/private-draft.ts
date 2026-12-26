import { randomUUID } from "node:crypto";
import type { Prisma, PrismaClient } from "../database/client.js";
import {
  currentDbContext,
  runAsSystemInTransaction,
  runAsTenant,
} from "../database/row-security.js";
import { IsolationError } from "../database/scope.js";
import type { DataKey } from "../encryption/content-crypto.js";
import { ciphertextKeyId, decryptText, encryptText } from "../encryption/content-crypto.js";
import type { ContentKeyRing } from "../encryption/content-keys.js";
import { CheckpointConflictError, checkpointIn } from "./checkpoint.js";
import { lockGoalForWork } from "./open-batch.js";
import type { ResultClaim } from "./private-result.js";
import { assertPrivateResultDeadline, withPrivateResultAttempt } from "./private-result.js";

type Owner = { spaceId: string; userId: string };
type Draft = { stepKey: string; draftDigest: string; content: string };
type DraftKeys = Pick<ContentKeyRing, "all" | "current" | "encryptWrites">;

function location(
  ownerId: string,
  goalId: string,
  grantEpoch: bigint,
  stepKey: string,
  ref: string,
) {
  return {
    table: "goal_private_drafts",
    column: "contentCiphertext",
    rowId: JSON.stringify([goalId, String(grantEpoch), stepKey, ref]),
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
  return decryptText(key, at, sealed);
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
  if (!draft.content || Buffer.byteLength(draft.content) > 8192)
    throw new TypeError("Invalid draft size");
  const { goalId, batchId, holder, fence, grantEpoch } = claim;
  const { stepKey, draftDigest, content } = draft;
  return withPrivateResultAttempt(tx, claim, async ({ spaceId, ownerId }) => {
    if (spaceId !== prepared.current.spaceId) throw new IsolationError();
    const existing = await tx.goalPrivateDraft.findUnique({
      where: { goalId_stepKey: { goalId, stepKey } },
    });
    const ref = existing?.ref ?? `goal-draft:${randomUUID()}`;
    const at = location(ownerId, goalId, grantEpoch, stepKey, ref);
    await assertPrivateResultDeadline(tx, goalId);
    if (existing) {
      if (existing.grantEpoch !== grantEpoch) throw new IsolationError();
      if (openDraft(prepared.keys, spaceId, existing.contentCiphertext, at) !== content)
        throw new CheckpointConflictError();
    }
    const receipt = { stepKey, artifactRef: ref, digest: draftDigest };
    const version = await checkpointIn(
      tx,
      { goalId, batchId, holder },
      fence,
      expectedVersion,
      receipt,
    );
    if (!existing) {
      await tx.goalPrivateDraft.create({
        data: {
          ref,
          goalId,
          stepKey,
          grantEpoch,
          contentCiphertext: encryptText(prepared.current, at, content),
        },
      });
    }
    return { receipt, version };
  });
}

export async function readPrivateGoalDraft(
  prisma: PrismaClient,
  ring: Pick<DraftKeys, "all">,
  owner: Owner,
  input: { goalId: string; ref: string },
) {
  const actor = currentDbContext();
  if (actor?.kind !== "tenant" || actor.spaceId !== owner.spaceId || actor.userId !== owner.userId)
    throw new IsolationError();
  const { goalId, ref } = input;
  if (!ref.startsWith("goal-draft:")) throw new IsolationError();
  const keys = await ring.all(owner.spaceId);
  return runAsTenant(owner, () =>
    prisma.$transaction((tx) =>
      runAsSystemInTransaction(tx, "read one goal draft for its owner", async () => {
        const threadId = await lockGoalForWork(tx, goalId);
        if (!threadId) throw new IsolationError();
        const [row] = await tx.$queryRaw<
          {
            stepKey: string;
            grantEpoch: bigint;
            contentCiphertext: string;
          }[]
        >`
          SELECT d."stepKey", d."grantEpoch", d."contentCiphertext"
          FROM goals g
          JOIN goal_private_drafts d ON d."goalId" = g.id AND d."grantEpoch" = g."grantEpoch"
          JOIN goal_checkpoints c ON c."goalId" = g.id AND c."stepKey" = d."stepKey"
            AND c.progress->>'artifactRef' = d.ref
          WHERE g.id = ${goalId} AND d.ref = ${ref} AND g."spaceId" = ${owner.spaceId}
            AND g."ownerId" = ${owner.userId} AND g."threadId" = ${threadId} AND g.phase <> 'stopped'
          FOR SHARE OF g
        `;
        if (!row) throw new IsolationError();
        await assertPrivateResultDeadline(tx, goalId);
        return openDraft(
          keys,
          owner.spaceId,
          row.contentCiphertext,
          location(owner.userId, goalId, row.grantEpoch, row.stepKey, ref),
        );
      }),
    ),
  );
}
