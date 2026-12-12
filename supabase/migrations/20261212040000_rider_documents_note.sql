-- Optional free text kept with a rider's document (e.g. a policy number or
-- a remark), shown on the document's card in the rider's profile.
ALTER TABLE public.rider_documents ADD COLUMN IF NOT EXISTS note text;
