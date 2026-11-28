-- Replaces the per-row "manual adjustment amount + note" field with a more
-- general mechanism: the admin can add their own named column (e.g. "مكافأة
-- رمضان", "خصم غياب"), tag it addition/deduction exactly like an uploaded
-- column, optionally bulk-fill one value across every rider, and still
-- individually edit any row afterward — all through the SAME column-role
-- and per-cell-edit machinery already built for uploaded columns, rather
-- than a separate, parallel one-off field. Confirmed with the company
-- owner before writing this migration.

ALTER TABLE public.payroll_invoice_rows
  DROP COLUMN manual_adjustment,
  DROP COLUMN manual_note;

-- Distinguishes an admin-added column (no uploaded sheet ever backs it) from
-- one that came from a sheet — column_sources never attributes a manual
-- column to any sheet, but updateInvoiceRowData's "attribute a freshly-
-- filled-in blank cell to the most recent sheet" backfill must skip manual
-- columns specifically, or an edited manual column would be wrongly
-- attributed to an unrelated sheet and then silently stripped if that sheet
-- is later deleted.
ALTER TABLE public.payroll_invoice_columns
  ADD COLUMN is_manual boolean NOT NULL DEFAULT false,
  ADD COLUMN note text;
