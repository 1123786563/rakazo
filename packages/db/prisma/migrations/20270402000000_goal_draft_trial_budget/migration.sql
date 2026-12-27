-- Existing permits stay at zero. Only trusted provisioning may set a trial cap.
ALTER TABLE goal_draft_permits
  ADD COLUMN trial_cap_micros bigint CHECK (trial_cap_micros > 0),
  ADD COLUMN offline_payer_ref text CHECK (
    offline_payer_ref IS NULL OR (offline_payer_ref = space_id AND trial_cap_micros IS NOT NULL)
  );

-- An idle draft records the selected cap without opening a spendable budget window.
ALTER TABLE goals
  ADD COLUMN "draftTrialCapMicros" bigint,
  ADD COLUMN "draftTrialCurrency" text,
  ADD CONSTRAINT goal_draft_trial_budget_pair CHECK (
    ("draftTrialCapMicros" IS NULL AND "draftTrialCurrency" IS NULL)
    OR ("draftTrialCapMicros" IS NOT NULL AND "draftTrialCapMicros" > 0
      AND "draftTrialCurrency" IS NOT NULL AND "draftTrialCurrency" ~ '^[A-Z]{3}$')
  );
