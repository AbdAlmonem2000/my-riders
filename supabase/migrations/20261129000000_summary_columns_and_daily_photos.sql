-- 1) Month-summary manual columns
-- ------------------------------------------------------------
-- The month summary (every invoice of a month merged per rider) gets its own
-- admin-added columns — e.g. "خصم سلفة" or "مكافأة" that belong to the
-- month as a whole rather than to any one platform's invoice. Each column is
-- an addition or a deduction, and its per-rider values live in their own
-- table so a single cell edit is a single-row upsert, never a rewrite of a
-- shared blob.
--
-- row_key is the summary's own row identity: the rider's uuid for a matched
-- rider, or 'u:<raw iqama/ID>' for an unmatched row — exactly the key
-- getMonthlySummary already groups by.
CREATE TABLE public.payroll_summary_columns (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id uuid NOT NULL REFERENCES public.companies(id) ON DELETE CASCADE,
  month smallint NOT NULL CHECK (month BETWEEN 1 AND 12),
  year smallint NOT NULL CHECK (year BETWEEN 2000 AND 2100),
  column_name text NOT NULL,
  role text NOT NULL CHECK (role IN ('addition', 'deduction')),
  note text,
  created_by uuid,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (company_id, year, month, column_name)
);

CREATE TABLE public.payroll_summary_values (
  column_id uuid NOT NULL REFERENCES public.payroll_summary_columns(id) ON DELETE CASCADE,
  company_id uuid NOT NULL REFERENCES public.companies(id) ON DELETE CASCADE,
  row_key text NOT NULL,
  value numeric NOT NULL,
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (column_id, row_key)
);
CREATE INDEX payroll_summary_values_company_idx ON public.payroll_summary_values(company_id);

GRANT SELECT, INSERT, UPDATE, DELETE ON public.payroll_summary_columns TO authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.payroll_summary_values TO authenticated;
GRANT ALL ON public.payroll_summary_columns TO service_role;
GRANT ALL ON public.payroll_summary_values TO service_role;

ALTER TABLE public.payroll_summary_columns ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.payroll_summary_values ENABLE ROW LEVEL SECURITY;

-- Same three layers as payroll_invoices: real admins, tiered staff, and the
-- company-plan ceiling (restrictive).
CREATE POLICY "Admins manage own company payroll summary columns" ON public.payroll_summary_columns
FOR ALL TO authenticated
USING (
  public.is_super_admin(auth.uid())
  OR (company_id = public.get_user_company(auth.uid()) AND public.is_company_active(company_id))
)
WITH CHECK (
  public.is_super_admin(auth.uid())
  OR (company_id = public.get_user_company(auth.uid()) AND public.is_company_active(company_id))
);
CREATE POLICY "Admins manage own company payroll summary values" ON public.payroll_summary_values
FOR ALL TO authenticated
USING (
  public.is_super_admin(auth.uid())
  OR (company_id = public.get_user_company(auth.uid()) AND public.is_company_active(company_id))
)
WITH CHECK (
  public.is_super_admin(auth.uid())
  OR (company_id = public.get_user_company(auth.uid()) AND public.is_company_active(company_id))
);

CREATE POLICY "Staff read own company payroll summary columns" ON public.payroll_summary_columns
FOR SELECT TO authenticated
USING (
  public.get_member_role(auth.uid()) = 'user'
  AND public.get_member_invoices_access(auth.uid()) IN ('view', 'full')
  AND company_id = public.get_member_company(auth.uid())
);
CREATE POLICY "Full-access staff manage own company payroll summary columns"
ON public.payroll_summary_columns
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
CREATE POLICY "Staff read own company payroll summary values" ON public.payroll_summary_values
FOR SELECT TO authenticated
USING (
  public.get_member_role(auth.uid()) = 'user'
  AND public.get_member_invoices_access(auth.uid()) IN ('view', 'full')
  AND company_id = public.get_member_company(auth.uid())
);
CREATE POLICY "Full-access staff manage own company payroll summary values"
ON public.payroll_summary_values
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

CREATE POLICY "Company plan gates payroll summary columns read" ON public.payroll_summary_columns
AS RESTRICTIVE FOR SELECT TO authenticated
USING (
  public.is_super_admin(auth.uid())
  OR public.get_company_plan_invoices_access(company_id) IN ('view', 'full')
);
CREATE POLICY "Company plan gates payroll summary columns insert" ON public.payroll_summary_columns
AS RESTRICTIVE FOR INSERT TO authenticated
WITH CHECK (
  public.is_super_admin(auth.uid())
  OR public.get_company_plan_invoices_access(company_id) = 'full'
);
CREATE POLICY "Company plan gates payroll summary columns update" ON public.payroll_summary_columns
AS RESTRICTIVE FOR UPDATE TO authenticated
USING (
  public.is_super_admin(auth.uid())
  OR public.get_company_plan_invoices_access(company_id) = 'full'
);
CREATE POLICY "Company plan gates payroll summary columns delete" ON public.payroll_summary_columns
AS RESTRICTIVE FOR DELETE TO authenticated
USING (
  public.is_super_admin(auth.uid())
  OR public.get_company_plan_invoices_access(company_id) = 'full'
);
CREATE POLICY "Company plan gates payroll summary values read" ON public.payroll_summary_values
AS RESTRICTIVE FOR SELECT TO authenticated
USING (
  public.is_super_admin(auth.uid())
  OR public.get_company_plan_invoices_access(company_id) IN ('view', 'full')
);
CREATE POLICY "Company plan gates payroll summary values insert" ON public.payroll_summary_values
AS RESTRICTIVE FOR INSERT TO authenticated
WITH CHECK (
  public.is_super_admin(auth.uid())
  OR public.get_company_plan_invoices_access(company_id) = 'full'
);
CREATE POLICY "Company plan gates payroll summary values update" ON public.payroll_summary_values
AS RESTRICTIVE FOR UPDATE TO authenticated
USING (
  public.is_super_admin(auth.uid())
  OR public.get_company_plan_invoices_access(company_id) = 'full'
);
CREATE POLICY "Company plan gates payroll summary values delete" ON public.payroll_summary_values
AS RESTRICTIVE FOR DELETE TO authenticated
USING (
  public.is_super_admin(auth.uid())
  OR public.get_company_plan_invoices_access(company_id) = 'full'
);

-- 2) Per-day rider photos
-- ------------------------------------------------------------
-- Uploaded alongside a day's report as a small sheet (rider Iqama/ID + an
-- image link). One photo per rider per day — re-uploading the same day
-- replaces it. Shown on the daily dashboard next to that day's row when the
-- rider is looked up. Same access tiers as rider_reports.
CREATE TABLE public.rider_daily_photos (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id uuid NOT NULL REFERENCES public.companies(id) ON DELETE CASCADE,
  rider_id uuid NOT NULL REFERENCES public.riders(id) ON DELETE CASCADE,
  photo_date date NOT NULL,
  photo_url text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (rider_id, photo_date)
);
CREATE INDEX rider_daily_photos_company_date_idx ON public.rider_daily_photos(company_id, photo_date);

GRANT SELECT, INSERT, UPDATE, DELETE ON public.rider_daily_photos TO authenticated;
GRANT ALL ON public.rider_daily_photos TO service_role;
ALTER TABLE public.rider_daily_photos ENABLE ROW LEVEL SECURITY;

CREATE POLICY "Admins manage own company rider daily photos" ON public.rider_daily_photos
FOR ALL TO authenticated
USING (
  public.is_super_admin(auth.uid())
  OR (company_id = public.get_user_company(auth.uid()) AND public.is_company_active(company_id))
)
WITH CHECK (
  public.is_super_admin(auth.uid())
  OR (company_id = public.get_user_company(auth.uid()) AND public.is_company_active(company_id))
);
CREATE POLICY "Staff read own company rider daily photos" ON public.rider_daily_photos
FOR SELECT TO authenticated
USING (
  public.get_member_role(auth.uid()) = 'user'
  AND public.get_member_reports_access(auth.uid()) IN ('view', 'full')
  AND company_id = public.get_member_company(auth.uid())
);
CREATE POLICY "Full-access staff manage own company rider daily photos"
ON public.rider_daily_photos
FOR ALL TO authenticated
USING (
  public.get_member_role(auth.uid()) = 'user'
  AND public.get_member_reports_access(auth.uid()) = 'full'
  AND company_id = public.get_member_company(auth.uid())
)
WITH CHECK (
  public.get_member_role(auth.uid()) = 'user'
  AND public.get_member_reports_access(auth.uid()) = 'full'
  AND company_id = public.get_member_company(auth.uid())
);
CREATE POLICY "Company plan gates rider daily photos read" ON public.rider_daily_photos
AS RESTRICTIVE FOR SELECT TO authenticated
USING (
  public.is_super_admin(auth.uid())
  OR public.get_company_plan_reports_access(company_id) IN ('view', 'full')
  OR public.get_company_plan_overview_access(company_id)
);
CREATE POLICY "Company plan gates rider daily photos insert" ON public.rider_daily_photos
AS RESTRICTIVE FOR INSERT TO authenticated
WITH CHECK (
  public.is_super_admin(auth.uid())
  OR public.get_company_plan_reports_access(company_id) = 'full'
);
CREATE POLICY "Company plan gates rider daily photos update" ON public.rider_daily_photos
AS RESTRICTIVE FOR UPDATE TO authenticated
USING (
  public.is_super_admin(auth.uid())
  OR public.get_company_plan_reports_access(company_id) = 'full'
);
CREATE POLICY "Company plan gates rider daily photos delete" ON public.rider_daily_photos
AS RESTRICTIVE FOR DELETE TO authenticated
USING (
  public.is_super_admin(auth.uid())
  OR public.get_company_plan_reports_access(company_id) = 'full'
);
