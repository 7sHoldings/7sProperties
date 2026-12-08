-- Who actually paid a build cost.
--
-- The owner buys some things directly -- permits, tiles, a tree crew -- and
-- the builder buys the rest out of the advances handed to him. Both are what
-- the house cost, but only the builder's share can be set against the money
-- he was given. Without this the reconciliation compares his advances to the
-- owner's spending too, and makes him look further behind than he is.
--
-- Additive and idempotent: existing rows default to 'owner', which is what a
-- hand-entered row almost always is. The import marks its own rows 'builder'.

ALTER TABLE public.construction_expenses
  ADD COLUMN IF NOT EXISTS paid_by TEXT NOT NULL DEFAULT 'owner';

ALTER TABLE public.construction_expenses
  DROP CONSTRAINT IF EXISTS construction_expenses_paid_by_check;

ALTER TABLE public.construction_expenses
  ADD CONSTRAINT construction_expenses_paid_by_check
  CHECK (paid_by IN ('owner', 'builder'));

CREATE INDEX IF NOT EXISTS construction_expenses_paid_by_idx
  ON public.construction_expenses (project_id, paid_by);
