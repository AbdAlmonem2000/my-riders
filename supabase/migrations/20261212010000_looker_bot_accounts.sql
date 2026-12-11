-- ============================================================
-- A private "Looker pull" account per company.
--
-- The pulling PC used to sign in to Mandoobi with the company's own admin
-- password, so the pulls broke whenever the company changed it. Now the super
-- admin page creates a staff account just for the tool (reports access only,
-- a random password nobody knows, hidden from the company's users page) and
-- the tool signs in with that instead.
--
--   looker_sync_companies.bot_user_id   that account
--   is_looker_bot(user, company)        lets it do what the company admin
--                                       did for the tool (heartbeat, request
--                                       status updates)
--   looker_bot_user_id(company)         for the company admin's users page and
--                                       activity log (hide it / label it)
-- ============================================================
ALTER TABLE public.looker_sync_companies
  ADD COLUMN IF NOT EXISTS bot_user_id uuid;

CREATE OR REPLACE FUNCTION public.is_looker_bot(_user_id uuid, _company_id uuid)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT EXISTS (
    SELECT 1 FROM public.looker_sync_companies
    WHERE company_id = _company_id AND bot_user_id = _user_id
  );
$$;
REVOKE EXECUTE ON FUNCTION public.is_looker_bot(uuid, uuid) FROM anon, PUBLIC;
GRANT EXECUTE ON FUNCTION public.is_looker_bot(uuid, uuid) TO authenticated, service_role;

-- Only the company's main admin (or the super admin) may ask.
CREATE OR REPLACE FUNCTION public.looker_bot_user_id(_company_id uuid)
RETURNS uuid
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT bot_user_id FROM public.looker_sync_companies
  WHERE company_id = _company_id
    AND (
      public.get_user_company(auth.uid()) = _company_id
      OR public.is_super_admin(auth.uid())
    );
$$;
REVOKE EXECUTE ON FUNCTION public.looker_bot_user_id(uuid) FROM anon, PUBLIC;
GRANT EXECUTE ON FUNCTION public.looker_bot_user_id(uuid) TO authenticated, service_role;

-- The tool's heartbeat and request updates: the company admin, as before, or
-- the company's pull account.
DROP POLICY IF EXISTS "company admin registers looker agent" ON public.looker_sync_agents;
CREATE POLICY "company admin registers looker agent"
  ON public.looker_sync_agents FOR INSERT TO authenticated
  WITH CHECK (
    company_id = (SELECT public.get_member_company(auth.uid()))
    AND (
      (SELECT public.get_member_role(auth.uid())) = 'admin'
      OR public.is_looker_bot(auth.uid(), company_id)
    )
  );

DROP POLICY IF EXISTS "company admin updates looker agent" ON public.looker_sync_agents;
CREATE POLICY "company admin updates looker agent"
  ON public.looker_sync_agents FOR UPDATE TO authenticated
  USING (
    company_id = (SELECT public.get_member_company(auth.uid()))
    AND (
      (SELECT public.get_member_role(auth.uid())) = 'admin'
      OR public.is_looker_bot(auth.uid(), company_id)
    )
  )
  WITH CHECK (company_id = (SELECT public.get_member_company(auth.uid())));

DROP POLICY IF EXISTS "company admin updates looker requests" ON public.looker_sync_requests;
CREATE POLICY "company admin updates looker requests"
  ON public.looker_sync_requests FOR UPDATE TO authenticated
  USING (
    company_id = (SELECT public.get_member_company(auth.uid()))
    AND (
      (SELECT public.get_member_role(auth.uid())) = 'admin'
      OR public.is_looker_bot(auth.uid(), company_id)
    )
  )
  WITH CHECK (company_id = (SELECT public.get_member_company(auth.uid())));
