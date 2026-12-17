-- ============================================================
-- Looker pulls for a period: report_date_to set = re-pull and replace every
-- day from report_date to report_date_to (both included). NULL keeps the old
-- meaning (one day, or "pull the missing days" when report_date is NULL too).
-- ============================================================
ALTER TABLE public.looker_sync_requests
  ADD COLUMN IF NOT EXISTS report_date_to date;

ALTER TABLE public.looker_sync_requests
  DROP CONSTRAINT IF EXISTS looker_sync_requests_range_check;
ALTER TABLE public.looker_sync_requests
  ADD CONSTRAINT looker_sync_requests_range_check CHECK (
    report_date_to IS NULL
    OR (report_date IS NOT NULL
        AND report_date_to >= report_date
        AND report_date_to - report_date <= 30)
  );
