CREATE TABLE goal_delivery_attempt_bindings (
  "channelRowId" TEXT PRIMARY KEY REFERENCES messaging_outbound(id) ON DELETE CASCADE,
  "goalId" TEXT NOT NULL,
  "deliveryKey" TEXT NOT NULL,
  "recipientKey" TEXT NOT NULL,
  channel TEXT NOT NULL,
  generation BIGINT NOT NULL CHECK (generation > 0),
  "grantEpoch" BIGINT NOT NULL CHECK ("grantEpoch" > 0),
  attempt BIGINT NOT NULL CHECK (attempt > 0),
  "actionId" TEXT,
  "actionAttempt" BIGINT,
  "effectId" TEXT,
  CHECK (("actionId" IS NULL AND "actionAttempt" IS NULL AND "effectId" IS NULL)
      OR ("actionId" IS NOT NULL AND "actionAttempt" IS NOT NULL AND "actionAttempt" >= 0 AND "effectId" IS NOT NULL)),
  UNIQUE ("goalId", "deliveryKey", "recipientKey", channel, generation, attempt),
  FOREIGN KEY ("goalId", "deliveryKey", "recipientKey", channel)
    REFERENCES goal_outbox ("goalId", "deliveryKey", "recipientKey", channel) ON DELETE CASCADE ON UPDATE CASCADE
);

ALTER TABLE goal_delivery_attempt_bindings ENABLE ROW LEVEL SECURITY;
CREATE POLICY goal_delivery_attempt_bindings_system ON goal_delivery_attempt_bindings
  USING ((SELECT app_rls_bypass()));
CREATE POLICY goal_delivery_attempt_bindings_no_update ON goal_delivery_attempt_bindings
  AS RESTRICTIVE FOR UPDATE USING (false);
CREATE POLICY goal_delivery_attempt_bindings_no_delete ON goal_delivery_attempt_bindings
  AS RESTRICTIVE FOR DELETE USING (false);

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'rakazo_app') THEN
    GRANT SELECT, INSERT ON goal_delivery_attempt_bindings TO rakazo_app;
  END IF;
END $$;
