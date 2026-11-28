-- 1) Two built-in deduction lists per company
-- ------------------------------------------------------------
-- Every company always has "سلف" (advances) and "مديونيات سابقة" (debts
-- carried over) — created on demand by the app, never deletable. Any other
-- list the admin adds is 'custom'.
ALTER TABLE public.payroll_deduction_lists
  ADD COLUMN kind text NOT NULL DEFAULT 'custom'
    CHECK (kind IN ('advance', 'debt', 'custom'));
CREATE UNIQUE INDEX payroll_deduction_lists_fixed_kind_uk
  ON public.payroll_deduction_lists(company_id, kind) WHERE kind <> 'custom';

-- 2) Negative salaries carried over as debt
-- ------------------------------------------------------------
-- An entry is now either a 'deduct' (taken from the rider's salary that
-- month — lowers what they owe) or a 'carryover' (that month's salary came
-- out negative, so the shortfall is added to their debt — raises what they
-- owe, to be deducted in a later month). Both can exist for the same rider
-- and month, so the kind joins the primary key.
ALTER TABLE public.payroll_deduction_entries
  ADD COLUMN kind text NOT NULL DEFAULT 'deduct'
    CHECK (kind IN ('deduct', 'carryover'));
ALTER TABLE public.payroll_deduction_entries
  DROP CONSTRAINT payroll_deduction_entries_pkey;
ALTER TABLE public.payroll_deduction_entries
  ADD PRIMARY KEY (row_id, year, month, kind);
