-- Staff with full reports access (including each company's hidden Looker
-- pull account) can upload daily reports — the server functions already
-- allow it — but the "reports" storage bucket only ever let admins write the
-- raw file, so every staff/pull-account upload was refused at the storage
-- step. Give the same file access the reports page itself grants.
DROP POLICY IF EXISTS "Full-access staff upload report files" ON storage.objects;
CREATE POLICY "Full-access staff upload report files" ON storage.objects
FOR INSERT TO authenticated
WITH CHECK (
  bucket_id = 'reports'
  AND public.get_member_role(auth.uid()) = 'user'
  AND public.get_member_reports_access(auth.uid()) = 'full'
);

DROP POLICY IF EXISTS "Full-access staff delete report files" ON storage.objects;
CREATE POLICY "Full-access staff delete report files" ON storage.objects
FOR DELETE TO authenticated
USING (
  bucket_id = 'reports'
  AND public.get_member_role(auth.uid()) = 'user'
  AND public.get_member_reports_access(auth.uid()) = 'full'
);

DROP POLICY IF EXISTS "Staff read report files" ON storage.objects;
CREATE POLICY "Staff read report files" ON storage.objects
FOR SELECT TO authenticated
USING (
  bucket_id = 'reports'
  AND public.get_member_role(auth.uid()) = 'user'
  AND public.get_member_reports_access(auth.uid()) IN ('view', 'full')
);

-- The page uploads with upsert, which Storage also checks against UPDATE.
DROP POLICY IF EXISTS "Full-access staff update report files" ON storage.objects;
CREATE POLICY "Full-access staff update report files" ON storage.objects
FOR UPDATE TO authenticated
USING (
  bucket_id = 'reports'
  AND public.get_member_role(auth.uid()) = 'user'
  AND public.get_member_reports_access(auth.uid()) = 'full'
)
WITH CHECK (
  bucket_id = 'reports'
  AND public.get_member_role(auth.uid()) = 'user'
  AND public.get_member_reports_access(auth.uid()) = 'full'
);
