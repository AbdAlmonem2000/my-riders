-- ============================================================
-- Faster RLS on the report tables (rider_reports, reports, report_sheets).
--
-- Every policy here called its helper functions with auth.uid() directly,
-- so Postgres ran them once PER ROW: a single day's report (~260 riders)
-- meant thousands of user_roles/companies lookups, and the daily dashboard
-- requests ~60 of those at once — the main reason it got slow.
--
-- Wrapping a call that depends only on the current user in (SELECT ...)
-- turns it into an "initPlan" that runs once per statement. The logic is
-- exactly the same: same names, same commands, same roles, same rules.
--
--   * is_super_admin / get_user_company / get_member_* (user-only)  -> hoisted
--   * is_company_active(company_id) inside the admin policy is only ever
--     reached when company_id = get_user_company(uid), so it is evaluated
--     on that same value once instead of on each row's company_id.
--   * the plan gates (get_company_plan_*_access(company_id)) stay per row:
--     they genuinely depend on the row's company.
-- ============================================================

-- ---------- rider_reports ----------
ALTER POLICY "Admins manage own company rider_reports" ON public.rider_reports
USING (
  (SELECT public.is_super_admin((SELECT auth.uid())))
  OR (
    company_id = (SELECT public.get_user_company((SELECT auth.uid())))
    AND (SELECT public.is_company_active(public.get_user_company((SELECT auth.uid()))))
  )
)
WITH CHECK (
  (SELECT public.is_super_admin((SELECT auth.uid())))
  OR (
    company_id = (SELECT public.get_user_company((SELECT auth.uid())))
    AND (SELECT public.is_company_active(public.get_user_company((SELECT auth.uid()))))
  )
);

ALTER POLICY "Staff read own company rider_reports" ON public.rider_reports
USING (
  (SELECT public.get_member_role((SELECT auth.uid()))) = 'user'
  AND (SELECT public.get_member_reports_access((SELECT auth.uid()))) IN ('view', 'full')
  AND company_id = (SELECT public.get_member_company((SELECT auth.uid())))
);

ALTER POLICY "Full-access staff manage own company rider_reports" ON public.rider_reports
USING (
  (SELECT public.get_member_role((SELECT auth.uid()))) = 'user'
  AND (SELECT public.get_member_reports_access((SELECT auth.uid()))) = 'full'
  AND company_id = (SELECT public.get_member_company((SELECT auth.uid())))
)
WITH CHECK (
  (SELECT public.get_member_role((SELECT auth.uid()))) = 'user'
  AND (SELECT public.get_member_reports_access((SELECT auth.uid()))) = 'full'
  AND company_id = (SELECT public.get_member_company((SELECT auth.uid())))
);

ALTER POLICY "Company plan gates rider_reports read" ON public.rider_reports
USING (
  (SELECT public.is_super_admin((SELECT auth.uid())))
  OR public.get_company_plan_reports_access(company_id) IN ('view', 'full')
  OR public.get_company_plan_overview_access(company_id)
);

ALTER POLICY "Company plan gates rider_reports insert" ON public.rider_reports
WITH CHECK (
  (SELECT public.is_super_admin((SELECT auth.uid())))
  OR public.get_company_plan_reports_access(company_id) = 'full'
);

ALTER POLICY "Company plan gates rider_reports update" ON public.rider_reports
USING (
  (SELECT public.is_super_admin((SELECT auth.uid())))
  OR public.get_company_plan_reports_access(company_id) = 'full'
);

ALTER POLICY "Company plan gates rider_reports delete" ON public.rider_reports
USING (
  (SELECT public.is_super_admin((SELECT auth.uid())))
  OR public.get_company_plan_reports_access(company_id) = 'full'
);

-- ---------- reports ----------
ALTER POLICY "Admins manage own company reports" ON public.reports
USING (
  (SELECT public.is_super_admin((SELECT auth.uid())))
  OR (
    company_id = (SELECT public.get_user_company((SELECT auth.uid())))
    AND (SELECT public.is_company_active(public.get_user_company((SELECT auth.uid()))))
  )
)
WITH CHECK (
  (SELECT public.is_super_admin((SELECT auth.uid())))
  OR (
    company_id = (SELECT public.get_user_company((SELECT auth.uid())))
    AND (SELECT public.is_company_active(public.get_user_company((SELECT auth.uid()))))
  )
);

ALTER POLICY "Staff read own company reports" ON public.reports
USING (
  (SELECT public.get_member_role((SELECT auth.uid()))) = 'user'
  AND (SELECT public.get_member_reports_access((SELECT auth.uid()))) IN ('view', 'full')
  AND company_id = (SELECT public.get_member_company((SELECT auth.uid())))
);

ALTER POLICY "Full-access staff manage own company reports" ON public.reports
USING (
  (SELECT public.get_member_role((SELECT auth.uid()))) = 'user'
  AND (SELECT public.get_member_reports_access((SELECT auth.uid()))) = 'full'
  AND company_id = (SELECT public.get_member_company((SELECT auth.uid())))
)
WITH CHECK (
  (SELECT public.get_member_role((SELECT auth.uid()))) = 'user'
  AND (SELECT public.get_member_reports_access((SELECT auth.uid()))) = 'full'
  AND company_id = (SELECT public.get_member_company((SELECT auth.uid())))
);

ALTER POLICY "Company plan gates reports read" ON public.reports
USING (
  (SELECT public.is_super_admin((SELECT auth.uid())))
  OR public.get_company_plan_reports_access(company_id) IN ('view', 'full')
  OR public.get_company_plan_overview_access(company_id)
);

ALTER POLICY "Company plan gates reports insert" ON public.reports
WITH CHECK (
  (SELECT public.is_super_admin((SELECT auth.uid())))
  OR public.get_company_plan_reports_access(company_id) = 'full'
);

ALTER POLICY "Company plan gates reports update" ON public.reports
USING (
  (SELECT public.is_super_admin((SELECT auth.uid())))
  OR public.get_company_plan_reports_access(company_id) = 'full'
);

ALTER POLICY "Company plan gates reports delete" ON public.reports
USING (
  (SELECT public.is_super_admin((SELECT auth.uid())))
  OR public.get_company_plan_reports_access(company_id) = 'full'
);

-- ---------- report_sheets ----------
ALTER POLICY "Admins manage own company report sheets" ON public.report_sheets
USING (
  (SELECT public.is_super_admin((SELECT auth.uid())))
  OR (
    company_id = (SELECT public.get_user_company((SELECT auth.uid())))
    AND (SELECT public.is_company_active(public.get_user_company((SELECT auth.uid()))))
  )
)
WITH CHECK (
  (SELECT public.is_super_admin((SELECT auth.uid())))
  OR (
    company_id = (SELECT public.get_user_company((SELECT auth.uid())))
    AND (SELECT public.is_company_active(public.get_user_company((SELECT auth.uid()))))
  )
);

ALTER POLICY "Staff read own company report_sheets" ON public.report_sheets
USING (
  (SELECT public.get_member_role((SELECT auth.uid()))) = 'user'
  AND (SELECT public.get_member_reports_access((SELECT auth.uid()))) IN ('view', 'full')
  AND company_id = (SELECT public.get_member_company((SELECT auth.uid())))
);

ALTER POLICY "Full-access staff manage own company report_sheets" ON public.report_sheets
USING (
  (SELECT public.get_member_role((SELECT auth.uid()))) = 'user'
  AND (SELECT public.get_member_reports_access((SELECT auth.uid()))) = 'full'
  AND company_id = (SELECT public.get_member_company((SELECT auth.uid())))
)
WITH CHECK (
  (SELECT public.get_member_role((SELECT auth.uid()))) = 'user'
  AND (SELECT public.get_member_reports_access((SELECT auth.uid()))) = 'full'
  AND company_id = (SELECT public.get_member_company((SELECT auth.uid())))
);

ALTER POLICY "Company plan gates report_sheets read" ON public.report_sheets
USING (
  (SELECT public.is_super_admin((SELECT auth.uid())))
  OR public.get_company_plan_reports_access(company_id) IN ('view', 'full')
);

ALTER POLICY "Company plan gates report_sheets insert" ON public.report_sheets
WITH CHECK (
  (SELECT public.is_super_admin((SELECT auth.uid())))
  OR public.get_company_plan_reports_access(company_id) = 'full'
);

ALTER POLICY "Company plan gates report_sheets update" ON public.report_sheets
USING (
  (SELECT public.is_super_admin((SELECT auth.uid())))
  OR public.get_company_plan_reports_access(company_id) = 'full'
);

ALTER POLICY "Company plan gates report_sheets delete" ON public.report_sheets
USING (
  (SELECT public.is_super_admin((SELECT auth.uid())))
  OR public.get_company_plan_reports_access(company_id) = 'full'
);
