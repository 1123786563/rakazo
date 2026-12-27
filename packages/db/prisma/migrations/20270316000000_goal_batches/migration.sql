-- Additive: older releases never read goal_batches.
CREATE TABLE "goal_batches" (
    "goalId" TEXT NOT NULL,
    "batchId" TEXT NOT NULL,
    "runId" TEXT,
    "generation" BIGINT NOT NULL,
    "state" TEXT NOT NULL,

    CONSTRAINT "goal_batches_pkey" PRIMARY KEY ("goalId", "batchId"),
    CONSTRAINT "goal_batches_state_check" CHECK ("state" IN ('open', 'closed', 'aborted'))
);

-- A run belongs to at most one batch, and a goal has at most one open batch: closing or aborting
-- one frees the goal to open the next with another run.
CREATE UNIQUE INDEX "goal_batches_runId_key" ON "goal_batches"("runId");
CREATE UNIQUE INDEX "goal_batches_one_open_idx" ON "goal_batches"("goalId") WHERE "state" = 'open';

-- A goal that goes takes its batches with it; a run that goes leaves the batch as history with
-- no run.
ALTER TABLE "goal_batches" ADD CONSTRAINT "goal_batches_goalId_fkey" FOREIGN KEY ("goalId") REFERENCES "goals"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "goal_batches" ADD CONSTRAINT "goal_batches_runId_fkey" FOREIGN KEY ("runId") REFERENCES "runs"("id") ON DELETE SET NULL ON UPDATE CASCADE;

ALTER TABLE "goal_batches" ENABLE ROW LEVEL SECURITY;
-- A system context on the runtime login opens, closes and aborts batches.
CREATE POLICY "goal_batches_system" ON "goal_batches" USING ((SELECT app_rls_bypass()));
-- A batch is read by whoever may read its goal, through the policies on goals. The request role
-- has no policy for a write: reaching no row is how its update and delete end.
CREATE POLICY "goal_batches_read" ON "goal_batches" FOR SELECT
  USING (EXISTS (SELECT 1 FROM public.goals g WHERE g.id = "goalId"));

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'rakazo_app') THEN
    GRANT SELECT, INSERT, UPDATE, DELETE ON "goal_batches" TO rakazo_app;
  END IF;
END $$;

-- A batch that names a run names a run of its goal's own private chat. A foreign key cannot say
-- that: the goal's chat is the member chat of its owner with its bot, and a run records no goal.
-- Shared locks on the goal, its thread and the run make a writer of those rows wait and then
-- read what the other committed. The trigger runs as the owner and searches only the system
-- catalogs, then the temporary schema: a trigger sees what its caller may read.
CREATE FUNCTION goal_batch_run_in_goal_chat() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
DECLARE
  goal_space text;
  goal_owner text;
  goal_bot text;
  goal_thread text;
  run_space text;
  run_thread text;
BEGIN
  IF NEW."runId" IS NULL THEN
    RETURN NEW;
  END IF;

  SELECT "spaceId", "ownerId", "botId", "threadId"
  INTO goal_space, goal_owner, goal_bot, goal_thread
  FROM public.goals
  WHERE "id" = NEW."goalId"
  FOR SHARE;
  IF NOT FOUND OR goal_thread IS NULL THEN
    RAISE EXCEPTION 'A goal batch needs a goal with a private chat'
      USING ERRCODE = '23503';
  END IF;

  PERFORM 1
  FROM public.threads t
  WHERE t."id" = goal_thread
    AND t."spaceId" = goal_space
    AND t."memberUserId" = goal_owner
    AND t."memberBotId" = goal_bot
  FOR SHARE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'A goal batch needs a goal in its own private chat'
      USING ERRCODE = '23503';
  END IF;

  SELECT "spaceId", "threadId"
  INTO run_space, run_thread
  FROM public.runs
  WHERE "id" = NEW."runId"
  FOR SHARE;
  IF NOT FOUND OR run_space <> goal_space OR run_thread <> goal_thread THEN
    RAISE EXCEPTION 'A goal batch needs a run of its goal''s private chat'
      USING ERRCODE = '23503';
  END IF;

  RETURN NEW;
END;
$$;
CREATE TRIGGER goal_batch_run_in_goal_chat
  BEFORE INSERT OR UPDATE OF "goalId", "runId" ON "goal_batches"
  FOR EACH ROW EXECUTE FUNCTION goal_batch_run_in_goal_chat();

-- Trigger functions only run from their triggers, which do not check EXECUTE.
REVOKE EXECUTE ON FUNCTION goal_batch_run_in_goal_chat() FROM PUBLIC;
