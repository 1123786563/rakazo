import { ClientError } from "@rakazo/core";
import { Prisma } from "../database/client.js";
import { IsolationError } from "../database/scope.js";
import { ContentDecryptionError } from "../encryption/content-crypto.js";
import type { ContentEncryption } from "../encryption/content-encryption.js";
import { openGoalDisplayTitle } from "../encryption/content-encryption.js";
import type { GoalOverview, WithOverview } from "./projections/overview.js";
import { goalOverviewColumns, overviewOf } from "./projections/overview.js";
import type { GoalSession } from "./scope.js";

/** The list's filters; "all" is the only one today. */
export type GoalListFilter = "all";

/** One goal row of a list page: the identity a client renders and echoes back as a revision. */
export interface GoalListItem extends GoalOverview {
  id: string;
  revision: bigint;
  phase: string;
  updatedAt: Date;
  displayTitle: string | null;
}

/** One page of the caller's visible goals in the session's Space. */
export interface GoalListPage {
  items: GoalListItem[];
  nextCursor: string | null;
}

/** A cursor that is malformed, or was issued for another member, Space or filter. */
export class InvalidCursorError extends ClientError {
  constructor(message: string) {
    super("BAD_REQUEST", message, "invalid_cursor");
  }
}

const CURSOR_VERSION = 1;
const MAX_LIMIT = 100;
// The exact text to_char yields for a stored instant (UTC, no time zone): fixed-width, so text
// order is time order and it does not depend on the session's time zone.
const INSTANT_KEY = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{6}Z$/;

type CursorPosition = { priority: number; instant: string; id: string };

type CursorPayload = {
  v: number;
  u: string;
  s: string;
  f: string;
  p: number;
  t: string;
  i: string;
};

type RankedRow = {
  id: string;
  revision: bigint;
  phase: string;
  updatedAt: Date;
  priority: number;
  ownerId: string;
  spaceId: string;
  displayTitleCiphertext: string | null;
  // updatedAt as that fixed-width UTC text, so the cursor and the sort compare the same value.
  instant: string;
};

const isCursorPayload = (value: unknown): value is CursorPayload => {
  if (typeof value !== "object" || value === null) return false;
  const c = value as Record<string, unknown>;
  return (
    c.v === CURSOR_VERSION &&
    typeof c.u === "string" &&
    typeof c.s === "string" &&
    typeof c.f === "string" &&
    typeof c.p === "number" &&
    Number.isInteger(c.p) &&
    c.p >= 0 &&
    c.p <= 3 &&
    typeof c.t === "string" &&
    INSTANT_KEY.test(c.t) &&
    typeof c.i === "string" &&
    c.i.length > 0
  );
};

const decodeCursor = (
  after: string,
  session: GoalSession,
  filter: GoalListFilter,
): CursorPosition => {
  let parsed: unknown;
  try {
    parsed = JSON.parse(Buffer.from(after, "base64url").toString("utf8"));
  } catch {
    throw new InvalidCursorError("The cursor is not valid for this list.");
  }
  if (!isCursorPayload(parsed)) {
    throw new InvalidCursorError("The cursor is not valid for this list.");
  }
  if (parsed.u !== session.userId || parsed.s !== session.spaceId || parsed.f !== filter) {
    throw new InvalidCursorError("The cursor was issued for another member, Space or filter.");
  }
  return { priority: parsed.p, instant: parsed.t, id: parsed.i };
};

const encodeCursor = (row: RankedRow, session: GoalSession, filter: GoalListFilter): string => {
  const payload: CursorPayload = {
    v: CURSOR_VERSION,
    u: session.userId,
    s: session.spaceId,
    f: filter,
    p: row.priority,
    t: row.instant,
    i: row.id,
  };
  return Buffer.from(JSON.stringify(payload), "utf8").toString("base64url");
};

/**
 * Lists the goals the session's member can see in its Space: pending goals first, then those
 * needing review, then running ones, then the rest; newest update first, ties by id.
 *
 * The page is stable for static data: the cursor carries the last row's full sort position and
 * is bound to the member, Space and filter, so a malformed cursor, or one that names another
 * member, Space or filter, is refused. The same cursor may be read again, and rows revoked
 * between pages are left out.
 */
export async function listGoals(
  tx: Prisma.TransactionClient,
  session: GoalSession,
  filter: GoalListFilter,
  after: string | null,
  limit: number,
  encryption?: ContentEncryption,
): Promise<GoalListPage> {
  if (filter !== "all") {
    throw new ClientError("BAD_REQUEST", "Unknown goal filter.", "invalid_filter");
  }
  if (!Number.isInteger(limit) || limit < 1 || limit > MAX_LIMIT) {
    throw new ClientError(
      "BAD_REQUEST",
      `The page length must be a whole number from 1 to ${MAX_LIMIT}.`,
      "invalid_limit",
    );
  }

  // A session whose own member instance is gone has no goals to list.
  const member = await tx.spaceMember.findFirst({
    where: { spaceId: session.spaceId, userId: session.userId },
    select: { id: true },
  });
  if (!member) throw new IsolationError();

  let position: CursorPosition | null = null;
  if (after !== null) {
    if (typeof after !== "string" || after.length === 0) {
      throw new InvalidCursorError("The cursor is not valid for this list.");
    }
    position = decodeCursor(after, session, filter);
  }

  const continuation = position
    ? Prisma.sql`WHERE (g."priority" > ${position.priority}
        OR (g."priority" = ${position.priority} AND g."instant" < ${position.instant})
        OR (g."priority" = ${position.priority} AND g."instant" = ${position.instant} AND g."id" > ${position.id}))`
    : Prisma.empty;

  // The visibility clause mirrors app_goal_readable so a tenant request and a system context
  // return the same rows: the caller owns the goal, its member instance still exists and its
  // chat anchor still points back at the owner.
  const rows = await tx.$queryRaw<WithOverview<RankedRow>[]>(Prisma.sql`
    SELECT g."id", g."revision", g."phase", g."updatedAt",
           g."priority", g."instant", g."ownerId", g."spaceId",
           g."displayTitleCiphertext", ${goalOverviewColumns}
      FROM (
        SELECT g."id", g."revision", g."phase", g."updatedAt", g."ownerId", g."spaceId",
               g."displayTitleCiphertext", g."endsAt", g."grantEpoch",
               g."draftTrialCapMicros", g."draftTrialCurrency",
               CASE g."phase"
                 WHEN 'waiting_input' THEN 0
                 WHEN 'review' THEN 1
                 WHEN 'running' THEN 2
                 ELSE 3
               END AS "priority",
               to_char(g."updatedAt", 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS "instant"
          FROM "goals" g
         WHERE g."spaceId" = ${session.spaceId}
           AND g."ownerId" = ${session.userId}
           AND EXISTS (
             SELECT 1 FROM "space_members" m
              WHERE m."id" = g."membershipId"
                AND m."spaceId" = g."spaceId"
                AND m."userId" = g."ownerId")
           AND EXISTS (
             SELECT 1 FROM "threads" t
              WHERE t."id" = g."threadId"
                AND t."spaceId" = g."spaceId"
                AND t."memberUserId" = g."ownerId"
                AND t."memberBotId" = g."botId")
      ) g
      ${continuation}
     ORDER BY g."priority" ASC, g."instant" DESC, g."id" ASC
     LIMIT ${limit + 1}
  `);

  const page = rows.slice(0, limit);
  const last = page[page.length - 1];
  const nextCursor = rows.length > limit && last ? encodeCursor(last, session, filter) : null;
  return {
    items: await Promise.all(
      page.map(async (row) => {
        const { id, revision, phase, updatedAt, spaceId, ownerId, displayTitleCiphertext } = row;
        let displayTitle: string | null = null;
        if (displayTitleCiphertext !== null) {
          if (!encryption) {
            throw new ContentDecryptionError(
              "Goal display title cannot be opened without content encryption",
            );
          }
          displayTitle = await openGoalDisplayTitle(
            { goalId: id, spaceId, ownerId, encryption },
            displayTitleCiphertext,
          );
        }
        return { id, revision, phase, updatedAt, displayTitle, ...overviewOf(row) };
      }),
    ),
    nextCursor,
  };
}
