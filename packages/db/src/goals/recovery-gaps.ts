import { isDeepStrictEqual } from "node:util";
import type { GoalJob } from "@rakazo/adapter-kit";
import { goalJobKey } from "@rakazo/adapter-kit";
import { ClientError } from "@rakazo/core";
import { unwrapJobPayload } from "@rakazo/logging";
import type { PrismaClient } from "../database/client.js";
import { Prisma } from "../database/client.js";
import { currentDbContext } from "../database/row-security.js";
import { withTransactionRetry } from "../database/transaction-retry.js";

export interface RecoveryGapRef {
  readonly goal: string;
  readonly stage: "attempt";
  readonly generation: string;
  readonly batchId: string;
  readonly runId: string;
  readonly dueAt: Date;
  readonly kind: "missing_backup";
}

export interface RecoveryGapReport {
  readonly count: number;
  readonly refs: readonly RecoveryGapRef[];
}

interface OpenAttempt {
  id: string;
  generation: string;
  endsAt: Date | null;
  batchId: string;
  runId: string;
  status: "queued" | "leased" | "running";
  createdAt: Date;
  wakeAt: Date | null;
  leaseOwner: string | null;
  leaseFence: number;
  leaseExpiresAt: Date | null;
}

interface BackupRow {
  key: string;
  payload: unknown;
  locked: boolean;
  lockFresh: boolean | null;
  exhausted: boolean;
}

const BACKUP_PAGE_SIZE = 100;

function dueAtOf(run: OpenAttempt, at: Date): Date | null {
  if (run.createdAt > at || (run.endsAt !== null && run.endsAt <= at)) return null;
  // PostgreSQL btrim(owner) removes ASCII spaces by default.
  const leaseExpiry =
    /[^ ]/.test(run.leaseOwner ?? "") && run.leaseFence > 0 ? run.leaseExpiresAt : null;
  const dueAt =
    run.status === "queued" ? (run.wakeAt ?? run.createdAt) : (leaseExpiry ?? run.createdAt);
  return dueAt <= at ? dueAt : null;
}

function backupOf(ref: RecoveryGapRef): GoalJob | undefined {
  try {
    return goalJobKey({ stage: ref.stage, workId: ref.runId, generation: ref.generation });
  } catch {
    return undefined;
  }
}

/** Reports due attempts that lack both a valid lease and a usable backup. */
export function createRecoveryGapReader(
  prisma: PrismaClient,
): (asOf?: Date, limit?: number) => Promise<RecoveryGapReport> {
  return async function findRecoveryGaps(asOf, limit = 50) {
    const context = currentDbContext();
    if (!context) throw new Error("findRecoveryGaps requires system context");
    if (context.kind !== "system")
      throw new ClientError("FORBIDDEN", "findRecoveryGaps requires system context");
    if (!Number.isInteger(limit) || limit < 1 || limit > 100)
      throw new ClientError("BAD_REQUEST", "Recovery gap limit must be an integer from 1 to 100");
    const asOfMs = asOf === undefined ? undefined : asOf instanceof Date ? asOf.getTime() : NaN;
    if (Number.isNaN(asOfMs))
      throw new ClientError("BAD_REQUEST", "Recovery gap asOf must be a valid Date");
    const cutoff = asOfMs === undefined ? null : new Date(asOfMs).toISOString();

    return withTransactionRetry(() =>
      prisma.$transaction(
        async (tx) => {
          const runs = await tx.$queryRaw<OpenAttempt[]>`
            SELECT g.id, g.generation::text AS generation, g."endsAt", b."batchId",
                   r.id AS "runId", r.status, r."createdAt", r."wakeAt", r."leaseOwner",
                   r."leaseFence", r."leaseExpiresAt"
            FROM goals g
            JOIN spaces s ON s.id = g."spaceId" AND s."pausedAt" IS NULL AND s."deletingAt" IS NULL
            JOIN space_members m ON m.id = g."membershipId" AND m."spaceId" = g."spaceId"
              AND m."userId" = g."ownerId"
            JOIN threads t ON t.id = g."threadId" AND t."spaceId" = g."spaceId"
              AND t."memberUserId" = g."ownerId" AND t."memberBotId" = g."botId"
            JOIN goal_batches b ON b."goalId" = g.id AND b.state = 'open'
              AND b.generation = g.generation
            JOIN runs r ON r.id = b."runId" AND r.trigger = 'goal' AND r."spaceId" = g."spaceId"
              AND r."threadId" = g."threadId" AND r."botId" = g."botId" AND r."userId" = g."ownerId"
            WHERE g.phase IN ('ready', 'running') AND r.status IN ('queued', 'leased', 'running')
            ORDER BY g.id
            FOR SHARE OF g, b, r
          `;
          const [clock] = await tx.$queryRaw<{ t: Date }[]>`
            SELECT (least(clock_timestamp(), ${cutoff}::timestamptz) AT TIME ZONE 'UTC') AS t
          `;
          const at = clock!.t;
          const candidates = runs.flatMap((run) => {
            const dueAt = dueAtOf(run, at);
            if (!dueAt) return [];
            const ref: RecoveryGapRef = {
              goal: run.id,
              stage: "attempt",
              generation: run.generation,
              batchId: run.batchId,
              runId: run.runId,
              dueAt,
              kind: "missing_backup",
            };
            return [{ ref, status: run.status, expected: backupOf(ref) }];
          });
          candidates.sort(
            ({ ref: a }, { ref: b }) =>
              a.dueAt.getTime() - b.dueAt.getTime() ||
              (a.goal === b.goal ? 0 : a.goal < b.goal ? -1 : 1),
          );

          let count = 0;
          const refs: RecoveryGapRef[] = [];
          for (let start = 0; start < candidates.length; start += BACKUP_PAGE_SIZE) {
            const page = candidates.slice(start, start + BACKUP_PAGE_SIZE);
            const keys = page.flatMap(({ expected }) => (expected ? [expected.key] : []));
            const jobs = keys.length
              ? await tx.$queryRaw<BackupRow[]>`
                  SELECT j.key, j.payload, (j.locked_at IS NOT NULL) AS locked,
                         (j.locked_at > (${at}::timestamp AT TIME ZONE 'UTC') - interval '5 minutes') AS "lockFresh",
                         (j.attempts >= j.max_attempts) AS exhausted
                  FROM graphile_worker._private_jobs j
                  JOIN graphile_worker._private_tasks t ON t.id = j.task_id
                  WHERE t.identifier = 'goal.recover' AND j.job_queue_id IS NULL
                    AND isfinite(j.run_at) AND j.key IN (${Prisma.join(keys)})
                `
              : [];
            const byKey = new Map(jobs.map((job) => [job.key, job]));
            for (const { ref, status, expected } of page) {
              const job = expected && byKey.get(expected.key);
              const covered =
                job &&
                expected &&
                isDeepStrictEqual(unwrapJobPayload(job.payload).payload, expected.payload) &&
                (job.locked ? status === "queued" && job.lockFresh : !job.exhausted);
              if (covered) continue;
              count += 1;
              if (refs.length < limit) refs.push(ref);
            }
          }
          return { count, refs };
        },
        { isolationLevel: Prisma.TransactionIsolationLevel.RepeatableRead, timeout: 20_000 },
      ),
    );
  };
}
