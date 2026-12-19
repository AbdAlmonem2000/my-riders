import { useEffect } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { supabase } from "@/integrations/supabase/client";

// Live updates for the whole app: whenever a row changes in one of these
// tables — saved on this page, in another tab, by another user of the same
// company, or by the server (a document upload that also sets the rider's
// photo, a Looker pull, a linked report re-sync…) — every query on screen
// is read again, and every other cached page is marked out of date so it
// re-reads when opened. No page reload needed to see a change.
//
// Per-rider row tables that one upload fills by the thousand are left out
// (see the migration) — their parent tables change with them.
//
// The tables must be in the supabase_realtime publication (migration
// 20261218000000_realtime_live_updates.sql); row-level security still
// decides which changes this user hears about.
const TABLES = [
  "riders",
  "rider_documents",
  "rider_daily_photos",
  "rider_notifications",
  "reports",
  "report_sheets",
  "companies",
  "company_documents",
  "company_letters",
  "company_notes",
  "company_payments",
  "operating_card_stock",
  "announcements",
  "user_roles",
  "payroll_deduction_lists",
  "payroll_deduction_months",
  "payroll_invoice_columns",
  "payroll_invoice_sheets",
  "payroll_invoices",
  "payroll_month_locks",
  "payroll_salary_notes",
  "payroll_summary_columns",
];

// Left alone: the per-report rider rows are large and have their own
// refresh (notifyReportRowsChanged), and the live Hurrier page and the
// Looker progress keep themselves current.
const SKIP_PREFIXES = ["rider-reports-rows", "hurrier-", "looker-"];

const QUIET_MS = 400; // wait for a burst of changes (a bulk upload) to settle…
const MAX_WAIT_MS = 3000; // …but never longer than this while it keeps going
const BURST_WINDOW_MS = 30_000;
const BURST_LIMIT = 15; // more refreshes than this in 30 s → slow down
const BURST_PAUSE_MS = 30_000;

export function useLiveUpdates(enabled: boolean) {
  const queryClient = useQueryClient();
  useEffect(() => {
    if (!enabled) return;
    let timer: ReturnType<typeof setTimeout> | null = null;
    let pendingSince = 0;
    let recent: number[] = [];
    let pausedUntil = 0;

    const refresh = () => {
      timer = null;
      pendingSince = 0;
      const now = Date.now();
      recent = recent.filter((t) => now - t < BURST_WINDOW_MS);
      if (recent.length >= BURST_LIMIT) pausedUntil = now + BURST_PAUSE_MS;
      recent.push(now);
      void queryClient.invalidateQueries({
        predicate: (q) => {
          const key = String(q.queryKey[0] ?? "");
          return !SKIP_PREFIXES.some((p) => key.startsWith(p));
        },
      });
    };

    const onChange = () => {
      const now = Date.now();
      if (!pendingSince) pendingSince = now;
      if (timer) clearTimeout(timer);
      const wait =
        now < pausedUntil
          ? pausedUntil - now
          : Math.max(0, Math.min(QUIET_MS, pendingSince + MAX_WAIT_MS - now));
      timer = setTimeout(refresh, wait);
    };

    let channel = supabase.channel(`live-updates-${Math.random().toString(36).slice(2)}`);
    for (const table of TABLES) {
      channel = channel.on("postgres_changes", { event: "*", schema: "public", table }, onChange);
    }
    channel.subscribe();

    return () => {
      if (timer) clearTimeout(timer);
      void supabase.removeChannel(channel);
    };
  }, [enabled, queryClient]);
}
