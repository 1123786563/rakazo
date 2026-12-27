-- The existing system-only insert and select policies apply to the sealed proof.
-- Keep legacy rows nullable. The existing restrictive UPDATE policy prevents backfill.
ALTER TABLE goal_delivery_attempt_bindings
  ADD COLUMN "destinationProof" TEXT,
  ADD CONSTRAINT goal_delivery_destination_proof_format
    CHECK ("destinationProof" IS NULL OR "destinationProof" LIKE 'rkz1:%');
