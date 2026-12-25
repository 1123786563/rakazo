-- Additive: older releases never read goal_checkpoints.
-- A checkpoint is a receipt of a finished step, appended under a new version and never rewritten:
-- a correction is a new row with a later version. It names a real batch of its own goal.
CREATE TABLE "goal_checkpoints" (
    "goalId" TEXT NOT NULL,
    "version" BIGINT NOT NULL,
    "generation" BIGINT NOT NULL,
    "batchId" TEXT NOT NULL,
    "stepKey" TEXT NOT NULL,
    "schemaVersion" SMALLINT NOT NULL DEFAULT 1,
    "progress" JSONB NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "goal_checkpoints_pkey" PRIMARY KEY ("goalId", "version"),
    CONSTRAINT "goal_checkpoints_version_check" CHECK ("version" > 0),
    CONSTRAINT "goal_checkpoints_progress_check" CHECK (jsonb_typeof("progress") = 'object' AND octet_length("progress"::text) <= 16384)
);

-- A checkpoint's batch must be a batch of its own goal: a batch of another goal cannot save.
-- A goal or a batch that goes takes its checkpoints with it.
ALTER TABLE "goal_checkpoints" ADD CONSTRAINT "goal_checkpoints_goalId_batchId_fkey"
    FOREIGN KEY ("goalId", "batchId") REFERENCES "goal_batches"("goalId", "batchId") ON DELETE CASCADE ON UPDATE CASCADE;

-- One receipt per step within a goal: a new attempt repeating a finished step cannot add another.
CREATE UNIQUE INDEX "goal_checkpoints_goalId_stepKey_key" ON "goal_checkpoints"("goalId", "stepKey");

-- A checkpoint is appended and never rewritten; a correction is a new version.
CREATE FUNCTION goal_checkpoints_append_only() RETURNS trigger AS $$
BEGIN
    RAISE EXCEPTION 'goal_checkpoints is append-only: record a correction as a new version';
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER goal_checkpoints_no_update BEFORE UPDATE ON "goal_checkpoints"
    FOR EACH ROW EXECUTE FUNCTION goal_checkpoints_append_only();

ALTER TABLE "goal_checkpoints" ENABLE ROW LEVEL SECURITY;
-- A system context on the runtime login appends and reads checkpoints.
CREATE POLICY "goal_checkpoints_system" ON "goal_checkpoints" USING ((SELECT app_rls_bypass()));
-- A checkpoint is read by whoever may read its goal, through the policies on goals. The request
-- role has no policy for a write: its insert fails the system policy's check, and its update
-- reaches no row.
CREATE POLICY "goal_checkpoints_read" ON "goal_checkpoints" FOR SELECT
  USING (EXISTS (SELECT 1 FROM public.goals g WHERE g.id = "goalId"));
-- Nothing on the runtime login removes a checkpoint directly, not even a system context: the
-- provisioner grants the command on every public table. The rows go when their goal or their
-- batch goes, through the cascade above. Retention and erasure open it from a later migration.
CREATE POLICY "goal_checkpoints_no_delete" ON "goal_checkpoints" AS RESTRICTIVE FOR DELETE USING (false);

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'rakazo_app') THEN
    GRANT SELECT, INSERT ON "goal_checkpoints" TO rakazo_app;
  END IF;
END $$;
