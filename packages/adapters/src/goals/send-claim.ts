import type { JobPublisher } from "@rakazo/adapter-kit";
import { goalJobKey } from "@rakazo/adapter-kit";
import { goalActionRequestDigest } from "@rakazo/core/node/goal-action-key";
import type { Prisma } from "@rakazo/db";
import { deliveryWorkId } from "@rakazo/db";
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

type Effect = { request: Prisma.JsonValue; status: string };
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
type Claim =
  | Sending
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
               "expiresAt", attempt, state FROM goal_actions
        WHERE "goalId"=${goalId} AND "actionId"=${key.actionId} FOR UPDATE
      `
    : [];
  const [effect] = action?.effectId
    ? await tx.$queryRaw<Effect[]>`
        SELECT e.request, e.status FROM external_effects e JOIN goal_batches b
          ON b."runId"=e."runId" AND b."goalId"=${goalId} AND b."batchId"=${action.batchId}
        WHERE e.id=${action.effectId} AND e."spaceId"=${goal.spaceId} FOR SHARE OF e
      `
    : [];
  const [delivery] = await tx.$queryRaw<Delivery[]>`
    SELECT "goalId", "deliveryKey", "recipientKey", channel, "actionId", "grantEpoch", generation,
           "payloadHash", "bodyRef", "notBefore", state, attempt, "leaseUntil" FROM goal_outbox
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
  const [{ now }] = await tx.$queryRaw<[{ now: Date }]>`SELECT clock_timestamp() AS now`;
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
  state: "sending" | "deferred" | "cancelled" | "uncertain",
  attempt: bigint,
  leaseUntil: Date | null,
  notBefore: Date,
) {
  const updated = await tx.$executeRaw`
    UPDATE goal_outbox SET state=${state}, attempt=${attempt}, "leaseUntil"=${leaseUntil},
                            "notBefore"=${notBefore}
    WHERE "goalId"=${delivery.goalId} AND "deliveryKey"=${delivery.deliveryKey}
      AND "recipientKey"=${delivery.recipientKey} AND channel=${delivery.channel}
      AND generation=${delivery.generation} AND attempt=${delivery.attempt}
      AND state=${delivery.state}
  `;
  if (updated !== 1) throw new Error("The locked goal delivery could not be updated");
}

/** B22 claim and pre-send ownership use the caller's system transaction. */
export function createDeliveryClaims(deps: Deps) {
  const lock = (tx: Prisma.TransactionClient, workId: string) => lockDelivery(tx, workId);

  return {
    async claimDeliveryIn(
      tx: Prisma.TransactionClient,
      workId: string,
      expectedGeneration: string,
    ): Promise<Claim> {
      goalJobKey({ stage: "delivery", workId, generation: expectedGeneration });
      const current = await lock(tx, workId);
      if (!current || current.delivery.generation.toString() !== expectedGeneration) {
        return CANCELLED;
      }
      const { delivery, action } = current;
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
      const cancel = async () => {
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
        return cancel();
      }
      const decision = await deps.readDecisionIn(tx, current, firstCheckAt);
      const matches =
        decision.kind !== "cancelled" && (await matchesDecision(tx, current, decision));
      const now = await databaseNow(tx);
      if (!validBinding(current, now) || decision.kind === "cancelled" || !matches) return cancel();

      const backup = createGoalBackups(deps.jobs, () => now);
      if (decision.kind === "deferred" && !(decision.until > now)) {
        throw new TypeError("A deferred delivery needs a future wakeup");
      }
      const due =
        decision.kind === "deferred" && decision.until > delivery.notBefore
          ? decision.until
          : delivery.notBefore;
      if (due > now) {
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
        kind: "sending",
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

    async ownsDeliveryIn(tx: Prisma.TransactionClient, claim: Sending): Promise<boolean> {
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
