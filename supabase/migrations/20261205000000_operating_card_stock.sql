-- ============================================================
-- Operating cards that aren't assigned to any rider (yet).
--
-- An operating card normally lives only as rider_documents rows — one per
-- rider on it — so a card with nobody on it had nowhere to exist. This holds
-- such a card (number, plate, expiry, file) until its first rider is added,
-- at which point its details move onto that rider's row and this row is
-- removed; removing a card's last rider moves it back here instead of
-- losing it.
--
-- Only ever read/written by the server functions in
-- operating-cards.functions.ts (service role, after checking the caller's
-- company and permissions) — RLS is on with no policies, so the browser
-- can't reach it directly.
-- ============================================================
CREATE TABLE public.operating_card_stock (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id uuid NOT NULL REFERENCES public.companies(id) ON DELETE CASCADE,
  card_number text NOT NULL,
  -- NULL = the main operating card; otherwise the extra card type's name
  -- ("كرت تشغيل ..."), same as rider_documents.label for that type.
  label text,
  plate_number text,
  expiry_date date,
  storage_path text,
  file_name text,
  created_by uuid,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (company_id, card_number)
);

ALTER TABLE public.operating_card_stock ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON public.operating_card_stock FROM anon, authenticated;
GRANT ALL ON public.operating_card_stock TO service_role;
