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
  fn_re constant text :=
    '(?<!SELECT )((public\.)?(is_super_admin|get_user_company|get_member_company|get_member_role|get_member_allowed_areas|get_member_allowed_riders|has_role)\(auth\.uid\(\)(, ''[^'']*''::[a-z_.]+)?\))';
  new_qual text;
  new_check text;
  changed int := 0;
BEGIN
  FOR p IN
    SELECT schemaname, tablename, policyname, qual, with_check
    FROM pg_policies
    WHERE schemaname = 'public'
  LOOP
    new_qual := CASE WHEN p.qual IS NULL THEN NULL
                     ELSE regexp_replace(p.qual, fn_re, '( SELECT \1)', 'g') END;
    new_check := CASE WHEN p.with_check IS NULL THEN NULL
                      ELSE regexp_replace(p.with_check, fn_re, '( SELECT \1)', 'g') END;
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
