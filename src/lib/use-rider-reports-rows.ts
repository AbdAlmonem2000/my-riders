import { useEffect, useMemo } from "react";
import { useQueries, useQueryClient, type QueryClient } from "@tanstack/react-query";
import { supabase } from "@/integrations/supabase/client";
import { fetchAllRows } from "@/lib/supabase-paginate";

export type RiderReportRow = {
  rider_id: string;
  report_id: string;
  data: unknown;
  columns: unknown;
  // Set on a day report's row that carries a month-to-date sheet (see
  // dropStaleMonthSnapshots below).
  monthSnapshot?: MonthSnapshot;
};

type MonthSnapshot = { month: string; dayOrder: number; columns: string[] };

// ---------------------------------------------------------------------------
// Month-to-date sheets.
//
// Some sheets merged into a day report aren't that day's numbers at all but
// the month so far (e.g. Looker's "Delivery Quality Segmentation": first
// column "Month", one row per rider with the month's running totals). Every
// day of the month carries a copy, so adding the days up counted the same
// month again and again (36 verifications became 36 × the number of days).
// Such a sheet is recognised by its first header being "Month"; across a
// period only the latest day's copy of its columns is kept per rider and
// month, so a period that spans several months still adds the months up.
function isMonthSheet(headers: string[]): boolean {
  return (headers[0] ?? "").trim().toLowerCase() === "month";
}

function dropStaleMonthSnapshots(rows: RiderReportRow[]): RiderReportRow[] {
  const latest = new Map<string, number>(); // rider|month -> latest dayOrder
  for (const r of rows) {
    if (!r.monthSnapshot) continue;
    const key = `${r.rider_id}|${r.monthSnapshot.month}`;
    if ((latest.get(key) ?? -1) < r.monthSnapshot.dayOrder)
      latest.set(key, r.monthSnapshot.dayOrder);
  }
  if (latest.size === 0) return rows;
  return rows.map((r) => {
    const s = r.monthSnapshot;
    if (!s || latest.get(`${r.rider_id}|${s.month}`) === s.dayOrder) return r;
    const data = { ...((r.data ?? {}) as Record<string, unknown>) };
    for (const c of s.columns) delete data[c];
    return { ...r, data };
  });
}

// Shared by the daily and monthly overview pages. Cached per report_id, not
// per date-range/selection — a range used to be one queryKey (the whole
// array of report ids), so widening/narrowing it by even a single day/month,
// or just switching back and forth between two overlapping periods, was a
// brand-new cache key and re-downloaded every row of every report in it from
// scratch. A full month already means ~30 report_ids × ~400+ riders each on
// the daily page; this only grows. Keying one query per report_id instead
// means a range/selection change only ever fetches the report_ids that
// weren't already cached — current and previous share the exact same
// per-id cache too, so flipping back to an already-seen period is instant.
//
// A report's rows are effectively immutable once uploaded — a "replace"
// re-upload deletes the old report_id entirely and creates a new one; the
// rarer "merge" re-upload is the only path that changes rows in place under
// the same report_id. Nothing currently invalidates this cache key when that
// happens, so a moderate staleTime lets it self-heal within a few minutes
// instead of caching forever, without undoing the point of caching per
// report_id at all.
const ROWS_STALE_MS = 5 * 60 * 1000;

// A report whose rows changed in place (a sheet linked to the Salaries page
// re-synced): its cached rows are dropped here and in every other open tab,
// so the dashboards show the new values at once instead of up to 5 minutes
// later.
const ROWS_CHANNEL = "rider-reports-rows-changed";
export function notifyReportRowsChanged(queryClient: QueryClient, reportId: string) {
  void queryClient.invalidateQueries({ queryKey: ["rider-reports-rows", reportId] });
  try {
    const ch = new BroadcastChannel(ROWS_CHANNEL);
    ch.postMessage(reportId);
    ch.close();
  } catch {
    // No BroadcastChannel — other tabs catch up when their cache goes stale.
  }
}

// ---------------------------------------------------------------------------
// Batched loading.
//
// Each report_id still gets its own cache entry, but the ids requested in the
// same tick are fetched together a few reports per request — a month on the
// daily dashboard used to fire ~60 requests at once, which queued up on the
// database. And instead of downloading each row's `columns` array (the same
// ~50 column names repeated on every rider's row — ~40% of the payload), the
// column order is rebuilt from the report's sheets (report_sheets.headers, in
// upload order): a row's stored `columns` is exactly the union of the headers
// of the sheets that carried that rider, i.e. that union order restricted to
// the keys present in the row's data. Reports with no sheet records (older
// uploads, or an account that can't read report_sheets) keep fetching the
// stored `columns` as before.
const REPORTS_PER_REQUEST = 3;

type Pending = {
  reportId: string;
  resolve: (rows: RiderReportRow[]) => void;
  reject: (err: unknown) => void;
};
let queue: Pending[] = [];
let scheduled = false;

function loadReportRows(reportId: string): Promise<RiderReportRow[]> {
  return new Promise((resolve, reject) => {
    queue.push({ reportId, resolve, reject });
    if (!scheduled) {
      scheduled = true;
      // Let every useQueries entry of this render enqueue first.
      setTimeout(flushQueue, 0);
    }
  });
}

function flushQueue() {
  const batch = queue;
  queue = [];
  scheduled = false;
  const ids = [...new Set(batch.map((p) => p.reportId))];
  for (let i = 0; i < ids.length; i += REPORTS_PER_REQUEST) {
    const chunk = ids.slice(i, i + REPORTS_PER_REQUEST);
    const waiting = batch.filter((p) => chunk.includes(p.reportId));
    fetchReportsRows(chunk).then(
      (byId) => waiting.forEach((p) => p.resolve(byId.get(p.reportId) ?? [])),
      (err) => waiting.forEach((p) => p.reject(err)),
    );
  }
}

async function fetchColumnOrders(reportIds: string[]): Promise<{
  orders: Map<string, string[]>;
  monthColumns: Map<string, string[]>;
}> {
  const { data, error } = await supabase
    .from("report_sheets")
    .select("report_id, headers, created_at")
    .in("report_id", reportIds)
    .order("created_at", { ascending: true });
  const orders = new Map<string, string[]>();
  const monthColumns = new Map<string, string[]>();
  // Not being able to read sheets just means falling back to stored columns.
  if (error) return { orders, monthColumns };
  for (const s of data ?? []) {
    const headers = Array.isArray(s.headers) ? (s.headers as unknown[]).map(String) : [];
    const order = orders.get(s.report_id) ?? [];
    const seen = new Set(order);
    for (const h of headers) {
      if (!seen.has(h)) {
        seen.add(h);
        order.push(h);
      }
    }
    orders.set(s.report_id, order);
    if (isMonthSheet(headers)) {
      const cols = monthColumns.get(s.report_id) ?? [];
      monthColumns.set(s.report_id, [...new Set([...cols, ...headers])]);
    }
  }
  // A column that a day sheet of the same report also has is that day's own
  // number: never drop it. The "Month" column stays first, so a row can be
  // told to carry the month sheet by having it.
  for (const s of data ?? []) {
    const headers = Array.isArray(s.headers) ? (s.headers as unknown[]).map(String) : [];
    const cols = monthColumns.get(s.report_id);
    if (!cols || isMonthSheet(headers)) continue;
    const daily = new Set(headers);
    monthColumns.set(
      s.report_id,
      cols.filter((c, i) => i === 0 || !daily.has(c)),
    );
  }
  return { orders, monthColumns };
}

// Day reports only: a month report has one copy of the month, nothing to drop.
async function fetchMonthSnapshots(
  monthColumns: Map<string, string[]>,
): Promise<Map<string, MonthSnapshot>> {
  const out = new Map<string, MonthSnapshot>();
  const ids = [...monthColumns.keys()];
  if (ids.length === 0) return out;
  const { data, error } = await supabase
    .from("reports")
    .select("id, year, month, day")
    .in("id", ids);
  if (error) return out;
  for (const r of data ?? []) {
    if (r.day == null) continue;
    out.set(r.id, {
      month: `${r.year}-${r.month}`,
      dayOrder: r.year * 10000 + r.month * 100 + r.day,
      columns: monthColumns.get(r.id) ?? [],
    });
  }
  return out;
}

async function fetchReportsRows(reportIds: string[]): Promise<Map<string, RiderReportRow[]>> {
  const { orders, monthColumns } = await fetchColumnOrders(reportIds);
  const snapshots = await fetchMonthSnapshots(monthColumns);
  const withSheets = reportIds.filter((id) => (orders.get(id)?.length ?? 0) > 0);
  const withoutSheets = reportIds.filter((id) => !withSheets.includes(id));

  const [lightRows, fullRows] = await Promise.all([
    withSheets.length === 0
      ? Promise.resolve([] as { rider_id: string; report_id: string; data: unknown }[])
      : fetchAllRows<{ rider_id: string; report_id: string; data: unknown }>(({ from, to }) =>
          supabase
            .from("rider_reports")
            .select("rider_id, report_id, data")
            .in("report_id", withSheets)
            .order("id", { ascending: true })
            .range(from, to),
        ),
    withoutSheets.length === 0
      ? Promise.resolve([] as RiderReportRow[])
      : fetchAllRows<RiderReportRow>(({ from, to }) =>
          supabase
            .from("rider_reports")
            .select("rider_id, report_id, data, columns")
            .in("report_id", withoutSheets)
            .order("id", { ascending: true })
            .range(from, to),
        ),
  ]);

  const byId = new Map<string, RiderReportRow[]>(reportIds.map((id) => [id, []]));
  for (const r of lightRows) {
    const order = orders.get(r.report_id) ?? [];
    const data = (r.data ?? {}) as Record<string, unknown>;
    const has = (k: string) => Object.prototype.hasOwnProperty.call(data, k);
    const columns = order.filter(has);
    const listed = new Set(columns);
    for (const k of Object.keys(data)) if (!listed.has(k)) columns.push(k);
    // Only a rider the month sheet actually listed that day: one missing
    // from it must not count as that month's latest copy.
    const snap = snapshots.get(r.report_id);
    const monthSnapshot = snap && has(snap.columns[0]) ? snap : undefined;
    byId
      .get(r.report_id)!
      .push(monthSnapshot ? { ...r, columns, monthSnapshot } : { ...r, columns });
  }
  for (const r of fullRows) byId.get(r.report_id)!.push(r);
  return byId;
}

export function useRiderReportsRows(currentReportIds: string[], previousReportIds: string[]) {
  const queryClient = useQueryClient();
  useEffect(() => {
    let ch: BroadcastChannel | null = null;
    try {
      ch = new BroadcastChannel(ROWS_CHANNEL);
      ch.onmessage = (e) => {
        if (typeof e.data === "string")
          void queryClient.invalidateQueries({ queryKey: ["rider-reports-rows", e.data] });
      };
    } catch {
      // No BroadcastChannel.
    }
    return () => ch?.close();
  }, [queryClient]);
  const uniqueCurrentIds = useMemo(() => [...new Set(currentReportIds)], [currentReportIds]);
  // The comparison period is only needed for the "vs previous" deltas, which
  // already show "…" while it loads — so it waits until the current period
  // has arrived instead of competing with it (that alone roughly halved how
  // long the dashboard took to show anything).
  const previousOnlyIds = useMemo(() => {
    const current = new Set(uniqueCurrentIds);
    return [...new Set(previousReportIds)].filter((id) => !current.has(id));
  }, [uniqueCurrentIds, previousReportIds]);

  const toQuery = (reportId: string, enabled: boolean) => ({
    queryKey: ["rider-reports-rows", reportId],
    staleTime: ROWS_STALE_MS,
    enabled,
    queryFn: () => loadReportRows(reportId),
  });
  const currentQueries = useQueries({ queries: uniqueCurrentIds.map((id) => toQuery(id, true)) });
  const currentSettled = currentQueries.every((q) => !q.isPending);
  const previousQueries = useQueries({
    queries: previousOnlyIds.map((id) => toQuery(id, currentSettled)),
  });

  const rowsQueryByReportId = useMemo(() => {
    const map = new Map<string, (typeof currentQueries)[number]>();
    uniqueCurrentIds.forEach((id, i) => map.set(id, currentQueries[i]));
    previousOnlyIds.forEach((id, i) => map.set(id, previousQueries[i]));
    return map;
  }, [uniqueCurrentIds, currentQueries, previousOnlyIds, previousQueries]);

  const currentRowsQuery = useMemo(() => {
    const qs = currentReportIds.map((id) => rowsQueryByReportId.get(id));
    return {
      data: dropStaleMonthSnapshots(qs.flatMap((q) => q?.data ?? [])),
      isLoading: qs.some((q) => q?.isLoading),
    };
  }, [currentReportIds, rowsQueryByReportId]);

  const previousRowsQuery = useMemo(() => {
    const qs = previousReportIds.map((id) => rowsQueryByReportId.get(id));
    return {
      data: dropStaleMonthSnapshots(qs.flatMap((q) => q?.data ?? [])),
      // isPending, not isLoading: a query still waiting for the current
      // period isn't fetching yet, but its data isn't there either.
      isLoading: qs.some((q) => q?.isPending),
    };
  }, [previousReportIds, rowsQueryByReportId]);

  return { currentRowsQuery, previousRowsQuery };
}
