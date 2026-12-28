import { createHash, randomUUID } from "node:crypto";
import type { CreateGoalIntent } from "@rakazo/contracts";
import { canonicalGoalIntent } from "@rakazo/core/node/goal-intent";
import type { Prisma } from "../database/client.js";
import { currentDbContext, runAsSystemInTransaction } from "../database/row-security.js";
import { IsolationError } from "../database/scope.js";
import type { ContentEncryption } from "../encryption/content-encryption.js";
import { protectGoalContent } from "../encryption/content-encryption.js";
import { lockSpaceForContentCreation } from "../spaces/spaces.js";
import type { GoalSourceBinding, SourceMode } from "./bind.js";
import { bindSourceIn } from "./bind.js";
import { IdempotencyConflictError } from "./journal.js";

/** The member creating a goal, with the content encryption that seals its instruction. */
export interface CreateGoalScope {
  readonly spaceId: string;
  readonly userId: string;
  readonly encryption: ContentEncryption;
}

/** The goal a create returns: the same snapshot when the creation key is sent again. */
export interface GoalView {
  readonly id: string;
  readonly revision: bigint;
  readonly phase: string;
  readonly sources: readonly GoalSourceBinding[];
}

// The bindings of a goal with the fields `bindSourceIn` returns, in source id order.
async function sourcesOf(
  tx: Prisma.TransactionClient,
  goalId: string,
): Promise<GoalSourceBinding[]> {
  const rows = await tx.goalSource.findMany({
    where: { goalId },
    select: {
      goalId: true,
      sourceId: true,
      bindingRef: true,
      routineId: true,
      epoch: true,
      mode: true,
      cursorVersion: true,
      cursorRef: true,
      enabled: true,
    },
  });
  return rows
    .map((row) => ({ ...row, mode: row.mode as SourceMode }))
    .sort((a, b) => (a.sourceId < b.sourceId ? -1 : a.sourceId > b.sourceId ? 1 : 0));
}

export interface OfflineActivationBudget {
  readonly mode: "offline";
  readonly permitVersion: bigint;
  readonly payerRef: string;
  /** Server-approved bindings. Connection IDs still form the public intent. */
  readonly quoteSources?: readonly {
    connectionId: string;
    routineId: string;
    url: string;
  }[];
}

export type DraftPermitSelection = Pick<CreateGoalIntent, "threadId" | "botId">;

export interface DraftPermit {
  readonly sources: readonly string[];
  readonly currency: string;
  readonly capMicros: string;
  readonly endsAt: string;
  readonly version: string;
}

async function lockDraftScope(
  tx: Prisma.TransactionClient,
  { spaceId, userId }: Pick<CreateGoalScope, "spaceId" | "userId">,
  { threadId, botId }: DraftPermitSelection,
) {
  await lockSpaceForContentCreation(tx, { spaceId, userId });
  const [membership] = await tx.$queryRaw<Array<{ id: string }>>`
    SELECT "id" FROM "space_members" WHERE "spaceId" = ${spaceId} AND "userId" = ${userId}
    FOR UPDATE
  `;
  if (!membership) throw new IsolationError();
  const [chat] = await tx.$queryRaw<Array<{ id: string }>>`
    SELECT "id" FROM "threads"
    WHERE "id" = ${threadId} AND "spaceId" = ${spaceId}
      AND "memberUserId" = ${userId} AND "memberBotId" = ${botId}
    FOR UPDATE
  `;
  if (!chat) throw new IsolationError();

  return membership;
}

async function loadDraftPermitIn(
  tx: Prisma.TransactionClient,
  scope: Pick<CreateGoalScope, "spaceId"> & DraftPermitSelection,
  memberId: string,
) {
  const { threadId, botId } = scope;
  const [permit] = await tx.$queryRaw<
    Array<{
      sources: string[];
      currency: string;
      cap_micros: bigint;
      offline_payer_ref: string | null;
      expires_at: Date;
      version: bigint;
    }>
  >`
    SELECT sources, currency, coalesce(trial_cap_micros, cap_micros) AS cap_micros,
      expires_at, version, offline_payer_ref FROM goal_draft_permits
    WHERE space_id = ${scope.spaceId} AND member_id = ${memberId}
      AND thread_id = ${threadId} AND bot_id = ${botId}
      AND revoked_at IS NULL AND expires_at > clock_timestamp()
      AND sources <@ ARRAY(
        SELECT id FROM connections
        WHERE id = ANY(sources) AND "spaceId" = ${scope.spaceId}
        ORDER BY id FOR SHARE
      )
  `;
  return permit;
}

export async function readDraftPermitIn(
  tx: Prisma.TransactionClient,
  scope: Pick<CreateGoalScope, "spaceId" | "userId">,
  { threadId, botId }: DraftPermitSelection,
): Promise<DraftPermit | null> {
  const member = await lockDraftScope(tx, scope, { threadId, botId });
  return runAsSystemInTransaction(tx, "read the caller's draft permit", async () => {
    const permit = await loadDraftPermitIn(tx, { ...scope, threadId, botId }, member.id);
    if (!permit) return null;
    return {
      sources: permit.sources,
      currency: permit.currency,
      capMicros: permit.cap_micros.toString(),
      endsAt: permit.expires_at.toISOString(),
      version: permit.version.toString(),
    };
  });
}

/**
 * Creates a goal in the caller's transaction, once per creation key, with its sources and the
 * receipt of its creation. It starts nothing: no run, schedule or timer.
 * A new goal's id is a UUID, as the shared commands and reads require of a goal id. A key sent
 * again returns the id its creation gave, whatever its shape.
 *
 * Before its other work it takes the Space, the member instance and the private chat the goal
 * names, in the order writers take them. A chat that is not the member's own with that bot is
 * not found. Under a signed-in member's context the goal is written as the system, on the
 * caller's own connection and transaction, after those checks. A key sent again with the same
 * intent returns the goal as it stands and changes nothing; with another intent it is refused. A
 * goal made under another member instance or chat is not the caller's and is not found.
 *
 * The locks hold until the caller's transaction ends, so call it where nothing waits on an
 * outside answer.
 */
export async function createGoalIn(
  tx: Prisma.TransactionClient,
  scope: CreateGoalScope,
  validatedIntent: CreateGoalIntent,
  draftPermitVersion?: bigint,
  activationBudget?: OfflineActivationBudget,
): Promise<GoalView> {
  const { spaceId, userId } = scope;
  const digest = createHash("sha256").update(canonicalGoalIntent(validatedIntent)).digest("hex");
  const underTenant = currentDbContext()?.kind === "tenant";

  const membership = await lockDraftScope(tx, scope, validatedIntent);

  // The request role may read a goal but not change it. The write runs as the system, on the
  // caller's own connection and transaction, after the checks above.
  const write = <T>(fn: () => Promise<T>) =>
    underTenant ? runAsSystemInTransaction(tx, "create a goal", fn) : fn();
  return write(async () => {
    let activationCap: bigint | undefined;
    if (activationBudget !== undefined) {
      const { threadId, botId, budgetSelection, sourceSelections, policySelection } =
        validatedIntent;
      await tx.$queryRaw`
        SELECT 1 AS locked FROM lock_goal_draft_permit(${spaceId}, ${membership.id}, ${threadId}, ${botId})
      `;
      const permit = await loadDraftPermitIn(tx, { spaceId, threadId, botId }, membership.id);
      if (
        activationBudget.mode !== "offline" ||
        activationBudget.payerRef !== spaceId ||
        !permit ||
        permit.offline_payer_ref !== activationBudget.payerRef ||
        permit.version !== activationBudget.permitVersion ||
        permit.currency !== budgetSelection.currency ||
        BigInt(budgetSelection.capMicros) <= 0n ||
        policySelection.outbound !== undefined ||
        sourceSelections.some((ref) => !permit.sources.includes(ref))
      ) {
        throw new IsolationError();
      }
      activationCap = permit.cap_micros;
    }
    const assertActivationCap = () => {
      if (
        activationCap !== undefined &&
        BigInt(validatedIntent.budgetSelection.capMicros) > activationCap
      )
        throw new IsolationError();
    };

    const quoteSources = activationBudget?.quoteSources;
    if (quoteSources) {
      const selected = new Set(validatedIntent.sourceSelections);
      const routineIds = quoteSources.map(({ routineId }) => routineId);
      if (
        quoteSources.length !== 3 ||
        selected.size !== 3 ||
        new Set(quoteSources.map(({ connectionId }) => connectionId)).size !== 3 ||
        new Set(routineIds).size !== 3 ||
        quoteSources.some(({ connectionId }) => !selected.has(connectionId))
      )
        throw new IsolationError();
      // Routine writes can acquire their row before the chat. Refuse a contended row
      // instead of waiting with the chat and permit locks held.
      const routines = await tx.$queryRaw<Array<{ id: string; url: string }>>`
        SELECT id, watch->>'url' AS url FROM routines
        WHERE id = ANY(${routineIds}::text[]) AND "spaceId" = ${spaceId}
          AND "userId" = ${userId} AND "threadId" = ${validatedIntent.threadId}
          AND "botId" = ${validatedIntent.botId}
          AND ("memberUserId" IS NULL OR "memberUserId" = ${userId})
          AND active AND "nextRunAt" IS NOT NULL AND watch->>'kind' = 'http'
          AND NOT notify AND NOT "sendToMessagingApp"
        ORDER BY id FOR NO KEY UPDATE NOWAIT
      `;
      const [connected] = await tx.$queryRaw<Array<{ count: number }>>`
        SELECT count(*)::int AS count FROM connections
        WHERE id = ANY(${[...selected]}::text[]) AND "spaceId" = ${spaceId} AND status = 'connected'
      `;
      if (connected?.count !== 3) throw new IsolationError();
      const urls = new Map(routines.map(({ id, url }) => [id, url]));
      if (quoteSources.some(({ routineId, url }) => !url || urls.get(routineId) !== url))
        throw new IsolationError();
    }

    const [existing] = await tx.$queryRaw<
      Array<{
        id: string;
        creationHash: string;
        revision: bigint;
        phase: string;
        membershipId: string;
        threadId: string | null;
        botId: string | null;
      }>
    >`
      SELECT "id", "creationHash", "revision", "phase", "membershipId", "threadId", "botId"
      FROM "goals"
      WHERE "spaceId" = ${spaceId} AND "ownerId" = ${userId}
        AND "creationKey" = ${validatedIntent.commandId}
      FOR UPDATE
    `;
    if (existing) {
      // A goal made under another member instance or chat is no longer this caller's; it is
      // checked before the intent so a former member learns nothing of the recorded one.
      if (
        existing.membershipId !== membership.id ||
        existing.threadId !== validatedIntent.threadId ||
        existing.botId !== validatedIntent.botId
      )
        throw new IsolationError();
      if (existing.creationHash !== digest) throw new IdempotencyConflictError();
      assertActivationCap();
      return {
        id: existing.id,
        revision: existing.revision,
        phase: existing.phase,
        sources: await sourcesOf(tx, existing.id),
      };
    }

    assertActivationCap();
    if (draftPermitVersion !== undefined) {
      const { threadId, botId, sourceSelections, budgetSelection, policySelection } =
        validatedIntent;
      await tx.$queryRaw`
        SELECT 1 AS locked FROM lock_goal_draft_permit(${spaceId}, ${membership.id}, ${threadId}, ${botId})
      `;
      const permit = await loadDraftPermitIn(tx, { spaceId, threadId, botId }, membership.id);
      if (
        !permit ||
        permit.version !== draftPermitVersion ||
        permit.currency !== budgetSelection.currency ||
        BigInt(budgetSelection.capMicros) > permit.cap_micros ||
        policySelection.outbound !== undefined ||
        sourceSelections.some((ref) => !permit.sources.includes(ref))
      ) {
        throw new IsolationError();
      }
    }

    const { capMicros, currency } = validatedIntent.budgetSelection;
    const draftTrialBudget =
      (draftPermitVersion !== undefined || activationBudget !== undefined) && BigInt(capMicros) > 0n
        ? { draftTrialCapMicros: BigInt(capMicros), draftTrialCurrency: currency }
        : undefined;
    const goalId = randomUUID();
    const instructionRef = await protectGoalContent(
      { spaceId, ownerId: userId, encryption: scope.encryption },
      validatedIntent.instruction,
    );
    await tx.goal.create({
      data: {
        id: goalId,
        spaceId,
        ownerId: userId,
        membershipId: membership.id,
        botId: validatedIntent.botId,
        threadId: validatedIntent.threadId,
        creationKey: validatedIntent.commandId,
        creationHash: digest,
        instructionRef,
        policyRef: validatedIntent.policySelection.mode,
        ...draftTrialBudget,
        ...(quoteSources && { draftQuotePermitVersion: activationBudget?.permitVersion }),
      },
    });
    const sources = await bindSourceIn(
      tx,
      {
        goalId,
        memberId: membership.id,
        threadId: validatedIntent.threadId,
        botId: validatedIntent.botId,
      },
      quoteSources
        ? quoteSources.map(({ routineId, connectionId }) => ({
            ref: routineId,
            mode: "append",
            connection: connectionId,
          }))
        : validatedIntent.sourceSelections.map((ref) => ({ ref, mode: "append" })),
    );
    if (quoteSources)
      await tx.routine.updateMany({
        where: { id: { in: quoteSources.map(({ routineId }) => routineId) } },
        data: { quoteTrialOnly: true },
      });
    await tx.goalJournal.create({
      data: {
        goalId,
        commandKey: validatedIntent.commandId,
        revision: 1n,
        inputHash: digest,
        actorKind: underTenant ? "member" : "system",
        disposition: "idle",
      },
    });
    return { id: goalId, revision: 1n, phase: "idle", sources };
  });
}
