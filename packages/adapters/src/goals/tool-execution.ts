import { createHash } from "node:crypto";
import type { GoalJobPayload, JobPublisher } from "@rakazo/adapter-kit";
import { goalJobKey } from "@rakazo/adapter-kit";
import { ClientError, chooseEffectRecovery } from "@rakazo/core";
import { stableJsonValue } from "@rakazo/core/node/approval-effect-key";
import { goalActionRequestDigest } from "@rakazo/core/node/goal-action-key";
import type { Prisma } from "@rakazo/db";
import { lockGoalForWork, runAsSystem } from "@rakazo/db";
import type { GoalActionIntent } from "@rakazo/db/goal-action";
import { stageGoalActionIn } from "@rakazo/db/goal-action";
import { getLogger } from "@rakazo/logging";
import {
  duplicateActionRecordOf,
  resolveDuplicateEffectGate,
} from "../approvals/approval-effect.js";
import { createGoalBackups } from "./backup.js";
import type { ActionClaim, DispatchPolicy, DispatchRefusalReason } from "./dispatch-permission.js";
import { claimActionIn, claimedToolBackup } from "./dispatch-permission.js";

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
  readonly effectId: string;
  readonly request: ClaimedToolRequest;
  readCurrentPolicy(tx: Prisma.TransactionClient): Promise<DispatchPolicy | null>;
}

type ToolAttempt = {
  runId: string;
  attemptId: string;
  workerId: string;
  fence: number;
  name: string;
  args: Record<string, unknown>;
};

/** Only the server can supply the approved effect and independently read its current policy. */
export async function dispatchGoalTool(
  call: ApprovedGoalTool,
  adapter: ClaimedToolAdapter,
  attempt: ToolAttempt,
): Promise<ToolExecutionResult> {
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
          AND e.id = ${effectId} AND e.kind = ${attempt.name} AND e."idempotencyKey" = ${effectKey}
        FOR SHARE OF b, r, a, e
      `;
      if (!bound) throw new ToolExecutionRefused("stale_attempt");
      const action = await tx.goalAction.findUniqueOrThrow({
        where: { goalId_actionId: { goalId, actionId } },
      });
      if (action.effectId !== effectId) throw new ToolExecutionRefused("wrong_action");
      if (action.state === "confirmed" && bound.status === "completed") {
        const policy = await call.readCurrentPolicy(tx);
        if (!policy) throw new ToolExecutionRefused("authorization_changed");
        const decision = resolveDuplicateEffectGate(duplicateActionRecordOf(action), {
          requestHash,
          grantEpoch: policy.grantEpoch,
          connectionVersion: policy.connectionVersion,
        });
        if (decision.action !== "reuse") throw new ToolExecutionRefused("authorization_changed");
        return { kind: "receipt", effectKey, receiptRef: decision.receipt } as const;
      }
      const claim = await claimActionIn(tx, actionId, requestHash, async (client) => {
        const policy = await call.readCurrentPolicy(client);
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
      return claim;
    }),
  );
  if ("kind" in outcome) return outcome;
  return executeClaimedTool(outcome, { effectKey, input }, adapter);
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
): Promise<ToolExecutionResult> {
  try {
    const receipt = await adapter.send(request, AbortSignal.timeout(SEND_TIMEOUT_MS));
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
  authorizeRecovery?: AuthorizeRecoveredTool,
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

  const dispatch = await runAsSystem("record goal tool dispatch", () =>
    adapter.transaction(async (tx) => {
      const locked = await lockAttempt(tx, permit, effectKey, requestHash);
      if (locked.reason) throw new ToolExecutionRefused(locked.reason);
      if (locked.effect.result?.dispatchedAttempt === dispatchedAttempt) {
        throw new ToolExecutionRefused("already_dispatched");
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
          a."expiresAt" > (clock_timestamp() AT TIME ZONE 'UTC') AS live, clock_timestamp() AT TIME ZONE 'UTC' AS now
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
      await tx.externalEffect.update({
        where: { id: permit.effectId },
        data: { result: { dispatchedAttempt } },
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
      return true;
    }),
  );

  if (!dispatch) return { kind: "uncertain", reason: "conflicting_evidence" };
  const outcome = await sendTool(adapter, { effectKey, input: JSON.parse(canonical) });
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
    if (
      !(error instanceof ToolExecutionRefused) ||
      !["already_dispatched", "already_claimed", "stale_attempt"].includes(error.reason)
    )
      throw error;
  }
  return "handled";
}

async function holdUncertainTool(tx: Prisma.TransactionClient, effectId: string) {
  await tx.goalAction.update({ where: { effectId }, data: { state: "uncertain" } });
  await tx.externalEffect.update({ where: { id: effectId }, data: { status: "uncertain" } });
}

/** A dispatch backup can never be used as an unsent claim, even if the marker is missing. */
export async function recoverDispatchedTool(
  tx: Prisma.TransactionClient,
  job: GoalJobPayload,
  spaceId: string,
) {
  if (job.stage !== "attempt" || !job.workId.startsWith("tool/")) return;
  const effectId = job.workId.slice("tool/".length);
  const [action] = await tx.$queryRaw<{ receiptRef: string | null }[]>`
    SELECT a."receiptRef" FROM goal_actions a
    JOIN goals g ON g.id=a."goalId"
    WHERE a."effectId"=${effectId} AND a.attempt=${BigInt(job.generation)}
      AND a.state='sending' AND g."spaceId"=${spaceId}
    FOR UPDATE OF a
  `;
  if (!action) return;
  const [effect] = await tx.$queryRaw<{ now: Date }[]>`
    SELECT clock_timestamp() AT TIME ZONE 'UTC' AS now FROM external_effects
    WHERE id=${effectId} AND status='executing' AND "spaceId"=${spaceId}
      AND result->>'dispatchedAttempt'=${job.generation}
    FOR UPDATE
  `;
  if (!effect) return;
  const decision = chooseEffectRecovery(
    { state: "uncertain", conflict: action.receiptRef !== null },
    { lookup: false, readPermitted: false, writePermitted: false, dedupUntil: null },
    effect.now.toISOString(),
  );
  if (decision === "review") await holdUncertainTool(tx, effectId);
}
