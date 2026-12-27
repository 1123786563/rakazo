import { createHash } from "node:crypto";
import type { JobPublisher, JobTransaction } from "@rakazo/adapter-kit";
import { goalJobKey } from "@rakazo/adapter-kit";
import { ClientError } from "@rakazo/core";
import type { Prisma, PrismaClient, SourceMode } from "@rakazo/db";
import {
  accountDeactivated,
  IsolationError,
  isForeignKeyViolation,
  isUniqueViolation,
  lockGoalForWork,
  withUtcDatesIn,
} from "@rakazo/db";
import { getLogger } from "@rakazo/logging";
import { createGoalBackups } from "./backup.js";
import { createPageAcceptor } from "./fanout.js";

/** One one-off follow-up source of a goal, named as `goal_timers` keys it. */
export type FollowUpTimer = { goalId: string; timerId: string; zone: string };

/** The timer a wake belongs to, as the runtime needs it to re-read the store. */
export type FollowUpTimerRef = Pick<FollowUpTimer, "goalId" | "timerId">;

/** An armed generation of a follow-up timer and the instant it is due. */
export type FollowUpWake = {
  goalId: string;
  timerId: string;
  /** The decimal generation the timer is armed at ("3"). */
  version: string;
  scheduledFor: Date;
};

/** The armed row was not at the expected generation, or no timer could be created. */
export class FollowUpTimerConflictError extends ClientError {
  constructor(message: string) {
    super("CONFLICT", message);
    this.name = "FollowUpTimerConflictError";
  }
}

/** How long after a follow-up's due time the durable backup runs if the local alarm is lost. */
export const FOLLOW_UP_BACKUP_MARGIN_SECONDS = 30;

/** A setTimeout past this many milliseconds fires at once, so an alarm waits at most this long. */
export const MAX_ALARM_DELAY_MS = 2_147_483_647;

const FOLLOW_UP_VERSION = /^(0|[1-9][0-9]{0,18})$/;
const MAX_FOLLOW_UP_VERSION = 9223372036854775807n;
const ONE_OFF_SOURCE_REQUIRED = "A follow-up timer needs a one-off source of its goal";

type TimerTransaction = Prisma.TransactionClient & JobTransaction;

function timerOf(timer: unknown): FollowUpTimer {
  if (typeof timer !== "object" || timer === null || Array.isArray(timer)) {
    throw new TypeError("A follow-up timer is an object with goalId, timerId and zone");
  }
  const { goalId, timerId, zone } = timer as Record<string, unknown>;
  for (const [label, value] of [
    ["goalId", goalId],
    ["timerId", timerId],
    ["zone", zone],
  ] as const) {
    if (typeof value !== "string" || value.length === 0) {
      throw new TypeError(`A follow-up timer's ${label} is a non-empty string`);
    }
  }
  return { goalId: goalId as string, timerId: timerId as string, zone: zone as string };
}

function nextVersionOf(expectedVersion: unknown): bigint {
  if (typeof expectedVersion !== "string" || !FOLLOW_UP_VERSION.test(expectedVersion)) {
    throw new TypeError("A follow-up timer's expected version is a decimal generation");
  }
  const next = BigInt(expectedVersion) + 1n;
  if (next > MAX_FOLLOW_UP_VERSION) {
    throw new TypeError("A follow-up timer's next version fits in a signed 64-bit integer");
  }
  return next;
}

function instantOf(value: unknown, label: string): Date {
  if (!(value instanceof Date) || Number.isNaN(value.getTime())) {
    throw new TypeError(`${label} is a valid Date`);
  }
  return new Date(value.getTime());
}

/** The database refused the insert: the row exists, or its source is missing or holds a routine. */
function timerRefusalOf(error: unknown): FollowUpTimerConflictError | undefined {
  if (isUniqueViolation(error)) {
    return new FollowUpTimerConflictError("A follow-up timer already exists for this source");
  }
  if (isForeignKeyViolation(error)) {
    return new FollowUpTimerConflictError(ONE_OFF_SOURCE_REQUIRED);
  }
  return undefined;
}

/**
 * Follow-up timer writes bound once to `jobs` and a clock. `armFollowUpIn` writes the armed row
 * and its generation's backup inside the caller's transaction; the caller registers the returned
 * wake with `FollowUpWakes` only after that transaction commits.
 */
export function createGoalTimers(
  jobs: Pick<JobPublisher, "enqueueIn" | "cancelIn">,
  now: () => Date = () => new Date(),
) {
  const backups = createGoalBackups(jobs, now);
  return {
    /**
     * Creates the timer at generation 1 when `expectedVersion` is `"0"`, or reschedules the armed
     * row from `expectedVersion` to its next generation. Replaces that generation's backup with
     * the next one due at `dueAt` plus the margin, and never touches the process-local alarm.
     */
    async armFollowUpIn(
      tx: TimerTransaction,
      input: FollowUpTimer,
      expectedVersion: string,
      dueAt: Date,
    ): Promise<FollowUpWake> {
      const timer = timerOf(input);
      const next = nextVersionOf(expectedVersion);
      const dueInstant = instantOf(dueAt, "dueAt");
      const workId = `${timer.goalId}/${timer.timerId}`;
      const generation = next.toString();
      // Checks the work id and generation the backup will be keyed by before any row is written.
      goalJobKey({ stage: "timer", workId, generation });
      const timeoutSeconds = (dueInstant.getTime() - instantOf(now(), "now").getTime()) / 1000;

      // A shared lock on the goal waits for a control change or a rebind in flight, which write
      // the goal, and lets a source insert through: its key share on the goal changes no authority.
      const [goal] = await tx.$queryRaw<Array<{ grantEpoch: bigint }>>`
        SELECT "grantEpoch" FROM "goals" WHERE "id" = ${timer.goalId} FOR SHARE`;
      // Hold the source through the timer write so its binding cannot change under the trigger.
      const [source] = await tx.$queryRaw<
        Array<{ epoch: bigint; bindingRef: string; routineId: string | null }>
      >`
        SELECT "epoch", "bindingRef", "routineId" FROM "goal_sources"
        WHERE "goalId" = ${timer.goalId} AND "sourceId" = ${timer.timerId}
        FOR SHARE`;
      // A source holding a routine is refused before anything is written. A source or goal the
      // caller cannot see is left to the write's own foreign key or row policy, as before.
      if (source?.routineId != null) {
        throw new FollowUpTimerConflictError(ONE_OFF_SOURCE_REQUIRED);
      }
      const authority =
        goal && source
          ? {
              sourceEpoch: source.epoch,
              grantEpoch: goal.grantEpoch,
              bindingRef: source.bindingRef,
              snapshotVersion: next,
            }
          : {};

      if (expectedVersion === "0") {
        try {
          await withUtcDatesIn(tx, () =>
            tx.goalTimer.create({
              data: {
                goalId: timer.goalId,
                timerId: timer.timerId,
                version: next,
                dueAt: dueInstant,
                zone: timer.zone,
                state: "armed",
                ...authority,
              },
            }),
          );
        } catch (error) {
          const refusal = timerRefusalOf(error);
          if (refusal) throw refusal;
          throw error;
        }
      } else {
        const { count } = await withUtcDatesIn(tx, () =>
          tx.goalTimer.updateMany({
            where: {
              goalId: timer.goalId,
              timerId: timer.timerId,
              version: BigInt(expectedVersion),
              state: "armed",
            },
            data: { version: next, dueAt: dueInstant, zone: timer.zone, ...authority },
          }),
        );
        if (count !== 1) {
          throw new FollowUpTimerConflictError(
            "The follow-up timer is not armed at the expected generation",
          );
        }
        await backups.releaseIn(tx, "timer", workId, expectedVersion);
      }
      await backups.coverIn(
        tx,
        "timer",
        workId,
        generation,
        timeoutSeconds,
        FOLLOW_UP_BACKUP_MARGIN_SECONDS,
      );
      return {
        goalId: timer.goalId,
        timerId: timer.timerId,
        version: generation,
        scheduledFor: dueInstant,
      };
    },

    /**
     * Consumes one wake of an armed follow-up in the caller's transaction. The caller acts on
     * the result only after commit. A local alarm and a recovery job can race for the same row.
     */
    async fireIn(
      tx: TimerTransaction,
      { goalId, timerId }: FollowUpTimerRef,
      version: string,
      scheduledFor: Date,
    ): Promise<"early" | "stale" | "accepted"> {
      if (typeof goalId !== "string" || typeof timerId !== "string") {
        throw new TypeError("A follow-up wake names its goal and timer");
      }
      const workId = `${goalId}/${timerId}`;
      goalJobKey({ stage: "timer", workId, generation: version });
      const dueAt = instantOf(scheduledFor, "scheduledFor");

      // Take the work locks before the goal so the caller can also open a batch in this T1.
      const chat = await lockGoalForWork(tx, goalId).catch((error: unknown) => {
        if (error instanceof IsolationError) return null;
        throw error;
      });
      if (!chat) return "stale";
      const [goal] = await tx.$queryRaw<
        Array<{ endsAt: Date | null; ownerId: string; grantEpoch: bigint }>
      >`
        SELECT g."endsAt", g."ownerId", g."grantEpoch" FROM "goals" g
        JOIN "space_members" m ON m."id" = g."membershipId" AND m."userId" = g."ownerId"
          AND m."spaceId" = g."spaceId"
        JOIN "threads" t ON t."id" = g."threadId" AND t."spaceId" = g."spaceId"
          AND t."memberUserId" = g."ownerId" AND t."memberBotId" = g."botId"
        WHERE g."id" = ${goalId} AND t."id" = ${chat} AND g."phase" NOT IN ('paused', 'stopped')
        FOR UPDATE OF g`;
      if (!goal) return "stale";
      const [source] = await tx.$queryRaw<
        Array<{ epoch: bigint; bindingRef: string; mode: SourceMode; cursorVersion: bigint }>
      >`
        SELECT "epoch", "bindingRef", "mode", "cursorVersion" FROM "goal_sources"
        WHERE "goalId" = ${goalId} AND "sourceId" = ${timerId} AND "enabled"
          AND "routineId" IS NULL FOR UPDATE`;
      if (!source) return "stale";
      const [timer] = await tx.$queryRaw<
        Array<{
          state: string;
          version: bigint;
          dueAt: Date;
          sourceEpoch: bigint | null;
          grantEpoch: bigint | null;
          bindingRef: string | null;
          snapshotVersion: bigint | null;
        }>
      >`
        SELECT "state", "version", "dueAt" AT TIME ZONE 'UTC' AS "dueAt", "sourceEpoch", "grantEpoch", "bindingRef", "snapshotVersion" FROM "goal_timers"
        WHERE "goalId" = ${goalId} AND "timerId" = ${timerId} FOR UPDATE`;
      if (
        timer?.state !== "armed" ||
        timer.version !== BigInt(version) ||
        timer.dueAt.getTime() !== dueAt.getTime()
      ) {
        return "stale";
      }

      if (
        timer.snapshotVersion !== timer.version ||
        timer.sourceEpoch !== source.epoch ||
        timer.grantEpoch !== goal.grantEpoch ||
        timer.bindingRef !== source.bindingRef
      ) {
        return "stale";
      }

      if (await accountDeactivated(tx, goal.ownerId)) return "stale";
      // A transaction can start before the deadline and acquire the timer after it.
      const [reading] = await tx.$queryRaw<
        Array<{ stamp: Date }>
      >`SELECT clock_timestamp() AT TIME ZONE 'UTC' AS stamp`;
      const stamp = reading!.stamp;
      // A follow-up due at or past the deadline can no longer be accepted, so it is refused
      // here rather than re-armed.
      if (goal.endsAt && (stamp >= goal.endsAt || dueAt >= goal.endsAt)) return "stale";
      if (dueAt > stamp) {
        // The job waking us may itself be spent. Replace it at the original absolute instant.
        await createGoalBackups(jobs, () => dueAt).coverIn(
          tx,
          "timer",
          workId,
          version,
          0,
          FOLLOW_UP_BACKUP_MARGIN_SECONDS,
        );
        return "early";
      }

      const occurrence = `timer:${timerId}:${version}:${dueAt.toISOString()}`;
      const payloadHash = createHash("sha256").update(occurrence).digest("hex");
      // A legal job id can leave too little room for the timestamp in a 192-byte inbox key.
      const eventKey = occurrence.length <= 192 ? occurrence : `timer-sha256:${payloadHash}`;
      const acceptor = createPageAcceptor(
        jobs,
        { stage: "attempt", timeoutSeconds: 300, marginSeconds: FOLLOW_UP_BACKUP_MARGIN_SECONDS },
        () => stamp,
      );
      await acceptor.acceptPageIn(
        tx,
        {
          sourceId: timerId,
          events: [
            {
              eventKey,
              kind: "timer",
              receivedAt: stamp.toISOString(),
              payloadRef: null,
              payloadHash,
              // Reschedules consume timer versions, not stream positions.
              stream:
                source.mode === "append"
                  ? { mode: "append" }
                  : { mode: source.mode, sourceVersion: String(source.cursorVersion + 1n) },
            },
          ],
        },
        [{ goalId, sourceId: timerId, epoch: String(source.epoch) }],
      );
      await tx.goalTimer.update({
        where: { goalId_timerId: { goalId, timerId } },
        data: { state: "fired" },
      });
      await backups.releaseIn(tx, "timer", workId, version);
      return "accepted";
    },
  };
}

/**
 * The nearest armed timer as the database holds it, read after a commit, on start or on
 * reconnect. Ties on the due instant go by goal id, then timer id.
 */
export async function nearestFollowUpWake(
  reader: Pick<PrismaClient, "goalTimer">,
): Promise<FollowUpWake | undefined> {
  const row = await reader.goalTimer.findFirst({
    where: { state: "armed" },
    orderBy: [{ dueAt: "asc" }, { goalId: "asc" }, { timerId: "asc" }],
    select: { goalId: true, timerId: true, version: true, dueAt: true },
  });
  if (!row) return undefined;
  return {
    goalId: row.goalId,
    timerId: row.timerId,
    version: row.version.toString(),
    scheduledFor: row.dueAt,
  };
}

type TimerHandle = ReturnType<typeof setTimeout>;

function wakeKey(wake: FollowUpWake): string {
  return `${wake.goalId}\u0000${wake.timerId}`;
}

function sameWake(a: FollowUpWake, b: FollowUpWake): boolean {
  return (
    a.goalId === b.goalId &&
    a.timerId === b.timerId &&
    a.version === b.version &&
    a.scheduledFor.getTime() === b.scheduledFor.getTime()
  );
}

function precedes(a: FollowUpWake, b: FollowUpWake): boolean {
  const byTime = a.scheduledFor.getTime() - b.scheduledFor.getTime();
  if (byTime !== 0) return byTime < 0;
  if (a.goalId !== b.goalId) return a.goalId < b.goalId;
  return a.timerId < b.timerId;
}

/**
 * Process-local alarms for armed follow-up generations: keeps exactly one timer for the nearest
 * registered wake, arms the next nearest before `due` runs, calls `due` with the timer identity,
 * the generation and its original due instant, and never reads the database. An alarm that fires
 * early re-arms. Register after the transaction commits; a lost alarm is covered by the backup
 * job. A registration is ignored when it repeats the armed generation or carries an older one.
 */
export class FollowUpWakes {
  private readonly dueOf: (
    timer: FollowUpTimerRef,
    version: string,
    scheduledFor: Date,
  ) => void | Promise<void>;
  private readonly clock: () => Date;
  private readonly setTimer: (fire: () => void, milliseconds: number) => TimerHandle;
  private readonly clearTimer: (handle: TimerHandle) => void;
  private readonly wakes = new Map<string, FollowUpWake>();
  private pending: { token: number; wake: FollowUpWake; handle: TimerHandle } | undefined;
  private tokens = 0;

  constructor(options: {
    due: (timer: FollowUpTimerRef, version: string, scheduledFor: Date) => void | Promise<void>;
    now?: () => Date;
    setTimer?: (fire: () => void, milliseconds: number) => TimerHandle;
    clearTimer?: (handle: TimerHandle) => void;
  }) {
    this.dueOf = options.due;
    this.clock = options.now ?? (() => new Date());
    this.setTimer = options.setTimer ?? ((fire, milliseconds) => setTimeout(fire, milliseconds));
    this.clearTimer = options.clearTimer ?? ((handle) => clearTimeout(handle));
  }

  /**
   * Records this armed generation for its timer and keeps the one alarm set to the nearest
   * registered wake. A repeat of the armed generation, or a stale older one, is ignored.
   */
  register(wake: FollowUpWake): void {
    const stored: FollowUpWake = {
      goalId: wake.goalId,
      timerId: wake.timerId,
      version: wake.version,
      scheduledFor: new Date(wake.scheduledFor.getTime()),
    };
    const key = wakeKey(stored);
    const previous = this.wakes.get(key);
    // Repeating the armed generation changes nothing, and a stale read of an older one never
    // displaces it: only a strictly newer version moves the alarm.
    if (
      previous &&
      (sameWake(previous, stored) || BigInt(previous.version) > BigInt(stored.version))
    ) {
      return;
    }
    this.wakes.set(key, stored);
    this.schedule();
  }

  /** Clears the pending alarm and forgets registered wakes. */
  dispose(): void {
    const pending = this.pending;
    this.pending = undefined;
    this.wakes.clear();
    if (pending) this.clearTimer(pending.handle);
  }

  private nearest(): FollowUpWake | undefined {
    let nearest: FollowUpWake | undefined;
    for (const wake of this.wakes.values()) {
      if (!nearest || precedes(wake, nearest)) nearest = wake;
    }
    return nearest;
  }

  private schedule(): void {
    const nearest = this.nearest();
    if (nearest && this.pending && sameWake(this.pending.wake, nearest)) return;
    const previous = this.pending;
    this.pending = undefined;
    if (previous) this.clearTimer(previous.handle);
    if (!nearest) return;
    const token = ++this.tokens;
    const delay = Math.min(
      MAX_ALARM_DELAY_MS,
      Math.max(0, nearest.scheduledFor.getTime() - this.clock().getTime()),
    );
    const handle = this.setTimer(() => this.fire(token), delay);
    this.pending = { token, wake: nearest, handle };
  }

  private fire(token: number): void {
    const pending = this.pending;
    if (!pending || pending.token !== token) return;
    this.pending = undefined;
    const wake = pending.wake;
    // An early alarm (a clamped delay or a stepped-back clock) re-arms instead of consuming the
    // wake: only a wake at or past its instant reaches due.
    if (this.clock().getTime() < wake.scheduledFor.getTime()) {
      this.schedule();
      return;
    }
    const key = wakeKey(wake);
    if (this.wakes.get(key) === wake) this.wakes.delete(key);
    // The next nearest alarm is armed before due runs, so a slow due handler never delays it.
    this.schedule();
    const fields = { "goal.id": wake.goalId, "timer.id": wake.timerId };
    const failed = (error: unknown) => {
      getLogger().error("follow-up wake failed", error, fields);
    };
    let result: void | Promise<void>;
    try {
      result = this.dueOf(
        { goalId: wake.goalId, timerId: wake.timerId },
        wake.version,
        new Date(wake.scheduledFor.getTime()),
      );
    } catch (error) {
      failed(error);
      return;
    }
    if (result && typeof (result as Promise<void>).then === "function") {
      void Promise.resolve(result).catch(failed);
    }
  }
}
