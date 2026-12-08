-- ============================================================================
-- v16: Tell a build cost apart from money paid to the builder
-- An advance or draw paid TO the builder is not a cost of the build — it is
-- how the build is funded. Recording both as spend counts the same money
-- twice: once as "I paid the builder", once as the materials and labour the
-- builder's own report itemises.
--
-- Keeping both on the project, separated, answers the question the owner
-- actually has: what did this house cost, how much have I handed over, and
-- am I ahead or behind.
--
--   'cost'            — materials, labour, permits: what the house cost
--   'builder_payment' — advances and draws handed to the builder
--
-- Every existing row defaults to 'cost', so nothing is reclassified by this
-- migration and no figure moves until someone changes a row deliberately.
-- Additive and idempotent.
-- ============================================================================

ALTER TABLE construction_expenses
  ADD COLUMN IF NOT EXISTS entry_type TEXT NOT NULL DEFAULT 'cost';

ALTER TABLE construction_expenses
  DROP CONSTRAINT IF EXISTS construction_expenses_entry_type_check;

ALTER TABLE construction_expenses
  ADD CONSTRAINT construction_expenses_entry_type_check
  CHECK (entry_type IN ('cost', 'builder_payment'));

CREATE INDEX IF NOT EXISTS idx_construction_expenses_entry_type
  ON construction_expenses(entry_type);
