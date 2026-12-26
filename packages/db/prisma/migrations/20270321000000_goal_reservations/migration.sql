-- experimental local prerequisite for the D08 draft (A12 / TASK-0070), not part of D08
CREATE TABLE "goal_reservations" (
  "callId" TEXT PRIMARY KEY CHECK ("callId" <> ''),
  "goalId" TEXT NOT NULL REFERENCES "goals"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  "startsAt" TIMESTAMPTZ(6) NOT NULL,
  "payerRef" TEXT NOT NULL CHECK ("payerRef" <> ''),
  "upperMicros" BIGINT NOT NULL CHECK ("upperMicros" > 0),
  "state" TEXT NOT NULL CHECK ("state" IN ('held', 'unknown', 'settled', 'released')),
  "actualMicros" BIGINT CHECK ("actualMicros" >= 0),
  CHECK (("state" = 'settled') = ("actualMicros" IS NOT NULL)),
  FOREIGN KEY ("goalId", "startsAt") REFERENCES "goal_budget_windows"("goalId", "startsAt")
    ON DELETE CASCADE ON UPDATE CASCADE
);

CREATE INDEX "goal_reservations_goalId_startsAt_idx" ON "goal_reservations" ("goalId", "startsAt");

ALTER TABLE "goal_reservations" ENABLE ROW LEVEL SECURITY;
CREATE POLICY "goal_reservations_system" ON "goal_reservations"
  USING ((SELECT app_rls_bypass()));
CREATE POLICY "goal_reservations_read" ON "goal_reservations" FOR SELECT
  USING (EXISTS (SELECT 1 FROM public.goals g WHERE g.id = "goalId"));

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'rakazo_app') THEN
    GRANT SELECT, INSERT, UPDATE, DELETE ON "goal_reservations" TO rakazo_app;
  END IF;
END $$;
