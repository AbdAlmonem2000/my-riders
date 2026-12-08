-- Let report uploaders clear entries from the Looker pull history on the
-- Reports page. A request the PC is running right now can't be deleted
-- (it would just reappear as a failed write-back); a pending one can, which
-- also cancels it.
GRANT DELETE ON public.looker_sync_requests TO authenticated;

CREATE POLICY "report uploaders delete looker requests"
  ON public.looker_sync_requests FOR DELETE TO authenticated
  USING (
    company_id = (SELECT public.get_member_company(auth.uid()))
    AND status <> 'running'
    AND (
      (SELECT public.get_member_role(auth.uid())) = 'admin'
      OR (SELECT public.get_member_reports_access(auth.uid())) = 'full'
    )
  );
