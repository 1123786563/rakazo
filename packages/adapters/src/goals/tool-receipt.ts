import { goalJobKey } from "@rakazo/adapter-kit";
import { sanitizeUtf16ForJson } from "@rakazo/core";
import { goalActionRequestDigest } from "@rakazo/core/node/goal-action-key";
import type { Prisma } from "@rakazo/db";
import { currentDbContext, JsonObject } from "@rakazo/db";
import { uncertainEffectResult } from "../approvals/approval-effect.js";

/** The permit of the original send, even when another run has taken over. */
export type OriginalAction = {
  readonly goalId: string;
  readonly actionId: string;
  readonly effectId: string;
  readonly attempt: bigint;
};

type ToolEvidence = OriginalAction & {
  readonly effectKey: string;
  readonly conflict?: boolean;
  readonly requestHash: string;
} & (
    | { readonly outcome: "applied" | "definitelyAbsent"; readonly receiptRef: string }
    | { readonly outcome: "unknown"; readonly receiptRef?: never }
  );

export type VerifiedToolReceipt = ToolEvidence & { readonly source: "send" | "lookup" };

const adapterReceipts = new WeakSet<VerifiedToolReceipt>();

/**
 * Only the trusted adapter calls this, after authenticating the destination and checking its
 * response outside the transaction. A timeout or an inconclusive miss gives "unknown".
 * Keep provenance local: a JSON tool result cannot supply it or replace fields after verification.
 */
export function bindToolReceipt(
  source: VerifiedToolReceipt["source"],
  evidence: ToolEvidence,
): VerifiedToolReceipt {
  const receipt = Object.freeze({ ...evidence, source });
  adapterReceipts.add(receipt);
  return receipt;
}

type Reason =
  | "invalid_receipt"
  | "wrong_action"
  | "stale_attempt"
  | "conflict"
  | "unknown"
  | "not_applied";

type ToolReceiptResult =
  | { code: "confirmed"; receiptRef: string; recorded: boolean }
  | { code: "unresolved"; reason: Reason };

const unresolved = (reason: Reason): ToolReceiptResult => ({ code: "unresolved", reason });

const nonblank = (value: unknown): value is string =>
  typeof value === "string" && value.trim() !== "" && sanitizeUtf16ForJson(value) === value;

function validReceipt(receipt: VerifiedToolReceipt): boolean {
  if (!adapterReceipts.has(receipt)) return false;
  const { source, outcome, receiptRef, effectKey, requestHash } = receipt;
  if (source !== "send" && source !== "lookup") return false;
  if (!nonblank(effectKey) || !nonblank(requestHash)) return false;
  if (outcome === "unknown") return receiptRef === undefined;
  return (outcome === "applied" || outcome === "definitelyAbsent") && nonblank(receiptRef);
}

type ActionRow = {
  spaceId: string;
  runId: string | null;
  requestHash: string;
  attempt: bigint;
  state: string;
  receiptRef: string | null;
};
type EffectRow = { kind: string; status: string; request: unknown };

/**
 * Record a send or lookup in the caller's system transaction. This settles only the send the
 * evidence names. It never checks out a new permit, advances the batch or performs network I/O.
 * The recorded flag describes the original action write, including a historical confirmation.
 */
export async function recordToolReceiptIn(
  tx: Prisma.TransactionClient,
  originalAction: OriginalAction,
  verifiedReceipt: VerifiedToolReceipt,
): Promise<ToolReceiptResult> {
  if (currentDbContext()?.kind !== "system" || !validReceipt(verifiedReceipt)) {
    return unresolved("invalid_receipt");
  }
  if (verifiedReceipt.conflict !== undefined && verifiedReceipt.conflict !== false) {
    return unresolved("conflict");
  }
  const { goalId, actionId, effectId, attempt } = originalAction;
  if (
    !nonblank(goalId) ||
    !nonblank(actionId) ||
    !nonblank(effectId) ||
    verifiedReceipt.goalId !== goalId ||
    verifiedReceipt.actionId !== actionId ||
    verifiedReceipt.effectId !== effectId
  ) {
    return unresolved("wrong_action");
  }
  if (typeof attempt !== "bigint" || attempt <= 0n || verifiedReceipt.attempt !== attempt) {
    return unresolved("stale_attempt");
  }

  // A closed batch can still receive proof. Lock its binding, not the goal's current run.
  const [action] = await tx.$queryRaw<ActionRow[]>`
    SELECT g."spaceId", b."runId", a."requestHash", a.attempt, a.state, a."receiptRef"
    FROM goals g
    JOIN goal_batches b ON b."goalId" = g.id
    JOIN goal_actions a ON a."goalId" = b."goalId" AND a."batchId" = b."batchId"
    WHERE g.id = ${goalId} AND a."actionId" = ${actionId} AND a."effectId" = ${effectId}
    FOR SHARE OF g, b FOR UPDATE OF a
  `;
  if (!action?.runId) return unresolved("wrong_action");
  if (action.attempt !== attempt) return unresolved("stale_attempt");
  const { effectKey, requestHash, outcome, receiptRef } = verifiedReceipt;
  const [effect] = await tx.$queryRaw<EffectRow[]>`
    SELECT kind, status, request FROM external_effects
    WHERE "idempotencyKey" = ${effectKey} AND id = ${effectId}
      AND "spaceId" = ${action.spaceId} AND "runId" = ${action.runId}
    FOR UPDATE
  `;
  if (!effect) return unresolved("wrong_action");
  const request = JsonObject.safeParse(effect.request);
  if (
    !request.success ||
    requestHash !== action.requestHash ||
    goalActionRequestDigest(request.data) !== requestHash
  ) {
    return unresolved("conflict");
  }

  if (
    action.state === "confirmed" &&
    effect.status === "completed" &&
    outcome === "applied" &&
    action.receiptRef === receiptRef
  ) {
    return { code: "confirmed", receiptRef, recorded: false };
  }
  if (
    (action.state !== "sending" && action.state !== "uncertain") ||
    (effect.status !== "executing" && effect.status !== "uncertain") ||
    action.receiptRef !== null
  ) {
    return unresolved("conflict");
  }

  if (outcome === "unknown" && action.state === "uncertain" && effect.status === "uncertain") {
    return unresolved("unknown");
  }
  const state =
    outcome === "applied" ? "confirmed" : outcome === "definitelyAbsent" ? "failed" : "uncertain";
  const status = state === "confirmed" ? "completed" : state;
  const result =
    outcome === "unknown"
      ? uncertainEffectResult(effect.kind, request.data)
      : {
          outcome,
          wasUncertain: action.state === "uncertain" || effect.status === "uncertain",
        };

  // Validate the exact backup tuple before either write. A run lease has its own key.
  let key: string;
  try {
    key = goalJobKey({
      stage: "attempt",
      workId: `tool/${effectId}`,
      generation: String(attempt),
    }).key;
  } catch (error) {
    if (error instanceof TypeError) return unresolved("wrong_action");
    throw error;
  }

  // GoalAction owns the private evidence reference. ExternalEffect.result can be replayed to a model.
  const changed = await tx.goalAction.updateMany({
    where: { goalId, actionId, effectId, attempt, state: action.state, receiptRef: null },
    data: { state, receiptRef: outcome === "applied" ? receiptRef : null },
  });
  if (changed.count !== 1) throw new Error("The locked tool action changed");
  const settled = await tx.externalEffect.updateMany({
    where: { id: effectId, idempotencyKey: effectKey, status: effect.status },
    data: { status, result },
  });
  if (settled.count !== 1) throw new Error("The locked tool effect changed");
  if (outcome === "unknown") return unresolved("unknown");

  await tx.$executeRaw`SELECT graphile_worker.remove_job(${key}::text)`;
  if (outcome === "definitelyAbsent") return unresolved("not_applied");
  return { code: "confirmed", receiptRef, recorded: true };
}
