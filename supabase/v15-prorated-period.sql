-- ============================================================================
-- v15: What a prorated month actually covers
-- A prorated payment can now say which days it covers and what rent was owed
-- for that short month, so the month is measured against the prorated figure
-- instead of a full month's rent. Without this the app has no way to know a
-- part month was agreed, and shows the month as underpaid.
--
--   period_start / period_end — the days this payment covers (inclusive)
--   prorated_rent             — rent owed for that month, fixed at entry time
--                               so a later rent change doesn't rewrite history
--
-- All three are nullable and only set on prorated rows; every existing payment
-- is untouched and keeps behaving exactly as before. Additive and idempotent.
-- ============================================================================

ALTER TABLE payments
  ADD COLUMN IF NOT EXISTS period_start DATE,
  ADD COLUMN IF NOT EXISTS period_end DATE,
  ADD COLUMN IF NOT EXISTS prorated_rent NUMERIC(10,2);

-- A period must not run backwards, and the stated rent must be positive.
ALTER TABLE payments
  DROP CONSTRAINT IF EXISTS payments_period_order_check;

ALTER TABLE payments
  ADD CONSTRAINT payments_period_order_check
  CHECK (period_start IS NULL OR period_end IS NULL OR period_end >= period_start);

ALTER TABLE payments
  DROP CONSTRAINT IF EXISTS payments_prorated_rent_check;

ALTER TABLE payments
  ADD CONSTRAINT payments_prorated_rent_check
  CHECK (prorated_rent IS NULL OR prorated_rent > 0);
