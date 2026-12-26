-- Additive: previous writers omit displayTitleCiphertext, so existing rows and new goals keep
-- SQL NULL. The table's existing GRANTs and row policies already cover the new column.
ALTER TABLE "goals"
  ADD COLUMN "displayTitleCiphertext" TEXT;
