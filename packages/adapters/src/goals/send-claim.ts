import type { JobPublisher } from "@rakazo/adapter-kit";
import { goalJobKey } from "@rakazo/adapter-kit";
import { deliveryKey } from "@rakazo/core";
import { goalActionRequestDigest } from "@rakazo/core/node/goal-action-key";
import {
  currentDbContext,
  deliveryWorkId,
  IsolationError,
  matchesDeliveryResult,
  Prisma,
  publishGoalChangeIn,
  spaceTakesWork,
} from "@rakazo/db";
import type { OwnerDeliveryApprovalScope } from "@rakazo/db/approved-goal-binding";
import {
  approvedDeliveryBindingsHoldIn,
  matchesOwnerDeliveryGrant,
} from "@rakazo/db/approved-goal-binding";
import type { prepareDeliveryDestinationKeys } from "@rakazo/db/goal-delivery-attempt-binding";
import {
  matchesDeliveryDestinationIn,
  readDeliveryAttemptBindingIn,
} from "@rakazo/db/goal-delivery-attempt-binding";
import { createGoalBackups } from "./backup.js";

type Goal = {
  ownerId: string;
  spaceId: string;
  membershipId: string;
  botId: string | null;
  threadId: string | null;
  phase: string;
  endsAt: Date | null;
  generation: bigint;
  grantEpoch: bigint;
};

type Action = {
  actionId: string;
  batchId: string;
  requestHash: string;
  intentRef: string | null;
  effectId: string | null;
  grantEpoch: bigint;
  connectionVersion: bigint;
  expiresAt: Date;
  attempt: bigint;
  state: string;
};

type Delivery = {
  goalId: string;
  deliveryKey: string;
  recipientKey: string;
  channel: string;
  actionId: string | null;
  grantEpoch: bigint;
  generation: bigint;
  payloadHash: string;
  bodyRef: string | null;
  notBefore: Date;
  state: string;
  attempt: bigint;
  leaseUntil: Date | null;
};

type Effect = { runId: string; request: Prisma.JsonValue; status: string };
type Destination = {
  id: string;
  address: string;
  provider: string;
  installationId: string | null;
};
type Current = {
  goal: Goal;
  action: Action | undefined;
  effect: Effect | undefined;
  delivery: Delivery;
  readable: boolean;
};
type Allowed = {
  recipientKey: string;
  channel: string;
  payloadHash: string;
  grantEpoch: bigint;
  external?: {
    destination: Destination;
    requestHash: string;
    connectionVersion: bigint;
  };
};
type Decision =
  | (({ kind: "allowed" } | { kind: "deferred"; until: Date }) & Allowed)
  | { kind: "cancelled" };
type Sending = {
  destination: Destination | undefined;
  kind: "sending";
  workId: string;
  goalId: string;
  deliveryKey: string;
  recipientKey: string;
  channel: string;
  generation: bigint;
  grantEpoch: bigint;
  payloadHash: string;
  bodyRef: string | null;
  attempt: bigint;
  leaseUntil: Date;
  actionId: string | null;
  actionAttempt: bigint | null;
  effectId: string | null;
  requestHash: string | null;
  connectionVersion: bigint | null;
};
type Reconciling = Omit<Sending, "kind"> & { kind: "reconciling" };
type Claim =
  | Sending
  | Reconciling
  | { kind: "cancelled" }
  | { kind: "deferred"; reason: "quiet" | "held" | "reconcile"; until?: Date };

type Deps = {
  jobs: Pick<JobPublisher, "enqueueIn" | "cancelIn">;
  /** Validates the full audience, content, grant and channel policy in tx. External decisions
   * return the approved destination from the frozen request and the current connection version. */
  readDecisionIn(tx: Prisma.TransactionClient, current: Current, now: Date): Promise<Decision>;
};

const LEASE_SECONDS = 60;
const BACKUP_MARGIN_SECONDS = 30;
const CANCELLED = { kind: "cancelled" } as const;

async function lockDelivery(
  tx: Prisma.TransactionClient,
  workId: string,
): Promise<Current | undefined> {
  const [goalId] = workId.split("/");
  if (!goalId) return;
  // Tenant writers and D19 lock the membership instance before the goal.
  const [member] = await tx.$queryRaw<{ id: string }[]>`
    SELECT m.id FROM space_members m JOIN goals g
      ON m.id=g."membershipId" AND m."spaceId"=g."spaceId" AND m."userId"=g."ownerId"
    WHERE g.id=${goalId} FOR SHARE OF m
  `;
  const [goal] = await tx.$queryRaw<Goal[]>`
    SELECT "ownerId", "spaceId", "membershipId", "botId", "threadId", phase, "endsAt",
           generation, "grantEpoch" FROM goals WHERE id=${goalId} FOR UPDATE
  `;
  if (!goal) return;
  // Staging holds the same goal lock, and the outbox tuple and action reference are immutable.
  const matches = (
    await tx.$queryRaw<Pick<Delivery, "deliveryKey" | "recipientKey" | "channel" | "actionId">[]>`
      SELECT "deliveryKey", "recipientKey", channel, "actionId" FROM goal_outbox
      WHERE "goalId"=${goalId}
    `
  ).filter((row) => deliveryWorkId(goalId, row.deliveryKey) === workId);
  const [key] = matches;
  if (!key || matches.length !== 1) return;
  const [action] = key.actionId
    ? await tx.$queryRaw<Action[]>`
        SELECT "actionId", "batchId", "requestHash", "intentRef", "effectId", "grantEpoch", "connectionVersion",
               "expiresAt" AT TIME ZONE 'UTC' AS "expiresAt", attempt, state FROM goal_actions
        WHERE "goalId"=${goalId} AND "actionId"=${key.actionId} FOR UPDATE
      `
    : [];
  const [effect] = action?.effectId
    ? await tx.$queryRaw<Effect[]>`
        SELECT e."runId",e.request, e.status FROM external_effects e JOIN goal_batches b
          ON b."runId"=e."runId" AND b."goalId"=${goalId} AND b."batchId"=${action.batchId}
        WHERE e.id=${action.effectId} AND e."spaceId"=${goal.spaceId} AND e.kind='send' FOR SHARE OF b,e
      `
    : [];
  const [delivery] = await tx.$queryRaw<Delivery[]>`
    SELECT "goalId", "deliveryKey", "recipientKey", channel, "actionId", "grantEpoch", generation,
           "payloadHash", "bodyRef", "notBefore" AT TIME ZONE 'UTC' AS "notBefore", state, attempt,
           "leaseUntil" AT TIME ZONE 'UTC' AS "leaseUntil" FROM goal_outbox
    WHERE "goalId"=${goalId} AND "deliveryKey"=${key.deliveryKey}
      AND "recipientKey"=${key.recipientKey} AND channel=${key.channel} FOR UPDATE
  `;
  if (!delivery) return;
  const [thread] = await tx.$queryRaw<{ id: string }[]>`
    SELECT id FROM threads WHERE id=${goal.threadId} AND "spaceId"=${goal.spaceId}
      AND "memberUserId"=${goal.ownerId} AND "memberBotId"=${goal.botId} FOR SHARE
  `;
  return { goal, action, effect, delivery, readable: member?.id === goal.membershipId && !!thread };
}

async function databaseNow(tx: Prisma.TransactionClient): Promise<Date> {
  const [{ now }] = await tx.$queryRaw<
    [{ now: Date }]
  >`SELECT clock_timestamp() AT TIME ZONE 'UTC' AS now`;
  return now;
}

function validBinding({ goal, action, effect, delivery, readable }: Current, now: Date): boolean {
  if (
    !readable ||
    !["idle", "ready", "running", "waiting_input", "waiting_resource"].includes(goal.phase) ||
    (goal.endsAt !== null && goal.endsAt <= now) ||
    goal.generation !== delivery.generation ||
    goal.grantEpoch !== delivery.grantEpoch
  )
    return false;
  if (delivery.channel === "inbox") {
    return delivery.actionId === null && delivery.recipientKey === goal.ownerId;
  }
  return (
    delivery.channel === "external" &&
    action !== undefined &&
    action.actionId === delivery.actionId &&
    action.grantEpoch === delivery.grantEpoch &&
    action.expiresAt > now &&
    effect !== undefined &&
    ((action.state === "approved" && effect.status === "approved") ||
      (action.state === "sending" && effect.status === "executing")) &&
    effect.request !== null &&
    typeof effect.request === "object" &&
    !Array.isArray(effect.request) &&
    goalActionRequestDigest(effect.request) === action.requestHash
  );
}

async function matchesDecision(
  tx: Prisma.TransactionClient,
  { goal, action, delivery }: Current,
  decision: Allowed,
): Promise<boolean> {
  if (
    delivery.recipientKey !== decision.recipientKey ||
    delivery.channel !== decision.channel ||
    delivery.payloadHash !== decision.payloadHash ||
    delivery.grantEpoch !== decision.grantEpoch
  )
    return false;
  if (delivery.channel === "inbox") return true;
  const external = decision.external;
  if (
    !external ||
    !action ||
    external.requestHash !== action.requestHash ||
    external.connectionVersion !== action.connectionVersion
  )
    return false;
  const [identity] = await tx.$queryRaw<Destination[]>`
    SELECT id, address, provider, "installationId" FROM messaging_identities
    WHERE id=${delivery.recipientKey} AND "spaceId"=${goal.spaceId}
      AND "userId"=${goal.ownerId} AND "botId"=${goal.botId} FOR SHARE
  `;
  const approved = external.destination;
  return (
    !!identity &&
    identity.id === approved.id &&
    identity.address === approved.address &&
    identity.provider === approved.provider &&
    identity.installationId === approved.installationId
  );
}

async function updateDelivery(
  tx: Prisma.TransactionClient,
  delivery: Delivery,
  state: "sending" | "deferred" | "cancelled" | "uncertain" | "failed",
  attempt: bigint,
  leaseUntil: Date | null,
  notBefore: Date,
) {
  const updated = await tx.$executeRaw`
    UPDATE goal_outbox SET state=${state}, attempt=${attempt}, "leaseUntil"=${leaseUntil?.toISOString() ?? null}::timestamptz,
                            "notBefore"=${notBefore.toISOString()}::timestamptz
    WHERE "goalId"=${delivery.goalId} AND "deliveryKey"=${delivery.deliveryKey}
      AND "recipientKey"=${delivery.recipientKey} AND channel=${delivery.channel}
      AND generation=${delivery.generation} AND attempt=${delivery.attempt}
      AND state=${delivery.state}
  `;
  if (updated !== 1) throw new Error("The locked goal delivery could not be updated");
}

type ReconciliationKey = Pick<
  Sending,
  "workId" | "generation" | "attempt" | "actionAttempt" | "connectionVersion"
> & {
  channelRowId: string;
  restored?: boolean;
  keys: Awaited<ReturnType<typeof prepareDeliveryDestinationKeys>>;
};

const PENDING = { kind: "pending" } as const;
const STALE = { kind: "stale" } as const;
const AUTHORIZED = { kind: "authorized" } as const;

/** Reacquire in the writeback transaction after any external lookup. This grants no send permit. */
export async function authorizeDeliveryLookupIn(
  tx: Prisma.TransactionClient,
  key: ReconciliationKey,
) {
  if (currentDbContext()?.kind !== "system") throw new IsolationError();
  goalJobKey({ stage: "delivery", workId: key.workId, generation: String(key.generation) });

  const [goalId] = key.workId.split("/");
  const [ownerSpace] = await tx.$queryRaw<{ spaceId: string }[]>`
    SELECT "spaceId" FROM goals WHERE id=${goalId}
  `;
  if (!ownerSpace || !(await spaceTakesWork(tx, ownerSpace.spaceId))) return PENDING;
  const current = await lockDelivery(tx, key.workId);
  if (!current) return PENDING;
  const { goal, delivery, action, effect } = current;
  if (goal.spaceId !== ownerSpace.spaceId || key.keys.spaceId !== goal.spaceId || !current.readable)
    return PENDING;
  if (key.generation < goal.generation || key.generation < delivery.generation) return STALE;
  if (
    delivery.state !== "uncertain" ||
    delivery.channel !== "external" ||
    delivery.generation !== key.generation ||
    delivery.attempt !== key.attempt ||
    !action ||
    action.attempt !== key.actionAttempt ||
    action.connectionVersion !== key.connectionVersion ||
    !validBinding(current, await databaseNow(tx))
  )
    return PENDING;

  // Both sides of a restored receipt lookup must still match the live sources.
  if (
    key.restored &&
    (await readDeliveryDecisionIn(tx, current, await databaseNow(tx))).kind === "cancelled"
  )
    return PENDING;

  const binding = await readDeliveryAttemptBindingIn(tx, key.channelRowId);
  if (!binding || !sameAttempt(binding, delivery, action)) return PENDING;

  const [destination] = await tx.$queryRaw<Destination[]>`
    SELECT i.id, i.address, i.provider, i."installationId"
    FROM messaging_identities i
    JOIN messaging_outbound o ON o.id=${binding.channelRowId}
      AND o."idempotencyKey"=${`goal-delivery:${delivery.deliveryKey}`}
      AND o.kind='dm' AND o."identityId"=i.id AND o."threadId" IS NULL
    WHERE i.id=${delivery.recipientKey} AND i."spaceId"=${goal.spaceId}
      AND i."userId"=${goal.ownerId} AND i."botId"=${goal.botId}
    FOR SHARE OF i,o
  `;
  const request = effect?.request;
  if (!destination || !request || typeof request !== "object" || Array.isArray(request))
    return PENDING;
  const frozen = request.destination;
  if (
    !frozen ||
    typeof frozen !== "object" ||
    Array.isArray(frozen) ||
    frozen.id !== destination.id ||
    frozen.address !== destination.address ||
    frozen.provider !== destination.provider ||
    frozen.installationId !== destination.installationId ||
    request.audience !== "owner" ||
    !matchesDeliveryResult(request, delivery) ||
    !(await matchesDeliveryDestinationIn(tx, key.keys, binding, destination))
  )
    return PENDING;

  return validBinding(current, await databaseNow(tx)) ? AUTHORIZED : PENDING;
}

type Binding = NonNullable<Awaited<ReturnType<typeof readDeliveryAttemptBindingIn>>>;

function sameAttempt(binding: Binding, delivery: Delivery, action: Action) {
  return (
    binding.goalId === delivery.goalId &&
    binding.deliveryKey === delivery.deliveryKey &&
    binding.recipientKey === delivery.recipientKey &&
    binding.channel === delivery.channel &&
    binding.generation === delivery.generation &&
    binding.grantEpoch === delivery.grantEpoch &&
    binding.attempt === delivery.attempt &&
    binding.actionId === action.actionId &&
    binding.actionAttempt === action.attempt &&
    binding.effectId === action.effectId
  );
}

/** Lock in receipt order, then settle only if the channel's own claim CAS succeeds. */
export async function prepareGoalFailureIn(
  tx: Prisma.TransactionClient,
  jobs: Deps["jobs"],
  channelRowId: string,
  spaceId: string,
) {
  const binding = await readDeliveryAttemptBindingIn(tx, channelRowId);
  if (!binding) return;
  const workId = deliveryWorkId(binding.goalId, binding.deliveryKey);
  const current = await lockDelivery(tx, workId);
  if (
    !current?.action ||
    !current.readable ||
    current.goal.spaceId !== spaceId ||
    current.goal.generation !== binding.generation ||
    current.goal.grantEpoch !== binding.grantEpoch ||
    current.delivery.state !== "uncertain" ||
    !sameAttempt(binding, current.delivery, current.action)
  )
    return;
  const { goal, delivery } = current;
  return async () => {
    await updateDelivery(tx, delivery, "failed", delivery.attempt, null, delivery.notBefore);
    await createGoalBackups(jobs).releaseIn(tx, "delivery", workId, String(delivery.generation));
    await publishGoalChangeIn(tx, { spaceId, memberId: goal.membershipId });
  };
}

/** First delivery and the pre-handoff recheck use the same live, locked authority. */
export const readDeliveryDecisionIn: Deps["readDecisionIn"] = async (tx, current, now) => {
  if (currentDbContext()?.kind !== "system") throw new IsolationError();
  const { goal, action, effect, delivery } = current;
  if (!validBinding(current, now) || !(await spaceTakesWork(tx, goal.spaceId))) return CANCELLED;
  const allowed = {
    recipientKey: delivery.recipientKey,
    channel: delivery.channel,
    payloadHash: delivery.payloadHash,
    grantEpoch: delivery.grantEpoch,
  };
  if (delivery.channel === "inbox") return { ...allowed, kind: "allowed" };

  const request = effect?.request;
  if (
    !action ||
    !request ||
    typeof request !== "object" ||
    Array.isArray(request) ||
    request.audience !== "owner" ||
    !matchesDeliveryResult(request, delivery)
  )
    return CANCELLED;
  const frozen = request.destination;
  if (
    !frozen ||
    typeof frozen !== "object" ||
    Array.isArray(frozen) ||
    typeof frozen.id !== "string" ||
    typeof frozen.address !== "string" ||
    typeof frozen.provider !== "string" ||
    (frozen.installationId !== null && typeof frozen.installationId !== "string")
  )
    return CANCELLED;

  const destination = {
    id: frozen.id,
    address: frozen.address,
    provider: frozen.provider,
    installationId: frozen.installationId,
  };
  const external = {
    destination,
    requestHash: action.requestHash,
    connectionVersion: action.connectionVersion,
  };
  if (!goal.botId) return CANCELLED;
  if (destination.installationId !== null) {
    const [installation] = await tx.$queryRaw<Array<{ id: string }>>`
      SELECT id FROM messaging_installations WHERE id=${destination.installationId}
        AND "spaceId"=${goal.spaceId} AND "userId"=${goal.ownerId}
        AND "botId"=${goal.botId} AND provider=${destination.provider} FOR SHARE
    `;
    if (!installation) return CANCELLED;
  }
  if (
    !action.effectId ||
    !effect ||
    !(await approvedDeliveryBindingsHoldIn(
      tx,
      {
        spaceId: goal.spaceId,
        userId: goal.ownerId,
        goalId: delivery.goalId,
        batchId: action.batchId,
        actionId: action.actionId,
        effectId: action.effectId,
        runId: effect.runId,
      },
      delivery,
    ))
  )
    return CANCELLED;
  return { ...allowed, external, kind: "allowed" };
};

/** The channel may drain long after handoff. Check the live grant and the exact file twice,
 * on either side of storage I/O, while also proving ownership of this channel claim. */
export async function readBoundDeliveryFileIn(
  tx: Prisma.TransactionClient,
  keys: Awaited<ReturnType<typeof prepareDeliveryDestinationKeys>>,
  binding: Binding,
  claimedAt: Date,
  identity: Destination,
  ownerDelivery: OwnerDeliveryApprovalScope | undefined,
  threadId?: string,
) {
  if (!(await spaceTakesWork(tx, keys.spaceId))) return;
  const current = await lockDelivery(tx, deliveryWorkId(binding.goalId, binding.deliveryKey));
  if (!current?.action || current.goal.spaceId !== keys.spaceId) return;
  const { goal, action, delivery, effect } = current;
  if (delivery.state !== "uncertain" || !sameAttempt(binding, delivery, action)) return;
  const decision = await readDeliveryDecisionIn(tx, current, await databaseNow(tx));
  if (
    decision.kind !== "allowed" ||
    !decision.external ||
    !(await matchesDecision(tx, current, decision)) ||
    !(await matchesDeliveryDestinationIn(tx, keys, binding, identity))
  )
    return;
  const request = effect?.request;
  if (
    !request ||
    typeof request !== "object" ||
    Array.isArray(request) ||
    typeof request.attachment !== "string"
  )
    return;
  const version = request.attachment.slice(request.attachment.lastIndexOf("@") + 1);
  if (
    deliveryKey(delivery.goalId, version, delivery.recipientKey, delivery.channel) !==
    delivery.deliveryKey
  )
    return;
  const ownerApproval = "approvalKind" in request;
  if (ownerApproval) {
    if (!effect || !goal.botId || !goal.threadId || request.approvalKind !== "owner-delivery")
      return;
    // A different worker can pick up the durable job. Keep it pending unless this
    // process has the same permission that produced the approved result.
    if (
      !ownerDelivery ||
      !matchesOwnerDeliveryGrant(
        ownerDelivery,
        { spaceId: goal.spaceId, userId: goal.ownerId },
        {
          goalId: delivery.goalId,
          memberId: goal.membershipId,
          botId: goal.botId,
          threadId: goal.threadId,
        },
        { runId: effect.runId, grantEpoch: action.grantEpoch, expiresAt: action.expiresAt },
        request,
      )
    )
      return "held" as const;
  }
  const [file] = await tx.$queryRaw<
    Array<{
      storageKey: string;
      name: string;
      mimeType: string;
      hash: string;
      size: number;
      userId: string;
      botId: string;
    }>
  >`
    SELECT f."storageKey", f.name, f."mimeType", f.hash, f.size, f."userId", f."botId"
    FROM goal_checkpoints c
    JOIN goal_batches b ON b."goalId"=c."goalId" AND b."batchId"=c."batchId"
      AND b.generation=c.generation AND b.state='closed'
    JOIN runs r ON r.id=b."runId" AND r.trigger='goal' AND r.status='completed' AND r."spaceId"=${goal.spaceId}
      AND r."userId"=${goal.ownerId} AND r."threadId"=${goal.threadId} AND r."botId"=${goal.botId}
    JOIN artifacts f ON f.id=${delivery.bodyRef} AND f."runId"=r.id AND f."spaceId"=r."spaceId"
      AND f."botId"=r."botId" AND f."userId"=r."userId" AND f."memberUserId"=r."userId"
      AND f."groupId" IS NULL AND to_jsonb(f.hash)=c.progress->'digest' AND to_jsonb(f.id)=c.progress->'artifactRef'
    JOIN "user" u ON u.id=f."userId" AND u."deactivatedAt" IS NULL
    JOIN bots bot ON bot.id=r."botId" AND bot."archivedAt" IS NULL
    JOIN messaging_outbound o ON o.id=${binding.channelRowId} AND o.status='sent'
      AND o."claimedAt"=${claimedAt} AND o."updatedAt"=${claimedAt} AND o."providerHandle" IS NULL
      AND o.kind='dm' AND o."threadId" IS NULL AND o."identityId"=${identity.id}
      AND o."idempotencyKey"=${`goal-delivery:${binding.deliveryKey}`}
    JOIN messaging_identities i ON i.id=o."identityId"
      AND (${threadId ?? null}::text IS NULL OR i."dmThreadId" IS NULL OR i."dmThreadId"=${threadId ?? null}::text)
    WHERE c."goalId"=${delivery.goalId} AND c.generation=${delivery.generation}
      AND c."batchId"=${action.batchId} AND c."schemaVersion"=1 AND c."stepKey"=${`result@${version}`}
    ${ownerApproval ? Prisma.sql`AND f."rootArtifactId" IS NULL AND f.version=1` : Prisma.empty}
    ${ownerApproval ? Prisma.sql`FOR SHARE OF c,b,r,u,bot,o FOR UPDATE OF f` : Prisma.sql`FOR SHARE OF c,b,r,f,u,bot,o`}
  `;
  if (!file) return;
  if (ownerApproval) {
    // A version insert takes a foreign-key lock on the root. Read again after
    // locking the root so a publisher that committed while we waited is visible.
    const [successor] = await tx.$queryRaw<Array<{ id: string }>>`
      SELECT id FROM artifacts WHERE "rootArtifactId"=${delivery.bodyRef} LIMIT 1
    `;
    if (successor) return;
  }
  if (validBinding(current, await databaseNow(tx))) return file;
}

/** B22 claim and pre-send ownership use the caller's system transaction. */
export function createDeliveryClaims(deps: Deps) {
  const lock = (tx: Prisma.TransactionClient, workId: string) => lockDelivery(tx, workId);

  return {
    async claimDeliveryIn(
      tx: Prisma.TransactionClient,
      workId: string,
      expectedGeneration: string,
      purpose: "send" | "reconcile-only" = "send",
    ): Promise<Claim> {
      goalJobKey({ stage: "delivery", workId, generation: expectedGeneration });
      const current = await lock(tx, workId);
      if (!current || current.delivery.generation.toString() !== expectedGeneration) {
        return CANCELLED;
      }
      const { delivery, action } = current;
      // A restored host retires only the superseded wake, never the old evidence.
      if (purpose === "reconcile-only" && current.goal.generation > delivery.generation)
        return CANCELLED;
      const firstCheckAt = await databaseNow(tx);
      if (delivery.state === "sending") {
        if (delivery.leaseUntil && delivery.leaseUntil > firstCheckAt)
          return { kind: "deferred", reason: "held", until: delivery.leaseUntil };
        await updateDelivery(tx, delivery, "uncertain", delivery.attempt, null, delivery.notBefore);
        return { kind: "deferred", reason: "reconcile" };
      }
      if (delivery.state === "uncertain") return { kind: "deferred", reason: "reconcile" };
      if (delivery.state !== "pending" && delivery.state !== "deferred") return CANCELLED;

      const attempt = delivery.attempt + 1n;
      const decline = async (): Promise<Claim> => {
        // Losing authority cannot disprove an external effect missing from a restored snapshot.
        if (purpose === "reconcile-only") return { kind: "deferred", reason: "held" };
        await updateDelivery(tx, delivery, "cancelled", delivery.attempt, null, delivery.notBefore);
        await createGoalBackups(deps.jobs).releaseIn(
          tx,
          "delivery",
          workId,
          delivery.generation.toString(),
        );
        return CANCELLED;
      };
      if (!validBinding(current, firstCheckAt) || (action && action.state !== "approved")) {
        return decline();
      }
      const decision = await deps.readDecisionIn(tx, current, firstCheckAt);
      const matches =
        decision.kind !== "cancelled" && (await matchesDecision(tx, current, decision));
      const now = await databaseNow(tx);
      if (!validBinding(current, now) || decision.kind === "cancelled" || !matches)
        return decline();

      const backup = createGoalBackups(deps.jobs, () => now);
      if (decision.kind === "deferred" && !(decision.until > now)) {
        throw new TypeError("A deferred delivery needs a future wakeup");
      }
      const due =
        decision.kind === "deferred" && decision.until > delivery.notBefore
          ? decision.until
          : delivery.notBefore;
      // Quiet hours delay a new send. A restored snapshot can predate an
      // existing effect, so bind its original key for lookup even before due.
      if (due > now && purpose === "send") {
        await updateDelivery(tx, delivery, "deferred", delivery.attempt, null, due);
        await backup.coverIn(
          tx,
          "delivery",
          workId,
          delivery.generation.toString(),
          (due.getTime() - now.getTime()) / 1000,
          0,
        );
        return { kind: "deferred", reason: "quiet", until: due };
      }

      const leaseUntil = new Date(now.getTime() + LEASE_SECONDS * 1000);
      await updateDelivery(tx, delivery, "sending", attempt, leaseUntil, delivery.notBefore);
      await backup.coverIn(
        tx,
        "delivery",
        workId,
        delivery.generation.toString(),
        LEASE_SECONDS,
        BACKUP_MARGIN_SECONDS,
      );
      const {
        goalId,
        deliveryKey,
        recipientKey,
        channel,
        generation,
        grantEpoch,
        payloadHash,
        bodyRef,
        actionId,
      } = delivery;
      return {
        kind: purpose === "reconcile-only" ? "reconciling" : "sending",
        destination: decision.external?.destination,
        workId,
        goalId,
        deliveryKey,
        recipientKey,
        channel,
        generation,
        grantEpoch,
        payloadHash,
        bodyRef,
        attempt,
        leaseUntil,
        actionId,
        actionAttempt: action?.attempt ?? null,
        effectId: action?.effectId ?? null,
        requestHash: action?.requestHash ?? null,
        connectionVersion: action?.connectionVersion ?? null,
      };
    },

    async ownsDeliveryIn(
      tx: Prisma.TransactionClient,
      claim: Sending | Reconciling,
    ): Promise<boolean> {
      const current = await lock(tx, claim.workId);
      const now = await databaseNow(tx);
      if (!current || !validBinding(current, now)) return false;
      const { delivery, action } = current;
      if (
        delivery.state !== "sending" ||
        !delivery.leaseUntil ||
        delivery.leaseUntil <= now ||
        delivery.leaseUntil.getTime() !== claim.leaseUntil.getTime() ||
        delivery.attempt !== claim.attempt ||
        delivery.generation !== claim.generation ||
        delivery.grantEpoch !== claim.grantEpoch ||
        delivery.goalId !== claim.goalId ||
        delivery.deliveryKey !== claim.deliveryKey ||
        delivery.recipientKey !== claim.recipientKey ||
        delivery.channel !== claim.channel ||
        delivery.payloadHash !== claim.payloadHash ||
        delivery.bodyRef !== claim.bodyRef ||
        delivery.actionId !== claim.actionId ||
        (action?.attempt ?? null) !== claim.actionAttempt ||
        (action?.effectId ?? null) !== claim.effectId ||
        (action?.requestHash ?? null) !== claim.requestHash ||
        (action?.connectionVersion ?? null) !== claim.connectionVersion
      )
        return false;
      const decision = await deps.readDecisionIn(tx, current, now);
      const matches = decision.kind === "allowed" && (await matchesDecision(tx, current, decision));
      const readyAt = await databaseNow(tx);
      return delivery.leaseUntil > readyAt && validBinding(current, readyAt) && matches;
    },
  };
}
