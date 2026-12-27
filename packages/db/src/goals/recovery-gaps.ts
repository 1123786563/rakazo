import { isDeepStrictEqual } from "node:util";
import type { GoalJob } from "@rakazo/adapter-kit";
import { goalJobKey } from "@rakazo/adapter-kit";
import { MessageBlock } from "@rakazo/contracts";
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

interface RecoveryHealthCounts {
  readonly missing: number;
  readonly unknown: number;
  readonly healthy: number;
  readonly waitingInput: number;
  readonly rejected: number;
}

export interface RecoveryGapReport {
  readonly count: number;
  readonly refs: readonly RecoveryGapRef[];
  readonly health?: RecoveryHealthCounts;
}

interface OpenAttempt {
  id: string;
  generation: string;
  endsAt: Date | null;
  batchId: string;
  runId: string;
  status: string;
  phase: string;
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

async function readHealth(
  tx: Prisma.TransactionClient,
  runs: OpenAttempt[],
  due: Set<string>,
  covered: Set<string>,
  at: Date,
  windowSeconds: number,
): Promise<RecoveryHealthCounts> {
  const active = runs.filter(
    (run) => run.createdAt <= at && (run.endsAt === null || run.endsAt > at),
  );
  const counts = { missing: 0, unknown: 0, healthy: 0, waitingInput: 0, rejected: 0 };
  if (!active.length) return counts;
  const runIds = active.map((run) => run.runId);
  const since = new Date(at.getTime() - windowSeconds * 1000);
  // Only a durable uncertain effect counts as unknown. A denied effect with an expiry result
  // is the unattended expiry writer, not a recorded refusal by the user.
  const facts = await tx.$queryRaw<Array<{ runId: string; unknown: boolean; rejected: boolean }>>`
    SELECT "runId", bool_or(status = 'uncertain') AS unknown,
           bool_or(status = 'denied' AND ("result" IS NULL OR "result" = 'null'::jsonb)
             AND "updatedAt" >= ${since}::timestamp
             AND "updatedAt" <= ${at}::timestamp) AS rejected
    FROM external_effects
    WHERE "runId" = ANY(${runIds}::text[])
    GROUP BY "runId"
  `;
  const byRun = new Map(facts.map((fact) => [fact.runId, fact]));
  const expected = new Map(
    active
      .filter(
        (run) =>
          run.status === "waiting_input" &&
          ["ready", "running", "waiting_input"].includes(run.phase),
      )
      .map((run) => [
        run.runId,
        goalJobKey({ stage: "attempt", workId: run.runId, generation: run.generation }),
      ]),
  );
  const protectedWaits = new Set<string>();
  if (expected.size) {
    const jobs = await tx.$queryRaw<
      Array<{
        runId: string;
        payload: unknown;
        effectId: string | null;
        id: string;
      }>
    >`
      SELECT r.id AS "runId", j.payload, a."effectId", m.id
      FROM unnest(${[...expected.keys()]}::text[],
                  ${[...expected.values()].map((job) => job.key)}::text[]) AS wanted(run_id, key)
      JOIN runs r ON r.id = wanted.run_id
      JOIN goal_batches b ON b."runId" = r.id AND b.state = 'open'
      JOIN goals g ON g.id = b."goalId" AND g.generation = b.generation
      JOIN goal_actions a ON a."goalId" = b."goalId" AND a."batchId" = b."batchId"
        AND a.state = 'pending' AND a."grantEpoch" = g."grantEpoch"
      JOIN goal_checkpoints c ON c."goalId" = b."goalId" AND c."batchId" = b."batchId"
        AND c.generation = b.generation AND c."stepKey" = 'wait:' || a."actionId"
        AND c.progress->>'artifactRef' = a."waitMessageId"
        AND c.progress->>'digest' IN (a."requestHash", 'ap1:' || a."requestHash")
      JOIN messages m ON m.id = a."waitMessageId" AND m."runId" = r.id AND m."threadId" = r."threadId"
      JOIN graphile_worker._private_jobs j ON j.key = wanted.key
      JOIN graphile_worker._private_tasks t ON t.id = j.task_id
      WHERE t.identifier = 'goal.recover' AND j.job_queue_id IS NULL AND isfinite(j.run_at)
        AND j.run_at = least(a."expiresAt",g."endsAt" AT TIME ZONE 'UTC') AND j.run_at > (${at}::timestamp AT TIME ZONE 'UTC')
        AND j.locked_at IS NULL AND j.attempts < j.max_attempts
        AND (a."effectId" IS NULL OR EXISTS (
          SELECT 1 FROM external_effects e
          WHERE e.id = a."effectId" AND e."runId" = r.id AND e.status = 'intended'
        ))
    `;
    // Use the message reader to decode cards whose content is encrypted at rest.
    const messages = jobs.length
      ? await tx.message.findMany({
          where: { id: { in: jobs.map((job) => job.id) } },
          select: { id: true, blocks: true },
        })
      : [];
    const blocksById = new Map(messages.map(({ id, blocks }) => [id, blocks]));
    for (const job of jobs) {
      if (
        !isDeepStrictEqual(unwrapJobPayload(job.payload).payload, expected.get(job.runId)?.payload)
      )
        continue;
      const blocks = blocksById.get(job.id);
      if (
        Array.isArray(blocks) &&
        blocks.some((block) => {
          const ask = MessageBlock.safeParse(block).data;
          return (
            ask?.kind === "ask" &&
            ask.status !== "answered" &&
            (ask.approvalEffectId ?? null) === job.effectId
          );
        })
      ) {
        protectedWaits.add(job.runId);
      }
    }
  }
  for (const run of active) {
    const fact = byRun.get(run.runId);
    if (fact?.unknown) counts.unknown += 1;
    else if (protectedWaits.has(run.runId)) counts.waitingInput += 1;
    else if (fact?.rejected) counts.rejected += 1;
    else if (due.has(run.runId)) {
      if (covered.has(run.runId)) counts.healthy += 1;
      else counts.missing += 1;
    } else if (
      (run.phase === "ready" || run.phase === "running") &&
      (run.status === "leased" || run.status === "running") &&
      /[^ ]/.test(run.leaseOwner ?? "") &&
      run.leaseFence > 0 &&
      run.leaseExpiresAt !== null &&
      run.leaseExpiresAt > at
    )
      counts.healthy += 1;
  }
  return counts;
}

/** Reports due attempts that lack both a valid lease and a usable backup. */
export function createRecoveryGapReader(
  prisma: PrismaClient,
): (asOf?: Date, limit?: number, healthWindowSeconds?: number) => Promise<RecoveryGapReport> {
  return async function findRecoveryGaps(asOf, limit = 50, healthWindowSeconds) {
    const context = currentDbContext();
    if (!context) throw new Error("findRecoveryGaps requires system context");
    if (context.kind !== "system")
      throw new ClientError("FORBIDDEN", "findRecoveryGaps requires system context");
    if (!Number.isInteger(limit) || limit < 1 || limit > 100)
      throw new ClientError("BAD_REQUEST", "Recovery gap limit must be an integer from 1 to 100");
    if (
      healthWindowSeconds !== undefined &&
      (!Number.isInteger(healthWindowSeconds) ||
        healthWindowSeconds < 1 ||
        healthWindowSeconds > 86_400)
    ) {
      throw new ClientError("BAD_REQUEST", "Recovery health window must be 1 to 86400 seconds");
    }
    const asOfMs = asOf === undefined ? undefined : asOf instanceof Date ? asOf.getTime() : NaN;
    if (Number.isNaN(asOfMs))
      throw new ClientError("BAD_REQUEST", "Recovery gap asOf must be a valid Date");
    const cutoff = asOfMs === undefined ? null : new Date(asOfMs).toISOString();

    return withTransactionRetry(() =>
      prisma.$transaction(
        async (tx) => {
          const placedRuns = Prisma.sql`
            SELECT g.id, g.generation::text AS generation, g."endsAt", b."batchId",
                   r.id AS "runId", r.status, r."createdAt", r."wakeAt", r."leaseOwner",
                   r."leaseFence", r."leaseExpiresAt", g.phase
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
          `;
          const attempts = Prisma.sql`g.phase IN ('ready', 'running') AND r.status IN ('queued', 'leased', 'running')`;
          const runs = await tx.$queryRaw<OpenAttempt[]>`
            ${placedRuns}
            WHERE ${attempts}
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
          const coveredRuns = new Set<string>();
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
              if (covered) {
                if (healthWindowSeconds !== undefined) coveredRuns.add(ref.runId);
                continue;
              }
              count += 1;
              if (refs.length < limit) refs.push(ref);
            }
          }
          if (healthWindowSeconds === undefined) return { count, refs };
          // These extra observations do not participate in the repair locks or the repair list.
          const nonAttempts = await tx.$queryRaw<OpenAttempt[]>`
            ${placedRuns}
            WHERE NOT (${attempts}) AND g.phase IN ('ready', 'running', 'waiting_input', 'review')
              AND (r.status = 'waiting_input' OR g.phase = 'review')
          `;
          const dueRuns = new Set(candidates.map(({ ref }) => ref.runId));
          const health = await readHealth(
            tx,
            [...runs, ...nonAttempts],
            dueRuns,
            coveredRuns,
            at,
            healthWindowSeconds,
          );
          return { count, refs, health };
        },
        { isolationLevel: Prisma.TransactionIsolationLevel.RepeatableRead, timeout: 20_000 },
      ),
    );
  };
}
