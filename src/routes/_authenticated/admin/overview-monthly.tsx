import { createFileRoute } from "@tanstack/react-router";
import { useServerFn } from "@tanstack/react-start";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { toast } from "sonner";
import {
  Bar,
  BarChart,
  CartesianGrid,
  Cell,
  LabelList,
  Pie,
  PieChart,
  XAxis,
  YAxis,
} from "recharts";
import {
  CheckCircle2,
  ChevronDown,
  FileSpreadsheet,
  Loader2,
  Pencil,
  Printer,
  Save,
  Search,
  TrendingDown,
  TrendingUp,
  Users,
  X,
} from "lucide-react";
import { supabase } from "@/integrations/supabase/client";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { RiderPhoto } from "@/components/rider-photo";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Badge } from "@/components/ui/badge";
import { Checkbox } from "@/components/ui/checkbox";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from "@/components/ui/dialog";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import {
  ChartContainer,
  ChartTooltip,
  ChartTooltipContent,
  type ChartConfig,
} from "@/components/ui/chart";
import { monthLabel, reportDateLabel } from "@/lib/month-label";
import { AreaFilterPicker } from "@/components/area-filter-picker";
import { HIGHLIGHT_KEYS, isNumericLike, metricNumber, pickMetric } from "@/lib/rider-metrics";
import { usePrintNode } from "@/lib/print-node";
import {
  checkIsAdmin,
  EMPTY_DASHBOARD_FILTERS_PERIOD,
  updateRiderReportData,
} from "@/lib/reports.functions";
import { updateDashboardFilters } from "@/lib/dashboard-filters.functions";
import { errText } from "@/lib/error-text";
import { useLanguage, type TranslationKey } from "@/lib/i18n";
import { fetchAllRows } from "@/lib/supabase-paginate";
import { useRiderReportsRows } from "@/lib/use-rider-reports-rows";

export const Route = createFileRoute("/_authenticated/admin/overview-monthly")({
  component: AdminOverviewMonthly,
});

// Which columns drive the metric comparison and each breakdown chart is a
// company-wide setting, shared by every user on every device — saved to
// companies.dashboard_filters (scope "monthly") via updateDashboardFilters,
// not per-browser localStorage. Only the real admin, or a staff member
// granted dashboardFiltersEditAccess, may change it; everyone else still
// sees whatever was last saved, just without the controls to change it.

function StatCard({
  label,
  value,
  icon: Icon,
  delay = 0,
}: {
  label: string;
  value: string | number;
  icon: React.ComponentType<{ className?: string }>;
  delay?: number;
}) {
  return (
    <Card
      className="animate-in fade-in slide-in-from-bottom-2 duration-500 fill-mode-[backwards] transition-all hover:-translate-y-0.5 hover:shadow-md"
      style={{ animationDelay: `${delay}ms` }}
    >
      <CardContent className="flex items-center justify-between pt-6">
        <div>
          <div className="text-xs text-muted-foreground">{label}</div>
          <div className="mt-1 text-2xl font-bold">{value}</div>
        </div>
        <div className="flex h-10 w-10 items-center justify-center rounded-lg bg-violet-100 text-violet-700 transition-transform duration-300 hover:scale-110">
          <Icon className="h-5 w-5" />
        </div>
      </CardContent>
    </Card>
  );
}

// A small, dense KPI tile — unlike StatCard above (one per page-level
// total, with room for an icon), several of these sit in a single row for
// the filtered period's own numbers.
function MiniStat({
  label,
  value,
  tone,
}: {
  label: string;
  value: string | number;
  tone?: "up" | "down";
}) {
  return (
    <div className="rounded-lg border bg-muted/30 p-3">
      <div className="truncate text-xs text-muted-foreground">{label}</div>
      <div
        className={`mt-1 text-lg font-bold tabular-nums ${
          tone === "up" ? "text-emerald-600" : tone === "down" ? "text-destructive" : ""
        }`}
      >
        {value}
      </div>
    </div>
  );
}

// Multi-select, same popover+checkbox pattern as AreaFilterPicker on the
// other admin pages — an empty selection means "automatic" (the heuristic
// total column), picking one or more pins the comparison to those columns
// instead: the first one drives the whole comparison, any further ones just
// get their own summary tile.
function MetricColumnPicker({
  columns,
  selected,
  onChange,
  t,
}: {
  columns: string[];
  selected: Set<string>;
  onChange: (next: Set<string>) => void;
  t: (key: TranslationKey) => string;
}) {
  const [open, setOpen] = useState(false);

  const toggle = (col: string) => {
    const next = new Set(selected);
    if (next.has(col)) next.delete(col);
    else next.add(col);
    onChange(next);
  };

  const label =
    selected.size === 0
      ? t("admin.dashboardMetricColumnAuto")
      : selected.size === 1
        ? [...selected][0]
        : t("admin.dashboardMetricColumnCount").replace("{count}", String(selected.size));

  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <Button
          type="button"
          variant="outline"
          role="combobox"
          aria-expanded={open}
          className="w-full justify-between sm:w-64"
        >
          <span className="truncate">{label}</span>
          <ChevronDown className="h-4 w-4 shrink-0 opacity-50" />
        </Button>
      </PopoverTrigger>
      <PopoverContent className="w-64 p-2" align="start">
        <label className="flex cursor-pointer items-center gap-2 rounded-md px-2 py-1.5 text-sm hover:bg-accent">
          <Checkbox checked={selected.size === 0} onCheckedChange={() => onChange(new Set())} />
          {t("admin.dashboardMetricColumnAuto")}
        </label>
        <div className="mt-1 max-h-56 space-y-0.5 overflow-y-auto">
          {columns.map((c) => (
            <label
              key={c}
              className="flex cursor-pointer items-center gap-2 rounded-md px-2 py-1.5 text-sm hover:bg-accent"
            >
              <Checkbox checked={selected.has(c)} onCheckedChange={() => toggle(c)} />
              <span className="truncate">{c}</span>
            </label>
          ))}
        </div>
      </PopoverContent>
    </Popover>
  );
}

interface PerfRow {
  riderId: string;
  riderName: string | null;
  idText: string | null;
  idNumber: string | null;
  iqamaNumber: string | null;
  current: number;
  previous: number | null;
  delta: number | null;
}

// Matches a rider's name, their displayed ID (Iqama when they have one,
// else their plain ID number), their plain ID number specifically, AND
// their Iqama number specifically — a rider with both still has to be
// findable by either one, not just whichever one happens to show.
function riderMatchesQuery(
  meta:
    | {
        name?: string | null;
        riderName?: string | null;
        idText?: string | null;
        idNumber?: string | null;
        iqamaNumber?: string | null;
      }
    | undefined,
  q: string,
): boolean {
  // No meta at all means this rider isn't in the caller's own
  // riderMetaById — e.g. outside a restricted staff account's allowed
  // areas — so it's excluded unconditionally, search or no search, rather
  // than showing up as a nameless "—" row.
  if (!meta) return false;
  if (!q) return true;
  return (
    (meta.name ?? meta.riderName ?? "").toLowerCase().includes(q) ||
    (meta.idText ?? "").toLowerCase().includes(q) ||
    (meta.idNumber ?? "").toLowerCase().includes(q) ||
    (meta.iqamaNumber ?? "").toLowerCase().includes(q)
  );
}

// Biggest improvement first, biggest decline last, with riders new to the
// period (no previous value to compare against) sorted after everyone with
// a real delta — shared by the live table and the printed export so the two
// always read in the same order.
function sortPerfRows(rows: PerfRow[]): PerfRow[] {
  return [...rows].sort((a, b) => {
    if (a.delta === null && b.delta === null) return b.current - a.current;
    if (a.delta === null) return 1;
    if (b.delta === null) return -1;
    return b.delta - a.delta;
  });
}

function PerformanceList({
  title,
  icon: Icon,
  tone,
  rows,
  emptyLabel,
}: {
  title: string;
  icon: React.ComponentType<{ className?: string }>;
  tone: "up" | "down";
  rows: PerfRow[];
  emptyLabel: string;
}) {
  return (
    <div className="rounded-lg border p-3">
      <div className="mb-2 flex items-center gap-2 text-sm font-medium">
        <Icon className={tone === "up" ? "h-4 w-4 text-emerald-600" : "h-4 w-4 text-destructive"} />
        {title}
      </div>
      {rows.length === 0 ? (
        <p className="py-3 text-center text-xs text-muted-foreground">{emptyLabel}</p>
      ) : (
        <div className="space-y-1.5">
          {rows.map((r) => (
            <div key={r.riderId} className="flex items-center justify-between gap-2 text-sm">
              <span className="truncate">{r.riderName || "—"}</span>
              <span
                className={
                  tone === "up"
                    ? "shrink-0 font-mono font-semibold text-emerald-600"
                    : "shrink-0 font-mono font-semibold text-destructive"
                }
              >
                {r.delta! > 0 ? "+" : ""}
                {r.delta}
              </span>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

// A violet family, distinct from the daily dashboard's orange/teal
// palette, so a quick glance at an open tab (or a screenshot) says which
// dashboard it is before reading a word of text. "improved"/"declined"
// keep the universal green/red meaning the daily dashboard's lists use —
// only the identity colors (same/new, and the qualitative palette below)
// change. Plain hex, never the theme's oklch() CSS variables — those broke
// Recharts fills entirely when wrapped in hsl() elsewhere in this app.
const STATUS_CHART_COLORS: Record<string, string> = {
  improved: "#059669",
  declined: "#dc2626",
  same: "#94a3b8",
  new: "#7c3aed",
};

// Five distinct violet/purple tones — used to give each top performer's bar
// its own color instead of a single flat fill.
const CHART_PALETTE = ["#7c3aed", "#a855f7", "#c026d3", "#6d28d9", "#9333ea"];

function StatusSummaryChart({
  improvedCount,
  declinedCount,
  sameCount,
  newCount,
  t,
}: {
  improvedCount: number;
  declinedCount: number;
  sameCount: number;
  newCount: number;
  t: (key: TranslationKey) => string;
}) {
  const data = [
    { key: "improved", label: t("admin.dashboardImproved"), value: improvedCount },
    { key: "declined", label: t("admin.dashboardDeclined"), value: declinedCount },
    { key: "same", label: t("admin.dashboardSameCount"), value: sameCount },
    { key: "new", label: t("admin.dashboardNewCount"), value: newCount },
  ];
  const config: ChartConfig = { value: { label: t("admin.dashboardRidersCountLabel") } };

  return (
    <ChartContainer config={config} className="aspect-auto h-40 w-full">
      <BarChart data={data} margin={{ top: 8, right: 8, left: 8, bottom: 0 }}>
        <CartesianGrid vertical={false} strokeDasharray="3 3" />
        <XAxis dataKey="label" tickLine={false} axisLine={false} fontSize={11} />
        <YAxis hide allowDecimals={false} />
        <ChartTooltip content={<ChartTooltipContent />} />
        <Bar dataKey="value" radius={4}>
          {data.map((d) => (
            <Cell key={d.key} fill={STATUS_CHART_COLORS[d.key]} />
          ))}
        </Bar>
      </BarChart>
    </ChartContainer>
  );
}

// Same four categories as StatusSummaryChart, as a donut instead — reads
// the share of each group at a glance, with the total rider count centered
// in the hole. Purely a second view of the same counts, so it reuses the
// exact same colors/labels as the bar chart right next to it.
function StatusDonutChart({
  improvedCount,
  declinedCount,
  sameCount,
  newCount,
  t,
}: {
  improvedCount: number;
  declinedCount: number;
  sameCount: number;
  newCount: number;
  t: (key: TranslationKey) => string;
}) {
  const data = [
    { key: "improved", label: t("admin.dashboardImproved"), value: improvedCount },
    { key: "declined", label: t("admin.dashboardDeclined"), value: declinedCount },
    { key: "same", label: t("admin.dashboardSameCount"), value: sameCount },
    { key: "new", label: t("admin.dashboardNewCount"), value: newCount },
  ].filter((d) => d.value > 0);
  const total = improvedCount + declinedCount + sameCount + newCount;
  const config: ChartConfig = { value: { label: t("admin.dashboardRidersCountLabel") } };

  // Always keeps its slot in the layout (same height, same position) instead
  // of unmounting when a search narrows the rider list to zero matches — an
  // unmounted/remounted chart was what made this box visibly blink out and
  // back in while typing.
  return (
    <div className="relative flex h-40 items-center justify-center">
      {total === 0 ? (
        <span className="text-xs text-muted-foreground">{t("documents.searchNoResults")}</span>
      ) : (
        <>
          <ChartContainer config={config} className="aspect-auto h-40 w-full">
            <PieChart>
              <ChartTooltip content={<ChartTooltipContent />} />
              <Pie
                data={data}
                dataKey="value"
                nameKey="label"
                innerRadius="58%"
                outerRadius="90%"
                paddingAngle={2}
                strokeWidth={2}
              >
                {data.map((d) => (
                  <Cell key={d.key} fill={STATUS_CHART_COLORS[d.key]} />
                ))}
              </Pie>
            </PieChart>
          </ChartContainer>
          <div className="pointer-events-none absolute inset-0 flex flex-col items-center justify-center">
            <span className="text-xl font-bold tabular-nums">{total}</span>
            <span className="text-[10px] text-muted-foreground">
              {t("admin.dashboardRidersCountLabel")}
            </span>
          </div>
        </>
      )}
    </div>
  );
}

type RiderMetaMap = Map<
  string,
  { name: string | null; idText: string | null; idNumber: string | null }
>;

interface BreakdownChartProps {
  rows: { rider_id: string; data: unknown }[];
  availableColumns: string[];
  riderMetaById: RiderMetaMap;
  highlightQuery: string;
  canPickColumn: boolean;
  defaultColumn: string | null;
  // undefined = the shared company value hasn't loaded yet; null = loaded,
  // nothing saved yet; a string = the saved pick to show on first render.
  initialColumn: string | null | undefined;
  onColumnPersist: (column: string) => void;
  t: (key: TranslationKey) => string;
}

// A column picker baked into the chart's own header — each breakdown chart
// below has its own, so the donut and the bar chart can show two completely
// different columns side by side instead of being locked to one shared pick.
function BreakdownColumnPicker({
  title,
  availableColumns,
  activeColumn,
  canPickColumn,
  onChange,
  t,
}: {
  title: string;
  availableColumns: string[];
  activeColumn: string | null;
  canPickColumn: boolean;
  onChange: (column: string) => void;
  t: (key: TranslationKey) => string;
}) {
  return (
    <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
      <div className="text-sm font-medium">{title}</div>
      {canPickColumn && availableColumns.length > 0 && (
        <div className="flex items-center gap-2">
          <Label className="text-xs text-muted-foreground">
            {t("admin.dashboardBreakdownColumnLabel")}
          </Label>
          <Select value={activeColumn ?? undefined} onValueChange={onChange}>
            <SelectTrigger className="h-8 w-40 text-xs">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {availableColumns.map((col) => (
                <SelectItem key={col} value={col}>
                  {col}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>
      )}
    </div>
  );
}

// How a column's values are distributed across riders — top 5 values by
// how many riders have them, the rest folded into "Other". Always renders
// its own frame even with no data so it never un/remounts (and visibly
// blinks) as a search narrows the rider list down.
function BreakdownDonutChart({
  rows,
  availableColumns,
  riderMetaById,
  highlightQuery,
  canPickColumn,
  defaultColumn,
  initialColumn,
  onColumnPersist,
  t,
}: BreakdownChartProps) {
  const [pickedColumn, setPickedColumn] = useState<string | null>(null);
  // Re-syncs whenever the saved pick actually changes — not just once ever
  // — so switching the dashboard's month (a new initialColumn, which may
  // be null if that month never had one saved) replaces whatever was
  // picked for the previous month instead of leaving it on screen.
  const syncedColumnRef = useRef<string | null | undefined>(undefined);
  useEffect(() => {
    if (initialColumn === undefined || syncedColumnRef.current === initialColumn) return;
    syncedColumnRef.current = initialColumn;
    setPickedColumn(initialColumn);
  }, [initialColumn]);
  const activeColumn = pickedColumn ?? defaultColumn ?? availableColumns[0] ?? null;
  const handleColumnChange = (column: string) => {
    setPickedColumn(column);
    onColumnPersist(column);
  };

  const donutData = useMemo(() => {
    if (!activeColumn) return [];
    const q = highlightQuery.trim().toLowerCase();
    const valueCounts = new Map<string, number>();
    for (const r of rows) {
      if (!riderMatchesQuery(riderMetaById.get(r.rider_id), q)) continue;
      const raw = (r.data as Record<string, unknown> | null)?.[activeColumn];
      if (raw === undefined || raw === null || raw === "") continue;
      const text = String(raw).trim();
      valueCounts.set(text, (valueCounts.get(text) ?? 0) + 1);
    }
    const sortedValues = [...valueCounts.entries()].sort((a, b) => b[1] - a[1]);
    const top = sortedValues.slice(0, 5);
    const restSum = sortedValues.slice(5).reduce((s, [, c]) => s + c, 0);
    return [
      ...top.map(([label, value], i) => ({ key: `v${i}`, label, value })),
      ...(restSum > 0
        ? [{ key: "other", label: t("admin.dashboardBreakdownOtherLabel"), value: restSum }]
        : []),
    ];
  }, [rows, activeColumn, highlightQuery, riderMetaById, t]);

  const donutConfig: ChartConfig = { value: { label: t("admin.dashboardBreakdownDonutTitle") } };
  const donutTotal = donutData.reduce((s, d) => s + d.value, 0);
  const donutColors = [...CHART_PALETTE, "var(--muted-foreground)"];

  return (
    <div className="rounded-lg border p-3">
      <BreakdownColumnPicker
        title={t("admin.dashboardBreakdownDonutTitle")}
        availableColumns={availableColumns}
        activeColumn={activeColumn}
        canPickColumn={canPickColumn}
        onChange={handleColumnChange}
        t={t}
      />
      <div className="relative flex h-48 items-center justify-center">
        {donutData.length === 0 ? (
          <span className="text-xs text-muted-foreground">{t("documents.searchNoResults")}</span>
        ) : (
          <>
            <ChartContainer config={donutConfig} className="aspect-auto h-48 w-full">
              <PieChart>
                <ChartTooltip content={<ChartTooltipContent />} />
                <Pie
                  data={donutData}
                  dataKey="value"
                  nameKey="label"
                  innerRadius="55%"
                  outerRadius="90%"
                  paddingAngle={2}
                  strokeWidth={2}
                >
                  {donutData.map((d, i) => (
                    <Cell key={d.key} fill={donutColors[i % donutColors.length]} />
                  ))}
                </Pie>
              </PieChart>
            </ChartContainer>
            <div className="pointer-events-none absolute inset-0 flex flex-col items-center justify-center">
              <span className="text-lg font-bold tabular-nums">{donutTotal}</span>
            </div>
          </>
        )}
      </div>
      {donutData.length > 0 && (
        <div className="mt-2 flex flex-wrap gap-x-3 gap-y-1">
          {donutData.map((d, i) => (
            <div key={d.key} className="flex items-center gap-1.5 text-[11px]">
              <span
                className="h-2 w-2 shrink-0 rounded-full"
                style={{ backgroundColor: donutColors[i % donutColors.length] }}
              />
              <span className="text-muted-foreground">{d.label}</span>
              <span className="font-medium tabular-nums">
                {donutTotal > 0 ? Math.round((d.value / donutTotal) * 100) : 0}%
              </span>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

// Which riders have the biggest total for a column — a plain, single-series
// bar chart (never dual-axis) so two differently-scaled metrics are never
// forced onto one chart.
function BreakdownBarChart({
  rows,
  availableColumns,
  riderMetaById,
  highlightQuery,
  canPickColumn,
  defaultColumn,
  initialColumn,
  onColumnPersist,
  t,
}: BreakdownChartProps) {
  const [pickedColumn, setPickedColumn] = useState<string | null>(null);
  // Re-syncs whenever the saved pick actually changes — not just once ever
  // — so switching the dashboard's month (a new initialColumn, which may
  // be null if that month never had one saved) replaces whatever was
  // picked for the previous month instead of leaving it on screen.
  const syncedColumnRef = useRef<string | null | undefined>(undefined);
  useEffect(() => {
    if (initialColumn === undefined || syncedColumnRef.current === initialColumn) return;
    syncedColumnRef.current = initialColumn;
    setPickedColumn(initialColumn);
  }, [initialColumn]);
  const activeColumn = pickedColumn ?? defaultColumn ?? availableColumns[0] ?? null;
  const handleColumnChange = (column: string) => {
    setPickedColumn(column);
    onColumnPersist(column);
  };

  const { barData, isNumeric } = useMemo(() => {
    if (!activeColumn) return { barData: [], isNumeric: false };
    const q = highlightQuery.trim().toLowerCase();
    const riderSums = new Map<string, number>();
    let numericSeen = 0;
    let totalSeen = 0;
    for (const r of rows) {
      if (!riderMatchesQuery(riderMetaById.get(r.rider_id), q)) continue;
      const raw = (r.data as Record<string, unknown> | null)?.[activeColumn];
      if (raw === undefined || raw === null || raw === "") continue;
      totalSeen++;
      if (isNumericLike(raw)) {
        const n = metricNumber(raw);
        if (n !== null) {
          numericSeen++;
          riderSums.set(r.rider_id, (riderSums.get(r.rider_id) ?? 0) + n);
        }
      }
    }
    const barData = [...riderSums.entries()]
      .map(([riderId, value]) => {
        const meta = riderMetaById.get(riderId);
        return {
          riderId,
          label: meta?.name || meta?.idText || meta?.idNumber || riderId,
          value: Math.round(value),
        };
      })
      .sort((a, b) => b.value - a.value)
      .slice(0, 8);
    return { barData, isNumeric: totalSeen > 0 && numericSeen / totalSeen > 0.5 };
  }, [rows, activeColumn, highlightQuery, riderMetaById]);

  const barConfig: ChartConfig = { value: { label: t("admin.dashboardBreakdownBarTitle") } };

  return (
    <div className="rounded-lg border p-3">
      <BreakdownColumnPicker
        title={t("admin.dashboardBreakdownBarTitle")}
        availableColumns={availableColumns}
        activeColumn={activeColumn}
        canPickColumn={canPickColumn}
        onChange={handleColumnChange}
        t={t}
      />
      {barData.length === 0 ? (
        <div className="flex h-48 items-center justify-center">
          <span className="text-xs text-muted-foreground">
            {isNumeric ? t("documents.searchNoResults") : t("admin.dashboardBreakdownNotNumeric")}
          </span>
        </div>
      ) : (
        <ChartContainer config={barConfig} className="aspect-auto h-48 w-full">
          <BarChart data={barData} margin={{ top: 20, right: 8, left: 8, bottom: 0 }}>
            <CartesianGrid vertical={false} strokeDasharray="3 3" />
            <XAxis
              dataKey="label"
              tickLine={false}
              axisLine={false}
              fontSize={10}
              interval={0}
              angle={-20}
              textAnchor="end"
              height={40}
            />
            <YAxis hide allowDecimals={false} />
            <ChartTooltip content={<ChartTooltipContent />} />
            <Bar dataKey="value" radius={4} fill={CHART_PALETTE[0]}>
              <LabelList dataKey="value" position="top" fontSize={10} className="fill-foreground" />
            </Bar>
          </BarChart>
        </ChartContainer>
      )}
    </div>
  );
}

// Every rider in the current period, not just the top 5 — searchable by
// name, sorted by the biggest change first (new riders, with no previous
// value to compare against, sort after everyone with a real delta).
function RidersPerformanceTable({
  rows,
  metricLabel,
  showChange,
  query,
  onQueryChange,
  t,
}: {
  rows: PerfRow[];
  metricLabel: string | null;
  showChange: boolean;
  // Shared with the KPI tiles above, so typing here filters the whole page
  // together instead of disconnected boxes.
  query: string;
  onQueryChange: (value: string) => void;
  t: (key: TranslationKey) => string;
}) {
  const sorted = useMemo(() => {
    const q = query.trim().toLowerCase();
    const list = q ? rows.filter((r) => riderMatchesQuery(r, q)) : rows;
    return sortPerfRows(list);
  }, [rows, query]);

  const colSpan = showChange ? 5 : 4;

  return (
    <div className="space-y-2">
      <div className="relative">
        <Search className="absolute start-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" />
        <Input
          value={query}
          onChange={(e) => onQueryChange(e.target.value)}
          placeholder={t("admin.dashboardRiderSearchPlaceholder")}
          className="ps-9"
        />
      </div>
      <div className="max-h-96 overflow-auto rounded-lg border">
        <Table wrapperClassName="overflow-visible">
          <TableHeader className="sticky top-0 bg-muted">
            <TableRow className="hover:bg-transparent">
              <TableHead>{t("admin.riderNameLabel")}</TableHead>
              <TableHead>{t("admin.tableIqama")}</TableHead>
              <TableHead>{t("admin.tableIdNumber")}</TableHead>
              <TableHead>{metricLabel ?? t("admin.dashboardMetricValue")}</TableHead>
              {showChange && <TableHead>{t("admin.dashboardChangeColumn")}</TableHead>}
            </TableRow>
          </TableHeader>
          <TableBody>
            {sorted.map((r) => {
              const rowQuery = r.riderName || r.idText || r.idNumber || "";
              const isActive =
                rowQuery !== "" && query.trim().toLowerCase() === rowQuery.toLowerCase();
              return (
                <TableRow
                  key={r.riderId}
                  className={
                    "cursor-pointer" + (isActive ? " bg-primary/10" : " hover:bg-muted/50")
                  }
                  onClick={() => onQueryChange(isActive ? "" : rowQuery)}
                >
                  <TableCell className="font-medium">{r.riderName || "—"}</TableCell>
                  <TableCell className="font-mono text-xs text-muted-foreground" dir="ltr">
                    {r.iqamaNumber || "—"}
                  </TableCell>
                  <TableCell className="font-mono text-xs text-muted-foreground" dir="ltr">
                    {r.idNumber || "—"}
                  </TableCell>
                  <TableCell className="font-mono">{r.current}</TableCell>
                  {showChange && (
                    <TableCell>
                      {r.delta === null ? (
                        <span className="text-xs text-muted-foreground">
                          {t("admin.dashboardNewCount")}
                        </span>
                      ) : (
                        <span
                          className={
                            r.delta > 0
                              ? "font-mono font-semibold text-emerald-600"
                              : r.delta < 0
                                ? "font-mono font-semibold text-destructive"
                                : "font-mono text-muted-foreground"
                          }
                        >
                          {r.delta > 0 ? "+" : ""}
                          {r.delta}
                        </span>
                      )}
                    </TableCell>
                  )}
                </TableRow>
              );
            })}
            {sorted.length === 0 && (
              <TableRow>
                <TableCell
                  colSpan={colSpan}
                  className="py-6 text-center text-sm text-muted-foreground"
                >
                  {t("documents.searchNoResults")}
                </TableCell>
              </TableRow>
            )}
          </TableBody>
        </Table>
      </div>
    </div>
  );
}

interface RiderHistoryEntry {
  reportId: string;
  month: number;
  year: number;
  day: number | null;
  note: string | null;
  data: Record<string, unknown>;
  columns: string[];
}

function RiderMonthDetailsContent({
  title,
  riderName,
  entry,
}: {
  title: string;
  riderName: string | null;
  entry: RiderHistoryEntry;
}) {
  const cols = entry.columns.length > 0 ? entry.columns : Object.keys(entry.data);
  return (
    <div className="space-y-4 bg-background p-1">
      <div>
        {riderName && <div className="text-sm text-muted-foreground">{riderName}</div>}
        <div className="text-lg font-bold">{title}</div>
      </div>
      {entry.note && (
        <div className="rounded-lg border border-primary/30 bg-primary/5 p-3 text-sm whitespace-pre-wrap">
          {entry.note}
        </div>
      )}
      <div className="grid gap-3 sm:grid-cols-2">
        {cols.map((col) => {
          const val = entry.data[col];
          if (val === undefined || val === null || val === "") return null;
          return (
            <div key={col} className="rounded-lg border border-border/60 p-3">
              <div className="text-xs text-muted-foreground">{col}</div>
              <div className="mt-1 truncate font-medium tabular-nums" title={String(val)}>
                {String(val)}
              </div>
            </div>
          );
        })}
      </div>
    </div>
  );
}

interface CompanyLetterhead {
  name: string;
  logoUrl: string | null;
  unifiedNumber: string | null;
  commercialRegistration: string | null;
}

// Plain-inline-styled variant used for the printed/downloaded output only
// (never shown live in the dialog). It carries the company letterhead, like
// the official letters do. It deliberately avoids Tailwind's theme classes
// (bg-background, text-muted-foreground, ...) which resolve through CSS
// variables defined with oklch() — html2canvas cannot parse that color
// function and throws, which was the cause of the image-download error.
// Fixed, plain colors sidestep that entirely and also make the export look
// like a proper printed document regardless of the app's current theme.
function RiderMonthDetailsExport({
  title,
  riderName,
  entry,
  company,
  t,
}: {
  title: string;
  riderName: string | null;
  entry: RiderHistoryEntry;
  company: CompanyLetterhead | null;
  t: (key: TranslationKey) => string;
}) {
  const cols = entry.columns.length > 0 ? entry.columns : Object.keys(entry.data);
  return (
    <div
      style={{
        background: "#ffffff",
        color: "#111827",
        padding: 32,
        maxWidth: 640,
        margin: "0 auto",
      }}
    >
      {company && (
        <div
          style={{
            display: "flex",
            alignItems: "center",
            gap: 12,
            borderBottom: "1px solid #e5e7eb",
            paddingBottom: 16,
            marginBottom: 16,
          }}
        >
          {company.logoUrl && (
            <img
              src={company.logoUrl}
              alt={company.name}
              style={{ height: 40, width: 40, objectFit: "contain", flexShrink: 0 }}
            />
          )}
          <div>
            <div style={{ fontSize: 16, fontWeight: 700 }}>{company.name}</div>
            {(company.commercialRegistration || company.unifiedNumber) && (
              <div
                style={{
                  marginTop: 2,
                  display: "flex",
                  flexWrap: "wrap",
                  gap: 10,
                  fontSize: 10,
                  color: "#6b7280",
                }}
              >
                {company.commercialRegistration && (
                  <span>
                    {t("letters.crLabel")}{" "}
                    <span dir="ltr" style={{ fontFamily: "monospace" }}>
                      {company.commercialRegistration}
                    </span>
                  </span>
                )}
                {company.unifiedNumber && (
                  <span>
                    {t("letters.unifiedNumberLabel")}{" "}
                    <span dir="ltr" style={{ fontFamily: "monospace" }}>
                      {company.unifiedNumber}
                    </span>
                  </span>
                )}
              </div>
            )}
          </div>
        </div>
      )}
      <div>
        {riderName && <div style={{ fontSize: 13, color: "#6b7280" }}>{riderName}</div>}
        <div style={{ fontSize: 18, fontWeight: 700 }}>{title}</div>
      </div>
      {entry.note && (
        <div
          style={{
            marginTop: 16,
            borderRadius: 8,
            border: "1px solid #bfdbfe",
            background: "#eff6ff",
            padding: 12,
            fontSize: 14,
            whiteSpace: "pre-wrap",
          }}
        >
          {entry.note}
        </div>
      )}
      <div
        style={{ marginTop: 16, display: "grid", gridTemplateColumns: "repeat(2, 1fr)", gap: 12 }}
      >
        {cols.map((col) => {
          const val = entry.data[col];
          if (val === undefined || val === null || val === "") return null;
          return (
            <div key={col} style={{ borderRadius: 8, border: "1px solid #e5e7eb", padding: 12 }}>
              <div style={{ fontSize: 11, color: "#6b7280" }}>{col}</div>
              <div style={{ marginTop: 4, fontWeight: 600, fontVariantNumeric: "tabular-nums" }}>
                {String(val)}
              </div>
            </div>
          );
        })}
      </div>
    </div>
  );
}

// The editable counterpart to RiderMonthDetailsContent's read-only grid —
// one text input per column that already exists on this row, prefilled
// with its current value. Saving sends the whole set back (merged
// server-side onto the stored row regardless), so a column this rider
// simply had blank stays blank rather than becoming the literal word
// "undefined".
function RiderMonthDetailsEditForm({
  entry,
  saving,
  onCancel,
  onSave,
}: {
  entry: RiderHistoryEntry;
  saving: boolean;
  onCancel: () => void;
  onSave: (values: Record<string, string>) => void;
}) {
  const cols = entry.columns.length > 0 ? entry.columns : Object.keys(entry.data);
  const [values, setValues] = useState<Record<string, string>>(() => {
    const init: Record<string, string> = {};
    for (const col of cols) {
      const v = entry.data[col];
      init[col] = v === undefined || v === null ? "" : String(v);
    }
    return init;
  });

  return (
    <div className="space-y-4 bg-background p-1">
      <div className="grid gap-3 sm:grid-cols-2">
        {cols.map((col) => (
          <div key={col} className="space-y-1">
            <Label className="text-xs text-muted-foreground">{col}</Label>
            <Input
              value={values[col] ?? ""}
              onChange={(e) => setValues((v) => ({ ...v, [col]: e.target.value }))}
              disabled={saving}
            />
          </div>
        ))}
      </div>
      <div className="flex justify-end gap-2 border-t pt-3">
        <Button type="button" size="sm" variant="ghost" onClick={onCancel} disabled={saving}>
          <X className="ms-1.5 h-3.5 w-3.5" />
        </Button>
        <Button type="button" size="sm" onClick={() => onSave(values)} disabled={saving}>
          {saving ? (
            <Loader2 className="h-3.5 w-3.5 animate-spin" />
          ) : (
            <Save className="h-3.5 w-3.5" />
          )}
        </Button>
      </div>
    </div>
  );
}

function RiderMonthDetailsDialog({
  title,
  riderName,
  riderId,
  entry,
  company,
  canEdit,
  onSaved,
  t,
}: {
  title: string;
  riderName: string | null;
  riderId: string;
  entry: RiderHistoryEntry;
  company: CompanyLetterhead | null;
  canEdit: boolean;
  onSaved: () => void;
  t: (key: TranslationKey) => string;
}) {
  const exportNode = (
    <RiderMonthDetailsExport
      title={title}
      riderName={riderName}
      entry={entry}
      company={company}
      t={t}
    />
  );
  const { portal, print } = usePrintNode(exportNode);
  const updateFn = useServerFn(updateRiderReportData);
  const [editing, setEditing] = useState(false);
  const [saving, setSaving] = useState(false);

  const handleSave = async (values: Record<string, string>) => {
    setSaving(true);
    try {
      await updateFn({ data: { reportId: entry.reportId, riderId, data: values } });
      toast.success(t("admin.dashboardReportUpdated"));
      setEditing(false);
      onSaved();
    } catch (err) {
      toast.error(errText(err, t("admin.dashboardReportUpdateFailed")));
    } finally {
      setSaving(false);
    }
  };

  return (
    <Dialog onOpenChange={(open) => !open && setEditing(false)}>
      <DialogTrigger asChild>
        <Button size="sm" variant="outline">
          {t("admin.dashboardDetailsButton")}
        </Button>
      </DialogTrigger>
      <DialogContent className="max-h-[80vh] overflow-y-auto">
        <DialogHeader>
          <DialogTitle>{title}</DialogTitle>
        </DialogHeader>
        {!editing && (
          <div className="flex flex-wrap items-center gap-2 border-b pb-3 print:hidden">
            <Button type="button" size="sm" variant="outline" onClick={print}>
              <Printer className="ms-1.5 h-3.5 w-3.5" />
              {t("admin.dashboardDownloadPdf")}
            </Button>
            {canEdit && (
              <Button type="button" size="sm" variant="outline" onClick={() => setEditing(true)}>
                <Pencil className="ms-1.5 h-3.5 w-3.5" />
                {t("admin.dashboardEditReportButton")}
              </Button>
            )}
          </div>
        )}
        {editing ? (
          <RiderMonthDetailsEditForm
            entry={entry}
            saving={saving}
            onCancel={() => setEditing(false)}
            onSave={handleSave}
          />
        ) : (
          <RiderMonthDetailsContent title={title} riderName={riderName} entry={entry} />
        )}
        {portal}
      </DialogContent>
    </Dialog>
  );
}

interface FoundRider {
  id: string;
  riderName: string | null;
  iqamaNumber: string | null;
  idNumber: string | null;
  photoUrl: string | null;
  photoRotation: number;
}

function RiderSearchCard({
  t,
  lang,
  delay,
  company,
  canRotatePhotos,
  canEditReports,
  onFound,
  pickMetricValue,
}: {
  t: (key: TranslationKey) => string;
  lang: "ar" | "en";
  delay: number;
  company: CompanyLetterhead | null;
  canRotatePhotos: boolean;
  // Gates the "تعديل" action on each history row's details dialog — the
  // same reports_access='full' permission that gates uploading/managing
  // reports in the first place, not the dashboard's own overviewAccess
  // (which is all that gates this card existing at all).
  canEditReports: boolean;
  // Lets the main dashboard's KPI tiles, charts, and "all riders" table all
  // filter themselves to the same rider as soon as one is found here,
  // instead of being disconnected searches. Passed as the rider's own
  // Iqama/ID (exactly what was searched) rather than their name — a name
  // can collide between riders, while the number that was just looked up
  // can't, so the dashboard below narrows to this ONE rider precisely
  // instead of risking a same-name mismatch.
  onFound: (riderQuery: string | null) => void;
  // Same column the admin picked in "مقارنة الأداء حسب عمود" above, so this
  // card's own table reads the same metric as the rest of the page instead
  // of always falling back to an auto-detected "total" column.
  pickMetricValue: (row: Record<string, unknown>) => { label: string; value: unknown } | null;
}) {
  const queryClient = useQueryClient();
  const [searchInput, setSearchInput] = useState("");
  const [searching, setSearching] = useState(false);
  const [notFound, setNotFound] = useState(false);
  const [foundRider, setFoundRider] = useState<FoundRider | null>(null);

  // Distinct from the daily dashboard's "rider-history" key — same rider
  // ID, but this query is filtered to month-only rows, so the two must
  // never share a cache entry.
  const historyQueryKey = ["rider-history-monthly", foundRider?.id];
  const historyQuery = useQuery({
    queryKey: historyQueryKey,
    enabled: !!foundRider,
    queryFn: async (): Promise<RiderHistoryEntry[]> => {
      const { data: rrRows, error } = await supabase
        .from("rider_reports")
        .select("report_id, data, columns")
        .eq("rider_id", foundRider!.id);
      if (error) throw error;
      const reportIds = (rrRows ?? []).map((r) => r.report_id);
      if (reportIds.length === 0) return [];

      const { data: reportRows, error: repErr } = await supabase
        .from("reports")
        .select("id, month, year, day, note")
        .in("id", reportIds);
      if (repErr) throw repErr;
      const repById = new Map((reportRows ?? []).map((r) => [r.id, r]));

      return (rrRows ?? [])
        .map((rr): RiderHistoryEntry | null => {
          const rep = repById.get(rr.report_id);
          // Month reports only (day IS NULL) — this card's history is
          // scoped to the monthly dashboard it lives on; the daily
          // dashboard has its own RiderSearchCard scoped the other way.
          if (!rep || rep.day != null) return null;
          return {
            reportId: rr.report_id,
            month: rep.month,
            year: rep.year,
            day: rep.day,
            note: rep.note,
            data: (rr.data ?? {}) as Record<string, unknown>,
            columns: Array.isArray(rr.columns) ? (rr.columns as unknown[]).map(String) : [],
          };
        })
        .filter((x): x is RiderHistoryEntry => x !== null)
        .sort((a, b) => b.year - a.year || b.month - a.month || (b.day ?? 0) - (a.day ?? 0));
    },
  });

  // Sorted newest-first, so the entry right after this one is the previous
  // month chronologically — used to compute the trend/change column.
  const historyData = historyQuery.data;
  const historyWithTrend = useMemo(() => {
    const history = historyData ?? [];
    return history.map((entry, i) => {
      const m = pickMetricValue(entry.data);
      const current = m ? metricNumber(m.value) : null;
      const prevEntry = history[i + 1];
      const prevMetric = prevEntry ? pickMetricValue(prevEntry.data) : null;
      const previous = prevMetric ? metricNumber(prevMetric.value) : null;
      return {
        entry,
        metricLabel: m?.label ?? null,
        current,
        delta: current !== null && previous !== null ? current - previous : null,
      };
    });
  }, [historyData, pickMetricValue]);

  const handleSearch = async (e: React.FormEvent) => {
    e.preventDefault();
    const q = searchInput.trim();
    if (!q) return;
    setSearching(true);
    setNotFound(false);
    try {
      const byIqama = await supabase
        .from("riders")
        .select("id, rider_name, iqama_number, id_number, photo_url, photo_rotation")
        .eq("iqama_number", q)
        .is("deleted_at", null)
        .maybeSingle();
      const rider =
        byIqama.data ??
        (
          await supabase
            .from("riders")
            .select("id, rider_name, iqama_number, id_number, photo_url, photo_rotation")
            .eq("id_number", q)
            .is("deleted_at", null)
            .maybeSingle()
        ).data;
      if (!rider) {
        setFoundRider(null);
        setNotFound(true);
      } else {
        setFoundRider({
          id: rider.id,
          riderName: rider.rider_name,
          iqamaNumber: rider.iqama_number,
          idNumber: rider.id_number,
          photoUrl: rider.photo_url,
          photoRotation: rider.photo_rotation,
        });
        onFound(rider.iqama_number || rider.id_number || rider.rider_name || null);
      }
    } finally {
      setSearching(false);
    }
  };

  const clearSearch = () => {
    setSearchInput("");
    setFoundRider(null);
    setNotFound(false);
    onFound(null);
  };

  return (
    <Card
      className="animate-in fade-in slide-in-from-bottom-2 duration-500 fill-mode-[backwards]"
      style={{ animationDelay: `${delay}ms` }}
    >
      <CardHeader>
        <CardTitle className="flex items-center gap-2">
          <Search className="h-5 w-5" />
          {t("admin.dashboardSearchTitle")}
        </CardTitle>
        <CardDescription>{t("admin.dashboardSearchDesc")}</CardDescription>
      </CardHeader>
      <CardContent className="space-y-4">
        <form onSubmit={handleSearch} className="flex gap-2">
          <Input
            value={searchInput}
            onChange={(e) => setSearchInput(e.target.value)}
            placeholder={t("admin.dashboardSearchPlaceholder")}
            className="flex-1"
          />
          <Button type="submit" disabled={searching || !searchInput.trim()}>
            <Search className="ms-2 h-4 w-4" />
            {t("admin.dashboardSearchButton")}
          </Button>
          {foundRider && (
            <Button type="button" variant="ghost" onClick={clearSearch}>
              <X className="ms-2 h-4 w-4" />
              {t("admin.dashboardSearchClear")}
            </Button>
          )}
        </form>

        {notFound && (
          <p className="py-4 text-center text-sm text-muted-foreground">
            {t("admin.dashboardSearchNotFound")}
          </p>
        )}

        {foundRider && (
          <div className="space-y-3">
            <div className="flex items-center gap-3 rounded-lg border bg-muted/30 p-3">
              {foundRider.photoUrl ? (
                <RiderPhoto
                  riderId={foundRider.id}
                  src={foundRider.photoUrl}
                  alt={foundRider.riderName ?? ""}
                  rotation={foundRider.photoRotation}
                  canRotate={canRotatePhotos}
                  className="h-14 w-14 shrink-0 rounded-full border border-border"
                />
              ) : (
                <div className="flex h-14 w-14 shrink-0 items-center justify-center rounded-full bg-violet-100 text-violet-700">
                  <Users className="h-6 w-6" />
                </div>
              )}
              <div>
                <div className="text-base font-semibold">{foundRider.riderName || "—"}</div>
                <div className="flex flex-wrap gap-x-3 gap-y-0.5">
                  {foundRider.iqamaNumber && (
                    <div className="text-xs text-muted-foreground">
                      {t("admin.tableIqama")}:{" "}
                      <span className="font-mono" dir="ltr">
                        {foundRider.iqamaNumber}
                      </span>
                    </div>
                  )}
                  {foundRider.idNumber && (
                    <div className="text-xs text-muted-foreground">
                      {t("admin.tableIdNumber")}:{" "}
                      <span className="font-mono" dir="ltr">
                        {foundRider.idNumber}
                      </span>
                    </div>
                  )}
                </div>
                <div className="mt-1 text-xs text-violet-600">
                  {t("admin.dashboardSearchLinkedNote")}
                </div>
              </div>
            </div>

            {historyQuery.isLoading ? (
              <div className="flex justify-center py-6">
                <div className="h-6 w-6 animate-spin rounded-full border-2 border-muted-foreground/30 border-t-primary" />
              </div>
            ) : historyWithTrend.length === 0 ? (
              <p className="py-6 text-center text-sm text-muted-foreground">
                {t("admin.dashboardSearchNoReports")}
              </p>
            ) : (
              <div className="overflow-hidden rounded-lg border">
                <Table>
                  <TableHeader>
                    <TableRow>
                      <TableHead>{t("admin.tableMonth")}</TableHead>
                      <TableHead>{t("admin.dashboardMetricValue")}</TableHead>
                      <TableHead>{t("admin.dashboardChangeColumn")}</TableHead>
                      <TableHead className="text-end">{t("admin.tableActions")}</TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {historyWithTrend.map(({ entry, metricLabel, current, delta }) => (
                      <TableRow key={entry.reportId}>
                        <TableCell className="font-medium">
                          {reportDateLabel(entry.day, entry.month, entry.year, lang)}
                        </TableCell>
                        <TableCell className="font-mono">
                          {current !== null ? current : "—"}
                          {metricLabel && (
                            <span className="ms-1.5 text-xs text-muted-foreground">
                              ({metricLabel})
                            </span>
                          )}
                        </TableCell>
                        <TableCell>
                          {delta === null ? (
                            <span className="text-muted-foreground">—</span>
                          ) : (
                            <span
                              className={
                                delta > 0
                                  ? "font-mono font-semibold text-emerald-600"
                                  : delta < 0
                                    ? "font-mono font-semibold text-destructive"
                                    : "font-mono text-muted-foreground"
                              }
                            >
                              {delta > 0 ? "+" : ""}
                              {delta}
                            </span>
                          )}
                        </TableCell>
                        <TableCell className="text-end">
                          <RiderMonthDetailsDialog
                            title={reportDateLabel(entry.day, entry.month, entry.year, lang)}
                            riderName={foundRider?.riderName ?? null}
                            riderId={foundRider!.id}
                            entry={entry}
                            company={company}
                            canEdit={canEditReports}
                            onSaved={() =>
                              queryClient.invalidateQueries({ queryKey: historyQueryKey })
                            }
                            t={t}
                          />
                        </TableCell>
                      </TableRow>
                    ))}
                  </TableBody>
                </Table>
              </div>
            )}
          </div>
        )}
      </CardContent>
    </Card>
  );
}

function AdminOverviewMonthly() {
  const { t, lang } = useLanguage();
  const queryClient = useQueryClient();

  const isAdminFn = useServerFn(checkIsAdmin);
  const adminCheck = useQuery({
    queryKey: ["is-admin"],
    queryFn: () => isAdminFn(),
  });

  // Same query key/shape as the letters page, for cache sharing — used here
  // only to put the company letterhead (name/logo/registration numbers) on
  // exported month details, like the official letters do.
  const companyQuery = useQuery({
    queryKey: ["company-profile", adminCheck.data?.companyId],
    enabled: !!adminCheck.data?.companyId,
    queryFn: async () => {
      const { data, error } = await supabase
        .from("companies")
        .select("name, logo_url, unified_number, commercial_registration")
        .eq("id", adminCheck.data!.companyId!)
        .maybeSingle();
      if (error) throw error;
      return data;
    },
  });
  const companyLetterhead: CompanyLetterhead | null = companyQuery.data
    ? {
        name: companyQuery.data.name,
        logoUrl: companyQuery.data.logo_url,
        unifiedNumber: companyQuery.data.unified_number,
        commercialRegistration: companyQuery.data.commercial_registration,
      }
    : null;

  // Same query key/shape as the monthly reports page — sharing the cache
  // means switching tabs doesn't re-fetch. Only MONTH reports (day IS
  // NULL) — a day report belongs to the separate daily overview page.
  const reportsQuery = useQuery({
    queryKey: ["admin-reports-monthly"],
    queryFn: () =>
      // No cap here relied purely on PostgREST's own default row limit —
      // fine for a new company, silently incomplete once a few years of
      // monthly uploads cross it.
      fetchAllRows(({ from, to }) =>
        supabase
          .from("reports")
          .select("*")
          .is("day", null)
          .order("year", { ascending: false })
          .order("month", { ascending: false })
          .order("id", { ascending: true })
          .range(from, to),
      ),
  });

  const riderCountQuery = useQuery({
    queryKey: ["company-riders-count"],
    queryFn: async () => {
      const { count, error } = await supabase
        .from("riders")
        .select("id", { count: "exact", head: true })
        .is("deleted_at", null);
      if (error) throw error;
      return count ?? 0;
    },
  });

  // Same key/shape as the riders page, for the same cache-sharing reason —
  // only rider_name is actually used here.
  const ridersQuery = useQuery({
    queryKey: ["company-riders"],
    queryFn: () =>
      // A flat .limit() here silently dropped every rider past PostgREST's
      // default row cap once the roster grew past it — see the same fix on
      // the Riders/Documents pages.
      fetchAllRows<{
        id: string;
        iqama_number: string | null;
        id_number: string | null;
        rider_name: string | null;
        photo_url: string | null;
        photo_rotation: number;
        area: string | null;
        extra: unknown;
        is_blocked: boolean;
        password_hash: string | null;
      }>(({ from, to }) =>
        supabase
          .from("riders")
          .select(
            "id, iqama_number, id_number, rider_name, photo_url, photo_rotation, area, extra, is_blocked, password_hash",
          )
          .is("deleted_at", null)
          .order("created_at", { ascending: false })
          .order("id", { ascending: true })
          .range(from, to),
      ),
  });

  const reports = useMemo(() => reportsQuery.data ?? [], [reportsQuery.data]);

  // A monthly report page compares one PICKED MONTH against the calendar
  // month right before it — the plain month-to-month comparison this page
  // always used, unlike the daily dashboard's arbitrary day range (which a
  // single month-report row couldn't support anyway: there's only ever one
  // row per month here, never several days to pick a sub-range from).
  const [selectedReportId, setSelectedReportId] = useState<string | null>(null);
  // Seeds the newest report once it's available — never overwrites a pick
  // the admin already made.
  useEffect(() => {
    if (!selectedReportId && reports[0]) setSelectedReportId(reports[0].id);
  }, [reports, selectedReportId]);

  const selectedReport = reports.find((r) => r.id === selectedReportId) ?? null;
  // Which month the column filters below belong to — a company's columns
  // can differ month to month, so the picks made while looking at one
  // month must never leak into (or get silently replaced while looking
  // at) another.
  const monthlyPeriodKey = selectedReport ? `${selectedReport.year}-${selectedReport.month}` : null;
  const previousReport = useMemo(() => {
    if (!selectedReport) return null;
    const prevMonthDate = new Date(Date.UTC(selectedReport.year, selectedReport.month - 2, 1));
    const py = prevMonthDate.getUTCFullYear();
    const pm = prevMonthDate.getUTCMonth() + 1;
    return reports.find((r) => r.year === py && r.month === pm) ?? null;
  }, [reports, selectedReport]);

  const currentReportIds = useMemo(
    () => (selectedReport ? [selectedReport.id] : []),
    [selectedReport],
  );
  const previousReportIds = useMemo(
    () => (previousReport ? [previousReport.id] : []),
    [previousReport],
  );
  const hasPrevious = !!previousReport;
  const previousRangeLabel = previousReport
    ? monthLabel(previousReport.month, previousReport.year, lang)
    : null;

  // See use-rider-reports-rows.ts for why this is cached per report_id
  // instead of per selection (shared with the daily overview page, which has
  // the exact same caching concern over a different kind of selection).
  const { currentRowsQuery, previousRowsQuery } = useRiderReportsRows(
    currentReportIds,
    previousReportIds,
  );

  const riderMetaById = useMemo(() => {
    const map = new Map<
      string,
      {
        name: string | null;
        idText: string | null;
        idNumber: string | null;
        iqamaNumber: string | null;
        area: string | null;
      }
    >();
    for (const r of ridersQuery.data ?? []) {
      map.set(r.id, {
        name: r.rider_name,
        // The displayed fallback (prefers Iqama) — kept separate from
        // idNumber/iqamaNumber below so a rider WITH an Iqama can still be
        // found by searching their plain ID number, not just whichever one
        // shows.
        idText: r.iqama_number || r.id_number || null,
        idNumber: r.id_number,
        iqamaNumber: r.iqama_number,
        area: r.area,
      });
    }
    return map;
  }, [ridersQuery.data]);

  // Narrows the whole dashboard (KPIs, charts, table, Excel export) down to
  // one or more areas — an empty selection means "no filter" (every area),
  // same convention as every other area picker in this app. Applied once
  // here, by pre-filtering the raw report rows before anything else reads
  // them, so every downstream computation respects it automatically
  // instead of needing its own area check.
  const [areaFilter, setAreaFilter] = useState<Set<string>>(new Set());
  const areas = useMemo(
    () =>
      [
        ...new Set(
          (ridersQuery.data ?? []).map((r) => r.area?.trim()).filter((a): a is string => !!a),
        ),
      ].sort((a, b) => a.localeCompare(b, "ar")),
    [ridersQuery.data],
  );
  const riderPassesAreaFilter = useCallback(
    (riderId: string) =>
      areaFilter.size === 0 || areaFilter.has(riderMetaById.get(riderId)?.area?.trim() || ""),
    [areaFilter, riderMetaById],
  );
  const filteredCurrentRows = useMemo(
    () => (currentRowsQuery.data ?? []).filter((rr) => riderPassesAreaFilter(rr.rider_id)),
    [currentRowsQuery.data, riderPassesAreaFilter],
  );
  const filteredPreviousRows = useMemo(
    () => (previousRowsQuery.data ?? []).filter((rr) => riderPassesAreaFilter(rr.rider_id)),
    [previousRowsQuery.data, riderPassesAreaFilter],
  );

  // Whether this account may change the shared dashboard column filters at
  // all (real admin/super admin always can; a staff account only with
  // dashboardFiltersEditAccess) — true while adminCheck is still loading so
  // the controls don't flash disabled for the common case.
  const canPickMetricColumn = adminCheck.data ? adminCheck.data.canEditDashboardFilters : true;
  const updateDashboardFiltersFn = useServerFn(updateDashboardFilters);
  const persistDashboardFilters = useCallback(
    (filters: {
      metricColumns?: string[];
      donutColumn?: string | null;
      barColumn?: string | null;
    }) => {
      if (!canPickMetricColumn || !monthlyPeriodKey) return;
      updateDashboardFiltersFn({
        data: { scope: "monthly", periodKey: monthlyPeriodKey, filters },
      })
        .then(() => {
          // Nothing else refetches ["is-admin"], so without this, switching
          // to another month and back within the same session would read
          // this stale pre-save snapshot and show the pick as gone even
          // though it just saved fine — keep the cached copy in sync with
          // what the server now actually has for this one period.
          queryClient.setQueryData(["is-admin"], (prev: typeof adminCheck.data) => {
            if (!prev) return prev;
            const prevPeriod =
              prev.dashboardFilters.monthly[monthlyPeriodKey] ?? EMPTY_DASHBOARD_FILTERS_PERIOD;
            return {
              ...prev,
              dashboardFilters: {
                ...prev.dashboardFilters,
                monthly: {
                  ...prev.dashboardFilters.monthly,
                  [monthlyPeriodKey]: { ...prevPeriod, ...filters },
                },
              },
            };
          });
        })
        .catch((e) => {
          toast.error(errText(e, t("admin.dashboardFiltersSaveFailed")));
        });
    },
    // `adminCheck` only appears in a `typeof adminCheck.data` type position
    // above (the setQueryData updater's parameter type), not as an actual
    // value this callback reads — exhaustive-deps can't tell the two apart
    // and flags it as a missing dependency; adding the whole (frequently-
    // changing) query result object here would just make this callback's
    // identity unstable for no reason.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [canPickMetricColumn, monthlyPeriodKey, updateDashboardFiltersFn, queryClient, t],
  );

  // Lets the admin pin the comparison to one or more specific columns
  // instead of the auto-detected "total" heuristic — populated from
  // whatever columns this period's rows actually carry. The FIRST selected
  // column (if any) drives the whole comparison (delta/improved/declined/
  // chart/table/trend), same as a single pick always did; any additional
  // ones picked alongside it just get their own summary tile below. Shared
  // company-wide (see persistDashboardFilters above), not per-browser — and
  // saved per selected month (see monthlyPeriodKey above), so switching
  // the selected month re-syncs to THAT month's own picks instead of
  // keeping whatever was on screen before.
  const [metricColumns, setMetricColumnsState] = useState<Set<string>>(new Set());
  const syncedPeriodRef = useRef<string | null>(null);
  useEffect(() => {
    if (!adminCheck.data || !monthlyPeriodKey || syncedPeriodRef.current === monthlyPeriodKey) {
      return;
    }
    syncedPeriodRef.current = monthlyPeriodKey;
    const period =
      adminCheck.data.dashboardFilters.monthly[monthlyPeriodKey] ?? EMPTY_DASHBOARD_FILTERS_PERIOD;
    setMetricColumnsState(new Set(period.metricColumns));
  }, [adminCheck.data, monthlyPeriodKey]);
  const setMetricColumns = (next: Set<string>) => {
    setMetricColumnsState(next);
    persistDashboardFilters({ metricColumns: [...next] });
  };
  const metricColumnsList = [...metricColumns];
  const primaryMetricColumn = metricColumnsList[0] ?? "auto";
  const extraMetricColumns = metricColumnsList.slice(1);
  // Shared between the "all riders" table's own search box and every KPI
  // tile/chart on the page, so one search box drives everything together.
  const [highlightQuery, setHighlightQuery] = useState("");
  const availableColumns = useMemo(() => {
    const set = new Set<string>();
    for (const rr of filteredCurrentRows) {
      const cols = Array.isArray(rr.columns)
        ? (rr.columns as unknown[]).map(String)
        : Object.keys((rr.data ?? {}) as object);
      for (const c of cols) set.add(c);
    }
    return [...set];
  }, [filteredCurrentRows]);

  const pickMetricValue = useCallback(
    (row: Record<string, unknown>) => {
      if (primaryMetricColumn === "auto") return pickMetric(row, HIGHLIGHT_KEYS.total);
      return isNumericLike(row[primaryMetricColumn])
        ? { label: primaryMetricColumn, value: row[primaryMetricColumn] }
        : null;
    },
    [primaryMetricColumn],
  );

  // One extra total per additional column picked alongside the primary one
  // — just a sum across the current period, not a full delta comparison.
  // A picked column isn't always a number — a "status"/"city"/rating-style
  // column is just as likely. Summing those would be meaningless (and used
  // to silently show "0"), so a column that isn't purely numeric shows its
  // actual distinct text values instead of a total.
  const extraMetricTotals = useMemo(() => {
    const q = highlightQuery.trim().toLowerCase();
    return extraMetricColumns.map((col) => {
      const seen: string[] = [];
      let allNumeric = true;
      let sum = 0;
      for (const rr of filteredCurrentRows) {
        if (!riderMatchesQuery(riderMetaById.get(rr.rider_id), q)) continue;
        const row = (rr.data ?? {}) as Record<string, unknown>;
        const raw = row[col];
        if (raw === undefined || raw === null || raw === "") continue;
        if (isNumericLike(raw)) {
          const n = metricNumber(raw);
          if (n !== null) sum += n;
        } else {
          allNumeric = false;
        }
        seen.push(String(raw).trim());
      }
      // Summing many rows in floating point can land on something like
      // 4822.080000000002 — round it off before it ever reaches the tile.
      if (allNumeric) return { column: col, display: String(Math.round(sum)) };
      const distinct = [...new Set(seen)];
      const display =
        distinct.length > 3 ? `${distinct.slice(0, 3).join("، ")}…` : distinct.join("، ");
      return { column: col, display: display || "—" };
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [filteredCurrentRows, extraMetricColumns.join("|"), highlightQuery, riderMetaById]);

  // A rider can have more than one row within the chosen range now (one per
  // day uploaded), so each period's per-rider value is the SUM of every row
  // it contributed — consistent with how the upload side already treats a
  // rider appearing twice in one sheet (mergeReportRows sums numeric
  // columns), just extended across the whole range instead of one sheet.
  const { metricLabel, rows } = useMemo(() => {
    const sumByRider = (list: { rider_id: string; data: unknown }[]) => {
      const sums = new Map<string, number>();
      let label: string | null = null;
      // Seed every rider who appears in this period's report(s) at 0
      // first — otherwise a rider whose row has no resolvable value for
      // the picked metric (a blank cell, a different header that period,
      // non-numeric text) never got a `sums` entry at all and silently
      // vanished from the whole dashboard (rider count, KPIs, table)
      // instead of showing up as a real rider with 0.
      for (const rr of list) sums.set(rr.rider_id, sums.get(rr.rider_id) ?? 0);
      for (const rr of list) {
        const m = pickMetricValue((rr.data ?? {}) as Record<string, unknown>);
        if (!m) continue;
        const n = metricNumber(m.value);
        if (n === null) continue;
        label ??= m.label;
        sums.set(rr.rider_id, (sums.get(rr.rider_id) ?? 0) + n);
      }
      return { sums, label };
    };
    const prev = sumByRider(filteredPreviousRows);
    const curr = sumByRider(filteredCurrentRows);
    const out: PerfRow[] = [];
    for (const [riderId, n] of curr.sums) {
      // A restricted staff account's rider list (riderMetaById, RLS-scoped
      // to their allowed areas) can be narrower than the report rows it can
      // read — without this, a rider outside their areas still showed up as
      // a nameless "—" row instead of being left out entirely.
      const meta = riderMetaById.get(riderId);
      if (!meta) continue;
      const previous = prev.sums.has(riderId) ? prev.sums.get(riderId)! : null;
      out.push({
        riderId,
        riderName: meta.name,
        idText: meta.idText,
        idNumber: meta.idNumber,
        iqamaNumber: meta.iqamaNumber,
        current: n,
        previous,
        delta: previous === null ? null : n - previous,
      });
    }
    return { metricLabel: curr.label ?? prev.label, rows: out };
  }, [filteredCurrentRows, filteredPreviousRows, riderMetaById, pickMetricValue]);

  // Everything the KPI tiles show narrows to match the "all riders" table's
  // own search box, driven by the same highlightQuery.
  const visibleRows = useMemo(() => {
    const q = highlightQuery.trim().toLowerCase();
    if (!q) return rows;
    return rows.filter(
      (r) =>
        (r.riderName ?? "").toLowerCase().includes(q) ||
        (r.idText ?? "").toLowerCase().includes(q) ||
        (r.idNumber ?? "").toLowerCase().includes(q) ||
        (r.iqamaNumber ?? "").toLowerCase().includes(q),
    );
  }, [rows, highlightQuery]);

  const improved = visibleRows
    .filter((r) => r.delta !== null && r.delta > 0)
    .sort((a, b) => b.delta! - a.delta!)
    .slice(0, 5);
  const declined = visibleRows
    .filter((r) => r.delta !== null && r.delta < 0)
    .sort((a, b) => a.delta! - b.delta!)
    .slice(0, 5);
  const sameCount = visibleRows.filter((r) => r.delta === 0).length;
  const newCount = visibleRows.filter((r) => r.delta === null).length;
  // Rounded for the same reason as extraMetricTotals above — summing many
  // riders' values in floating point drifts off a clean whole number.
  const totalCurrent = Math.round(visibleRows.reduce((s, r) => s + r.current, 0));

  // Only waits on the CURRENT month — switching months very often needs a
  // fresh fetch for the comparison month alone (the current month's own
  // rows are frequently already cached), and blocking the whole panel on
  // that turns an instant month switch into a visible freeze. The
  // comparison-only parts below gate on isLoadingPrevious instead, so only
  // they show a brief loading state.
  const isLoadingDashboard = currentReportIds.length > 0 && currentRowsQuery.isLoading;
  const isLoadingPrevious = hasPrevious && previousRowsQuery.isLoading;

  // One row per rider per uploaded day, exactly as uploaded (every original
  // column, not just the picked metric) — currentRowsQuery.data is already
  // scoped to the "من/إلى" range above, and riderMetaById is already scoped
  // to whichever riders THIS account can see (a restricted staff account
  // only ever sees their own), so both constraints fall out for free.
  const handleExportExcel = async () => {
    const reportById = new Map(reports.map((r) => [r.id, r]));
    const columnOrder: string[] = [];
    const seenCols = new Set<string>();
    const exportRows: Record<string, unknown>[] = [];
    for (const rr of filteredCurrentRows) {
      const meta = riderMetaById.get(rr.rider_id);
      if (!meta) continue;
      const rep = reportById.get(rr.report_id);
      const data = (rr.data ?? {}) as Record<string, unknown>;
      const cols =
        Array.isArray(rr.columns) && rr.columns.length > 0
          ? (rr.columns as unknown[]).map(String)
          : Object.keys(data);
      for (const c of cols) {
        if (!seenCols.has(c)) {
          seenCols.add(c);
          columnOrder.push(c);
        }
      }
      const row: Record<string, unknown> = {
        [t("admin.riderNameLabel")]: meta.name ?? "",
        [t("admin.tableIqama")]: meta.idText ?? "",
        [t("admin.tableIdNumber")]: meta.idNumber ?? "",
        [t("admin.tableMonth")]: rep ? reportDateLabel(rep.day, rep.month, rep.year, lang) : "",
      };
      for (const c of cols) row[c] = data[c];
      exportRows.push(row);
    }
    if (exportRows.length === 0) {
      toast.error(t("admin.dashboardExportEmpty"));
      return;
    }
    const XLSX = await import("xlsx");
    const sheet = XLSX.utils.json_to_sheet(exportRows);
    const workbook = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(workbook, sheet, "Riders");
    const buffer = XLSX.write(workbook, { bookType: "xlsx", type: "array" });
    const blob = new Blob([buffer], {
      type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
    });
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.href = url;
    const fileSuffix = selectedReport ? `${selectedReport.year}-${selectedReport.month}` : "all";
    link.download = `riders-report-monthly-${fileSuffix}.xlsx`;
    document.body.appendChild(link);
    link.click();
    link.remove();
    URL.revokeObjectURL(url);
  };

  return (
    <div className="space-y-6">
      <div className="flex items-center gap-2 animate-in fade-in slide-in-from-bottom-2 duration-500">
        <h2 className="text-xl font-bold text-violet-700">{t("admin.monthlyOverviewHeading")}</h2>
      </div>

      <div className="grid gap-4 sm:grid-cols-3">
        <StatCard
          label={t("admin.statReportsCount")}
          value={reportsQuery.data?.length ?? 0}
          icon={FileSpreadsheet}
          delay={0}
        />
        <StatCard
          label={t("admin.statRegisteredRiders")}
          value={riderCountQuery.data ?? 0}
          icon={Users}
          delay={60}
        />
        <StatCard
          label={t("admin.statLastReport")}
          value={
            reportsQuery.data?.[0]
              ? reportDateLabel(
                  reportsQuery.data[0].day,
                  reportsQuery.data[0].month,
                  reportsQuery.data[0].year,
                  lang,
                )
              : "—"
          }
          icon={CheckCircle2}
          delay={120}
        />
      </div>

      <RiderSearchCard
        t={t}
        lang={lang}
        delay={180}
        company={companyLetterhead}
        canRotatePhotos={adminCheck.data?.ridersAccess === "full"}
        canEditReports={adminCheck.data?.reportsAccess === "full"}
        onFound={(riderQuery) => setHighlightQuery(riderQuery ?? "")}
        pickMetricValue={pickMetricValue}
      />

      <Card
        className="animate-in fade-in slide-in-from-bottom-2 duration-500 fill-mode-[backwards]"
        style={{ animationDelay: "260ms" }}
      >
        <CardHeader className="flex flex-col gap-3">
          <div className="flex flex-col gap-3">
            <div>
              <CardTitle className="flex items-center gap-2">
                {t("admin.dashboardTitle")}
                <Badge className="bg-violet-100 text-violet-700 hover:bg-violet-100">
                  {t("admin.monthlyOverviewBadge")}
                </Badge>
              </CardTitle>
              <CardDescription>{t("admin.dashboardDesc")}</CardDescription>
            </div>
            {reports.length > 0 && (
              <div className="flex flex-wrap items-end gap-2">
                <div className="space-y-1">
                  <Label className="text-xs text-muted-foreground">{t("admin.monthLabel")}</Label>
                  <Select value={selectedReportId ?? undefined} onValueChange={setSelectedReportId}>
                    <SelectTrigger className="w-44">
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      {reports.map((r) => (
                        <SelectItem key={r.id} value={r.id}>
                          {monthLabel(r.month, r.year, lang)}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                </div>
                {areas.length > 0 && (
                  <AreaFilterPicker
                    areas={areas}
                    selected={areaFilter}
                    onChange={setAreaFilter}
                    t={t}
                  />
                )}
                {rows.length > 0 && (
                  <Button
                    type="button"
                    size="sm"
                    onClick={handleExportExcel}
                    className="bg-emerald-600 text-white hover:bg-emerald-700"
                  >
                    <FileSpreadsheet className="ms-1.5 h-3.5 w-3.5" />
                    {t("admin.dashboardExportExcelButton")}
                  </Button>
                )}
              </div>
            )}
          </div>
          {availableColumns.length > 0 && canPickMetricColumn && (
            <div className="space-y-1">
              <Label className="text-xs text-muted-foreground">
                {t("admin.dashboardMetricColumnLabel")}
              </Label>
              <div className="flex items-center gap-2">
                <MetricColumnPicker
                  columns={availableColumns}
                  selected={metricColumns}
                  onChange={setMetricColumns}
                  t={t}
                />
                {metricColumns.size > 0 && (
                  <Button
                    type="button"
                    size="sm"
                    variant="ghost"
                    onClick={() => setMetricColumns(new Set())}
                  >
                    <X className="ms-1.5 h-3.5 w-3.5" />
                    {t("admin.dashboardMetricColumnClear")}
                  </Button>
                )}
              </div>
            </div>
          )}
        </CardHeader>
        <CardContent>
          {reports.length === 0 ? (
            <p className="py-8 text-center text-sm text-muted-foreground">
              {t("admin.dashboardNoReports")}
            </p>
          ) : isLoadingDashboard ? (
            <div className="flex justify-center py-8">
              <div className="h-6 w-6 animate-spin rounded-full border-2 border-muted-foreground/30 border-t-primary" />
            </div>
          ) : rows.length === 0 ? (
            <p className="py-8 text-center text-sm text-muted-foreground">
              {t("admin.dashboardNoMetric")}
            </p>
          ) : (
            <div className="space-y-4">
              <p className="text-xs text-muted-foreground">
                {t("admin.dashboardMetricCaption")}{" "}
                <span className="font-medium">{metricLabel}</span>
                {hasPrevious ? (
                  <>
                    {" — "}
                    {t("admin.dashboardComparedTo")}{" "}
                    <span className="font-medium">{previousRangeLabel}</span>
                  </>
                ) : (
                  <> — {t("admin.dashboardNoPrevious")}</>
                )}
              </p>

              <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-5">
                <MiniStat label={t("admin.dashboardRidersCountLabel")} value={visibleRows.length} />
                <MiniStat
                  label={metricLabel ?? t("admin.dashboardMetricValue")}
                  value={totalCurrent}
                />
                {hasPrevious && (
                  <>
                    <MiniStat
                      label={t("admin.dashboardImproved")}
                      value={isLoadingPrevious ? "…" : improved.length}
                      tone="up"
                    />
                    <MiniStat
                      label={t("admin.dashboardDeclined")}
                      value={isLoadingPrevious ? "…" : declined.length}
                      tone="down"
                    />
                    <MiniStat
                      label={t("admin.dashboardSameCount")}
                      value={isLoadingPrevious ? "…" : sameCount}
                    />
                    <MiniStat
                      label={t("admin.dashboardNewCount")}
                      value={isLoadingPrevious ? "…" : newCount}
                    />
                  </>
                )}
                {extraMetricTotals.map((m) => (
                  <MiniStat key={m.column} label={m.column} value={m.display} />
                ))}
              </div>

              {hasPrevious &&
                (isLoadingPrevious ? (
                  <div className="flex justify-center py-4">
                    <div className="h-5 w-5 animate-spin rounded-full border-2 border-muted-foreground/30 border-t-primary" />
                  </div>
                ) : (
                  <>
                    <div className="grid gap-3 sm:grid-cols-2">
                      <div className="rounded-lg border p-3">
                        <div className="mb-2 text-sm font-medium">
                          {t("admin.dashboardStatusChartTitle")}
                        </div>
                        <StatusSummaryChart
                          improvedCount={improved.length}
                          declinedCount={declined.length}
                          sameCount={sameCount}
                          newCount={newCount}
                          t={t}
                        />
                      </div>
                      <div className="rounded-lg border p-3">
                        <div className="mb-2 text-sm font-medium">
                          {t("admin.dashboardStatusDonutTitle")}
                        </div>
                        <StatusDonutChart
                          improvedCount={improved.length}
                          declinedCount={declined.length}
                          sameCount={sameCount}
                          newCount={newCount}
                          t={t}
                        />
                      </div>
                    </div>
                    <div className="grid gap-3 sm:grid-cols-2">
                      <PerformanceList
                        title={t("admin.dashboardImproved")}
                        icon={TrendingUp}
                        tone="up"
                        rows={improved}
                        emptyLabel={t("admin.dashboardNoImproved")}
                      />
                      <PerformanceList
                        title={t("admin.dashboardDeclined")}
                        icon={TrendingDown}
                        tone="down"
                        rows={declined}
                        emptyLabel={t("admin.dashboardNoDeclined")}
                      />
                    </div>
                  </>
                ))}

              <div className="grid gap-3 sm:grid-cols-2">
                <BreakdownDonutChart
                  rows={filteredCurrentRows}
                  availableColumns={availableColumns}
                  riderMetaById={riderMetaById}
                  highlightQuery={highlightQuery}
                  canPickColumn={canPickMetricColumn}
                  defaultColumn={
                    primaryMetricColumn !== "auto"
                      ? primaryMetricColumn
                      : (availableColumns[0] ?? null)
                  }
                  initialColumn={
                    adminCheck.data && monthlyPeriodKey
                      ? (adminCheck.data.dashboardFilters.monthly[monthlyPeriodKey]?.donutColumn ??
                        null)
                      : undefined
                  }
                  onColumnPersist={(column) => persistDashboardFilters({ donutColumn: column })}
                  t={t}
                />
                <BreakdownBarChart
                  rows={filteredCurrentRows}
                  availableColumns={availableColumns}
                  riderMetaById={riderMetaById}
                  highlightQuery={highlightQuery}
                  canPickColumn={canPickMetricColumn}
                  defaultColumn={
                    primaryMetricColumn !== "auto"
                      ? primaryMetricColumn
                      : (availableColumns[0] ?? null)
                  }
                  initialColumn={
                    adminCheck.data && monthlyPeriodKey
                      ? (adminCheck.data.dashboardFilters.monthly[monthlyPeriodKey]?.barColumn ??
                        null)
                      : undefined
                  }
                  onColumnPersist={(column) => persistDashboardFilters({ barColumn: column })}
                  t={t}
                />
              </div>

              <div className="rounded-lg border p-3">
                <div className="mb-2 flex items-center gap-2 text-sm font-medium">
                  <Users className="h-4 w-4 text-primary" />
                  {t("admin.dashboardAllRidersTitle")}
                </div>
                <RidersPerformanceTable
                  rows={rows}
                  metricLabel={metricLabel}
                  showChange={hasPrevious}
                  query={highlightQuery}
                  onQueryChange={setHighlightQuery}
                  t={t}
                />
              </div>
            </div>
          )}
        </CardContent>
      </Card>
    </div>
  );
}
