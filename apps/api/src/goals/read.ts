import { ClientError } from "@rakazo/core";
import type { GoalSession, PrismaClient } from "@rakazo/db";
import {
  contentEncryptionOf,
  IsolationError,
  runAsTenant,
  THREAD_LOCK_TRANSACTION_OPTIONS,
} from "@rakazo/db";
import { listGoals, readGoal, readGoalHistory } from "@rakazo/db/goal-queries";

/**
 * One goal as the signed-in reader may see it: a restricted snapshot, or word that a known
 * revision is current.
 */
type GoalRead = Awaited<ReturnType<typeof readGoal>>;
/** One page of the signed-in reader's visible goals. */
type GoalListPage = Awaited<ReturnType<typeof listGoals>>;
/** One page of a goal's history, as the signed-in reader may see it. */
type GoalHistoryPage = Awaited<ReturnType<typeof readGoalHistory>>;
/** Where a history page starts: the `nextCursor` an earlier page issued. */
type GoalHistoryCursor = NonNullable<GoalHistoryPage["nextCursor"]>;

/** What `get` accepts. Only these fields are read; no owner, Space or system identity. */
export interface GoalGetQuery {
  readonly goalId: string;
  /** The revision the reader holds, as decimal text. */
  readonly knownRevision?: string;
}
/** What `list` accepts. `after` is the `nextCursor` an earlier page issued. */
export interface GoalListQuery {
  /** The one filter the query port serves today. Anything else it refuses. */
  readonly filter?: "all";
  readonly after?: string | null;
  readonly limit: number;
}
/** What `history` accepts. `after` is the `nextCursor` an earlier page issued. */
export interface GoalHistoryQuery {
  readonly goalId: string;
  readonly after?: GoalHistoryCursor | null;
  readonly limit: number;
}

/** The three reads the handlers call. `goalReadPorts` is the real one. */
export interface GoalReadPorts {
  get(session: GoalSession, goalId: string, knownRevision: bigint | undefined): Promise<GoalRead>;
  list(
    session: GoalSession,
    filter: "all",
    after: string | null,
    limit: number,
  ): Promise<GoalListPage>;
  history(
    session: GoalSession,
    goalId: string,
    after: GoalHistoryCursor | null,
    limit: number,
  ): Promise<GoalHistoryPage>;
}

/**
 * `goals.get / goals.list / goals.history(session, query)`. The signed-in reader is the session:
 * identity comes from there, never from the query.
 */
export interface GoalReads {
  get(signedIn: GoalSession | null | undefined, query: GoalGetQuery): Promise<GoalRead>;
  list(signedIn: GoalSession | null | undefined, query: GoalListQuery): Promise<GoalListPage>;
  history(
    signedIn: GoalSession | null | undefined,
    query: GoalHistoryQuery,
  ): Promise<GoalHistoryPage>;
}

type GoalQueryTransaction = Parameters<typeof readGoal>[0];

const MAX_REVISION = 9223372036854775807n;
const REVISION_TEXT = /^[1-9][0-9]{0,18}$/;

/** The scope of the signed-in reader; a fresh object, so nothing else on the caller travels. */
function readerScope(signedIn: GoalSession | null | undefined): GoalSession {
  const present = (id: unknown) => typeof id === "string" && id !== "";
  if (
    signedIn === null ||
    signedIn === undefined ||
    !present(signedIn.userId) ||
    !present(signedIn.spaceId)
  ) {
    throw new ClientError("UNAUTHORIZED", "Sign in to read goals");
  }
  return { userId: signedIn.userId, spaceId: signedIn.spaceId };
}

function goalIdOf(goalId: unknown): string {
  if (typeof goalId !== "string" || goalId === "") {
    throw new ClientError("BAD_REQUEST", "A goal id is required");
  }
  // PostgreSQL cannot bind a NUL byte as text, so such an id would surface as an internal error.
  if (goalId.includes("\u0000")) {
    throw new ClientError("BAD_REQUEST", "That goal id is not valid");
  }
  return goalId;
}

function knownRevisionOf(text: unknown): bigint | undefined {
  if (text === undefined) return undefined;
  if (typeof text !== "string" || !REVISION_TEXT.test(text) || BigInt(text) > MAX_REVISION) {
    throw new ClientError("BAD_REQUEST", "Use a revision from 1 to 9223372036854775807");
  }
  return BigInt(text);
}

function historyCursorOf(after: unknown): GoalHistoryCursor | null {
  if (after === null || after === undefined) return null;
  const { revision, commandKey } = after as Partial<GoalHistoryCursor>;
  // Only a cursor this module issued fits: inside the stored revision range, with text a query
  // can bind.
  if (
    typeof revision !== "bigint" ||
    revision < 1n ||
    revision > MAX_REVISION ||
    typeof commandKey !== "string" ||
    commandKey === "" ||
    commandKey.includes("\u0000")
  ) {
    throw new ClientError(
      "BAD_REQUEST",
      "The cursor is not valid for this history.",
      "invalid_cursor",
    );
  }
  return { revision, commandKey };
}

/**
 * Answers an isolation refusal as not found, exactly like a goal that does not exist: a goal
 * that is not the reader's own, or a session with no member instance in the Space.
 */
async function asCallerError<T>(read: () => Promise<T>): Promise<T> {
  try {
    return await read();
  } catch (error) {
    if (error instanceof IsolationError) {
      throw new ClientError("NOT_FOUND", error.message || "Resource not found", "NOT_FOUND", {
        cause: error,
      });
    }
    throw error;
  }
}

/** The real reads: each one a short transaction under the signed-in reader's own tenant context. */
export function goalReadPorts(
  prisma: PrismaClient,
  approvalScope?: Parameters<typeof readGoal>[5],
): GoalReadPorts {
  const inTransaction = <T>(
    session: GoalSession,
    query: (tx: GoalQueryTransaction) => Promise<T>,
  ): Promise<T> =>
    runAsTenant(session, () =>
      prisma.$transaction((tx) => query(tx), THREAD_LOCK_TRANSACTION_OPTIONS),
    );

  return {
    get: (session, goalId, knownRevision) =>
      inTransaction(session, (tx) =>
        readGoal(tx, session, goalId, knownRevision, contentEncryptionOf(prisma), approvalScope),
      ),
    list: (session, filter, after, limit) =>
      inTransaction(session, (tx) =>
        listGoals(tx, session, filter, after, limit, contentEncryptionOf(prisma)),
      ),
    history: (session, goalId, after, limit) =>
      inTransaction(session, (tx) => readGoalHistory(tx, session, goalId, after, limit)),
  };
}

/** Binds the reads to the signed-in reader and turns refusals into errors the caller can act on. */
export function createGoalReads(ports: GoalReadPorts): GoalReads {
  return {
    async get(signedIn, query) {
      const session = readerScope(signedIn);
      const goalId = goalIdOf(query.goalId);
      const knownRevision = knownRevisionOf(query.knownRevision);
      return asCallerError(() => ports.get(session, goalId, knownRevision));
    },
    async list(signedIn, query) {
      const session = readerScope(signedIn);
      // A missing limit reaches the port too, which refuses it like any other bad one.
      return asCallerError(() =>
        ports.list(
          session,
          query.filter === undefined ? "all" : query.filter,
          query.after ?? null,
          query.limit,
        ),
      );
    },
    async history(signedIn, query) {
      const session = readerScope(signedIn);
      const goalId = goalIdOf(query.goalId);
      const after = historyCursorOf(query.after);
      return asCallerError(() => ports.history(session, goalId, after, query.limit));
    },
  };
}
