-- Additive: older releases never read goal_reservations.
-- A reservation is one call's hold on the budget window of its goal: the provable upper bound of
-- the call, the payer that actually pays and the price the bound was computed with. The actual
-- amount is known only once a receipt settles the call; an unknown cost stays null.
CREATE TABLE "goal_reservations" (
    "goalId" TEXT NOT NULL,
    "startsAt" TIMESTAMPTZ NOT NULL,
    "callId" TEXT NOT NULL,
    "payerRef" TEXT NOT NULL,
    "priceVersion" TEXT NOT NULL,
    "upperMicros" BIGINT NOT NULL,
    "state" TEXT NOT NULL,
    "actualMicros" BIGINT,

    CONSTRAINT "goal_reservations_pkey" PRIMARY KEY ("callId"),
    CONSTRAINT "goal_reservations_upperMicros_check" CHECK ("upperMicros" > 0),
    CONSTRAINT "goal_reservations_state_check" CHECK ("state" IN ('held', 'unknown', 'settled', 'released')),
    CONSTRAINT "goal_reservations_actualMicros_check" CHECK ("actualMicros" >= 0),
    CONSTRAINT "goal_reservations_settled_check" CHECK (("state" = 'settled') = ("actualMicros" IS NOT NULL))
);

-- A reservation holds the budget of exactly one window of its own goal: the two keys must name
-- the same stored window, so a start of another goal's window cannot stand in. A window that
-- moves takes its reservations with it; a window that goes takes them too.
ALTER TABLE "goal_reservations" ADD CONSTRAINT "goal_reservations_goalId_startsAt_fkey"
  FOREIGN KEY ("goalId", "startsAt") REFERENCES "goal_budget_windows" ("goalId", "startsAt")
  ON DELETE CASCADE ON UPDATE CASCADE;

-- The rows of one window, for the cascade above and for listing a goal's unknown calls.
CREATE INDEX "goal_reservations_goalId_startsAt_idx" ON "goal_reservations" ("goalId", "startsAt");

ALTER TABLE "goal_reservations" ENABLE ROW LEVEL SECURITY;
-- A system context on the runtime login reserves, moves and settles reservations.
CREATE POLICY "goal_reservations_system" ON "goal_reservations"
  USING ((SELECT app_rls_bypass()));
-- A reservation is read by whoever may read its goal, through the policies on goals. The request
-- role has no policy for a write: its insert fails the system policy's check, and its update
-- reaches no row.
CREATE POLICY "goal_reservations_read" ON "goal_reservations" FOR SELECT
  USING (EXISTS (SELECT 1 FROM public.goals g WHERE g.id = "goalId"));
-- Nothing on the runtime login removes a reservation directly, not even a system context: a
-- missing receipt must not free what its call still holds. The rows go when their window or
-- their goal goes, through the cascade above.
CREATE POLICY "goal_reservations_no_delete" ON "goal_reservations" AS RESTRICTIVE FOR DELETE USING (false);

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'rakazo_app') THEN
    GRANT SELECT, INSERT, UPDATE ON "goal_reservations" TO rakazo_app;
  END IF;
END $$;

-- The call, payer, price and bound remain fixed even when another trigger updates a reservation.
-- A direct write (depth 1) also keeps its window key. A foreign-key cascade (measured at depth 2)
-- may move the start. It may change the goal ID when the old goal ID is gone, as in a rename.
-- A window moved to another existing goal would leave the original goal in place.
-- The state only moves forward: held to unknown, settled or released; unknown to settled or
-- released. A settled or released reservation is final, so a late receipt settles a call once.
-- The function runs as its caller and keeps the default EXECUTE grant.
CREATE FUNCTION goal_reservation_moves_forward() RETURNS trigger AS $$
BEGIN
  IF NEW."callId" IS DISTINCT FROM OLD."callId"
     OR NEW."payerRef" IS DISTINCT FROM OLD."payerRef"
     OR NEW."priceVersion" IS DISTINCT FROM OLD."priceVersion"
     OR NEW."upperMicros" IS DISTINCT FROM OLD."upperMicros"
     OR (NEW."startsAt" IS DISTINCT FROM OLD."startsAt" AND pg_trigger_depth() = 1)
     OR (NEW."goalId" IS DISTINCT FROM OLD."goalId" AND (
       pg_trigger_depth() = 1 OR EXISTS (
         SELECT 1 FROM public.goals g WHERE g.id = OLD."goalId"
       )
     )) THEN
    RAISE EXCEPTION 'A reservation keeps the call, window, payer, price and bound it was made with';
  END IF;
  IF NEW."state" IS DISTINCT FROM OLD."state" AND NOT (
       OLD."state" = 'held' AND NEW."state" IN ('unknown', 'settled', 'released')
       OR OLD."state" = 'unknown' AND NEW."state" IN ('settled', 'released')
     ) THEN
    RAISE EXCEPTION 'A reservation moves from held to unknown, settled or released, and from unknown to settled or released';
  END IF;
  IF OLD."state" IN ('settled', 'released') AND NEW."actualMicros" IS DISTINCT FROM OLD."actualMicros" THEN
    RAISE EXCEPTION 'A settled or released reservation is final';
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;
CREATE TRIGGER goal_reservations_move_forward BEFORE UPDATE ON "goal_reservations"
  FOR EACH ROW EXECUTE FUNCTION goal_reservation_moves_forward();
