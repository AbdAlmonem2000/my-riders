-- The operating_card_stock table was created from an earlier version of its
-- migration, before the card type column was added to it. Add it here
-- (no-op where it already exists).
--
-- NULL = the main operating card; otherwise the extra card type's name
-- ("كرت تشغيل ..."), same as rider_documents.label for that type.
ALTER TABLE public.operating_card_stock ADD COLUMN IF NOT EXISTS label text;

-- Make the API see the new column right away.
NOTIFY pgrst, 'reload schema';
