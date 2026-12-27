import { createHash } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import { stableJsonValue } from "@rakazo/core/node/approval-effect-key";
import { Prisma } from "../database/client.js";
import { IsolationError } from "../database/scope.js";
import { groupPostInputHoldsIn, isGroupPost, isInputRevision } from "./approvals/group-card.js";
import type { GoalSession } from "./scope.js";
import { requireGoalScope } from "./scope.js";

/**
 * The check a goal action's answer runs under its locks, before T5 writes the decision. The
 * caller opens the transaction in a system context and takes the rows in the order writers do:
 * the Space advisory lock, the member, the chat, the goal, the batch, the action, the effect it
 * names, the sources, then the connections. Everything the client sent is a claim: each value is
 * compared with what the database holds once the locks are taken. The frozen content is what the
 * database holds for it: the effect's request once the action names an effect, otherwise
 * `{ inputs, connectionBindings }` from the server's frozen action, in its original order.
 * The SHA-256 digest over stable JSON covers both inputs and bindings and must equal
 * `requestHash`. A bound request must name exactly the claimed inputs and carry valid
 * top-level `connectionBindings`. Those bindings, the server's frozen action bindings, and the
 * locked enabled sources must map the same sources to the same connections, regardless of order.
 * Missing bindings invalidate approval. A same-epoch rebind invalidates approval even if the
 * live sources and the action's bindings were replaced together. Each enabled source must also
 * hold the recorded epoch and bind a connected connection of the goal's owner.
 * The deadline is judged on `clock_timestamp()` read after the locks (through
 * `dbNow`, at the last step), and a reading at or past `expiresAt` is expired. Nothing is written
 * and nothing is dispatched here: a permit holds for this transaction only, and a card from before
 * a revoked grant was given again (the goal's grantEpoch rose) does not carry over.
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
  /** Frozen revisions, or the received content reference of one verified group attachment. */
  readonly inputs: readonly string[];
  /** Frozen mapping from source to connection instance, supplied by the server. */
  readonly connectionBindings: readonly {
    readonly sourceId: string;
    readonly bindingRef: string;
  }[];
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

function readConnectionBindings(value: unknown): ApprovalAction["connectionBindings"] | undefined {
  if (!Array.isArray(value) || value.length === 0) return undefined;
  const bindings: Array<ApprovalAction["connectionBindings"][number]> = [];
  const sourceIds = new Set<string>();
  for (const entry of value) {
    if (typeof entry !== "object" || entry === null || Array.isArray(entry)) return undefined;
    const { sourceId, bindingRef } = entry as Record<string, unknown>;
    if (
      typeof sourceId !== "string" ||
      sourceId.trim().length === 0 ||
      typeof bindingRef !== "string" ||
      bindingRef.trim().length === 0 ||
      sourceIds.has(sourceId)
    ) {
      return undefined;
    }
    sourceIds.add(sourceId);
    bindings.push({ sourceId, bindingRef });
  }
  return bindings;
}

// The digest the action froze in `requestHash`: the exact request it covers. Same formula as
// `goalActionRequestDigest` in `@rakazo/core`, copied because no package entry exports it yet
// (packages/core/src/node/goal-action-key.ts).
function requestDigest(value: unknown): string {
  return createHash("sha256").update(stableJsonValue(value)).digest("hex");
}

// The fields of a frozen request that name its inputs: one revision, or a list of them. What the
// request carries elsewhere (a recipient's label, a body, an id) is not an input, whatever it
// looks like.
const INPUT_FIELDS = new Set([
  "artifact",
  "artifacts",
  "attachment",
  "attachments",
  "input",
  "inputs",
]);

// Every string under the fields that name inputs, wherever the request nests them.
function collectInputStrings(value: unknown, found: string[]): void {
  if (Array.isArray(value)) {
    for (const item of value) collectInputStrings(item, found);
  } else if (typeof value === "object" && value !== null) {
    for (const [key, item] of Object.entries(value)) {
      if (INPUT_FIELDS.has(key)) collectStrings(item, found);
      else collectInputStrings(item, found);
    }
  }
}

function collectStrings(value: unknown, found: string[]): void {
  if (typeof value === "string") found.push(value);
  else if (Array.isArray(value)) for (const item of value) collectStrings(item, found);
  else if (typeof value === "object" && value !== null) {
    for (const item of Object.values(value)) collectStrings(item, found);
  }
}

// The input revisions a bound request names: every string under its input fields, and each must
// be a revision. undefined when one is not, so no claim can match it.
function requestInputs(content: unknown): Set<string> | undefined {
  const strings: string[] = [];
  collectInputStrings(content, strings);
  const revisions = new Set<string>();
  for (const value of strings) {
    if (!isInputRevision(value)) return undefined;
    revisions.add(value);
  }
  return revisions;
}

/** A single-result send must cover exactly that revision, including nested attachments. */
export function hasOnlyDeliveryInput(request: unknown, revision: string): boolean {
  if (typeof request !== "object" || request === null || !("inputs" in request)) return false;
  const { inputs } = request;
  if (!Array.isArray(inputs) || inputs.length !== 1 || inputs[0] !== revision) return false;
  const frozen = requestInputs(request);
  return frozen?.size === 1 && frozen.has(revision);
}

// Whether the frozen content still hashes to the recorded digest and, once an effect carries it,
// holds exactly the claimed input revisions: each claimed revision is one the request names, and
// its input fields name no other. A claim of only the revisions the request happens to carry is
// not the frozen set: dropping one the request names makes it another set, so refused. Before an
// effect is named the digest covers the claimed revisions themselves.
function frozenContentHolds(
  recordedHash: string,
  content: unknown,
  inputs: readonly string[],
  bound: boolean,
): boolean {
  if (requestDigest(content) !== recordedHash) return false;
  const claimed = new Set(inputs);
  if (claimed.size !== inputs.length) return false;
  if (!bound) return inputs.every(isInputRevision);
  const carried = requestInputs(content);
  if (!carried || carried.size !== claimed.size) return false;
  for (const revision of claimed) if (!carried.has(revision)) return false;
  return true;
}

function invalidated(reason: ApprovalInvalidReason): ApprovalInvalidated {
  return Object.freeze({ outcome: "invalidated", reason });
}

/**
 * Reads the database clock inside `tx`, for judging the deadline after the locks are held. The
 * instant is read as UTC: Prisma decodes a raw `timestamptz` in the session's own time zone, so a
 * bare `clock_timestamp()` would shift the deadline in a non-UTC session.
 */
export function databaseNowIn(tx: Prisma.TransactionClient): () => Promise<Date> {
  return async () => {
    const [row] = await tx.$queryRaw<Array<{ now: Date }>>`
      SELECT (clock_timestamp() AT TIME ZONE 'UTC') AS "now"
    `;
    if (!row) throw new TypeError("validateApprovalIn needs a database clock reading");
    return row.now;
  };
}

async function lockApprovalSources(tx: Prisma.TransactionClient, goalId: string, ownerId: string) {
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
      : await tx.$queryRaw<Array<{ id: string; status: string; userId: string | null }>>`
          SELECT "id", "status", "userId" FROM "connections"
          WHERE "id" = ANY(${connectionIds}::text[]) ORDER BY "id" FOR SHARE
        `;
  // A bound connection is the goal owner's own and connected. The Space it lies in is held
  // while it is bound (goal_source_connection_in_space), so it is not compared again.
  const connected = new Set(
    connections
      .filter((connection) => connection.status === "connected" && connection.userId === ownerId)
      .map((connection) => connection.id),
  );

  return { enabledSources, connected };
}

function approvalSourcesMatch(
  { enabledSources, connected }: Awaited<ReturnType<typeof lockApprovalSources>>,
  frozenBindings: ReadonlyMap<string, string>,
  connectionVersion: bigint,
): boolean {
  return (
    enabledSources.length > 0 &&
    frozenBindings.size === enabledSources.length &&
    enabledSources.every(
      (source) =>
        frozenBindings.get(source.sourceId) === source.bindingRef &&
        source.epoch === connectionVersion &&
        connected.has(source.bindingRef),
    )
  );
}

type GoalEffectBinding = GoalSession & {
  readonly goalId: string;
  readonly batchId: string;
  readonly runId: string;
  readonly actionId: string;
  readonly effectId: string;
};

type ClaimedGoalEffectBinding = GoalEffectBinding & {
  readonly attempt: bigint;
  readonly requestHash: string;
  readonly generation: bigint;
  readonly grantEpoch: bigint;
  readonly memberId: string;
  readonly threadId: string;
  readonly botId: string;
};

const APPROVED = Prisma.sql`a."state" = 'approved' AND e."status" = 'approved'`;

/** Recheck after the caller locks the authorized goal, original batch, action and effect.
 * The caller checks the database clock after the source and connection locks. */
export function approvedGoalBindingsHoldIn(
  tx: Prisma.TransactionClient,
  binding: GoalEffectBinding,
): Promise<boolean> {
  return goalEffectBindingsHoldIn(tx, binding, APPROVED);
}

/** A committed delivery can be read back after the finalizer closes its batch. Only its
 * original action and grant may do so. A new delivery still needs an open batch. */
export function approvedDeliveryBindingsHoldIn(
  tx: Prisma.TransactionClient,
  binding: GoalEffectBinding,
  stored: { actionId: string | null; generation: bigint; grantEpoch: bigint } | undefined,
): Promise<boolean> {
  const delivery = Prisma.sql`${APPROVED} AND e.kind = 'send'`;
  if (!stored) return goalEffectBindingsHoldIn(tx, binding, delivery);
  // The caller locked this exact recipient, channel and digest. A key alone is not unique.
  if (stored.actionId !== binding.actionId) return Promise.resolve(false);
  return goalEffectBindingsHoldIn(
    tx,
    binding,
    delivery,
    Prisma.sql`b."state" IN ('open', 'closed')
      AND g."generation" = ${stored.generation} AND g."grantEpoch" = ${stored.grantEpoch}`,
  );
}

/** Recheck the binding of a sending attempt under its original locks, including the Run.
 * The caller still has to verify the deadline and the outcome of any prior dispatch. */
export async function claimedGoalBindingsHoldIn(
  tx: Prisma.TransactionClient,
  binding: ClaimedGoalEffectBinding,
): Promise<boolean> {
  if (typeof binding.attempt !== "bigint" || binding.attempt <= 0n) return false;
  return goalEffectBindingsHoldIn(
    tx,
    binding,
    Prisma.sql`a."state" = 'sending' AND e."status" = 'executing'
      AND a."attempt" = ${binding.attempt} AND a."requestHash" = ${binding.requestHash}
      AND g."generation" = ${binding.generation}
      AND g."grantEpoch" = ${binding.grantEpoch} AND g."membershipId" = ${binding.memberId}
      AND g."threadId" = ${binding.threadId} AND g."botId" = ${binding.botId}
      AND r."trigger" = 'goal'
      AND EXISTS (
        SELECT 1 FROM "space_members" m
        WHERE m."id" = g."membershipId" AND m."spaceId" = g."spaceId" AND m."userId" = g."ownerId"
      )
      AND EXISTS (
        SELECT 1 FROM "threads" t
        WHERE t."id" = g."threadId" AND t."spaceId" = g."spaceId"
          AND t."memberUserId" = g."ownerId" AND t."memberBotId" = g."botId"
      )`,
  );
}

async function goalEffectBindingsHoldIn(
  tx: Prisma.TransactionClient,
  binding: GoalEffectBinding,
  state: Prisma.Sql,
  batch = Prisma.sql`b."state" = 'open'`,
): Promise<boolean> {
  const { goalId, batchId, runId, actionId, effectId, spaceId, userId } = binding;
  const [frozen] = await tx.$queryRaw<
    Array<{ request: unknown; requestHash: string; connectionVersion: bigint }>
  >`
    SELECT e."request", a."requestHash", a."connectionVersion"
    FROM "goals" g
    JOIN "goal_batches" b ON b."goalId" = g."id"
    JOIN "goal_actions" a ON a."goalId" = g."id" AND a."batchId" = b."batchId"
    JOIN "runs" r ON r."id" = b."runId"
    JOIN "external_effects" e ON e."id" = a."effectId" AND e."runId" = r."id"
    WHERE g."id" = ${goalId} AND g."spaceId" = ${spaceId} AND g."ownerId" = ${userId}
      AND b."batchId" = ${batchId} AND b."generation" = g."generation" AND ${batch}
      AND r."id" = ${runId} AND r."spaceId" = g."spaceId" AND r."userId" = g."ownerId"
      AND r."threadId" = g."threadId" AND r."botId" = g."botId"
      AND a."actionId" = ${actionId} AND a."grantEpoch" = g."grantEpoch"
      AND e."id" = ${effectId} AND e."spaceId" = g."spaceId"
      AND ${state}
  `;
  if (!frozen || requestDigest(frozen.request) !== frozen.requestHash) return false;

  const { request, connectionVersion } = frozen;
  const bindings =
    typeof request === "object" && request !== null && "connectionBindings" in request
      ? readConnectionBindings(request.connectionBindings)
      : undefined;
  const groupPost = isGroupPost(request);
  if (!bindings || (!groupPost && !requestInputs(request)?.size)) return false;

  const sources = await lockApprovalSources(tx, goalId, userId);
  if (
    !approvalSourcesMatch(
      sources,
      new Map(bindings.map(({ sourceId, bindingRef }) => [sourceId, bindingRef])),
      connectionVersion,
    )
  )
    return false;
  return !groupPost || groupPostInputHoldsIn(tx, goalId, actionId, request, "dispatch");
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
  const connectionBindings = readConnectionBindings(action.connectionBindings);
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
      endsAt: Date | null;
    }>
  >`
    SELECT "spaceId", "ownerId", "membershipId", "threadId", "botId", "generation", "grantEpoch", "endsAt"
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

  // Decode the deadline on the same UTC basis as the database clock below.
  const [row] = await tx.$queryRaw<Array<ActionRow>>`
    SELECT "goalId", "actionId", "batchId", "effectId", "requestHash", "intentRef", "grantEpoch",
      "connectionVersion", ("expiresAt" AT TIME ZONE 'UTC') AS "expiresAt", "waitMessageId", "state"
    FROM "goal_actions"
    WHERE "goalId" = ${goalId} AND "actionId" = ${found.actionId}
    FOR UPDATE
  `;
  if (!row) return invalidated("card_unknown");

  // The frozen request the approval covers: once the action names the effect that sends it, that
  // effect's request; before one is named, the digest covers both inputs and connection bindings.
  let frozen: unknown = { inputs, connectionBindings };
  let bound = false;
  if (row.effectId !== null) {
    const [effect] = await tx.$queryRaw<Array<{ request: unknown }>>`
      SELECT "request" FROM "external_effects" WHERE "id" = ${row.effectId} FOR SHARE
    `;
    if (!effect) return invalidated("inputs_changed");
    frozen = effect.request;
    bound = true;
  }

  const sources = await lockApprovalSources(tx, goalId, goal.ownerId);

  if (row.waitMessageId !== messageId || row.actionId !== actionId) {
    return invalidated("card_mismatch");
  }
  if (row.state !== "pending") return invalidated("not_pending");
  if (member !== scope.memberId) return invalidated("member_changed");
  if (row.intentRef !== previewDigest) return invalidated("preview_changed");
  if (!connectionBindings) return invalidated("connection_changed");
  let requestBindings: ApprovalAction["connectionBindings"] | undefined;
  if (bound) {
    requestBindings =
      typeof frozen === "object" && frozen !== null && "connectionBindings" in frozen
        ? readConnectionBindings(frozen.connectionBindings)
        : undefined;
    if (!requestBindings) return invalidated("connection_changed");
  }
  const inputsMatch = isGroupPost(frozen)
    ? bound &&
      requestDigest(frozen) === row.requestHash &&
      isDeepStrictEqual(inputs, frozen.inputs) &&
      (await groupPostInputHoldsIn(tx, goalId, actionId, frozen, "answer"))
    : frozenContentHolds(row.requestHash, frozen, inputs, bound);
  if (!inputsMatch) return invalidated("inputs_changed");
  if (generation !== goal.generation || generation !== batch.generation) {
    return invalidated("generation_changed");
  }
  if (grantEpoch !== row.grantEpoch || grantEpoch !== goal.grantEpoch) {
    return invalidated("grant_changed");
  }
  const frozenBindings = new Map(
    connectionBindings.map(({ sourceId, bindingRef }) => [sourceId, bindingRef]),
  );
  if (
    requestBindings &&
    (requestBindings.length !== frozenBindings.size ||
      requestBindings.some(
        ({ sourceId, bindingRef }) => frozenBindings.get(sourceId) !== bindingRef,
      ))
  ) {
    return invalidated("connection_changed");
  }
  if (
    connectionVersion !== row.connectionVersion ||
    !approvalSourcesMatch(sources, frozenBindings, connectionVersion)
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
  if (judged >= row.expiresAt || (goal.endsAt && judged >= goal.endsAt))
    return invalidated("expired");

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

export {
  matchesOwnerDeliveryGrant,
  type OwnerDeliveryApprovalScope,
  ownerDeliveryHoldsIn,
} from "./approvals/owner-card.js";
