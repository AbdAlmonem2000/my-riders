-- Four things, all run once in the Supabase SQL Editor:
--   1) Rider notes on the salaries page (per month) and on deduction rows.
--   2) Unknown payroll rows relink themselves once the rider is registered.
--   3) Company activity log: which account (admin or staff member) changed what.

-- ============================================================
-- 1) Notes
-- ============================================================
-- A deduction row's own note (e.g. "سلفة عشان العربية") — shown as a small
-- icon next to the rider, never as a column.
ALTER TABLE public.payroll_deduction_rows
  ADD COLUMN IF NOT EXISTS note text;

-- A rider's note on one month's salaries. row_key is the same key the
-- salary table groups by: the rider's uuid, or 'u:<raw iqama/ID>' for a row
-- not matched to a rider yet (moved to the uuid by the relink below).
CREATE TABLE IF NOT EXISTS public.payroll_salary_notes (
  company_id uuid NOT NULL REFERENCES public.companies(id) ON DELETE CASCADE,
  month smallint NOT NULL CHECK (month BETWEEN 1 AND 12),
  year smallint NOT NULL CHECK (year BETWEEN 2000 AND 2100),
  row_key text NOT NULL,
  note text NOT NULL,
  updated_by uuid,
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (company_id, year, month, row_key)
);
GRANT SELECT, INSERT, UPDATE, DELETE ON public.payroll_salary_notes TO authenticated;
GRANT ALL ON public.payroll_salary_notes TO service_role;
ALTER TABLE public.payroll_salary_notes ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "Admins manage own company salary notes" ON public.payroll_salary_notes;
CREATE POLICY "Admins manage own company salary notes" ON public.payroll_salary_notes
FOR ALL TO authenticated
USING (
  public.is_super_admin(auth.uid())
  OR (company_id = public.get_user_company(auth.uid()) AND public.is_company_active(company_id))
)
WITH CHECK (
  public.is_super_admin(auth.uid())
  OR (company_id = public.get_user_company(auth.uid()) AND public.is_company_active(company_id))
);
DROP POLICY IF EXISTS "Staff read own company salary notes" ON public.payroll_salary_notes;
CREATE POLICY "Staff read own company salary notes" ON public.payroll_salary_notes
FOR SELECT TO authenticated
USING (
  public.get_member_role(auth.uid()) = 'user'
  AND company_id = public.get_member_company(auth.uid())
  AND public.get_member_salaries_access(auth.uid()) IN ('view', 'full')
);
DROP POLICY IF EXISTS "Full-access staff manage own company salary notes" ON public.payroll_salary_notes;
CREATE POLICY "Full-access staff manage own company salary notes" ON public.payroll_salary_notes
FOR ALL TO authenticated
USING (
  public.get_member_role(auth.uid()) = 'user'
  AND company_id = public.get_member_company(auth.uid())
  AND public.get_member_salaries_access(auth.uid()) = 'full'
)
WITH CHECK (
  public.get_member_role(auth.uid()) = 'user'
  AND company_id = public.get_member_company(auth.uid())
  AND public.get_member_salaries_access(auth.uid()) = 'full'
);
DROP POLICY IF EXISTS "Company plan gates salary notes read" ON public.payroll_salary_notes;
CREATE POLICY "Company plan gates salary notes read" ON public.payroll_salary_notes
AS RESTRICTIVE FOR SELECT TO authenticated
USING (public.is_super_admin(auth.uid())
       OR public.get_company_plan_salaries_access(company_id) IN ('view', 'full'));
DROP POLICY IF EXISTS "Company plan gates salary notes insert" ON public.payroll_salary_notes;
CREATE POLICY "Company plan gates salary notes insert" ON public.payroll_salary_notes
AS RESTRICTIVE FOR INSERT TO authenticated
WITH CHECK (public.is_super_admin(auth.uid())
            OR public.get_company_plan_salaries_access(company_id) = 'full');
DROP POLICY IF EXISTS "Company plan gates salary notes update" ON public.payroll_salary_notes;
CREATE POLICY "Company plan gates salary notes update" ON public.payroll_salary_notes
AS RESTRICTIVE FOR UPDATE TO authenticated
USING (public.is_super_admin(auth.uid())
       OR public.get_company_plan_salaries_access(company_id) = 'full');
DROP POLICY IF EXISTS "Company plan gates salary notes delete" ON public.payroll_salary_notes;
CREATE POLICY "Company plan gates salary notes delete" ON public.payroll_salary_notes
AS RESTRICTIVE FOR DELETE TO authenticated
USING (public.is_super_admin(auth.uid())
       OR public.get_company_plan_salaries_access(company_id) = 'full');

-- ============================================================
-- 2) Relink unknown payroll rows to a rider registered later
-- ============================================================
-- An invoice / deduction sheet row whose Iqama/ID didn't match any rider
-- is kept with rider_id NULL and shows as "غير معروف". Once that rider is
-- added (or their Iqama/ID is corrected) on the riders page, every such row
-- in the company is linked to them, and the month-summary values and salary
-- notes recorded under the row's 'u:<key>' move to the rider's uuid.
CREATE INDEX IF NOT EXISTS payroll_invoice_rows_unmatched_idx
  ON public.payroll_invoice_rows(company_id, matched_key) WHERE rider_id IS NULL;
CREATE INDEX IF NOT EXISTS payroll_deduction_rows_unmatched_idx
  ON public.payroll_deduction_rows(company_id, matched_key) WHERE rider_id IS NULL;

CREATE OR REPLACE FUNCTION public.relink_payroll_rows_for_rider(_rider_id uuid)
RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public
AS $$
DECLARE
  r record;
  k text;
  rid text;
BEGIN
  SELECT id, company_id, iqama_number, id_number, deleted_at INTO r
  FROM public.riders WHERE id = _rider_id;
  IF NOT FOUND OR r.deleted_at IS NOT NULL THEN RETURN; END IF;
  rid := r.id::text;

  FOREACH k IN ARRAY ARRAY[NULLIF(btrim(r.iqama_number), ''), NULLIF(btrim(r.id_number), '')] LOOP
    CONTINUE WHEN k IS NULL;

    -- One row per invoice, and never one that already has a row for the rider.
    UPDATE public.payroll_invoice_rows p SET rider_id = r.id, updated_at = now()
    FROM (
      SELECT DISTINCT ON (invoice_id) id FROM public.payroll_invoice_rows
      WHERE company_id = r.company_id AND rider_id IS NULL AND btrim(matched_key) = k
      ORDER BY invoice_id, created_at
    ) pick
    WHERE p.id = pick.id
      AND NOT EXISTS (
        SELECT 1 FROM public.payroll_invoice_rows x
        WHERE x.invoice_id = p.invoice_id AND x.rider_id = r.id
      );

    UPDATE public.payroll_deduction_rows p SET rider_id = r.id, updated_at = now()
    FROM (
      SELECT DISTINCT ON (list_id) id FROM public.payroll_deduction_rows
      WHERE company_id = r.company_id AND rider_id IS NULL AND btrim(matched_key) = k
      ORDER BY list_id, updated_at
    ) pick
    WHERE p.id = pick.id
      AND NOT EXISTS (
        SELECT 1 FROM public.payroll_deduction_rows x
        WHERE x.list_id = p.list_id AND x.rider_id = r.id
      );

    UPDATE public.payroll_summary_values v SET row_key = rid
    WHERE v.company_id = r.company_id AND v.row_key = 'u:' || k
      AND NOT EXISTS (
        SELECT 1 FROM public.payroll_summary_values x
        WHERE x.column_id = v.column_id AND x.row_key = rid
      );

    UPDATE public.payroll_salary_notes n SET row_key = rid
    WHERE n.company_id = r.company_id AND n.row_key = 'u:' || k
      AND NOT EXISTS (
        SELECT 1 FROM public.payroll_salary_notes x
        WHERE x.company_id = n.company_id AND x.year = n.year AND x.month = n.month
          AND x.row_key = rid
      );
  END LOOP;
END;
$$;
REVOKE EXECUTE ON FUNCTION public.relink_payroll_rows_for_rider(uuid) FROM anon, PUBLIC;
GRANT EXECUTE ON FUNCTION public.relink_payroll_rows_for_rider(uuid) TO authenticated, service_role;

CREATE OR REPLACE FUNCTION public.riders_relink_payroll_trigger()
RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public
AS $$
BEGIN
  IF NEW.deleted_at IS NULL AND (
       TG_OP = 'INSERT'
       OR NEW.iqama_number IS DISTINCT FROM OLD.iqama_number
       OR NEW.id_number IS DISTINCT FROM OLD.id_number
       OR OLD.deleted_at IS NOT NULL
     ) THEN
    PERFORM public.relink_payroll_rows_for_rider(NEW.id);
  END IF;
  RETURN NULL;
END;
$$;

DROP TRIGGER IF EXISTS riders_relink_payroll ON public.riders;
CREATE TRIGGER riders_relink_payroll
AFTER INSERT OR UPDATE ON public.riders
FOR EACH ROW EXECUTE FUNCTION public.riders_relink_payroll_trigger();

-- Riders already registered after their rows were uploaded.
DO $$
DECLARE x record;
BEGIN
  FOR x IN
    SELECT DISTINCT rd.id FROM public.riders rd
    WHERE rd.deleted_at IS NULL AND EXISTS (
      SELECT 1 FROM public.payroll_invoice_rows p
      WHERE p.company_id = rd.company_id AND p.rider_id IS NULL
        AND btrim(p.matched_key) IN (btrim(rd.iqama_number), btrim(rd.id_number))
      UNION ALL
      SELECT 1 FROM public.payroll_deduction_rows p
      WHERE p.company_id = rd.company_id AND p.rider_id IS NULL
        AND btrim(p.matched_key) IN (btrim(rd.iqama_number), btrim(rd.id_number))
    )
  LOOP
    PERFORM public.relink_payroll_rows_for_rider(x.id);
  END LOOP;
END $$;

-- ============================================================
-- 3) Company activity log
-- ============================================================
-- One line per change made through the app by a signed-in account: who,
-- which page's data, added / edited / deleted, how many rows, a few rider
-- names, and (for edits) which fields changed. Several saves of the same
-- kind by the same person within two minutes merge into one line, so a
-- 2,000-row upload is one line, not ten. Only the company's main admin
-- account can read it.
CREATE TABLE IF NOT EXISTS public.company_activity_log (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  company_id uuid NOT NULL REFERENCES public.companies(id) ON DELETE CASCADE,
  user_id uuid NOT NULL,
  entity text NOT NULL,
  action text NOT NULL CHECK (action IN ('insert', 'update', 'delete')),
  row_count integer NOT NULL DEFAULT 0,
  labels text[] NOT NULL DEFAULT '{}',
  fields text[] NOT NULL DEFAULT '{}',
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS company_activity_log_company_idx
  ON public.company_activity_log(company_id, updated_at DESC);
GRANT SELECT ON public.company_activity_log TO authenticated;
GRANT ALL ON public.company_activity_log TO service_role;
ALTER TABLE public.company_activity_log ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "Company admin reads own activity log" ON public.company_activity_log;
CREATE POLICY "Company admin reads own activity log" ON public.company_activity_log
FOR SELECT TO authenticated
USING (
  public.is_super_admin(auth.uid())
  OR company_id = public.get_user_company(auth.uid())
);

-- A readable name for one changed row: the rider's name when the row is (or
-- belongs to) a rider, else the row's own name/title.
CREATE OR REPLACE FUNCTION public.activity_row_label(j jsonb)
RETURNS text
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public
AS $$
  SELECT COALESCE(
    NULLIF(j->>'rider_name', ''),
    (SELECT rd.rider_name FROM public.riders rd
      WHERE j ? 'rider_id' AND rd.id::text = j->>'rider_id'),
    NULLIF(j->>'name', ''),
    NULLIF(j->>'column_name', ''),
    NULLIF(j->>'file_name', ''),
    NULLIF(j->>'title', ''),
    NULLIF(j->>'matched_key', '')
  )
$$;

-- Writes one statement's worth of changes for one company: merged into the
-- same person's line for the same table/action from the last two minutes,
-- or a new line.
CREATE OR REPLACE FUNCTION public.activity_log_write(
  _company_id uuid, _user_id uuid, _entity text, _action text,
  _n integer, _labels text[], _fields text[]
)
RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public
AS $$
DECLARE
  _existing bigint;
  _l text[] := ARRAY(SELECT x FROM unnest(COALESCE(_labels, '{}')) x WHERE x IS NOT NULL);
  _f text[] := ARRAY(SELECT DISTINCT x FROM unnest(COALESCE(_fields, '{}')) x WHERE x <> '');
BEGIN
  IF _company_id IS NULL OR _n IS NULL OR _n = 0 THEN RETURN; END IF;
  SELECT id INTO _existing FROM public.company_activity_log
  WHERE company_id = _company_id AND user_id = _user_id AND entity = _entity
    AND action = _action AND updated_at > now() - interval '2 minutes'
  ORDER BY updated_at DESC LIMIT 1;
  IF _existing IS NOT NULL THEN
    UPDATE public.company_activity_log l SET
      row_count = l.row_count + _n,
      labels = (ARRAY(SELECT DISTINCT x FROM unnest(l.labels || _l) x))[1:5],
      fields = ARRAY(SELECT DISTINCT x FROM unnest(l.fields || _f) x),
      updated_at = now()
    WHERE l.id = _existing;
  ELSE
    INSERT INTO public.company_activity_log
      (company_id, user_id, entity, action, row_count, labels, fields)
    VALUES (_company_id, _user_id, _entity, _action, _n, _l[1:5], _f);
  END IF;
END;
$$;
REVOKE EXECUTE ON FUNCTION public.activity_log_write(uuid, uuid, text, text, integer, text[], text[])
  FROM anon, authenticated, PUBLIC;

-- Statement-level trigger body. Each branch only touches the transition
-- tables its own event has (old_rows doesn't exist on INSERT, etc.).
CREATE OR REPLACE FUNCTION public.log_company_activity()
RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public
AS $$
DECLARE
  _uid uuid := auth.uid();
  g record;
BEGIN
  IF _uid IS NULL THEN RETURN NULL; END IF;

  IF TG_OP = 'INSERT' THEN
    FOR g IN
      SELECT (to_jsonb(n)->>'company_id')::uuid AS company_id, count(*)::int AS cnt,
             (array_agg(public.activity_row_label(to_jsonb(n))))[1:5] AS labels
      FROM new_rows n
      GROUP BY to_jsonb(n)->>'company_id'
    LOOP
      PERFORM public.activity_log_write(g.company_id, _uid, TG_TABLE_NAME, 'insert',
                                        g.cnt, g.labels, '{}');
    END LOOP;

  ELSIF TG_OP = 'DELETE' THEN
    FOR g IN
      SELECT (to_jsonb(o)->>'company_id')::uuid AS company_id, count(*)::int AS cnt,
             (array_agg(public.activity_row_label(to_jsonb(o))))[1:5] AS labels
      FROM old_rows o
      GROUP BY to_jsonb(o)->>'company_id'
    LOOP
      PERFORM public.activity_log_write(g.company_id, _uid, TG_TABLE_NAME, 'delete',
                                        g.cnt, g.labels, '{}');
    END LOOP;

  ELSIF EXISTS (SELECT 1 FROM new_rows n WHERE to_jsonb(n) ? 'id') THEN
    -- UPDATE on a table with an id: pair old/new rows, keep only rows where
    -- something besides the timestamps changed, and list those fields.
    FOR g IN
      WITH d AS (
        SELECT to_jsonb(n) AS nj,
               ARRAY(
                 SELECT e.key FROM jsonb_each(to_jsonb(n)) e
                 WHERE e.key NOT IN ('updated_at', 'created_at')
                   AND e.value IS DISTINCT FROM (to_jsonb(o) -> e.key)
               ) AS fs
        FROM new_rows n
        JOIN old_rows o ON to_jsonb(n)->>'id' = to_jsonb(o)->>'id'
      ),
      agg AS (
        SELECT (nj->>'company_id')::uuid AS company_id, count(*)::int AS cnt,
               (array_agg(public.activity_row_label(nj)))[1:5] AS labels,
               string_agg(array_to_string(fs, ','), ',') AS fields_csv
        FROM d
        WHERE cardinality(fs) > 0
        GROUP BY nj->>'company_id'
      )
      SELECT company_id, cnt, labels, string_to_array(COALESCE(fields_csv, ''), ',') AS fields
      FROM agg
    LOOP
      PERFORM public.activity_log_write(g.company_id, _uid, TG_TABLE_NAME, 'update',
                                        g.cnt, g.labels, g.fields);
    END LOOP;

  ELSE
    -- UPDATE on a table keyed without an id (e.g. per-month values).
    FOR g IN
      SELECT (to_jsonb(n)->>'company_id')::uuid AS company_id, count(*)::int AS cnt,
             (array_agg(public.activity_row_label(to_jsonb(n))))[1:5] AS labels
      FROM new_rows n
      GROUP BY to_jsonb(n)->>'company_id'
    LOOP
      PERFORM public.activity_log_write(g.company_id, _uid, TG_TABLE_NAME, 'update',
                                        g.cnt, g.labels, '{}');
    END LOOP;
  END IF;
  RETURN NULL;
END;
$$;

-- Attach to every company-owned table the app edits (only those that exist
-- and carry company_id). Transition tables need one trigger per event.
DO $$
DECLARE
  t text;
BEGIN
  FOREACH t IN ARRAY ARRAY[
    'riders', 'rider_documents', 'company_documents', 'company_letters', 'company_notes',
    'reports', 'report_sheets', 'rider_reports', 'rider_notifications', 'operating_card_stock',
    'payroll_invoices', 'payroll_invoice_sheets', 'payroll_invoice_columns',
    'payroll_invoice_rows', 'payroll_summary_columns', 'payroll_summary_values',
    'payroll_deduction_lists', 'payroll_deduction_rows', 'payroll_deduction_entries',
    'payroll_deduction_months', 'payroll_salary_notes'
  ] LOOP
    IF EXISTS (
      SELECT 1 FROM information_schema.columns
      WHERE table_schema = 'public' AND table_name = t AND column_name = 'company_id'
    ) THEN
      EXECUTE format('DROP TRIGGER IF EXISTS activity_log_ins ON public.%I', t);
      EXECUTE format('DROP TRIGGER IF EXISTS activity_log_upd ON public.%I', t);
      EXECUTE format('DROP TRIGGER IF EXISTS activity_log_del ON public.%I', t);
      EXECUTE format(
        'CREATE TRIGGER activity_log_ins AFTER INSERT ON public.%I
         REFERENCING NEW TABLE AS new_rows
         FOR EACH STATEMENT EXECUTE FUNCTION public.log_company_activity()', t);
      EXECUTE format(
        'CREATE TRIGGER activity_log_upd AFTER UPDATE ON public.%I
         REFERENCING OLD TABLE AS old_rows NEW TABLE AS new_rows
         FOR EACH STATEMENT EXECUTE FUNCTION public.log_company_activity()', t);
      EXECUTE format(
        'CREATE TRIGGER activity_log_del AFTER DELETE ON public.%I
         REFERENCING OLD TABLE AS old_rows
         FOR EACH STATEMENT EXECUTE FUNCTION public.log_company_activity()', t);
    END IF;
  END LOOP;
END $$;
