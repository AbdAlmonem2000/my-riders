-- Speed-up only: no access rule changes.
--
-- Row-level security policies call helper functions such as
-- get_user_company(auth.uid()). Written bare like that, Postgres may run the
-- function again for EVERY row it checks — thousands of extra calls on a
-- big table (riders, rider_documents, rider_reports, payroll rows...).
-- Wrapped as (SELECT get_user_company(auth.uid())) it runs once per query
-- and the result is reused. Each of these functions returns one value that
-- depends only on the logged-in user, so the result is identical.
--
-- Rewrites every policy in the public schema in place, and is safe to run
-- more than once (already-wrapped calls are left alone).

DO $$
DECLARE
  p record;
  -- Functions returning one plain value.
  fn_re constant text :=
    '(?<!SELECT )((public\.)?(is_super_admin|get_user_company|get_member_company|get_member_role|has_role|get_member_[a-z_]+_access)\(auth\.uid\(\)(, ''[^'']*''::[a-z_.]+)?\))';
  -- Functions returning an array: the wrapped call gets an explicit cast,
  -- otherwise "x = ANY ((SELECT f()))" reads as a set of rows, not an array.
  areas_re constant text := '(?<!SELECT )((public\.)?get_member_allowed_areas\(auth\.uid\(\)\))';
  riders_re constant text := '(?<!SELECT )((public\.)?get_member_allowed_riders\(auth\.uid\(\)\))';
  new_qual text;
  new_check text;
  changed int := 0;
BEGIN
  FOR p IN
    SELECT schemaname, tablename, policyname, qual, with_check
    FROM pg_policies
    WHERE schemaname = 'public'
  LOOP
    new_qual := p.qual;
    new_check := p.with_check;
    IF new_qual IS NOT NULL THEN
      new_qual := regexp_replace(new_qual, fn_re, '( SELECT \1)', 'g');
      new_qual := regexp_replace(new_qual, areas_re, '(( SELECT \1)::text[])', 'g');
      new_qual := regexp_replace(new_qual, riders_re, '(( SELECT \1)::uuid[])', 'g');
    END IF;
    IF new_check IS NOT NULL THEN
      new_check := regexp_replace(new_check, fn_re, '( SELECT \1)', 'g');
      new_check := regexp_replace(new_check, areas_re, '(( SELECT \1)::text[])', 'g');
      new_check := regexp_replace(new_check, riders_re, '(( SELECT \1)::uuid[])', 'g');
    END IF;
    IF new_qual IS DISTINCT FROM p.qual THEN
      EXECUTE format('ALTER POLICY %I ON %I.%I USING (%s)',
                     p.policyname, p.schemaname, p.tablename, new_qual);
    END IF;
    IF new_check IS DISTINCT FROM p.with_check THEN
      EXECUTE format('ALTER POLICY %I ON %I.%I WITH CHECK (%s)',
                     p.policyname, p.schemaname, p.tablename, new_check);
    END IF;
    IF new_qual IS DISTINCT FROM p.qual OR new_check IS DISTINCT FROM p.with_check THEN
      changed := changed + 1;
    END IF;
  END LOOP;
  RAISE NOTICE 'policies sped up: %', changed;
END $$;

-- The salaries page reads every deduction row and entry of a company at once.
CREATE INDEX IF NOT EXISTS payroll_deduction_rows_company_id_idx
  ON public.payroll_deduction_rows (company_id);
CREATE INDEX IF NOT EXISTS payroll_deduction_entries_company_id_idx
  ON public.payroll_deduction_entries (company_id);
