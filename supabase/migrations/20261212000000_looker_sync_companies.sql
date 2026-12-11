-- ============================================================
-- Looker pull companies, managed from the super admin page.
--
-- The looker-sync tool on the pulling PC used to read its company list only
-- from its own config.json, so adding a company meant editing files on that
-- PC. Now the super admin adds the company here and the tool — signed in as
-- the super admin — picks it up within seconds:
--
--   * google_email / start_date / enabled are copied into the tool's config.
--   * mandoobi_email + mandoobi_password: the company account the tool signs
--     in as (heartbeat, pull requests, uploads). The password only waits here
--     until the tool copies it into its local secrets file; the tool then sets
--     it back to NULL and creds_saved = true. Only the super admin can read
--     this table.
--   * login_status: the page sets it to 'pending' to ask the PC to open a
--     Chrome window for the company's Google sign-in. The tool moves it to
--     'opened', then 'done' or 'failed' once the window is closed and it has
--     checked that Looker opens without asking to sign in.
-- ============================================================
CREATE TABLE IF NOT EXISTS public.looker_sync_companies (
  company_id uuid PRIMARY KEY REFERENCES public.companies(id) ON DELETE CASCADE,
  tool_key text UNIQUE,
  google_email text NOT NULL,
  start_date date,
  enabled boolean NOT NULL DEFAULT true,
  mandoobi_email text,
  mandoobi_password text,
  creds_saved boolean NOT NULL DEFAULT false,
  login_status text NOT NULL DEFAULT 'none'
    CHECK (login_status IN ('none', 'pending', 'opened', 'done', 'failed')),
  login_message text,
  login_requested_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

ALTER TABLE public.looker_sync_companies ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.looker_sync_companies FROM anon;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.looker_sync_companies TO authenticated;
GRANT ALL ON public.looker_sync_companies TO service_role;

DROP POLICY IF EXISTS "super admin manages looker companies" ON public.looker_sync_companies;
CREATE POLICY "super admin manages looker companies"
  ON public.looker_sync_companies FOR ALL TO authenticated
  USING ((SELECT public.is_super_admin(auth.uid())))
  WITH CHECK ((SELECT public.is_super_admin(auth.uid())));

-- The super admin page shows whether each company's PC is online.
DROP POLICY IF EXISTS "super admin reads looker agents" ON public.looker_sync_agents;
CREATE POLICY "super admin reads looker agents"
  ON public.looker_sync_agents FOR SELECT TO authenticated
  USING ((SELECT public.is_super_admin(auth.uid())));

CREATE OR REPLACE FUNCTION public.looker_sync_companies_touch()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = public
AS $$
BEGIN
  NEW.updated_at := now();
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS looker_sync_companies_touch ON public.looker_sync_companies;
CREATE TRIGGER looker_sync_companies_touch
  BEFORE UPDATE ON public.looker_sync_companies
  FOR EACH ROW EXECUTE FUNCTION public.looker_sync_companies_touch();

-- When a company is paused or removed on the page, the tool deletes its agent
-- row so the "pull from Looker" box goes away from that company's page.
GRANT DELETE ON public.looker_sync_agents TO authenticated;
DROP POLICY IF EXISTS "super admin removes looker agents" ON public.looker_sync_agents;
CREATE POLICY "super admin removes looker agents"
  ON public.looker_sync_agents FOR DELETE TO authenticated
  USING ((SELECT public.is_super_admin(auth.uid())));

-- Companies the pulling PC already had before this page existed are added by
-- the tool itself the first time it runs (it knows their Google emails).
