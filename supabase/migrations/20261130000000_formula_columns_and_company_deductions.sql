-- 1) Calculated invoice columns
-- ------------------------------------------------------------
-- A column whose value is computed per rider from two operands (another
-- column or a fixed number) and one operator — e.g. "سعر الطلب" = "إجمالي
-- الطلبات" ÷ "عدد الطلبات", then "سعر بعد العمولة" = "سعر الطلب" − 1, then
-- "الإجمالي الجديد" = "سعر بعد العمولة" × "عدد الطلبات". Never stored per
-- row: always recomputed from the current values, so editing a source cell
-- updates every calculated column that depends on it.
--   formula = {"a": {"kind": "column", "column": "…"} | {"kind": "number", "value": 1},
--              "op": "+" | "-" | "*" | "/",
--              "b": …same shape as a…}
ALTER TABLE public.payroll_invoice_columns
  ADD COLUMN formula jsonb;

-- 2) Company deductions (سلف، مديونيات، بنزين، …)
-- ------------------------------------------------------------
-- One named list per month, separate from the platform invoices. Each rider
-- row carries the outstanding balance uploaded from a sheet; what actually
-- gets deducted this month is either the admin's own per-rider amount
-- (deduct_override) or, failing that, `percent` of the balance (or the whole
-- balance when no percent is set). The month summary subtracts it from the
-- rider's net, and editing it there writes the same deduct_override shown on
-- the list's own page.
CREATE TABLE public.payroll_deduction_lists (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id uuid NOT NULL REFERENCES public.companies(id) ON DELETE CASCADE,
  month smallint NOT NULL CHECK (month BETWEEN 1 AND 12),
  year smallint NOT NULL CHECK (year BETWEEN 2000 AND 2100),
  name text NOT NULL,
  percent numeric CHECK (percent IS NULL OR (percent >= 0 AND percent <= 100)),
  created_by uuid,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX payroll_deduction_lists_company_period_idx
  ON public.payroll_deduction_lists(company_id, year, month);

CREATE TABLE public.payroll_deduction_rows (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  list_id uuid NOT NULL REFERENCES public.payroll_deduction_lists(id) ON DELETE CASCADE,
  company_id uuid NOT NULL REFERENCES public.companies(id) ON DELETE CASCADE,
  rider_id uuid REFERENCES public.riders(id) ON DELETE SET NULL,
  -- Raw Iqama/ID as on the sheet — the only identity an unmatched row has.
  matched_key text NOT NULL,
  balance numeric NOT NULL DEFAULT 0,
  deduct_override numeric,
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX payroll_deduction_rows_list_idx ON public.payroll_deduction_rows(list_id);
CREATE UNIQUE INDEX payroll_deduction_rows_rider_uk
  ON public.payroll_deduction_rows(list_id, rider_id) WHERE rider_id IS NOT NULL;

GRANT SELECT, INSERT, UPDATE, DELETE ON public.payroll_deduction_lists TO authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.payroll_deduction_rows TO authenticated;
GRANT ALL ON public.payroll_deduction_lists TO service_role;
GRANT ALL ON public.payroll_deduction_rows TO service_role;
ALTER TABLE public.payroll_deduction_lists ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.payroll_deduction_rows ENABLE ROW LEVEL SECURITY;

-- Same three layers as payroll_invoices (admins, tiered staff, plan ceiling).
CREATE POLICY "Admins manage own company payroll deduction lists" ON public.payroll_deduction_lists
FOR ALL TO authenticated
USING (
  public.is_super_admin(auth.uid())
  OR (company_id = public.get_user_company(auth.uid()) AND public.is_company_active(company_id))
)
WITH CHECK (
  public.is_super_admin(auth.uid())
  OR (company_id = public.get_user_company(auth.uid()) AND public.is_company_active(company_id))
);
CREATE POLICY "Admins manage own company payroll deduction rows" ON public.payroll_deduction_rows
FOR ALL TO authenticated
USING (
  public.is_super_admin(auth.uid())
  OR (company_id = public.get_user_company(auth.uid()) AND public.is_company_active(company_id))
)
WITH CHECK (
  public.is_super_admin(auth.uid())
  OR (company_id = public.get_user_company(auth.uid()) AND public.is_company_active(company_id))
);

CREATE POLICY "Staff read own company payroll deduction lists" ON public.payroll_deduction_lists
FOR SELECT TO authenticated
USING (
  public.get_member_role(auth.uid()) = 'user'
  AND public.get_member_invoices_access(auth.uid()) IN ('view', 'full')
  AND company_id = public.get_member_company(auth.uid())
);
CREATE POLICY "Full-access staff manage own company payroll deduction lists"
ON public.payroll_deduction_lists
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
CREATE POLICY "Staff read own company payroll deduction rows" ON public.payroll_deduction_rows
FOR SELECT TO authenticated
USING (
  public.get_member_role(auth.uid()) = 'user'
  AND public.get_member_invoices_access(auth.uid()) IN ('view', 'full')
  AND company_id = public.get_member_company(auth.uid())
);
CREATE POLICY "Full-access staff manage own company payroll deduction rows"
ON public.payroll_deduction_rows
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

CREATE POLICY "Company plan gates payroll deduction lists read" ON public.payroll_deduction_lists
AS RESTRICTIVE FOR SELECT TO authenticated
USING (
  public.is_super_admin(auth.uid())
  OR public.get_company_plan_invoices_access(company_id) IN ('view', 'full')
);
CREATE POLICY "Company plan gates payroll deduction lists insert" ON public.payroll_deduction_lists
AS RESTRICTIVE FOR INSERT TO authenticated
WITH CHECK (
  public.is_super_admin(auth.uid())
  OR public.get_company_plan_invoices_access(company_id) = 'full'
);
CREATE POLICY "Company plan gates payroll deduction lists update" ON public.payroll_deduction_lists
AS RESTRICTIVE FOR UPDATE TO authenticated
USING (
  public.is_super_admin(auth.uid())
  OR public.get_company_plan_invoices_access(company_id) = 'full'
);
CREATE POLICY "Company plan gates payroll deduction lists delete" ON public.payroll_deduction_lists
AS RESTRICTIVE FOR DELETE TO authenticated
USING (
  public.is_super_admin(auth.uid())
  OR public.get_company_plan_invoices_access(company_id) = 'full'
);
CREATE POLICY "Company plan gates payroll deduction rows read" ON public.payroll_deduction_rows
AS RESTRICTIVE FOR SELECT TO authenticated
USING (
  public.is_super_admin(auth.uid())
  OR public.get_company_plan_invoices_access(company_id) IN ('view', 'full')
);
CREATE POLICY "Company plan gates payroll deduction rows insert" ON public.payroll_deduction_rows
AS RESTRICTIVE FOR INSERT TO authenticated
WITH CHECK (
  public.is_super_admin(auth.uid())
  OR public.get_company_plan_invoices_access(company_id) = 'full'
);
CREATE POLICY "Company plan gates payroll deduction rows update" ON public.payroll_deduction_rows
AS RESTRICTIVE FOR UPDATE TO authenticated
USING (
  public.is_super_admin(auth.uid())
  OR public.get_company_plan_invoices_access(company_id) = 'full'
);
CREATE POLICY "Company plan gates payroll deduction rows delete" ON public.payroll_deduction_rows
AS RESTRICTIVE FOR DELETE TO authenticated
USING (
  public.is_super_admin(auth.uid())
  OR public.get_company_plan_invoices_access(company_id) = 'full'
);
