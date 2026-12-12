-- Deductions: where a custom deduction's leftover goes, and dropping it
-- ------------------------------------------------------------
-- 1) Each custom list says what happens to whatever wasn't deducted in a
--    month (e.g. car rent 1600, 1000 deducted → 600 left):
--      'same' — stays owed on the same list, deducted in a later month
--               (the behaviour so far);
--      'debt' — moves to "مديونيات سابقة", together with that month's
--               negative salary, and the list itself is cleared for it.
ALTER TABLE public.payroll_deduction_lists
  ADD COLUMN IF NOT EXISTS leftover_to text NOT NULL DEFAULT 'same'
    CHECK (leftover_to IN ('same', 'debt'));

-- 2) Two more entry kinds, both lowering what's owed on the list WITHOUT
--    being taken from that month's salary:
--      'transfer' — the leftover moved to the debt list (see 'debt' above);
--      'waive'    — the admin removed this deduction from the rider in that
--                   month's salaries: dropped entirely, never carried over.
ALTER TABLE public.payroll_deduction_entries
  DROP CONSTRAINT IF EXISTS payroll_deduction_entries_kind_check;
ALTER TABLE public.payroll_deduction_entries
  ADD CONSTRAINT payroll_deduction_entries_kind_check
    CHECK (kind IN ('deduct', 'carryover', 'transfer', 'waive'));
