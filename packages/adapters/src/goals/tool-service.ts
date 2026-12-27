import type { JobPublisher } from "@rakazo/adapter-kit";
import type { Prisma, PrismaClient } from "@rakazo/db";
import { runAsSystem } from "@rakazo/db";
import type { ExecutorDeps } from "../runs/executor/executor-deps.js";
import { READ_ONLY_AGENT_TOOLS } from "../runs/tools/run-tool-selection.js";
import type { DispatchPolicy } from "./dispatch-permission.js";
import type { AuthorizeRecoveredTool, ClaimedToolAdapter } from "./tool-execution.js";
import type { GoalGroupApproval } from "./tool-proposal.js";
import type { OriginalAction, VerifiedToolReceipt } from "./tool-receipt.js";

/** A host that can both send and recover a tool must supply live policy for its own Space. */
export interface GoalToolService {
  readonly spaceId: string;
  /** Resolve the owner's current pre-approval scope from server facts only. */
  proposal?(identity: {
    goalId: string;
    runId: string;
    attemptId: string;
    fence: number;
    name: string;
  }): Promise<"read" | "ask" | GoalGroupApproval | null>;
  send: ClaimedToolAdapter["send"];
  /** Look up the original business key outside the recovery transaction. Never dispatch here. */
  lookup?(action: OriginalAction): Promise<VerifiedToolReceipt | undefined>;
  authorizeRecovered: AuthorizeRecoveredTool;
  readCurrentPolicy(
    tx: Prisma.TransactionClient,
    identity: { goalId: string; actionId: string; effectId: string },
  ): Promise<DispatchPolicy | null>;
}

type Approved = {
  goalId: string;
  batchId: string;
  actionId: string;
  effectId: string;
  effectKey: string;
  input: Prisma.InputJsonObject;
  requestHash: string;
  policyVersion: bigint;
  connectionVersion: bigint;
  expiresAt: Date;
  intentRef: string | null;
};

/** Model arguments identify a candidate only. The dispatch transaction rechecks the locked
 * action, attempt, exact request, current policy and effect before consuming the permit. */
export function createGoalToolResolver(
  prisma: PrismaClient,
  jobs: JobPublisher,
  service: GoalToolService,
): NonNullable<ExecutorDeps["resolveGoalTool"]> {
  const adapter: ClaimedToolAdapter = {
    jobs,
    transaction: (work) => prisma.$transaction(work),
    send: (request, signal) => service.send(request, signal),
  };
  return async ({ runId, attemptId, workerId, fence, name, args }) => {
    const matches = await runAsSystem(
      "resolve the approved tool of the active goal attempt",
      () => prisma.$queryRaw<Approved[]>`
      SELECT a."goalId",a."batchId",a."actionId",a."effectId",a."grantEpoch" AS "policyVersion",
             a."requestHash",a."connectionVersion",a."expiresAt" AT TIME ZONE 'UTC' AS "expiresAt",a."intentRef",
             e."idempotencyKey" AS "effectKey",e.request AS input
      FROM runs r
      JOIN attempts t ON t."runId"=r.id AND t.fence=r."leaseFence"
      JOIN goal_batches b ON b."runId"=r.id AND b.state='open'
      JOIN goals g ON g.id=b."goalId" AND g.generation=b.generation AND g."spaceId"=r."spaceId"
      JOIN goal_actions a ON a."goalId"=g.id AND a."batchId"=b."batchId" AND a."grantEpoch"=g."grantEpoch"
      JOIN external_effects e ON e.id=a."effectId" AND e."runId"=r.id AND e."spaceId"=g."spaceId"
      WHERE r.id=${runId} AND r."spaceId"=${service.spaceId} AND r."userId"=g."ownerId"
        AND r.trigger='goal' AND r.status='running' AND r."leaseOwner"=${workerId}
        AND r."leaseFence"=${fence} AND t.id=${attemptId} AND t.status='running'
        AND r."leaseExpiresAt" > (clock_timestamp() AT TIME ZONE 'UTC')
        AND g.phase IN ('ready','running')
        AND ((a.state='approved' AND e.status='approved') OR (a.state='confirmed' AND e.status='completed'))
        AND e.kind=${name} AND e.request->>'tool'=${name} AND e.request->'args'=${JSON.stringify(args)}::jsonb
      LIMIT 2
    `,
    );
    if (!matches.length && service.proposal) {
      const [active] = await runAsSystem(
        "verify the goal proposal's active attempt",
        () =>
          prisma.$queryRaw<{ goalId: string }[]>`
          SELECT g.id AS "goalId" FROM runs r
          JOIN attempts t ON t."runId"=r.id AND t.fence=r."leaseFence"
          JOIN goal_batches b ON b."runId"=r.id AND b.state='open'
          JOIN goals g ON g.id=b."goalId" AND b.generation=g.generation AND r."spaceId"=g."spaceId"
          WHERE r.id=${runId} AND t.id=${attemptId} AND t.status='running'
            AND r.trigger='goal' AND r."spaceId"=${service.spaceId} AND r."userId"=g."ownerId"
            AND r.status='running' AND r."leaseFence"=${fence} AND r."leaseOwner"=${workerId}
            AND r."leaseExpiresAt" > (clock_timestamp() AT TIME ZONE 'UTC')
            AND g.phase IN ('ready','running')
            AND (g."endsAt" IS NULL OR g."endsAt" > (clock_timestamp() AT TIME ZONE 'UTC'))
        `,
      );
      if (!active) return null;
      const grant = await service.proposal({
        goalId: active.goalId,
        runId,
        attemptId,
        fence,
        name,
      });
      if (!grant) return null;
      if (grant === "read")
        return READ_ONLY_AGENT_TOOLS.has(name)
          ? { scope: { allowed: [name], requiresApproval: [], disabled: [] } }
          : null;
      if (grant !== "ask" && (grant.goalId !== active.goalId || name !== "post_to_group"))
        return null;
      return {
        scope: { allowed: [], requiresApproval: [name], disabled: [] },
        ...(grant === "ask" ? {} : { groupApproval: grant }),
      };
    }
    if (matches.length !== 1) return null;
    const { effectId, effectKey, input, ...intent } = matches[0]!;
    return {
      scope: { allowed: [], requiresApproval: [name], disabled: [] },
      approved: {
        adapter,
        call: {
          effectId,
          intent,
          request: { effectKey, input },
          readCurrentPolicy: (tx) =>
            service.readCurrentPolicy(tx, {
              goalId: intent.goalId,
              actionId: intent.actionId,
              effectId,
            }),
        },
      },
    };
  };
}
