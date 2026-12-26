import { createHash } from "node:crypto";
import { ClientError, deliveryKey } from "@rakazo/core";
import type { Prisma } from "../database/client.js";
import { runAsSystemInTransaction } from "../database/row-security.js";
import { IsolationError } from "../database/scope.js";
import { approvedDeliveryBindingsHoldIn, hasOnlyDeliveryInput } from "./approval-check.js";

/** A published result of a goal: where it lives and its version, as a decimal string. */
export interface ResultRef {
  readonly goalId: string;
  readonly artifactRef: string;
  readonly version: string;
}

/** Who a result is staged for: the recipient key and the channels it reaches them on. */
export interface DeliveryAudience {
  readonly recipientKey: string;
  readonly channels: readonly string[];
}

/** The action that approved a send leaving the product. */
export interface ActionRef {
  readonly actionId: string;
}

export type DeliveryState =
  | "pending"
  | "deferred"
  | "sending"
  | "accepted"
  | "confirmed"
  | "cancelled"
  | "uncertain"
  | "failed";

/** One staged delivery of a result, as the call returns it and the table holds it. */
export interface DeliveryRow {
  readonly code: "staged" | "replayed";
  /** The job work id of this delivery: deliveryWorkId(goalId, deliveryKey). */
  readonly workId: string;
  readonly goalId: string;
  readonly deliveryKey: string;
  readonly recipientKey: string;
  readonly channel: string;
  readonly generation: bigint;
  readonly grantEpoch: bigint;
  readonly actionId: string | null;
  readonly bodyRef: string | null;
  readonly payloadHash: string;
  readonly notBefore: Date;
  readonly state: DeliveryState;
  readonly attempt: bigint;
  readonly leaseUntil: Date | null;
  readonly receiptRef: string | null;
}

/** A delivery request whose channels or action do not fit what may be staged. */
export class InvalidDeliveryError extends ClientError {
  constructor() {
    super("BAD_REQUEST", "The delivery request is invalid.", "invalid_delivery");
    this.name = "InvalidDeliveryError";
  }
}

/** The result version named has not been published on the goal yet. */
export class ResultNotReadyError extends ClientError {
  constructor() {
    super("CONFLICT", "This result version is not published yet.", "result_not_ready");
    this.name = "ResultNotReadyError";
  }
}

/** The external send has no live approval of the goal's current grant. */
export class DeliveryNotApprovedError extends ClientError {
  constructor() {
    super("CONFLICT", "The external send is not approved.", "not_approved");
    this.name = "DeliveryNotApprovedError";
  }
}

/** The goal's owner can no longer be read under their anchor, or the inbox is not the owner's. */
export class DeliveryRecipientError extends ClientError {
  constructor() {
    super("FORBIDDEN", "The recipient cannot be read by the goal owner.", "recipient_not_readable");
    this.name = "DeliveryRecipientError";
  }
}

/** A delivery under this key was already staged with another result. */
export class DeliveryConflictError extends ClientError {
  constructor() {
    super(
      "CONFLICT",
      "This delivery was already staged with a different result.",
      "idempotency_conflict",
    );
    this.name = "DeliveryConflictError";
  }
}

// A token is 1..N characters, none of them whitespace or a control character.
const TOKEN_512 = /^[^\s\p{Cc}]{1,512}$/u;
const IDENTIFIER = /^[A-Za-z0-9][A-Za-z0-9_-]*$/;
const MAX_IDENTIFIER_CHARS = 192;
const VERSION = /^[1-9][0-9]{0,18}$/;
const MAX_VERSION = 9223372036854775807n;

// A goal job's work-id grammar: one or two identifiers separated by a slash, at most 192
// characters. Kept here so a database write never depends on the job key module.
const WORK_ID = /^[A-Za-z0-9][A-Za-z0-9_-]*(?:\/[A-Za-z0-9][A-Za-z0-9_-]*)?$/;
const MAX_WORK_ID_CHARS = 192;

type Channel = "inbox" | "external";

type GoalRow = {
  readonly spaceId: string;
  readonly ownerId: string;
  readonly membershipId: string;
  readonly botId: string | null;
  readonly threadId: string | null;
  readonly generation: bigint;
  readonly grantEpoch: bigint;
  readonly resultVersion: bigint;
};

type ActionRow = {
  readonly batchId: string;
  readonly runId: string;
  readonly effectId: string;
  readonly recipient: string | null;
  readonly request: unknown;
};

type OutboxRow = {
  readonly goalId: string;
  readonly deliveryKey: string;
  readonly recipientKey: string;
  readonly channel: string;
  readonly generation: bigint;
  readonly grantEpoch: bigint;
  readonly actionId: string | null;
  readonly bodyRef: string | null;
  readonly payloadHash: string;
  readonly notBefore: Date;
  readonly state: DeliveryState;
  readonly attempt: bigint;
  readonly leaseUntil: Date | null;
  readonly receiptRef: string | null;
};

type CheckedDelivery = {
  readonly channel: Channel;
  readonly key: string;
  readonly workId: string;
};

type Checked = {
  readonly goalId: string;
  readonly artifactRef: string;
  readonly version: string;
  readonly versionNumber: bigint;
  readonly recipientKey: string;
  readonly actionId: string | null;
  readonly channels: readonly Channel[];
  readonly deliveries: readonly CheckedDelivery[];
};

export function deliveryPayloadHash(artifactRef: string, version: string) {
  return createHash("sha256")
    .update(JSON.stringify(["goal-result", artifactRef, version]))
    .digest("hex");
}

/** The persisted body reference is unversioned. Only its original frozen revision
 * and recipient, bound by the outbox digest, can identify an earlier send. */
export function matchesDeliveryResult(
  request: unknown,
  delivery: { recipientKey: string; bodyRef: string | null; payloadHash: string },
) {
  const { bodyRef, payloadHash, recipientKey } = delivery;
  if (!bodyRef || !isRecord(request) || request.recipientKey !== recipientKey) return false;
  const { attachment } = request;
  if (typeof attachment !== "string" || !attachment.startsWith(`${bodyRef}@`)) return false;
  const version = attachment.slice(bodyRef.length + 1);
  return (
    VERSION.test(version) &&
    BigInt(version) <= MAX_VERSION &&
    hasOnlyDeliveryInput(request, attachment) &&
    deliveryPayloadHash(bodyRef, version) === payloadHash
  );
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isChannel(value: string): value is Channel {
  return value === "inbox" || value === "external";
}

/**
 * The job work id of one delivery: the goal, then `d` and the first 32 hex digits of the
 * delivery key's SHA-256. A delivery key carries colons and never fits the work-id grammar
 * (checked by WORK_ID below). The id is stable for one delivery and names its goal before the
 * slash: the goal's "goal_outbox" rows are found by the goal id and each delivery key is hashed
 * again to find its row.
 */
export function deliveryWorkId(goalId: string, deliveryKey: string): string {
  if (typeof goalId !== "string" || typeof deliveryKey !== "string") {
    throw new TypeError("A delivery work id needs a goal id and a delivery key");
  }
  const digest = createHash("sha256").update(deliveryKey).digest("hex").slice(0, 32);
  const workId = `${goalId}/d${digest}`;
  if (workId.length > MAX_WORK_ID_CHARS || !WORK_ID.test(workId)) {
    throw new TypeError("A delivery work id is an identifier such as g1/d<32 hex>");
  }
  return workId;
}

function checkInputs(resultRef: unknown, audience: unknown, actionRef: unknown): Checked {
  if (!isRecord(resultRef)) throw new TypeError("Staging a delivery needs a result reference");
  const { goalId, artifactRef, version } = resultRef;
  if (typeof goalId !== "string" || goalId === "") {
    throw new TypeError("Staging a delivery needs a goal id");
  }
  if (typeof artifactRef !== "string" || !TOKEN_512.test(artifactRef)) {
    throw new TypeError("A result reference is 1 to 512 characters, never space or control text");
  }
  if (typeof version !== "string" || !VERSION.test(version)) {
    throw new TypeError("A result version is whole digits from 1");
  }
  const versionNumber = BigInt(version);
  if (versionNumber > MAX_VERSION) {
    throw new TypeError("A result version fits in a signed 64-bit integer");
  }

  if (!isRecord(audience)) throw new TypeError("Staging a delivery needs an audience");
  const { recipientKey, channels: requestedChannels } = audience;
  if (
    typeof recipientKey !== "string" ||
    recipientKey.length > MAX_IDENTIFIER_CHARS ||
    !IDENTIFIER.test(recipientKey)
  ) {
    throw new TypeError("A delivery recipient key is an identifier, never an address or text");
  }
  if (!Array.isArray(requestedChannels)) {
    throw new TypeError("Delivery channels are a list of channel names");
  }
  const requested: string[] = [];
  for (const channel of requestedChannels) {
    if (typeof channel !== "string") {
      throw new TypeError("Delivery channels are a list of channel names");
    }
    requested.push(channel);
  }

  let actionId: string | null = null;
  if (actionRef !== undefined) {
    if (!isRecord(actionRef)) {
      throw new TypeError("An action reference is an object naming an action");
    }
    const named = actionRef.actionId;
    // Blank names nothing: the same whitespace test a goal action is staged under (TASK-0053),
    // so an approved action cannot be picked by an id of only space. Any other text is kept
    // exactly as named, never trimmed or narrowed to an identifier grammar.
    if (typeof named !== "string" || named.trim() === "") {
      throw new TypeError("An action reference names a non-blank action id");
    }
    actionId = named;
  }

  if (requested.length === 0) throw new InvalidDeliveryError();
  const channels: Channel[] = [];
  for (const channel of requested) {
    if (!isChannel(channel)) throw new InvalidDeliveryError();
    channels.push(channel);
  }
  if (new Set(channels).size !== channels.length) throw new InvalidDeliveryError();
  if (actionId !== null && !channels.includes("external")) {
    throw new InvalidDeliveryError();
  }

  const deliveries = channels.map((channel) => {
    const key = deliveryKey(goalId, version, recipientKey, channel);
    return { channel, key, workId: deliveryWorkId(goalId, key) };
  });
  return {
    goalId,
    artifactRef,
    version,
    versionNumber,
    recipientKey,
    actionId,
    channels,
    deliveries,
  };
}

/** Whether the goal's owner still reads it: the member instance and the private chat anchor. */
async function ownerCanRead(tx: Prisma.TransactionClient, goal: GoalRow): Promise<boolean> {
  if (goal.botId === null || goal.threadId === null) return false;
  const [anchor] = await tx.$queryRaw<Array<{ readable: number }>>`
    SELECT 1 AS "readable"
    FROM "space_members" m
    JOIN "threads" t
      ON t."id" = ${goal.threadId}
     AND t."spaceId" = ${goal.spaceId}
     AND t."memberUserId" = ${goal.ownerId}
     AND t."memberBotId" = ${goal.botId}
    WHERE m."id" = ${goal.membershipId}
      AND m."spaceId" = ${goal.spaceId}
      AND m."userId" = ${goal.ownerId}
  `;
  return anchor !== undefined;
}

/**
 * Stages one published result of a goal for its audience in the caller's transaction: one
 * delivery row per requested channel, under the delivery key of the goal, the result version,
 * the recipient and the channel. A call repeated with the same result returns the rows staged
 * before as `replayed` and changes nothing (also after a goal id rename carried the rows: their
 * key text keeps the old id, the content digest finds them). The same key with another result is refused before
 * any row is written, as is a result version the goal has not reached, a goal its owner can no
 * longer read because the member instance or the chat is gone, an inbox delivery to anyone but
 * the owner, and an external send whose action is not approved under the goal's current grant
 * or has expired. An external row names the action approved for it; an inbox row names none. A
 * new row is `pending` and due now, with the goal's generation and grant epoch. Nothing else of
 * the goal is written.
 *
 * Arguments that do not fit their shape are refused with a `TypeError` before any statement
 * runs. An action id that is only whitespace is refused the same way, under the blank test a
 * goal action is staged with; any other action id is kept exactly as named.
 *
 * The goal row is locked first and held until the caller's transaction ends; an external send
 * then holds its action row shared. Two calls for one goal therefore run one after the other,
 * and the later one replays. Other connections see nothing before the caller commits, and a
 * rollback leaves no delivery.
 */
export async function stageDeliveryIn(
  tx: Prisma.TransactionClient,
  resultRef: ResultRef,
  audience: DeliveryAudience,
  actionRef?: ActionRef,
): Promise<DeliveryRow[]> {
  const checked = checkInputs(resultRef, audience, actionRef);
  const { goalId, artifactRef, version, versionNumber, recipientKey, actionId, channels } = checked;

  return runAsSystemInTransaction(tx, "stage a goal delivery", async () => {
    const [goal] = await tx.$queryRaw<GoalRow[]>`
      SELECT "spaceId", "ownerId", "membershipId", "botId", "threadId",
             "generation", "grantEpoch", "resultVersion"
      FROM "goals" WHERE "id" = ${goalId} FOR UPDATE
    `;
    if (!goal) throw new IsolationError();

    if (!(await ownerCanRead(tx, goal))) throw new DeliveryRecipientError();
    if (channels.includes("inbox") && recipientKey !== goal.ownerId) {
      throw new DeliveryRecipientError();
    }
    if (versionNumber > goal.resultVersion) throw new ResultNotReadyError();
    if (channels.includes("external") && actionId === null) throw new DeliveryNotApprovedError();

    const payloadHash = deliveryPayloadHash(artifactRef, version);

    // Every requested channel is checked before any row is written: one changed digest refuses
    // the whole staging, leaving the other channels untouched. A goal id rename carries its rows
    // and keeps their key text (A13), which still names the old id: the same content to the same
    // destination is found by its digest then.
    const stored = new Map<Channel, OutboxRow>();
    for (const entry of checked.deliveries) {
      const rows = await tx.$queryRaw<OutboxRow[]>`
        SELECT "goalId", "deliveryKey", "recipientKey", "channel", "generation", "grantEpoch",
               "actionId", "bodyRef", "payloadHash", "notBefore" AT TIME ZONE 'UTC' AS "notBefore", "state", "attempt",
               "leaseUntil" AT TIME ZONE 'UTC' AS "leaseUntil", "receiptRef"
        FROM "goal_outbox"
        WHERE "goalId" = ${goalId}
          AND "recipientKey" = ${recipientKey}
          AND "channel" = ${entry.channel}
          AND ("deliveryKey" = ${entry.key} OR "payloadHash" = ${payloadHash})
        FOR UPDATE
      `;
      const sameKey = rows.find((candidate) => candidate.deliveryKey === entry.key);
      const row = sameKey ?? rows[0];
      if (!row) continue;
      if (sameKey && row.payloadHash !== payloadHash) throw new DeliveryConflictError();
      stored.set(entry.channel, row);
    }

    // The finalizer seals result@N in the same transaction as resultVersion.
    // Other completed steps and earlier generations cannot authorize a new delivery.
    if (stored.size !== checked.deliveries.length) {
      const [receipt] = await tx.$queryRaw<Array<{ version: bigint }>>`
        SELECT "version" FROM "goal_checkpoints"
        WHERE "goalId" = ${goalId} AND "generation" = ${goal.generation}
          AND "stepKey" = ${`result@${version}`} AND "schemaVersion" = 1
          AND "progress"->'artifactRef' = to_jsonb(${artifactRef}::text)
          AND jsonb_typeof("progress"->'digest') = 'string'
          AND length(trim("progress"->>'digest')) > 0
        FOR SHARE
      `;
      if (!receipt) throw new ResultNotReadyError();
    }

    if (channels.includes("external") && actionId !== null) {
      const [action] = await tx.$queryRaw<ActionRow[]>`
        SELECT a."batchId", b."runId", a."effectId", e."request"->'recipientKey' AS recipient,
               e."request"
        FROM "goal_actions" a
        JOIN "goal_batches" b ON b."goalId" = a."goalId" AND b."batchId" = a."batchId"
        JOIN "external_effects" e ON e."id" = a."effectId" AND e."runId" = b."runId"
        WHERE a."goalId" = ${goalId} AND a."actionId" = ${actionId} AND e."kind" = 'send'
        FOR SHARE OF b, a, e
      `;
      if (
        !action ||
        action.recipient !== recipientKey ||
        !hasOnlyDeliveryInput(action.request, `${artifactRef}@${version}`) ||
        !(await approvedDeliveryBindingsHoldIn(
          tx,
          {
            spaceId: goal.spaceId,
            userId: goal.ownerId,
            goalId,
            actionId,
            batchId: action.batchId,
            runId: action.runId,
            effectId: action.effectId,
          },
          stored.get("external"),
        ))
      )
        throw new DeliveryNotApprovedError();

      // The deadline can pass while the approval or its current connections are locked.
      const [live] = await tx.$queryRaw<Array<{ live: boolean }>>`
        SELECT "expiresAt" > clock_timestamp() AS live FROM "goal_actions"
        WHERE "goalId" = ${goalId} AND "actionId" = ${actionId}
      `;
      if (!live?.live) throw new DeliveryNotApprovedError();
    }

    const rows: DeliveryRow[] = [];
    for (const entry of checked.deliveries) {
      const existing = stored.get(entry.channel);
      if (existing) {
        // The work id follows the stored key, which a goal id rename left as it was staged.
        rows.push({
          code: "replayed",
          workId: deliveryWorkId(goalId, existing.deliveryKey),
          ...existing,
        });
        continue;
      }
      const [staged] = await tx.$queryRaw<[OutboxRow]>`
        INSERT INTO "goal_outbox" (
          "goalId", "deliveryKey", "recipientKey", "channel", "generation", "grantEpoch",
          "actionId", "bodyRef", "payloadHash", "notBefore", "state"
        ) VALUES (
          ${goalId}, ${entry.key}, ${recipientKey}, ${entry.channel}, ${goal.generation},
          ${goal.grantEpoch}, ${entry.channel === "external" ? actionId : null},
          ${artifactRef}, ${payloadHash}, clock_timestamp(), 'pending'
        )
        RETURNING "goalId", "deliveryKey", "recipientKey", "channel", "generation", "grantEpoch",
                  "actionId", "bodyRef", "payloadHash", "notBefore" AT TIME ZONE 'UTC' AS "notBefore", "state", "attempt",
                  "leaseUntil" AT TIME ZONE 'UTC' AS "leaseUntil", "receiptRef"
      `;
      rows.push({ code: "staged", workId: entry.workId, ...staged });
    }
    return rows;
  });
}
