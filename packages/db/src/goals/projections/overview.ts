import type { GoalView } from "@rakazo/contracts";
import { Prisma } from "../../database/client.js";

export type GoalOverview = Partial<Pick<GoalView, "upcoming" | "budget">>;

// Both reads select from a scoped goal g. Correlate only the current window and the first
// usable schedule, in the same statement snapshot as the goal. Never return payer or binding data.
export const goalOverviewColumns = Prisma.sql`
  coalesce((SELECT jsonb_build_object(
      'unit', w.currency, 'cap', w."capMicros"::text,
      'spent', w."spentMicros"::text, 'held', w."heldMicros"::text,
      'unknownCalls', (SELECT count(*) FROM goal_reservations r
        WHERE r."goalId" = w."goalId" AND r."startsAt" = w."startsAt" AND r.state = 'unknown'))
    FROM goal_budget_windows w
    WHERE w."goalId" = g.id AND w."startsAt" <= statement_timestamp() AND w."endsAt" > statement_timestamp()
    ORDER BY w."startsAt" DESC LIMIT 1
  ), CASE WHEN g.phase = 'idle' AND g."draftTrialCapMicros" IS NOT NULL
    THEN jsonb_build_object('unit', g."draftTrialCurrency", 'cap', g."draftTrialCapMicros"::text,
      'spent', '0', 'held', '0', 'unknownCalls', 0)
    END) AS budget,
  (SELECT jsonb_build_object(
        'at', to_char(t."dueAt" AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),
        'timezone', t.zone)
     FROM goal_timers t
     JOIN goal_sources s ON s."goalId" = t."goalId" AND s."sourceId" = t."timerId"
    WHERE t."goalId" = g.id AND t.state = 'armed' AND s.enabled AND s."routineId" IS NULL
      AND g.phase NOT IN ('paused', 'stopped')
      AND (g."endsAt" IS NULL OR g."endsAt" > (GREATEST(statement_timestamp(), t."dueAt") AT TIME ZONE 'UTC'))
      AND ((t."snapshotVersion" = t.version AND t."sourceEpoch" = s.epoch
            AND t."bindingRef" = s."bindingRef" AND t."grantEpoch" = g."grantEpoch")
        OR (t."snapshotVersion" IS NULL AND t."sourceEpoch" IS NULL AND t."bindingRef" IS NULL
            AND t."grantEpoch" IS NULL AND s.epoch = 1 AND g."grantEpoch" = 1))
    ORDER BY t."dueAt", t."timerId" LIMIT 1
  ) AS upcoming`;

type OverviewRow = { upcoming: GoalView["upcoming"]; budget: GoalView["budget"] | null };

export function overviewOf({ upcoming, budget }: OverviewRow): GoalOverview {
  return { ...(upcoming && { upcoming }), ...(budget && { budget }) };
}

export type WithOverview<T> = T & OverviewRow;
