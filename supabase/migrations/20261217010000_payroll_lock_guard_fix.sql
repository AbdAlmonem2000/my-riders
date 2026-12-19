-- Fix: payroll_lock_guard_invoice_child referenced NEW.manual_adjustment on
-- payroll_invoice_rows, a column dropped in 20261128000000. Any UPDATE of an
-- invoice row (e.g. linking a newly-added rider to existing invoice rows by
-- iqama/ID) failed with: record "new" has no field "manual_adjustment".
-- Only `data` carries the row's money now.

CREATE OR REPLACE FUNCTION public.payroll_lock_guard_invoice_child()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  inv record;
  _invoice uuid;
BEGIN
  -- An invoice row's rider link being set/cleared (new rider linked, or rider
  -- deleted -> ON DELETE SET NULL) doesn't touch the money.
  IF TG_TABLE_NAME = 'payroll_invoice_rows' AND TG_OP = 'UPDATE'
     AND NEW.data IS NOT DISTINCT FROM OLD.data THEN
    RETURN NEW;
  END IF;
  _invoice := CASE WHEN TG_OP = 'DELETE' THEN OLD.invoice_id ELSE NEW.invoice_id END;
  SELECT company_id, year, month INTO inv FROM public.payroll_invoices WHERE id = _invoice;
  IF FOUND THEN
    PERFORM public.payroll_assert_month_unlocked(inv.company_id, inv.year, inv.month);
  END IF;
  IF TG_OP = 'DELETE' THEN
    RETURN OLD;
  END IF;
  RETURN NEW;
END;
$$;
