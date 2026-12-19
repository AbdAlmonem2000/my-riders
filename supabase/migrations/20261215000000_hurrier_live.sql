-- "مباشر" (Live): each company links its OWN HungerStation Partner Center
-- account from the Live page, and the riders' live numbers are kept here.
--
--   hurrier_connections      one row per company: the linked email and the
--                            link's state. Company admins only.
--   hurrier_connection_secrets  the session (tokens, the pending login while
--                            the code is awaited), encrypted by the server.
--                            No policies at all: only the server (service
--                            role) ever reads or writes it.
--   hurrier_live_riders      one row per rider the Partner Center reports.
--                            Admins see the whole company; staff see only
--                            rows matched to a rider they can already see.
--
-- Run once in the Supabase SQL Editor. Safe to run again.

CREATE TABLE IF NOT EXISTS public.hurrier_connections (
  company_id uuid PRIMARY KEY REFERENCES public.companies(id) ON DELETE CASCADE,
  email text NOT NULL,
  -- pending_code: password accepted, waiting for the emailed code
  -- connected:    data is being pulled
  -- needs_reauth: the Partner Center session ended; a new code is needed
  -- error:        the last pull failed (see last_error)
  status text NOT NULL DEFAULT 'pending_code'
    CHECK (status IN ('pending_code', 'connected', 'needs_reauth', 'error')),
  last_error text,
  last_synced_at timestamptz,
  -- Set while a pull runs, so two viewers never pull at the same time.
  sync_started_at timestamptz,
  connected_by uuid REFERENCES auth.users(id) ON DELETE SET NULL,
  -- Company-wide numbers from the last pull (check-ins, orders, rates).
  summary jsonb,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

ALTER TABLE public.hurrier_connections ADD COLUMN IF NOT EXISTS summary jsonb;

CREATE TABLE IF NOT EXISTS public.hurrier_connection_secrets (
  company_id uuid PRIMARY KEY REFERENCES public.companies(id) ON DELETE CASCADE,
  -- AES-GCM ciphertext (base64) of a JSON blob; the key is the worker
  -- secret HURRIER_ENC_KEY and never reaches the database.
  payload text NOT NULL,
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS public.hurrier_live_riders (
  company_id uuid NOT NULL REFERENCES public.companies(id) ON DELETE CASCADE,
  -- The rider's employee id on HungerStation's side.
  external_id text NOT NULL,
  -- Matched to our roster: employee id = riders.id_number; NULL if no match.
  rider_id uuid REFERENCES public.riders(id) ON DELETE SET NULL,
  rider_name text,
  -- Partner Center's status as-is: working / ready / late / break / ...
  status text,
  status_label text,
  -- The rest of what Partner Center gives for this rider (utr,
  -- acceptance_rate, wallet_balance, vehicle, phone, shift times, ...).
  metrics jsonb NOT NULL DEFAULT '{}'::jsonb,
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (company_id, external_id)
);
CREATE INDEX IF NOT EXISTS hurrier_live_riders_rider_id_idx
  ON public.hurrier_live_riders (rider_id);

ALTER TABLE public.hurrier_connections ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.hurrier_connection_secrets ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.hurrier_live_riders ENABLE ROW LEVEL SECURITY;

-- Every write goes through the server; the browser only reads.
DROP POLICY IF EXISTS "company admin reads hurrier connection" ON public.hurrier_connections;
CREATE POLICY "company admin reads hurrier connection"
  ON public.hurrier_connections FOR SELECT TO authenticated
  USING (
    company_id = (SELECT public.get_member_company(auth.uid()))
    AND (SELECT public.get_member_role(auth.uid())) = 'admin'
  );

DROP POLICY IF EXISTS "company admin reads live riders" ON public.hurrier_live_riders;
CREATE POLICY "company admin reads live riders"
  ON public.hurrier_live_riders FOR SELECT TO authenticated
  USING (
    company_id = (SELECT public.get_member_company(auth.uid()))
    AND (SELECT public.get_member_role(auth.uid())) = 'admin'
  );

-- Staff: only riders they can already see. The riders table's own staff
-- policy (allowed areas + allowed riders) does the scoping inside EXISTS.
DROP POLICY IF EXISTS "staff read live riders they can see" ON public.hurrier_live_riders;
CREATE POLICY "staff read live riders they can see"
  ON public.hurrier_live_riders FOR SELECT TO authenticated
  USING (
    company_id = (SELECT public.get_member_company(auth.uid()))
    AND (SELECT public.get_member_role(auth.uid())) = 'user'
    AND (SELECT public.get_member_riders_access(auth.uid())) IN ('view', 'full')
    AND rider_id IS NOT NULL
    AND EXISTS (SELECT 1 FROM public.riders r WHERE r.id = hurrier_live_riders.rider_id)
  );

-- The link's state for anyone in the company (staff included), without
-- the email: drives the green dot in the sidebar and the "last updated" line.
CREATE OR REPLACE FUNCTION public.get_hurrier_status()
RETURNS TABLE (status text, last_synced_at timestamptz)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public
AS $$
  SELECT c.status, c.last_synced_at
  FROM public.hurrier_connections c
  WHERE c.company_id = public.get_member_company(auth.uid())
$$;
REVOKE EXECUTE ON FUNCTION public.get_hurrier_status() FROM anon, PUBLIC;
GRANT EXECUTE ON FUNCTION public.get_hurrier_status() TO authenticated;

-- Live updates in the browser (Realtime still applies the policies above).
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_publication_tables
    WHERE pubname = 'supabase_realtime' AND schemaname = 'public'
      AND tablename = 'hurrier_live_riders'
  ) THEN
    ALTER PUBLICATION supabase_realtime ADD TABLE public.hurrier_live_riders;
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM pg_publication_tables
    WHERE pubname = 'supabase_realtime' AND schemaname = 'public'
      AND tablename = 'hurrier_connections'
  ) THEN
    ALTER PUBLICATION supabase_realtime ADD TABLE public.hurrier_connections;
  END IF;
END $$;
-- Deletes carry the full row, so a removed rider disappears from every
-- open page (and Realtime can check the policy on it).
ALTER TABLE public.hurrier_live_riders REPLICA IDENTITY FULL;
