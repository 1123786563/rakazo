import type { Prisma } from "../database/client.js";
import { IsolationError } from "../database/scope.js";
import { lockSpaceForContentCreation } from "../spaces/spaces.js";

/**
 * The signed-in person and the Space they chose. A goal is checked against this, never against
 * an owner id a request carries.
 */
export interface GoalSession {
  userId: string;
  spaceId: string;
}

/** What a goal is bound to, for the rest of the transaction that checked it. */
export interface GoalScope {
  goalId: string;
  /** The member instance the goal was created under. */
  memberId: string;
  /** The member's private chat the goal was started in. */
  threadId: string;
  botId: string;
}

/**
 * Locks and returns what a goal is bound to, as far as `session` may use it: the goal, the
 * member instance it was created under, the member's private chat and that chat's bot. A goal
 * that is not the session's own in every part is not found, like one that does not exist.
 *
 * Call it before the transaction's other work, never after a goal or run row is held. It takes
 * the Space, the member and the chat in the order writers take them, and reads each row after
 * its lock, so a member who leaves and rejoins while this waits is the new member instance they
 * are then, which the goal does not name.
 */
export async function requireGoalScope(
  tx: Prisma.TransactionClient,
  session: GoalSession,
  goalId: string,
): Promise<GoalScope> {
  await lockSpaceForContentCreation(tx, session);
  const [member] = await tx.$queryRaw<Array<{ id: string }>>`
    SELECT "id" FROM "space_members"
    WHERE "spaceId" = ${session.spaceId} AND "userId" = ${session.userId}
    FOR UPDATE
  `;
  if (!member) throw new IsolationError();

  const goal = await tx.goal.findFirst({
    where: {
      id: goalId,
      spaceId: session.spaceId,
      ownerId: session.userId,
      membershipId: member.id,
    },
    select: { id: true, threadId: true, botId: true },
  });
  if (!goal?.threadId || !goal.botId) throw new IsolationError();

  const [chat] = await tx.$queryRaw<Array<{ id: string }>>`
    SELECT "id" FROM "threads"
    WHERE "id" = ${goal.threadId}
      AND "spaceId" = ${session.spaceId}
      AND "memberUserId" = ${session.userId}
      AND "memberBotId" = ${goal.botId}
    FOR UPDATE
  `;
  if (!chat) throw new IsolationError();

  return { goalId: goal.id, memberId: member.id, threadId: goal.threadId, botId: goal.botId };
}
