// Keeps monthly reports linked to the Salaries page up to date from the
// other accounts pages (deductions, invoices): whenever one of them changes
// a month's deductions or invoices, every linked month's salary rows are
// worked out again here — the same way the Salaries page does — and any
// linked sheet whose rows changed is re-synced. No need to open Salaries.
import { useEffect, useRef } from "react";
import { useQueryClient, type QueryClient } from "@tanstack/react-query";
import { supabase } from "@/integrations/supabase/client";
import { getMonthlySummary } from "@/lib/payroll-invoices.functions";
import { getMonthDeductions } from "@/lib/payroll-deductions.functions";
import { syncSalarySheet, type SalaryLink } from "@/lib/reports.functions";
import { notifyReportRowsChanged } from "@/lib/use-rider-reports-rows";
import type { Lang, TranslationKey } from "@/lib/i18n";
import {
  appliedListsOf,
  buildReportRows,
  buildSalaryRows,
  rowsHash,
  salaryValues,
  type ComputedColumn,
} from "@/components/accounts/salary-values";

// Called by a page right after it changed a month's deductions or
// invoices: the auto-sync below (if mounted) picks it up.
const PAYROLL_CHANGED = "payroll-changed";
export function notifyPayrollChanged() {
  if (typeof window !== "undefined") window.dispatchEvent(new Event(PAYROLL_CHANGED));
}

export async function syncLinkedReports(
  queryClient: QueryClient,
  companyId: string,
  t: (key: TranslationKey) => string,
  lang: Lang,
) {
  const { data: sheets, error } = await supabase
    .from("report_sheets")
    .select("id, report_id, salary_link")
    .eq("company_id", companyId)
    .not("salary_link", "is", null);
  // No salary_link column yet, or nothing linked.
  if (error || !sheets || sheets.length === 0) return;
  const { data: reports } = await supabase
    .from("reports")
    .select("id, month, year, day")
    .in(
      "id",
      sheets.map((s) => s.report_id),
    );
  const reportById = new Map((reports ?? []).map((r) => [r.id, r]));

  for (const sheet of sheets) {
    const report = reportById.get(sheet.report_id);
    if (!report || report.day !== null) continue;
    const link = sheet.salary_link as unknown as SalaryLink;
    if (!link?.columns) continue;
    // The rider name/Iqama/ID headings are in the language it was linked in.
    if (link.lang && link.lang !== lang) continue;
    const month = String(report.month);
    const year = String(report.year);
    // Read fresh (the change that triggered this just made the cache stale),
    // under the Salaries page's own keys so it opens with them already there.
    const [summary, deductions] = await Promise.all([
      queryClient.fetchQuery({
        queryKey: ["payroll-invoices-summary", companyId, month, year],
        queryFn: () => getMonthlySummary(supabase, companyId, report.month, report.year),
        staleTime: 0,
      }),
      queryClient.fetchQuery({
        queryKey: ["payroll-month-deductions", companyId, month, year],
        queryFn: () => getMonthDeductions(supabase, companyId, report.month, report.year),
        staleTime: 0,
      }),
    ]);
    const applied = appliedListsOf(deductions);
    const salaryRows = buildSalaryRows(summary.rows, deductions.cells, applied);
    const { columnValue } = salaryValues(summary, applied);
    const computed = (link.computed ?? []) as ComputedColumn[];
    const rows = buildReportRows(
      salaryRows,
      link.columns,
      (r, key) => columnValue(r, key, computed),
      t,
    );
    const hash = rowsHash(rows);
    if (hash === link.hash) continue;
    const res = await syncSalarySheet({
      data: {
        sheetId: sheet.id,
        headers: rows.length > 0 ? Object.keys(rows[0]) : [],
        iqamaColumn: t("invoices.iqamaLabel"),
        idColumn: t("invoices.idNumberLabel"),
        rows,
        hash,
      },
    });
    if (res.synced && res.reportId) {
      notifyReportRowsChanged(queryClient, res.reportId);
      void queryClient.invalidateQueries({
        queryKey: ["salary-report-link", companyId, month, year],
      });
    }
  }
  void queryClient.invalidateQueries({ queryKey: ["admin-reports-monthly"] });
  void queryClient.invalidateQueries({ queryKey: ["report-sheets"] });
}

// On a page that changes deductions or invoices: whenever it reports a
// change (notifyPayrollChanged), the linked reports are re-synced after a short pause (so a run of quick edits syncs once).
// `enabled`: an editor who sees every rider (a staff account limited to some
// riders would drop the rest from the report).
export function useLinkedReportAutoSync(
  companyId: string | null | undefined,
  enabled: boolean,
  t: (key: TranslationKey) => string,
  lang: Lang,
) {
  const queryClient = useQueryClient();
  const latest = useRef({ t, lang });
  latest.current = { t, lang };
  useEffect(() => {
    if (!companyId || !enabled) return;
    let timer: ReturnType<typeof setTimeout> | null = null;
    let running = false;
    let again = false;
    const run = async () => {
      if (running) {
        again = true;
        return;
      }
      running = true;
      try {
        await syncLinkedReports(queryClient, companyId, latest.current.t, latest.current.lang);
      } catch (err) {
        console.error("linked report sync failed", err);
      } finally {
        running = false;
        if (again) {
          again = false;
          void run();
        }
      }
    };
    const onChange = () => {
      if (timer) clearTimeout(timer);
      timer = setTimeout(() => void run(), 400);
    };
    window.addEventListener(PAYROLL_CHANGED, onChange);
    return () => {
      window.removeEventListener(PAYROLL_CHANGED, onChange);
      if (timer) clearTimeout(timer);
    };
  }, [companyId, enabled, queryClient]);
}
