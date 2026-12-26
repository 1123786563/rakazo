import { createHash } from "node:crypto";
import type { GoalJobPayload, JobPublisher } from "@rakazo/adapter-kit";
import { goalJobKey } from "@rakazo/adapter-kit";
import { ClientError } from "@rakazo/core";
import { stableJsonValue } from "@rakazo/core/node/approval-effect-key";
import type { Prisma } from "@rakazo/db";
import { runAsSystem } from "@rakazo/db";
import { getLogger } from "@rakazo/logging";
import { createGoalBackups } from "./backup.js";
import type { ActionClaim, DispatchRefusalReason } from "./dispatch-permission.js";
import { claimedToolBackup } from "./dispatch-permission.js";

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
  | { kind: "uncertain"; reason: "adapter_interrupted" | "invalid_receipt" | "superseded" };

const SEND_TIMEOUT_MS = 60_000;
const BACKUP_MARGIN_MS = 30_000;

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
    }[]
  >`
    select "batchId", "effectId", "requestHash", attempt, state from goal_actions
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
  return { effect };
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

  await runAsSystem("record goal tool dispatch", () =>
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
      const [current] = await tx.$queryRaw<Array<{ authorized: boolean; live: boolean }>>`
        SELECT (a."grantEpoch" = g."grantEpoch" AND b.generation = g.generation
          AND b.state = 'open' AND g.phase IN ('ready', 'running', 'waiting_input')) AS authorized,
          a."expiresAt" > (clock_timestamp() AT TIME ZONE 'UTC') AS live
        FROM goal_actions a
        JOIN goals g ON g.id = a."goalId"
        JOIN goal_batches b ON b."goalId" = a."goalId" AND b."batchId" = a."batchId"
        WHERE a."goalId" = ${permit.goalId} AND a."actionId" = ${permit.actionId}
      `;
      if (!current?.authorized) throw new ToolExecutionRefused("authorization_changed");
      if (!current.live) throw new ToolExecutionRefused("expired");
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
    }),
  );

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

type AuthorizeRecoveredTool = (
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
