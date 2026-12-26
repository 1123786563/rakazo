import { createHash } from "node:crypto";
import { ClientError } from "@rakazo/core";
import { stableJsonValue } from "@rakazo/core/node/approval-effect-key";
import { goalActionRequestDigest } from "@rakazo/core/node/goal-action-key";
import type { Prisma } from "@rakazo/db";
import { JsonObject, runAsSystem } from "@rakazo/db";
import { getLogger } from "@rakazo/logging";
import type { ActionClaim, DispatchPolicy, DispatchRefusalReason } from "./dispatch-permission.js";
import { claimActionIn } from "./dispatch-permission.js";

export type ToolPermit = Extract<ActionClaim, { decision: "permit" }>;
export type ClaimedToolRequest = Readonly<{ effectKey: string; input: Prisma.InputJsonObject }>;
type Receipt = Readonly<{ effectKey: string; receiptRef: string }>;

export interface ClaimedToolAdapter {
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

export type ToolExecutionResult =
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
  // This base predates B08/B10. Use the same wire tuple until createGoalBackups is available.
  const payload = { version: 1, stage: "attempt", workId, generation };
  return { payload, key: `goal.job:${JSON.stringify([payload.stage, workId, generation])}` };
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
  if (!action || action.effectId !== permit.effectId) return { reason: "wrong_action" } as const;
  if (action.attempt !== permit.attempt) return { reason: "stale_attempt" } as const;
  if (action.state !== "sending") return { reason: "already_claimed" } as const;
  if (action.requestHash !== requestHash) return { reason: "request_changed" } as const;

  const [batch] = await tx.$queryRaw<{ runId: string | null }[]>`
    select "runId" from goal_batches where "goalId" = ${permit.goalId}
      and "batchId" = ${action.batchId} for share
  `;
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
  const { payload, key } = attemptBackup(permit);
  const dispatchedAttempt = payload.generation;

  await runAsSystem("record goal tool dispatch", () =>
    adapter.transaction(async (tx) => {
      const locked = await lockAttempt(tx, permit, effectKey, requestHash);
      if (locked.reason) throw new ToolExecutionRefused(locked.reason);
      if (locked.effect.result?.dispatchedAttempt === dispatchedAttempt) {
        throw new ToolExecutionRefused("already_dispatched");
      }
      await tx.externalEffect.update({
        where: { id: permit.effectId },
        data: { result: { dispatchedAttempt } },
      });
      const backupDelay = SEND_TIMEOUT_MS + BACKUP_MARGIN_MS;
      await tx.$executeRaw`
        select graphile_worker.add_job('goal.recover', ${JSON.stringify(payload)}::json,
          run_at => clock_timestamp() + ${backupDelay}::bigint * interval '1 millisecond',
          job_key => ${key}::text)
      `;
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
        await tx.$executeRaw`select graphile_worker.remove_job(${key}::text)`;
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

/** Identity of the live Run attempt woken after an approval reply. */
export type ResumeAttempt = {
  readonly fence: bigint;
  readonly runId: string;
  readonly threadId: string;
  readonly botId: string;
};

export type ResumeFrozenBinding = {
  readonly recipient: string;
  readonly attachment: string;
  readonly devices: readonly string[];
  readonly quoteMicros: bigint;
};

export interface ApprovedResumePort {
  transaction<T>(work: (tx: Prisma.TransactionClient) => Promise<T>): Promise<T>;
  liveAttempt(runId: string): Promise<ResumeAttempt | null>;
  /** Read current policy under the wallet lock and reserve the quote in this transaction. */
  currentPolicy(
    tx: Prisma.TransactionClient,
    goalId: string,
    frozen: ResumeFrozenBinding,
  ): Promise<DispatchPolicy | null>;
  adapter: ClaimedToolAdapter;
}

export type ApprovedToolResume =
  | {
      readonly kind: "effect";
      readonly actionId: string;
      readonly effectId: string;
      readonly state: "confirmed" | "sending" | "uncertain";
      readonly receiptRef: string | null;
      readonly attempt: bigint;
    }
  | {
      readonly kind: "refused";
      readonly reason:
        | DispatchRefusalReason
        | "stale_attempt"
        | "not_this_run"
        | "changed_after_approval";
    };

type ResumeRefusal = Extract<ApprovedToolResume, { kind: "refused" }>;

const resumeRefused = (reason: ResumeRefusal["reason"]): ResumeRefusal => ({
  kind: "refused",
  reason,
});

const nonBlankResumeString = (value: unknown): value is string =>
  typeof value === "string" && value.trim() !== "";

function readResumeBinding(request: Record<string, unknown>): ResumeFrozenBinding | null {
  const { tool, args, recipient, attachment, devices, quoteMicros } = request;
  if (!nonBlankResumeString(tool) || !JsonObject.safeParse(args).success) return null;
  if (!nonBlankResumeString(recipient) || !nonBlankResumeString(attachment)) return null;
  if (!Array.isArray(devices) || !devices.every(nonBlankResumeString)) return null;
  if (typeof quoteMicros !== "number" || !Number.isSafeInteger(quoteMicros) || quoteMicros < 0) {
    return null;
  }
  return {
    recipient,
    attachment,
    devices: [...new Set(devices)],
    quoteMicros: BigInt(quoteMicros),
  };
}

export async function resumeApprovedTool(
  runId: string,
  messageId: string,
  actionId: string,
  port: ApprovedResumePort,
): Promise<ApprovedToolResume> {
  const attempt = await port.liveAttempt(runId);
  if (!attempt || attempt.runId !== runId) return resumeRefused("stale_attempt");

  type RunBinding = { threadId: string | null; botId: string | null; spaceId: string };
  try {
    const ready = await port.transaction(async (tx) => {
      const [run] = await tx.$queryRaw<RunBinding[]>`
        select "threadId", "botId", "spaceId" from runs where id = ${runId}
      `;
      if (!run) return resumeRefused("not_this_run");
      const [goal, other] = await tx.$queryRaw<
        (RunBinding & { goalId: string; batchId: string })[]
      >`
        select g.id as "goalId", g."threadId", g."botId", g."spaceId", b."batchId"
        from goal_batches b join goals g on g.id = b."goalId" and g.generation = b.generation
        where b."runId" = ${runId} and b.state = 'open' limit 2
      `;
      if (!goal || other) return resumeRefused("not_this_run");
      const [action] = await tx.$queryRaw<
        {
          batchId: string;
          waitMessageId: string | null;
          effectId: string | null;
          state: string;
          receiptRef: string | null;
          attempt: bigint;
          requestHash: string;
        }[]
      >`
        select "batchId", "waitMessageId", "effectId", state, "receiptRef", attempt, "requestHash"
        from goal_actions where "goalId" = ${goal.goalId} and "actionId" = ${actionId}
      `;
      if (!action) return resumeRefused("unknown_action");
      if (action.waitMessageId !== messageId || action.batchId !== goal.batchId) {
        return resumeRefused("not_this_run");
      }
      if (
        run.threadId !== goal.threadId ||
        run.botId !== goal.botId ||
        run.spaceId !== goal.spaceId ||
        attempt.threadId !== run.threadId ||
        attempt.botId !== run.botId
      ) {
        return resumeRefused("changed_after_approval");
      }

      const effectId = action.effectId;
      if (effectId === null) return resumeRefused("not_approved");
      const [effect] = await tx.$queryRaw<{ request: unknown; idempotencyKey: string }[]>`
        select request, "idempotencyKey" from external_effects where id = ${effectId}
      `;
      if (!effect) return resumeRefused("not_approved");
      if (action.state === "confirmed") {
        return {
          kind: "effect",
          state: "confirmed",
          receiptRef: action.receiptRef,
          attempt: action.attempt,
          actionId,
          effectId,
        } as const;
      }

      const request = JsonObject.safeParse(effect.request);
      if (!request.success) return resumeRefused("request_changed");
      const frozen = readResumeBinding(request.data);
      if (!frozen) return resumeRefused("request_changed");
      let digest: string;
      try {
        digest = goalActionRequestDigest(request.data);
      } catch (error) {
        if (!(error instanceof TypeError)) throw error;
        return resumeRefused("request_changed");
      }
      if (digest !== action.requestHash) return resumeRefused("request_changed");

      const attachment = /^([^@]+)@([1-9][0-9]*)$/.exec(frozen.attachment);
      if (!attachment) return resumeRefused("attachment_changed");
      const [, family, version] = attachment;
      const [latest] = await tx.$queryRaw<{ version: number }[]>`
        select version from artifacts where coalesce("rootArtifactId", id) = ${family}
          and "spaceId" = ${goal.spaceId} order by version desc limit 1
      `;
      if (!latest || String(latest.version) !== version) return resumeRefused("attachment_changed");

      const policy = await port.currentPolicy(tx, goal.goalId, frozen);
      if (!policy) return resumeRefused("budget_exhausted");
      const claim = await claimActionIn(tx, actionId, digest, policy);
      // A policy port can have reserved funds. Roll back that reservation when the claim fails.
      if (claim.decision === "refused") throw new ToolExecutionRefused(claim.reason);
      return {
        kind: "permit",
        claim,
        request: {
          effectKey: effect.idempotencyKey,
          input: request.data as Prisma.InputJsonObject,
        },
      } as const;
    });
    if (ready.kind !== "permit") return ready;
    const result = await executeClaimedTool(ready.claim, ready.request, port.adapter);
    return {
      kind: "effect",
      actionId: ready.claim.actionId,
      effectId: ready.claim.effectId,
      state: result.kind === "receipt" ? "confirmed" : "uncertain",
      receiptRef: result.kind === "receipt" ? result.receiptRef : null,
      attempt: ready.claim.attempt,
    };
  } catch (error) {
    if (!(error instanceof ToolExecutionRefused)) throw error;
    switch (error.reason) {
      case "wrong_action":
        return resumeRefused("unknown_action");
      case "wrong_effect_key":
        return resumeRefused("request_changed");
      case "already_dispatched":
        return resumeRefused("already_claimed");
      default:
        return resumeRefused(error.reason);
    }
  }
}
