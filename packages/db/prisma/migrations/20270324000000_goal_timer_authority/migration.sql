-- Additive migration: previous releases can still read and write goal timers.
ALTER TABLE "goal_timers"
  ADD COLUMN "sourceEpoch" BIGINT,
  ADD COLUMN "grantEpoch" BIGINT,
  ADD COLUMN "bindingRef" TEXT,
  ADD COLUMN "snapshotVersion" BIGINT,
  ADD CONSTRAINT "goal_timers_authority_complete" CHECK (
    ("sourceEpoch" IS NULL AND "grantEpoch" IS NULL AND "bindingRef" IS NULL AND "snapshotVersion" IS NULL)
    OR ("sourceEpoch" IS NOT NULL AND "grantEpoch" IS NOT NULL AND "bindingRef" IS NOT NULL AND "snapshotVersion" IS NOT NULL)
  ),
  ADD CONSTRAINT "goal_timers_authority_positive" CHECK (
    ("sourceEpoch" IS NULL OR "sourceEpoch" > 0)
    AND ("grantEpoch" IS NULL OR "grantEpoch" > 0)
    AND ("snapshotVersion" IS NULL OR "snapshotVersion" > 0)
  ),
  ADD CONSTRAINT "goal_timers_bindingRef_check" CHECK (
    "bindingRef" IS NULL OR length(btrim("bindingRef")) > 0
  );
