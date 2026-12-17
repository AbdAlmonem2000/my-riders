-- ============================================================
-- Google sign-in for Looker, done by the company itself.
--
-- When Google signs the company's Looker account out (or asks to confirm
-- it's them), the pulls stop. Instead of the super admin opening a window on
-- the pull PC, the company opens the sign-in from its own Reports page: the
-- pull tool opens Google in the company's Chrome profile on the pull PC and
-- sends a picture of the page here; the company's clicks and typing go back
-- the other way.
--
--   looker_login_sessions  one row per company: status of the sign-in and
--                          the latest picture of the page (a JPEG data URL,
--                          cleared when the sign-in ends).
--   looker_login_inputs    clicks / typing / keys waiting for the tool; the
--                          tool deletes each one as soon as it's applied.
-- ============================================================
CREATE TABLE IF NOT EXISTS public.looker_login_sessions (
  company_id uuid PRIMARY KEY REFERENCES public.companies(id) ON DELETE CASCADE,
  status text NOT NULL DEFAULT 'requested'
    CHECK (status IN ('requested', 'open', 'done', 'failed', 'closed')),
  message text,
  google_email text,
  frame text,
  frame_at timestamptz,
  requested_by uuid DEFAULT auth.uid(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS public.looker_login_inputs (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  company_id uuid NOT NULL REFERENCES public.companies(id) ON DELETE CASCADE,
  kind text NOT NULL CHECK (kind IN ('click', 'type', 'key', 'scroll')),
  x real,
  y real,
  text text CHECK (text IS NULL OR length(text) <= 500),
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS looker_login_inputs_company_idx
  ON public.looker_login_inputs (company_id, id);

ALTER TABLE public.looker_login_sessions ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.looker_login_inputs ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON public.looker_login_sessions FROM anon;
REVOKE ALL ON public.looker_login_inputs FROM anon;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.looker_login_sessions TO authenticated;
GRANT SELECT, INSERT, DELETE ON public.looker_login_inputs TO authenticated;
GRANT ALL ON public.looker_login_sessions TO service_role;
GRANT ALL ON public.looker_login_inputs TO service_role;

-- The same people who can ask for a pull (company admin, or staff with full
-- reports access — the pull tool's own account is one of those).
DROP POLICY IF EXISTS "report uploaders use looker login" ON public.looker_login_sessions;
CREATE POLICY "report uploaders use looker login"
  ON public.looker_login_sessions FOR ALL TO authenticated
  USING (
    company_id = (SELECT public.get_member_company(auth.uid()))
    AND (
      (SELECT public.get_member_role(auth.uid())) = 'admin'
      OR (SELECT public.get_member_reports_access(auth.uid())) = 'full'
    )
  )
  WITH CHECK (
    company_id = (SELECT public.get_member_company(auth.uid()))
    AND (
      (SELECT public.get_member_role(auth.uid())) = 'admin'
      OR (SELECT public.get_member_reports_access(auth.uid())) = 'full'
    )
  );

DROP POLICY IF EXISTS "report uploaders send looker login input" ON public.looker_login_inputs;
CREATE POLICY "report uploaders send looker login input"
  ON public.looker_login_inputs FOR ALL TO authenticated
  USING (
    company_id = (SELECT public.get_member_company(auth.uid()))
    AND (
      (SELECT public.get_member_role(auth.uid())) = 'admin'
      OR (SELECT public.get_member_reports_access(auth.uid())) = 'full'
    )
  )
  WITH CHECK (
    company_id = (SELECT public.get_member_company(auth.uid()))
    AND (
      (SELECT public.get_member_role(auth.uid())) = 'admin'
      OR (SELECT public.get_member_reports_access(auth.uid())) = 'full'
    )
  );
