-- Additive system-only storage. Older releases do not use this relation.
CREATE TABLE "goal_private_drafts" (
    "ref" TEXT PRIMARY KEY CHECK ("ref" ~ '^goal-draft:[a-zA-Z0-9_-]{1,128}$'),
    "goalId" TEXT NOT NULL REFERENCES "goals"("id") ON DELETE CASCADE ON UPDATE CASCADE,
    "stepKey" TEXT NOT NULL CHECK (octet_length("stepKey") BETWEEN 1 AND 256),
    "grantEpoch" BIGINT NOT NULL CHECK ("grantEpoch" > 0),
    "contentCiphertext" TEXT NOT NULL CHECK (octet_length("contentCiphertext") BETWEEN 1 AND 32768),
    UNIQUE ("goalId", "stepKey")
);

ALTER TABLE "goal_private_drafts" ENABLE ROW LEVEL SECURITY;
CREATE POLICY "goal_private_drafts_system" ON "goal_private_drafts"
    USING ((SELECT app_rls_bypass()));
CREATE POLICY "goal_private_drafts_no_update" ON "goal_private_drafts" AS RESTRICTIVE FOR UPDATE
    USING (false);
CREATE POLICY "goal_private_drafts_no_delete" ON "goal_private_drafts" AS RESTRICTIVE FOR DELETE
    USING (false);

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'rakazo_app') THEN
    GRANT SELECT, INSERT ON "goal_private_drafts" TO rakazo_app;
  END IF;
END $$;
