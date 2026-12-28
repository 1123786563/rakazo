import { createHash } from "node:crypto";
import type { GoalJobPayload, JobPublisher } from "@rakazo/adapter-kit";
import { goalJobKey } from "@rakazo/adapter-kit";
import { ClientError, chooseEffectRecovery, deadlineSignal } from "@rakazo/core";
import { stableJsonValue } from "@rakazo/core/node/approval-effect-key";
import { goalActionRequestDigest } from "@rakazo/core/node/goal-action-key";
import type { Prisma } from "@rakazo/db";
import { JsonObject, lockGoalForWork, releasePayment, runAsSystem } from "@rakazo/db";
import { claimedGoalBindingsHoldIn } from "@rakazo/db/approved-goal-binding";
import type { GoalActionIntent } from "@rakazo/db/goal-action";
import { stageGoalActionIn } from "@rakazo/db/goal-action";
import { goalActionPaymentKey } from "@rakazo/db/goal-action-payment";
import { getLogger } from "@rakazo/logging";
import {
  duplicateActionRecordOf,
  resolveDuplicateEffectGate,
} from "../approvals/approval-effect.js";
import { createGoalBackups } from "./backup.js";
import type { ActionClaim, DispatchPolicy, DispatchRefusalReason } from "./dispatch-permission.js";
import { claimActionIn, claimedToolBackup, dispatchPolicyRefusal } from "./dispatch-permission.js";
import type { OriginalAction, VerifiedToolReceipt } from "./tool-receipt.js";
import { recordToolReceiptIn } from "./tool-receipt.js";
import type { GoalToolService } from "./tool-service.js";

export type ToolPermit = Extract<ActionClaim, { decision: "permit" }>;
type ClaimedToolRequest = Readonly<{ effectKey: string; input: Prisma.InputJsonObject }>;
type Receipt = Readonly<{ effectKey: string; receiptRef: string }>;

export interface ClaimedToolAdapter {
  jobs: Pick<JobPublisher, "enqueueIn" | "cancelIn">;
  /** Use a root client. Each call owns a short, independent transaction. */
  transaction<T>(work: (tx: Prisma.TransactionClient) => Promise<T>): Promise<T>;
  /** Translate to the existing tool, honor the deadline and return only verified, opaque proof. */
  send(request: ClaimedToolRequest, signal: AbortSignal): Promise<Receipt | undefined>;
}

type RefusalReason =
  | DispatchRefusalReason
  | "wrong_action"
  | "stale_attempt"
  | "wrong_effect_key"
  | "already_dispatched";

export class ToolExecutionRefused extends ClientError {
  constructor(readonly reason: RefusalReason) {
    super("FORBIDDEN", "The goal action cannot be dispatched.");
  }
}

type ToolExecutionResult =
  | ({ kind: "receipt" } & Receipt)
  | {
      kind: "uncertain";
      reason: "adapter_interrupted" | "invalid_receipt" | "superseded" | "conflicting_evidence";
    };

const SEND_TIMEOUT_MS = 60_000;
const BACKUP_MARGIN_MS = 30_000;

export interface ApprovedGoalTool {
  readonly intent: GoalActionIntent;
  readonly messageId?: string;
  readonly effectId: string;
  readonly request: ClaimedToolRequest;
  readCurrentPolicy(tx: Prisma.TransactionClient): Promise<DispatchPolicy | null>;
}

type ToolAttempt = {
  runId: string;
  attemptId: string;
  workerId: string;
  fence: number;
  signal?: AbortSignal;
  name: string;
  args: Record<string, unknown>;
};

/** Only the server can supply the approved effect and independently read its current policy. */
export async function dispatchGoalTool(
  call: ApprovedGoalTool,
  adapter: ClaimedToolAdapter,
  attempt: ToolAttempt,
): Promise<ToolExecutionResult> {
  attempt.signal?.throwIfAborted();
  const { effectId, intent } = call;
  const { effectKey, input } = call.request;
  const { goalId, batchId, actionId, requestHash } = intent;
  if (
    input.tool !== attempt.name ||
    input.args == null ||
    stableJsonValue(input.args) !== stableJsonValue(attempt.args) ||
    goalActionRequestDigest(input) !== requestHash
  )
    throw new ToolExecutionRefused("request_changed");

  const outcome = await runAsSystem("dispatch an approved goal tool", () =>
    adapter.transaction(async (tx) => {
      if (!(await lockGoalForWork(tx, goalId)))
        throw new ToolExecutionRefused("authorization_changed");
      await stageGoalActionIn(tx, intent, { effectId });
      const [bound] = await tx.$queryRaw<Array<{ status: string }>>`
        SELECT e.status FROM goals g
        JOIN goal_batches b ON b."goalId" = g.id AND b.generation = g.generation
        JOIN runs r ON r.id = b."runId" AND r."spaceId" = g."spaceId" AND r."userId" = g."ownerId"
        JOIN attempts a ON a."runId" = r.id AND a.fence = r."leaseFence"
        JOIN external_effects e ON e."runId" = r.id AND e."spaceId" = r."spaceId"
        WHERE g.id = ${goalId} AND g."grantEpoch" = ${intent.policyVersion}
          AND b."batchId" = ${batchId} AND b.state = 'open'
          AND r.id = ${attempt.runId} AND r.trigger = 'goal' AND r.status = 'running'
          AND r."leaseOwner" = ${attempt.workerId} AND r."leaseFence" = ${attempt.fence}
          AND a.id = ${attempt.attemptId} AND a.status = 'running'
          AND r."leaseExpiresAt" > (clock_timestamp() AT TIME ZONE 'UTC')
          AND e.id = ${effectId} AND e.kind = ${attempt.name} AND e."idempotencyKey" = ${effectKey}
        FOR SHARE OF b, r, a, e
      `;
      if (!bound) throw new ToolExecutionRefused("stale_attempt");
      const action = await tx.goalAction.findUniqueOrThrow({
        where: { goalId_actionId: { goalId, actionId } },
      });
      if (
        action.effectId !== effectId ||
        (call.messageId !== undefined && action.waitMessageId !== call.messageId)
      )
        throw new ToolExecutionRefused("wrong_action");
      if (action.state === "confirmed" && bound.status === "completed") {
        const policy = await call.readCurrentPolicy(tx);
        if (!policy) throw new ToolExecutionRefused("authorization_changed");
        const refusal = dispatchPolicyRefusal(input, action, policy);
        if (refusal) throw new ToolExecutionRefused(refusal);
        const decision = resolveDuplicateEffectGate(duplicateActionRecordOf(action), {
          requestHash,
          grantEpoch: policy.grantEpoch,
          connectionVersion: policy.connectionVersion,
        });
        if (decision.action !== "reuse") throw new ToolExecutionRefused("authorization_changed");
        return { kind: "receipt", effectKey, receiptRef: decision.receipt } as const;
      }
      let payment: DispatchPolicy["payment"];
      const claim = await claimActionIn(tx, actionId, requestHash, async (client) => {
        const policy = await call.readCurrentPolicy(client);
        if (policy?.payment)
          payment = { ...policy.payment, expiresAt: new Date(policy.payment.expiresAt) };
        return (
          policy && {
            ...policy,
            protection: {
              kind: "tool",
              jobs: adapter.jobs,
              timeoutSeconds: SEND_TIMEOUT_MS / 1000,
              marginSeconds: BACKUP_MARGIN_MS / 1000,
            },
          }
        );
      });
      if (claim.decision === "refused") throw new ToolExecutionRefused(claim.reason);
      const [live] = await tx.$queryRaw<Array<{ live: boolean }>>`
        SELECT "leaseExpiresAt" > (clock_timestamp() AT TIME ZONE 'UTC') AS live
        FROM runs WHERE id = ${attempt.runId}
      `;
      if (!live?.live) throw new ToolExecutionRefused("stale_attempt");
      attempt.signal?.throwIfAborted();
      return { kind: "claimed", claim, payment } as const;
    }),
  );
  if (outcome.kind === "receipt") return outcome;
  return executeClaimedTool(outcome.claim, { effectKey, input }, adapter, {
    attempt,
    call,
    payment: outcome.payment,
  });
}

function attemptBackup(permit: ToolPermit) {
  const workId = `tool/${permit.effectId}`;
  const generation = String(permit.attempt);
  if (
    !/^[A-Za-z0-9][A-Za-z0-9_-]*$/.test(permit.effectId) ||
    workId.length > 192 ||
    permit.attempt < 1n ||
    permit.attempt > 9223372036854775807n
  ) {
    throw new ToolExecutionRefused("wrong_action");
  }
  return goalJobKey({ stage: "attempt", workId, generation });
}

async function lockAttempt(
  tx: Prisma.TransactionClient,
  permit: ToolPermit,
  effectKey: string,
  requestHash: string,
) {
  const [goal] = await tx.$queryRaw<{ spaceId: string }[]>`
    select "spaceId" from goals where id = ${permit.goalId} for share
  `;
  if (!goal) return { reason: "wrong_action" } as const;

  const [named] = await tx.$queryRaw<{ batchId: string }[]>`
    select "batchId" from goal_actions
    where "goalId" = ${permit.goalId} and "actionId" = ${permit.actionId}
  `;
  if (!named) return { reason: "wrong_action" } as const;

  const [batch] = await tx.$queryRaw<{ runId: string | null }[]>`
    select "runId" from goal_batches where "goalId" = ${permit.goalId}
      and "batchId" = ${named.batchId} for share
  `;
  const [action] = await tx.$queryRaw<
    {
      batchId: string;
      effectId: string | null;
      requestHash: string;
      attempt: bigint;
      state: string;
      receiptRef: string | null;
    }[]
  >`
    select "batchId", "effectId", "requestHash", attempt, state, "receiptRef" from goal_actions
    where "goalId" = ${permit.goalId} and "actionId" = ${permit.actionId} for update
  `;
  if (!action || action.batchId !== named.batchId || action.effectId !== permit.effectId)
    return { reason: "wrong_action" } as const;
  if (action.attempt !== permit.attempt) return { reason: "stale_attempt" } as const;
  if (action.state !== "sending") return { reason: "already_claimed" } as const;
  if (action.requestHash !== requestHash) return { reason: "request_changed" } as const;

  const [effect] = await tx.$queryRaw<
    {
      spaceId: string;
      runId: string;
      status: string;
      idempotencyKey: string;
      request: unknown;
      result: { dispatchedAttempt?: string } | null;
    }[]
  >`
    select "spaceId", "runId", status, "idempotencyKey", request, result from external_effects
    where id = ${permit.effectId} for update
  `;
  if (!effect || effect.runId !== batch?.runId || effect.spaceId !== goal.spaceId) {
    return { reason: "wrong_action" } as const;
  }
  if (effect.idempotencyKey !== effectKey) return { reason: "wrong_effect_key" } as const;
  if (effect.status !== "executing") return { reason: "already_claimed" } as const;
  if (createHash("sha256").update(stableJsonValue(effect.request)).digest("hex") !== requestHash) {
    return { reason: "request_changed" } as const;
  }
  return { effect, receiptRef: action.receiptRef };
}

async function sendTool(
  adapter: ClaimedToolAdapter,
  request: ClaimedToolRequest,
  cancellation?: AbortSignal,
): Promise<ToolExecutionResult> {
  try {
    const signal = deadlineSignal(SEND_TIMEOUT_MS, cancellation);
    signal.throwIfAborted();
    const receipt = await adapter.send(request, signal);
    if (
      receipt?.effectKey === request.effectKey &&
      typeof receipt.receiptRef === "string" &&
      receipt.receiptRef.length <= 512 &&
      receipt.receiptRef.trim() &&
      !receipt.receiptRef.includes("\0")
    ) {
      return { kind: "receipt", effectKey: request.effectKey, receiptRef: receipt.receiptRef };
    }
    return { kind: "uncertain", reason: "invalid_receipt" };
  } catch {
    return { kind: "uncertain", reason: "adapter_interrupted" };
  }
}

/** Consume a committed D19 claim from server code after its transaction has ended. */
export async function executeClaimedTool(
  claim: ActionClaim,
  request: ClaimedToolRequest,
  adapter: ClaimedToolAdapter,
  authority?:
    | AuthorizeRecoveredTool
    | { attempt: ToolAttempt; call: ApprovedGoalTool; payment: DispatchPolicy["payment"] },
): Promise<ToolExecutionResult> {
  if (claim.decision === "refused") throw new ToolExecutionRefused(claim.reason);
  const permit = { ...claim };
  const effectKey = request.effectKey;
  let canonical: string;
  try {
    canonical = stableJsonValue(request.input);
  } catch {
    throw new ToolExecutionRefused("request_changed");
  }
  const requestHash = createHash("sha256").update(canonical).digest("hex");
  const { payload } = attemptBackup(permit);
  const dispatchedAttempt = payload.generation;

  const cancellation = typeof authority === "object" ? authority.attempt.signal : undefined;
  cancellation?.throwIfAborted();
  const dispatch = await runAsSystem("record goal tool dispatch", () =>
    adapter.transaction(async (tx) => {
      const live = typeof authority === "object" ? authority : undefined;
      let paymentDeadline: Date | null = null;
      const authorizeRecovery = typeof authority === "function" ? authority : undefined;
      if (authority && !(await lockGoalForWork(tx, permit.goalId)))
        throw new ToolExecutionRefused("authorization_changed");
      if (live) {
        const { attempt } = live;
        const [owner] = await tx.$queryRaw<{ id: string }[]>`
          SELECT r.id FROM runs r JOIN attempts t ON t."runId"=r.id AND t.fence=r."leaseFence"
          WHERE r.id=${attempt.runId} AND r.status='running' AND r.trigger='goal'
            AND r."leaseOwner"=${attempt.workerId} AND r."leaseFence"=${attempt.fence}
            AND t.id=${attempt.attemptId} AND t.status='running'
          FOR SHARE OF r,t
        `;
        if (!owner) throw new ToolExecutionRefused("stale_attempt");
      }
      const locked = await lockAttempt(tx, permit, effectKey, requestHash);
      if (locked.reason) throw new ToolExecutionRefused(locked.reason);
      if (
        locked.effect.result?.dispatchedAttempt === dispatchedAttempt ||
        (live?.attempt.name === "post_to_group" &&
          (locked.effect.result !== null || locked.receiptRef !== null))
      ) {
        throw new ToolExecutionRefused("already_dispatched");
      }
      if (authority) {
        const [binding] = await tx.$queryRaw<
          Array<{
            spaceId: string;
            userId: string;
            memberId: string;
            threadId: string;
            botId: string;
            generation: bigint;
            grantEpoch: bigint;
            batchId: string;
          }>
        >`
        SELECT g."spaceId", g."ownerId" AS "userId", g."membershipId" AS "memberId",
               g."threadId", g."botId", g.generation, g."grantEpoch", a."batchId"
        FROM goals g JOIN goal_actions a ON a."goalId"=g.id
        WHERE g.id=${permit.goalId} AND a."actionId"=${permit.actionId}
      `;
        if (
          !binding ||
          (live && locked.effect.runId !== live.attempt.runId) ||
          !(await claimedGoalBindingsHoldIn(tx, {
            ...binding,
            ...permit,
            runId: locked.effect.runId,
            requestHash,
          }))
        )
          throw new ToolExecutionRefused("authorization_changed");
        if (live) {
          const policy = await live.call.readCurrentPolicy(tx);
          if (!policy) throw new ToolExecutionRefused("authorization_changed");
          const reason = dispatchPolicyRefusal(
            JSON.parse(canonical),
            {
              grantEpoch: binding.grantEpoch,
              connectionVersion: live.call.intent.connectionVersion,
            },
            policy,
          );
          if (reason) throw new ToolExecutionRefused(reason);
          if (policy.payment) {
            const reserved = live.payment;
            if (
              !reserved ||
              reserved.site !== policy.payment.site ||
              reserved.amount !== policy.payment.amount ||
              reserved.currency !== policy.payment.currency
            )
              throw new ToolExecutionRefused("quote_changed");
            // A replacement quote cannot extend the reservation made by the claim.
            paymentDeadline = new Date(
              Math.min(reserved.expiresAt.getTime(), policy.payment.expiresAt.getTime()),
            );
          }
        }
      }
      if (
        authorizeRecovery &&
        !(await authorizeRecovery(tx, permit, { effectKey, input: JSON.parse(canonical) }))
      ) {
        throw new ToolExecutionRefused("authorization_changed");
      }
      const [current] = await tx.$queryRaw<
        Array<{ authorized: boolean; live: boolean; now: Date }>
      >`
        SELECT (a."grantEpoch" = g."grantEpoch" AND b.generation = g.generation
          AND b.state = 'open' AND g.phase IN ('ready', 'running', 'waiting_input')) AS authorized,
          a."expiresAt" > clock_timestamp() AND (g."endsAt" IS NULL OR g."endsAt" > (clock_timestamp() AT TIME ZONE 'UTC')) AS live, clock_timestamp() AT TIME ZONE 'UTC' AS now
        FROM goal_actions a
        JOIN goals g ON g.id = a."goalId"
        JOIN goal_batches b ON b."goalId" = a."goalId" AND b."batchId" = a."batchId"
        WHERE a."goalId" = ${permit.goalId} AND a."actionId" = ${permit.actionId}
      `;
      if (!current?.authorized) throw new ToolExecutionRefused("authorization_changed");
      if (!current.live) throw new ToolExecutionRefused("expired");
      if (authorizeRecovery) {
        // Only an intact pre-dispatch claim proves absence. A result of any shape may
        // represent a previous send, even if its attempt marker cannot be decoded.
        const decision = chooseEffectRecovery(
          {
            state: "uncertain",
            conflict: locked.receiptRef !== null,
            notStarted: locked.effect.result === null,
          },
          { lookup: false, readPermitted: false, writePermitted: true, dedupUntil: null },
          current.now.toISOString(),
        );
        if (decision !== "retrySameKey") {
          await holdUncertainTool(tx, permit.effectId);
          return false;
        }
      }
      // Only a group post needs a live Run lease again during its local message write.
      // Record which worker authorized the marker before releasing the transaction locks.
      let run: { runFence: number; runAttemptId: string } | undefined;
      if (
        locked.effect.request &&
        typeof locked.effect.request === "object" &&
        "tool" in locked.effect.request &&
        locked.effect.request.tool === "post_to_group"
      ) {
        [run] = await tx.$queryRaw<Array<{ runFence: number; runAttemptId: string }>>`
          SELECT r."leaseFence" AS "runFence", t.id AS "runAttemptId"
          FROM runs r JOIN attempts t ON t."runId"=r.id AND t.fence=r."leaseFence"
          WHERE r.id=${locked.effect.runId} AND r.trigger='goal' AND r.status='running'
            AND r."leaseOwner" IS NOT NULL AND t.status='running'
          FOR SHARE OF r, t
        `;
        if (!authority || !run) throw new ToolExecutionRefused("stale_attempt");
      }
      await tx.externalEffect.update({
        where: { id: permit.effectId },
        data: { result: { dispatchedAttempt, ...run } },
      });
      const [clock] = await tx.$queryRaw<[{ now: Date }]>`
        SELECT clock_timestamp() AT TIME ZONE 'UTC' AS now
      `;
      await createGoalBackups(adapter.jobs, () => clock.now).coverIn(
        tx,
        payload.stage,
        payload.workId,
        payload.generation,
        SEND_TIMEOUT_MS / 1000,
        BACKUP_MARGIN_MS / 1000,
      );
      await adapter.jobs.cancelIn(tx, claimedToolBackup(permit.effectId, permit.attempt).key);
      // Queue locks can outlast a lease. Roll back both the marker and the job swap if
      // authority expired while waiting, leaving the committed claim for recovery.
      const [deadline] = await tx.$queryRaw<Array<{ valid: boolean; leased: boolean }>>`
        SELECT a."expiresAt" > clock_timestamp()
          AND (g."endsAt" IS NULL OR g."endsAt" > (clock_timestamp() AT TIME ZONE 'UTC'))
          AND (${paymentDeadline?.toISOString() ?? null}::timestamptz IS NULL OR ${paymentDeadline?.toISOString() ?? null}::timestamptz > clock_timestamp()) AS valid,
          r."leaseExpiresAt" > (clock_timestamp() AT TIME ZONE 'UTC') AS leased
        FROM goals g JOIN goal_actions a ON a."goalId"=g.id
        JOIN runs r ON r.id=${locked.effect.runId}
        WHERE g.id=${permit.goalId} AND a."actionId"=${permit.actionId}
      `;
      if (!deadline?.valid) throw new ToolExecutionRefused("expired");
      if ((live || run) && !deadline.leased) throw new ToolExecutionRefused("stale_attempt");
      cancellation?.throwIfAborted();
      return true;
    }),
  );

  if (!dispatch) return { kind: "uncertain", reason: "conflicting_evidence" };
  const outcome = await sendTool(
    adapter,
    { effectKey, input: JSON.parse(canonical) },
    cancellation,
  );
  const persisted = await runAsSystem("record goal tool outcome", () =>
    adapter.transaction(async (tx) => {
      const locked = await lockAttempt(tx, permit, effectKey, requestHash);
      if (locked.reason || locked.effect.result?.dispatchedAttempt !== dispatchedAttempt) {
        return false;
      }

      const confirmed = outcome.kind === "receipt";
      const action = await tx.goalAction.updateMany({
        where: {
          goalId: permit.goalId,
          actionId: permit.actionId,
          effectId: permit.effectId,
          attempt: permit.attempt,
          state: "sending",
        },
        data: confirmed
          ? { state: "confirmed", receiptRef: outcome.receiptRef }
          : { state: "uncertain" },
      });
      const effect = await tx.externalEffect.updateMany({
        where: { id: permit.effectId, status: "executing", idempotencyKey: effectKey },
        data: confirmed
          ? { status: "completed", result: { outcome: "applied" } }
          : { status: "uncertain", result: { dispatchedAttempt, outcome: "unknown" } },
      });
      if (action.count !== 1 || effect.count !== 1) {
        throw new Error("The dispatch outcome lost its locked action or effect");
      }
      if (confirmed) {
        await createGoalBackups(adapter.jobs).releaseIn(
          tx,
          payload.stage,
          payload.workId,
          payload.generation,
        );
      }
      return true;
    }),
  );
  const result = persisted ? outcome : ({ kind: "uncertain", reason: "superseded" } as const);
  if (result.kind === "uncertain") {
    getLogger().warn("goal.tool.uncertain", { reason: result.reason });
  }
  return result;
}

export type AuthorizeRecoveredTool = (
  tx: Prisma.TransactionClient,
  permit: ToolPermit,
  request: ClaimedToolRequest,
) => Promise<boolean>;

/** The attempt handler dispatches the same committed claim, using only its stored request. */
export async function recoverUnsentTool(
  job: GoalJobPayload,
  adapter: ClaimedToolAdapter,
  authorize: AuthorizeRecoveredTool,
): Promise<"unrelated" | "handled"> {
  if (job.stage !== "attempt" || !job.workId.startsWith("claim/")) return "unrelated";
  const effectId = job.workId.slice("claim/".length);
  const attempt = BigInt(job.generation);
  const original = await runAsSystem("read unsent goal claim", () =>
    adapter.transaction(async (tx) => {
      const action = await tx.goalAction.findFirst({
        where: { effectId, attempt, state: "sending" },
        select: { goalId: true, actionId: true },
      });
      if (!action) return;
      const effect = await tx.externalEffect.findUnique({
        where: { id: effectId, status: "executing" },
        select: { idempotencyKey: true, request: true },
      });
      if (!effect) return;
      const input = effect.request;
      if (!input || typeof input !== "object" || Array.isArray(input))
        throw new ToolExecutionRefused("request_changed");
      const permit: ToolPermit = { decision: "permit", ...action, effectId, attempt };
      return { permit, request: { effectKey: effect.idempotencyKey, input } };
    }),
  );
  if (!original) return "handled";

  try {
    await executeClaimedTool(original.permit, original.request, adapter, authorize);
  } catch (error) {
    if (!(error instanceof ToolExecutionRefused)) throw error;
    if (error.reason === "already_dispatched" || error.reason === "already_claimed")
      return "handled";
    if (error.reason === "stale_attempt") {
      const pending = await runAsSystem(
        "check whether an interrupted claim still needs cover",
        () =>
          adapter.transaction((tx) =>
            tx.goalAction.findFirst({
              where: { effectId, attempt, state: "sending", effect: { status: "executing" } },
              select: { actionId: true },
            }),
          ),
      );
      if (!pending) return "handled";
    }
    if (
      (error.reason === "expired" || error.reason === "authorization_changed") &&
      (await settleExpiredClaim(adapter, original.permit, original.request))
    )
      return "handled";
    throw error;
  }
  return "handled";
}

// The dispatch transaction rolled back. Re-lock and re-read before releasing a reservation:
// another host may have dispatched this exact attempt in the meantime.
async function settleExpiredClaim(
  adapter: ClaimedToolAdapter,
  permit: ToolPermit,
  request: ClaimedToolRequest,
): Promise<boolean> {
  const { goalId, actionId, effectId, attempt } = permit;
  return runAsSystem("settle an expired goal tool claim", () =>
    adapter.transaction(async (tx) => {
      const locked = await lockAttempt(
        tx,
        permit,
        request.effectKey,
        goalActionRequestDigest(request.input),
      );
      if (locked.reason)
        return locked.reason === "already_claimed" || locked.reason === "stale_attempt";
      if (locked.effect.result?.dispatchedAttempt === String(attempt)) return true;
      const [expired] = await tx.$queryRaw<Array<{ unmarked: boolean }>>`
        SELECT e.result IS NULL AND a."receiptRef" IS NULL AS unmarked
        FROM goal_actions a JOIN goals g ON g.id = a."goalId"
        JOIN external_effects e ON e.id = a."effectId"
        WHERE g.id = ${goalId} AND a."actionId" = ${actionId}
          AND (a."expiresAt" <= clock_timestamp()
            OR g."endsAt" <= (clock_timestamp() AT TIME ZONE 'UTC'))
      `;
      if (!expired) return false;
      if (expired.unmarked) {
        await tx.goalAction.update({
          where: { effectId, attempt, state: "sending" },
          data: { state: "failed" },
        });
        await tx.externalEffect.update({
          where: { id: effectId, status: "executing" },
          data: { status: "completed", result: { outcome: "not_started", reason: "expired" } },
        });
        await releasePayment(tx, goalActionPaymentKey(permit));
      } else {
        await holdUncertainTool(tx, effectId);
      }
      await adapter.jobs.cancelIn(tx, claimedToolBackup(effectId, attempt).key);
      return true;
    }),
  );
}

async function holdUncertainTool(tx: Prisma.TransactionClient, effectId: string) {
  await tx.goalAction.update({ where: { effectId }, data: { state: "uncertain" } });
  await tx.externalEffect.update({
    where: { id: effectId, status: "executing" },
    data: { status: "uncertain" },
  });
}

/** A dispatch backup can never be used as an unsent claim, even if the marker is missing. */
export async function recoverDispatchedTool(
  tx: Prisma.TransactionClient,
  job: GoalJobPayload,
  spaceId: string | undefined,
  tools?: Pick<GoalToolService, "spaceId" | "lookup" | "readCurrentPolicy">,
  proof?: {
    action: OriginalAction;
    runId: string;
    effectKey: string;
    requestHash: string;
    receipt: VerifiedToolReceipt;
  },
) {
  if (job.stage !== "attempt" || !job.workId.startsWith("tool/")) return;
  const effectId = job.workId.slice("tool/".length);
  const attempt = BigInt(job.generation);
  const { key } = goalJobKey({ stage: job.stage, workId: job.workId, generation: job.generation });
  const [action] = await tx.$queryRaw<
    Array<{
      goalId: string;
      actionId: string;
      state: string;
      receiptRef: string | null;
      requestHash: string;
      spaceId: string;
      runId: string | null;
      grantEpoch: bigint;
      connectionVersion: bigint;
      currentGrant: bigint;
      covered: boolean;
    }>
  >`
    SELECT a."goalId", a."actionId", a.state, a."receiptRef", a."requestHash", a."grantEpoch",
           a."connectionVersion", g."spaceId", b."runId", g."grantEpoch" AS "currentGrant",
           EXISTS (SELECT 1 FROM graphile_worker._private_jobs WHERE key = ${key}) AS covered
    FROM goals g JOIN goal_batches b ON b."goalId" = g.id
    JOIN goal_actions a ON a."goalId" = b."goalId" AND a."batchId" = b."batchId"
    WHERE a."effectId" = ${effectId} AND a.attempt = ${attempt} AND a.state IN ('sending', 'uncertain')
    FOR SHARE OF g, b FOR UPDATE OF a
  `;
  // A late payload cannot reopen an uncertainty whose exact backup was already removed.
  if (!action || (action.state === "uncertain" && !action.covered)) return;
  if (action.spaceId !== spaceId || (tools && tools.spaceId !== spaceId)) return "review" as const;
  const review = action.covered ? ("review" as const) : undefined;
  const [effect] = await tx.$queryRaw<
    Array<{
      effectKey: string;
      request: unknown;
      now: Date;
    }>
  >`
    SELECT "idempotencyKey" AS "effectKey", request, clock_timestamp() AT TIME ZONE 'UTC' AS now
    FROM external_effects
    WHERE id = ${effectId} AND "spaceId" = ${spaceId} AND "runId" = ${action.runId}
      AND status = ${action.state === "sending" ? "executing" : "uncertain"}
      AND result->>'dispatchedAttempt' = ${job.generation}
    FOR UPDATE
  `;
  if (!effect || !action.runId) return review;
  const { goalId, actionId, requestHash, runId } = action;
  const original: OriginalAction = Object.freeze({ goalId, actionId, effectId, attempt });
  if (
    proof &&
    (action.state !== "uncertain" ||
      proof.action.goalId !== goalId ||
      proof.action.actionId !== actionId ||
      proof.runId !== runId ||
      proof.effectKey !== effect.effectKey ||
      proof.requestHash !== requestHash)
  )
    return review;

  // Commit uncertainty before releasing the locks for lookup. A missing answer must keep the cover.
  if (action.state === "sending") await holdUncertainTool(tx, effectId);
  const request = JsonObject.safeParse(effect.request);
  const policy =
    tools?.lookup &&
    action.grantEpoch === action.currentGrant &&
    request.success &&
    goalActionRequestDigest(request.data) === requestHash
      ? await tools.readCurrentPolicy(tx, { goalId, actionId, effectId })
      : null;
  const decision = chooseEffectRecovery(
    { state: "uncertain", conflict: action.receiptRef !== null },
    {
      lookup: !!tools?.lookup,
      readPermitted:
        !!policy &&
        policy.grantEpoch === action.grantEpoch &&
        policy.connectionVersion === action.connectionVersion &&
        policy.recipient === request.data?.recipient,
      writePermitted: false,
      dedupUntil: null,
    },
    effect.now.toISOString(),
  );
  if (decision !== "lookup") return review;
  if (!proof) return { action: original, runId, effectKey: effect.effectKey, requestHash };
  if (proof.receipt.source !== "lookup") return review;
  const recorded = await recordToolReceiptIn(tx, original, proof.receipt);
  if (recorded.code === "unresolved" && recorded.reason !== "not_applied") return review;
}

export type ResumeAttempt = {
  runId: string;
  threadId: string;
  botId: string;
  attemptId: string;
  workerId: string;
  fence: number;
  signal?: AbortSignal;
};

export interface ApprovedResumePort {
  /** Only the host that read the original attachment may resume an unmarked group claim. */
  claimedAttempt?: bigint;
  liveAttempt(runId: string): Promise<ResumeAttempt | null>;
  currentPolicy: GoalToolService["readCurrentPolicy"];
  adapter: ClaimedToolAdapter;
}

type Refusal = DispatchRefusalReason | "stale_attempt" | "not_this_run" | "changed_after_approval";
export type ApprovedToolResume =
  | { kind: "refused"; reason: Refusal }
  | {
      kind: "effect";
      actionId: string;
      effectId: string;
      state: "confirmed" | "sending" | "uncertain";
      receiptRef: string | null;
      attempt: bigint;
    };

type FrozenAction = {
  spaceId: string;
  goalId: string;
  batchId: string;
  threadId: string;
  botId: string;
  sameRun: boolean;
  live: boolean;
  currentGrant: bigint;
  unmarked: boolean;
  grantEpoch: bigint;
  connectionVersion: bigint;
  expiresAt: Date;
  requestHash: string;
  intentRef: string | null;
  effectId: string;
  effectKey: string;
  request: unknown;
  tool: string;
  state: string;
  status: string;
  receiptRef: string | null;
  attempt: bigint;
};

function refused(reason: Refusal): ApprovedToolResume {
  return { kind: "refused", reason };
}

/** A displayed filename need not equal the artifact family key. */
async function currentAttachment(
  tx: Prisma.TransactionClient,
  { spaceId, state }: FrozenAction,
  input: Prisma.InputJsonObject,
) {
  const attachment = input.attachment;
  if (typeof attachment !== "string") return false;
  const parts = /^(.+)@([1-9][0-9]*)$/.exec(attachment);
  if (!parts) return false;
  const family = input.artifactFamilyId ?? parts[1];
  if (typeof family !== "string") return false;
  const historical =
    input.tool === "post_to_group" && (state === "confirmed" || state === "uncertain");
  const fileId = historical && typeof input.artifactId === "string" ? input.artifactId : null;
  const [file] = await tx.$queryRaw<
    Array<{ id: string; name: string; version: number; hash: string }>
  >`
    SELECT id, name, version, hash FROM artifacts
    WHERE "spaceId"=${spaceId} AND COALESCE("rootArtifactId",id)=${family}
      AND (${fileId}::text IS NULL OR id=${fileId})
    ORDER BY version DESC LIMIT 1 FOR SHARE
  `;
  if (!file || String(file.version) !== parts[2]) return false;
  if (input.tool !== "post_to_group" && input.artifactFamilyId === undefined)
    return input.artifactId === undefined && input.contentDigest === undefined;
  return (
    file.id === input.artifactId &&
    file.name === parts[1] &&
    file.version === input.artifactVersion &&
    file.hash === input.contentDigest
  );
}

/** Resolve a server-selected card to the original request. The ordinary dispatch path
 * owns the claim, the second authorization under lock and the durable send marker. */
export async function resumeApprovedTool(
  runId: string,
  messageId: string,
  actionId: string,
  port: ApprovedResumePort,
): Promise<ApprovedToolResume> {
  const attempt = await port.liveAttempt(runId);
  if (!attempt || attempt.runId !== runId || attempt.signal?.aborted)
    return refused("stale_attempt");
  const { adapter } = port;
  const read = (tx: Prisma.TransactionClient) => tx.$queryRaw<FrozenAction[]>`
    SELECT g."spaceId", g.id AS "goalId", b."batchId", r."threadId", r."botId",
      (r."threadId"=g."threadId" AND r."botId"=g."botId" AND r."spaceId"=g."spaceId"
       AND r."userId"=g."ownerId" AND r.trigger='goal') AS "sameRun",
      (r.status='running' AND r."leaseOwner"=${attempt.workerId} AND r."leaseFence"=${attempt.fence}
       AND r."leaseExpiresAt" > (clock_timestamp() AT TIME ZONE 'UTC') AND
       EXISTS (SELECT 1 FROM attempts t WHERE t.id=${attempt.attemptId} AND t."runId"=r.id
         AND t.fence=r."leaseFence" AND t.status='running')) AS live,
      g."grantEpoch" AS "currentGrant", a."grantEpoch", a."connectionVersion",
      a."expiresAt" AT TIME ZONE 'UTC' AS "expiresAt", a."requestHash", a."intentRef", a."effectId",
      e."idempotencyKey" AS "effectKey", e.request, e.kind AS tool, a.state, e.status,
      a."receiptRef", a.attempt, e.result IS NULL AS unmarked
    FROM runs r JOIN goal_batches b ON b."runId"=r.id AND b.state='open'
    JOIN goals g ON g.id=b."goalId" AND g.generation=b.generation
    JOIN goal_actions a ON a."goalId"=g.id AND a."batchId"=b."batchId"
    JOIN external_effects e ON e.id=a."effectId" AND e."runId"=r.id AND e."spaceId"=g."spaceId"
    WHERE r.id=${runId} AND a."waitMessageId"=${messageId} AND a."actionId"=${actionId}
    LIMIT 2
  `;
  const [row, duplicate] = await runAsSystem("load the answered goal card", () =>
    adapter.transaction(read),
  );
  if (!row || duplicate) return refused("not_this_run");
  if (!row.sameRun || row.threadId !== attempt.threadId || row.botId !== attempt.botId)
    return refused("changed_after_approval");
  if (!row.live) return refused("stale_attempt");
  if (row.grantEpoch !== row.currentGrant) return refused("authorization_changed");
  const parsed = JsonObject.safeParse(row.request);
  if (
    !parsed.success ||
    parsed.data.tool !== row.tool ||
    goalActionRequestDigest(parsed.data) !== row.requestHash
  )
    return refused("request_changed");
  const args = JsonObject.safeParse(parsed.data.args);
  if (!args.success) return refused("request_changed");
  const input = parsed.data as Prisma.InputJsonObject;
  const {
    goalId,
    batchId,
    effectId,
    effectKey,
    requestHash,
    grantEpoch,
    connectionVersion,
    expiresAt,
    intentRef,
  } = row;
  const policy = async (tx: Prisma.TransactionClient): Promise<DispatchPolicy> => {
    const p = await port.currentPolicy(tx, { goalId, actionId, effectId });
    if (!p) throw new ToolExecutionRefused("authorization_changed");
    const current = await port.liveAttempt(runId);
    if (
      !current ||
      current.fence !== attempt.fence ||
      current.runId !== runId ||
      current.attemptId !== attempt.attemptId ||
      current.workerId !== attempt.workerId ||
      current.threadId !== row.threadId ||
      current.botId !== row.botId ||
      current.signal?.aborted
    )
      throw new ToolExecutionRefused("stale_attempt");
    if (!(await currentAttachment(tx, row, input)))
      throw new ToolExecutionRefused("attachment_changed");
    return p;
  };
  try {
    // When the original worker stops between the claim and the dispatch marker,
    // only the new live Attempt may continue that same group post.
    const resumeClaim =
      port.claimedAttempt === row.attempt &&
      row.tool === "post_to_group" &&
      row.state === "sending" &&
      row.status === "executing" &&
      row.unmarked &&
      row.receiptRef === null &&
      row.attempt > 0n;
    if (!resumeClaim && (row.state === "sending" || row.state === "uncertain")) {
      const expected = row.state === "sending" ? "executing" : "uncertain";
      if (row.status !== expected || row.receiptRef !== null) return refused("not_approved");
      const p = await runAsSystem("verify a pending goal effect", () =>
        adapter.transaction(policy),
      );
      const reason = dispatchPolicyRefusal(parsed.data, row, p);
      if (reason) return refused(reason);
      return {
        kind: "effect",
        actionId,
        effectId,
        state: row.state,
        receiptRef: null,
        attempt: row.attempt,
      };
    }
    if (
      !resumeClaim &&
      !(row.state === "approved" && row.status === "approved") &&
      !(row.state === "confirmed" && row.status === "completed")
    )
      return refused("not_approved");
    const call: ApprovedGoalTool = {
      intent: {
        goalId,
        batchId,
        actionId,
        requestHash,
        policyVersion: grantEpoch,
        connectionVersion,
        expiresAt,
        intentRef,
      },
      messageId,
      effectId,
      request: { effectKey, input },
      readCurrentPolicy: policy,
    };
    const live = { ...attempt, name: row.tool, args: args.data };
    const result = resumeClaim
      ? await executeClaimedTool(
          { decision: "permit", goalId, actionId, effectId, attempt: row.attempt },
          call.request,
          adapter,
          { attempt: live, call, payment: undefined },
        )
      : await dispatchGoalTool(call, adapter, live);
    const n = row.state === "approved" ? row.attempt + 1n : row.attempt;
    return result.kind === "receipt"
      ? {
          kind: "effect",
          state: "confirmed",
          receiptRef: result.receiptRef,
          actionId,
          effectId,
          attempt: n,
        }
      : { kind: "effect", state: "uncertain", receiptRef: null, actionId, effectId, attempt: n };
  } catch (error) {
    if (!(error instanceof ToolExecutionRefused)) throw error;
    if (error.reason === "wrong_action") return refused("unknown_action");
    if (error.reason === "already_dispatched") return refused("already_claimed");
    return refused(error.reason === "wrong_effect_key" ? "request_changed" : error.reason);
  }
}
