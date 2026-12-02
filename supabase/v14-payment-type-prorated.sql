-- ============================================================================
-- v14: Prorated rent as a payment type
-- A part-month payment (tenant moves in or out mid-month) is rent income, not
-- a deposit, but it is useful to tell it apart from a full month's rent so a
-- short month doesn't read as an underpayment.
--
-- Widens the v13 CHECK from ('rent','deposit') to ('rent','deposit','prorated').
-- No row is read or written: existing payments keep whatever type they have,
-- and the column default stays 'rent'. Applied automatically by
-- .github/workflows/migrate.yml; safe to run more than once.
-- ============================================================================

ALTER TABLE payments
  DROP CONSTRAINT IF EXISTS payments_payment_type_check;

ALTER TABLE payments
  ADD CONSTRAINT payments_payment_type_check
  CHECK (payment_type IN ('rent', 'deposit', 'prorated'));
