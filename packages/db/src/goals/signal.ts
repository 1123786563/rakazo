import type { GoalSignal } from "@rakazo/contracts";
import type { Prisma, PrismaClient } from "../database/client.js";
import type { GoalSession } from "./scope.js";

/** One member instance in one Space. A person who leaves and returns is a new instance. */
export interface GoalMembership {
  spaceId: string;
  /** The member instance (`space_members.id`), never the account. */
  memberId: string;
}

// The channel and the envelope of a topic and its payload match `PostgresRealtimeFanout` in
// packages/adapters/src/notifications/realtime.ts and the SQL triggers in
// packages/db/prisma/migrations, so one listener receives every signal.
const CHANNEL = "rakazo_events";
type Envelope = { topic: string; payload: string };

// The marker `negotiateGoalSignal` hands a subscriber that asked for goals. It names no goal, so
// a reader only re-reads inside its own session's scope. It differs from the fanout's empty
// catch-up on reconnect, which says anything may have changed; this says one change happened.
const GOAL_CHANGE: GoalSignal = { type: "goals" };

/**
 * The topic that tells one member instance in one Space. No other member and no Space-wide
 * follower is on it, and an instance that left is never addressed again.
 */
export function goalChangesTopic(membership: GoalMembership): string {
  return `goal-changes:${membership.spaceId}:${membership.memberId}`;
}

/**
 * The member instance the session is now in its Space, which a subscription is built from.
 * The pair names one person in one Space and no one else, never an id a client sends.
 */
export async function currentGoalMembership(
  db: PrismaClient | Prisma.TransactionClient,
  session: GoalSession,
): Promise<GoalMembership | null> {
  const member = await db.spaceMember.findUnique({
    where: { spaceId_userId: { spaceId: session.spaceId, userId: session.userId } },
    select: { id: true },
  });
  if (!member) return null;
  return { spaceId: session.spaceId, memberId: member.id };
}

/**
 * Tells the member's own devices, and nobody else, to re-read their goals. Call it in the
 * transaction that changes them: PostgreSQL delivers a NOTIFY only when that transaction commits
 * and drops it on rollback, so the signal never outruns the change. The member row is read
 * without a lock; one that is gone tells nobody.
 */
export async function publishGoalChangeIn(
  tx: Prisma.TransactionClient,
  membership: GoalMembership,
): Promise<void> {
  const member = await tx.spaceMember.findFirst({
    where: { id: membership.memberId, spaceId: membership.spaceId },
    select: { id: true },
  });
  if (!member) return;

  const envelope: Envelope = {
    topic: goalChangesTopic(membership),
    payload: JSON.stringify(GOAL_CHANGE),
  };
  await tx.$executeRaw`SELECT pg_notify(${CHANNEL}, ${JSON.stringify(envelope)})`;
}
