-- Some official company documents (founding contract, etc.) never expire:
-- a NULL expiry_date means "no expiry" — no countdown, never flagged.
ALTER TABLE public.company_documents ALTER COLUMN expiry_date DROP NOT NULL;
