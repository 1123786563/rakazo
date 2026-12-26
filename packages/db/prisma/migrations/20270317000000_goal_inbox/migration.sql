-- Additive: older releases never read goal_inbox.
CREATE TABLE "goal_inbox" (
    "goalId" TEXT NOT NULL,
    "seq" BIGINT NOT NULL,
    "sourceId" TEXT NOT NULL,
    "epoch" BIGINT NOT NULL,
    "generation" BIGINT NOT NULL,
    "eventKey" TEXT NOT NULL,
    "kind" TEXT NOT NULL,
    "inputRef" TEXT,
    "payloadHash" TEXT NOT NULL,
    "sourceVersion" BIGINT,
    "receivedAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "state" TEXT NOT NULL,
    "batchId" TEXT,

    CONSTRAINT "goal_inbox_pkey" PRIMARY KEY ("goalId", "seq"),
    CONSTRAINT "goal_inbox_generation_check" CHECK ("generation" > 0),
    CONSTRAINT "goal_inbox_eventKey_check" CHECK (octet_length("eventKey") BETWEEN 1 AND 192),
    CONSTRAINT "goal_inbox_state_check" CHECK ("state" IN ('gap', 'ready', 'attached', 'applied', 'obsolete', 'held', 'quarantined')),
    CONSTRAINT "goal_inbox_attached_check" CHECK ("state" <> 'attached' OR "batchId" IS NOT NULL)
);

-- An event is delivered under one binding of a source: the same key under another binding is
-- another event, and under one binding it is kept once.
CREATE UNIQUE INDEX "goal_inbox_goalId_sourceId_epoch_eventKey_key" ON "goal_inbox"("goalId", "sourceId", "epoch", "eventKey");
-- The ready sweep reads the next ready events of a goal in arrival order; other states stay out.
CREATE INDEX "goal_inbox_unbound_idx" ON "goal_inbox"("goalId", "seq") WHERE "state" = 'ready';
-- The events of a batch are read by goal and batch; an event without a batch stays out.
CREATE INDEX "goal_inbox_batch_events_idx" ON "goal_inbox"("goalId", "batchId") WHERE "batchId" IS NOT NULL;
-- Among the live events of one binding of a source a version is held once; a quarantined or
-- obsolete event keeps its version out of the way of the event that replaces it. An appended
-- stream has no version.
CREATE UNIQUE INDEX "goal_inbox_version_event_idx" ON "goal_inbox"("goalId", "sourceId", "epoch", "sourceVersion")
  WHERE "sourceVersion" IS NOT NULL AND "state" NOT IN ('quarantined', 'obsolete');

-- An event belongs to its goal directly and names a source of that goal, and it follows both. A
-- goal that goes takes its events with it twice, by its own key and through its sources: the
-- cascades of one delete run in the order their triggers were created, so without the direct key
-- the check of the batch key below can run before a cascade through a source has removed the rows
-- that name a batch. The composite key of a batch refuses a batch of another goal, and a batch
-- that still has events attached is not deleted on its own.
ALTER TABLE "goal_inbox" ADD CONSTRAINT "goal_inbox_goalId_fkey" FOREIGN KEY ("goalId") REFERENCES "goals"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "goal_inbox" ADD CONSTRAINT "goal_inbox_goalId_sourceId_fkey" FOREIGN KEY ("goalId", "sourceId") REFERENCES "goal_sources"("goalId", "sourceId") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "goal_inbox" ADD CONSTRAINT "goal_inbox_goalId_batchId_fkey" FOREIGN KEY ("goalId", "batchId") REFERENCES "goal_batches"("goalId", "batchId") ON DELETE NO ACTION ON UPDATE CASCADE;

ALTER TABLE "goal_inbox" ENABLE ROW LEVEL SECURITY;
-- A system context on the runtime login receives events and moves them through their states.
CREATE POLICY "goal_inbox_system" ON "goal_inbox" USING ((SELECT app_rls_bypass()));
-- An event is read by whoever may read its goal, through the policies on goals. The request role
-- has no policy for a write: reaching no row is how its update and delete end.
CREATE POLICY "goal_inbox_read" ON "goal_inbox" FOR SELECT
  USING (EXISTS (SELECT 1 FROM public.goals g WHERE g.id = "goalId"));

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'rakazo_app') THEN
    GRANT SELECT, INSERT, UPDATE, DELETE ON "goal_inbox" TO rakazo_app;
  END IF;
END $$;
