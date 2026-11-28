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
  Line,
  LineChart,
  Pie,
  PieChart,
  XAxis,
  YAxis,
} from "recharts";
import {
  AlertTriangle,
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
import { reportDateLabel } from "@/lib/month-label";
import { displayablePhotoUrl } from "@/lib/photo-url";
import { HIGHLIGHT_KEYS, isNumericLike, metricNumber, pickMetric } from "@/lib/rider-metrics";
import { DateInputDMY } from "@/components/date-input-dmy";
import { AreaFilterPicker } from "@/components/area-filter-picker";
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

export const Route = createFileRoute("/_authenticated/admin/")({
  component: AdminOverview,
});

// Which columns drive the metric comparison and each breakdown chart is a
// company-wide setting, shared by every user on every device — saved to
// companies.dashboard_filters (scope "daily") via updateDashboardFilters,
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
        <div className="flex h-10 w-10 items-center justify-center rounded-lg bg-primary/10 text-primary transition-transform duration-300 hover:scale-110">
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

// Status colors match what PerformanceList already uses for the same
// categories (emerald for improved, destructive for declined), so the chart
// reads as one system with the lists right below it rather than introducing
// a new palette. "new" uses a chart palette color instead of --primary,
// since --primary renders as near-black in this theme.
const STATUS_CHART_COLORS: Record<string, string> = {
  improved: "#059669",
  declined: "var(--destructive)",
  same: "var(--muted-foreground)",
  new: "var(--chart-1)",
};

// The app's qualitative chart palette (5 distinct, non-black colors) — used
// to give each top performer's bar its own color instead of a single flat
// (near-black) --primary fill.
const CHART_PALETTE = [
  "var(--chart-1)",
  "var(--chart-2)",
  "var(--chart-3)",
  "var(--chart-4)",
  "var(--chart-5)",
];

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

// The chosen metric's total across every rider, one point per day in the
// selected range — a full-width strip under the breakdown panels, reading
// left-to-right as oldest -> newest like the other trend chart on this page.
// Clicking (or tapping) a day narrows the whole dashboard's date range down
// to that single day — the dot for the day currently narrowed to is drawn
// larger so it stays visible as a form of feedback, not just a tooltip.
function DailyTrendChart({
  data,
  metricLabel,
  selectedMs,
  canReset,
  onSelectDay,
  t,
}: {
  data: { ms: number; label: string; value: number }[];
  metricLabel: string | null;
  selectedMs: number | null;
  // Whether a second click actually has somewhere to go back to — distinct
  // from selectedMs (purely "is a single day narrowed, for the dot") since
  // a manually-typed same from/to date narrows the range with no prior
  // range saved to restore, where the hint below would otherwise lie.
  canReset: boolean;
  onSelectDay: (ms: number) => void;
  t: (key: TranslationKey) => string;
}) {
  const config: ChartConfig = { value: { label: metricLabel ?? "" } };

  // Keeps its own card mounted at all times (title + fixed-height frame),
  // even with 0 or 1 points — a search that narrows the range down no
  // longer makes this whole panel vanish and reappear as you type. A lone
  // point is still rendered (not treated as "no results") — narrowing the
  // range to a single day by clicking one is exactly how it gets here.
  return (
    <div className="rounded-lg border p-3">
      <div className="mb-2 flex items-center justify-between gap-2">
        <div className="text-sm font-medium">{t("admin.dashboardDailyTrendTitle")}</div>
        {canReset && (
          <span className="text-xs text-muted-foreground">
            {t("admin.dashboardDailyTrendResetHint")}
          </span>
        )}
      </div>
      {data.length === 0 ? (
        <div className="flex h-48 items-center justify-center">
          <span className="text-xs text-muted-foreground">{t("documents.searchNoResults")}</span>
        </div>
      ) : (
        <ChartContainer config={config} className="aspect-auto h-48 w-full cursor-pointer">
          <LineChart
            data={data}
            margin={{ top: 20, right: 8, left: 8, bottom: 0 }}
            onClick={(state) => {
              // activePayload snaps to the nearest point along the x-axis,
              // so this fires on a click anywhere in the plot area — a much
              // more forgiving target than the 3px dot itself.
              const point = state?.activePayload?.[0]?.payload as { ms: number } | undefined;
              if (point) onSelectDay(point.ms);
            }}
          >
            <CartesianGrid vertical={false} strokeDasharray="3 3" />
            <XAxis dataKey="label" tickLine={false} axisLine={false} fontSize={11} />
            <YAxis hide />
            <ChartTooltip content={<ChartTooltipContent />} />
            <Line
              type="monotone"
              dataKey="value"
              stroke={CHART_PALETTE[0]}
              strokeWidth={2}
              dot={(props: { cx: number; cy: number; payload: { ms: number } }) => {
                const isSelected = selectedMs !== null && props.payload.ms === selectedMs;
                return (
                  <circle
                    key={props.payload.ms}
                    cx={props.cx}
                    cy={props.cy}
                    r={isSelected ? 6 : 3}
                    fill={CHART_PALETTE[0]}
                    stroke="var(--background)"
                    strokeWidth={isSelected ? 2 : 0}
                  />
                );
              }}
            >
              <LabelList dataKey="value" position="top" fontSize={11} className="fill-foreground" />
            </Line>
          </LineChart>
        </ChartContainer>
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

// One day's rider photo (uploaded with that day's report) — a small
// thumbnail in the history table that opens full-size on click.
function DailyPhotoThumb({
  url,
  title,
  t,
}: {
  url: string;
  title: string;
  t: (key: TranslationKey) => string;
}) {
  const [open, setOpen] = useState(false);
  const [broken, setBroken] = useState(false);
  const src = displayablePhotoUrl(url);
  return (
    <>
      <button
        type="button"
        onClick={() => setOpen(true)}
        title={t("admin.dailyPhotoColumn")}
        className="block h-10 w-10 shrink-0 overflow-hidden rounded-md border bg-muted transition-opacity hover:opacity-80"
      >
        {broken ? (
          <span className="flex h-full w-full items-center justify-center text-[10px] text-muted-foreground">
            ?
          </span>
        ) : (
          <img
            src={src}
            alt={title}
            loading="lazy"
            referrerPolicy="no-referrer"
            onError={() => setBroken(true)}
            className="h-full w-full object-cover"
          />
        )}
      </button>
      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent className="max-w-2xl">
          <DialogHeader>
            <DialogTitle>{title}</DialogTitle>
          </DialogHeader>
          <img
            src={src}
            alt={title}
            referrerPolicy="no-referrer"
            className="max-h-[75vh] w-full rounded-md object-contain"
          />
          <a
            href={url}
            target="_blank"
            rel="noopener noreferrer"
            className="text-xs text-primary underline"
          >
            {t("admin.dailyPhotoOpenOriginal")}
          </a>
        </DialogContent>
      </Dialog>
    </>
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
  fromMs,
  toMs,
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
  // The page's own date-range filter — the table below only ever SHOWS
  // reports inside it, same as the rest of the dashboard, even though the
  // full (unfiltered) history is still what the change/delta column
  // compares against, so a report right at the edge of the range still
  // gets a correct delta instead of losing its "previous day" reference.
  fromMs: number | null;
  toMs: number | null;
}) {
  const queryClient = useQueryClient();
  const [searchInput, setSearchInput] = useState("");
  const [searching, setSearching] = useState(false);
  const [notFound, setNotFound] = useState(false);
  const [foundRider, setFoundRider] = useState<FoundRider | null>(null);

  const historyQueryKey = ["rider-history", foundRider?.id];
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
          // Day reports only — this card's history is scoped to the daily
          // dashboard it lives on; the monthly dashboard has its own
          // RiderSearchCard scoped the other way.
          if (!rep || rep.day == null) return null;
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

  // Each day's photo (if one was uploaded with that day's report), keyed by
  // the Gregorian ISO day it belongs to.
  const photosQuery = useQuery({
    queryKey: ["rider-daily-photos", foundRider?.id],
    enabled: !!foundRider,
    queryFn: async (): Promise<Record<string, string>> => {
      const { data, error } = await supabase
        .from("rider_daily_photos")
        .select("photo_date, photo_url")
        .eq("rider_id", foundRider!.id);
      if (error) throw error;
      const out: Record<string, string> = {};
      for (const p of data ?? []) out[p.photo_date] = p.photo_url;
      return out;
    },
  });
  const photoFor = (entry: RiderHistoryEntry): string | null => {
    if (!entry.day) return null;
    const key = `${entry.year}-${String(entry.month).padStart(2, "0")}-${String(entry.day).padStart(2, "0")}`;
    return photosQuery.data?.[key] ?? null;
  };
  const hasAnyPhoto = Object.keys(photosQuery.data ?? {}).length > 0;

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

  const visibleHistory = useMemo(() => {
    if (fromMs == null || toMs == null) return historyWithTrend;
    return historyWithTrend.filter(({ entry }) => {
      const ms = Date.UTC(entry.year, entry.month - 1, entry.day ?? 1);
      return ms >= fromMs && ms <= toMs;
    });
  }, [historyWithTrend, fromMs, toMs]);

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
                <div className="flex h-14 w-14 shrink-0 items-center justify-center rounded-full bg-primary/10 text-primary">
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
                <div className="mt-1 text-xs text-primary">
                  {t("admin.dashboardSearchLinkedNote")}
                </div>
              </div>
            </div>

            {historyQuery.isLoading ? (
              <div className="flex justify-center py-6">
                <div className="h-6 w-6 animate-spin rounded-full border-2 border-muted-foreground/30 border-t-primary" />
              </div>
            ) : visibleHistory.length === 0 ? (
              <p className="py-6 text-center text-sm text-muted-foreground">
                {t("admin.dashboardSearchNoReports")}
              </p>
            ) : (
              <div className="overflow-hidden rounded-lg border">
                <Table>
                  <TableHeader>
                    <TableRow>
                      <TableHead>{t("admin.tableMonth")}</TableHead>
                      {hasAnyPhoto && <TableHead>{t("admin.dailyPhotoColumn")}</TableHead>}
                      <TableHead>{t("admin.dashboardMetricValue")}</TableHead>
                      <TableHead>{t("admin.dashboardChangeColumn")}</TableHead>
                      <TableHead className="text-end">{t("admin.tableActions")}</TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {visibleHistory.map(({ entry, metricLabel, current, delta }) => (
                      <TableRow key={entry.reportId}>
                        <TableCell className="font-medium">
                          {reportDateLabel(entry.day, entry.month, entry.year, lang)}
                        </TableCell>
                        {hasAnyPhoto && (
                          <TableCell className="py-1">
                            {(() => {
                              const url = photoFor(entry);
                              return url ? (
                                <DailyPhotoThumb
                                  url={url}
                                  title={`${foundRider?.riderName ?? ""} — ${reportDateLabel(entry.day, entry.month, entry.year, lang)}`}
                                  t={t}
                                />
                              ) : (
                                <span className="text-muted-foreground">—</span>
                              );
                            })()}
                          </TableCell>
                        )}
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

function AdminOverview() {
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

  // Same query key/shape as the reports page — sharing the cache means
  // switching tabs doesn't re-fetch, and the table is small enough that a
  // full select here is cheap. Only DAY reports — a plain monthly report
  // (day IS NULL) belongs to the separate monthly overview page instead.
  const reportsQuery = useQuery({
    queryKey: ["admin-reports"],
    queryFn: () =>
      // No cap here relied purely on PostgREST's own default row limit —
      // fine for a new company, silently incomplete once a few years of
      // daily uploads cross it. `id` is just a stable pagination tiebreaker
      // on top of the real sort (year/month/day are already unique per
      // company here, so it never actually changes the order shown).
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

  // Which operating card(s) each rider is on, and who else shares each one —
  // drives the working-hours alert below. The shared 24 hours split across
  // however many of those riders actually worked THAT day (not the card's
  // full roster) — a 3-rider card where only 2 showed up that day still
  // splits 12/12, not 8/8. Both card slots (operating_card and
  // operating_card_extra) are tracked — they're independent (the same raw
  // card number can mean two different cards across the two slots, same as
  // everywhere else this app handles cards — see OPERATING_CARD_TYPES), and
  // a rider can be on one of each at once, so a rider maps to a LIST of
  // cards here, not just one.
  const cardGroupsQuery = useQuery({
    queryKey: ["company-operating-card-members"],
    queryFn: () =>
      fetchAllRows<{
        rider_id: string;
        doc_type: string;
        card_number: string | null;
        plate_number: string | null;
      }>(({ from, to }) =>
        supabase
          .from("rider_documents")
          .select("rider_id, doc_type, card_number, plate_number")
          .in("doc_type", ["operating_card", "operating_card_extra"])
          .not("card_number", "is", null)
          .order("id", { ascending: true })
          .range(from, to),
      ),
  });

  const cardByRider = useMemo(() => {
    interface CardGroup {
      cardKey: string;
      cardNumber: string;
      plateNumber: string | null;
      members: Set<string>;
    }
    const groupsByKey = new Map<string, CardGroup>();
    for (const row of cardGroupsQuery.data ?? []) {
      const cardKey = `${row.doc_type}:${row.card_number}`;
      let group = groupsByKey.get(cardKey);
      if (!group) {
        group = { cardKey, cardNumber: row.card_number!, plateNumber: null, members: new Set() };
        groupsByKey.set(cardKey, group);
      }
      group.members.add(row.rider_id);
      if (row.plate_number) group.plateNumber = row.plate_number;
    }
    const map = new Map<string, CardGroup[]>();
    for (const row of cardGroupsQuery.data ?? []) {
      const cardKey = `${row.doc_type}:${row.card_number}`;
      const group = groupsByKey.get(cardKey)!;
      const list = map.get(row.rider_id);
      if (list) list.push(group);
      else map.set(row.rider_id, [group]);
    }
    return map;
  }, [cardGroupsQuery.data]);

  const reports = useMemo(() => reportsQuery.data ?? [], [reportsQuery.data]);

  // The dashboard compares a chosen date range against the equal-length
  // period right before it — a plain calendar month is just the common
  // case (from day 1 to the month's last day), not a special code path.
  // Defaults to the latest month that actually has a report, so the
  // dashboard looks the same as before (a whole month) until the admin
  // narrows it down.
  const latestReport = reports[0] ?? null;
  const defaultRange = useMemo(() => {
    if (!latestReport) return null;
    const lastDay = new Date(Date.UTC(latestReport.year, latestReport.month, 0)).getUTCDate();
    const pad = (n: number) => String(n).padStart(2, "0");
    return {
      from: `${latestReport.year}-${pad(latestReport.month)}-01`,
      to: `${latestReport.year}-${pad(latestReport.month)}-${pad(lastDay)}`,
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [latestReport?.year, latestReport?.month]);

  const [rangeFrom, setRangeFrom] = useState("");
  const [rangeTo, setRangeTo] = useState("");
  // Only seeds the fields once, the first time a default becomes available
  // — never overwrites a range the admin already picked.
  useEffect(() => {
    if (!rangeFrom && !rangeTo && defaultRange) {
      setRangeFrom(defaultRange.from);
      setRangeTo(defaultRange.to);
    }
  }, [defaultRange, rangeFrom, rangeTo]);

  const DAY_MS = 86_400_000;
  const parseIsoDate = (s: string) => {
    const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(s);
    if (!m) return null;
    return { y: Number(m[1]), m: Number(m[2]), d: Number(m[3]) };
  };
  const fromParsed = parseIsoDate(rangeFrom);
  const toParsed = parseIsoDate(rangeTo);
  const fromMs = fromParsed ? Date.UTC(fromParsed.y, fromParsed.m - 1, fromParsed.d) : null;
  const toMs = toParsed ? Date.UTC(toParsed.y, toParsed.m - 1, toParsed.d) : null;
  const isoFromMs = (ms: number) => {
    const d = new Date(ms);
    const y = d.getUTCFullYear();
    const m = String(d.getUTCMonth() + 1).padStart(2, "0");
    const day = String(d.getUTCDate()).padStart(2, "0");
    return `${y}-${m}-${day}`;
  };
  // Lets a day clicked on the daily-trend chart below narrow the whole
  // dashboard down to it, with a one-step way back to whatever range was
  // picked just before — cleared the moment the admin edits either date
  // field by hand, so a stale "back" button never lingers.
  const [prevRange, setPrevRange] = useState<{ from: string; to: string } | null>(null);
  const handleRangeFromChange = (v: string) => {
    setRangeFrom(v);
    setPrevRange(null);
  };
  const handleRangeToChange = (v: string) => {
    setRangeTo(v);
    setPrevRange(null);
  };
  const selectedDayMs = fromMs !== null && toMs !== null && fromMs === toMs ? fromMs : null;
  // Once narrowed to a single day, the chart only ever has that one point
  // left to click — so a second click anywhere in it (there's nowhere else
  // to click) is read as "undo", restoring the range from just before the
  // first click instead of re-narrowing to the same day again.
  const handleSelectDay = (ms: number) => {
    if (selectedDayMs !== null) {
      if (prevRange) {
        setRangeFrom(prevRange.from);
        setRangeTo(prevRange.to);
        setPrevRange(null);
      }
      return;
    }
    const iso = isoFromMs(ms);
    setPrevRange({ from: rangeFrom, to: rangeTo });
    setRangeFrom(iso);
    setRangeTo(iso);
  };
  // Which month the column filters below belong to — a company's columns
  // can differ month to month, so the picks made while looking at one
  // month must never leak into (or get silently replaced while looking
  // at) another.
  const dailyPeriodKey = fromParsed ? `${fromParsed.y}-${fromParsed.m}` : null;
  const rangeValid = fromMs !== null && toMs !== null && fromMs <= toMs;
  const rangeDays = rangeValid ? Math.round((toMs! - fromMs!) / DAY_MS) + 1 : 0;
  // A whole calendar month (day 1 to that month's last day) compares against
  // the previous CALENDAR month, not a generic "same number of days back" —
  // months have different lengths, so counting backward by day count alone
  // would drift off the actual previous month's boundaries (e.g. 31 days
  // back from the end of October lands in August, not September). Any
  // other, genuinely custom range (not aligned to a full month) still
  // compares against the equal-length window immediately before it.
  const isFullMonthRange =
    rangeValid &&
    fromParsed!.d === 1 &&
    toParsed!.y === fromParsed!.y &&
    toParsed!.m === fromParsed!.m &&
    toParsed!.d === new Date(Date.UTC(fromParsed!.y, fromParsed!.m, 0)).getUTCDate();
  let prevFromMs: number | null = null;
  let prevToMs: number | null = null;
  if (isFullMonthRange) {
    const prevMonthDate = new Date(Date.UTC(fromParsed!.y, fromParsed!.m - 2, 1));
    const py = prevMonthDate.getUTCFullYear();
    const pm = prevMonthDate.getUTCMonth() + 1;
    prevFromMs = Date.UTC(py, pm - 1, 1);
    prevToMs = Date.UTC(py, pm, 0);
  } else if (rangeValid) {
    prevToMs = fromMs! - DAY_MS;
    prevFromMs = prevToMs - (rangeDays - 1) * DAY_MS;
  }

  // A report row with no day (uploaded before daily reports existed) stands
  // for its ENTIRE month, so it's "in range" whenever the range touches that
  // month at all — everything else compares the exact calendar day.
  function reportInWindow(
    r: { year: number; month: number; day: number | null },
    winFromMs: number,
    winToMs: number,
  ): boolean {
    if (r.day != null) {
      const ms = Date.UTC(r.year, r.month - 1, r.day);
      return ms >= winFromMs && ms <= winToMs;
    }
    const monthStartMs = Date.UTC(r.year, r.month - 1, 1);
    const monthEndMs = Date.UTC(r.year, r.month, 0);
    return monthStartMs <= winToMs && monthEndMs >= winFromMs;
  }

  const currentReportIds = useMemo(() => {
    if (!rangeValid) return [];
    return reports.filter((r) => reportInWindow(r, fromMs!, toMs!)).map((r) => r.id);
  }, [reports, rangeValid, fromMs, toMs]);

  const previousReportIds = useMemo(() => {
    if (!rangeValid || prevFromMs === null || prevToMs === null) return [];
    return reports.filter((r) => reportInWindow(r, prevFromMs, prevToMs)).map((r) => r.id);
  }, [reports, rangeValid, prevFromMs, prevToMs]);

  const hasPrevious = previousReportIds.length > 0;

  const previousRangeLabel = useMemo(() => {
    if (!hasPrevious || prevFromMs === null || prevToMs === null) return null;
    const from = new Date(prevFromMs);
    const to = new Date(prevToMs);
    const fromLabel = reportDateLabel(
      from.getUTCDate(),
      from.getUTCMonth() + 1,
      from.getUTCFullYear(),
      lang,
    );
    if (prevFromMs === prevToMs) return fromLabel;
    const toLabel = reportDateLabel(
      to.getUTCDate(),
      to.getUTCMonth() + 1,
      to.getUTCFullYear(),
      lang,
    );
    return `${fromLabel} — ${toLabel}`;
  }, [hasPrevious, prevFromMs, prevToMs, lang]);

  // See use-rider-reports-rows.ts for why this is cached per report_id
  // instead of per date-range (shared with the monthly overview page, which
  // has the exact same caching concern over a different kind of selection).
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

  // Narrows the whole dashboard (KPIs, charts, trend, hours alert, table,
  // Excel export) down to one or more areas — an empty selection means "no
  // filter" (every area), same convention as every other area picker in
  // this app. Applied once here, by pre-filtering the raw report rows
  // before anything else reads them, so every downstream computation
  // respects it automatically instead of needing its own area check.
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
      hoursColumn?: string | null;
    }) => {
      if (!canPickMetricColumn || !dailyPeriodKey) return;
      updateDashboardFiltersFn({
        data: { scope: "daily", periodKey: dailyPeriodKey, filters },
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
              prev.dashboardFilters.daily[dailyPeriodKey] ?? EMPTY_DASHBOARD_FILTERS_PERIOD;
            return {
              ...prev,
              dashboardFilters: {
                ...prev.dashboardFilters,
                daily: {
                  ...prev.dashboardFilters.daily,
                  [dailyPeriodKey]: { ...prevPeriod, ...filters },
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
    [canPickMetricColumn, dailyPeriodKey, updateDashboardFiltersFn, queryClient, t],
  );

  // Lets the admin pin the comparison to one or more specific columns
  // instead of the auto-detected "total" heuristic — populated from
  // whatever columns this period's rows actually carry. The FIRST selected
  // column (if any) drives the whole comparison (delta/improved/declined/
  // chart/table/trend), same as a single pick always did; any additional
  // ones picked alongside it just get their own summary tile below. Shared
  // company-wide (see persistDashboardFilters above), not per-browser —
  // and saved per selected month (see dailyPeriodKey above), so switching
  // months re-syncs to THAT month's own picks instead of keeping
  // whatever was on screen before.
  const [metricColumns, setMetricColumnsState] = useState<Set<string>>(new Set());
  const [hoursColumnState, setHoursColumnState] = useState<string>("auto");
  const syncedPeriodRef = useRef<string | null>(null);
  useEffect(() => {
    if (!adminCheck.data || !dailyPeriodKey || syncedPeriodRef.current === dailyPeriodKey) return;
    syncedPeriodRef.current = dailyPeriodKey;
    const period =
      adminCheck.data.dashboardFilters.daily[dailyPeriodKey] ?? EMPTY_DASHBOARD_FILTERS_PERIOD;
    setMetricColumnsState(new Set(period.metricColumns));
    setHoursColumnState(period.hoursColumn ?? "auto");
  }, [adminCheck.data, dailyPeriodKey]);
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

  // Which column the working-hours alert below reads as "hours worked" —
  // independent of the primary metric column above, since a company's
  // performance metric (orders/deliveries) and its hours column are never
  // the same one. Shared company-wide and persisted/synced exactly like
  // metricColumns above (same dashboard_filters.daily[dailyPeriodKey]
  // object, same effect) — whoever opens the dashboard next, on any
  // device, sees the same pick for that month.
  const setHoursColumn = (next: string) => {
    setHoursColumnState(next);
    persistDashboardFilters({ hoursColumn: next === "auto" ? null : next });
  };
  const hoursColumn = hoursColumnState;
  const pickHoursMetric = useCallback(
    (row: Record<string, unknown>) => {
      if (hoursColumn === "auto") return pickMetric(row, HIGHLIGHT_KEYS.hours);
      return isNumericLike(row[hoursColumn])
        ? { label: hoursColumn, value: row[hoursColumn] }
        : null;
    },
    [hoursColumn],
  );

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

  // One point per day in the selected range — the sum of every rider's
  // value that day, not per-rider, so it reads as "how busy was this day"
  // rather than duplicating the per-rider breakdown above.
  const dailyTrend = useMemo(() => {
    const reportById = new Map(reports.map((r) => [r.id, r]));
    const q = highlightQuery.trim().toLowerCase();
    // Seeded with every report in the selected range up front (at 0) —
    // otherwise a day whose sheet simply doesn't carry the picked metric
    // column (a different header that day, say) never got a `sums` entry
    // at all and silently vanished from the chart instead of showing as a
    // real, if empty, day.
    const sums = new Map<string, number>(currentReportIds.map((id) => [id, 0]));
    for (const rr of filteredCurrentRows) {
      if (!riderMatchesQuery(riderMetaById.get(rr.rider_id), q)) continue;
      const m = pickMetricValue((rr.data ?? {}) as Record<string, unknown>);
      if (!m) continue;
      const n = metricNumber(m.value);
      if (n === null) continue;
      sums.set(rr.report_id, (sums.get(rr.report_id) ?? 0) + n);
    }
    return [...sums.entries()]
      .map(([reportId, value]) => {
        const rep = reportById.get(reportId);
        if (!rep) return null;
        const ms = rep.day
          ? Date.UTC(rep.year, rep.month - 1, rep.day)
          : Date.UTC(rep.year, rep.month - 1, 1);
        // Summing many rows' values in floating point can land on something
        // like 2362.4500000000003 — rounding here (not just at display time)
        // means the tooltip shows the same clean number as the point label.
        return {
          ms,
          label: reportDateLabel(rep.day, rep.month, rep.year, lang),
          value: Math.round(value),
        };
      })
      .filter((x): x is { ms: number; label: string; value: number } => x !== null)
      .sort((a, b) => a.ms - b.ms);
  }, [
    filteredCurrentRows,
    currentReportIds,
    reports,
    pickMetricValue,
    lang,
    highlightQuery,
    riderMetaById,
  ]);

  // Who actually has a row in each day's report — the working-hours alert
  // below splits a card's 24 hours only across members who showed up THAT
  // day, not the card's full roster (a 3-rider card where one of them
  // didn't work that day splits 12/12 between the other two, not 8/8).
  const presentRidersByReport = useMemo(() => {
    const map = new Map<string, Set<string>>();
    for (const rr of filteredCurrentRows) {
      let present = map.get(rr.report_id);
      if (!present) {
        present = new Set();
        map.set(rr.report_id, present);
      }
      present.add(rr.rider_id);
    }
    return map;
  }, [filteredCurrentRows]);

  // A shared operating card is only on the road 24 hours a day total, split
  // across however many of its riders actually worked that day — so a rider
  // who's alone on the card that day can log up to 24 hours, 12 if one
  // other card-mate also worked that day, 8 if all 3 did. One row per
  // (card, day) that has at least one rider over their share, listing every
  // card-mate who worked that day (not just the one who went over) so the
  // full picture is in one place instead of split across separate rows.
  // Card membership is read as it stands today — the report rows themselves
  // don't record which card a rider was on back when they were uploaded.
  const hoursViolationGroups = useMemo(() => {
    const reportById = new Map(reports.map((r) => [r.id, r]));
    const rowByReportRider = new Map<string, Record<string, unknown>>();
    for (const rr of filteredCurrentRows) {
      rowByReportRider.set(
        `${rr.report_id}:${rr.rider_id}`,
        (rr.data ?? {}) as Record<string, unknown>,
      );
    }

    interface GroupRider {
      id: string;
      name: string;
      iqamaNumber: string | null;
      idNumber: string | null;
      hours: number | null;
      exceeded: boolean;
    }
    const groups = new Map<
      string,
      {
        key: string;
        cardNumber: string;
        plateNumber: string | null;
        area: string | null;
        date: string;
        ms: number;
        maxAllowed: number;
        riders: GroupRider[];
      }
    >();

    for (const rr of filteredCurrentRows) {
      const cards = cardByRider.get(rr.rider_id);
      if (!cards) continue;
      for (const card of cards) {
        const groupKey = `${rr.report_id}:${card.cardKey}`;
        if (groups.has(groupKey)) continue;

        const present = presentRidersByReport.get(rr.report_id);
        const activeMembers = present
          ? [...card.members].filter((id) => present.has(id))
          : [rr.rider_id];
        const activeCount = activeMembers.length || 1;
        const maxAllowed = 24 / activeCount;

        const riders: GroupRider[] = activeMembers.map((id) => {
          const row = rowByReportRider.get(`${rr.report_id}:${id}`);
          const metric = row ? pickHoursMetric(row) : null;
          const hours = metric ? metricNumber(metric.value) : null;
          const meta = riderMetaById.get(id);
          return {
            id,
            name: meta?.name || "—",
            iqamaNumber: meta?.iqamaNumber ?? null,
            idNumber: meta?.idNumber ?? null,
            hours,
            exceeded: hours !== null && hours > maxAllowed,
          };
        });
        if (!riders.some((r) => r.exceeded)) continue;

        const rep = reportById.get(rr.report_id);
        groups.set(groupKey, {
          key: groupKey,
          cardNumber: card.cardNumber,
          plateNumber: card.plateNumber,
          // Every rider on a card shares the same area (enforced when the
          // card is assigned — see assertOperatingCardAssignment), so any
          // one member's area represents the whole card.
          area: riderMetaById.get(rr.rider_id)?.area ?? null,
          date: rep ? reportDateLabel(rep.day, rep.month, rep.year, lang) : "—",
          ms: rep
            ? rep.day
              ? Date.UTC(rep.year, rep.month - 1, rep.day)
              : Date.UTC(rep.year, rep.month - 1, 1)
            : 0,
          maxAllowed,
          riders,
        });
      }
    }
    return [...groups.values()].sort((a, b) => b.ms - a.ms);
  }, [
    filteredCurrentRows,
    cardByRider,
    presentRidersByReport,
    pickHoursMetric,
    reports,
    riderMetaById,
    lang,
  ]);

  const [hoursSearch, setHoursSearch] = useState("");
  const filteredHoursGroups = useMemo(() => {
    const q = hoursSearch.trim().toLowerCase();
    if (!q) return hoursViolationGroups;
    return hoursViolationGroups.filter(
      (g) =>
        g.cardNumber.toLowerCase().includes(q) ||
        (g.plateNumber ?? "").toLowerCase().includes(q) ||
        g.riders.some(
          (r) =>
            r.name.toLowerCase().includes(q) ||
            (r.iqamaNumber ?? "").toLowerCase().includes(q) ||
            (r.idNumber ?? "").toLowerCase().includes(q),
        ),
    );
  }, [hoursViolationGroups, hoursSearch]);

  // Only waits on the CURRENT period — narrowing to a single day (e.g. by
  // clicking a point on the daily trend chart) very often needs a fresh
  // fetch for the comparison day alone (the current day's own row is
  // usually already cached from the wider range just narrowed from), and
  // blocking the whole panel on that would turn an instant re-filter into a
  // visible freeze. The comparison-only parts below gate on
  // isLoadingPrevious instead, so only they show a brief loading state.
  const isLoadingDashboard = currentReportIds.length > 0 && currentRowsQuery.isLoading;
  const isLoadingPrevious = hasPrevious && previousRowsQuery.isLoading;

  // Separate from isLoadingDashboard above (which only waits on the rows
  // the metric/chart section needs) — while cardGroupsQuery is still in
  // flight, cardByRider is an empty map, so hoursViolationGroups would
  // otherwise compute as empty and flash a false "no violations" message
  // before correcting itself once the card data arrives.
  const isLoadingHoursViolations =
    currentReportIds.length > 0 && (currentRowsQuery.isLoading || cardGroupsQuery.isLoading);

  // Which column drives every metric on this page is a configuration choice,
  // not a view — gated the same way reports.tsx gates uploading/editing: a
  // 'view'-tier staff member can read the dashboard but not change what it
  // shows, while a real admin (adminCheck.data is null for one) always can.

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
    link.download = `riders-report-${rangeFrom || "all"}-${rangeTo || "all"}.xlsx`;
    document.body.appendChild(link);
    link.click();
    link.remove();
    URL.revokeObjectURL(url);
  };

  return (
    <div className="space-y-6">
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
        fromMs={fromMs}
        toMs={toMs}
      />

      <Card
        className="animate-in fade-in slide-in-from-bottom-2 duration-500 fill-mode-[backwards]"
        style={{ animationDelay: "260ms" }}
      >
        <CardHeader className="flex flex-col gap-3">
          <div className="flex flex-col gap-3">
            <div>
              <CardTitle>{t("admin.dashboardTitle")}</CardTitle>
              <CardDescription>{t("admin.dashboardDesc")}</CardDescription>
            </div>
            {reports.length > 0 && (
              <div className="flex flex-wrap items-end gap-2">
                <div className="flex flex-wrap items-end gap-2">
                  <div className="space-y-1">
                    <Label className="text-xs text-muted-foreground">
                      {t("admin.dashboardRangeFrom")}
                    </Label>
                    <DateInputDMY value={rangeFrom} onChange={handleRangeFromChange} />
                  </div>
                  <div className="space-y-1">
                    <Label className="text-xs text-muted-foreground">
                      {t("admin.dashboardRangeTo")}
                    </Label>
                    <DateInputDMY value={rangeTo} onChange={handleRangeToChange} />
                  </div>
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

              <DailyTrendChart
                data={dailyTrend}
                metricLabel={metricLabel}
                selectedMs={selectedDayMs}
                canReset={selectedDayMs !== null && prevRange !== null}
                onSelectDay={handleSelectDay}
                t={t}
              />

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
                    adminCheck.data && dailyPeriodKey
                      ? (adminCheck.data.dashboardFilters.daily[dailyPeriodKey]?.donutColumn ??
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
                    adminCheck.data && dailyPeriodKey
                      ? (adminCheck.data.dashboardFilters.daily[dailyPeriodKey]?.barColumn ?? null)
                      : undefined
                  }
                  onColumnPersist={(column) => persistDashboardFilters({ barColumn: column })}
                  t={t}
                />
              </div>
            </div>
          )}

          {reports.length > 0 && !isLoadingDashboard && (
            <div className="rounded-lg border p-3">
              <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-2 text-sm font-medium">
                  <AlertTriangle className="h-4 w-4 text-amber-600" />
                  {t("admin.hoursViolationsTitle")}
                </div>
                <div className="flex items-center gap-2">
                  <Label className="text-xs text-muted-foreground">
                    {t("admin.hoursViolationsColumnLabel")}
                  </Label>
                  <Select value={hoursColumn} onValueChange={setHoursColumn}>
                    <SelectTrigger className="h-8 w-44 text-xs">
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectItem value="auto">{t("admin.dashboardMetricColumnAuto")}</SelectItem>
                      {availableColumns.map((c) => (
                        <SelectItem key={c} value={c}>
                          {c}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                </div>
              </div>
              <p className="mb-2 text-xs text-muted-foreground">{t("admin.hoursViolationsDesc")}</p>
              <div className="relative mb-2 sm:w-80">
                <Search className="absolute start-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" />
                <Input
                  value={hoursSearch}
                  onChange={(e) => setHoursSearch(e.target.value)}
                  placeholder={t("admin.hoursViolationsSearchPlaceholder")}
                  className="ps-9"
                />
              </div>
              {isLoadingHoursViolations ? (
                <div className="flex justify-center py-6">
                  <div className="h-5 w-5 animate-spin rounded-full border-2 border-muted-foreground/30 border-t-primary" />
                </div>
              ) : filteredHoursGroups.length === 0 ? (
                <p className="py-6 text-center text-sm text-muted-foreground">
                  {hoursViolationGroups.length === 0
                    ? t("admin.hoursViolationsEmpty")
                    : t("expiryAlerts.empty")}
                </p>
              ) : (
                <div className="overflow-hidden rounded-lg border">
                  <div className="max-h-96 overflow-auto">
                    <Table wrapperClassName="overflow-visible">
                      <TableHeader className="sticky top-0 z-10 bg-muted [&_th]:h-9 [&_th]:text-xs">
                        <TableRow className="hover:bg-transparent">
                          <TableHead className="whitespace-nowrap">
                            {t("operatingCards.tableRiders")}
                          </TableHead>
                          <TableHead className="whitespace-nowrap">
                            {t("admin.tableIqama")}
                          </TableHead>
                          <TableHead className="whitespace-nowrap">
                            {t("admin.hoursViolationsHoursLabel")}
                          </TableHead>
                          <TableHead className="whitespace-nowrap">
                            {t("admin.riderAreaLabel")}
                          </TableHead>
                          <TableHead className="whitespace-nowrap">
                            {t("operatingCards.tableCardNumber")}
                          </TableHead>
                          <TableHead className="whitespace-nowrap">
                            {t("documents.plateNumberLabel")}
                          </TableHead>
                          <TableHead className="whitespace-nowrap">
                            {t("admin.tableMonth")}
                          </TableHead>
                          <TableHead className="whitespace-nowrap">
                            {t("admin.hoursViolationsMaxLabel")}
                          </TableHead>
                        </TableRow>
                      </TableHeader>
                      <TableBody>
                        {filteredHoursGroups.map((g) => (
                          <TableRow key={g.key}>
                            <TableCell className="text-sm font-medium">
                              <div className="space-y-0.5">
                                {g.riders.map((r) => (
                                  <div key={r.id} className="whitespace-nowrap">
                                    {r.name}
                                  </div>
                                ))}
                              </div>
                            </TableCell>
                            <TableCell
                              className="font-mono text-xs text-muted-foreground"
                              dir="ltr"
                            >
                              <div className="space-y-0.5">
                                {g.riders.map((r) => (
                                  <div key={r.id} className="whitespace-nowrap">
                                    {r.iqamaNumber || r.idNumber || "—"}
                                  </div>
                                ))}
                              </div>
                            </TableCell>
                            <TableCell className="text-sm">
                              <div className="space-y-0.5">
                                {g.riders.map((r) => (
                                  <div
                                    key={r.id}
                                    className={
                                      "whitespace-nowrap font-medium" +
                                      (r.exceeded ? " text-amber-700 dark:text-amber-500" : "")
                                    }
                                  >
                                    {r.hours === null ? "—" : Math.round(r.hours * 10) / 10}
                                  </div>
                                ))}
                              </div>
                            </TableCell>
                            <TableCell className="whitespace-nowrap text-sm text-muted-foreground">
                              {g.area || "—"}
                            </TableCell>
                            <TableCell
                              className="whitespace-nowrap font-mono text-xs text-muted-foreground"
                              dir="ltr"
                            >
                              {g.cardNumber}
                            </TableCell>
                            <TableCell
                              className="whitespace-nowrap font-mono text-xs text-muted-foreground"
                              dir="ltr"
                            >
                              {g.plateNumber || "—"}
                            </TableCell>
                            <TableCell className="whitespace-nowrap text-sm text-muted-foreground">
                              {g.date}
                            </TableCell>
                            <TableCell className="whitespace-nowrap text-sm text-muted-foreground">
                              {g.maxAllowed}
                            </TableCell>
                          </TableRow>
                        ))}
                      </TableBody>
                    </Table>
                  </div>
                </div>
              )}
            </div>
          )}
        </CardContent>
      </Card>
    </div>
  );
}
