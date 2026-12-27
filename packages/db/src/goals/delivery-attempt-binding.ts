import type { Prisma, PrismaClient } from "../database/client.js";
import { currentDbContext } from "../database/row-security.js";
import { IsolationError } from "../database/scope.js";
import type { DataKey } from "../encryption/content-crypto.js";
import {
  ContentDecryptionError,
  ciphertextKeyId,
  decryptText,
  encryptText,
} from "../encryption/content-crypto.js";
import { contentEncryptionOf } from "../encryption/content-encryption.js";

type DeliveryAttempt = {
  readonly goalId: string;
  readonly deliveryKey: string;
  readonly recipientKey: string;
  readonly channel: string;
  readonly generation: bigint;
  readonly grantEpoch: bigint;
  readonly attempt: bigint;
  readonly actionId: string | null;
  readonly actionAttempt: bigint | null;
  readonly effectId: string | null;
};

type Destination = {
  readonly id: string;
  readonly provider: string;
  readonly address: string;
  readonly installationId: string | null;
};

type Binding = DeliveryAttempt & { readonly channelRowId: string };

function requireSystem() {
  if (currentDbContext()?.kind !== "system") throw new IsolationError();
}

type DestinationKeys = Readonly<{ spaceId: string }>;
const prepared = new WeakMap<
  DestinationKeys,
  { write: DataKey | undefined; read: ReadonlyMap<string, DataKey> }
>();

/** Prepare keys outside the transaction. A missing key never proves a destination. */
export async function prepareDeliveryDestinationKeys(
  prisma: PrismaClient | Prisma.TransactionClient,
  spaceId: string,
  mode: "read" | "write" = "read",
): Promise<DestinationKeys> {
  requireSystem();
  const ring = contentEncryptionOf(prisma)?.ring;
  const keys = Object.freeze({ spaceId });
  prepared.set(keys, {
    write: mode === "write" && ring ? await ring.current(spaceId) : undefined,
    read: new Map(((await ring?.all(spaceId)) ?? []).map((key) => [key.id, key])),
  });
  return keys;
}

function proofLocation(binding: Binding) {
  return {
    table: "goal_delivery_attempt_bindings",
    column: "destinationProof",
    owner: binding.goalId,
    rowId: JSON.stringify([
      binding.channelRowId,
      binding.deliveryKey,
      binding.recipientKey,
      binding.channel,
      String(binding.generation),
      String(binding.grantEpoch),
      String(binding.attempt),
      binding.actionId,
      binding.actionAttempt?.toString() ?? null,
      binding.effectId,
    ]),
  };
}

function destinationValue(destination: Destination) {
  return JSON.stringify([
    destination.id,
    destination.provider,
    destination.installationId,
    destination.address,
  ]);
}

/** Verify a destination against the original delivery attempt without exposing the stored proof. */
export async function matchesDeliveryDestinationIn(
  tx: Prisma.TransactionClient,
  keys: DestinationKeys,
  binding: Binding,
  destination: Destination,
): Promise<boolean> {
  requireSystem();
  const materials = prepared.get(keys);
  if (!materials) return false;
  const [row] = await tx.$queryRaw<Array<{ destinationProof: string | null }>>`
    SELECT "destinationProof" FROM goal_delivery_attempt_bindings
    WHERE "channelRowId" = ${binding.channelRowId}
  `;
  const proof = row?.destinationProof;
  if (!proof) return false;
  const key = materials.read.get(ciphertextKeyId(proof) ?? "");
  if (!key || key.spaceId !== keys.spaceId) return false;
  try {
    return decryptText(key, proofLocation(binding), proof) === destinationValue(destination);
  } catch (error) {
    if (error instanceof ContentDecryptionError) return false;
    throw error;
  }
}

export async function readDeliveryAttemptBindingIn(
  tx: Prisma.TransactionClient,
  channelRowId: string,
): Promise<Binding | undefined> {
  requireSystem();
  const [binding] = await tx.$queryRaw<Binding[]>`
    SELECT "channelRowId", "goalId", "deliveryKey", "recipientKey", channel,
           generation, "grantEpoch", attempt, "actionId", "actionAttempt", "effectId"
    FROM goal_delivery_attempt_bindings WHERE "channelRowId" = ${channelRowId}
  `;
  return binding;
}

/**
 * B22 must have proved current send ownership in this system transaction before the channel row
 * is queued. Pass B23's insert-or-read handoff as enqueueIn. A row seen before that call,
 * or returned from another transaction's insert, can only reuse an existing binding.
 * A conflict must abort a new queue handoff.
 */
export async function bindDeliveryAttemptIn(
  tx: Prisma.TransactionClient,
  claim: DeliveryAttempt & {
    readonly leaseUntil: Date;
    readonly payloadHash: string;
    readonly bodyRef: string | null;
    readonly requestHash: string | null;
    readonly connectionVersion: bigint | null;
  },
  channelRow:
    | { readonly kind: "dm"; readonly identityId: string }
    | { readonly kind: "group" | "team"; readonly threadId: string },
  destination: Destination,
  enqueueIn: () => Promise<string>,
  keys?: DestinationKeys,
): Promise<"bound" | "replayed" | "conflict"> {
  requireSystem();
  const {
    goalId,
    deliveryKey,
    recipientKey,
    channel,
    generation,
    grantEpoch,
    attempt,
    actionId,
    actionAttempt,
    effectId,
    leaseUntil,
  } = claim;

  const goal = await tx.goal.findUnique({ where: { id: goalId }, select: { spaceId: true } });
  if (!goal || (keys && keys.spaceId !== goal.spaceId)) return "conflict";
  const protection = keys ?? (await prepareDeliveryDestinationKeys(tx, goal.spaceId, "write"));
  const writeKey = prepared.get(protection)?.write;
  if (!writeKey || writeKey.spaceId !== goal.spaceId) return "conflict";

  const idempotencyKey = `goal-delivery:${deliveryKey}`;
  const existing = await tx.messagingOutbound.findUnique({
    where: { idempotencyKey },
    select: { id: true },
  });
  const channelRowId = await enqueueIn();
  if (existing && existing.id !== channelRowId) return "conflict";

  const proof = writeKey
    ? encryptText(
        writeKey,
        proofLocation({ ...claim, channelRowId }),
        destinationValue(destination),
      )
    : null;

  const identityId = channelRow.kind === "dm" ? channelRow.identityId : null;
  const threadId = channelRow.kind === "dm" ? null : channelRow.threadId;
  const [result] = await tx.$queryRaw<[{ eligible: boolean; inserted: boolean }]>`
    WITH eligible AS (
    SELECT o.id, d."goalId", d."deliveryKey", d."recipientKey", d.channel,
           d.generation, d."grantEpoch", d.attempt AS delivery_attempt, d."actionId",
           a.attempt AS action_attempt, a."effectId",
           (o.xmin = pg_current_xact_id()::xid AND ${existing === null}) AS fresh
    FROM goal_outbox d
    JOIN goals g ON g.id = d."goalId"
    JOIN space_members m ON m.id = g."membershipId" AND m."spaceId" = g."spaceId"
      AND m."userId" = g."ownerId"
    JOIN messaging_identities i ON i.id = d."recipientKey" AND i."spaceId" = g."spaceId"
      AND i."userId" = g."ownerId" AND i."botId" = g."botId"
    JOIN threads t ON t.id = g."threadId" AND t."spaceId" = g."spaceId"
      AND t."memberUserId" = g."ownerId" AND t."memberBotId" = g."botId"
    JOIN messaging_outbound o ON o.id = ${channelRowId}
      AND o.kind = ${channelRow.kind}
      AND o."identityId" IS NOT DISTINCT FROM ${identityId}::text
      AND o."threadId" IS NOT DISTINCT FROM ${threadId}::text
    LEFT JOIN goal_actions a ON a."goalId" = d."goalId" AND a."actionId" = d."actionId"
    LEFT JOIN goal_batches b ON b."goalId" = a."goalId" AND b."batchId" = a."batchId"
    LEFT JOIN external_effects e ON e.id = a."effectId" AND e."spaceId" = g."spaceId"
      AND e."runId" = b."runId"
    WHERE g."spaceId" = ${protection.spaceId}
      AND d."goalId" = ${goalId} AND d."deliveryKey" = ${deliveryKey}
      AND d."recipientKey" = ${recipientKey} AND d.channel = ${channel} AND d.channel = 'external'
      AND d.generation = ${generation} AND d."grantEpoch" = ${grantEpoch}
      AND d."payloadHash" = ${claim.payloadHash} AND d."bodyRef" IS NOT DISTINCT FROM ${claim.bodyRef}::text
      AND a."requestHash" = ${claim.requestHash}::text AND a."connectionVersion" = ${claim.connectionVersion}::bigint
      AND d.attempt = ${attempt} AND d.state = 'sending' AND d."leaseUntil" = ${leaseUntil.toISOString()}::timestamptz
      AND d."leaseUntil" > clock_timestamp()
      AND g.generation = d.generation AND g."grantEpoch" = d."grantEpoch"
      AND g.phase IN ('idle','ready','running','waiting_input','waiting_resource')
      AND (g."endsAt" IS NULL OR g."endsAt" > (clock_timestamp() AT TIME ZONE 'UTC'))
      AND o."idempotencyKey" = ${idempotencyKey}
      AND (${identityId}::text IS NULL OR i.id = ${identityId}::text)
      AND i.id = ${destination.id} AND i.provider = ${destination.provider}
      AND i.address = ${destination.address} AND i."installationId" IS NOT DISTINCT FROM ${destination.installationId}::text
      AND d."actionId" = ${actionId}::text AND a.attempt = ${actionAttempt}::bigint
      AND a."effectId" = ${effectId}::text AND a."grantEpoch" = d."grantEpoch"
      AND a."expiresAt" > clock_timestamp()
      AND ((a.state = 'approved' AND e.status = 'approved')
        OR (a.state = 'sending' AND e.status = 'executing'))
    ), written AS (
      INSERT INTO goal_delivery_attempt_bindings (
        "channelRowId", "goalId", "deliveryKey", "recipientKey", channel,
        generation, "grantEpoch", attempt, "actionId", "actionAttempt", "effectId", "destinationProof"
      )
      SELECT id, "goalId", "deliveryKey", "recipientKey", channel, generation,
             "grantEpoch", delivery_attempt, "actionId", action_attempt, "effectId", ${proof}
      FROM eligible WHERE fresh ON CONFLICT DO NOTHING RETURNING 1
    )
    SELECT EXISTS (SELECT 1 FROM eligible) AS eligible,
           EXISTS (SELECT 1 FROM written) AS inserted
  `;
  if (result.inserted) return "bound";
  if (!result.eligible) return "conflict";

  const binding = await readDeliveryAttemptBindingIn(tx, channelRowId);
  return binding &&
    binding.goalId === goalId &&
    binding.deliveryKey === deliveryKey &&
    binding.recipientKey === recipientKey &&
    binding.channel === channel &&
    binding.generation === generation &&
    binding.grantEpoch === grantEpoch &&
    binding.attempt === attempt &&
    binding.actionId === actionId &&
    binding.actionAttempt === actionAttempt &&
    binding.effectId === effectId &&
    (await matchesDeliveryDestinationIn(tx, protection, binding, destination))
    ? "replayed"
    : "conflict";
}
