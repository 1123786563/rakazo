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
): Promise<GoalView> {
  const { spaceId, userId } = scope;
  const digest = createHash("sha256").update(canonicalGoalIntent(validatedIntent)).digest("hex");
  const underTenant = currentDbContext()?.kind === "tenant";

  await lockSpaceForContentCreation(tx, { spaceId, userId });
  const [membership] = await tx.$queryRaw<Array<{ id: string }>>`
    SELECT "id" FROM "space_members" WHERE "spaceId" = ${spaceId} AND "userId" = ${userId}
    FOR UPDATE
  `;
  if (!membership) throw new IsolationError();
  const [chat] = await tx.$queryRaw<Array<{ id: string }>>`
    SELECT "id" FROM "threads"
    WHERE "id" = ${validatedIntent.threadId} AND "spaceId" = ${spaceId}
      AND "memberUserId" = ${userId} AND "memberBotId" = ${validatedIntent.botId}
    FOR UPDATE
  `;
  if (!chat) throw new IsolationError();

  // The request role may read a goal but not change it. The write runs as the system, on the
  // caller's own connection and transaction, after the checks above.
  const write = <T>(fn: () => Promise<T>) =>
    underTenant ? runAsSystemInTransaction(tx, "create a goal", fn) : fn();
  return write(async () => {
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
      return {
        id: existing.id,
        revision: existing.revision,
        phase: existing.phase,
        sources: await sourcesOf(tx, existing.id),
      };
    }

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
      validatedIntent.sourceSelections.map((ref) => ({ ref, mode: "append" })),
    );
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
