-- Additive: older releases never read goal_actions.
CREATE TABLE "goal_actions" (
    "goalId" TEXT NOT NULL,
    "actionId" TEXT NOT NULL,
    "batchId" TEXT NOT NULL,
    "effectId" TEXT,
    "requestHash" TEXT NOT NULL,
    "intentRef" TEXT,
    "grantEpoch" BIGINT NOT NULL,
    "connectionVersion" BIGINT NOT NULL,
    "expiresAt" TIMESTAMPTZ(3) NOT NULL,
    "waitMessageId" TEXT,
    "state" TEXT NOT NULL,
    "attempt" BIGINT NOT NULL DEFAULT 0,
    "receiptRef" TEXT,

    CONSTRAINT "goal_actions_pkey" PRIMARY KEY ("goalId", "actionId"),
    CONSTRAINT "goal_actions_state_check" CHECK ("state" IN (
      'pending', 'approved', 'denied', 'expired', 'invalidated', 'sending', 'confirmed', 'uncertain', 'failed')),
    -- A pending action waits for an answer on a real card, to a deadline, on frozen input and a
    -- preview reference. The input digest and the deadline are NOT NULL columns of every action.
    CONSTRAINT "goal_actions_pending_check" CHECK (
      "state" <> 'pending' OR ("waitMessageId" IS NOT NULL AND "intentRef" IS NOT NULL)),
    CONSTRAINT "goal_actions_confirmed_check" CHECK ("state" <> 'confirmed' OR "receiptRef" IS NOT NULL),
    CONSTRAINT "goal_actions_attempt_check" CHECK ("attempt" >= 0),
    -- A card, preview, input digest or receipt is a value, never blank text.
    CONSTRAINT "goal_actions_request_hash_check" CHECK (btrim("requestHash") <> ''),
    CONSTRAINT "goal_actions_waitMessageId_check" CHECK ("waitMessageId" IS NULL OR btrim("waitMessageId") <> ''),
    CONSTRAINT "goal_actions_intentRef_check" CHECK ("intentRef" IS NULL OR btrim("intentRef") <> ''),
    CONSTRAINT "goal_actions_receiptRef_check" CHECK ("receiptRef" IS NULL OR btrim("receiptRef") <> '')
);

-- One external effect belongs to at most one action. An action names no effect until it is sent,
-- and only a null is allowed more than once.
CREATE UNIQUE INDEX "goal_actions_effectId_key" ON "goal_actions"("effectId");
-- The card a member answers names its action back: one card waits on one action.
CREATE UNIQUE INDEX "goal_actions_waitMessageId_key" ON "goal_actions"("waitMessageId");
-- The deadline sweep reads pending actions by their deadline; a decided action leaves the index.
CREATE INDEX "goal_actions_pending_expiry_idx" ON "goal_actions"("expiresAt") WHERE "state" = 'pending';

-- An action belongs to a batch of its own goal: the composite key makes a batch of another goal
-- impossible. A goal or a batch that goes takes its actions with it. An effect that goes leaves
-- the action without its reference.
ALTER TABLE "goal_actions" ADD CONSTRAINT "goal_actions_goalId_batchId_fkey" FOREIGN KEY ("goalId", "batchId") REFERENCES "goal_batches"("goalId", "batchId") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "goal_actions" ADD CONSTRAINT "goal_actions_effectId_fkey" FOREIGN KEY ("effectId") REFERENCES "external_effects"("id") ON DELETE SET NULL ON UPDATE CASCADE;

ALTER TABLE "goal_actions" ENABLE ROW LEVEL SECURITY;
-- A system context on the runtime login writes and decides actions.
CREATE POLICY "goal_actions_system" ON "goal_actions" USING ((SELECT app_rls_bypass()));
-- An action is read by whoever may read its goal, through the policies on goals. The request role
-- has no policy for a write: reaching no row is how its update and delete end.
CREATE POLICY "goal_actions_read" ON "goal_actions" FOR SELECT
  USING (EXISTS (SELECT 1 FROM public.goals g WHERE g.id = "goalId"));

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'rakazo_app') THEN
    GRANT SELECT, INSERT, UPDATE, DELETE ON "goal_actions" TO rakazo_app;
  END IF;
END $$;

-- An action may name only an effect of the run of its own batch: an effect number of another
-- goal, or of another run of the same chat, is refused. A foreign key cannot say that: an effect
-- records its run, and only the batch says which run is the goal's. Shared locks on the batch and
-- the effect make a writer of those rows wait and then read what the other committed. The trigger
-- runs as the owner and searches only the system catalogs, then the temporary schema: a trigger
-- sees what its caller may read.
CREATE FUNCTION goal_action_effect_in_batch_run() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
DECLARE
  batch_run text;
  effect_run text;
BEGIN
  IF NEW."effectId" IS NULL THEN
    RETURN NEW;
  END IF;

  SELECT "runId"
  INTO batch_run
  FROM public.goal_batches
  WHERE "goalId" = NEW."goalId" AND "batchId" = NEW."batchId"
  FOR SHARE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'A goal action needs a batch of its own goal'
      USING ERRCODE = '23503';
  END IF;

  SELECT "runId"
  INTO effect_run
  FROM public.external_effects
  WHERE "id" = NEW."effectId"
  FOR SHARE;
  IF NOT FOUND OR batch_run IS NULL OR effect_run IS DISTINCT FROM batch_run THEN
    RAISE EXCEPTION 'A goal action may bind only an effect of its own batch''s run'
      USING ERRCODE = '23503';
  END IF;

  RETURN NEW;
END;
$$;
CREATE TRIGGER goal_action_effect_in_batch_run
  BEFORE INSERT OR UPDATE OF "effectId", "goalId", "batchId" ON "goal_actions"
  FOR EACH ROW EXECUTE FUNCTION goal_action_effect_in_batch_run();

-- The server decides which card, input, preview, epochs and deadline an action number names. Once
-- written, that binding stays: an answer that names an action number cannot carry other content.
-- What may change is how the action ends: its state, its attempts and its receipt, and its effect
-- reference. An action takes a reference while it has none. Once it names an effect, the reference
-- goes only to null, and only when the effect itself is gone, which is when the foreign key clears
-- it; the effect gone, another may be named. The old effect is looked up as the caller may see it:
-- a tenant reaches no action to update, and a system context sees all. Which run an effect belongs
-- to and which run a batch names are judged when an action binds
-- (goal_action_effect_in_batch_run); a later change to either row is not this table's to refuse.
CREATE FUNCTION goal_action_binding_is_frozen() RETURNS trigger AS $$
BEGIN
  IF (NEW."goalId", NEW."actionId", NEW."batchId", NEW."requestHash", NEW."intentRef",
      NEW."grantEpoch", NEW."connectionVersion", NEW."expiresAt", NEW."waitMessageId")
     IS DISTINCT FROM
     (OLD."goalId", OLD."actionId", OLD."batchId", OLD."requestHash", OLD."intentRef",
      OLD."grantEpoch", OLD."connectionVersion", OLD."expiresAt", OLD."waitMessageId")
     OR (OLD."effectId" IS NOT NULL AND NEW."effectId" IS DISTINCT FROM OLD."effectId"
         AND NOT (NEW."effectId" IS NULL AND NOT EXISTS (
           SELECT 1 FROM public.external_effects WHERE "id" = OLD."effectId"))) THEN
    RAISE EXCEPTION 'A goal action keeps the binding it was written with';
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER goal_action_binding_is_frozen
  BEFORE UPDATE ON "goal_actions"
  FOR EACH ROW EXECUTE FUNCTION goal_action_binding_is_frozen();

-- Trigger functions only run from their triggers, which do not check EXECUTE.
REVOKE EXECUTE ON FUNCTION goal_action_effect_in_batch_run() FROM PUBLIC;
