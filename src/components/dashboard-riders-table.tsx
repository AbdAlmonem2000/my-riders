import { useEffect, useMemo, useState } from "react";
import { ChevronDown, FileSpreadsheet, Search, Users, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { isNumericLike, metricNumber } from "@/lib/rider-metrics";
import type { TranslationKey } from "@/lib/i18n";
import { ClearOneButton, ResultCount } from "@/components/clear-filters-button";
import { usePersistentState } from "@/lib/use-persistent-state";

type T = (key: TranslationKey) => string;

// Remembers which columns were UNticked (not which were ticked), per
// browser — so a column that only shows up in a later report starts out
// ticked instead of silently missing from the next download/table.
function useHiddenColumns(storageKey: string) {
  const [hidden, setHidden] = useState<Set<string>>(new Set());
  useEffect(() => {
    try {
      const raw = localStorage.getItem(storageKey);
      if (raw) setHidden(new Set(JSON.parse(raw) as string[]));
    } catch {
      // ignore a corrupt/unavailable entry — everything just shows
    }
  }, [storageKey]);
  const update = (next: Set<string>) => {
    setHidden(next);
    try {
      localStorage.setItem(storageKey, JSON.stringify([...next]));
    } catch {
      // storage full/blocked — the pick still applies for this visit
    }
  };
  return [hidden, update] as const;
}

function ColumnChecklist({
  columns,
  hidden,
  onChange,
  t,
}: {
  columns: string[];
  hidden: Set<string>;
  onChange: (next: Set<string>) => void;
  t: T;
}) {
  const [q, setQ] = useState("");
  const shown = q.trim()
    ? columns.filter((c) => c.toLowerCase().includes(q.trim().toLowerCase()))
    : columns;
  const toggle = (c: string) => {
    const next = new Set(hidden);
    if (next.has(c)) next.delete(c);
    else next.add(c);
    onChange(next);
  };
  return (
    <div className="space-y-2">
      <Input
        value={q}
        onChange={(e) => setQ(e.target.value)}
        placeholder={t("admin.columnsSearchPlaceholder")}
        className="h-8 text-xs"
      />
      <div className="flex gap-2">
        <Button
          type="button"
          size="sm"
          variant="outline"
          className="h-7 flex-1 text-xs"
          onClick={() => onChange(new Set())}
        >
          {t("admin.columnsSelectAll")}
        </Button>
        <Button
          type="button"
          size="sm"
          variant="outline"
          className="h-7 flex-1 text-xs"
          onClick={() => onChange(new Set(columns))}
        >
          {t("admin.columnsSelectNone")}
        </Button>
      </div>
      <div className="max-h-64 space-y-0.5 overflow-y-auto">
        {shown.map((c) => (
          <label
            key={c}
            className="flex cursor-pointer items-center gap-2 rounded-md px-2 py-1.5 text-sm hover:bg-accent"
          >
            <Checkbox checked={!hidden.has(c)} onCheckedChange={() => toggle(c)} />
            <span className="truncate">{c}</span>
          </label>
        ))}
      </div>
    </div>
  );
}

// The dashboard's Excel button: opens a checklist of every column the
// download would carry, and downloads only the ticked ones.
export function ExcelColumnsExportButton({
  columns,
  storageKey,
  onExport,
  t,
}: {
  columns: string[];
  storageKey: string;
  onExport: (selected: Set<string>) => void | Promise<void>;
  t: T;
}) {
  const [open, setOpen] = useState(false);
  const [hidden, setHidden] = useHiddenColumns(storageKey);
  const selected = columns.filter((c) => !hidden.has(c));
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <Button type="button" size="sm" className="bg-emerald-600 text-white hover:bg-emerald-700">
          <FileSpreadsheet className="ms-1.5 h-3.5 w-3.5" />
          {t("admin.dashboardExportExcelButton")}
          <ChevronDown className="h-3.5 w-3.5 opacity-70" />
        </Button>
      </PopoverTrigger>
      <PopoverContent className="w-72 p-3" align="start">
        <div className="mb-2 text-sm font-medium">{t("admin.exportColumnsTitle")}</div>
        <ColumnChecklist columns={columns} hidden={hidden} onChange={setHidden} t={t} />
        <Button
          type="button"
          size="sm"
          className="mt-3 w-full bg-emerald-600 text-white hover:bg-emerald-700"
          disabled={selected.length === 0}
          onClick={async () => {
            await onExport(new Set(selected));
            setOpen(false);
          }}
        >
          <FileSpreadsheet className="ms-1.5 h-3.5 w-3.5" />
          {t("admin.exportColumnsDownload").replace("{count}", String(selected.length))}
        </Button>
      </PopoverContent>
    </Popover>
  );
}

export interface DashboardRiderRow {
  riderId: string;
  riderName: string | null;
  idText: string | null;
  idNumber: string | null;
  iqamaNumber: string | null;
  current: number;
  delta: number | null;
}

// What a row click puts into the dashboard-wide rider filter — the Iqama (or
// ID) rather than the name, so it narrows to exactly this one rider instead
// of everyone whose name happens to contain it.
function riderSelectKey(r: {
  riderName: string | null;
  idNumber: string | null;
  iqamaNumber: string | null;
}): string {
  return r.iqamaNumber || r.idNumber || r.riderName || "";
}

function fmt(n: number): string {
  return String(Math.round(n * 100) / 100);
}

// The "all riders" table at the bottom of both dashboards (daily and
// monthly): every rider in the period, with whichever report columns the
// admin picks. Its own search box only narrows the table; clicking a rider
// filters the WHOLE dashboard to them, while the table itself keeps
// showing everyone (the picked rider is just highlighted), so picking
// another one is a single click.
// The columns picked for the riders table (null = never picked → the
// dashboard's comparison columns). Shared with the rider search card's
// details window and its PDF, which show only these columns too — every
// user of the same storageKey updates the moment the pick changes.
const PICKED_EVENT = "dashboard-table-columns-changed";

function readPicked(storageKey: string): string[] | null {
  if (typeof window === "undefined") return null;
  try {
    const raw = localStorage.getItem(storageKey);
    const v = raw ? (JSON.parse(raw) as unknown) : null;
    return Array.isArray(v) ? v.map(String) : null;
  } catch {
    return null;
  }
}

export function usePickedTableColumns(storageKey: string) {
  const [picked, setPicked] = useState<string[] | null>(() => readPicked(storageKey));
  useEffect(() => {
    setPicked(readPicked(storageKey));
    const onChange = (e: Event) => {
      if ((e as CustomEvent<string>).detail === storageKey) setPicked(readPicked(storageKey));
    };
    window.addEventListener(PICKED_EVENT, onChange);
    return () => window.removeEventListener(PICKED_EVENT, onChange);
  }, [storageKey]);
  const savePicked = (next: string[] | null) => {
    setPicked(next);
    try {
      if (next === null) localStorage.removeItem(storageKey);
      else localStorage.setItem(storageKey, JSON.stringify(next));
    } catch {
      // not remembered, still works for this visit
    }
    window.dispatchEvent(new CustomEvent(PICKED_EVENT, { detail: storageKey }));
  };
  return [picked, savePicked] as const;
}

export function DashboardRidersTable({
  rows,
  reportRows,
  availableColumns,
  defaultColumns,
  metricLabel,
  showChange,
  selectedKey,
  onSelect,
  storageKey,
  t,
}: {
  rows: DashboardRiderRow[];
  reportRows: { rider_id: string; data: unknown }[];
  availableColumns: string[];
  // Shown until the admin picks their own — the dashboard's comparison
  // column(s).
  defaultColumns: string[];
  metricLabel: string | null;
  showChange: boolean;
  selectedKey: string;
  onSelect: (key: string) => void;
  storageKey: string;
  t: T;
}) {
  const [search, setSearch] = usePersistentState(`ridersTable.search:${storageKey}`, "");
  const [pickOpen, setPickOpen] = useState(false);
  // null = never picked here yet → follow defaultColumns.
  const [picked, savePicked] = usePickedTableColumns(storageKey);

  const columns = useMemo(() => {
    const base = picked ?? defaultColumns;
    const avail = new Set(availableColumns);
    return base.filter((c) => avail.has(c));
  }, [picked, defaultColumns, availableColumns]);
  const hiddenForPicker = useMemo(
    () => new Set(availableColumns.filter((c) => !columns.includes(c))),
    [availableColumns, columns],
  );

  // Per rider, per picked column, across every row in the period: numbers
  // are summed, anything else lists its distinct values.
  const valuesByRider = useMemo(() => {
    const acc = new Map<string, Map<string, { sum: number; numeric: boolean; texts: string[] }>>();
    if (columns.length === 0) return new Map<string, Record<string, string>>();
    for (const rr of reportRows) {
      const data = (rr.data ?? {}) as Record<string, unknown>;
      let byCol = acc.get(rr.rider_id);
      if (!byCol) {
        byCol = new Map();
        acc.set(rr.rider_id, byCol);
      }
      for (const c of columns) {
        const raw = data[c];
        if (raw === undefined || raw === null || raw === "") continue;
        let cell = byCol.get(c);
        if (!cell) {
          cell = { sum: 0, numeric: true, texts: [] };
          byCol.set(c, cell);
        }
        if (isNumericLike(raw)) {
          const n = metricNumber(raw);
          if (n !== null) cell.sum += n;
        } else {
          cell.numeric = false;
        }
        const s = String(raw).trim();
        if (!cell.texts.includes(s)) cell.texts.push(s);
      }
    }
    const out = new Map<string, Record<string, string>>();
    for (const [riderId, byCol] of acc) {
      const rec: Record<string, string> = {};
      for (const [c, cell] of byCol) {
        rec[c] = cell.numeric
          ? fmt(cell.sum)
          : cell.texts.length > 3
            ? `${cell.texts.slice(0, 3).join("، ")}…`
            : cell.texts.join("، ");
      }
      out.set(riderId, rec);
    }
    return out;
  }, [reportRows, columns]);

  const sorted = useMemo(() => {
    const q = search.trim().toLowerCase();
    const list = q
      ? rows.filter(
          (r) =>
            (r.riderName ?? "").toLowerCase().includes(q) ||
            (r.idText ?? "").toLowerCase().includes(q) ||
            (r.idNumber ?? "").toLowerCase().includes(q) ||
            (r.iqamaNumber ?? "").toLowerCase().includes(q),
        )
      : rows;
    return [...list].sort((a, b) => b.current - a.current);
  }, [rows, search]);

  const selected = selectedKey.trim().toLowerCase();
  const selectedRow = selected
    ? rows.find((r) => riderSelectKey(r).toLowerCase() === selected)
    : undefined;
  const showMetricOnly = columns.length === 0;
  const colSpan = 3 + (showMetricOnly ? 1 : columns.length) + (showChange ? 1 : 0);

  return (
    <div className="rounded-lg border p-3">
      <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2 text-sm font-medium">
          <Users className="h-4 w-4 text-primary" />
          {t("admin.dashboardAllRidersTitle")}
          <span className="rounded-full bg-muted px-2 py-0.5 text-xs text-muted-foreground">
            {sorted.length}
          </span>
        </div>
        {availableColumns.length > 0 && (
          <Popover open={pickOpen} onOpenChange={setPickOpen}>
            <PopoverTrigger asChild>
              <Button type="button" size="sm" variant="outline" className="h-8 gap-1.5 text-xs">
                {t("admin.tableColumnsButton").replace("{count}", String(columns.length))}
                <ChevronDown className="h-3.5 w-3.5 opacity-60" />
              </Button>
            </PopoverTrigger>
            <PopoverContent className="w-72 p-3" align="end">
              <ColumnChecklist
                columns={availableColumns}
                hidden={hiddenForPicker}
                onChange={(hidden) => savePicked(availableColumns.filter((c) => !hidden.has(c)))}
                t={t}
              />
              {picked !== null && (
                <Button
                  type="button"
                  size="sm"
                  variant="ghost"
                  className="mt-2 h-7 w-full text-xs"
                  onClick={() => savePicked(null)}
                >
                  {t("admin.tableColumnsReset")}
                </Button>
              )}
            </PopoverContent>
          </Popover>
        )}
      </div>

      <div className="mb-2 flex flex-col gap-2 sm:flex-row sm:items-center">
        <div className="relative flex-1">
          <Search className="absolute start-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" />
          <Input
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder={t("admin.dashboardRiderSearchPlaceholder")}
            className="ps-9"
          />
        </div>
        <ClearOneButton show={search !== ""} onClear={() => setSearch("")} />
        <ResultCount shown={sorted.length} total={rows.length} />
        {selected && (
          <div className="flex items-center gap-1.5 rounded-md bg-primary/10 px-2.5 py-1.5 text-xs">
            <span className="text-muted-foreground">{t("admin.dashboardSelectedRider")}:</span>
            <span className="font-medium">{selectedRow?.riderName || selectedKey}</span>
            <button
              type="button"
              onClick={() => onSelect("")}
              className="text-muted-foreground hover:text-foreground"
              title={t("admin.dashboardMetricColumnClear")}
            >
              <X className="h-3.5 w-3.5" />
            </button>
          </div>
        )}
      </div>

      <div className="max-h-[28rem] overflow-auto rounded-lg border">
        {/* Separate (not collapsed) borders: with collapsed borders the
            browser draws the pinned name column's border and background
            apart from the cell, so the values scrolling sideways showed
            through/under the riders' names. Row lines are drawn per cell. */}
        <Table
          wrapperClassName="overflow-visible"
          className="border-separate border-spacing-0 [&_td]:border-b [&_th]:border-b"
        >
          <TableHeader className="sticky top-0 z-20 bg-muted [&_th]:h-9 [&_th]:text-xs">
            <TableRow className="hover:bg-transparent">
              <TableHead className="whitespace-nowrap border-e bg-muted md:sticky md:start-0 md:z-30 md:shadow-[0_0_6px_rgba(0,0,0,0.08)]">
                {t("admin.riderNameLabel")}
              </TableHead>
              {showMetricOnly ? (
                <TableHead className="whitespace-nowrap">
                  {metricLabel ?? t("admin.dashboardMetricValue")}
                </TableHead>
              ) : (
                columns.map((c) => (
                  <TableHead key={c} className="whitespace-nowrap">
                    {c}
                  </TableHead>
                ))
              )}
              {showChange && (
                <TableHead className="whitespace-nowrap">
                  {t("admin.dashboardChangeColumn")}
                </TableHead>
              )}
            </TableRow>
          </TableHeader>
          <TableBody>
            {sorted.map((r) => {
              const key = riderSelectKey(r);
              const isActive = key !== "" && selected === key.toLowerCase();
              const values = valuesByRider.get(r.riderId) ?? {};
              return (
                <TableRow
                  key={r.riderId}
                  className={
                    "group cursor-pointer" + (isActive ? " bg-primary/10" : " hover:bg-muted/50")
                  }
                  onClick={() => onSelect(isActive ? "" : key)}
                >
                  {/* Pinned while scrolling sideways (tablet and up only — on a
                      phone a pinned name eats the whole width and leaves no
                      room to scroll the values): the name with its Iqama and
                      ID underneath. Solid background (the selected tint is
                      layered on top) so scrolled cells never show through. */}
                  <TableCell
                    className={
                      "min-w-[9rem] max-w-[11rem] border-e py-1.5 md:sticky md:start-0 md:z-10 md:max-w-none md:whitespace-nowrap md:shadow-[0_0_6px_rgba(0,0,0,0.08)]" +
                      (isActive
                        ? " bg-[color-mix(in_oklab,var(--primary)_10%,var(--background))]"
                        : " bg-background group-hover:bg-muted")
                    }
                  >
                    <div className="font-medium">{r.riderName || "—"}</div>
                    <div className="mt-0.5 flex flex-col font-mono text-[11px] text-muted-foreground md:flex-row md:gap-3">
                      <span>
                        {t("admin.iqamaShort")}: <span dir="ltr">{r.iqamaNumber || "—"}</span>
                      </span>
                      <span>
                        {t("admin.idShort")}: <span dir="ltr">{r.idNumber || "—"}</span>
                      </span>
                    </div>
                  </TableCell>
                  {showMetricOnly ? (
                    <TableCell className="font-mono">{fmt(r.current)}</TableCell>
                  ) : (
                    columns.map((c) => (
                      <TableCell key={c} className="whitespace-nowrap font-mono text-sm">
                        {values[c] ?? "—"}
                      </TableCell>
                    ))
                  )}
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
                          {fmt(r.delta)}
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
