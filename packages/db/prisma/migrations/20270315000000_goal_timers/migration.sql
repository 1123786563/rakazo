-- Additive: older releases never read goal_timers.
CREATE TABLE "goal_timers" (
    "goalId" TEXT NOT NULL,
    "timerId" TEXT NOT NULL,
    "version" BIGINT NOT NULL,
    "dueAt" TIMESTAMPTZ(3) NOT NULL,
    "zone" TEXT NOT NULL,
    "state" TEXT NOT NULL,

    CONSTRAINT "goal_timers_pkey" PRIMARY KEY ("goalId", "timerId"),
    CONSTRAINT "goal_timers_version_check" CHECK ("version" > 0),
    CONSTRAINT "goal_timers_state_check" CHECK ("state" IN ('armed', 'fired', 'cancelled'))
);

-- The due-time sweep reads armed timers by due time and then by goal; a fired or cancelled timer
-- keeps its past due time out of the index.
CREATE INDEX "goal_timers_armed_due_idx" ON "goal_timers"("dueAt", "goalId") WHERE "state" = 'armed';

-- A timer names a source of its own goal: the composite key makes a source of another goal, or a
-- goal that has no such source, impossible. A source or a goal that goes takes its timer with it,
-- and a timer follows its source when the source is moved to another goal.
ALTER TABLE "goal_timers" ADD CONSTRAINT "goal_timers_goalId_timerId_fkey" FOREIGN KEY ("goalId", "timerId") REFERENCES "goal_sources"("goalId", "sourceId") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "goal_timers" ENABLE ROW LEVEL SECURITY;
-- A system context on the runtime login arms, fires and cancels timers.
CREATE POLICY "goal_timers_system" ON "goal_timers" USING ((SELECT app_rls_bypass()));
-- A timer is read by whoever may read its goal, through the policies on goals. The request role
-- has no policy for a write: reaching no row is how its update and delete end.
CREATE POLICY "goal_timers_read" ON "goal_timers" FOR SELECT
  USING (EXISTS (SELECT 1 FROM public.goals g WHERE g.id = "goalId"));

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'rakazo_app') THEN
    GRANT SELECT, INSERT, UPDATE, DELETE ON "goal_timers" TO rakazo_app;
  END IF;
END $$;

-- A periodic source owns its next time in its routine, so a source that holds a routine takes no
-- one-off timer. Binding takes a shared lock on the source row before it decides, so a routine
-- bound or unbound in flight makes the timer wait for it and then read the outcome. Both
-- functions run as the owner and search only the system catalogs, then the temporary schema: a
-- trigger sees what its caller may read, and a rule has to hold for a caller who reads neither.
CREATE FUNCTION goal_timer_needs_a_one_off_source() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
DECLARE
  bound text;
BEGIN
  SELECT s."routineId" INTO bound
  FROM public.goal_sources s
  WHERE s."goalId" = NEW."goalId" AND s."sourceId" = NEW."timerId"
  FOR SHARE;
  IF bound IS NOT NULL THEN
    RAISE EXCEPTION 'A goal timer needs a source without a routine'
      USING ERRCODE = '23503';
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER goal_timer_needs_a_one_off_source
  BEFORE INSERT OR UPDATE OF "goalId", "timerId" ON "goal_timers"
  FOR EACH ROW EXECUTE FUNCTION goal_timer_needs_a_one_off_source();

-- The same rule seen from the source: one that holds a timer, in any state, takes no routine, or
-- the routine's schedule and the timer would both come due. The timer trigger holds its shared
-- lock on this row, so the two writers wait for each other and the second reads what the first
-- committed. A statement that binds the routine while it moves or renames the source still
-- holds a timer under the old key, so the old key is looked up too; the foreign key would have
-- carried the timer along, out of reach of the check on the new key. A routine that is deleted
-- leaves its source with no routine, which passes.
CREATE FUNCTION goal_source_with_timer_takes_no_routine() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
BEGIN
  IF NEW."routineId" IS NOT NULL AND (
    EXISTS (
      SELECT 1 FROM public.goal_timers t
      WHERE t."goalId" = NEW."goalId" AND t."timerId" = NEW."sourceId"
    )
    OR EXISTS (
      SELECT 1 FROM public.goal_timers t
      WHERE t."goalId" = OLD."goalId" AND t."timerId" = OLD."sourceId"
    )
  ) THEN
    RAISE EXCEPTION 'A source that holds a goal timer takes no routine'
      USING ERRCODE = '23503';
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER goal_source_with_timer_takes_no_routine
  BEFORE UPDATE OF "goalId", "sourceId", "routineId" ON "goal_sources"
  FOR EACH ROW EXECUTE FUNCTION goal_source_with_timer_takes_no_routine();

-- Trigger functions only run from their triggers, which do not check EXECUTE.
REVOKE EXECUTE ON FUNCTION goal_timer_needs_a_one_off_source() FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION goal_source_with_timer_takes_no_routine() FROM PUBLIC;
