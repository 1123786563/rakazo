import { createHash } from "node:crypto";
import { ClientError } from "@rakazo/core";
import type { Prisma } from "../database/client.js";
import { currentDbContext, runAsSystemInTransaction } from "../database/row-security.js";
import { IsolationError } from "../database/scope.js";
import { IdempotencyConflictError } from "./journal.js";
import type { GoalSession } from "./scope.js";
import { requireGoalScope } from "./scope.js";

/** Who marks a result read: the signed-in member, the Space they chose and the goal. */
export type ReadScope = GoalSession & { readonly goalId: string };

/** A result version that is not a whole number from 1 within a signed 64-bit integer. */
export class InvalidResultVersionError extends ClientError {
  constructor() {
    super("BAD_REQUEST", "A result version is a whole number from 1.", "invalid_result_version");
    this.name = "InvalidResultVersionError";
  }
}

/** A result version the goal has not published yet: a read never marks a newer result. */
export class FutureResultError extends ClientError {
  constructor() {
    super("CONFLICT", "The goal has not published that result version.", "future_result");
    this.name = "FutureResultError";
  }
}

const MAX_VERSION = 9223372036854775807n;
const RESULT_VERSION = /^[1-9][0-9]{0,18}$/;

function idOf(value: unknown, what: string): string {
  if (typeof value !== "string" || value === "") {
    throw new TypeError(`Marking a result read needs ${what}`);
  }
  return value;
}

function versionOf(value: unknown): bigint {
  if (typeof value !== "string" || !RESULT_VERSION.test(value)) {
    throw new InvalidResultVersionError();
  }
  const version = BigInt(value);
  if (version > MAX_VERSION) throw new InvalidResultVersionError();
  return version;
}

// The digest the read receipt's key is bound to: its goal and the result version it read.
function inputHashOf(goalId: string, version: bigint): string {
  return createHash("sha256")
    .update(JSON.stringify([goalId, "read", version.toString()]))
    .digest("hex");
}

type LockedGoal = {
  readonly ownerId: string;
  readonly spaceId: string;
  readonly membershipId: string;
  readonly threadId: string | null;
  readonly botId: string | null;
  readonly revision: bigint;
  readonly resultVersion: bigint;
  readonly readVersion: bigint | null;
};

type ReadCommandReceipt = {
  resultVersion: bigint;
  advanced: boolean;
  replayed: boolean;
  memberId: string;
};

/**
 * Marks a result of a goal read by its owner, in the caller's transaction, and returns the read
 * position as it stands after the call. The position only rises: a request at or below it
 * returns it unchanged and writes nothing. A request past the version the goal has published is
 * refused, and so is a request that is not a positive whole number.
 *
 * The Space, the member instance and the private chat the goal was created under are locked
 * and proved first, as every goal writer does, and the locked goal row has to name them again:
 * another member, another Space or a member who left and rejoined gets the same not-found
 * refusal as a goal that does not exist. The advance and its receipt in the goal's journal are
 * written together, so a caller that rolls back leaves neither, and the read changes nothing
 * else of the goal: its updatedAt, revision, phase, generation, checkpoints and published results, its
 * approvals and its deliveries all stay as they were. An occupied padded receipt key is an
 * idempotency conflict.
 */
export function markResultReadIn(
  tx: Prisma.TransactionClient,
  scope: ReadScope,
  resultVersion: string,
): Promise<bigint>;
/**
 * Returns the first read position and whether the command advanced it.
 * Use replayed to distinguish a stored receipt from a write in this transaction.
 */
export function markResultReadIn(
  tx: Prisma.TransactionClient,
  scope: ReadScope,
  resultVersion: string,
  commandId: string,
): Promise<ReadCommandReceipt>;
export async function markResultReadIn(
  tx: Prisma.TransactionClient,
  scope: ReadScope,
  resultVersion: string,
  commandId?: string,
): Promise<bigint | ReadCommandReceipt> {
  const goalId = idOf(scope.goalId, "a goal");
  const userId = idOf(scope.userId, "a member");
  const spaceId = idOf(scope.spaceId, "a Space");
  const requested = versionOf(resultVersion);

  const member = await requireGoalScope(tx, { userId, spaceId }, goalId);
  const underTenant = currentDbContext()?.kind === "tenant";
  // The request role may read a goal but not change it. The write runs as the system, on the
  // caller's own connection and transaction, after the scope check above.
  const write = <T>(fn: () => Promise<T>) =>
    underTenant ? runAsSystemInTransaction(tx, "mark a goal result read", fn) : fn();

  return write(async () => {
    const [goal] = await tx.$queryRaw<LockedGoal[]>`
      SELECT "ownerId", "spaceId", "membershipId", "threadId", "botId", "revision",
             "resultVersion", "readVersion"
      FROM "goals" WHERE "id" = ${goalId} FOR UPDATE
    `;
    if (!goal) throw new IsolationError();
    // Under the lock the goal still names the member instance, chat and bot proved above, and
    // is still the signed-in member's own in the Space they chose.
    if (
      goal.ownerId !== userId ||
      goal.spaceId !== spaceId ||
      goal.membershipId !== member.memberId ||
      goal.threadId !== member.threadId ||
      goal.botId !== member.botId
    ) {
      throw new IsolationError();
    }
    const revision = goal.revision;
    const current = goal.readVersion ?? 0n;
    const inputHash = inputHashOf(goalId, requested);
    const receiptKey =
      commandId === undefined ? undefined : `read-command:${idOf(commandId, "a command")}`;
    if (receiptKey !== undefined) {
      const prior = await tx.goalJournal.findUnique({
        where: { goalId_commandKey: { goalId, commandKey: receiptKey } },
        select: { inputHash: true, disposition: true, subjectRef: true, reason: true },
      });
      if (prior) {
        if (
          prior.inputHash !== inputHash ||
          prior.disposition !== "read-command" ||
          !prior.subjectRef?.startsWith("result:") ||
          (prior.reason !== "advanced" && prior.reason !== "unchanged")
        ) {
          throw new IdempotencyConflictError();
        }
        return {
          resultVersion: versionOf(prior.subjectRef.slice("result:".length)),
          advanced: prior.reason === "advanced",
          replayed: true,
          memberId: member.memberId,
        };
      }
    }
    if (requested > goal.resultVersion) throw new FutureResultError();

    async function receipt(resultVersion: bigint, advanced: boolean) {
      if (receiptKey === undefined) return resultVersion;
      await tx.goalJournal.create({
        data: {
          goalId,
          commandKey: receiptKey,
          revision,
          inputHash,
          actorKind: underTenant ? "member" : "system",
          disposition: "read-command",
          subjectRef: `result:${resultVersion}`,
          reason: advanced ? "advanced" : "unchanged",
        },
      });
      return { resultVersion, advanced, replayed: false, memberId: member.memberId };
    }
    if (requested <= current) return receipt(current, false);

    // Padding keeps (revision, commandKey) in version order across history cursors.
    // The read: prefix cannot occur in a contract command key.
    const commandKey = `read:${requested.toString().padStart(19, "0")}`;
    const recorded = await tx.goalJournal.findUnique({
      where: { goalId_commandKey: { goalId, commandKey } },
      select: { commandKey: true },
    });
    if (recorded !== null) throw new IdempotencyConflictError();

    // A raw update leaves `updatedAt` as it was, so a private read moves neither the list order
    // nor a list cursor a reader already holds.
    const advanced = await tx.$executeRaw`
      UPDATE "goals" SET "readVersion" = ${requested}
      WHERE "id" = ${goalId} AND "readVersion" IS NOT DISTINCT FROM ${goal.readVersion}
    `;
    if (advanced !== 1) throw new IsolationError();
    await tx.goalJournal.create({
      data: {
        goalId,
        commandKey,
        revision,
        inputHash,
        actorKind: underTenant ? "member" : "system",
        disposition: "read",
        subjectRef: `result:${requested.toString()}`,
      },
    });
    return receipt(requested, true);
  });
}
