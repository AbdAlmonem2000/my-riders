-- Split the single "accounts" permission (invoices_access /
-- plan_invoices_access) into one per page under الحسابات:
--   invoices (الفواتير)       none | view | full   — existing column, unchanged
--   deductions (الخصومات)     none | view | full
--   salaries (الرواتب)        none | view | full
--   deductions report         on / off
-- Same two layers as every other page: the super admin's per-company plan
-- ceiling (plan_*), and the company admin's per-staff grant, intersected.
--
-- Existing companies and staff keep exactly what they could reach before:
-- every new permission starts as a copy of their current invoices access.

-- ============================================================
-- Columns
-- ============================================================
ALTER TABLE public.user_roles
  ADD COLUMN deductions_access text NOT NULL DEFAULT 'none'
    CHECK (deductions_access IN ('none', 'view', 'full')),
  ADD COLUMN salaries_access text NOT NULL DEFAULT 'none'
    CHECK (salaries_access IN ('none', 'view', 'full')),
  ADD COLUMN deductions_report_access boolean NOT NULL DEFAULT false;

UPDATE public.user_roles
SET deductions_access = invoices_access,
    salaries_access = invoices_access,
    deductions_report_access = (invoices_access <> 'none');

ALTER TABLE public.companies
  ADD COLUMN plan_deductions_access text NOT NULL DEFAULT 'none'
    CHECK (plan_deductions_access IN ('none', 'view', 'full')),
  ADD COLUMN plan_salaries_access text NOT NULL DEFAULT 'none'
    CHECK (plan_salaries_access IN ('none', 'view', 'full')),
  ADD COLUMN plan_deductions_report_access boolean NOT NULL DEFAULT false;

UPDATE public.companies
SET plan_deductions_access = plan_invoices_access,
    plan_salaries_access = plan_invoices_access,
    plan_deductions_report_access = (plan_invoices_access <> 'none');

-- ============================================================
-- Lookup functions (same shape as get_member_invoices_access /
-- get_company_plan_invoices_access)
-- ============================================================
CREATE OR REPLACE FUNCTION public.get_member_deductions_access(_user_id uuid)
RETURNS text LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public
AS $$
  SELECT deductions_access FROM public.user_roles
  WHERE user_id = _user_id AND role = 'user' AND company_id IS NOT NULL
    AND _user_id = auth.uid()
  LIMIT 1
$$;
CREATE OR REPLACE FUNCTION public.get_member_salaries_access(_user_id uuid)
RETURNS text LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public
AS $$
  SELECT salaries_access FROM public.user_roles
  WHERE user_id = _user_id AND role = 'user' AND company_id IS NOT NULL
    AND _user_id = auth.uid()
  LIMIT 1
$$;
CREATE OR REPLACE FUNCTION public.get_member_deductions_report_access(_user_id uuid)
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public
AS $$
  SELECT deductions_report_access FROM public.user_roles
  WHERE user_id = _user_id AND role = 'user' AND company_id IS NOT NULL
    AND _user_id = auth.uid()
  LIMIT 1
$$;
CREATE OR REPLACE FUNCTION public.get_company_plan_deductions_access(_company_id uuid)
RETURNS text LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public
AS $$ SELECT plan_deductions_access FROM public.companies WHERE id = _company_id $$;
CREATE OR REPLACE FUNCTION public.get_company_plan_salaries_access(_company_id uuid)
RETURNS text LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public
AS $$ SELECT plan_salaries_access FROM public.companies WHERE id = _company_id $$;
CREATE OR REPLACE FUNCTION public.get_company_plan_deductions_report_access(_company_id uuid)
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public
AS $$ SELECT plan_deductions_report_access FROM public.companies WHERE id = _company_id $$;

REVOKE EXECUTE ON FUNCTION public.get_member_deductions_access(uuid) FROM anon, PUBLIC;
REVOKE EXECUTE ON FUNCTION public.get_member_salaries_access(uuid) FROM anon, PUBLIC;
REVOKE EXECUTE ON FUNCTION public.get_member_deductions_report_access(uuid) FROM anon, PUBLIC;
REVOKE EXECUTE ON FUNCTION public.get_company_plan_deductions_access(uuid) FROM anon, PUBLIC;
REVOKE EXECUTE ON FUNCTION public.get_company_plan_salaries_access(uuid) FROM anon, PUBLIC;
REVOKE EXECUTE ON FUNCTION public.get_company_plan_deductions_report_access(uuid) FROM anon, PUBLIC;
GRANT EXECUTE ON FUNCTION public.get_member_deductions_access(uuid) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.get_member_salaries_access(uuid) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.get_member_deductions_report_access(uuid) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.get_company_plan_deductions_access(uuid) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.get_company_plan_salaries_access(uuid) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.get_company_plan_deductions_report_access(uuid) TO authenticated, service_role;

-- company_admin_list_staff gains the three new columns (return type changes,
-- so DROP + CREATE).
DROP FUNCTION IF EXISTS public.company_admin_list_staff(uuid);
CREATE FUNCTION public.company_admin_list_staff(_company_id uuid)
RETURNS TABLE (
  user_id uuid, email text, display_name text, last_sign_in_at timestamptz,
  allowed_areas text[], allowed_riders uuid[], overview_access boolean, riders_access text,
  riders_delete_access boolean, riders_block_access boolean, riders_create_access boolean,
  reports_access text, documents_access text, letters_access text, notifications_access boolean,
  operating_cards_access boolean, operating_cards_upload_access boolean,
  operating_cards_export_access boolean, operating_cards_delete_access boolean,
  expiry_alerts_access boolean, dashboard_filters_edit_access boolean, invoices_access text,
  deductions_access text, salaries_access text, deductions_report_access boolean,
  created_at timestamptz
)
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, auth
AS $$
BEGIN
  IF public.get_user_company(auth.uid()) IS NULL
     OR public.get_user_company(auth.uid()) != _company_id THEN
    RAISE EXCEPTION 'not authorized';
  END IF;
  RETURN QUERY
  SELECT ur.user_id, u.email::text, ur.display_name, u.last_sign_in_at, ur.allowed_areas,
         ur.allowed_riders, ur.overview_access, ur.riders_access, ur.riders_delete_access,
         ur.riders_block_access, ur.riders_create_access, ur.reports_access, ur.documents_access,
         ur.letters_access, ur.notifications_access, ur.operating_cards_access,
         ur.operating_cards_upload_access, ur.operating_cards_export_access,
         ur.operating_cards_delete_access, ur.expiry_alerts_access,
         ur.dashboard_filters_edit_access, ur.invoices_access, ur.deductions_access,
         ur.salaries_access, ur.deductions_report_access, ur.created_at
  FROM public.user_roles ur
  LEFT JOIN auth.users u ON u.id = ur.user_id
  WHERE ur.role = 'user' AND ur.company_id = _company_id
  ORDER BY ur.created_at DESC;
END;
$$;
REVOKE EXECUTE ON FUNCTION public.company_admin_list_staff(uuid) FROM anon;
GRANT EXECUTE ON FUNCTION public.company_admin_list_staff(uuid) TO authenticated;

-- ============================================================
-- RLS — which page's permission reaches which table
-- ============================================================
-- Invoice tables: written only from the Invoices page, but the Salaries
-- page reads them too (every invoice's net per rider).
-- Summary manual columns: the Salaries page only.
-- Deduction lists/rows: written from the Deductions page; read by
-- Deductions, Salaries and the report.
-- Deduction months/entries: written from the Salaries page (applying a
-- deduction to a month, typed amounts); read by all three.
-- (The automatic negative-salary → debt record is written by the server
-- with the service role after checking salaries access, so it needs no
-- staff write policy on the deduction lists/rows.)

-- ---------- staff (role = 'user') -------------------------------
DROP POLICY IF EXISTS "Staff read own company payroll invoices" ON public.payroll_invoices;
DROP POLICY IF EXISTS "Staff read own company payroll invoice sheets" ON public.payroll_invoice_sheets;
DROP POLICY IF EXISTS "Staff read own company payroll invoice columns" ON public.payroll_invoice_columns;
DROP POLICY IF EXISTS "Staff read own company payroll invoice rows" ON public.payroll_invoice_rows;

CREATE POLICY "Staff read own company payroll invoices" ON public.payroll_invoices
FOR SELECT TO authenticated
USING (
  public.get_member_role(auth.uid()) = 'user'
  AND company_id = public.get_member_company(auth.uid())
  AND (public.get_member_invoices_access(auth.uid()) IN ('view', 'full')
       OR public.get_member_salaries_access(auth.uid()) IN ('view', 'full'))
);
CREATE POLICY "Staff read own company payroll invoice sheets" ON public.payroll_invoice_sheets
FOR SELECT TO authenticated
USING (
  public.get_member_role(auth.uid()) = 'user'
  AND company_id = public.get_member_company(auth.uid())
  AND (public.get_member_invoices_access(auth.uid()) IN ('view', 'full')
       OR public.get_member_salaries_access(auth.uid()) IN ('view', 'full'))
);
CREATE POLICY "Staff read own company payroll invoice columns" ON public.payroll_invoice_columns
FOR SELECT TO authenticated
USING (
  public.get_member_role(auth.uid()) = 'user'
  AND (public.get_member_invoices_access(auth.uid()) IN ('view', 'full')
       OR public.get_member_salaries_access(auth.uid()) IN ('view', 'full'))
  AND EXISTS (
    SELECT 1 FROM public.payroll_invoices pi
    WHERE pi.id = payroll_invoice_columns.invoice_id
      AND pi.company_id = public.get_member_company(auth.uid())
  )
);
CREATE POLICY "Staff read own company payroll invoice rows" ON public.payroll_invoice_rows
FOR SELECT TO authenticated
USING (
  public.get_member_role(auth.uid()) = 'user'
  AND company_id = public.get_member_company(auth.uid())
  AND (public.get_member_invoices_access(auth.uid()) IN ('view', 'full')
       OR public.get_member_salaries_access(auth.uid()) IN ('view', 'full'))
);

-- Summary manual columns → salaries
DROP POLICY IF EXISTS "Staff read own company payroll summary columns" ON public.payroll_summary_columns;
DROP POLICY IF EXISTS "Full-access staff manage own company payroll summary columns" ON public.payroll_summary_columns;
DROP POLICY IF EXISTS "Staff read own company payroll summary values" ON public.payroll_summary_values;
DROP POLICY IF EXISTS "Full-access staff manage own company payroll summary values" ON public.payroll_summary_values;

CREATE POLICY "Staff read own company payroll summary columns" ON public.payroll_summary_columns
FOR SELECT TO authenticated
USING (
  public.get_member_role(auth.uid()) = 'user'
  AND company_id = public.get_member_company(auth.uid())
  AND public.get_member_salaries_access(auth.uid()) IN ('view', 'full')
);
CREATE POLICY "Full-access staff manage own company payroll summary columns"
ON public.payroll_summary_columns
FOR ALL TO authenticated
USING (
  public.get_member_role(auth.uid()) = 'user'
  AND company_id = public.get_member_company(auth.uid())
  AND public.get_member_salaries_access(auth.uid()) = 'full'
)
WITH CHECK (
  public.get_member_role(auth.uid()) = 'user'
  AND company_id = public.get_member_company(auth.uid())
  AND public.get_member_salaries_access(auth.uid()) = 'full'
);
CREATE POLICY "Staff read own company payroll summary values" ON public.payroll_summary_values
FOR SELECT TO authenticated
USING (
  public.get_member_role(auth.uid()) = 'user'
  AND company_id = public.get_member_company(auth.uid())
  AND public.get_member_salaries_access(auth.uid()) IN ('view', 'full')
);
CREATE POLICY "Full-access staff manage own company payroll summary values"
ON public.payroll_summary_values
FOR ALL TO authenticated
USING (
  public.get_member_role(auth.uid()) = 'user'
  AND company_id = public.get_member_company(auth.uid())
  AND public.get_member_salaries_access(auth.uid()) = 'full'
)
WITH CHECK (
  public.get_member_role(auth.uid()) = 'user'
  AND company_id = public.get_member_company(auth.uid())
  AND public.get_member_salaries_access(auth.uid()) = 'full'
);

-- Deduction lists + rows → written by deductions, read by all three
DROP POLICY IF EXISTS "Staff read own company payroll deduction lists" ON public.payroll_deduction_lists;
DROP POLICY IF EXISTS "Full-access staff manage own company payroll deduction lists" ON public.payroll_deduction_lists;
DROP POLICY IF EXISTS "Staff read own company payroll deduction rows" ON public.payroll_deduction_rows;
DROP POLICY IF EXISTS "Full-access staff manage own company payroll deduction rows" ON public.payroll_deduction_rows;

CREATE POLICY "Staff read own company payroll deduction lists" ON public.payroll_deduction_lists
FOR SELECT TO authenticated
USING (
  public.get_member_role(auth.uid()) = 'user'
  AND company_id = public.get_member_company(auth.uid())
  AND (public.get_member_deductions_access(auth.uid()) IN ('view', 'full')
       OR public.get_member_salaries_access(auth.uid()) IN ('view', 'full')
       OR public.get_member_deductions_report_access(auth.uid()))
);
CREATE POLICY "Full-access staff manage own company payroll deduction lists"
ON public.payroll_deduction_lists
FOR ALL TO authenticated
USING (
  public.get_member_role(auth.uid()) = 'user'
  AND company_id = public.get_member_company(auth.uid())
  AND public.get_member_deductions_access(auth.uid()) = 'full'
)
WITH CHECK (
  public.get_member_role(auth.uid()) = 'user'
  AND company_id = public.get_member_company(auth.uid())
  AND public.get_member_deductions_access(auth.uid()) = 'full'
);
CREATE POLICY "Staff read own company payroll deduction rows" ON public.payroll_deduction_rows
FOR SELECT TO authenticated
USING (
  public.get_member_role(auth.uid()) = 'user'
  AND company_id = public.get_member_company(auth.uid())
  AND (public.get_member_deductions_access(auth.uid()) IN ('view', 'full')
       OR public.get_member_salaries_access(auth.uid()) IN ('view', 'full')
       OR public.get_member_deductions_report_access(auth.uid()))
);
CREATE POLICY "Full-access staff manage own company payroll deduction rows"
ON public.payroll_deduction_rows
FOR ALL TO authenticated
USING (
  public.get_member_role(auth.uid()) = 'user'
  AND company_id = public.get_member_company(auth.uid())
  AND public.get_member_deductions_access(auth.uid()) = 'full'
)
WITH CHECK (
  public.get_member_role(auth.uid()) = 'user'
  AND company_id = public.get_member_company(auth.uid())
  AND public.get_member_deductions_access(auth.uid()) = 'full'
);

-- Deduction months + entries → written by salaries, read by all three
DROP POLICY IF EXISTS "Staff read own company payroll deduction months" ON public.payroll_deduction_months;
DROP POLICY IF EXISTS "Full-access staff manage own company payroll deduction months" ON public.payroll_deduction_months;
DROP POLICY IF EXISTS "Staff read own company payroll deduction entries" ON public.payroll_deduction_entries;
DROP POLICY IF EXISTS "Full-access staff manage own company payroll deduction entries" ON public.payroll_deduction_entries;

CREATE POLICY "Staff read own company payroll deduction months" ON public.payroll_deduction_months
FOR SELECT TO authenticated
USING (
  public.get_member_role(auth.uid()) = 'user'
  AND company_id = public.get_member_company(auth.uid())
  AND (public.get_member_deductions_access(auth.uid()) IN ('view', 'full')
       OR public.get_member_salaries_access(auth.uid()) IN ('view', 'full')
       OR public.get_member_deductions_report_access(auth.uid()))
);
CREATE POLICY "Full-access staff manage own company payroll deduction months"
ON public.payroll_deduction_months
FOR ALL TO authenticated
USING (
  public.get_member_role(auth.uid()) = 'user'
  AND company_id = public.get_member_company(auth.uid())
  AND public.get_member_salaries_access(auth.uid()) = 'full'
)
WITH CHECK (
  public.get_member_role(auth.uid()) = 'user'
  AND company_id = public.get_member_company(auth.uid())
  AND public.get_member_salaries_access(auth.uid()) = 'full'
);
CREATE POLICY "Staff read own company payroll deduction entries" ON public.payroll_deduction_entries
FOR SELECT TO authenticated
USING (
  public.get_member_role(auth.uid()) = 'user'
  AND company_id = public.get_member_company(auth.uid())
  AND (public.get_member_deductions_access(auth.uid()) IN ('view', 'full')
       OR public.get_member_salaries_access(auth.uid()) IN ('view', 'full')
       OR public.get_member_deductions_report_access(auth.uid()))
);
CREATE POLICY "Full-access staff manage own company payroll deduction entries"
ON public.payroll_deduction_entries
FOR ALL TO authenticated
USING (
  public.get_member_role(auth.uid()) = 'user'
  AND company_id = public.get_member_company(auth.uid())
  AND public.get_member_salaries_access(auth.uid()) = 'full'
)
WITH CHECK (
  public.get_member_role(auth.uid()) = 'user'
  AND company_id = public.get_member_company(auth.uid())
  AND public.get_member_salaries_access(auth.uid()) = 'full'
);

-- ---------- company plan ceiling (restrictive) ---------------------
-- Invoice tables: reads also allowed when the plan has salaries.
DROP POLICY IF EXISTS "Company plan gates payroll invoices read" ON public.payroll_invoices;
DROP POLICY IF EXISTS "Company plan gates payroll invoice sheets read" ON public.payroll_invoice_sheets;
DROP POLICY IF EXISTS "Company plan gates payroll invoice columns read" ON public.payroll_invoice_columns;
DROP POLICY IF EXISTS "Company plan gates payroll invoice rows read" ON public.payroll_invoice_rows;

CREATE POLICY "Company plan gates payroll invoices read" ON public.payroll_invoices
AS RESTRICTIVE FOR SELECT TO authenticated
USING (
  public.is_super_admin(auth.uid())
  OR public.get_company_plan_invoices_access(company_id) IN ('view', 'full')
  OR public.get_company_plan_salaries_access(company_id) IN ('view', 'full')
);
CREATE POLICY "Company plan gates payroll invoice sheets read" ON public.payroll_invoice_sheets
AS RESTRICTIVE FOR SELECT TO authenticated
USING (
  public.is_super_admin(auth.uid())
  OR public.get_company_plan_invoices_access(company_id) IN ('view', 'full')
  OR public.get_company_plan_salaries_access(company_id) IN ('view', 'full')
);
CREATE POLICY "Company plan gates payroll invoice columns read" ON public.payroll_invoice_columns
AS RESTRICTIVE FOR SELECT TO authenticated
USING (
  public.is_super_admin(auth.uid())
  OR EXISTS (
    SELECT 1 FROM public.payroll_invoices pi
    WHERE pi.id = payroll_invoice_columns.invoice_id
      AND (public.get_company_plan_invoices_access(pi.company_id) IN ('view', 'full')
           OR public.get_company_plan_salaries_access(pi.company_id) IN ('view', 'full'))
  )
);
CREATE POLICY "Company plan gates payroll invoice rows read" ON public.payroll_invoice_rows
AS RESTRICTIVE FOR SELECT TO authenticated
USING (
  public.is_super_admin(auth.uid())
  OR public.get_company_plan_invoices_access(company_id) IN ('view', 'full')
  OR public.get_company_plan_salaries_access(company_id) IN ('view', 'full')
);

-- Summary manual columns → plan salaries
DROP POLICY IF EXISTS "Company plan gates payroll summary columns read" ON public.payroll_summary_columns;
DROP POLICY IF EXISTS "Company plan gates payroll summary columns insert" ON public.payroll_summary_columns;
DROP POLICY IF EXISTS "Company plan gates payroll summary columns update" ON public.payroll_summary_columns;
DROP POLICY IF EXISTS "Company plan gates payroll summary columns delete" ON public.payroll_summary_columns;
DROP POLICY IF EXISTS "Company plan gates payroll summary values read" ON public.payroll_summary_values;
DROP POLICY IF EXISTS "Company plan gates payroll summary values insert" ON public.payroll_summary_values;
DROP POLICY IF EXISTS "Company plan gates payroll summary values update" ON public.payroll_summary_values;
DROP POLICY IF EXISTS "Company plan gates payroll summary values delete" ON public.payroll_summary_values;

CREATE POLICY "Company plan gates payroll summary columns read" ON public.payroll_summary_columns
AS RESTRICTIVE FOR SELECT TO authenticated
USING (public.is_super_admin(auth.uid())
       OR public.get_company_plan_salaries_access(company_id) IN ('view', 'full'));
CREATE POLICY "Company plan gates payroll summary columns insert" ON public.payroll_summary_columns
AS RESTRICTIVE FOR INSERT TO authenticated
WITH CHECK (public.is_super_admin(auth.uid())
            OR public.get_company_plan_salaries_access(company_id) = 'full');
CREATE POLICY "Company plan gates payroll summary columns update" ON public.payroll_summary_columns
AS RESTRICTIVE FOR UPDATE TO authenticated
USING (public.is_super_admin(auth.uid())
       OR public.get_company_plan_salaries_access(company_id) = 'full');
CREATE POLICY "Company plan gates payroll summary columns delete" ON public.payroll_summary_columns
AS RESTRICTIVE FOR DELETE TO authenticated
USING (public.is_super_admin(auth.uid())
       OR public.get_company_plan_salaries_access(company_id) = 'full');
CREATE POLICY "Company plan gates payroll summary values read" ON public.payroll_summary_values
AS RESTRICTIVE FOR SELECT TO authenticated
USING (public.is_super_admin(auth.uid())
       OR public.get_company_plan_salaries_access(company_id) IN ('view', 'full'));
CREATE POLICY "Company plan gates payroll summary values insert" ON public.payroll_summary_values
AS RESTRICTIVE FOR INSERT TO authenticated
WITH CHECK (public.is_super_admin(auth.uid())
            OR public.get_company_plan_salaries_access(company_id) = 'full');
CREATE POLICY "Company plan gates payroll summary values update" ON public.payroll_summary_values
AS RESTRICTIVE FOR UPDATE TO authenticated
USING (public.is_super_admin(auth.uid())
       OR public.get_company_plan_salaries_access(company_id) = 'full');
CREATE POLICY "Company plan gates payroll summary values delete" ON public.payroll_summary_values
AS RESTRICTIVE FOR DELETE TO authenticated
USING (public.is_super_admin(auth.uid())
       OR public.get_company_plan_salaries_access(company_id) = 'full');

-- Deduction lists + rows → plan deductions writes; any of the three reads
DROP POLICY IF EXISTS "Company plan gates payroll deduction lists read" ON public.payroll_deduction_lists;
DROP POLICY IF EXISTS "Company plan gates payroll deduction lists insert" ON public.payroll_deduction_lists;
DROP POLICY IF EXISTS "Company plan gates payroll deduction lists update" ON public.payroll_deduction_lists;
DROP POLICY IF EXISTS "Company plan gates payroll deduction lists delete" ON public.payroll_deduction_lists;
DROP POLICY IF EXISTS "Company plan gates payroll deduction rows read" ON public.payroll_deduction_rows;
DROP POLICY IF EXISTS "Company plan gates payroll deduction rows insert" ON public.payroll_deduction_rows;
DROP POLICY IF EXISTS "Company plan gates payroll deduction rows update" ON public.payroll_deduction_rows;
DROP POLICY IF EXISTS "Company plan gates payroll deduction rows delete" ON public.payroll_deduction_rows;

CREATE POLICY "Company plan gates payroll deduction lists read" ON public.payroll_deduction_lists
AS RESTRICTIVE FOR SELECT TO authenticated
USING (
  public.is_super_admin(auth.uid())
  OR public.get_company_plan_deductions_access(company_id) IN ('view', 'full')
  OR public.get_company_plan_salaries_access(company_id) IN ('view', 'full')
  OR public.get_company_plan_deductions_report_access(company_id)
);
CREATE POLICY "Company plan gates payroll deduction lists insert" ON public.payroll_deduction_lists
AS RESTRICTIVE FOR INSERT TO authenticated
WITH CHECK (public.is_super_admin(auth.uid())
            OR public.get_company_plan_deductions_access(company_id) = 'full');
CREATE POLICY "Company plan gates payroll deduction lists update" ON public.payroll_deduction_lists
AS RESTRICTIVE FOR UPDATE TO authenticated
USING (public.is_super_admin(auth.uid())
       OR public.get_company_plan_deductions_access(company_id) = 'full');
CREATE POLICY "Company plan gates payroll deduction lists delete" ON public.payroll_deduction_lists
AS RESTRICTIVE FOR DELETE TO authenticated
USING (public.is_super_admin(auth.uid())
       OR public.get_company_plan_deductions_access(company_id) = 'full');
CREATE POLICY "Company plan gates payroll deduction rows read" ON public.payroll_deduction_rows
AS RESTRICTIVE FOR SELECT TO authenticated
USING (
  public.is_super_admin(auth.uid())
  OR public.get_company_plan_deductions_access(company_id) IN ('view', 'full')
  OR public.get_company_plan_salaries_access(company_id) IN ('view', 'full')
  OR public.get_company_plan_deductions_report_access(company_id)
);
CREATE POLICY "Company plan gates payroll deduction rows insert" ON public.payroll_deduction_rows
AS RESTRICTIVE FOR INSERT TO authenticated
WITH CHECK (public.is_super_admin(auth.uid())
            OR public.get_company_plan_deductions_access(company_id) = 'full');
CREATE POLICY "Company plan gates payroll deduction rows update" ON public.payroll_deduction_rows
AS RESTRICTIVE FOR UPDATE TO authenticated
USING (public.is_super_admin(auth.uid())
       OR public.get_company_plan_deductions_access(company_id) = 'full');
CREATE POLICY "Company plan gates payroll deduction rows delete" ON public.payroll_deduction_rows
AS RESTRICTIVE FOR DELETE TO authenticated
USING (public.is_super_admin(auth.uid())
       OR public.get_company_plan_deductions_access(company_id) = 'full');

-- Deduction months + entries → plan salaries writes; any of the three reads
DROP POLICY IF EXISTS "Company plan gates payroll deduction months read" ON public.payroll_deduction_months;
DROP POLICY IF EXISTS "Company plan gates payroll deduction months insert" ON public.payroll_deduction_months;
DROP POLICY IF EXISTS "Company plan gates payroll deduction months update" ON public.payroll_deduction_months;
DROP POLICY IF EXISTS "Company plan gates payroll deduction months delete" ON public.payroll_deduction_months;
DROP POLICY IF EXISTS "Company plan gates payroll deduction entries read" ON public.payroll_deduction_entries;
DROP POLICY IF EXISTS "Company plan gates payroll deduction entries insert" ON public.payroll_deduction_entries;
DROP POLICY IF EXISTS "Company plan gates payroll deduction entries update" ON public.payroll_deduction_entries;
DROP POLICY IF EXISTS "Company plan gates payroll deduction entries delete" ON public.payroll_deduction_entries;

CREATE POLICY "Company plan gates payroll deduction months read" ON public.payroll_deduction_months
AS RESTRICTIVE FOR SELECT TO authenticated
USING (
  public.is_super_admin(auth.uid())
  OR public.get_company_plan_deductions_access(company_id) IN ('view', 'full')
  OR public.get_company_plan_salaries_access(company_id) IN ('view', 'full')
  OR public.get_company_plan_deductions_report_access(company_id)
);
CREATE POLICY "Company plan gates payroll deduction months insert" ON public.payroll_deduction_months
AS RESTRICTIVE FOR INSERT TO authenticated
WITH CHECK (public.is_super_admin(auth.uid())
            OR public.get_company_plan_salaries_access(company_id) = 'full');
CREATE POLICY "Company plan gates payroll deduction months update" ON public.payroll_deduction_months
AS RESTRICTIVE FOR UPDATE TO authenticated
USING (public.is_super_admin(auth.uid())
       OR public.get_company_plan_salaries_access(company_id) = 'full');
CREATE POLICY "Company plan gates payroll deduction months delete" ON public.payroll_deduction_months
AS RESTRICTIVE FOR DELETE TO authenticated
USING (public.is_super_admin(auth.uid())
       OR public.get_company_plan_salaries_access(company_id) = 'full');
CREATE POLICY "Company plan gates payroll deduction entries read" ON public.payroll_deduction_entries
AS RESTRICTIVE FOR SELECT TO authenticated
USING (
  public.is_super_admin(auth.uid())
  OR public.get_company_plan_deductions_access(company_id) IN ('view', 'full')
  OR public.get_company_plan_salaries_access(company_id) IN ('view', 'full')
  OR public.get_company_plan_deductions_report_access(company_id)
);
CREATE POLICY "Company plan gates payroll deduction entries insert" ON public.payroll_deduction_entries
AS RESTRICTIVE FOR INSERT TO authenticated
WITH CHECK (public.is_super_admin(auth.uid())
            OR public.get_company_plan_salaries_access(company_id) = 'full');
CREATE POLICY "Company plan gates payroll deduction entries update" ON public.payroll_deduction_entries
AS RESTRICTIVE FOR UPDATE TO authenticated
USING (public.is_super_admin(auth.uid())
       OR public.get_company_plan_salaries_access(company_id) = 'full');
CREATE POLICY "Company plan gates payroll deduction entries delete" ON public.payroll_deduction_entries
AS RESTRICTIVE FOR DELETE TO authenticated
USING (public.is_super_admin(auth.uid())
       OR public.get_company_plan_salaries_access(company_id) = 'full');
