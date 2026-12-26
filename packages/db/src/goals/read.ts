import { Prisma } from "../database/client.js";
import { IsolationError } from "../database/scope.js";
import { ContentDecryptionError } from "../encryption/content-crypto.js";
import type { ContentEncryption, GoalDisplayTitleSpace } from "../encryption/content-encryption.js";
import { openGoalDisplayTitle } from "../encryption/content-encryption.js";
import type { GoalActivity } from "./activity.js";
import { readGoalActivity } from "./activity.js";
import type { SourceMode } from "./bind.js";
import type { GoalOverview, WithOverview } from "./overview.js";
import { goalOverviewColumns, overviewOf } from "./overview.js";
import type { GoalSession } from "./scope.js";
import { requireGoalScope } from "./scope.js";

/** A source of a goal as a reader may see it: no binding, routine or cursor reference. */
export interface GoalSourceView {
  readonly sourceId: string;
  readonly mode: SourceMode;
  readonly epoch: bigint;
  readonly enabled: boolean;
}

/** The whitelisted projection of one goal. */
export interface GoalSnapshot extends GoalActivity, GoalOverview {
  readonly id: string;
  readonly revision: bigint;
  readonly phase: string;
  readonly displayTitle: string | null;
  readonly sources: readonly GoalSourceView[];
}

/** Either the current snapshot, or word that the caller's known revision is still current. */
export type GoalRead =
  | { readonly unchanged: true; readonly revision: bigint }
  | { readonly unchanged: false; readonly snapshot: GoalSnapshot };

/**
 * Reads a goal as `session` may see it. The session's scope is proven again before a known
 * revision can match, so a revoked reader is refused rather than told nothing changed.
 */
export async function readGoal(
  tx: Prisma.TransactionClient,
  session: GoalSession,
  goalId: string,
  knownRevision?: bigint,
  encryption?: ContentEncryption,
): Promise<GoalRead> {
  const scope = await requireGoalScope(tx, session, goalId);

  type GoalRow = WithOverview<{
    id: string;
    revision: bigint;
    phase: string;
    generation: bigint;
    grantEpoch: bigint;
    resultVersion: bigint;
    spaceId: string;
    ownerId: string;
    displayTitleCiphertext: string | null;
    dynamic: boolean;
  }>;
  // Control revisions do not advance on every timer, budget, delivery or batch transition.
  // An inactive timer/window matters too: the reader may still have the old active one cached.
  const [goal] = await tx.$queryRaw<GoalRow[]>(Prisma.sql`
    SELECT g.id, g.revision, g.phase, g.generation, g."grantEpoch", g."resultVersion",
           g."spaceId", g."ownerId", g."displayTitleCiphertext", ${goalOverviewColumns},
           (g."resultVersion" > 0 OR g.phase = 'waiting_input'
            OR EXISTS (SELECT 1 FROM goal_batches WHERE "goalId" = g.id)
            OR EXISTS (SELECT 1 FROM goal_timers WHERE "goalId" = g.id)
            OR EXISTS (SELECT 1 FROM goal_budget_windows WHERE "goalId" = g.id)) AS dynamic
      FROM goals g
     WHERE g.id = ${goalId} AND g."spaceId" = ${session.spaceId} AND g."ownerId" = ${session.userId}
       AND g."membershipId" = ${scope.memberId} AND g."threadId" = ${scope.threadId}
       AND g."botId" = ${scope.botId}
  `);
  if (!goal) throw new IsolationError();

  if (knownRevision !== undefined && knownRevision === goal.revision && !goal.dynamic) {
    return { unchanged: true, revision: goal.revision };
  }

  let displayTitle: string | null = null;
  if (goal.displayTitleCiphertext !== null) {
    if (!encryption) {
      throw new ContentDecryptionError(
        "Goal display title cannot be opened without content encryption",
      );
    }
    const titleSpace: GoalDisplayTitleSpace = {
      goalId: goal.id,
      spaceId: goal.spaceId,
      ownerId: goal.ownerId,
      encryption,
    };
    displayTitle = await openGoalDisplayTitle(titleSpace, goal.displayTitleCiphertext);
  }

  const rows = await tx.goalSource.findMany({
    where: { goalId },
    select: { sourceId: true, mode: true, epoch: true, enabled: true },
  });
  const sources: GoalSourceView[] = rows
    .map((row) => ({
      sourceId: row.sourceId,
      mode: row.mode as SourceMode,
      epoch: row.epoch,
      enabled: row.enabled,
    }))
    .sort((a, b) => (a.sourceId < b.sourceId ? -1 : a.sourceId > b.sourceId ? 1 : 0));

  return {
    unchanged: false,
    snapshot: {
      id: goal.id,
      revision: goal.revision,
      phase: goal.phase,
      displayTitle,
      sources,
      ...overviewOf(goal),
      ...(await readGoalActivity(tx, scope, goal)),
    },
  };
}
