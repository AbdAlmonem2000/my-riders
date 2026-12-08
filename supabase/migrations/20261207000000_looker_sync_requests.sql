-- ============================================================
-- On-demand Looker Studio sync.
--
-- The Looker export runs on the company's own PC (the looker-sync tool,
-- outside this repo), so the web app can't run it directly. Instead the
-- Reports page writes a request row here and the tool — signed in as the
-- company's own account — polls for it, runs it, and writes back the result.
--
--   looker_sync_agents   one row per company whose PC runs the tool; it
--                        updates last_seen_at every poll. The Reports page
--                        only shows the "pull from Looker" box when a row
--                        exists, and shows whether the PC is online.
--   looker_sync_requests report_date NULL = "pull the missing days now";
--                        a date = re-pull that day and replace what's there.
-- ============================================================
CREATE TABLE public.looker_sync_agents (
  company_id uuid PRIMARY KEY REFERENCES public.companies(id) ON DELETE CASCADE,
  machine text,
  last_seen_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE public.looker_sync_requests (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id uuid NOT NULL REFERENCES public.companies(id) ON DELETE CASCADE,
  report_date date,
  status text NOT NULL DEFAULT 'pending'
    CHECK (status IN ('pending', 'running', 'done', 'failed')),
  message text,
  requested_by uuid DEFAULT auth.uid(),
  created_at timestamptz NOT NULL DEFAULT now(),
  started_at timestamptz,
  finished_at timestamptz
);

CREATE INDEX looker_sync_requests_company_created_idx
  ON public.looker_sync_requests (company_id, created_at DESC);

ALTER TABLE public.looker_sync_agents ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.looker_sync_requests ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON public.looker_sync_agents FROM anon;
REVOKE ALL ON public.looker_sync_requests FROM anon;
GRANT SELECT, INSERT, UPDATE ON public.looker_sync_agents TO authenticated;
GRANT SELECT, INSERT, UPDATE ON public.looker_sync_requests TO authenticated;
GRANT ALL ON public.looker_sync_agents TO service_role;
GRANT ALL ON public.looker_sync_requests TO service_role;

-- Anyone in the company can see the agent and the requests.
CREATE POLICY "company members read looker agent"
  ON public.looker_sync_agents FOR SELECT TO authenticated
  USING (company_id = (SELECT public.get_member_company(auth.uid())));

-- The tool signs in as the company's admin account to report it's alive.
CREATE POLICY "company admin registers looker agent"
  ON public.looker_sync_agents FOR INSERT TO authenticated
  WITH CHECK (
    company_id = (SELECT public.get_member_company(auth.uid()))
    AND (SELECT public.get_member_role(auth.uid())) = 'admin'
  );

CREATE POLICY "company admin updates looker agent"
  ON public.looker_sync_agents FOR UPDATE TO authenticated
  USING (
    company_id = (SELECT public.get_member_company(auth.uid()))
    AND (SELECT public.get_member_role(auth.uid())) = 'admin'
  )
  WITH CHECK (company_id = (SELECT public.get_member_company(auth.uid())));

CREATE POLICY "company members read looker requests"
  ON public.looker_sync_requests FOR SELECT TO authenticated
  USING (company_id = (SELECT public.get_member_company(auth.uid())));

-- Asking for a pull uploads reports, so it needs full reports access, the
-- same as uploading a file by hand.
CREATE POLICY "report uploaders request looker pulls"
  ON public.looker_sync_requests FOR INSERT TO authenticated
  WITH CHECK (
    company_id = (SELECT public.get_member_company(auth.uid()))
    AND status = 'pending'
    AND (
      (SELECT public.get_member_role(auth.uid())) = 'admin'
      OR (SELECT public.get_member_reports_access(auth.uid())) = 'full'
    )
  );

-- Status updates come from the tool (the company's admin account).
CREATE POLICY "company admin updates looker requests"
  ON public.looker_sync_requests FOR UPDATE TO authenticated
  USING (
    company_id = (SELECT public.get_member_company(auth.uid()))
    AND (SELECT public.get_member_role(auth.uid())) = 'admin'
  )
  WITH CHECK (company_id = (SELECT public.get_member_company(auth.uid())));
