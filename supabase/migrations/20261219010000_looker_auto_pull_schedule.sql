-- ============================================================
-- Each company picks when its automatic Looker pull runs.
--
-- Until now the pulling PC ran one catch-up for every company together:
-- hourly, and right at 09:00 (when the previous day's data is ready). Now a
-- company that has the Looker pull can choose, from the Looker card on its
-- Reports page:
--   * auto_pull_enabled — whether the daily automatic pull runs at all
--     (pulling by hand from the card keeps working either way),
--   * auto_pull_time    — the time of day (Saudi time) it runs. NULL keeps
--     the old default (from 09:00). If the PC is off at that time, the pull
--     runs as soon as it is back on the same day; after the time it is
--     retried hourly until every day is in, as before.
-- The tool on the PC reads this row (signed in as the company's own pull
-- account) every minute.
-- ============================================================
CREATE TABLE IF NOT EXISTS public.looker_sync_schedules (
  company_id uuid PRIMARY KEY REFERENCES public.companies(id) ON DELETE CASCADE,
  auto_pull_enabled boolean NOT NULL DEFAULT true,
  auto_pull_time time,
  updated_by uuid,
  updated_at timestamptz NOT NULL DEFAULT now()
);

ALTER TABLE public.looker_sync_schedules ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.looker_sync_schedules FROM anon;
GRANT SELECT, INSERT, UPDATE ON public.looker_sync_schedules TO authenticated;
GRANT ALL ON public.looker_sync_schedules TO service_role;

-- Everyone in the company (and the pull account) can read it.
DROP POLICY IF EXISTS "company members read looker schedule" ON public.looker_sync_schedules;
CREATE POLICY "company members read looker schedule"
  ON public.looker_sync_schedules FOR SELECT TO authenticated
  USING (
    company_id = (SELECT public.get_member_company(auth.uid()))
    OR (SELECT public.is_super_admin(auth.uid()))
  );

-- Changing it: whoever may ask for a pull (the company admin, or a staff
-- member with full reports access), same as looker_sync_requests.
DROP POLICY IF EXISTS "report uploaders set looker schedule" ON public.looker_sync_schedules;
CREATE POLICY "report uploaders set looker schedule"
  ON public.looker_sync_schedules FOR INSERT TO authenticated
  WITH CHECK (
    company_id = (SELECT public.get_member_company(auth.uid()))
    AND (
      (SELECT public.get_member_role(auth.uid())) = 'admin'
      OR (SELECT public.get_member_reports_access(auth.uid())) = 'full'
    )
  );

DROP POLICY IF EXISTS "report uploaders change looker schedule" ON public.looker_sync_schedules;
CREATE POLICY "report uploaders change looker schedule"
  ON public.looker_sync_schedules FOR UPDATE TO authenticated
  USING (
    company_id = (SELECT public.get_member_company(auth.uid()))
    AND (
      (SELECT public.get_member_role(auth.uid())) = 'admin'
      OR (SELECT public.get_member_reports_access(auth.uid())) = 'full'
    )
  )
  WITH CHECK (company_id = (SELECT public.get_member_company(auth.uid())));

CREATE OR REPLACE FUNCTION public.looker_sync_schedules_touch()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = public
AS $$
BEGIN
  NEW.updated_at := now();
  NEW.updated_by := auth.uid();
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS looker_sync_schedules_touch ON public.looker_sync_schedules;
CREATE TRIGGER looker_sync_schedules_touch
  BEFORE INSERT OR UPDATE ON public.looker_sync_schedules
  FOR EACH ROW EXECUTE FUNCTION public.looker_sync_schedules_touch();
