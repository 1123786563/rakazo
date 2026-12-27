import type { JobPublisher } from "@rakazo/adapter-kit";
import { goalJobKey } from "@rakazo/adapter-kit";
import { goalActionRequestDigest } from "@rakazo/core/node/goal-action-key";
import type { Prisma } from "@rakazo/db";
import {
  currentDbContext,
  JsonObject,
  lockGoalForWork,
  requireGoalScope,
  runAsSystemInTransaction,
} from "@rakazo/db";
import { approvedGoalBindingsHoldIn } from "@rakazo/db/approved-goal-binding";
import { recordGoalActionPaymentIn } from "@rakazo/db/goal-action-payment";
import { claimApprovedEffect } from "../approvals/approval-effect.js";
import { createGoalBackups } from "./backup.js";

/**
 * What is true of the action's world now, read by the server just before the claim. It is the
 * second, independent reading of the current authorization and parameters; the frozen side is
 * what the approval recorded in `goal_actions` and the effect's request.
 */
export interface DispatchPolicy {
  /** The goal's grant epoch now. Revoke, regrant and pause each move it. */
  readonly grantEpoch: bigint;
  /** The version of the connection the action goes out on now. */
  readonly connectionVersion: bigint;
  /** Who or what would receive the action now. */
  readonly recipient: string;
  /** The material the action carries now, with its version ("f1@2"). */
  readonly attachment: string;
  /** The devices the action may use now. */
  readonly devices: readonly string[];
  /** What the action costs now, in micros. */
  readonly quoteMicros: bigint;
  /** What the payer can still spend, in micros. */
  readonly remainingMicros: bigint;
  /** Recovery is installed by the server route that read the resource facts. */
  readonly protection?: DispatchProtection;
  /** Checkout facts verified by the server route against the frozen quote. Amount is in minor units. */
  readonly payment?: {
    readonly site: string;
    readonly amount: number;
    readonly currency: string;
    readonly expiresAt: Date;
  };
}

/** Why an approved action did not get its send permit. Stable, so callers can switch and log. */
export type DispatchRefusalReason =
  | "unknown_action"
  | "not_approved"
  | "already_claimed"
  | "request_changed"
  | "authorization_changed"
  | "destination_changed"
  | "attachment_changed"
  | "device_changed"
  | "quote_changed"
  | "budget_exhausted"
  | "expired";

/**
 * The one send permit for an approved action, or the reason it was refused. A permit is consumed
 * only after the transaction that returned it commits: the claim is the conditional update of the
 * action's send generation (`attempt`) and of the effect's status that the same transaction made.
 */
export type ActionClaim =
  | {
      readonly decision: "permit";
      readonly goalId: string;
      readonly actionId: string;
      readonly effectId: string;
      /** The send generation this permit is for, after the claim raised it by one. */
      readonly attempt: bigint;
    }
  | { readonly decision: "refused"; readonly reason: DispatchRefusalReason };

export type DispatchProtection =
  | {
      kind: "delivery";
      protectIn(
        tx: Prisma.TransactionClient,
        claim: Extract<ActionClaim, { decision: "permit" }>,
      ): Promise<void>;
    }
  | {
      kind: "tool";
      jobs: Pick<JobPublisher, "enqueueIn" | "cancelIn">;
      timeoutSeconds: number;
      marginSeconds: number;
    };

export function claimedToolBackup(effectId: string, attempt: bigint) {
  return goalJobKey({ stage: "attempt", workId: `claim/${effectId}`, generation: String(attempt) });
}

type GoalBinding = { spaceId: string; ownerId: string; membershipId: string };
type GoalRow = GoalBinding & {
  id: string;
  botId: string | null;
  threadId: string | null;
  phase: string;
  generation: bigint;
  grantEpoch: bigint;
};
type ActionRow = {
  goalId: string;
  actionId: string;
  batchId: string;
  effectId: string | null;
  requestHash: string;
  grantEpoch: bigint;
  connectionVersion: bigint;
  expiresAt: Date;
  waitMessageId: string | null;
  state: string;
};
type BatchRow = { runId: string | null; generation: bigint; state: string };
type EffectRow = { id: string; spaceId: string; runId: string; status: string; request: unknown };

/** The phases in which a goal may send an approved action. Paused and stopped goals may not. */
const ACTIVE_PHASES: ReadonlySet<string> = new Set(["ready", "running", "waiting_input"]);
/** The states of an action that has left `approved` toward a send. */
const CLAIMED_STATES: ReadonlySet<string> = new Set([
  "sending",
  "confirmed",
  "uncertain",
  "failed",
]);

/** What the approval froze beside the tool's own arguments: where, what, which devices, what cost. */
type FrozenBinding = {
  recipient: string;
  attachment: string;
  devices: readonly string[];
  quoteMicros: bigint;
};

const refused = (reason: DispatchRefusalReason): ActionClaim => ({ decision: "refused", reason });

const nonBlank = (value: unknown): value is string =>
  typeof value === "string" && value.trim() !== "";

/** Reads the binding out of the frozen request, or null when the request does not carry one. */
function frozenBindingOf(request: Record<string, unknown>): FrozenBinding | null {
  const { recipient, attachment, devices, quoteMicros } = request;
  if (!nonBlank(recipient) || !nonBlank(attachment)) return null;
  if (!Array.isArray(devices) || !devices.every(nonBlank)) return null;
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

/** Devices are a scope, not a list: the same set in another order is the same scope. */
function sameDevices(one: readonly string[], other: readonly string[]): boolean {
  const first = new Set(one);
  const second = new Set(other);
  if (first.size !== second.size) return false;
  for (const device of first) if (!second.has(device)) return false;
  return true;
}

/** The same frozen authority must hold at claim and again at the dispatch commitment. */
export function dispatchPolicyRefusal(
  request: Record<string, unknown>,
  action: Pick<ActionRow, "grantEpoch" | "connectionVersion">,
  policy: DispatchPolicy,
): DispatchRefusalReason | null {
  const frozen = frozenBindingOf(request);
  if (!frozen) return "request_changed";
  if (
    policy.grantEpoch !== action.grantEpoch ||
    policy.connectionVersion !== action.connectionVersion
  )
    return "authorization_changed";
  if (frozen.recipient !== policy.recipient) return "destination_changed";
  if (frozen.attachment !== policy.attachment) return "attachment_changed";
  if (!sameDevices(frozen.devices, policy.devices)) return "device_changed";
  if (frozen.quoteMicros !== policy.quoteMicros) return "quote_changed";
  if (policy.remainingMicros < frozen.quoteMicros) return "budget_exhausted";
  const { payment } = policy;
  if (frozen.quoteMicros > 0n ? !payment : payment !== undefined) return "quote_changed";
  if (payment && !Number.isFinite(payment.expiresAt.getTime())) return "quote_changed";
  return null;
}

function cardAnswersEffect(blocks: unknown, effectId: string): boolean {
  if (!Array.isArray(blocks)) return false;
  return blocks.some((block: unknown) => {
    if (typeof block !== "object" || block === null || Array.isArray(block)) return false;
    const { kind, approvalEffectId, status } = block as Record<string, unknown>;
    return kind === "ask" && approvalEffectId === effectId && status === "answered";
  });
}

/**
 * Claims one approved goal action for sending, inside the caller's transaction: the last check
 * before a request leaves for the outside world. The same transaction locks the member instance,
 * the goal, the batch, the action and its effect (the member before the goal, as tenant writers
 * lock them), reads the database clock after the locks and re-checks every frozen dimension:
 *
 * - the action is `approved` and carries its original approval evidence: the effect it names is
 *   approved, and a card it waited on is an answered ask naming that effect in the goal's chat
 *   (an action that names no card was approved without asking);
 * - `frozenDigest` equals the action's `requestHash` and the stored request still hashes to it,
 *   with a readable binding: recipient, attachment, devices and quote in micros;
 * - the goal's grant epoch and the caller's current policy still name the epoch the approval was
 *   given under, the connection version is the same, the goal is live, the batch is open at the
 *   goal's generation and run, and the member instance the goal was created under still exists;
 * - the current recipient, attachment, devices and quote match the frozen ones and the payer's
 *   remaining budget covers the quote;
 * - the deadline has not passed, judged with the clock read after the locks.
 *
 * The first refusal wins: unknown action, claim or approval state, changed request, expiry,
 * changed authorization, then destination, attachment, devices, quote and remaining budget.
 * Only then does it claim, with conditional writes: the action goes `approved` to `sending` with
 * `attempt + 1` (the send generation the permit carries), and the effect goes `approved` to
 * `executing`. A refusal writes nothing and leaves the transaction usable; the caller may only
 * send after its transaction commits, so a rollback consumes no permit and leaves no residue.
 *
 * The server derives the action number and supplies a reader of current policy. The reader
 * runs after the action and binding locks, uses this transaction, and leaves no writes on
 * refusal. The callback must keep live resource facts valid until commit. The claim
 * reserves payable amounts in the same transaction. Trusted routes choose tool backup or the
 * existing delivery protection path in the returned policy. Missing configuration refuses the
 * claim. Policy readers and protection hooks run inside this transaction without external I/O.
 */
export async function claimActionIn(
  tx: Prisma.TransactionClient,
  actionId: string,
  frozenDigest: string,
  readCurrentPolicy: (tx: Prisma.TransactionClient) => Promise<DispatchPolicy | null>,
): Promise<ActionClaim> {
  // The action number is the server's stable key (it hashes the goal in). A number that names no
  // action, or more than one on a hand-written row, names none: refuse rather than guess.
  const [named, twin] = await tx.$queryRaw<Array<{ goalId: string; batchId: string }>>`
    SELECT "goalId", "batchId" FROM "goal_actions" WHERE "actionId" = ${actionId} LIMIT 2
  `;
  if (!named || twin) return refused("unknown_action");
  const goalId = named.goalId;

  const context = currentDbContext();
  if (!context) return refused("authorization_changed");
  const member = context.kind === "tenant" ? context : undefined;
  const scope = member ? await requireGoalScope(tx, member, goalId) : undefined;

  const work = async (): Promise<ActionClaim> => {
    const chatId = scope?.threadId ?? (await lockGoalForWork(tx, goalId));
    if (!chatId) return refused("authorization_changed");
    // The member instance is locked before the goal: tenant writers take the member row first
    // (requireGoalScope), so taking the goal first here would invert their order and could deadlock.
    const [binding] = await tx.$queryRaw<GoalBinding[]>`
      SELECT "spaceId", "ownerId", "membershipId" FROM "goals" WHERE "id" = ${goalId}
    `;
    if (!binding) return refused("unknown_action");
    // Scope locks the member and chat, but the goal can be rebound before this system read.
    if (
      scope &&
      (binding.membershipId !== scope.memberId ||
        binding.spaceId !== member?.spaceId ||
        binding.ownerId !== member?.userId)
    ) {
      return refused("authorization_changed");
    }
    const members = await tx.$queryRaw<Array<{ id: string }>>`
      SELECT "id" FROM "space_members"
      WHERE "id" = ${binding.membershipId} AND "spaceId" = ${binding.spaceId} AND "userId" = ${binding.ownerId}
      FOR SHARE
    `;

    const [goal] = await tx.$queryRaw<GoalRow[]>`
      SELECT "id", "spaceId", "ownerId", "membershipId", "botId", "threadId", "phase", "generation", "grantEpoch"
      FROM "goals" WHERE "id" = ${goalId} FOR UPDATE
    `;
    if (!goal) return refused("unknown_action");
    if (
      goal.spaceId !== binding.spaceId ||
      goal.ownerId !== binding.ownerId ||
      goal.membershipId !== binding.membershipId ||
      goal.threadId !== chatId
    ) {
      return refused("authorization_changed");
    }

    const [batch] = await tx.$queryRaw<BatchRow[]>`
      SELECT "runId", "generation", "state" FROM "goal_batches"
      WHERE "goalId" = ${goalId} AND "batchId" = ${named.batchId} FOR SHARE
    `;

    if (batch?.runId) {
      await tx.$queryRaw`SELECT id FROM runs WHERE id = ${batch.runId} FOR SHARE`;
    }

    const [action] = await tx.$queryRaw<ActionRow[]>`
      SELECT "goalId", "actionId", "batchId", "effectId", "requestHash", "grantEpoch",
        "connectionVersion",
        ("expiresAt" AT TIME ZONE 'UTC') AS "expiresAt", "waitMessageId", "state"
      FROM "goal_actions" WHERE "goalId" = ${goalId} AND "actionId" = ${actionId} FOR UPDATE
    `;
    if (!action || action.batchId !== named.batchId) return refused("unknown_action");

    const [effect] =
      action.effectId === null
        ? []
        : await tx.$queryRaw<EffectRow[]>`
            SELECT "id", "spaceId", "runId", "status", "request" FROM "external_effects"
            WHERE "id" = ${action.effectId} FOR UPDATE
          `;

    const [clock] = await tx.$queryRaw<Array<{ now: Date }>>`
      SELECT (clock_timestamp() AT TIME ZONE 'UTC') AS "now"
    `;
    if (!clock) throw new Error("the database returned no clock");

    if (action.state !== "approved") {
      return refused(CLAIMED_STATES.has(action.state) ? "already_claimed" : "not_approved");
    }
    if (action.effectId === null || !effect) return refused("not_approved");
    if (effect.status === "executing") return refused("already_claimed");
    if (effect.status !== "approved") return refused("not_approved");

    // Raw SQL sees only the searchable block fields. Prisma opens the sealed approvalEffectId.
    // Only an action that still needs its approval proven opens its card: one that already left
    // approved, or whose effect already executes, is answered without it.
    const card =
      action.waitMessageId === null || goal.threadId === null
        ? null
        : await tx.message.findFirst({
            where: { id: action.waitMessageId, threadId: goal.threadId, role: "bot" },
            select: { blocks: true },
          });
    if (action.waitMessageId !== null && !cardAnswersEffect(card?.blocks, effect.id)) {
      return refused("not_approved");
    }

    if (action.requestHash !== frozenDigest) return refused("request_changed");
    const request = JsonObject.safeParse(effect.request);
    if (!request.success) return refused("request_changed");
    if (goalActionRequestDigest(request.data) !== action.requestHash)
      return refused("request_changed");
    const frozen = frozenBindingOf(request.data);
    if (!frozen) return refused("request_changed");

    if (action.expiresAt.getTime() <= clock.now.getTime()) return refused("expired");

    if (goal.grantEpoch !== action.grantEpoch) return refused("authorization_changed");
    if (goal.threadId === null || goal.botId === null) return refused("authorization_changed");
    if (scope && (goal.threadId !== scope.threadId || goal.botId !== scope.botId)) {
      return refused("authorization_changed");
    }
    if (!ACTIVE_PHASES.has(goal.phase)) return refused("authorization_changed");
    if (!batch) return refused("authorization_changed");
    if (batch.state !== "open" || batch.generation !== goal.generation) {
      return refused("authorization_changed");
    }
    if (batch.runId === null || effect.runId !== batch.runId || effect.spaceId !== goal.spaceId) {
      return refused("authorization_changed");
    }
    if (members.length !== 1) return refused("authorization_changed");

    if (
      !(await approvedGoalBindingsHoldIn(tx, {
        spaceId: binding.spaceId,
        userId: goal.ownerId,
        goalId,
        batchId: action.batchId,
        runId: effect.runId,
        actionId,
        effectId: effect.id,
      }))
    ) {
      return refused("authorization_changed");
    }

    const currentPolicy = await readCurrentPolicy(tx);
    if (!currentPolicy) return refused("authorization_changed");
    const reason = dispatchPolicyRefusal(request.data, action, currentPolicy);
    if (reason) return refused(reason);

    const { protection } = currentPolicy;
    if (
      !protection ||
      (protection.kind !== "tool" &&
        (protection.kind !== "delivery" || typeof protection.protectIn !== "function"))
    )
      return refused("authorization_changed");

    const payment = currentPolicy.payment;
    let expiresAt = action.expiresAt;
    if (payment) {
      const quoteDeadline = payment.expiresAt.getTime();
      expiresAt = new Date(Math.min(quoteDeadline, expiresAt.getTime()));
      const recorded = await recordGoalActionPaymentIn(
        tx,
        { goalId, actionId, expiresAt },
        {
          site: payment.site,
          amount: payment.amount,
          currency: payment.currency,
          spaceId: goal.spaceId,
          userId: goal.ownerId,
          botId: goal.botId,
          threadId: goal.threadId,
        },
      );
      if (recorded === "expired") return refused("expired");
      if (recorded === "over_limit") return refused("budget_exhausted");
      if (recorded === "replayed") return refused("already_claimed");
      if (recorded !== "recorded") return refused("quote_changed");
    }

    const [lockedClock] = await tx.$queryRaw<Array<{ now: Date }>>`
      SELECT (clock_timestamp() AT TIME ZONE 'UTC') AS "now"
    `;
    if (!lockedClock) throw new Error("the database returned no clock");
    if (expiresAt.getTime() <= lockedClock.now.getTime()) {
      // A recorded reservation must roll back with the claim if its deadline passed during the write.
      if (payment) throw new Error("Goal action expired while recording payment");
      return refused("expired");
    }

    const [claim] = await tx.$queryRaw<Array<{ attempt: bigint }>>`
      UPDATE "goal_actions" SET "state" = 'sending', "attempt" = "attempt" + 1
      WHERE "goalId" = ${goalId} AND "actionId" = ${actionId} AND "state" = 'approved'
      RETURNING "attempt"
    `;
    if (!claim) {
      if (payment) throw new Error("Goal action changed while recording payment");
      return refused("already_claimed");
    }
    if (!(await claimApprovedEffect(tx, effect.id))) {
      throw new Error("the claimed effect was not approved");
    }
    const permit = {
      decision: "permit",
      goalId,
      actionId,
      effectId: effect.id,
      attempt: claim.attempt,
    } as const;
    if (protection.kind === "tool") {
      const { payload } = claimedToolBackup(effect.id, claim.attempt);
      const { timeoutSeconds, marginSeconds } = protection;
      if (![timeoutSeconds, marginSeconds].every((value) => Number.isFinite(value) && value >= 0)) {
        throw new Error("Invalid tool claim protection interval");
      }
      const recoveryWindowSeconds = (expiresAt.getTime() - lockedClock.now.getTime()) / 1000;
      const delay = Math.max(
        0,
        Math.min(timeoutSeconds + marginSeconds, recoveryWindowSeconds - marginSeconds),
      );
      await createGoalBackups(protection.jobs, () => lockedClock.now).coverIn(
        tx,
        payload.stage,
        payload.workId,
        payload.generation,
        delay,
        0,
      );
    } else {
      await protection.protectIn(tx, permit);
    }
    const [stillLive] = await tx.$queryRaw<Array<{ now: Date }>>`
      SELECT (clock_timestamp() AT TIME ZONE 'UTC') AS "now"
    `;
    if (!stillLive || expiresAt.getTime() <= stillLive.now.getTime()) {
      throw new Error("Goal action expired while recording claim protection");
    }
    return permit;
  };

  return member ? runAsSystemInTransaction(tx, "claim a goal action", work) : work();
}
