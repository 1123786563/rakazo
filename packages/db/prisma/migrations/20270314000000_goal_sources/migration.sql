-- Additive: older releases never read goal_sources.
CREATE TABLE "goal_sources" (
    "goalId" TEXT NOT NULL,
    "sourceId" TEXT NOT NULL,
    "bindingRef" TEXT NOT NULL,
    "routineId" TEXT,
    "ruleRef" TEXT,
    "replayUntil" TIMESTAMP(3),
    "epoch" BIGINT NOT NULL DEFAULT 1,
    "mode" TEXT NOT NULL,
    "cursorVersion" BIGINT NOT NULL DEFAULT 0,
    "cursorRef" TEXT,
    "enabled" BOOLEAN NOT NULL DEFAULT true,

    CONSTRAINT "goal_sources_pkey" PRIMARY KEY ("goalId", "sourceId"),
    CONSTRAINT "goal_sources_epoch_check" CHECK ("epoch" > 0),
    CONSTRAINT "goal_sources_mode_check" CHECK ("mode" IN ('append', 'snapshot', 'delta')),
    CONSTRAINT "goal_sources_cursorVersion_check" CHECK ("cursorVersion" >= 0)
);

-- A routine is bound by one source at a time; a source may leave it out, and many do.
CREATE UNIQUE INDEX "goal_sources_routineId_key" ON "goal_sources"("routineId");
-- The trigger on connections looks up the sources that name a connection, on every insert.
CREATE INDEX "goal_sources_bindingRef_idx" ON "goal_sources"("bindingRef");

ALTER TABLE "goal_sources" ADD CONSTRAINT "goal_sources_goalId_fkey" FOREIGN KEY ("goalId") REFERENCES "goals"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "goal_sources" ADD CONSTRAINT "goal_sources_routineId_fkey" FOREIGN KEY ("routineId") REFERENCES "routines"("id") ON DELETE SET NULL ON UPDATE CASCADE;

ALTER TABLE "goal_sources" ENABLE ROW LEVEL SECURITY;
-- A system context on the runtime login binds, advances and removes sources.
CREATE POLICY "goal_sources_system" ON "goal_sources" USING ((SELECT app_rls_bypass()));
-- A source is read by whoever may read its goal, through the policies on goals. The request role
-- has no policy for a write: reaching no row is how its update and delete end.
CREATE POLICY "goal_sources_read" ON "goal_sources" FOR SELECT
  USING (EXISTS (SELECT 1 FROM public.goals g WHERE g.id = "goalId"));

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'rakazo_app') THEN
    GRANT SELECT, INSERT, UPDATE, DELETE ON "goal_sources" TO rakazo_app;
  END IF;
END $$;

-- The connection of a source lies in the Space of its goal. A foreign key cannot say that: it
-- joins two tables, and it would stop a member's connections from being deleted while a goal
-- names one. So two triggers hold it, as the binding trigger on goals holds the chat of its
-- owner: one where a source is bound, one where a connection would come to stand in another
-- Space under an id that a source names, by moving, by being renamed onto that id or by being
-- created with it. Binding holds a shared lock on the connection, so the two cannot pass each
-- other: a move in flight makes the binding wait and then read the new Space, and a binding in
-- flight makes the move wait and then see it.
-- A goal that changes its Space is not held here, and nothing moves a goal today. The first
-- writer of its Space has to decide what becomes of a source whose connection stays behind.
-- Both run as the owner and search only the system catalogs, then the temporary schema. A
-- trigger sees what its caller may read, and the policies on connections let a member turn a
-- connection of her Space into one of the whole organization and then into a connection of any
-- Space of hers, so a member who cannot read the goal would find no binding in her way.
CREATE FUNCTION goal_source_connection_in_space() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
BEGIN
  PERFORM 1 FROM public.connections c WHERE c."id" = NEW."bindingRef" FOR SHARE;
  IF NOT EXISTS (
    SELECT 1
    FROM public.connections c
    JOIN public.goals g ON g."spaceId" = c."spaceId"
    WHERE c."id" = NEW."bindingRef" AND g."id" = NEW."goalId"
  ) THEN
    RAISE EXCEPTION 'Goal source connection must be in the Space of its goal'
      USING ERRCODE = '23503';
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER goal_source_connection_in_space
  BEFORE INSERT OR UPDATE OF "goalId", "bindingRef" ON "goal_sources"
  FOR EACH ROW EXECUTE FUNCTION goal_source_connection_in_space();

CREATE FUNCTION bound_connection_keeps_space() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
BEGIN
  IF EXISTS (
    SELECT 1
    FROM public.goal_sources s
    JOIN public.goals g ON g."id" = s."goalId"
    WHERE s."bindingRef" = NEW."id" AND g."spaceId" IS DISTINCT FROM NEW."spaceId"
  ) THEN
    RAISE EXCEPTION 'A connection bound to a goal must be in the Space of that goal'
      USING ERRCODE = '23503';
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER bound_connection_keeps_space
  BEFORE INSERT OR UPDATE OF "id", "spaceId" ON "connections"
  FOR EACH ROW EXECUTE FUNCTION bound_connection_keeps_space();

-- Trigger functions only run from their triggers, which do not check EXECUTE.
REVOKE EXECUTE ON FUNCTION goal_source_connection_in_space() FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION bound_connection_keeps_space() FROM PUBLIC;
