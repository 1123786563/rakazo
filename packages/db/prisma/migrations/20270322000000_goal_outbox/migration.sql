-- Additive: older releases never read goal_outbox.
-- A row is one delivery of one result of a goal to one recipient on one channel. The goal, the
-- result's key, the recipient and the channel tell deliveries apart: the same result reaches the
-- owner in the app and a chat outside as two rows, and each ends by its own receipt. The
-- generation, the grant epoch and the content digest are those the delivery was staged with;
-- what changes afterwards is how the delivery ends.
CREATE TABLE "goal_outbox" (
    "goalId" TEXT NOT NULL,
    "deliveryKey" TEXT NOT NULL,
    "recipientKey" TEXT NOT NULL,
    "channel" TEXT NOT NULL,
    "generation" BIGINT NOT NULL,
    "grantEpoch" BIGINT NOT NULL,
    "actionId" TEXT,
    "bodyRef" TEXT,
    "payloadHash" TEXT NOT NULL,
    "notBefore" TIMESTAMPTZ(3) NOT NULL,
    "state" TEXT NOT NULL,
    "attempt" BIGINT NOT NULL DEFAULT 0,
    "leaseUntil" TIMESTAMPTZ(3),
    "receiptRef" TEXT,

    CONSTRAINT "goal_outbox_pkey" PRIMARY KEY ("goalId", "deliveryKey", "recipientKey", "channel"),
    CONSTRAINT "goal_outbox_state_check" CHECK ("state" IN (
      'pending', 'deferred', 'sending', 'accepted', 'confirmed', 'cancelled', 'uncertain', 'failed')),
    CONSTRAINT "goal_outbox_generation_check" CHECK ("generation" > 0),
    CONSTRAINT "goal_outbox_grantEpoch_check" CHECK ("grantEpoch" > 0),
    CONSTRAINT "goal_outbox_attempt_check" CHECK ("attempt" >= 0),
    -- A delivery that is being sent is held under a lease, and one the channel took carries its
    -- receipt: a row never claims a send it does not hold or an acceptance it cannot show.
    CONSTRAINT "goal_outbox_sending_check" CHECK ("state" <> 'sending' OR "leaseUntil" IS NOT NULL),
    CONSTRAINT "goal_outbox_receipt_check" CHECK (
      "state" NOT IN ('accepted', 'confirmed') OR "receiptRef" IS NOT NULL),
    -- A send that leaves the product is staged on the external channel and names the action that
    -- authorized it; the channel record of the handoff says which channel carries it. A delivery
    -- inside the product, such as the owner's copy of a result, names no action.
    CONSTRAINT "goal_outbox_external_check" CHECK ("channel" <> 'external' OR "actionId" IS NOT NULL),
    -- A destination, a channel, a digest, a body reference or a receipt is a value, never blank.
    CONSTRAINT "goal_outbox_deliveryKey_check" CHECK (btrim("deliveryKey") <> ''),
    CONSTRAINT "goal_outbox_recipientKey_check" CHECK (btrim("recipientKey") <> ''),
    CONSTRAINT "goal_outbox_channel_check" CHECK (btrim("channel") <> ''),
    CONSTRAINT "goal_outbox_payloadHash_check" CHECK (btrim("payloadHash") <> ''),
    CONSTRAINT "goal_outbox_bodyRef_check" CHECK ("bodyRef" IS NULL OR btrim("bodyRef") <> ''),
    CONSTRAINT "goal_outbox_receiptRef_check" CHECK ("receiptRef" IS NULL OR btrim("receiptRef") <> '')
);

-- The delivery sweep reads what is still to be sent, earliest first; a row that was sent,
-- cancelled or is waiting on a reconciliation stays out.
CREATE INDEX "goal_outbox_due_idx" ON "goal_outbox"("notBefore", "goalId")
  WHERE "state" IN ('pending', 'deferred');

-- A delivery belongs to its goal and goes with it.
ALTER TABLE "goal_outbox" ADD CONSTRAINT "goal_outbox_goalId_fkey" FOREIGN KEY ("goalId") REFERENCES "goals"("id") ON DELETE CASCADE ON UPDATE CASCADE;
-- A delivery that names an action names an action of its own goal: the composite key makes an
-- action of another goal impossible. The action stays while a delivery cites it, so the receipt
-- keeps the approval it was sent under; with the goal they go together.
ALTER TABLE "goal_outbox" ADD CONSTRAINT "goal_outbox_goalId_actionId_fkey" FOREIGN KEY ("goalId", "actionId") REFERENCES "goal_actions"("goalId", "actionId") ON UPDATE CASCADE;

ALTER TABLE "goal_outbox" ENABLE ROW LEVEL SECURITY;
-- A system context on the runtime login stages deliveries and moves them through their states.
CREATE POLICY "goal_outbox_system" ON "goal_outbox" USING ((SELECT app_rls_bypass()));
-- A delivery is read by whoever may read its goal, through the policies on goals. The request
-- role has no policy for a write: its insert fails the system policy's check, and its update
-- reaches no row.
CREATE POLICY "goal_outbox_read" ON "goal_outbox" FOR SELECT
  USING (EXISTS (SELECT 1 FROM public.goals g WHERE g.id = "goalId"));
-- Nothing on the runtime login removes a delivery directly, not even a system context: the
-- provisioner grants the command on every public table. A delivery is the record of what was
-- sent and under which receipt, so its rows go when their goal goes, through the cascade above.
-- Retention and erasure open it from a later migration.
CREATE POLICY "goal_outbox_no_delete" ON "goal_outbox" AS RESTRICTIVE FOR DELETE USING (false);

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'rakazo_app') THEN
    GRANT SELECT, INSERT, UPDATE ON "goal_outbox" TO rakazo_app;
  END IF;
END $$;
