import { createFileRoute } from "@tanstack/react-router";
import { useQuery } from "@tanstack/react-query";
import { Fragment, useEffect, useMemo, useState } from "react";
import {
  CalendarX2,
  CheckCircle2,
  Download,
  Clock,
  Loader2,
  MapPin,
  Search,
  Target,
  TrendingDown,
  Users,
} from "lucide-react";
import { supabase } from "@/integrations/supabase/client";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { DateInputDMY } from "@/components/date-input-dmy";
import { AreaFilterPicker } from "@/components/area-filter-picker";
import { fetchAllRows } from "@/lib/supabase-paginate";
import { usePersistentState } from "@/lib/use-persistent-state";
import { ClearFiltersButton } from "@/components/clear-filters-button";
import { useRiderReportsRows } from "@/lib/use-rider-reports-rows";
import { reportDateLabel } from "@/lib/month-label";
import { HIGHLIGHT_KEYS } from "@/lib/rider-metrics";
import { useLanguage, type TranslationKey } from "@/lib/i18n";
import { cn } from "@/lib/utils";

export const Route = createFileRoute("/_authenticated/admin/overview-insights")({
  component: OverviewInsights,
});

type Tab = "absence" | "hours" | "target";

type Settings = {
  presenceColumn: string; // "" = a row in that day's report means present
  hoursColumn: string;
  hoursThreshold: number;
  ordersColumn: string;
  target: number;
  targetDays: number;
};

const SETTINGS_KEY = "overviewInsightsSettings";
const DEFAULT_SETTINGS: Settings = {
  presenceColumn: "",
  hoursColumn: "",
  hoursThreshold: 8,
  ordersColumn: "",
  target: 350,
  targetDays: 30,
};

function loadSettings(): Settings {
  if (typeof window === "undefined") return DEFAULT_SETTINGS;
  try {
    const raw = localStorage.getItem(SETTINGS_KEY);
    if (raw) return { ...DEFAULT_SETTINGS, ...(JSON.parse(raw) as Partial<Settings>) };
  } catch {
    // ignore — fall back to defaults
  }
  return DEFAULT_SETTINGS;
}

// Hours cells come in several shapes: 7.5, "7.5", "7:30", "07:30:00".
function parseHours(v: unknown): number | null {
  if (typeof v === "number") return Number.isFinite(v) ? v : null;
  if (typeof v !== "string") return null;
  const s = v.trim().replace(",", ".");
  if (!s) return null;
  const hm = /^(\d+):(\d{1,2})(?::(\d{1,2}))?$/.exec(s);
  if (hm) return Number(hm[1]) + Number(hm[2]) / 60 + Number(hm[3] ?? 0) / 3600;
  const n = Number(s);
  return Number.isFinite(n) ? n : null;
}

function parseNumber(v: unknown): number | null {
  if (typeof v === "number") return Number.isFinite(v) ? v : null;
  if (typeof v !== "string") return null;
  const n = Number(v.trim().replace(/,/g, ""));
  return v.trim() && Number.isFinite(n) ? n : null;
}

function rowData(d: unknown): Record<string, unknown> {
  return d && typeof d === "object" && !Array.isArray(d) ? (d as Record<string, unknown>) : {};
}

function guessColumn(columns: string[], keys: string[]): string {
  for (const k of keys) {
    const hit = columns.find((c) => c.toLowerCase().includes(k.toLowerCase()));
    if (hit) return hit;
  }
  return "";
}

const fmtHours = (h: number) => {
  const whole = Math.floor(h);
  const mins = Math.round((h - whole) * 60);
  return mins ? `${whole}:${String(mins).padStart(2, "0")}` : String(whole);
};

const pad = (n: number) => String(n).padStart(2, "0");

type RiderMeta = {
  name: string | null;
  iqama: string | null;
  idNumber: string | null;
  area: string | null;
};

function RiderCell({ meta }: { meta: RiderMeta | undefined }) {
  return (
    <div className="min-w-0">
      <div className="truncate font-medium">{meta?.name || "—"}</div>
      <div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-0.5 text-xs text-muted-foreground">
        <span className="truncate font-mono">
          {[meta?.iqama, meta?.idNumber].filter(Boolean).join(" · ") || "—"}
        </span>
        {meta?.area?.trim() && (
          <span className="inline-flex items-center gap-1 rounded bg-muted px-1.5 py-0.5 text-[11px] text-foreground">
            <MapPin className="h-3 w-3 shrink-0" />
            {meta.area.trim()}
          </span>
        )}
      </div>
    </div>
  );
}

function Kpi({
  label,
  value,
  tone,
  hint,
  icon: Icon,
}: {
  label: string;
  value: string | number;
  tone?: "good" | "bad" | "warn";
  hint?: string;
  icon: React.ComponentType<{ className?: string }>;
}) {
  return (
    <div className="flex items-center justify-between gap-2 rounded-lg border bg-card p-3">
      <div className="min-w-0">
        <div className="text-xs text-muted-foreground">{label}</div>
        <div
          className={cn(
            "mt-0.5 text-2xl font-bold",
            tone === "good" && "text-emerald-600",
            tone === "bad" && "text-destructive",
            tone === "warn" && "text-amber-600",
          )}
        >
          {value}
        </div>
        {hint && <div className="mt-1 text-[11px] leading-snug text-muted-foreground">{hint}</div>}
      </div>
      <Icon className="h-5 w-5 text-muted-foreground" />
    </div>
  );
}

function ColumnSelect({
  value,
  onChange,
  columns,
  placeholder,
  allowNone,
  noneLabel,
}: {
  value: string;
  onChange: (v: string) => void;
  columns: string[];
  placeholder: string;
  allowNone?: boolean;
  noneLabel?: string;
}) {
  return (
    <Select value={value || "__none__"} onValueChange={(v) => onChange(v === "__none__" ? "" : v)}>
      <SelectTrigger className="sm:w-64">
        <SelectValue placeholder={placeholder} />
      </SelectTrigger>
      <SelectContent>
        {allowNone ? (
          <SelectItem value="__none__">{noneLabel}</SelectItem>
        ) : (
          <SelectItem value="__none__" disabled>
            {placeholder}
          </SelectItem>
        )}
        {columns.map((c) => (
          <SelectItem key={c} value={c}>
            {c}
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  );
}

function OverviewInsights() {
  const { t, lang } = useLanguage();
  const tr = (k: string) => t(k as TranslationKey);

  // Same key/shape as the daily overview, so the cache is shared.
  const reportsQuery = useQuery({
    queryKey: ["admin-reports"],
    queryFn: () =>
      fetchAllRows(({ from, to }) =>
        supabase
          .from("reports")
          .select("*")
          .not("day", "is", null)
          .order("year", { ascending: false })
          .order("month", { ascending: false })
          .order("day", { ascending: false, nullsFirst: false })
          .order("id", { ascending: true })
          .range(from, to),
      ),
  });

  const ridersQuery = useQuery({
    queryKey: ["insights-riders"],
    queryFn: () =>
      fetchAllRows<{
        id: string;
        rider_name: string | null;
        iqama_number: string | null;
        id_number: string | null;
        area: string | null;
      }>(({ from, to }) =>
        supabase
          .from("riders")
          .select("id, rider_name, iqama_number, id_number, area")
          .is("deleted_at", null)
          .order("id", { ascending: true })
          .range(from, to),
      ),
  });

  const reports = useMemo(
    () =>
      (reportsQuery.data ?? []) as {
        id: string;
        year: number;
        month: number;
        day: number | null;
      }[],
    [reportsQuery.data],
  );

  // Default range: the latest month that has a daily report, day 1 → its end.
  const latest = reports[0] ?? null;
  const [rangeFrom, setRangeFrom] = usePersistentState("insights.from", "");
  const [rangeTo, setRangeTo] = usePersistentState("insights.to", "");
  useEffect(() => {
    if (rangeFrom || rangeTo || !latest) return;
    const last = new Date(Date.UTC(latest.year, latest.month, 0)).getUTCDate();
    setRangeFrom(`${latest.year}-${pad(latest.month)}-01`);
    setRangeTo(`${latest.year}-${pad(latest.month)}-${pad(last)}`);
  }, [latest, rangeFrom, rangeTo, setRangeFrom, setRangeTo]);

  const inRange = useMemo(() => {
    if (!rangeFrom || !rangeTo || rangeFrom > rangeTo) return [];
    return reports
      .filter((r) => {
        if (r.day == null) return false;
        const iso = `${r.year}-${pad(r.month)}-${pad(r.day)}`;
        return iso >= rangeFrom && iso <= rangeTo;
      })
      .map((r) => ({ ...r, iso: `${r.year}-${pad(r.month)}-${pad(r.day!)}` }))
      .sort((a, b) => a.iso.localeCompare(b.iso));
  }, [reports, rangeFrom, rangeTo]);

  // Every day report of the month(s) the period falls in. Absence needs
  // them to know who is on the team: picking a single day (16 → 16) must
  // still list whoever worked other days that month but not on the 16th —
  // otherwise the team would be only that day's riders and nobody absent.
  const monthReports = useMemo(() => {
    if (!rangeFrom || !rangeTo || rangeFrom > rangeTo) return [];
    const fromYm = rangeFrom.slice(0, 7);
    const toYm = rangeTo.slice(0, 7);
    return reports
      .filter((r) => {
        if (r.day == null) return false;
        const ym = `${r.year}-${pad(r.month)}`;
        return ym >= fromYm && ym <= toYm;
      })
      .map((r) => ({ ...r, iso: `${r.year}-${pad(r.month)}-${pad(r.day!)}` }))
      .sort((a, b) => a.iso.localeCompare(b.iso));
  }, [reports, rangeFrom, rangeTo]);

  const reportIds = useMemo(() => monthReports.map((r) => r.id), [monthReports]);
  const { currentRowsQuery } = useRiderReportsRows(reportIds, []);

  const riderMeta = useMemo(() => {
    const m = new Map<string, RiderMeta>();
    for (const r of ridersQuery.data ?? [])
      m.set(r.id, {
        name: r.rider_name,
        iqama: r.iqama_number,
        idNumber: r.id_number,
        area: r.area,
      });
    return m;
  }, [ridersQuery.data]);

  const areas = useMemo(
    () =>
      [
        ...new Set(
          (ridersQuery.data ?? []).map((r) => r.area?.trim()).filter((a): a is string => !!a),
        ),
      ].sort((a, b) => a.localeCompare(b, "ar")),
    [ridersQuery.data],
  );
  const [areaFilter, setAreaFilter] = usePersistentState<Set<string>>("insights.areas", new Set());
  const [search, setSearch] = usePersistentState("insights.search", "");

  // The whole month(s), area-filtered — only absence's team reads these.
  const monthRows = useMemo(
    () =>
      currentRowsQuery.data.filter(
        (r) =>
          areaFilter.size === 0 || areaFilter.has(riderMeta.get(r.rider_id)?.area?.trim() || ""),
      ),
    [currentRowsQuery.data, areaFilter, riderMeta],
  );
  // Just the picked period — everything else on the page.
  const rows = useMemo(() => {
    const ids = new Set(inRange.map((r) => r.id));
    return monthRows.filter((r) => ids.has(r.report_id));
  }, [monthRows, inRange]);

  const columns = useMemo(() => {
    const set = new Set<string>();
    for (const r of rows) for (const k of Object.keys(rowData(r.data))) set.add(k);
    return [...set];
  }, [rows]);

  // Read at once (this page only renders in the browser), so the picked
  // columns are there from the first render.
  const [settings, setSettings] = useState<Settings>(loadSettings);
  const update = (patch: Partial<Settings>) =>
    setSettings((prev) => {
      const next = { ...prev, ...patch };
      try {
        localStorage.setItem(SETTINGS_KEY, JSON.stringify(next));
      } catch {
        // not remembered, still works for this visit
      }
      return next;
    });

  // A picked column that this period doesn't carry falls back to a guess.
  const hoursColumn = columns.includes(settings.hoursColumn)
    ? settings.hoursColumn
    : guessColumn(columns, HIGHLIGHT_KEYS.hours);
  const ordersColumn = columns.includes(settings.ordersColumn)
    ? settings.ordersColumn
    : guessColumn(columns, HIGHLIGHT_KEYS.total);
  const presenceColumn = columns.includes(settings.presenceColumn) ? settings.presenceColumn : "";

  // rows grouped by report (= by day), for every day of the month(s)
  const rowsByReport = useMemo(() => {
    const m = new Map<string, typeof rows>();
    for (const r of monthRows) {
      const list = m.get(r.report_id);
      if (list) list.push(r);
      else m.set(r.report_id, [r]);
    }
    return m;
  }, [monthRows]);

  const q = search.trim().toLowerCase();
  const matchesSearch = (riderId: string) => {
    if (!q) return true;
    const m = riderMeta.get(riderId);
    return [m?.name, m?.iqama, m?.idNumber].some((v) => (v ?? "").toLowerCase().includes(q));
  };

  const dayLabel = (r: { day: number | null; month: number; year: number }) =>
    reportDateLabel(r.day!, r.month, r.year, lang);

  // ---------------- Absence ----------------
  // A rider counts as "in the team" if they worked at least one day in the
  // month(s) the period falls in. On every day of the period, whoever of
  // them didn't work that day is absent — so 50 on day 1 and 48 on day 2
  // lists the 2 missing on day 2, and 48 then 50 lists the 2 who were
  // missing on day 1. Picking just one day shows the same absences as that
  // day has in the whole-month view.
  const absence = useMemo(() => {
    const presentOn = (repId: string) => {
      const set = new Set<string>();
      for (const r of rowsByReport.get(repId) ?? []) {
        if (presenceColumn) {
          const n = parseHours(rowData(r.data)[presenceColumn]);
          if (n === null || n <= 0) continue;
        }
        set.add(r.rider_id);
      }
      return set;
    };
    const team = new Set<string>();
    for (const rep of monthReports) for (const id of presentOn(rep.id)) team.add(id);
    const presentByDay = inRange.map((rep) => ({ rep, present: presentOn(rep.id) }));
    const absentDays = new Map<string, string[]>();
    const days = presentByDay.map(({ rep, present }) => {
      const absent = [...team].filter((id) => !present.has(id));
      for (const id of absent) {
        const list = absentDays.get(id) ?? [];
        list.push(dayLabel(rep));
        absentDays.set(id, list);
      }
      return { rep, presentCount: present.size, absent };
    });
    return { team, days, absentDays };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [inRange, monthReports, rowsByReport, presenceColumn, lang]);
  const [openDay, setOpenDay] = useState<string | null>(null);

  // ---------------- Hours ----------------
  const hours = useMemo(() => {
    const perDay: { rep: (typeof inRange)[number]; under: { id: string; h: number }[] }[] = [];
    const perRider = new Map<string, { days: number; total: number }>();
    if (!hoursColumn) return { perDay, perRider };
    for (const rep of inRange) {
      const under: { id: string; h: number }[] = [];
      for (const r of rowsByReport.get(rep.id) ?? []) {
        const h = parseHours(rowData(r.data)[hoursColumn]);
        if (h === null || h >= settings.hoursThreshold) continue;
        under.push({ id: r.rider_id, h });
        const p = perRider.get(r.rider_id) ?? { days: 0, total: 0 };
        p.days += 1;
        p.total += h;
        perRider.set(r.rider_id, p);
      }
      under.sort((a, b) => a.h - b.h);
      perDay.push({ rep, under });
    }
    return { perDay, perRider };
  }, [inRange, rowsByReport, hoursColumn, settings.hoursThreshold]);
  const [hoursView, setHoursView] = usePersistentState<"riders" | "days">(
    "insights.hoursView",
    "riders",
  );

  // ---------------- Target ----------------
  // Expected-by-now = target × (days covered so far ÷ target days): a rider
  // at or above that pace is "on track" even before reaching the full target.
  const target = useMemo(() => {
    const totals = new Map<string, { orders: number; days: number }>();
    if (ordersColumn) {
      for (const r of rows) {
        const n = parseNumber(rowData(r.data)[ordersColumn]);
        if (n === null) continue;
        const p = totals.get(r.rider_id) ?? { orders: 0, days: 0 };
        p.orders += n;
        p.days += 1;
        totals.set(r.rider_id, p);
      }
    }
    const elapsed = inRange.length;
    const tDays = Math.max(1, settings.targetDays);
    const tgt = Math.max(0, settings.target);
    const expected = Math.min(tgt, (tgt * elapsed) / tDays);
    const remainingDays = Math.max(0, tDays - elapsed);
    const list = [...totals.entries()].map(([id, v]) => {
      const pct = tgt > 0 ? (v.orders / tgt) * 100 : 0;
      const status: "done" | "onTrack" | "behind" =
        v.orders >= tgt ? "done" : v.orders >= expected ? "onTrack" : "behind";
      const left = Math.max(0, tgt - v.orders);
      const perDayNeeded = remainingDays > 0 ? left / remainingDays : left;
      return { id, ...v, pct, status, left, perDayNeeded };
    });
    list.sort((a, b) => b.orders - a.orders);
    return { list, expected, elapsed, remainingDays, tgt };
  }, [rows, ordersColumn, inRange.length, settings.target, settings.targetDays]);
  const [targetFilter, setTargetFilter] = usePersistentState<"all" | "done" | "onTrack" | "behind">(
    "insights.targetFilter",
    "all",
  );

  const [tab, setTab] = usePersistentState<Tab>("insights.tab", "absence");

  // Back to the whole latest month, every area, no search, no status pick.
  const defaultFrom = latest ? `${latest.year}-${pad(latest.month)}-01` : "";
  const defaultTo = latest
    ? `${latest.year}-${pad(latest.month)}-${pad(new Date(Date.UTC(latest.year, latest.month, 0)).getUTCDate())}`
    : "";
  const filtersActive =
    areaFilter.size > 0 ||
    search.trim() !== "" ||
    targetFilter !== "all" ||
    (!!defaultFrom && (rangeFrom !== defaultFrom || rangeTo !== defaultTo));
  const clearFilters = () => {
    setAreaFilter(new Set());
    setSearch("");
    setTargetFilter("all");
    setRangeFrom(defaultFrom);
    setRangeTo(defaultTo);
  };

  // Downloads what the open tab shows (same period, area filter and search)
  // as an Excel file — each sheet with the rider's name, Iqama, ID and area.
  const [exporting, setExporting] = useState(false);
  const handleExport = async () => {
    setExporting(true);
    try {
      const XLSX = await import("xlsx");
      const riderCols = (id: string) => {
        const m = riderMeta.get(id);
        return {
          [t("admin.tableRider")]: m?.name ?? "",
          [t("admin.tableIqama")]: m?.iqama ?? "",
          [t("admin.tableIdNumber")]: m?.idNumber ?? "",
          [tr("insights.areaLabel")]: m?.area ?? "",
        };
      };
      const sheets: [string, Record<string, unknown>[]][] = [];
      if (tab === "absence") {
        sheets.push([
          tr("insights.byDay"),
          absence.days.flatMap((d) =>
            d.absent.filter(matchesSearch).map((id) => ({
              [tr("insights.day")]: dayLabel(d.rep),
              ...riderCols(id),
            })),
          ),
        ]);
        sheets.push([
          tr("insights.byRider"),
          [...absence.absentDays.entries()]
            .filter(([id]) => matchesSearch(id))
            .sort((a, b) => b[1].length - a[1].length)
            .map(([id, days]) => ({
              ...riderCols(id),
              [tr("insights.absentDays")]: days.length,
              [tr("insights.which")]: days.join("، "),
            })),
        ]);
        sheets.push([
          tr("insights.summarySheet"),
          absence.days.map((d) => ({
            [tr("insights.day")]: dayLabel(d.rep),
            [tr("insights.present")]: d.presentCount,
            [tr("insights.absent")]: d.absent.length,
          })),
        ]);
      } else if (tab === "hours") {
        sheets.push([
          tr("insights.byRider"),
          [...hours.perRider.entries()]
            .filter(([id]) => matchesSearch(id))
            .sort((a, b) => b[1].days - a[1].days)
            .map(([id, v]) => ({
              ...riderCols(id),
              [tr("insights.daysUnder")]: v.days,
              [tr("insights.avgHours")]: fmtHours(v.total / v.days),
            })),
        ]);
        sheets.push([
          tr("insights.byDay"),
          hours.perDay.flatMap((d) =>
            d.under
              .filter((u) => matchesSearch(u.id))
              .map((u) => ({
                [tr("insights.day")]: dayLabel(d.rep),
                ...riderCols(u.id),
                [hoursColumn]: fmtHours(u.h),
              })),
          ),
        ]);
      } else {
        const statusLabel = {
          done: tr("insights.statusDone"),
          onTrack: tr("insights.statusOnTrack"),
          behind: tr("insights.statusBehind"),
        };
        sheets.push([
          tr("insights.tabTarget"),
          target.list
            .filter((r) => targetFilter === "all" || r.status === targetFilter)
            .filter((r) => matchesSearch(r.id))
            .map((r) => ({
              ...riderCols(r.id),
              [tr("insights.ordersDone")]: Math.round(r.orders * 100) / 100,
              [tr("insights.target")]: target.tgt,
              [tr("insights.progress")]: `${Math.round(r.pct)}%`,
              [tr("insights.left")]: Math.ceil(r.left),
              [tr("insights.perDayNeeded")]: r.left > 0 ? Math.ceil(r.perDayNeeded) : 0,
              [tr("insights.statusColumn")]: statusLabel[r.status],
            })),
        ]);
      }
      const wb = XLSX.utils.book_new();
      for (const [name, data] of sheets) {
        const ws = XLSX.utils.json_to_sheet(data.length ? data : [{}]);
        ws["!views"] = [{ RTL: lang === "ar" }];
        // Sheet names: max 31 chars, no []:*?/\
        XLSX.utils.book_append_sheet(wb, ws, name.replace(/[[\]:*?/\\]/g, " ").slice(0, 31));
      }
      const buffer = XLSX.write(wb, { bookType: "xlsx", type: "array" });
      const blob = new Blob([buffer], {
        type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
      });
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = `${tab}-${rangeFrom}_${rangeTo}.xlsx`;
      document.body.appendChild(a);
      a.click();
      a.remove();
      URL.revokeObjectURL(url);
    } finally {
      setExporting(false);
    }
  };
  const loading = reportsQuery.isLoading || currentRowsQuery.isLoading;

  return (
    <div className="animate-in fade-in slide-in-from-bottom-2 space-y-5 duration-500">
      <div>
        <h1 className="text-2xl font-bold">{tr("insights.title")}</h1>
        <p className="text-sm text-muted-foreground">{tr("insights.desc")}</p>
      </div>

      <Card>
        <CardContent className="flex flex-col gap-3 pt-6 lg:flex-row lg:flex-wrap lg:items-end">
          <div className="space-y-1">
            <Label className="text-xs text-muted-foreground">{t("admin.dashboardRangeFrom")}</Label>
            <DateInputDMY value={rangeFrom} onChange={setRangeFrom} />
          </div>
          <div className="space-y-1">
            <Label className="text-xs text-muted-foreground">{t("admin.dashboardRangeTo")}</Label>
            <DateInputDMY value={rangeTo} onChange={setRangeTo} />
          </div>
          {areas.length > 0 && (
            <div className="space-y-1">
              <Label className="text-xs text-muted-foreground">{tr("insights.areaLabel")}</Label>
              <AreaFilterPicker
                areas={areas}
                selected={areaFilter}
                onChange={setAreaFilter}
                t={t}
              />
            </div>
          )}
          <div className="relative lg:w-64">
            <Search className="pointer-events-none absolute end-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" />
            <Input
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder={t("admin.riderSearchPlaceholder")}
              className="pe-9"
            />
          </div>
          <ClearFiltersButton show={filtersActive} onClear={clearFilters} />
          <div className="text-xs text-muted-foreground lg:ms-auto">
            {tr("insights.daysInRange")}: <b>{inRange.length}</b>
          </div>
        </CardContent>
      </Card>

      <div className="flex flex-wrap gap-2">
        {(
          [
            ["absence", "insights.tabAbsence", CalendarX2],
            ["hours", "insights.tabHours", Clock],
            ["target", "insights.tabTarget", Target],
          ] as const
        ).map(([key, label, Icon]) => (
          <Button
            key={key}
            variant={tab === key ? "default" : "outline"}
            onClick={() => setTab(key)}
          >
            <Icon className="h-4 w-4" />
            {tr(label)}
          </Button>
        ))}
        <Button
          variant="outline"
          className="ms-auto gap-1.5"
          disabled={loading || inRange.length === 0 || exporting}
          onClick={() => void handleExport()}
        >
          {exporting ? (
            <Loader2 className="h-4 w-4 animate-spin" />
          ) : (
            <Download className="h-4 w-4" />
          )}
          {tr("insights.exportExcel")}
        </Button>
      </div>

      {loading && (
        <div className="flex justify-center py-10">
          <Loader2 className="h-6 w-6 animate-spin text-muted-foreground" />
        </div>
      )}

      {!loading && inRange.length === 0 && (
        <p className="py-10 text-center text-sm text-muted-foreground">
          {tr("insights.noReports")}
        </p>
      )}

      {!loading && inRange.length > 0 && tab === "absence" && (
        <Card>
          <CardHeader>
            <CardTitle>{tr("insights.tabAbsence")}</CardTitle>
            <CardDescription>{tr("insights.absenceDesc")}</CardDescription>
            <div className="flex flex-wrap items-center gap-2 pt-2">
              <Label className="text-xs text-muted-foreground">
                {tr("insights.presenceColumn")}
              </Label>
              <ColumnSelect
                value={presenceColumn}
                onChange={(v) => update({ presenceColumn: v })}
                columns={columns}
                placeholder={tr("insights.presenceAnyRow")}
                allowNone
                noneLabel={tr("insights.presenceAnyRow")}
              />
            </div>
          </CardHeader>
          <CardContent className="space-y-4">
            <div className="grid gap-3 sm:grid-cols-3">
              <Kpi
                label={tr("insights.teamSize")}
                value={absence.team.size}
                hint={tr("insights.teamSizeHint")}
                icon={Users}
              />
              <Kpi
                label={tr("insights.totalAbsences")}
                value={absence.days.reduce((s, d) => s + d.absent.length, 0)}
                hint={tr("insights.totalAbsencesHint")}
                tone="bad"
                icon={CalendarX2}
              />
              <Kpi
                label={tr("insights.ridersWithAbsence")}
                value={absence.absentDays.size}
                hint={tr("insights.ridersWithAbsenceHint")}
                tone="warn"
                icon={TrendingDown}
              />
            </div>
            <div className="overflow-hidden rounded-xl border">
              <Table>
                <TableHeader className="[&_th]:text-start bg-muted">
                  <TableRow>
                    <TableHead>{tr("insights.day")}</TableHead>
                    <TableHead>{tr("insights.present")}</TableHead>
                    <TableHead>{tr("insights.absent")}</TableHead>
                    <TableHead>{tr("insights.changeVsPrev")}</TableHead>
                    <TableHead />
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {absence.days.map((d, i) => {
                    const prev = absence.days[i - 1];
                    const diff = prev ? d.presentCount - prev.presentCount : 0;
                    const shown = d.absent.filter(matchesSearch);
                    const isOpen = openDay === d.rep.id;
                    return (
                      <Fragment key={d.rep.id}>
                        <TableRow>
                          <TableCell className="whitespace-nowrap">{dayLabel(d.rep)}</TableCell>
                          <TableCell>{d.presentCount}</TableCell>
                          <TableCell
                            className={cn(d.absent.length > 0 && "font-semibold text-destructive")}
                          >
                            {d.absent.length}
                          </TableCell>
                          <TableCell
                            className={cn(
                              diff > 0 && "text-emerald-600",
                              diff < 0 && "text-destructive",
                            )}
                          >
                            {prev ? (diff > 0 ? `+${diff}` : diff) : "—"}
                          </TableCell>
                          <TableCell className="text-end">
                            {d.absent.length > 0 && (
                              <Button
                                size="sm"
                                variant="ghost"
                                onClick={() => setOpenDay(isOpen ? null : d.rep.id)}
                              >
                                {isOpen ? tr("insights.hide") : tr("insights.showWho")}
                              </Button>
                            )}
                          </TableCell>
                        </TableRow>
                        {isOpen && (
                          <TableRow className="bg-muted/30">
                            <TableCell colSpan={5}>
                              {shown.length === 0 ? (
                                <span className="text-xs text-muted-foreground">
                                  {tr("insights.noMatch")}
                                </span>
                              ) : (
                                <div className="grid gap-2 sm:grid-cols-2 lg:grid-cols-3">
                                  {shown.map((id) => (
                                    <div key={id} className="rounded-md border bg-card px-3 py-2">
                                      <RiderCell meta={riderMeta.get(id)} />
                                    </div>
                                  ))}
                                </div>
                              )}
                            </TableCell>
                          </TableRow>
                        )}
                      </Fragment>
                    );
                  })}
                </TableBody>
              </Table>
            </div>
            {absence.absentDays.size > 0 && (
              <div>
                <h3 className="mb-2 text-sm font-semibold">{tr("insights.byRider")}</h3>
                <div className="max-h-[28rem] overflow-auto rounded-xl border">
                  <Table>
                    <TableHeader className="[&_th]:text-start sticky top-0 bg-muted">
                      <TableRow>
                        <TableHead>{t("admin.tableRider")}</TableHead>
                        <TableHead>{tr("insights.absentDays")}</TableHead>
                        <TableHead>{tr("insights.which")}</TableHead>
                      </TableRow>
                    </TableHeader>
                    <TableBody>
                      {[...absence.absentDays.entries()]
                        .filter(([id]) => matchesSearch(id))
                        .sort((a, b) => b[1].length - a[1].length)
                        .map(([id, days]) => (
                          <TableRow key={id}>
                            <TableCell>
                              <RiderCell meta={riderMeta.get(id)} />
                            </TableCell>
                            <TableCell className="font-semibold text-destructive">
                              {days.length}
                            </TableCell>
                            <TableCell className="text-xs text-muted-foreground">
                              {days.join("، ")}
                            </TableCell>
                          </TableRow>
                        ))}
                    </TableBody>
                  </Table>
                </div>
              </div>
            )}
          </CardContent>
        </Card>
      )}

      {!loading && inRange.length > 0 && tab === "hours" && (
        <Card>
          <CardHeader>
            <CardTitle>{tr("insights.tabHours")}</CardTitle>
            <CardDescription>{tr("insights.hoursDesc")}</CardDescription>
            <div className="flex flex-wrap items-end gap-3 pt-2">
              <div className="space-y-1">
                <Label className="text-xs text-muted-foreground">
                  {tr("insights.hoursColumn")}
                </Label>
                <ColumnSelect
                  value={hoursColumn}
                  onChange={(v) => update({ hoursColumn: v })}
                  columns={columns}
                  placeholder={tr("insights.pickColumn")}
                />
              </div>
              <div className="space-y-1">
                <Label className="text-xs text-muted-foreground">
                  {tr("insights.hoursThreshold")}
                </Label>
                <Input
                  type="number"
                  min={0}
                  step={0.5}
                  value={settings.hoursThreshold}
                  onChange={(e) => update({ hoursThreshold: Number(e.target.value) || 0 })}
                  className="w-28"
                />
              </div>
              <div className="flex gap-1">
                <Button
                  size="sm"
                  variant={hoursView === "riders" ? "default" : "outline"}
                  onClick={() => setHoursView("riders")}
                >
                  {tr("insights.byRider")}
                </Button>
                <Button
                  size="sm"
                  variant={hoursView === "days" ? "default" : "outline"}
                  onClick={() => setHoursView("days")}
                >
                  {tr("insights.byDay")}
                </Button>
              </div>
            </div>
          </CardHeader>
          <CardContent className="space-y-4">
            {hoursColumn && (
              <p className="rounded-md bg-muted/50 px-3 py-2 text-xs text-muted-foreground">
                {tr(hoursView === "riders" ? "insights.byRiderHint" : "insights.byDayHint")}
              </p>
            )}
            {!hoursColumn ? (
              <p className="text-sm text-muted-foreground">{tr("insights.pickColumn")}</p>
            ) : (
              <>
                <div className="grid gap-3 sm:grid-cols-2">
                  <Kpi
                    label={tr("insights.ridersUnder")}
                    value={hours.perRider.size}
                    hint={tr("insights.ridersUnderHint")}
                    tone="warn"
                    icon={Users}
                  />
                  <Kpi
                    label={tr("insights.timesUnder")}
                    value={hours.perDay.reduce((s, d) => s + d.under.length, 0)}
                    hint={tr("insights.timesUnderHint")}
                    tone="bad"
                    icon={Clock}
                  />
                </div>
                {hoursView === "riders" ? (
                  <div className="max-h-[32rem] overflow-auto rounded-xl border">
                    <Table>
                      <TableHeader className="[&_th]:text-start sticky top-0 bg-muted">
                        <TableRow>
                          <TableHead>{t("admin.tableRider")}</TableHead>
                          <TableHead>{tr("insights.daysUnder")}</TableHead>
                          <TableHead>{tr("insights.avgHours")}</TableHead>
                        </TableRow>
                      </TableHeader>
                      <TableBody>
                        {[...hours.perRider.entries()]
                          .filter(([id]) => matchesSearch(id))
                          .sort((a, b) => b[1].days - a[1].days)
                          .map(([id, v]) => (
                            <TableRow key={id}>
                              <TableCell>
                                <RiderCell meta={riderMeta.get(id)} />
                              </TableCell>
                              <TableCell className="font-semibold text-destructive">
                                {v.days}
                              </TableCell>
                              <TableCell>{fmtHours(v.total / v.days)}</TableCell>
                            </TableRow>
                          ))}
                      </TableBody>
                    </Table>
                  </div>
                ) : (
                  <div className="space-y-3">
                    {hours.perDay
                      .filter((d) => d.under.length > 0)
                      .map((d) => {
                        const shown = d.under.filter((u) => matchesSearch(u.id));
                        if (shown.length === 0) return null;
                        return (
                          <div key={d.rep.id} className="rounded-xl border">
                            <div className="flex items-center justify-between border-b bg-muted/40 px-3 py-2 text-sm font-semibold">
                              <span>{dayLabel(d.rep)}</span>
                              <span className="text-destructive">{d.under.length}</span>
                            </div>
                            <div className="grid gap-2 p-3 sm:grid-cols-2 lg:grid-cols-3">
                              {shown.map((u) => (
                                <div
                                  key={u.id}
                                  className="flex items-center justify-between gap-2 rounded-md border px-3 py-2"
                                >
                                  <RiderCell meta={riderMeta.get(u.id)} />
                                  <span className="shrink-0 font-mono text-sm font-semibold text-destructive">
                                    {fmtHours(u.h)}
                                  </span>
                                </div>
                              ))}
                            </div>
                          </div>
                        );
                      })}
                  </div>
                )}
              </>
            )}
          </CardContent>
        </Card>
      )}

      {!loading && inRange.length > 0 && tab === "target" && (
        <Card>
          <CardHeader>
            <CardTitle>{tr("insights.tabTarget")}</CardTitle>
            <CardDescription>{tr("insights.targetDesc")}</CardDescription>
            <div className="flex flex-wrap items-end gap-3 pt-2">
              <div className="space-y-1">
                <Label className="text-xs text-muted-foreground">
                  {tr("insights.ordersColumn")}
                </Label>
                <ColumnSelect
                  value={ordersColumn}
                  onChange={(v) => update({ ordersColumn: v })}
                  columns={columns}
                  placeholder={tr("insights.pickColumn")}
                />
              </div>
              <div className="space-y-1">
                <Label className="text-xs text-muted-foreground">{tr("insights.target")}</Label>
                <Input
                  type="number"
                  min={0}
                  value={settings.target}
                  onChange={(e) => update({ target: Number(e.target.value) || 0 })}
                  className="w-28"
                />
              </div>
              <div className="space-y-1">
                <Label className="text-xs text-muted-foreground">{tr("insights.targetDays")}</Label>
                <Input
                  type="number"
                  min={1}
                  value={settings.targetDays}
                  onChange={(e) => update({ targetDays: Number(e.target.value) || 1 })}
                  className="w-24"
                />
              </div>
            </div>
          </CardHeader>
          <CardContent className="space-y-4">
            {!ordersColumn ? (
              <p className="text-sm text-muted-foreground">{tr("insights.pickColumn")}</p>
            ) : (
              <>
                <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
                  <Kpi
                    label={tr("insights.expectedNow")}
                    value={`${Math.round(target.expected)} / ${target.tgt}`}
                    hint={tr("insights.expectedNowHint")}
                    icon={Target}
                  />
                  <Kpi
                    label={tr("insights.statusDone")}
                    value={target.list.filter((r) => r.status === "done").length}
                    hint={tr("insights.statusDoneHint")}
                    tone="good"
                    icon={CheckCircle2}
                  />
                  <Kpi
                    label={tr("insights.statusOnTrack")}
                    value={target.list.filter((r) => r.status === "onTrack").length}
                    hint={tr("insights.statusOnTrackHint")}
                    tone="warn"
                    icon={TrendingDown}
                  />
                  <Kpi
                    label={tr("insights.statusBehind")}
                    value={target.list.filter((r) => r.status === "behind").length}
                    hint={tr("insights.statusBehindHint")}
                    tone="bad"
                    icon={TrendingDown}
                  />
                </div>
                <p className="text-xs text-muted-foreground">
                  {tr("insights.elapsedNote")
                    .replace("{elapsed}", String(target.elapsed))
                    .replace("{days}", String(settings.targetDays))
                    .replace("{remaining}", String(target.remainingDays))}
                </p>
                <div className="flex flex-wrap gap-1">
                  {(["all", "done", "onTrack", "behind"] as const).map((f) => (
                    <Button
                      key={f}
                      size="sm"
                      variant={targetFilter === f ? "default" : "outline"}
                      onClick={() => setTargetFilter(f)}
                    >
                      {f === "all"
                        ? tr("insights.filterAll")
                        : tr(
                            `insights.status${f === "done" ? "Done" : f === "onTrack" ? "OnTrack" : "Behind"}`,
                          )}
                    </Button>
                  ))}
                </div>
                <div className="max-h-[36rem] overflow-auto rounded-xl border">
                  <Table>
                    <TableHeader className="[&_th]:text-start sticky top-0 z-10 bg-muted">
                      <TableRow>
                        <TableHead>#</TableHead>
                        <TableHead>{t("admin.tableRider")}</TableHead>
                        <TableHead>{tr("insights.ordersDone")}</TableHead>
                        <TableHead className="min-w-48">{tr("insights.progress")}</TableHead>
                        <TableHead>{tr("insights.left")}</TableHead>
                        <TableHead>{tr("insights.perDayNeeded")}</TableHead>
                      </TableRow>
                    </TableHeader>
                    <TableBody>
                      {target.list
                        .filter((r) => targetFilter === "all" || r.status === targetFilter)
                        .filter((r) => matchesSearch(r.id))
                        .map((r, i) => (
                          <TableRow key={r.id}>
                            <TableCell className="text-xs text-muted-foreground">{i + 1}</TableCell>
                            <TableCell>
                              <RiderCell meta={riderMeta.get(r.id)} />
                            </TableCell>
                            <TableCell className="font-semibold">
                              {Math.round(r.orders * 100) / 100}
                            </TableCell>
                            <TableCell>
                              <div className="flex items-center gap-2">
                                <div className="h-2.5 flex-1 overflow-hidden rounded-full bg-muted">
                                  <div
                                    className={cn(
                                      "h-full rounded-full",
                                      r.status === "done" && "bg-emerald-500",
                                      r.status === "onTrack" && "bg-amber-500",
                                      r.status === "behind" && "bg-destructive",
                                    )}
                                    style={{ width: `${Math.min(100, r.pct)}%` }}
                                  />
                                </div>
                                <span className="w-12 text-end text-xs font-medium">
                                  {Math.round(r.pct)}%
                                </span>
                              </div>
                            </TableCell>
                            <TableCell>{r.left > 0 ? Math.ceil(r.left) : "✓"}</TableCell>
                            <TableCell>{r.left > 0 ? Math.ceil(r.perDayNeeded) : "—"}</TableCell>
                          </TableRow>
                        ))}
                    </TableBody>
                  </Table>
                </div>
              </>
            )}
          </CardContent>
        </Card>
      )}
    </div>
  );
}
