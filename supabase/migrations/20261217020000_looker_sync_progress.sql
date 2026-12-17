-- ============================================================
-- Looker pulls: live progress. While a pull runs, the tool on the company's
-- PC writes how far it got here every few seconds, so the Reports page can
-- show a progress bar and the time left; after it ends (or is cut off) it
-- says which days were pulled and which are still missing.
--
--   { total, dates[], done[], failed[{date, error}], current, step, steps,
--     startedAt, dayStartedAt, updatedAt }
--
-- NULL for older requests and for runs on an old copy of the tool.
-- ============================================================
ALTER TABLE public.looker_sync_requests
  ADD COLUMN IF NOT EXISTS progress jsonb;
