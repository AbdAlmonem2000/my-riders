-- Live updates everywhere: a change to any of these tables (made on this
-- page, another tab, another user of the same company, or the server) is
-- pushed to every open admin page, which then re-reads what it shows — no
-- page reload needed. Realtime still applies each table's row-level
-- security, so a company only hears about its own rows.
--
-- Not added on purpose: rider_reports (the big per-rider daily rows — they
-- have their own refresh), the Looker/Hurrier sync tables (they change
-- every few seconds while a sync runs), push subscriptions and read marks,
-- and the per-rider row tables a single upload writes by the thousand
-- (invoice/deduction rows, summary values, the activity log): every change
-- is checked against row-level security once per open screen, which on a
-- small database slows everything down during a big upload. Their parent
-- tables (sheets, lists, invoices, months) change with them, so screens
-- still refresh. Dropped below in case an earlier copy of this file added
-- them.
DO $$
DECLARE
  t text;
BEGIN
  FOREACH t IN ARRAY ARRAY[
    'riders',
    'rider_documents',
    'rider_daily_photos',
    'rider_notifications',
    'reports',
    'report_sheets',
    'companies',
    'company_documents',
    'company_letters',
    'company_notes',
    'company_payments',
    'operating_card_stock',
    'announcements',
    'user_roles',
    'payroll_deduction_lists',
    'payroll_deduction_months',
    'payroll_invoice_columns',
    'payroll_invoice_sheets',
    'payroll_invoices',
    'payroll_month_locks',
    'payroll_salary_notes',
    'payroll_summary_columns'
  ]
  LOOP
    IF to_regclass('public.' || t) IS NOT NULL AND NOT EXISTS (
      SELECT 1 FROM pg_publication_tables
      WHERE pubname = 'supabase_realtime' AND schemaname = 'public' AND tablename = t
    ) THEN
      EXECUTE format('ALTER PUBLICATION supabase_realtime ADD TABLE public.%I', t);
    END IF;
  END LOOP;
END $$;

DO $$
DECLARE
  t text;
BEGIN
  FOREACH t IN ARRAY ARRAY[
    'company_activity_log',
    'payroll_deduction_entries',
    'payroll_deduction_rows',
    'payroll_invoice_rows',
    'payroll_summary_values'
  ]
  LOOP
    IF EXISTS (
      SELECT 1 FROM pg_publication_tables
      WHERE pubname = 'supabase_realtime' AND schemaname = 'public' AND tablename = t
    ) THEN
      EXECUTE format('ALTER PUBLICATION supabase_realtime DROP TABLE public.%I', t);
    END IF;
  END LOOP;
END $$;
