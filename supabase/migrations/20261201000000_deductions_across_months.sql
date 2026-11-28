-- Company deductions become month-independent
-- ------------------------------------------------------------
-- A deduction list (سلف، مديونيات…) is now just a name + each rider's total
-- balance, uploaded once. Each month's salary page then chooses which lists
-- to apply that month (none, one, or several) and how much — a percent of
-- what's still owed, or a per-rider amount typed by hand. What's still owed
-- (the "remaining") is the balance minus every amount deducted in any month,
-- so it carries forward on its own without re-uploading a sheet.

-- Lists no longer belong to a month. Old month/year values stay as-is but
-- are no longer read.
ALTER TABLE public.payroll_deduction_lists
  ALTER COLUMN month DROP NOT NULL,
  ALTER COLUMN year DROP NOT NULL;

-- The per-rider amount now lives per month (payroll_deduction_entries).
ALTER TABLE public.payroll_deduction_rows
  DROP COLUMN deduct_override;

-- "Apply this list in this month", with the percent used for the automatic
-- amount (NULL = deduct everything still owed).
CREATE TABLE public.payroll_deduction_months (
  list_id uuid NOT NULL REFERENCES public.payroll_deduction_lists(id) ON DELETE CASCADE,
  company_id uuid NOT NULL REFERENCES public.companies(id) ON DELETE CASCADE,
  month smallint NOT NULL CHECK (month BETWEEN 1 AND 12),
  year smallint NOT NULL CHECK (year BETWEEN 2000 AND 2100),
  percent numeric CHECK (percent IS NULL OR (percent >= 0 AND percent <= 100)),
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (list_id, year, month)
);
CREATE INDEX payroll_deduction_months_company_period_idx
  ON public.payroll_deduction_months(company_id, year, month);

-- The amount actually deducted from one rider in one month. is_manual marks
-- an amount the admin typed — re-applying the month's percent never
-- overwrites it.
CREATE TABLE public.payroll_deduction_entries (
  row_id uuid NOT NULL REFERENCES public.payroll_deduction_rows(id) ON DELETE CASCADE,
  list_id uuid NOT NULL REFERENCES public.payroll_deduction_lists(id) ON DELETE CASCADE,
  company_id uuid NOT NULL REFERENCES public.companies(id) ON DELETE CASCADE,
  month smallint NOT NULL CHECK (month BETWEEN 1 AND 12),
  year smallint NOT NULL CHECK (year BETWEEN 2000 AND 2100),
  amount numeric NOT NULL,
  is_manual boolean NOT NULL DEFAULT false,
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (row_id, year, month)
);
CREATE INDEX payroll_deduction_entries_list_idx ON public.payroll_deduction_entries(list_id);

GRANT SELECT, INSERT, UPDATE, DELETE ON public.payroll_deduction_months TO authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.payroll_deduction_entries TO authenticated;
GRANT ALL ON public.payroll_deduction_months TO service_role;
GRANT ALL ON public.payroll_deduction_entries TO service_role;
ALTER TABLE public.payroll_deduction_months ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.payroll_deduction_entries ENABLE ROW LEVEL SECURITY;

CREATE POLICY "Admins manage own company payroll deduction months" ON public.payroll_deduction_months
FOR ALL TO authenticated
USING (
  public.is_super_admin(auth.uid())
  OR (company_id = public.get_user_company(auth.uid()) AND public.is_company_active(company_id))
)
WITH CHECK (
  public.is_super_admin(auth.uid())
  OR (company_id = public.get_user_company(auth.uid()) AND public.is_company_active(company_id))
);
CREATE POLICY "Admins manage own company payroll deduction entries" ON public.payroll_deduction_entries
FOR ALL TO authenticated
USING (
  public.is_super_admin(auth.uid())
  OR (company_id = public.get_user_company(auth.uid()) AND public.is_company_active(company_id))
)
WITH CHECK (
  public.is_super_admin(auth.uid())
  OR (company_id = public.get_user_company(auth.uid()) AND public.is_company_active(company_id))
);

CREATE POLICY "Staff read own company payroll deduction months" ON public.payroll_deduction_months
FOR SELECT TO authenticated
USING (
  public.get_member_role(auth.uid()) = 'user'
  AND public.get_member_invoices_access(auth.uid()) IN ('view', 'full')
  AND company_id = public.get_member_company(auth.uid())
);
CREATE POLICY "Full-access staff manage own company payroll deduction months"
ON public.payroll_deduction_months
FOR ALL TO authenticated
USING (
  public.get_member_role(auth.uid()) = 'user'
  AND public.get_member_invoices_access(auth.uid()) = 'full'
  AND company_id = public.get_member_company(auth.uid())
)
WITH CHECK (
  public.get_member_role(auth.uid()) = 'user'
  AND public.get_member_invoices_access(auth.uid()) = 'full'
  AND company_id = public.get_member_company(auth.uid())
);
CREATE POLICY "Staff read own company payroll deduction entries" ON public.payroll_deduction_entries
FOR SELECT TO authenticated
USING (
  public.get_member_role(auth.uid()) = 'user'
  AND public.get_member_invoices_access(auth.uid()) IN ('view', 'full')
  AND company_id = public.get_member_company(auth.uid())
);
CREATE POLICY "Full-access staff manage own company payroll deduction entries"
ON public.payroll_deduction_entries
FOR ALL TO authenticated
USING (
  public.get_member_role(auth.uid()) = 'user'
  AND public.get_member_invoices_access(auth.uid()) = 'full'
  AND company_id = public.get_member_company(auth.uid())
)
WITH CHECK (
  public.get_member_role(auth.uid()) = 'user'
  AND public.get_member_invoices_access(auth.uid()) = 'full'
  AND company_id = public.get_member_company(auth.uid())
);

CREATE POLICY "Company plan gates payroll deduction months read" ON public.payroll_deduction_months
AS RESTRICTIVE FOR SELECT TO authenticated
USING (
  public.is_super_admin(auth.uid())
  OR public.get_company_plan_invoices_access(company_id) IN ('view', 'full')
);
CREATE POLICY "Company plan gates payroll deduction months insert" ON public.payroll_deduction_months
AS RESTRICTIVE FOR INSERT TO authenticated
WITH CHECK (
  public.is_super_admin(auth.uid())
  OR public.get_company_plan_invoices_access(company_id) = 'full'
);
CREATE POLICY "Company plan gates payroll deduction months update" ON public.payroll_deduction_months
AS RESTRICTIVE FOR UPDATE TO authenticated
USING (
  public.is_super_admin(auth.uid())
  OR public.get_company_plan_invoices_access(company_id) = 'full'
);
CREATE POLICY "Company plan gates payroll deduction months delete" ON public.payroll_deduction_months
AS RESTRICTIVE FOR DELETE TO authenticated
USING (
  public.is_super_admin(auth.uid())
  OR public.get_company_plan_invoices_access(company_id) = 'full'
);
CREATE POLICY "Company plan gates payroll deduction entries read" ON public.payroll_deduction_entries
AS RESTRICTIVE FOR SELECT TO authenticated
USING (
  public.is_super_admin(auth.uid())
  OR public.get_company_plan_invoices_access(company_id) IN ('view', 'full')
);
CREATE POLICY "Company plan gates payroll deduction entries insert" ON public.payroll_deduction_entries
AS RESTRICTIVE FOR INSERT TO authenticated
WITH CHECK (
  public.is_super_admin(auth.uid())
  OR public.get_company_plan_invoices_access(company_id) = 'full'
);
CREATE POLICY "Company plan gates payroll deduction entries update" ON public.payroll_deduction_entries
AS RESTRICTIVE FOR UPDATE TO authenticated
USING (
  public.is_super_admin(auth.uid())
  OR public.get_company_plan_invoices_access(company_id) = 'full'
);
CREATE POLICY "Company plan gates payroll deduction entries delete" ON public.payroll_deduction_entries
AS RESTRICTIVE FOR DELETE TO authenticated
USING (
  public.is_super_admin(auth.uid())
  OR public.get_company_plan_invoices_access(company_id) = 'full'
);
