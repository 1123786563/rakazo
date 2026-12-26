import { isDeepStrictEqual } from "node:util";
import { GOAL_DELIVERY_PROTECTION, goalJobKey } from "@rakazo/adapter-kit";
import type { MessageBlock } from "@rakazo/contracts";
import { unwrapJobPayload, wrapJobPayload } from "@rakazo/logging";
import type { Prisma } from "../database/client.js";
import { runAsSystemInTransaction, runAsTenant } from "../database/row-security.js";
import { IsolationError } from "../database/scope.js";
import { abortBatchIn } from "./abort-batch.js";
import { hasOnlyDeliveryInput } from "./approval-check.js";
import type { StepReceipt } from "./checkpoint.js";
import {
  CheckpointConflictError,
  InvalidCheckpointError,
  InvalidReceiptError,
  lockBatchLeaseIn,
  lockGoalAttemptIn,
  StaleCheckpointError,
} from "./checkpoint.js";
import { lockGoalForWork } from "./open-batch.js";
import type { ActionRef, DeliveryAudience, DeliveryRow } from "./outbox.js";
import { ResultNotReadyError, stageDeliveryIn } from "./outbox.js";
import { unchangedQuoteIn } from "./quote-snapshot-entry.js";

/** The batch whose Run ends, and the worker that still holds the Run's lease at this fence. */
export interface FinishFence {
  readonly goalId: string;
  readonly batchId: string;
  readonly runId: string;
  readonly holder: string;
  readonly leaseFence: number;
}

/** The batch a finish closed, its checkpoint and result versions, and the events it confirmed. */
export interface ClosedBatch {
  readonly goalId: string;
  readonly batchId: string;
  readonly runId: string;
  readonly state: "closed";
  readonly checkpointVersion: bigint;
  /** Arrival numbers (goal_inbox.seq) of the events this batch confirmed, ascending. */
  readonly applied: readonly bigint[];
  /** The current published version. An unchanged read preserves it. */
  readonly resultVersion: bigint;
  /** Already authorized and staged while the batch was open, before the handoff. */
  readonly deliveries?: readonly DeliveryRow[];
}

/** What a finishing run brings to the thread finalize: its step evidence and an in-transaction follow-up. */
export interface GoalCompletion {
  /** The goal step's evidence. A single private output file may also supply its receipt. */
  readonly goalReceipt?: StepReceipt;
  readonly unchangedQuote?: {
    keys: Parameters<typeof unchangedQuoteIn>[0];
    seq: bigint;
    grantEpoch: bigint;
  };
  /** A requested delivery needs its approval checked before the batch is closed. */
  readonly goalDelivery?: { readonly audience: DeliveryAudience; readonly action?: ActionRef };
  /**
   * Called inside the finalize transaction after the batch closed and its result was saved,
   * before commit. Throwing rolls the whole finalize back.
   */
  readonly onGoalClosedIn?: (tx: Prisma.TransactionClient, closed: ClosedBatch) => Promise<void>;
}

/** The run fields the goal batch needs before writing its terminal result. */
interface GoalRunFinish extends GoalCompletion {
  readonly runId: string;
  readonly leaseOwner: string;
  readonly leaseFence: number;
  readonly outcome: "completed" | "failed";
  readonly goalSetupFailed?: true;
  readonly attemptId: string;
  readonly blocks?: readonly MessageBlock[];
  readonly explicitSilence?: boolean;
}

function resultAttachment(input: GoalRunFinish) {
  if (input.outcome !== "completed" || input.explicitSilence) return;
  const files = input.blocks?.filter((block) => block.kind === "file" || block.kind === "image");
  if (files?.length === 1) return files[0]?.artifactId;
}

// A token is 1..N characters, none of them whitespace or a control character.
const TOKEN_256 = /^[^\s\p{Cc}]{1,256}$/u;
const TOKEN_512 = /^[^\s\p{Cc}]{1,512}$/u;
const TOKEN_128 = /^[^\s\p{Cc}]{1,128}$/u;

const RECEIPT_KEYS = ["stepKey", "artifactRef", "digest"] as const;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isToken(value: unknown, pattern: RegExp): value is string {
  return typeof value === "string" && pattern.test(value);
}

function isValidFence(value: unknown): value is FinishFence {
  return (
    isRecord(value) &&
    isToken(value.goalId, TOKEN_256) &&
    isToken(value.batchId, TOKEN_256) &&
    isToken(value.runId, TOKEN_256) &&
    isToken(value.holder, TOKEN_256) &&
    typeof value.leaseFence === "number" &&
    Number.isSafeInteger(value.leaseFence) &&
    value.leaseFence >= 1
  );
}

function validatedReceipt(value: unknown): StepReceipt {
  if (
    !isRecord(value) ||
    Reflect.ownKeys(value).length !== RECEIPT_KEYS.length ||
    !RECEIPT_KEYS.every((key) => Object.hasOwn(value, key))
  ) {
    throw new InvalidReceiptError();
  }

  // The caller may change the original receipt while we wait for row locks.
  const { stepKey, artifactRef, digest } = value;
  if (
    !isToken(stepKey, TOKEN_256) ||
    !isToken(artifactRef, TOKEN_512) ||
    !isToken(digest, TOKEN_128)
  ) {
    throw new InvalidReceiptError();
  }
  return { stepKey, artifactRef, digest };
}

function isJsonObject(value: Prisma.JsonValue): value is Prisma.JsonObject {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function sameProgress(progress: Prisma.JsonValue, receipt: StepReceipt): boolean {
  return (
    isJsonObject(progress) &&
    progress.artifactRef === receipt.artifactRef &&
    progress.digest === receipt.digest
  );
}

/**
 * Closes one batch and records its result by reference, inside the caller's transaction: the
 * receipt is saved as the goal's next checkpoint, or the saved one is reused when the same step
 * came again with the same content; exactly the events the batch attached are confirmed, and the
 * batch is closed with the goal back to idle and its result version incremented once. The goal
 * must be claimed (running); otherwise nothing is written and the batch stays open. The
 * run, its task and the completion event stay the caller's to end, and a rollback leaves none of
 * this behind. Like `checkpointIn`, the caller runs in the system context.
 */
export async function finalizeRun(
  tx: Prisma.TransactionClient,
  fence: FinishFence,
  receipt: StepReceipt,
): Promise<ClosedBatch> {
  return closeBatch(tx, fence, receipt);
}

async function closeBatch(
  tx: Prisma.TransactionClient,
  fence: FinishFence,
  receipt: StepReceipt | undefined,
  artifactId?: string,
  delivery?: GoalCompletion["goalDelivery"],
): Promise<ClosedBatch> {
  if (!isValidFence(fence)) throw new InvalidCheckpointError();
  let snapshot = receipt === undefined && artifactId ? undefined : validatedReceipt(receipt);
  const { goalId, batchId, runId, holder, leaseFence } = fence;

  const { goal } = await lockBatchLeaseIn(tx, { goalId, batchId, holder }, leaseFence, runId);

  const resultVersion = goal.resultVersion + 1n;
  let recipient: string | undefined;
  if (artifactId) {
    const [file] = await tx.$queryRaw<Array<{ hash: string; ownerId: string }>>`
      SELECT f.hash, g."ownerId"
      FROM artifacts f JOIN runs r ON r.id = f."runId"
      JOIN goals g ON g.id = ${goalId} AND g."spaceId" = r."spaceId" AND g."botId" = r."botId"
        AND g."threadId" = r."threadId" AND g."ownerId" = r."userId"
      WHERE f.id = ${artifactId} AND r.id = ${runId} AND r.trigger = 'goal'
        AND f."spaceId" = g."spaceId" AND f."botId" = g."botId" AND f."groupId" IS NULL
        AND f."userId" = g."ownerId" AND f."memberUserId" = g."ownerId"
      FOR SHARE OF f
    `;
    if (!file) throw new ResultNotReadyError();
    const sealed = validatedReceipt({
      stepKey: `result@${resultVersion}`,
      artifactRef: artifactId,
      digest: file.hash,
    });
    if (
      snapshot &&
      (snapshot.stepKey !== sealed.stepKey ||
        snapshot.artifactRef !== artifactId ||
        snapshot.digest !== file.hash)
    ) {
      throw new CheckpointConflictError();
    }
    snapshot = sealed;
    recipient = file.ownerId;
  }
  if (!snapshot) throw new InvalidReceiptError();
  if (delivery && snapshot.stepKey !== `result@${resultVersion}`) throw new ResultNotReadyError();
  const saved = await tx.goalCheckpoint.findUnique({
    where: { goalId_stepKey: { goalId, stepKey: snapshot.stepKey } },
    select: { version: true, progress: true, generation: true, batchId: true, schemaVersion: true },
  });
  if (
    saved &&
    (!sameProgress(saved.progress, snapshot) ||
      ((artifactId || delivery) &&
        (saved.generation !== goal.generation ||
          saved.batchId !== batchId ||
          saved.schemaVersion !== 1)))
  )
    throw new CheckpointConflictError();
  const version = saved ? saved.version : goal.checkpointVersion + 1n;
  const advanced = await tx.goal.updateMany({
    where: {
      id: goalId,
      checkpointVersion: goal.checkpointVersion,
      generation: goal.generation,
      phase: "running",
      resultVersion: goal.resultVersion,
    },
    data: {
      phase: "idle",
      resultVersion,
      ...(!saved ? { checkpointVersion: version } : {}),
      ...(recipient ? { revision: { increment: 1 } } : {}),
    },
  });
  if (advanced.count !== 1) throw new StaleCheckpointError();
  if (!saved) {
    await tx.goalCheckpoint.create({
      data: {
        goalId,
        version,
        generation: goal.generation,
        batchId,
        stepKey: snapshot.stepKey,
        progress: { artifactRef: snapshot.artifactRef, digest: snapshot.digest },
      },
    });
  }

  // Delivery authorization still needs the open batch. A refusal rolls back the seal as well.
  const deliveries = await stageResultIn(
    tx,
    fence,
    snapshot.artifactRef,
    String(resultVersion),
    recipient,
    delivery,
  );

  return confirmBatchIn(tx, fence, version, resultVersion, deliveries);
}

async function confirmBatchIn(
  tx: Prisma.TransactionClient,
  { goalId, batchId, runId }: FinishFence,
  version: bigint,
  resultVersion: bigint,
  deliveries: readonly DeliveryRow[] = [],
): Promise<ClosedBatch> {
  // Confirm exactly the events this batch attached; other rows of the inbox do not move.
  const confirmed = await tx.$queryRaw<Array<{ seq: bigint }>>`
    UPDATE "goal_inbox" SET "state" = 'applied'
    WHERE "goalId" = ${goalId} AND "batchId" = ${batchId} AND "state" = 'attached'
    RETURNING "seq"
  `;
  const applied = confirmed
    .map((row) => row.seq)
    .sort((left, right) => (left < right ? -1 : left > right ? 1 : 0));

  const closed = await tx.goalBatch.updateMany({
    where: { goalId, batchId, state: "open" },
    data: { state: "closed" },
  });
  if (closed.count !== 1) throw new StaleCheckpointError();

  return {
    goalId,
    batchId,
    runId,
    state: "closed",
    checkpointVersion: version,
    applied,
    resultVersion,
    ...(deliveries.length ? { deliveries } : {}),
  };
}

async function stageResultIn(
  tx: Prisma.TransactionClient,
  { goalId, batchId, runId }: FinishFence,
  artifactRef: string,
  version: string,
  recipient?: string,
  delivery?: GoalCompletion["goalDelivery"],
) {
  const result = { goalId, artifactRef, version };
  const rows = delivery
    ? await stageDeliveryIn(tx, result, delivery.audience, delivery.action)
    : [];
  if (!recipient) return rows;
  if (!rows.some((row) => row.channel === "inbox")) {
    rows.push(
      ...(await stageDeliveryIn(tx, result, { recipientKey: recipient, channels: ["inbox"] })),
    );
  }
  const binding = `${artifactRef}@${version}`;
  const approvals = await tx.$queryRaw<
    Array<{ actionId: string; recipientKey: string; request: unknown }>
  >`
    SELECT a."actionId", e.request->>'recipientKey' AS "recipientKey", e.request
    FROM goal_actions a JOIN external_effects e ON e.id=a."effectId"
    WHERE a."goalId"=${goalId} AND a."batchId"=${batchId} AND a.state='approved'
      AND e."runId"=${runId} AND e.kind='send' AND e.status='approved'
      AND e.request->'inputs'=jsonb_build_array(${binding}::text)
    ORDER BY a."actionId"
    FOR SHARE OF a,e
  `;
  const recipients = new Set(
    rows.filter((row) => row.channel === "external").map((row) => row.recipientKey),
  );
  for (const { actionId, recipientKey, request } of approvals) {
    if (recipients.has(recipientKey) || !hasOnlyDeliveryInput(request, binding)) continue;
    rows.push(
      ...(await stageDeliveryIn(
        tx,
        result,
        { recipientKey, channels: ["external"] },
        { actionId },
      )),
    );
    recipients.add(recipientKey);
  }
  return rows;
}

/**
 * Takes, before the finalize locks the thread, the locks a goal run's finish needs: the Space's
 * work lock, then the goal's member and chat. A final setup failure also retires its batch. Refuses if the goal may no longer work here
 * (its Space is paused or being deleted, or its anchor is gone).
 */
export async function lockGoalForRunEnd(
  tx: Prisma.TransactionClient,
  finish: GoalRunFinish,
): Promise<void> {
  if (
    finish.outcome === "failed"
      ? !finish.goalSetupFailed
      : !finish.goalReceipt && !finish.unchangedQuote && !resultAttachment(finish)
  )
    return;
  await runAsSystemInTransaction(tx, "lock a goal before finalizing its run", async () => {
    const [batch] = await tx.$queryRaw<Array<{ goalId: string }>>`
      SELECT "goalId" FROM "goal_batches" WHERE "runId" = ${finish.runId} AND state = 'open'
    `;
    if (batch && !(await lockGoalForWork(tx, batch.goalId))) throw new IsolationError();
  });
}

/** Called before the terminal run write. A changed batch must roll back if that
 * write loses its fence. A stale setup failure cannot end even the run. */
export async function finishGoalBatchAtRunEnd(
  tx: Prisma.TransactionClient,
  finish: GoalRunFinish,
  run:
    | { status: string; trigger: string | null; leaseFence: number; leaseOwner: string | null }
    | undefined,
): Promise<ClosedBatch | "aborted" | "lost" | null> {
  if (run?.trigger !== "goal" || run.status !== "running") return null;
  if (finish.outcome === "failed") {
    if (!finish.goalSetupFailed) return null;
    return runAsSystemInTransaction(tx, "retire a goal after setup fails", async () => {
      const { runId, leaseOwner, leaseFence } = finish;
      const attempt = await lockGoalAttemptIn(tx, runId, leaseOwner, leaseFence);
      if (!attempt) return "lost" as const;
      const { goalId, batchId } = attempt;
      await abortBatchIn(tx, { goalId, batchId, runId });
      await tx.goal.update({
        where: { id: goalId },
        data: { phase: "review", revision: { increment: 1n } },
      });
      return "aborted" as const;
    });
  }
  // A late automatic result follows normal run finalization: the fenced terminal write loses.
  if (
    !finish.goalReceipt &&
    (run.leaseFence !== finish.leaseFence || run.leaseOwner !== finish.leaseOwner)
  )
    return null;
  const { goalDelivery, onGoalClosedIn } = finish;
  const closed = await runAsSystemInTransaction(tx, "finish a goal batch at run end", async () => {
    const [batch] = await tx.$queryRaw<Array<{ goalId: string; batchId: string }>>`
      SELECT "goalId", "batchId" FROM "goal_batches"
      WHERE "runId" = ${finish.runId} AND state = 'open'
    `;
    if (!batch) throw new StaleCheckpointError();
    const artifactId = resultAttachment(finish);
    const fence = {
      ...batch,
      runId: finish.runId,
      holder: finish.leaseOwner,
      leaseFence: finish.leaseFence,
    };
    const unchanged = finish.unchangedQuote;
    if (unchanged) {
      if (finish.goalReceipt || goalDelivery || artifactId || finish.blocks?.length)
        throw new InvalidReceiptError();
      const { goal } = await lockBatchLeaseIn(tx, fence, fence.leaseFence, fence.runId);
      const identity = { userId: goal.ownerId, spaceId: goal.spaceId };
      const verified = await runAsTenant(identity, () =>
        unchangedQuoteIn(unchanged.keys, tx, {
          ...identity,
          ...batch,
          runId: fence.runId,
          attemptId: finish.attemptId,
          generation: goal.generation,
          grantEpoch: unchanged.grantEpoch,
          seq: unchanged.seq,
          workerId: fence.holder,
          fence: fence.leaseFence,
        }),
      );
      if (!verified) throw new InvalidReceiptError();
      const closed = await confirmBatchIn(tx, fence, goal.checkpointVersion, goal.resultVersion);
      if (closed.applied.length !== 1 || closed.applied[0] !== unchanged.seq)
        throw new StaleCheckpointError();
      await tx.goal.update({
        where: { id: batch.goalId },
        data: { phase: "idle", revision: { increment: 1n } },
      });
      return closed;
    }
    return closeBatch(tx, fence, finish.goalReceipt, artifactId, goalDelivery);
  });
  if (!closed) return null;
  const staged = closed.deliveries?.filter((row) => row.code === "staged");
  // Automatic attachments can finish outside a delivery handoff. Cover them in this
  // transaction; explicit sends still require their caller to schedule the handoff.
  if (!goalDelivery && staged?.length) {
    const { timeoutSeconds, marginSeconds } = GOAL_DELIVERY_PROTECTION;
    for (const { workId, generation } of staged) {
      const { key, payload } = goalJobKey({
        stage: "delivery",
        workId,
        generation: String(generation),
      });
      await tx.$executeRaw`
        SELECT graphile_worker.add_job('goal.recover', ${JSON.stringify(wrapJobPayload(payload))}::json,
          run_at => clock_timestamp()+make_interval(secs=>${timeoutSeconds + marginSeconds}::int),
          job_key => ${key})
      `;
    }
  }
  await onGoalClosedIn?.(tx, closed);
  if (staged?.length) await requireDeliveryBackups(tx, staged);
  return closed;
}

// A returning callback alone does not establish that the new deliveries can be recovered.
async function requireDeliveryBackups(tx: Prisma.TransactionClient, deliveries: DeliveryRow[]) {
  const expected = new Map(
    deliveries.map(({ workId, generation }) => {
      const job = goalJobKey({ stage: "delivery", workId, generation: generation.toString() });
      return [job.key, job.payload] as const;
    }),
  );
  const jobs = await tx.$queryRaw<Array<{ key: string; payload: unknown }>>`
    SELECT j.key, j.payload
    FROM graphile_worker._private_jobs j
    JOIN graphile_worker._private_tasks t ON t.id = j.task_id
    WHERE j.key = ANY(${[...expected.keys()]}::text[]) AND t.identifier = 'goal.recover'
      AND j.job_queue_id IS NULL AND j.locked_at IS NULL
      AND j.attempts < j.max_attempts AND isfinite(j.run_at)
    FOR SHARE OF j
  `;
  for (const job of jobs) {
    if (isDeepStrictEqual(unwrapJobPayload(job.payload).payload, expected.get(job.key))) {
      expected.delete(job.key);
    }
  }
  if (expected.size) throw new Error("Goal delivery requires a recovery job");
}
