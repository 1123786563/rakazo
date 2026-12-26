CREATE TABLE "goal_inbox_quote_snapshots" (
  "goalId" TEXT NOT NULL,
  "seq" BIGINT NOT NULL,
  "quoteSnapshotCiphertext" TEXT NOT NULL,
  CONSTRAINT "goal_inbox_quote_snapshots_pkey" PRIMARY KEY ("goalId", "seq"),
  CONSTRAINT "goal_inbox_quote_snapshots_event_fkey" FOREIGN KEY ("goalId", "seq")
    REFERENCES "goal_inbox" ("goalId", "seq") ON DELETE CASCADE ON UPDATE CASCADE
);

ALTER TABLE "goal_inbox_quote_snapshots" ENABLE ROW LEVEL SECURITY;
CREATE POLICY "goal_inbox_quote_snapshots_system" ON "goal_inbox_quote_snapshots"
  USING ((SELECT app_rls_bypass()));

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'rakazo_app') THEN
    GRANT SELECT, INSERT, UPDATE, DELETE ON "goal_inbox_quote_snapshots" TO rakazo_app;
  END IF;
END $$;
