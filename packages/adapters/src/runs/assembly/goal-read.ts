import { createHash } from "node:crypto";
import type { GoalActionScope } from "@rakazo/core";
import { decideGoalAction } from "@rakazo/core";
import type { OpenBatch } from "@rakazo/db";
import { assembleGoalContext } from "./goal-context.js";

/** The capability a read-only step runs under; it has to sit in every set of the scope. */
export const READ_ONLY_CAPABILITY = "read";

/**
 * The claimed goal batch a read-only step runs for: the batch id, run and generation of the
 * batch `openBatchIn` opened, under the goal whose work it carries.
 */
export type ReadOnlyClaim = Readonly<Pick<OpenBatch, "batchId" | "runId" | "generation">> & {
  readonly goalId: string;
};

/** One verified step receipt, as a goal's checkpoint keeps it. */
export interface ReadOnlyReceipt {
  readonly stepKey: string;
  readonly artifactRef: string;
  readonly digest: string;
}

/** A confirmed snapshot before this step, and the checkpoint step whose receipt proves it. */
export interface ReadOnlyPrevious {
  readonly stepKey: string;
  readonly quoteMicros: string;
  readonly verifiedDraftDigest?: string;
}

/** Everything the caller proved and read before a read-only step runs. */
export interface ReadOnlyContext {
  /** The signed-in account and the Space the goal's membership was proved under. */
  readonly account: { readonly userId: string; readonly spaceId: string };
  /** The goal row: its owner, Space, private chat and bot. */
  readonly goal: {
    readonly ownerId: string;
    readonly spaceId: string;
    readonly threadId: string;
    readonly botId: string;
  };
  /** The private chat the goal names, as stored: its Space, member and bot. */
  readonly chat: {
    readonly id: string;
    readonly spaceId: string;
    readonly memberUserId: string;
    readonly memberBotId: string;
  };
  /** The goal's delegation generation now. */
  readonly generation: bigint;
  /** What is authorized right now: the owner's delegation, the member, the connection and the tool. */
  readonly scope: GoalActionScope;
  /** Whether the batch has a model or write tools enabled; both must be false for the read-only path. */
  readonly capabilities: { readonly model: boolean; readonly writeTools: boolean };
  /** The source read this step makes: the step key, e.g. "p1@2", and the quote in integer micro-units. */
  readonly source: { readonly stepKey: string; readonly quoteMicros: string };
  /** The confirmed earlier snapshot this read is compared with, or null on the first read. */
  readonly previous: ReadOnlyPrevious | null;
  /** Verified step receipts of the goal. */
  readonly receipts: readonly ReadOnlyReceipt[];
  readonly unresolvedAction?: string;
}

/** The private draft reference a read-only step produced: where it lives and its digest. */
export interface ReadOnlyDraftRef {
  readonly artifactRef: string;
  readonly digest: string;
}

/** What a read-only step consumed: never a model, never an outbound send. */
export interface ReadOnlyUsage {
  readonly modelCalls: 0;
  readonly outboundSends: 0;
}

export type ReadOnlyWaitReason =
  | "stale_generation"
  | "unauthorized"
  | "not_read_only"
  | "pending_action"
  | "missing_checkpoint"
  | "checkpoint_conflict";

export type ReadOnlyGoalResult =
  | {
      readonly kind: "unchanged";
      readonly stepKey: string;
      readonly quoteMicros: string;
      readonly usage: ReadOnlyUsage;
    }
  | {
      readonly kind: "draft";
      readonly stepKey: string;
      readonly reference: ReadOnlyDraftRef;
      readonly reused: boolean;
      readonly usage: ReadOnlyUsage;
    }
  | { readonly kind: "wait"; readonly reason: ReadOnlyWaitReason; readonly usage: ReadOnlyUsage };

const MAX_VERSION = 9223372036854775807n;

// The same token character set the checkpoint accepts: no whitespace, no control character.
const TOKEN_256 = /^[^\s\p{Cc}]{1,256}$/u;
const TOKEN_512 = /^[^\s\p{Cc}]{1,512}$/u;
const TOKEN_128 = /^[^\s\p{Cc}]{1,128}$/u;
const QUOTE_MICROS = /^(?:0|[1-9][0-9]{0,18})$/;

/** A read-only step never spends a model call or sends anything. */
const USAGE: ReadOnlyUsage = Object.freeze({ modelCalls: 0, outboundSends: 0 });

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function recordOf(value: unknown, what: string): Record<string, unknown> {
  if (!isRecord(value)) throw new TypeError(`${what} is an object`);
  return value;
}

function nameOf(value: unknown, what: string): void {
  if (typeof value !== "string" || value.length === 0) {
    throw new TypeError(`${what} is a non-empty string`);
  }
}

function tokenOf(value: unknown, pattern: RegExp, what: string): void {
  if (typeof value !== "string" || !pattern.test(value)) throw new TypeError(`${what} is a token`);
}

function quoteOf(value: unknown, what: string): void {
  if (typeof value !== "string" || !QUOTE_MICROS.test(value)) {
    throw new TypeError(`${what} is whole micro-units`);
  }
  if (BigInt(value) > MAX_VERSION) throw new TypeError(`${what} fits in a signed 64-bit integer`);
}

function generationOf(value: unknown, what: string): void {
  if (typeof value !== "bigint" || value < 1n || value > MAX_VERSION) {
    throw new TypeError(`${what} is a generation in a signed 64-bit integer`);
  }
}

function actionList(value: unknown, what: string): readonly string[] {
  if (!Array.isArray(value)) throw new TypeError(`${what} is a list of strings`);
  for (const action of value) {
    if (typeof action !== "string") throw new TypeError(`${what} is a list of strings`);
  }
  return value as readonly string[];
}

function scopeOf(value: unknown): void {
  const scope = recordOf(value, "context.scope");
  actionList(scope.goal, "context.scope.goal");
  actionList(scope.member, "context.scope.member");
  actionList(scope.connection, "context.scope.connection");
  actionList(scope.tool, "context.scope.tool");
}

function receiptOf(value: unknown, what: string): void {
  const receipt = recordOf(value, what);
  tokenOf(receipt.stepKey, TOKEN_256, `${what}.stepKey`);
  tokenOf(receipt.artifactRef, TOKEN_512, `${what}.artifactRef`);
  tokenOf(receipt.digest, TOKEN_128, `${what}.digest`);
}

/**
 * A malformed call is a caller bug, never a result: every field is checked before authorization
 * runs, so a bad shape cannot be mistaken for a wait the caller might retry.
 */
function assertInputs(claim: unknown, context: unknown): void {
  const c = recordOf(claim, "claim");
  nameOf(c.goalId, "claim.goalId");
  nameOf(c.batchId, "claim.batchId");
  nameOf(c.runId, "claim.runId");
  generationOf(c.generation, "claim.generation");

  const ctx = recordOf(context, "context");
  const account = recordOf(ctx.account, "context.account");
  nameOf(account.userId, "context.account.userId");
  nameOf(account.spaceId, "context.account.spaceId");
  const goal = recordOf(ctx.goal, "context.goal");
  nameOf(goal.ownerId, "context.goal.ownerId");
  nameOf(goal.spaceId, "context.goal.spaceId");
  nameOf(goal.threadId, "context.goal.threadId");
  nameOf(goal.botId, "context.goal.botId");
  const chat = recordOf(ctx.chat, "context.chat");
  nameOf(chat.id, "context.chat.id");
  nameOf(chat.spaceId, "context.chat.spaceId");
  nameOf(chat.memberUserId, "context.chat.memberUserId");
  nameOf(chat.memberBotId, "context.chat.memberBotId");
  generationOf(ctx.generation, "context.generation");
  scopeOf(ctx.scope);
  const capabilities = recordOf(ctx.capabilities, "context.capabilities");
  if (typeof capabilities.model !== "boolean") {
    throw new TypeError("context.capabilities.model is a boolean");
  }
  if (typeof capabilities.writeTools !== "boolean") {
    throw new TypeError("context.capabilities.writeTools is a boolean");
  }
  const source = recordOf(ctx.source, "context.source");
  tokenOf(source.stepKey, TOKEN_256, "context.source.stepKey");
  quoteOf(source.quoteMicros, "context.source.quoteMicros");
  if (ctx.previous !== null) {
    const previous = recordOf(ctx.previous, "context.previous");
    tokenOf(previous.stepKey, TOKEN_256, "context.previous.stepKey");
    quoteOf(previous.quoteMicros, "context.previous.quoteMicros");
  }
  if (!Array.isArray(ctx.receipts)) throw new TypeError("context.receipts is a list");
  for (let index = 0; index < ctx.receipts.length; index++) {
    receiptOf(ctx.receipts[index], `context.receipts[${index}]`);
  }
}

/**
 * Why this read may not run now, or null when it may: the claim still holds the goal's current
 * delegation, the account, Space, private chat and bot all name the same goal, the read capability
 * is allowed now, and neither a model nor a write tool is enabled on the batch.
 */
export function readOnlyRefusal(
  claim: ReadOnlyClaim,
  context: Pick<
    ReadOnlyContext,
    "generation" | "account" | "goal" | "chat" | "scope" | "capabilities"
  >,
): ReadOnlyWaitReason | null {
  if (claim.generation !== context.generation) return "stale_generation";
  const { account, goal, chat } = context;
  if (
    account.userId !== goal.ownerId ||
    account.spaceId !== goal.spaceId ||
    chat.id !== goal.threadId ||
    chat.spaceId !== goal.spaceId ||
    chat.memberUserId !== account.userId ||
    chat.memberBotId !== goal.botId
  ) {
    return "unauthorized";
  }
  if (decideGoalAction(context.scope, READ_ONLY_CAPABILITY, {}).decision !== "allow") {
    return "unauthorized";
  }
  if (context.capabilities.model !== false || context.capabilities.writeTools !== false) {
    return "not_read_only";
  }
  return null;
}

export function readOnlyDraftContent(goalId: string, stepKey: string, quoteMicros: string): string {
  return JSON.stringify([goalId, stepKey, quoteMicros]);
}

export function readOnlyPreviousFromDraft(
  goalId: string,
  receipt: ReadOnlyReceipt,
  content: string,
): ReadOnlyPrevious | undefined {
  let decoded: unknown;
  try {
    decoded = JSON.parse(content);
  } catch {
    return;
  }
  if (
    !Array.isArray(decoded) ||
    (decoded.length !== 3 &&
      (decoded.length !== 5 || typeof decoded[3] !== "string" || typeof decoded[4] !== "string"))
  )
    return;
  const [draftGoalId, stepKey, quoteMicros] = decoded;
  if (
    draftGoalId !== goalId ||
    stepKey !== receipt.stepKey ||
    typeof quoteMicros !== "string" ||
    !QUOTE_MICROS.test(quoteMicros) ||
    BigInt(quoteMicros) > MAX_VERSION ||
    content !== JSON.stringify(decoded) ||
    createHash("sha256").update(content).digest("hex") !== receipt.digest
  )
    return;
  return {
    stepKey,
    quoteMicros,
    ...(decoded.length === 5 && { verifiedDraftDigest: receipt.digest }),
  };
}

function stepDigest(goalId: string, stepKey: string, quoteMicros: string): string {
  return createHash("sha256")
    .update(readOnlyDraftContent(goalId, stepKey, quoteMicros))
    .digest("hex");
}

/**
 * Reuse confirmed drafts and draft on first read. Wait on conflicting receipts or
 * when the previous quote lacks a matching step and digest.
 */
export function executeReadOnlyGoal(
  claim: ReadOnlyClaim,
  context: ReadOnlyContext,
): ReadOnlyGoalResult {
  assertInputs(claim, context);

  const refusal = readOnlyRefusal(claim, context);
  if (refusal !== null) return { kind: "wait", reason: refusal, usage: USAGE };

  const { stepKey, quoteMicros } = context.source;
  const digest = stepDigest(claim.goalId, stepKey, quoteMicros);
  const fresh = { artifactRef: `goal-draft:${digest}`, digest };

  const prior = context.previous?.stepKey;
  const plan = assembleGoalContext(
    "",
    {
      steps: prior === undefined ? [stepKey] : [prior, stepKey],
      dependencies: prior === undefined ? undefined : new Map([[stepKey, [prior]]]),
      unresolvedAction: context.unresolvedAction,
    },
    context.receipts.map(({ stepKey, artifactRef, digest }) => ({
      step: stepKey,
      artifactRef,
      digest,
    })),
    0,
  );
  if ("wait" in plan) {
    return {
      kind: "wait",
      reason: "actionId" in plan.wait ? "pending_action" : "missing_checkpoint",
      usage: USAGE,
    };
  }
  const confirmed = plan.checkpoints.find((receipt) => receipt.step === stepKey);
  if (confirmed !== undefined) {
    if (confirmed.digest !== digest) {
      return { kind: "wait", reason: "checkpoint_conflict", usage: USAGE };
    }
    return {
      kind: "draft",
      stepKey,
      reference: { artifactRef: confirmed.ref, digest: confirmed.digest },
      reused: true,
      usage: USAGE,
    };
  }

  if (context.previous === null) {
    return { kind: "draft", stepKey, reference: fresh, reused: false, usage: USAGE };
  }

  const previous = context.previous;
  const proof = plan.checkpoints.find((receipt) => receipt.step === previous.stepKey);
  if (!proof) return { kind: "wait", reason: "missing_checkpoint", usage: USAGE };
  if (
    proof.digest !==
    (previous.verifiedDraftDigest ??
      stepDigest(claim.goalId, previous.stepKey, previous.quoteMicros))
  ) {
    return { kind: "wait", reason: "checkpoint_conflict", usage: USAGE };
  }

  if (BigInt(previous.quoteMicros) === BigInt(quoteMicros)) {
    return { kind: "unchanged", stepKey, quoteMicros, usage: USAGE };
  }
  return { kind: "draft", stepKey, reference: fresh, reused: false, usage: USAGE };
}
