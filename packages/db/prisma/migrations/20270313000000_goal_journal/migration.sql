-- Additive: older releases never read goal_journal. A receipt is appended and never rewritten:
-- no policy on the table covers UPDATE or DELETE, and a trigger refuses an UPDATE from any role.
-- A correction is a new row under a new command key.
CREATE TABLE "goal_journal" (
    "goalId" TEXT NOT NULL,
    "commandKey" TEXT NOT NULL,
    "revision" BIGINT NOT NULL,
    "inputHash" TEXT NOT NULL,
    "actorKind" TEXT NOT NULL,
    "disposition" TEXT NOT NULL,
    "subjectRef" TEXT,
    "reason" TEXT,
    "ruleVersion" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "goal_journal_pkey" PRIMARY KEY ("goalId", "commandKey")
);

CREATE INDEX "goal_journal_goalId_revision_commandKey_idx" ON "goal_journal"("goalId", "revision", "commandKey");

ALTER TABLE "goal_journal" ADD CONSTRAINT "goal_journal_goalId_fkey" FOREIGN KEY ("goalId") REFERENCES "goals"("id") ON DELETE CASCADE ON UPDATE CASCADE;

CREATE FUNCTION goal_journal_append_only() RETURNS trigger AS $$
BEGIN
    RAISE EXCEPTION 'goal_journal is append-only: record a correction as a new row';
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER goal_journal_no_update BEFORE UPDATE ON "goal_journal"
    FOR EACH ROW EXECUTE FUNCTION goal_journal_append_only();

ALTER TABLE "goal_journal" ENABLE ROW LEVEL SECURITY;
-- A receipt is read and appended by a system context, and by the request role for exactly as long
-- as it may read the goal: the policies on goals hold the member, the Space and the chat anchor.
-- No policy covers UPDATE or DELETE, so nothing on the runtime login rewrites or removes a row.
-- The rows go when their goal goes. Retention and erasure rules are not decided yet, so a later
-- migration opens those when they are.
CREATE POLICY "goal_journal_read" ON "goal_journal" FOR SELECT
  USING ((SELECT app_rls_bypass())
         OR EXISTS (SELECT 1 FROM public.goals g WHERE g.id = "goalId"));
CREATE POLICY "goal_journal_append" ON "goal_journal" FOR INSERT
  WITH CHECK ((SELECT app_rls_bypass())
              OR EXISTS (SELECT 1 FROM public.goals g WHERE g.id = "goalId"));

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'rakazo_app') THEN
    GRANT SELECT, INSERT ON "goal_journal" TO rakazo_app;
  END IF;
END $$;
