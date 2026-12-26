import { createHash } from "node:crypto";
import { stableJsonValue } from "@rakazo/core/node/approval-effect-key";
import type { Prisma } from "../database/client.js";
import { IsolationError } from "../database/scope.js";
import type { GoalSession } from "./scope.js";
import { requireGoalScope } from "./scope.js";

/**
 * The check a goal action's answer runs under its locks, before T5 writes the decision. The
 * caller opens the transaction in a system context and takes the rows in the order writers do:
 * the Space advisory lock, the member, the chat, the goal, the batch, the action, the effect it
 * names, the sources, then the connections. Everything the client sent is a claim: each value is
 * compared with what the database holds once the locks are taken. The frozen content is what the
 * database holds for it: the request the action's effect sends once it names one, otherwise the
 * input revisions themselves; its digest must still be the recorded `requestHash` and it must
 * carry every named input revision. The deadline is judged on `clock_timestamp()` read
 * after the locks (through `dbNow`, at the last step), and a reading at or past `expiresAt` is
 * expired. Nothing is written and nothing is dispatched here: a permit holds for this transaction
 * only, and a card from before a revoked grant was given again (the goal's grantEpoch rose) does
 * not carry over.
 */

/** The approval card the answerer names: the one waiting on this action in the goal's private chat. */
export interface ApprovalCard {
  /** The member instance when the card was sent (`space_members.id`). */
  readonly member: string;
  /** The card message id (`goal_actions.waitMessageId`). */
  readonly messageId: string;
  /** The action number the card points at. */
  readonly actionId: string;
  /** Digest of the frozen preview the member saw. */
  readonly previewDigest: string;
}

/** The frozen action binding the answerer names, read from the server's record, never the client. */
export interface ApprovalAction {
  /** Frozen input revisions the approval names, each `<id>@<version>` (e.g. `"p1@2"`). */
  readonly inputs: readonly string[];
  /** Decimal version 1..2^63-1 of the goal generation. */
  readonly generation: string;
  /** Decimal version; equals the goal's `grantEpoch` (`answer` approvalVersion). */
  readonly grantEpoch: string;
  /** Decimal version; the binding number of the connection instance. */
  readonly connectionVersion: string;
}

export type ApprovalInvalidReason =
  | "card_unknown"
  | "card_mismatch"
  | "not_pending"
  | "member_changed"
  | "preview_changed"
  | "inputs_changed"
  | "generation_changed"
  | "grant_changed"
  | "connection_changed"
  | "batch_changed"
  | "expired";

export interface ApprovalPermit {
  readonly outcome: "permit";
  readonly goalId: string;
  readonly batchId: string;
  readonly runId: string | null;
  readonly actionId: string;
  readonly memberId: string;
  readonly threadId: string;
  readonly messageId: string;
  readonly inputs: readonly string[];
  readonly requestHash: string;
  readonly previewDigest: string;
  readonly generation: bigint;
  readonly grantEpoch: bigint;
  readonly connectionVersion: bigint;
  readonly expiresAt: Date;
  readonly decidedAt: Date;
}

export interface ApprovalInvalidated {
  readonly outcome: "invalidated";
  readonly reason: ApprovalInvalidReason;
}

export type ApprovalVerdict = ApprovalPermit | ApprovalInvalidated;

const MAX_BIGINT = 9_223_372_036_854_775_807n;
const VERSION_PATTERN = /^[1-9][0-9]{0,18}$/;

type ActionRow = {
  goalId: string;
  actionId: string;
  batchId: string;
  effectId: string | null;
  requestHash: string;
  intentRef: string | null;
  grantEpoch: bigint;
  connectionVersion: bigint;
  expiresAt: Date;
  waitMessageId: string | null;
  state: string;
};

// Each value the answerer sends is checked before any row is read, and a refusal names only the
// field, never the value.
function claimText(value: unknown, what: string): string {
  if (typeof value !== "string" || value.trim().length === 0) {
    throw new TypeError(`validateApprovalIn needs ${what}`);
  }
  return value;
}

function claimVersion(value: unknown, what: string): bigint {
  if (typeof value !== "string" || !VERSION_PATTERN.test(value) || BigInt(value) > MAX_BIGINT) {
    throw new TypeError(`validateApprovalIn needs ${what}`);
  }
  return BigInt(value);
}

function claimInputs(value: unknown): string[] {
  if (!Array.isArray(value) || value.length === 0) {
    throw new TypeError("validateApprovalIn needs at least one frozen input");
  }
  const inputs: string[] = [];
  for (let index = 0; index < value.length; index += 1) {
    inputs.push(claimText(value[index], "a frozen input"));
  }
  return inputs;
}

// The digest the action froze in `requestHash`: the exact request it covers. Same formula as
// `goalActionRequestDigest` in `@rakazo/core`, copied because no package entry exports it yet
// (packages/core/src/node/goal-action-key.ts).
function requestDigest(value: unknown): string {
  return createHash("sha256").update(stableJsonValue(value)).digest("hex");
}

// Every string a frozen request carries, however deeply nested: the input revisions it names.
function collectStrings(value: unknown, found: Set<string>): void {
  if (typeof value === "string") found.add(value);
  else if (Array.isArray(value)) for (const item of value) collectStrings(item, found);
  else if (typeof value === "object" && value !== null) {
    for (const item of Object.values(value)) collectStrings(item, found);
  }
}

// Whether the frozen content still hashes to the recorded digest and carries every named input.
function frozenContentHolds(
  recordedHash: string,
  content: unknown,
  inputs: readonly string[],
): boolean {
  if (requestDigest(content) !== recordedHash) return false;
  const carried = new Set<string>();
  collectStrings(content, carried);
  return inputs.every((revision) => carried.has(revision));
}

function invalidated(reason: ApprovalInvalidReason): ApprovalInvalidated {
  return Object.freeze({ outcome: "invalidated", reason });
}

/** Reads the database clock inside `tx`, for judging the deadline after the locks are held. */
export function databaseNowIn(tx: Prisma.TransactionClient): () => Promise<Date> {
  return async () => {
    const [row] = await tx.$queryRaw<Array<{ now: Date }>>`SELECT clock_timestamp() AS "now"`;
    if (!row) throw new TypeError("validateApprovalIn needs a database clock reading");
    return row.now;
  };
}

export async function validateApprovalIn(
  tx: Prisma.TransactionClient,
  session: GoalSession,
  card: ApprovalCard,
  action: ApprovalAction,
  dbNow: () => Promise<Date>,
): Promise<ApprovalVerdict> {
  const member = claimText(card.member, "a card member");
  const messageId = claimText(card.messageId, "a card message id");
  const actionId = claimText(card.actionId, "a card action id");
  const previewDigest = claimText(card.previewDigest, "a card preview digest");
  const inputs = claimInputs(action.inputs);
  const generation = claimVersion(action.generation, "a decimal generation version");
  const grantEpoch = claimVersion(action.grantEpoch, "a decimal grant epoch version");
  const connectionVersion = claimVersion(action.connectionVersion, "a decimal connection version");

  // The card message names its action. The answerer's action number may differ: that is compared
  // under the action's lock, and never reaches past this lookup.
  const [found] = await tx.$queryRaw<Array<{ goalId: string; actionId: string; batchId: string }>>`
    SELECT "goalId", "actionId", "batchId" FROM "goal_actions" WHERE "waitMessageId" = ${messageId}
  `;
  if (!found) return invalidated("card_unknown");
  const goalId = found.goalId;

  // The session's own goal in its own private chat, with the member instance it holds now.
  const scope = await requireGoalScope(tx, session, goalId);

  // The scope check read the goal without its lock: hold the goal row now and confirm it still
  // binds the same member instance and private chat, as a fresh scope check would find.
  const [goal] = await tx.$queryRaw<
    Array<{
      spaceId: string;
      ownerId: string;
      membershipId: string;
      threadId: string | null;
      botId: string | null;
      generation: bigint;
      grantEpoch: bigint;
    }>
  >`
    SELECT "spaceId", "ownerId", "membershipId", "threadId", "botId", "generation", "grantEpoch"
    FROM "goals" WHERE "id" = ${goalId} FOR SHARE
  `;
  if (
    !goal ||
    goal.spaceId !== session.spaceId ||
    goal.ownerId !== session.userId ||
    goal.membershipId !== scope.memberId ||
    goal.threadId !== scope.threadId ||
    goal.botId !== scope.botId
  ) {
    throw new IsolationError();
  }

  const [batch] = await tx.$queryRaw<
    Array<{ runId: string | null; generation: bigint; state: string }>
  >`
    SELECT "runId", "generation", "state" FROM "goal_batches"
    WHERE "goalId" = ${goalId} AND "batchId" = ${found.batchId}
    FOR SHARE
  `;
  if (!batch) return invalidated("batch_changed");

  const [row] = await tx.$queryRaw<Array<ActionRow>>`
    SELECT "goalId", "actionId", "batchId", "effectId", "requestHash", "intentRef", "grantEpoch",
      "connectionVersion", "expiresAt", "waitMessageId", "state"
    FROM "goal_actions"
    WHERE "goalId" = ${goalId} AND "actionId" = ${found.actionId}
    FOR UPDATE
  `;
  if (!row) return invalidated("card_unknown");

  // The frozen request the approval covers: once the action names the effect that sends it, that
  // effect's request; before one is named (A10 allows none until sending), the input revisions.
  let frozen: unknown = { inputs };
  if (row.effectId !== null) {
    const [effect] = await tx.$queryRaw<Array<{ request: unknown }>>`
      SELECT "request" FROM "external_effects" WHERE "id" = ${row.effectId} FOR SHARE
    `;
    if (!effect) return invalidated("inputs_changed");
    frozen = effect.request;
  }

  // Hold the goal's sources and the connections they name, in key order, before comparing.
  const sources = await tx.$queryRaw<
    Array<{ sourceId: string; epoch: bigint; bindingRef: string; enabled: boolean }>
  >`
    SELECT "sourceId", "epoch", "bindingRef", "enabled" FROM "goal_sources"
    WHERE "goalId" = ${goalId} ORDER BY "sourceId" FOR SHARE
  `;
  const enabledSources = sources.filter((source) => source.enabled);
  const connectionIds = [...new Set(enabledSources.map((source) => source.bindingRef))].sort();
  const connections =
    connectionIds.length === 0
      ? []
      : await tx.$queryRaw<Array<{ id: string; status: string }>>`
          SELECT "id", "status" FROM "connections"
          WHERE "id" = ANY(${connectionIds}::text[]) ORDER BY "id" FOR SHARE
        `;
  const connected = new Set(
    connections.filter((connection) => connection.status === "connected").map((c) => c.id),
  );

  if (row.waitMessageId !== messageId || row.actionId !== actionId) {
    return invalidated("card_mismatch");
  }
  if (row.state !== "pending") return invalidated("not_pending");
  if (member !== scope.memberId) return invalidated("member_changed");
  if (row.intentRef !== previewDigest) return invalidated("preview_changed");
  if (!frozenContentHolds(row.requestHash, frozen, inputs)) {
    return invalidated("inputs_changed");
  }
  if (generation !== goal.generation || generation !== batch.generation) {
    return invalidated("generation_changed");
  }
  if (grantEpoch !== row.grantEpoch || grantEpoch !== goal.grantEpoch) {
    return invalidated("grant_changed");
  }
  if (
    connectionVersion !== row.connectionVersion ||
    enabledSources.length === 0 ||
    enabledSources.some(
      (source) => source.epoch !== connectionVersion || !connected.has(source.bindingRef),
    )
  ) {
    return invalidated("connection_changed");
  }
  // The locked action must still sit in the batch the unlocked lookup named, the one this
  // transaction holds: a row replaced while the scope lock was waited for can name another.
  if (row.batchId !== found.batchId || batch.state !== "open") {
    return invalidated("batch_changed");
  }

  // Last, on the clock read once the locks are held: a deadline reached exactly has passed.
  const judged = await dbNow();
  if (!(judged instanceof Date) || Number.isNaN(judged.getTime())) {
    throw new TypeError("validateApprovalIn needs a valid database clock reading");
  }
  if (judged.getTime() >= row.expiresAt.getTime()) return invalidated("expired");

  return Object.freeze({
    outcome: "permit",
    goalId,
    batchId: row.batchId,
    runId: batch.runId,
    actionId: row.actionId,
    memberId: scope.memberId,
    threadId: scope.threadId,
    messageId,
    inputs: Object.freeze([...inputs]),
    requestHash: row.requestHash,
    previewDigest: row.intentRef,
    generation,
    grantEpoch,
    connectionVersion,
    expiresAt: new Date(row.expiresAt.getTime()),
    decidedAt: new Date(judged.getTime()),
  });
}
