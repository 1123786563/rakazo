ALTER TABLE goals ADD COLUMN "draftQuotePermitVersion" bigint
  CHECK ("draftQuotePermitVersion" > 0);
ALTER TABLE routines ADD COLUMN "quoteTrialOnly" boolean NOT NULL DEFAULT false;
