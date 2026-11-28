-- Monthly payroll invoices (فواتير/رواتب) — a brand-new feature, deliberately
-- separate from the existing Reports feature even though it reuses the same
-- "upload an Excel sheet, merge by rider" shape: a reports row is operational
-- (orders/performance), while an invoice row is financial (money owed to a
-- rider after deductions/additions), with its own column-role tagging and a
-- manual per-rider override on top — concerns that don't belong on
-- rider_reports. Confirmed with the company owner: access is its own
-- standalone permission (not reportsAccess), defaults to the real company
-- admin only until explicitly granted to staff, and is also gated by a
-- company-plan ceiling exactly like every other page (super admin controls
-- which companies have it at all; off by default for every company,
-- including the owner's own, until turned on via the super-admin companies
-- page — same "deliberate immediate rollout, restrictive default" shape as
-- 20260921000000_company_plan_permissions.sql).
--
-- Deliberately NOT storing the original uploaded file (no storage bucket) —
-- only the parsed, merged data is kept. Unlike report rows, an unmatched
-- sheet row (an ID that doesn't match any existing, non-deleted rider) is
-- NOT auto-created as a new rider — a payroll sheet (advances/debts/fuel)
-- commonly carries typos or references a since-deleted rider, and silently
-- minting a placeholder rider from a money sheet is worse than just flagging
-- the row as unmatched for the admin to notice.

-- ============================================================
-- Staff personal permission (mirrors reports_access exactly)
-- ============================================================
ALTER TABLE public.user_roles
  ADD COLUMN invoices_access text NOT NULL DEFAULT 'none'
    CHECK (invoices_access IN ('none', 'view', 'full'));

CREATE OR REPLACE FUNCTION public.get_member_invoices_access(_user_id uuid)
RETURNS text
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public
AS $$
  SELECT invoices_access FROM public.user_roles
  WHERE user_id = _user_id AND role = 'user' AND company_id IS NOT NULL
    AND _user_id = auth.uid()
  LIMIT 1
$$;
REVOKE EXECUTE ON FUNCTION public.get_member_invoices_access(uuid) FROM anon, PUBLIC;
GRANT EXECUTE ON FUNCTION public.get_member_invoices_access(uuid) TO authenticated, service_role;

-- company_admin_list_staff must be DROP+CREATE'd (not plain CREATE OR
-- REPLACE) because its return column list is changing.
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
         ur.dashboard_filters_edit_access, ur.invoices_access, ur.created_at
  FROM public.user_roles ur
  LEFT JOIN auth.users u ON u.id = ur.user_id
  WHERE ur.role = 'user' AND ur.company_id = _company_id
  ORDER BY ur.created_at DESC;
END;
$$;
REVOKE EXECUTE ON FUNCTION public.company_admin_list_staff(uuid) FROM anon;
GRANT EXECUTE ON FUNCTION public.company_admin_list_staff(uuid) TO authenticated;

-- ============================================================
-- Company-plan ceiling (mirrors plan_reports_access exactly) — defaults to
-- 'none' for every company, including existing ones; the super admin turns
-- it on per company from the companies page.
-- ============================================================
ALTER TABLE public.companies
  ADD COLUMN plan_invoices_access text NOT NULL DEFAULT 'none'
    CHECK (plan_invoices_access IN ('none', 'view', 'full'));

CREATE OR REPLACE FUNCTION public.get_company_plan_invoices_access(_company_id uuid)
RETURNS text
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public
AS $$
  SELECT plan_invoices_access FROM public.companies WHERE id = _company_id
$$;
REVOKE EXECUTE ON FUNCTION public.get_company_plan_invoices_access(uuid) FROM anon, PUBLIC;
GRANT EXECUTE ON FUNCTION public.get_company_plan_invoices_access(uuid) TO authenticated, service_role;

-- ============================================================
-- Tables
-- ============================================================

-- One named batch per month (e.g. "فاتورة هنقر - نوفمبر 2026"), into which
-- the admin uploads however many sheets belong together.
CREATE TABLE public.payroll_invoices (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id uuid NOT NULL REFERENCES public.companies(id) ON DELETE CASCADE,
  name text NOT NULL,
  month smallint NOT NULL CHECK (month BETWEEN 1 AND 12),
  year smallint NOT NULL CHECK (year BETWEEN 2000 AND 2100),
  created_by uuid,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX payroll_invoices_company_period_idx ON public.payroll_invoices(company_id, year, month);

-- One row per uploaded Excel/CSV file — kept so the admin can see what's
-- been uploaded and remove one sheet's contribution without affecting the
-- others, same reasoning as report_sheets. No storage_path: the original
-- file itself isn't kept, only its parsed rows (already merged into
-- payroll_invoice_rows by the time this row is written).
CREATE TABLE public.payroll_invoice_sheets (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  invoice_id uuid NOT NULL REFERENCES public.payroll_invoices(id) ON DELETE CASCADE,
  company_id uuid NOT NULL REFERENCES public.companies(id) ON DELETE CASCADE,
  file_name text NOT NULL,
  headers jsonb NOT NULL DEFAULT '[]',
  rider_count integer NOT NULL DEFAULT 0,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX payroll_invoice_sheets_invoice_idx ON public.payroll_invoice_sheets(invoice_id);

-- The admin's choice of what each column (by name, across every sheet
-- uploaded into this invoice) means for the total: ignored (informational
-- only, e.g. an order count), an addition, or a deduction. One row per
-- distinct column name seen so far; a newly-seen column defaults to
-- 'ignore' until the admin explicitly tags it, so nothing is silently
-- counted into the money total without the admin's say-so.
CREATE TABLE public.payroll_invoice_columns (
  invoice_id uuid NOT NULL REFERENCES public.payroll_invoices(id) ON DELETE CASCADE,
  column_name text NOT NULL,
  role text NOT NULL DEFAULT 'ignore' CHECK (role IN ('ignore', 'addition', 'deduction')),
  display_order integer NOT NULL DEFAULT 0,
  PRIMARY KEY (invoice_id, column_name)
);

-- One row per rider (or per unmatched raw ID) within one invoice — mirrors
-- rider_reports' merge-by-rider shape. `data`/`column_sources` follow the
-- same overlay-and-attribute pattern as rider_reports.data/column_sources:
-- a later sheet's non-blank cell wins, and column_sources tracks which
-- sheet contributed which column so deleting a sheet cleanly strips just
-- its columns. `manual_adjustment`/`manual_note` are the admin's own
-- per-rider top-up/deduction on top of whatever the uploaded sheets say —
-- never attributed to any sheet, so deleting every sheet never touches it.
CREATE TABLE public.payroll_invoice_rows (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  invoice_id uuid NOT NULL REFERENCES public.payroll_invoices(id) ON DELETE CASCADE,
  company_id uuid NOT NULL REFERENCES public.companies(id) ON DELETE CASCADE,
  rider_id uuid REFERENCES public.riders(id) ON DELETE SET NULL,
  -- The raw iqama/ID text as it appeared on the sheet — kept even once
  -- matched (useful for display/debugging), and the only identity an
  -- unmatched row has.
  matched_key text NOT NULL,
  data jsonb NOT NULL DEFAULT '{}',
  column_sources jsonb NOT NULL DEFAULT '{}',
  manual_adjustment numeric NOT NULL DEFAULT 0,
  manual_note text,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX payroll_invoice_rows_invoice_idx ON public.payroll_invoice_rows(invoice_id);
CREATE INDEX payroll_invoice_rows_rider_idx ON public.payroll_invoice_rows(rider_id);
-- A matched row must never duplicate for the same rider within one invoice
-- (every upload merges into the existing row instead) — enforced at the DB
-- level as a safety net on top of the application's own merge-by-rider
-- logic. Deliberately partial (WHERE rider_id IS NOT NULL): unmatched rows
-- are deduplicated by the application via matched_key instead, since the
-- same raw ID appearing in two different unrelated companies' sheets is
-- expected, not an error.
CREATE UNIQUE INDEX payroll_invoice_rows_rider_uk
  ON public.payroll_invoice_rows(invoice_id, rider_id) WHERE rider_id IS NOT NULL;

GRANT SELECT, INSERT, UPDATE, DELETE ON public.payroll_invoices TO authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.payroll_invoice_sheets TO authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.payroll_invoice_columns TO authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.payroll_invoice_rows TO authenticated;
GRANT ALL ON public.payroll_invoices TO service_role;
GRANT ALL ON public.payroll_invoice_sheets TO service_role;
GRANT ALL ON public.payroll_invoice_columns TO service_role;
GRANT ALL ON public.payroll_invoice_rows TO service_role;

ALTER TABLE public.payroll_invoices ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.payroll_invoice_sheets ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.payroll_invoice_columns ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.payroll_invoice_rows ENABLE ROW LEVEL SECURITY;

-- ============================================================
-- RLS — real admins/super admin (FOR ALL), same shape as every other
-- company-owned table.
-- ============================================================
CREATE POLICY "Admins manage own company payroll invoices" ON public.payroll_invoices
FOR ALL TO authenticated
USING (
  public.is_super_admin(auth.uid())
  OR (company_id = public.get_user_company(auth.uid()) AND public.is_company_active(company_id))
)
WITH CHECK (
  public.is_super_admin(auth.uid())
  OR (company_id = public.get_user_company(auth.uid()) AND public.is_company_active(company_id))
);

CREATE POLICY "Admins manage own company payroll invoice sheets" ON public.payroll_invoice_sheets
FOR ALL TO authenticated
USING (
  public.is_super_admin(auth.uid())
  OR (company_id = public.get_user_company(auth.uid()) AND public.is_company_active(company_id))
)
WITH CHECK (
  public.is_super_admin(auth.uid())
  OR (company_id = public.get_user_company(auth.uid()) AND public.is_company_active(company_id))
);

-- payroll_invoice_columns has no company_id of its own — scoped via its
-- parent invoice instead.
CREATE POLICY "Admins manage own company payroll invoice columns" ON public.payroll_invoice_columns
FOR ALL TO authenticated
USING (
  public.is_super_admin(auth.uid())
  OR EXISTS (
    SELECT 1 FROM public.payroll_invoices pi
    WHERE pi.id = payroll_invoice_columns.invoice_id
      AND pi.company_id = public.get_user_company(auth.uid())
      AND public.is_company_active(pi.company_id)
  )
)
WITH CHECK (
  public.is_super_admin(auth.uid())
  OR EXISTS (
    SELECT 1 FROM public.payroll_invoices pi
    WHERE pi.id = payroll_invoice_columns.invoice_id
      AND pi.company_id = public.get_user_company(auth.uid())
      AND public.is_company_active(pi.company_id)
  )
);

CREATE POLICY "Admins manage own company payroll invoice rows" ON public.payroll_invoice_rows
FOR ALL TO authenticated
USING (
  public.is_super_admin(auth.uid())
  OR (company_id = public.get_user_company(auth.uid()) AND public.is_company_active(company_id))
)
WITH CHECK (
  public.is_super_admin(auth.uid())
  OR (company_id = public.get_user_company(auth.uid()) AND public.is_company_active(company_id))
);

-- ============================================================
-- RLS — staff (role='user'), tiered on invoices_access, same shape as
-- reports_access's staff policies.
-- ============================================================
CREATE POLICY "Staff read own company payroll invoices" ON public.payroll_invoices
FOR SELECT TO authenticated
USING (
  public.get_member_role(auth.uid()) = 'user'
  AND public.get_member_invoices_access(auth.uid()) IN ('view', 'full')
  AND company_id = public.get_member_company(auth.uid())
);
CREATE POLICY "Full-access staff manage own company payroll invoices" ON public.payroll_invoices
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

CREATE POLICY "Staff read own company payroll invoice sheets" ON public.payroll_invoice_sheets
FOR SELECT TO authenticated
USING (
  public.get_member_role(auth.uid()) = 'user'
  AND public.get_member_invoices_access(auth.uid()) IN ('view', 'full')
  AND company_id = public.get_member_company(auth.uid())
);
CREATE POLICY "Full-access staff manage own company payroll invoice sheets"
ON public.payroll_invoice_sheets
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

CREATE POLICY "Staff read own company payroll invoice columns" ON public.payroll_invoice_columns
FOR SELECT TO authenticated
USING (
  public.get_member_role(auth.uid()) = 'user'
  AND public.get_member_invoices_access(auth.uid()) IN ('view', 'full')
  AND EXISTS (
    SELECT 1 FROM public.payroll_invoices pi
    WHERE pi.id = payroll_invoice_columns.invoice_id
      AND pi.company_id = public.get_member_company(auth.uid())
  )
);
CREATE POLICY "Full-access staff manage own company payroll invoice columns"
ON public.payroll_invoice_columns
FOR ALL TO authenticated
USING (
  public.get_member_role(auth.uid()) = 'user'
  AND public.get_member_invoices_access(auth.uid()) = 'full'
  AND EXISTS (
    SELECT 1 FROM public.payroll_invoices pi
    WHERE pi.id = payroll_invoice_columns.invoice_id
      AND pi.company_id = public.get_member_company(auth.uid())
  )
)
WITH CHECK (
  public.get_member_role(auth.uid()) = 'user'
  AND public.get_member_invoices_access(auth.uid()) = 'full'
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
  AND public.get_member_invoices_access(auth.uid()) IN ('view', 'full')
  AND company_id = public.get_member_company(auth.uid())
);
CREATE POLICY "Full-access staff manage own company payroll invoice rows"
ON public.payroll_invoice_rows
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

-- ============================================================
-- RLS — company-plan ceiling (RESTRICTIVE, ANDed onto every policy above —
-- see 20260921000000_company_plan_permissions.sql for why this shape can
-- only ever narrow access, never grant it).
-- ============================================================
CREATE POLICY "Company plan gates payroll invoices read" ON public.payroll_invoices
AS RESTRICTIVE FOR SELECT TO authenticated
USING (
  public.is_super_admin(auth.uid())
  OR public.get_company_plan_invoices_access(company_id) IN ('view', 'full')
);
CREATE POLICY "Company plan gates payroll invoices write" ON public.payroll_invoices
AS RESTRICTIVE FOR INSERT TO authenticated
WITH CHECK (
  public.is_super_admin(auth.uid())
  OR public.get_company_plan_invoices_access(company_id) = 'full'
);
CREATE POLICY "Company plan gates payroll invoices update" ON public.payroll_invoices
AS RESTRICTIVE FOR UPDATE TO authenticated
USING (
  public.is_super_admin(auth.uid())
  OR public.get_company_plan_invoices_access(company_id) = 'full'
);
CREATE POLICY "Company plan gates payroll invoices delete" ON public.payroll_invoices
AS RESTRICTIVE FOR DELETE TO authenticated
USING (
  public.is_super_admin(auth.uid())
  OR public.get_company_plan_invoices_access(company_id) = 'full'
);

CREATE POLICY "Company plan gates payroll invoice sheets read" ON public.payroll_invoice_sheets
AS RESTRICTIVE FOR SELECT TO authenticated
USING (
  public.is_super_admin(auth.uid())
  OR public.get_company_plan_invoices_access(company_id) IN ('view', 'full')
);
CREATE POLICY "Company plan gates payroll invoice sheets write" ON public.payroll_invoice_sheets
AS RESTRICTIVE FOR INSERT TO authenticated
WITH CHECK (
  public.is_super_admin(auth.uid())
  OR public.get_company_plan_invoices_access(company_id) = 'full'
);
CREATE POLICY "Company plan gates payroll invoice sheets update" ON public.payroll_invoice_sheets
AS RESTRICTIVE FOR UPDATE TO authenticated
USING (
  public.is_super_admin(auth.uid())
  OR public.get_company_plan_invoices_access(company_id) = 'full'
);
CREATE POLICY "Company plan gates payroll invoice sheets delete" ON public.payroll_invoice_sheets
AS RESTRICTIVE FOR DELETE TO authenticated
USING (
  public.is_super_admin(auth.uid())
  OR public.get_company_plan_invoices_access(company_id) = 'full'
);

CREATE POLICY "Company plan gates payroll invoice columns read" ON public.payroll_invoice_columns
AS RESTRICTIVE FOR SELECT TO authenticated
USING (
  public.is_super_admin(auth.uid())
  OR EXISTS (
    SELECT 1 FROM public.payroll_invoices pi
    WHERE pi.id = payroll_invoice_columns.invoice_id
      AND public.get_company_plan_invoices_access(pi.company_id) IN ('view', 'full')
  )
);
CREATE POLICY "Company plan gates payroll invoice columns write" ON public.payroll_invoice_columns
AS RESTRICTIVE FOR INSERT TO authenticated
WITH CHECK (
  public.is_super_admin(auth.uid())
  OR EXISTS (
    SELECT 1 FROM public.payroll_invoices pi
    WHERE pi.id = payroll_invoice_columns.invoice_id
      AND public.get_company_plan_invoices_access(pi.company_id) = 'full'
  )
);
CREATE POLICY "Company plan gates payroll invoice columns update" ON public.payroll_invoice_columns
AS RESTRICTIVE FOR UPDATE TO authenticated
USING (
  public.is_super_admin(auth.uid())
  OR EXISTS (
    SELECT 1 FROM public.payroll_invoices pi
    WHERE pi.id = payroll_invoice_columns.invoice_id
      AND public.get_company_plan_invoices_access(pi.company_id) = 'full'
  )
);
CREATE POLICY "Company plan gates payroll invoice columns delete" ON public.payroll_invoice_columns
AS RESTRICTIVE FOR DELETE TO authenticated
USING (
  public.is_super_admin(auth.uid())
  OR EXISTS (
    SELECT 1 FROM public.payroll_invoices pi
    WHERE pi.id = payroll_invoice_columns.invoice_id
      AND public.get_company_plan_invoices_access(pi.company_id) = 'full'
  )
);

CREATE POLICY "Company plan gates payroll invoice rows read" ON public.payroll_invoice_rows
AS RESTRICTIVE FOR SELECT TO authenticated
USING (
  public.is_super_admin(auth.uid())
  OR public.get_company_plan_invoices_access(company_id) IN ('view', 'full')
);
CREATE POLICY "Company plan gates payroll invoice rows write" ON public.payroll_invoice_rows
AS RESTRICTIVE FOR INSERT TO authenticated
WITH CHECK (
  public.is_super_admin(auth.uid())
  OR public.get_company_plan_invoices_access(company_id) = 'full'
);
CREATE POLICY "Company plan gates payroll invoice rows update" ON public.payroll_invoice_rows
AS RESTRICTIVE FOR UPDATE TO authenticated
USING (
  public.is_super_admin(auth.uid())
  OR public.get_company_plan_invoices_access(company_id) = 'full'
);
CREATE POLICY "Company plan gates payroll invoice rows delete" ON public.payroll_invoice_rows
AS RESTRICTIVE FOR DELETE TO authenticated
USING (
  public.is_super_admin(auth.uid())
  OR public.get_company_plan_invoices_access(company_id) = 'full'
);
