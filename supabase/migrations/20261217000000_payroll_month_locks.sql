-- Month lock for الحسابات (invoices, deductions, salaries).
--
-- Once a month's salaries are final, the admin locks the month: from then on
-- nothing that changes that month's money can be written — no applying or
-- cancelling a deduction, no re-calculating it, no editing an invoice's rows,
-- columns or sheets, no manual salary columns — until the month is unlocked
-- again. Enforced here in the database (triggers), not only by hiding buttons,
-- so a second open tab, another staff member, or any server function is
-- blocked the same way. Salary notes stay editable (they don't change money).

CREATE TABLE IF NOT EXISTS public.payroll_month_locks (
  company_id uuid NOT NULL REFERENCES public.companies(id) ON DELETE CASCADE,
  month smallint NOT NULL CHECK (month BETWEEN 1 AND 12),
  year smallint NOT NULL CHECK (year BETWEEN 2000 AND 2100),
  locked_by uuid,
  locked_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (company_id, year, month)
);
GRANT SELECT, INSERT, UPDATE, DELETE ON public.payroll_month_locks TO authenticated;
GRANT ALL ON public.payroll_month_locks TO service_role;
ALTER TABLE public.payroll_month_locks ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "Company members manage own month locks" ON public.payroll_month_locks;
CREATE POLICY "Company members manage own month locks" ON public.payroll_month_locks
FOR ALL TO authenticated
USING (
  public.is_super_admin((SELECT auth.uid()))
  OR (company_id = public.get_user_company((SELECT auth.uid())) AND public.is_company_active(company_id))
)
WITH CHECK (
  public.is_super_admin((SELECT auth.uid()))
  OR (company_id = public.get_user_company((SELECT auth.uid())) AND public.is_company_active(company_id))
);

-- Raises when (company, year, month) is locked. A company that no longer
-- exists (its whole data being deleted by cascade) is never blocked.
CREATE OR REPLACE FUNCTION public.payroll_assert_month_unlocked(
  _company uuid, _year integer, _month integer
) RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  IF _company IS NULL OR _year IS NULL OR _month IS NULL THEN
    RETURN;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM public.companies WHERE id = _company) THEN
    RETURN;
  END IF;
  IF EXISTS (
    SELECT 1 FROM public.payroll_month_locks
    WHERE company_id = _company AND year = _year AND month = _month
  ) THEN
    RAISE EXCEPTION 'الشهر ده مقفول (%/%) — افتح القفل من صفحة الرواتب الأول لو محتاج تعدّل', _month, _year
      USING ERRCODE = 'P0001';
  END IF;
END;
$$;

-- Tables that carry company/year/month directly.
CREATE OR REPLACE FUNCTION public.payroll_lock_guard_direct()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  IF TG_OP IN ('UPDATE', 'DELETE') THEN
    PERFORM public.payroll_assert_month_unlocked(OLD.company_id, OLD.year, OLD.month);
  END IF;
  IF TG_OP IN ('INSERT', 'UPDATE') THEN
    PERFORM public.payroll_assert_month_unlocked(NEW.company_id, NEW.year, NEW.month);
    RETURN NEW;
  END IF;
  RETURN OLD;
END;
$$;

-- Tables that belong to an invoice (sheets, columns, rows).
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
  -- An invoice row's rider link being cleared because the rider was deleted
  -- (ON DELETE SET NULL), or its note changing, doesn't touch the money.
  IF TG_TABLE_NAME = 'payroll_invoice_rows' AND TG_OP = 'UPDATE'
     AND NEW.data IS NOT DISTINCT FROM OLD.data
     AND NEW.manual_adjustment IS NOT DISTINCT FROM OLD.manual_adjustment THEN
    RETURN NEW;
  END IF;
  _invoice := CASE WHEN TG_OP = 'DELETE' THEN OLD.invoice_id ELSE NEW.invoice_id END;
  SELECT company_id, year, month INTO inv FROM public.payroll_invoices WHERE id = _invoice;
  -- Invoice already gone: this is its own cascade delete, which the
  -- invoice's trigger already allowed or blocked.
  IF FOUND THEN
    PERFORM public.payroll_assert_month_unlocked(inv.company_id, inv.year, inv.month);
  END IF;
  IF TG_OP = 'DELETE' THEN
    RETURN OLD;
  END IF;
  RETURN NEW;
END;
$$;

-- Manual salary-column values belong to a summary column (which has the month).
CREATE OR REPLACE FUNCTION public.payroll_lock_guard_summary_value()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  col record;
BEGIN
  SELECT company_id, year, month INTO col FROM public.payroll_summary_columns
  WHERE id = CASE WHEN TG_OP = 'DELETE' THEN OLD.column_id ELSE NEW.column_id END;
  IF FOUND THEN
    PERFORM public.payroll_assert_month_unlocked(col.company_id, col.year, col.month);
  END IF;
  IF TG_OP = 'DELETE' THEN
    RETURN OLD;
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS payroll_lock_guard ON public.payroll_invoices;
CREATE TRIGGER payroll_lock_guard BEFORE INSERT OR UPDATE OR DELETE ON public.payroll_invoices
FOR EACH ROW EXECUTE FUNCTION public.payroll_lock_guard_direct();

DROP TRIGGER IF EXISTS payroll_lock_guard ON public.payroll_summary_columns;
CREATE TRIGGER payroll_lock_guard BEFORE INSERT OR UPDATE OR DELETE ON public.payroll_summary_columns
FOR EACH ROW EXECUTE FUNCTION public.payroll_lock_guard_direct();

DROP TRIGGER IF EXISTS payroll_lock_guard ON public.payroll_deduction_months;
CREATE TRIGGER payroll_lock_guard BEFORE INSERT OR UPDATE OR DELETE ON public.payroll_deduction_months
FOR EACH ROW EXECUTE FUNCTION public.payroll_lock_guard_direct();

DROP TRIGGER IF EXISTS payroll_lock_guard ON public.payroll_deduction_entries;
CREATE TRIGGER payroll_lock_guard BEFORE INSERT OR UPDATE OR DELETE ON public.payroll_deduction_entries
FOR EACH ROW EXECUTE FUNCTION public.payroll_lock_guard_direct();

DROP TRIGGER IF EXISTS payroll_lock_guard ON public.payroll_invoice_sheets;
CREATE TRIGGER payroll_lock_guard BEFORE INSERT OR UPDATE OR DELETE ON public.payroll_invoice_sheets
FOR EACH ROW EXECUTE FUNCTION public.payroll_lock_guard_invoice_child();

DROP TRIGGER IF EXISTS payroll_lock_guard ON public.payroll_invoice_columns;
CREATE TRIGGER payroll_lock_guard BEFORE INSERT OR UPDATE OR DELETE ON public.payroll_invoice_columns
FOR EACH ROW EXECUTE FUNCTION public.payroll_lock_guard_invoice_child();

DROP TRIGGER IF EXISTS payroll_lock_guard ON public.payroll_invoice_rows;
CREATE TRIGGER payroll_lock_guard BEFORE INSERT OR UPDATE OR DELETE ON public.payroll_invoice_rows
FOR EACH ROW EXECUTE FUNCTION public.payroll_lock_guard_invoice_child();

DROP TRIGGER IF EXISTS payroll_lock_guard ON public.payroll_summary_values;
CREATE TRIGGER payroll_lock_guard BEFORE INSERT OR UPDATE OR DELETE ON public.payroll_summary_values
FOR EACH ROW EXECUTE FUNCTION public.payroll_lock_guard_summary_value();
