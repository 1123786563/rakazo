-- Additive: older releases never read goal_budget_windows.
CREATE TABLE "goal_budget_windows" (
    "goalId" TEXT NOT NULL,
    "startsAt" TIMESTAMPTZ NOT NULL,
    "endsAt" TIMESTAMPTZ NOT NULL,
    "currency" TEXT NOT NULL,
    "capMicros" BIGINT NOT NULL,
    "heldMicros" BIGINT NOT NULL DEFAULT 0,
    "spentMicros" BIGINT NOT NULL DEFAULT 0,

    CONSTRAINT "goal_budget_windows_pkey" PRIMARY KEY ("goalId", "startsAt"),
    CONSTRAINT "goal_budget_windows_endsAt_check" CHECK ("endsAt" > "startsAt"),
    CONSTRAINT "goal_budget_windows_capMicros_check" CHECK ("capMicros" >= 0),
    CONSTRAINT "goal_budget_windows_heldMicros_check" CHECK ("heldMicros" >= 0),
    CONSTRAINT "goal_budget_windows_spentMicros_check" CHECK ("spentMicros" >= 0)
);

-- A window is [startsAt, endsAt): an instant at a shared endpoint belongs only to the later
-- window. Amounts are whole micro units, so no precision is lost on the way in or out. Nothing
-- ties heldMicros or spentMicros to the cap: an actual overspend is a fact that stays
-- recordable, and the cap limits only new holds.
-- A window belongs to its goal: a goal that goes takes its windows with it.
ALTER TABLE "goal_budget_windows" ADD CONSTRAINT "goal_budget_windows_goalId_fkey"
  FOREIGN KEY ("goalId") REFERENCES "goals"("id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "goal_budget_windows" ENABLE ROW LEVEL SECURITY;
-- A system context on the runtime login opens, holds and settles budget windows.
CREATE POLICY "goal_budget_windows_system" ON "goal_budget_windows"
  USING ((SELECT app_rls_bypass()));
-- A window is read by whoever may read its goal, through the policies on goals. The request role
-- has no policy for a write: reaching no row is how its update and delete end.
CREATE POLICY "goal_budget_windows_read" ON "goal_budget_windows" FOR SELECT
  USING (EXISTS (SELECT 1 FROM public.goals g WHERE g.id = "goalId"));

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'rakazo_app') THEN
    GRANT SELECT, INSERT, UPDATE, DELETE ON "goal_budget_windows" TO rakazo_app;
  END IF;
END $$;

-- Windows of one goal never overlap, and every window of a goal uses the goal's one currency,
-- fixed from the goal's first window on. A foreign key cannot say that: a time range and a
-- per-goal choice are not rows of a table. The check takes the goal row lock first, so two
-- writers of one goal's windows wait for each other and the second reads what the first
-- committed. The row being updated is left out of its own check by its old key, so moving a
-- window away from every neighbour, or updating only its amounts, is never refused; a change of
-- an existing window's currency is refused even when no other window shares its goal yet. The
-- overlap is checked before the currency, so a window that both overlaps and uses another
-- currency is refused for the overlap. A start another window already holds is left to the
-- primary key: the overlap check passes over rows that start at the same instant, so a second
-- window at that start is refused as a duplicate key.
-- The function runs as the owner and searches only the system catalogs, then the temporary
-- schema: a trigger sees what its caller may read, and a rule has to hold for a caller who
-- reads neither. It therefore admits a system context only, before any window is read: a
-- request role gets the refusal row security itself gives, never an answer computed over
-- windows it may not read.
-- The check reads the committed windows of the goal in the statement's snapshot after the lock
-- is granted. That is airtight at READ COMMITTED, the default. A transaction at REPEATABLE
-- READ or SERIALIZABLE whose snapshot predates a concurrent writer's commit can still insert
-- an overlapping window, because its snapshot cannot see that row. Measured here: the second
-- transaction took its snapshot while the first was uncommitted, waited out the goal row lock,
-- and then inserted and committed an overlapping window, leaving two overlapping windows of
-- one goal. Writers at those levels need the function of TASK-0080 and a retry on 40001.
CREATE FUNCTION goal_budget_window_fits_its_goal() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
BEGIN
  IF NOT public.app_rls_bypass() THEN
    RAISE EXCEPTION 'new row violates row-level security policy for table "goal_budget_windows"'
      USING ERRCODE = '42501';
  END IF;
  PERFORM 1 FROM public.goals g WHERE g."id" = NEW."goalId" FOR UPDATE;
  IF EXISTS (
    SELECT 1 FROM public.goal_budget_windows w
    WHERE w."goalId" = NEW."goalId"
      AND (TG_OP <> 'UPDATE'
           OR w."goalId" IS DISTINCT FROM OLD."goalId"
           OR w."startsAt" IS DISTINCT FROM OLD."startsAt")
      AND w."startsAt" <> NEW."startsAt"
      AND w."startsAt" < NEW."endsAt" AND w."endsAt" > NEW."startsAt"
  ) THEN
    RAISE EXCEPTION 'A goal budget window may not overlap another window of its goal'
      USING ERRCODE = '23P01';
  END IF;
  IF TG_OP = 'UPDATE' AND NEW."currency" IS DISTINCT FROM OLD."currency" THEN
    RAISE EXCEPTION 'A goal budget window uses the currency of its goal'
      USING ERRCODE = '23514';
  END IF;
  IF EXISTS (
    SELECT 1 FROM public.goal_budget_windows w
    WHERE w."goalId" = NEW."goalId"
      AND (TG_OP <> 'UPDATE'
           OR w."goalId" IS DISTINCT FROM OLD."goalId"
           OR w."startsAt" IS DISTINCT FROM OLD."startsAt")
      AND w."currency" <> NEW."currency"
  ) THEN
    RAISE EXCEPTION 'A goal budget window uses the currency of its goal'
      USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER goal_budget_window_fits_its_goal
  BEFORE INSERT OR UPDATE OF "goalId", "startsAt", "endsAt", "currency" ON "goal_budget_windows"
  FOR EACH ROW EXECUTE FUNCTION goal_budget_window_fits_its_goal();

-- Trigger functions only run from their triggers, which do not check EXECUTE.
REVOKE EXECUTE ON FUNCTION goal_budget_window_fits_its_goal() FROM PUBLIC;
