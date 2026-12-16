import { useServerFn } from "@tanstack/react-start";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Fragment, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { toast } from "sonner";
import {
  ArrowRight,
  ChevronDown,
  Columns3,
  Download,
  Loader2,
  MinusCircle,
  MoreVertical,
  Pencil,
  Plus,
  Sigma,
  Search,
  Trash2,
  RotateCcw,
  Undo2,
  Upload,
  X,
} from "lucide-react";
import { supabase } from "@/integrations/supabase/client";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Checkbox } from "@/components/ui/checkbox";
import { Label } from "@/components/ui/label";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { Badge } from "@/components/ui/badge";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import {
  DropdownMenu,
  DropdownMenuCheckboxItem,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { AreaFilterPicker } from "@/components/area-filter-picker";
import { UserFilterPicker } from "@/components/user-filter-picker";
import {
  getInvoiceDetail,
  getMonthlySummary,
  addSummaryColumn,
  setSummaryColumnValues,
  setSummaryColumnRole,
  deleteSummaryColumn,
  computeInvoiceRowTotal,
  getSalaryNotes,
  setSalaryNote,
  type ColumnRole,
  type MonthlySummaryManualColumn,
  type MonthlySummaryRow,
  type MonthlySummaryResult,
} from "@/lib/payroll-invoices.functions";
import {
  autoDeduction,
  getMonthDeductions,
  applyDeductionToMonth,
  removeDeductionFromMonth,
  setDeductionEntry,
  syncSalaryCarryover,
  waiveDeductionEntry,
  type MonthDeductionCell,
  type MonthDeductions,
} from "@/lib/payroll-deductions.functions";
import { monthLabel } from "@/lib/month-label";
import {
  setSheetSalaryLink,
  syncSalarySheet,
  uploadReport,
  type SalaryLink,
} from "@/lib/reports.functions";
import { usePushDispatch } from "@/lib/push-client";
import { notifyReportRowsChanged } from "@/lib/use-rider-reports-rows";
import { errText } from "@/lib/error-text";
import type { Lang, TranslationKey } from "@/lib/i18n";
import { RiderCount } from "@/components/accounts/page-header";
import {
  triggerExcelDownload,
  buildExportRow,
  roleSign,
  IdentitySubtext,
  RiderNoteButton,
  StatGroup,
  StatTile,
  STICKY_HEAD,
  STICKY_CORNER_CHECK,
  STICKY_CORNER_NAME,
  STICKY_CHECK_COL,
  STICKY_NAME_COL,
  type FillScope,
  AddColumnDialog,
  FillColumnDialog,
  SummaryValueCell,
  NumberEditCell,
  SortButton,
  nextSort,
  sortRows,
  type SortState,
  GRID_TABLE,
} from "@/components/accounts/shared";

// A salary row with this month's company deductions merged in.
type SalaryRow = MonthlySummaryRow & {
  deductions: Record<string, MonthDeductionCell>;
  // grandTotal (every invoice + the month's manual columns) minus this
  // month's company deductions — what the rider actually gets.
  net: number;
};

const NEGATIVE_BG = "bg-red-50 dark:bg-red-950/40";
// The pinned checkbox/name cells of a negative row: the same red, but laid
// over the page background so it's opaque — a see-through background let
// the values scrolling sideways show through under the rider's name.
const NEGATIVE_STICKY_BG =
  "bg-background bg-[linear-gradient(rgb(254_242_242),rgb(254_242_242))] dark:bg-[linear-gradient(rgb(69_10_10/0.4),rgb(69_10_10/0.4))]";

const round2 = (n: number) => Math.round(n * 100) / 100;

// A rider whose salary came out negative didn't pay all their deductions:
// the shortfall is carried to a later month. It's shared across that
// rider's deductions in proportion to each one, so every deduction shows
// how much of it was carried. Keys: "sc:<columnId>" and "ded:<listId>".
function carriedParts(
  r: SalaryRow,
  deductionColumnIds: string[],
  lists: { id: string }[],
): Record<string, number> {
  const out: Record<string, number> = {};
  if (r.net >= 0) return out;
  const parts: [string, number][] = [];
  for (const id of deductionColumnIds) {
    const v = r.summaryValues[id] ?? 0;
    if (v > 0) parts.push([`sc:${id}`, v]);
  }
  for (const l of lists) {
    const v = r.deductions[l.id]?.amount ?? 0;
    if (v > 0) parts.push([`ded:${l.id}`, v]);
  }
  const owed = parts.reduce((s, [, v]) => s + v, 0);
  if (owed <= 0) return out;
  const share = Math.min(1, -r.net / owed);
  for (const [k, v] of parts) out[k] = v * share;
  return out;
}

// A deduction list applied with 0% is "show the totals only": nothing is
// taken automatically, each rider's cell shows what they owe, and the
// amounts are typed by hand (or the list is re-applied for real).
const isPreviewList = (l: { applied: boolean; percent: number | null }) =>
  l.applied && l.percent === 0;

// Which columns are shown, and the computed columns, are kept per company
// in this browser. Columns are referred to by NAME (an invoice's name, a
// manual column's name, a deduction list's id), not by the month's own
// ids, so the same choice carries over to every month:
//   inv:<invoice name>   sc:<manual column name>   ded:<deduction list id>
//   ex:<invoice name>::<column name>   gross   net   cmp:<computed id>
type ComputedPart = { ref: string; sign: 1 | -1 };
type ComputedColumn = { id: string; name: string; parts: ComputedPart[] };
type SalaryViewSettings = { hidden: string[]; computed: ComputedColumn[] };

const viewKey = (companyId: string) => `salaryView:${companyId}`;

function loadViewSettings(companyId: string): SalaryViewSettings {
  try {
    const raw = JSON.parse(localStorage.getItem(viewKey(companyId)) ?? "null");
    if (raw && Array.isArray(raw.hidden) && Array.isArray(raw.computed)) return raw;
  } catch {
    // Nothing stored / storage blocked.
  }
  return { hidden: [], computed: [] };
}

function saveViewSettings(companyId: string, s: SalaryViewSettings) {
  try {
    localStorage.setItem(viewKey(companyId), JSON.stringify(s));
  } catch {
    // Not remembered — fine.
  }
}

const toNumber = (v: unknown): number => {
  if (v === null || v === undefined || v === "") return 0;
  const n = Number(String(v).replace(/,/g, ""));
  return Number.isFinite(n) ? n : 0;
};

// Builds (or edits) a computed column: a name, and the columns it adds up,
// each as + or −.
function ComputedColumnDialog({
  open,
  initial,
  options,
  onOpenChange,
  onSave,
  onDelete,
  t,
}: {
  open: boolean;
  initial: ComputedColumn | null;
  options: { ref: string; label: string; defaultSign: 1 | -1 }[];
  onOpenChange: (open: boolean) => void;
  onSave: (col: ComputedColumn, hideOthers: boolean) => void;
  onDelete: (id: string) => void;
  t: (key: TranslationKey) => string;
}) {
  const [name, setName] = useState("");
  const [parts, setParts] = useState<Map<string, 1 | -1>>(new Map());
  const [hideOthers, setHideOthers] = useState(false);

  useEffect(() => {
    if (!open) return;
    setName(initial?.name ?? "");
    setParts(new Map((initial?.parts ?? []).map((p) => [p.ref, p.sign])));
    setHideOthers(false);
  }, [open, initial]);

  // A saved part whose column isn't in this month still shows, so editing
  // in another month doesn't silently drop it.
  const allOptions = [
    ...options,
    ...[...parts.keys()]
      .filter((ref) => !options.some((o) => o.ref === ref))
      .map((ref) => ({
        ref,
        label: ref.replace(/^(inv|sc|ex|ded):/, "").replace("::", " — "),
        defaultSign: 1 as const,
      })),
  ];

  const submit = (e: React.FormEvent) => {
    e.preventDefault();
    if (!name.trim()) return;
    if (parts.size === 0) {
      toast.error(t("invoices.computedNeedParts"));
      return;
    }
    onSave(
      {
        id: initial?.id ?? crypto.randomUUID(),
        name: name.trim(),
        parts: [...parts].map(([ref, sign]) => ({ ref, sign })),
      },
      hideOthers,
    );
    onOpenChange(false);
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-h-[90vh] overflow-y-auto">
        <DialogHeader>
          <DialogTitle>{t("invoices.computedDialogTitle")}</DialogTitle>
          <DialogDescription>{t("invoices.computedDialogDesc")}</DialogDescription>
        </DialogHeader>
        <form onSubmit={submit} className="space-y-3">
          <div className="space-y-1.5">
            <Label>{t("invoices.computedNameLabel")}</Label>
            <Input value={name} onChange={(e) => setName(e.target.value)} required />
          </div>
          <div className="max-h-72 space-y-1 overflow-y-auto rounded-md border p-2">
            {allOptions.map((o) => {
              const sign = parts.get(o.ref);
              return (
                <div key={o.ref} className="flex items-center gap-2 rounded px-1 py-0.5">
                  <Checkbox
                    checked={sign !== undefined}
                    onCheckedChange={(v) =>
                      setParts((prev) => {
                        const next = new Map(prev);
                        if (v) next.set(o.ref, o.defaultSign);
                        else next.delete(o.ref);
                        return next;
                      })
                    }
                  />
                  <span className="flex-1 text-sm">{o.label}</span>
                  {sign !== undefined && (
                    <Button
                      type="button"
                      size="sm"
                      variant="outline"
                      className={`h-7 w-9 font-bold ${
                        sign === 1 ? "text-emerald-600" : "text-destructive"
                      }`}
                      onClick={() =>
                        setParts((prev) => new Map(prev).set(o.ref, sign === 1 ? -1 : 1))
                      }
                    >
                      {sign === 1 ? "+" : "−"}
                    </Button>
                  )}
                </div>
              );
            })}
          </div>
          <Label className="flex cursor-pointer items-center gap-2 text-sm font-normal">
            <Checkbox checked={hideOthers} onCheckedChange={(v) => setHideOthers(!!v)} />
            {t("invoices.computedHideOthers")}
          </Label>
          <DialogFooter className="gap-2">
            {initial && (
              <Button
                type="button"
                variant="ghost"
                className="text-destructive"
                onClick={() => {
                  onDelete(initial.id);
                  onOpenChange(false);
                }}
              >
                <Trash2 className="h-3.5 w-3.5" />
                {t("invoices.computedDelete")}
              </Button>
            )}
            <Button type="submit">{t("invoices.save")}</Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

// The month's manual columns changed (added, filled, flipped, deleted):
// rebuilds every row's total and the columns' stat tiles from what's
// already loaded, instead of re-reading every invoice of the month.
function withSummaryColumns(
  prev: MonthlySummaryResult,
  summaryColumns: MonthlySummaryManualColumn[],
  patchValues: (row: MonthlySummaryRow) => Record<string, number>,
): MonthlySummaryResult {
  const roleById = new Map(summaryColumns.map((c) => [c.id, c.role]));
  const totals = new Map<string, number>();
  const rows = prev.rows.map((r) => {
    const summaryValues: Record<string, number> = {};
    for (const [id, v] of Object.entries(patchValues(r))) {
      if (!roleById.has(id)) continue;
      summaryValues[id] = v;
      totals.set(id, (totals.get(id) ?? 0) + v);
    }
    let grandTotal = Object.values(r.totalsByInvoice).reduce((a, n) => a + n, 0);
    for (const [id, v] of Object.entries(summaryValues))
      grandTotal += roleById.get(id) === "deduction" ? -v : v;
    return { ...r, summaryValues, grandTotal: round2(grandTotal) };
  });
  // The manual columns' tiles are always the last ones.
  const invoiceStats = prev.columnStats.slice(
    0,
    prev.columnStats.length - prev.summaryColumns.length,
  );
  return {
    ...prev,
    summaryColumns,
    rows,
    columnStats: [
      ...invoiceStats,
      ...summaryColumns.map((c) => ({
        columnName: c.columnName,
        role: c.role,
        total: totals.get(c.id) ?? 0,
      })),
    ],
  };
}

// One deduction list's row in the "apply this month" panel: on/off, the
// percent for the automatic amount, and (re)apply.
function MonthDeductionControl({
  list,
  canEdit,
  onApply,
  onPreview,
  onRemove,
  t,
}: {
  list: {
    id: string;
    name: string;
    defaultPercent: number | null;
    applied: boolean;
    percent: number | null;
  };
  canEdit: boolean;
  onApply: (percent: number | null) => Promise<void>;
  onPreview: () => Promise<void>;
  onRemove: () => Promise<void>;
  t: (key: TranslationKey) => string;
}) {
  const preview = isPreviewList(list);
  const initial = list.applied && !preview ? list.percent : list.defaultPercent;
  const [percent, setPercent] = useState(initial === null ? "" : String(initial));
  const [busy, setBusy] = useState(false);

  const run = async (fn: () => Promise<void>) => {
    setBusy(true);
    try {
      await fn();
    } finally {
      setBusy(false);
    }
  };

  const apply = () => {
    const trimmed = percent.trim();
    const p = trimmed === "" ? null : Number(trimmed);
    if (p !== null && (!Number.isFinite(p) || p < 0 || p > 100)) {
      toast.error(t("invoices.deductionPercentInvalid"));
      return;
    }
    run(() => onApply(p));
  };

  return (
    <div
      className={`flex flex-wrap items-center gap-2 rounded-md border px-3 py-2 ${
        list.applied ? "border-destructive/40 bg-destructive/5" : ""
      }`}
    >
      <div className="min-w-28 flex-1 text-sm font-medium">
        {list.name}
        {preview ? (
          <Badge variant="secondary" className="ms-2 text-[10px]">
            {t("invoices.deductionPreviewBadge")}
          </Badge>
        ) : (
          list.applied && (
            <Badge variant="destructive" className="ms-2 text-[10px]">
              {t("invoices.deductionAppliedBadge")}
            </Badge>
          )
        )}
      </div>
      <div className="flex items-center gap-1">
        <Input
          value={percent}
          onChange={(e) => setPercent(e.target.value)}
          disabled={!canEdit || busy}
          inputMode="decimal"
          dir="ltr"
          placeholder={t("invoices.deductionAllPlaceholder")}
          className="h-8 w-24 text-xs"
        />
        <span className="text-xs text-muted-foreground">%</span>
      </div>
      {canEdit && (
        <>
          <Button size="sm" className="h-8 text-xs" disabled={busy} onClick={apply}>
            {busy ? (
              <Loader2 className="h-3.5 w-3.5 animate-spin" />
            ) : preview ? (
              t("invoices.deductionDeductForReal")
            ) : list.applied ? (
              t("invoices.deductionReapply")
            ) : (
              t("invoices.deductionApply")
            )}
          </Button>
          {!preview && (
            <Button
              size="sm"
              variant="outline"
              className="h-8 text-xs"
              disabled={busy}
              title={t("invoices.deductionPreviewHint")}
              onClick={() => run(onPreview)}
            >
              {t("invoices.deductionPreview")}
            </Button>
          )}
          {list.applied && (
            <Button
              size="sm"
              variant="ghost"
              className="h-8 text-xs text-destructive"
              disabled={busy}
              onClick={() => run(onRemove)}
            >
              {t("invoices.deductionRemoveFromMonth")}
            </Button>
          )}
        </>
      )}
      {preview && (
        <p className="w-full text-[11px] text-muted-foreground">
          {t("invoices.deductionPreviewHint")}
        </p>
      )}
    </div>
  );
}

// Publishes the salary table as the month's report (the "تقرير شهري" page),
// the same as uploading an Excel there: the columns picked here (out of
// the ones shown in the table), one row per rider shown.
type PublishColumn = { key: string; label: string };
function PublishReportDialog({
  open,
  onOpenChange,
  columns,
  riderCount,
  allRiderCount,
  canLink,
  periodLabel,
  t,
  onPublish,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  columns: PublishColumn[];
  // Riders shown now (search and filters), and all of the month's riders —
  // a linked report always carries all of them.
  riderCount: number;
  allRiderCount: number;
  canLink: boolean;
  periodLabel: string;
  t: (key: TranslationKey) => string;
  onPublish: (input: {
    keys: string[];
    mode: "new" | "replace" | "merge";
    note: string;
    link: boolean;
  }) => Promise<void>;
}) {
  const [picked, setPicked] = useState<Set<string>>(new Set());
  const [mode, setMode] = useState<"new" | "replace" | "merge">("new");
  const [note, setNote] = useState("");
  const [link, setLink] = useState(true);
  const [busy, setBusy] = useState(false);
  const linked = canLink && link;
  const count = linked ? allRiderCount : riderCount;
  useEffect(() => {
    if (!open) return;
    setPicked(new Set(columns.map((c) => c.key)));
    setMode("new");
    setNote("");
    setLink(true);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);
  const modes: {
    value: "new" | "replace" | "merge";
    label: TranslationKey;
    hint: TranslationKey;
  }[] = [
    { value: "new", label: "admin.monthlyModeNew", hint: "admin.monthlyModeNewHint" },
    { value: "replace", label: "admin.monthlyModeReplace", hint: "admin.monthlyModeReplaceHint" },
    { value: "merge", label: "admin.monthlyModeMerge", hint: "admin.monthlyModeMergeHint" },
  ];
  const submit = async () => {
    setBusy(true);
    try {
      await onPublish({
        keys: columns.filter((c) => picked.has(c.key)).map((c) => c.key),
        mode,
        note,
        link: linked,
      });
      onOpenChange(false);
    } catch {
      // The caller already showed the error; the dialog stays open.
    } finally {
      setBusy(false);
    }
  };
  return (
    <Dialog open={open} onOpenChange={(o) => !busy && onOpenChange(o)}>
      <DialogContent className="max-h-[90vh] overflow-y-auto">
        <DialogHeader>
          <DialogTitle>
            {t("invoices.publishReportTitle")} — {periodLabel}
          </DialogTitle>
          <DialogDescription>{t("invoices.publishReportDesc")}</DialogDescription>
        </DialogHeader>
        <div className="space-y-4">
          <div className="space-y-2">
            <div className="flex items-center justify-between gap-2">
              <Label className="text-xs">{t("invoices.publishReportColumns")}</Label>
              <div className="flex gap-1">
                <Button
                  size="sm"
                  variant="ghost"
                  className="h-7 text-xs"
                  onClick={() => setPicked(new Set(columns.map((c) => c.key)))}
                >
                  {t("invoices.publishSelectAll")}
                </Button>
                <Button
                  size="sm"
                  variant="ghost"
                  className="h-7 text-xs"
                  onClick={() => setPicked(new Set())}
                >
                  {t("invoices.publishSelectNone")}
                </Button>
              </div>
            </div>
            <div className="grid max-h-64 grid-cols-1 gap-1 overflow-y-auto rounded-md border p-2 sm:grid-cols-2">
              {columns.map((c) => (
                <label key={c.key} className="flex cursor-pointer items-center gap-2 text-sm">
                  <Checkbox
                    checked={picked.has(c.key)}
                    onCheckedChange={(v) =>
                      setPicked((prev) => {
                        const next = new Set(prev);
                        if (v) next.add(c.key);
                        else next.delete(c.key);
                        return next;
                      })
                    }
                  />
                  <span className="truncate">{c.label}</span>
                </label>
              ))}
            </div>
            <p className="text-[11px] text-muted-foreground">
              {t("invoices.publishReportColumnsHint")}
            </p>
          </div>
          <div className="space-y-2">
            {modes.map((m) => (
              <label
                key={m.value}
                className={`flex cursor-pointer items-start gap-2 rounded-md border p-2 text-sm ${mode === m.value ? "border-primary bg-primary/5" : ""}`}
              >
                <input
                  type="radio"
                  name="publish-mode"
                  className="mt-1"
                  checked={mode === m.value}
                  onChange={() => setMode(m.value)}
                />
                <span>
                  <span className="font-medium">{t(m.label)}</span>
                  <span className="block text-[11px] text-muted-foreground">{t(m.hint)}</span>
                </span>
              </label>
            ))}
          </div>
          <div className="space-y-1">
            <Label className="text-xs">{t("admin.monthlyNoteLabel")}</Label>
            <Input value={note} onChange={(e) => setNote(e.target.value)} />
          </div>
          {canLink && (
            <label className="flex cursor-pointer items-start gap-2 rounded-md border p-2 text-sm">
              <Checkbox className="mt-0.5" checked={link} onCheckedChange={(v) => setLink(!!v)} />
              <span>
                <span className="font-medium">{t("invoices.publishLinkLabel")}</span>
                <span className="block text-[11px] text-muted-foreground">
                  {t("invoices.publishLinkHint")}
                </span>
              </span>
            </label>
          )}
          <p className="text-xs text-muted-foreground">
            {t(linked ? "invoices.publishReportRidersAll" : "invoices.publishReportRiders")}{" "}
            <RiderCount shown={count} t={t} />
          </p>
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={() => onOpenChange(false)} disabled={busy}>
            {t("admin.cancel")}
          </Button>
          <Button onClick={submit} disabled={busy || picked.size === 0 || count === 0}>
            {busy ? <Loader2 className="h-4 w-4 animate-spin" /> : <Upload className="h-4 w-4" />}
            {t("invoices.publishReportButton")}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

export function MonthlySummaryView({
  companyId,
  month,
  year,
  canEdit,
  showUserFilter = false,
  onBack,
  t,
  lang,
}: {
  companyId: string;
  month: string;
  year: string;
  canEdit: boolean;
  // The "filter by user" picker reads the company's staff list, which only
  // the company admin may read.
  showUserFilter?: boolean;
  onBack?: () => void;
  t: (key: TranslationKey) => string;
  lang: Lang;
}) {
  const queryClient = useQueryClient();
  const addSummaryColumnFn = useServerFn(addSummaryColumn);
  const setSummaryValuesFn = useServerFn(setSummaryColumnValues);
  const setSummaryRoleFn = useServerFn(setSummaryColumnRole);
  const deleteSummaryColumnFn = useServerFn(deleteSummaryColumn);
  const applyDeductionFn = useServerFn(applyDeductionToMonth);
  const removeDeductionFn = useServerFn(removeDeductionFromMonth);
  const setDeductionEntryFn = useServerFn(setDeductionEntry);
  const syncCarryoverFn = useServerFn(syncSalaryCarryover);
  const waiveDeductionFn = useServerFn(waiveDeductionEntry);
  const setSalaryNoteFn = useServerFn(setSalaryNote);

  const notesKey = ["payroll-salary-notes", companyId, month, year];
  const notesQuery = useQuery({
    queryKey: notesKey,
    queryFn: () => getSalaryNotes(supabase, companyId, Number(month), Number(year)),
  });
  const notes = notesQuery.data ?? {};
  const handleNoteSave = async (rowKey: string, note: string | null) => {
    try {
      await setSalaryNoteFn({
        data: { month: Number(month), year: Number(year), rowKey, note },
      });
      toast.success(t("invoices.noteSaved"));
      await queryClient.invalidateQueries({ queryKey: notesKey });
    } catch (err) {
      toast.error(errText(err, t("invoices.toastCellSaveFailed")));
      throw err;
    }
  };

  const summaryQueryKey = ["payroll-invoices-summary", companyId, month, year];
  const summaryQuery = useQuery({
    queryKey: summaryQueryKey,
    queryFn: () => getMonthlySummary(supabase, companyId, Number(month), Number(year)),
  });
  const refreshSummary = () => queryClient.invalidateQueries({ queryKey: summaryQueryKey });
  // Applies a change to the loaded summary right away; the cache is only
  // marked stale (re-read on the next visit), not re-read now — that's the
  // heaviest read on the page.
  const patchSummary = (
    summaryColumns: (cols: MonthlySummaryManualColumn[]) => MonthlySummaryManualColumn[],
    patchValues: (row: MonthlySummaryRow) => Record<string, number> = (r) => r.summaryValues,
  ) => {
    const prev = queryClient.getQueryData<MonthlySummaryResult>(summaryQueryKey);
    if (!prev) return refreshSummary();
    queryClient.setQueryData<MonthlySummaryResult>(
      summaryQueryKey,
      withSummaryColumns(prev, summaryColumns(prev.summaryColumns), patchValues),
    );
    return queryClient.invalidateQueries({ queryKey: summaryQueryKey, refetchType: "none" });
  };

  const deductionsKey = ["payroll-month-deductions", companyId, month, year];
  const deductionsQuery = useQuery({
    queryKey: deductionsKey,
    queryFn: () => getMonthDeductions(supabase, companyId, Number(month), Number(year)),
  });
  // The other deduction pages read the same entries — marked stale so they
  // re-read when next opened.
  const markDeductionPagesStale = () => {
    queryClient.invalidateQueries({ queryKey: ["payroll-deduction-lists"] });
    queryClient.invalidateQueries({ queryKey: ["payroll-deduction-detail"] });
    queryClient.invalidateQueries({ queryKey: ["payroll-deductions-report"] });
  };
  const refreshDeductions = async () => {
    await queryClient.invalidateQueries({ queryKey: deductionsKey });
    markDeductionPagesStale();
  };
  // After a single-cell change the month isn't re-read at all: the cell is
  // patched in place (with what the server saved), and the cache is only
  // marked stale. Re-reading after every edit was slow, and a re-read that
  // started before a later edit was saved could put the old value back —
  // the amount then vanished and wasn't taken off the salary.
  const markDeductionsStale = () => {
    void queryClient.invalidateQueries({ queryKey: deductionsKey, refetchType: "none" });
    markDeductionPagesStale();
  };
  const appliedLists = useMemo(
    () => (deductionsQuery.data?.lists ?? []).filter((l) => l.applied),
    [deductionsQuery.data?.lists],
  );

  // Applying / previewing / removing a list shows in the table at once: the
  // amounts are worked out here exactly as the server does (typed amounts
  // kept, the rest = percent of what's owed), the save runs behind it, and
  // the month isn't re-read afterwards — that re-read was most of the wait.
  // A failed save puts the table back.
  const patchList = (
    listId: string,
    listPatch: { applied: boolean; percent: number | null },
    cellPatch: (cell: MonthDeductionCell, rowKey: string) => MonthDeductionCell,
  ) => {
    const previous = queryClient.getQueryData<MonthDeductions>(deductionsKey);
    if (!previous) return previous;
    queryClient.setQueryData<MonthDeductions>(deductionsKey, {
      ...previous,
      lists: previous.lists.map((l) => (l.id === listId ? { ...l, ...listPatch } : l)),
      cells: Object.fromEntries(
        Object.entries(previous.cells).map(([key, byList]) => [
          key,
          byList[listId] ? { ...byList, [listId]: cellPatch(byList[listId], key) } : byList,
        ]),
      ),
    });
    return previous;
  };

  const handleApplyDeduction = async (listId: string, percent: number | null) => {
    const rowKeys = (summaryQuery.data?.rows ?? []).map((r) => r.key);
    const inMonth = new Set(rowKeys);
    const previous = patchList(listId, { applied: true, percent }, (cell, key) => {
      if (cell.isManual) return cell;
      const auto = inMonth.has(key) ? autoDeduction(cell.remainingBefore, percent) : 0;
      return { ...cell, amount: auto > 0 ? auto : null, isManual: false };
    });
    try {
      await applyDeductionFn({
        data: { listId, month: Number(month), year: Number(year), percent, rowKeys },
      });
      toast.success(
        t(percent === 0 ? "invoices.deductionPreviewToast" : "invoices.deductionAppliedToast"),
      );
      if (previous) markDeductionsStale();
      else await refreshDeductions();
    } catch (err) {
      if (previous) queryClient.setQueryData(deductionsKey, previous);
      toast.error(errText(err, t("invoices.toastCellSaveFailed")));
    }
  };

  const handleRemoveDeduction = async (listId: string) => {
    const previous = patchList(listId, { applied: false, percent: null }, (cell) => ({
      ...cell,
      amount: null,
      isManual: false,
      waived: 0,
      transferred: 0,
    }));
    try {
      await removeDeductionFn({ data: { listId, month: Number(month), year: Number(year) } });
      if (previous) markDeductionsStale();
      else await refreshDeductions();
    } catch (err) {
      if (previous) queryClient.setQueryData(deductionsKey, previous);
      toast.error(errText(err, t("invoices.toastCellSaveFailed")));
    }
  };

  // The same stored amount the deduction's own page shows for this month —
  // blank goes back to the month's automatic percent.
  //
  // A typed amount shows (and the net/totals update) immediately; the save
  // runs behind it and the month's deductions are re-read in the
  // background afterwards, instead of the cell spinning until a full reload
  // of every deduction finished. A failed save rolls the cell back.
  const patchCell = (
    previous: MonthDeductions,
    rowId: string,
    patch: (cell: MonthDeductionCell) => MonthDeductionCell,
  ): MonthDeductions => ({
    ...previous,
    cells: Object.fromEntries(
      Object.entries(previous.cells).map(([key, byList]) => [
        key,
        Object.values(byList).some((c) => c.rowId === rowId)
          ? Object.fromEntries(
              Object.entries(byList).map(([listId, cell]) => [
                listId,
                cell.rowId === rowId ? patch(cell) : cell,
              ]),
            )
          : byList,
      ]),
    ),
  });

  const patchCellNow = (rowId: string, patch: (cell: MonthDeductionCell) => MonthDeductionCell) => {
    const current = queryClient.getQueryData<MonthDeductions>(deductionsKey);
    if (current) queryClient.setQueryData(deductionsKey, patchCell(current, rowId, patch));
  };

  const handleDeductionSave = async (rowId: string, value: number | null) => {
    const previous = queryClient.getQueryData<MonthDeductions>(deductionsKey);
    // Blank = back to the month's automatic percent, worked out here the
    // same way the server does, so the net updates at once either way.
    const listOf = (cellRowId: string) => {
      for (const byList of Object.values(previous?.cells ?? {}))
        for (const [listId, c] of Object.entries(byList))
          if (c.rowId === cellRowId) return appliedLists.find((l) => l.id === listId);
      return undefined;
    };
    patchCellNow(rowId, (cell) => {
      if (value !== null) return { ...cell, amount: value, isManual: true, waived: 0 };
      const list = listOf(rowId);
      const auto = list ? autoDeduction(cell.remainingBefore, list.percent) : 0;
      return { ...cell, amount: auto > 0 ? auto : null, isManual: false, waived: 0 };
    });
    try {
      const saved = await setDeductionEntryFn({
        data: { rowId, month: Number(month), year: Number(year), amount: value },
      });
      patchCellNow(rowId, (cell) => ({
        ...cell,
        amount: saved.amount,
        isManual: saved.isManual,
        waived: 0,
      }));
      markDeductionsStale();
    } catch (err) {
      if (previous) queryClient.setQueryData(deductionsKey, previous);
      toast.error(errText(err, t("invoices.toastCellSaveFailed")));
      throw err;
    }
  };

  // Removes a custom deduction from one rider this month (nothing taken,
  // nothing carried) — or puts it back. Shown at once, saved behind it.
  const handleWaive = async (rowId: string, waive: boolean) => {
    const previous = queryClient.getQueryData<MonthDeductions>(deductionsKey);
    if (waive) {
      patchCellNow(rowId, (cell) => ({
        ...cell,
        amount: 0,
        isManual: true,
        waived: Math.max(0, cell.remainingBefore),
        transferred: 0,
      }));
    }
    try {
      const saved = await waiveDeductionFn({
        data: { rowId, month: Number(month), year: Number(year), waive },
      });
      patchCellNow(rowId, (cell) => ({
        ...cell,
        amount: saved.amount,
        isManual: saved.isManual,
        waived: saved.waived,
        transferred: 0,
      }));
      markDeductionsStale();
    } catch (err) {
      if (previous) queryClient.setQueryData(deductionsKey, previous);
      toast.error(errText(err, t("invoices.waiveFailed")));
    }
  };

  const [negativeOnly, setNegativeOnly] = useState(false);
  const [sort, setSort] = useState<SortState>(null);
  const onSort = (key: string) => setSort((s) => nextSort(s, key));

  const [search, setSearch] = useState("");
  // The month's deduction controls start folded away; opened on demand.
  const [deductionsOpen, setDeductionsOpen] = useState(false);
  const [selectedRows, setSelectedRows] = useState<Set<string>>(new Set());
  const [excludedRows, setExcludedRows] = useState<Set<string>>(new Set());
  const [extraColumns, setExtraColumns] = useState<Set<string>>(new Set());
  const [addColumnOpen, setAddColumnOpen] = useState(false);
  const [fillColumn, setFillColumn] = useState<MonthlySummaryManualColumn | null>(null);
  const [deletingColumn, setDeletingColumn] = useState<MonthlySummaryManualColumn | null>(null);
  const [areaFilter, setAreaFilter] = useState<Set<string>>(new Set());
  const areaOk = (r: { area: string | null }) =>
    areaFilter.size === 0 || areaFilter.has(r.area?.trim() || "");

  // Shown/hidden columns and computed columns — read after mount (the page
  // is also rendered on the server, where there's no localStorage).
  const [view, setView] = useState<SalaryViewSettings>({ hidden: [], computed: [] });
  useEffect(() => {
    setView(loadViewSettings(companyId));
  }, [companyId]);
  const updateView = (fn: (prev: SalaryViewSettings) => SalaryViewSettings) =>
    setView((prev) => {
      const next = fn(prev);
      saveViewSettings(companyId, next);
      return next;
    });
  const hiddenSet = useMemo(() => new Set(view.hidden), [view.hidden]);
  const shown = (ref: string) => !hiddenSet.has(ref);
  const toggleShown = (ref: string, show: boolean) =>
    updateView((prev) => ({
      ...prev,
      hidden: show ? prev.hidden.filter((h) => h !== ref) : [...new Set([...prev.hidden, ref])],
    }));
  const [computedDialog, setComputedDialog] = useState<{
    open: boolean;
    column: ComputedColumn | null;
  }>({ open: false, column: null });

  // "For everyone" means every rider currently in the summary (minus any
  // excluded from view); "selected" means the ticked rows.
  const targetRowKeys = (scope: FillScope): string[] =>
    scope === "selected"
      ? [...selectedRows]
      : (summaryQuery.data?.rows ?? [])
          .filter((r) => !excludedRows.has(r.key) && areaOk(r))
          .map((r) => r.key);

  const parseAmount = (value: string): number | null => {
    if (value === "") return null;
    const n = Number(value);
    if (!Number.isFinite(n)) throw new Error(t("invoices.toastInvalidNumber"));
    return n;
  };

  const handleAddSummaryColumn = async (input: {
    columnName: string;
    role: ColumnRole;
    value: string;
    note: string;
    scope: FillScope;
  }) => {
    try {
      const value = parseAmount(input.value);
      const rowKeys = value === null ? [] : targetRowKeys(input.scope);
      const role = input.role === "deduction" ? ("deduction" as const) : ("addition" as const);
      const { id } = await addSummaryColumnFn({
        data: {
          month: Number(month),
          year: Number(year),
          columnName: input.columnName,
          role,
          note: input.note || null,
          value,
          rowKeys,
        },
      });
      toast.success(t("invoices.toastColumnAdded"));
      const keys = new Set(rowKeys);
      await patchSummary(
        (cols) => [
          ...cols,
          {
            id,
            columnName: input.columnName,
            role,
            note: input.note || null,
          },
        ],
        (r) =>
          value !== null && keys.has(r.key) ? { ...r.summaryValues, [id]: value } : r.summaryValues,
      );
    } catch (err) {
      toast.error(errText(err, t("invoices.toastColumnAddFailed")));
      throw err;
    }
  };

  const handleFillSummaryColumn = async (input: { value: string; scope: FillScope }) => {
    if (!fillColumn) return;
    try {
      const rowKeys = targetRowKeys(input.scope);
      if (rowKeys.length === 0) return;
      const value = parseAmount(input.value);
      const columnId = fillColumn.id;
      await setSummaryValuesFn({ data: { columnId, rowKeys, value } });
      toast.success(t("invoices.toastColumnFilled"));
      const keys = new Set(rowKeys);
      await patchSummary(
        (cols) => cols,
        (r) => {
          if (!keys.has(r.key)) return r.summaryValues;
          const next = { ...r.summaryValues };
          if (value === null) delete next[columnId];
          else next[columnId] = value;
          return next;
        },
      );
    } catch (err) {
      toast.error(errText(err, t("invoices.toastColumnFillFailed")));
      throw err;
    }
  };

  // Same idea as handleDeductionSave: the summary is the heaviest read on
  // this page (every invoice of the month), so a single cell edit patches
  // the cached row — its value and the net — instead of re-reading all of
  // it; the cache is only marked stale for the next visit.
  const handleSummaryCellSave = async (columnId: string, rowKey: string, value: number | null) => {
    const previous = queryClient.getQueryData<MonthlySummaryResult>(summaryQueryKey);
    if (previous) {
      const col = previous.summaryColumns.find((c) => c.id === columnId);
      const sign = col?.role === "deduction" ? -1 : 1;
      queryClient.setQueryData<MonthlySummaryResult>(summaryQueryKey, {
        ...previous,
        rows: previous.rows.map((r) => {
          if (r.key !== rowKey) return r;
          const before = r.summaryValues[columnId] ?? 0;
          const summaryValues = { ...r.summaryValues };
          if (value === null) delete summaryValues[columnId];
          else summaryValues[columnId] = value;
          return {
            ...r,
            summaryValues,
            grandTotal: Math.round((r.grandTotal + sign * ((value ?? 0) - before)) * 100) / 100,
          };
        }),
      });
    }
    try {
      await setSummaryValuesFn({ data: { columnId, rowKeys: [rowKey], value } });
      void queryClient.invalidateQueries({ queryKey: summaryQueryKey, refetchType: "none" });
    } catch (err) {
      if (previous) queryClient.setQueryData(summaryQueryKey, previous);
      toast.error(errText(err, t("invoices.toastCellSaveFailed")));
      throw err;
    }
  };

  const handleSummaryRoleToggle = async (col: MonthlySummaryManualColumn) => {
    try {
      await setSummaryRoleFn({
        data: {
          columnId: col.id,
          role: col.role === "addition" ? "deduction" : "addition",
        },
      });
      await patchSummary((cols) =>
        cols.map((c) =>
          c.id === col.id
            ? { ...c, role: c.role === "addition" ? ("deduction" as const) : ("addition" as const) }
            : c,
        ),
      );
    } catch (err) {
      toast.error(errText(err, t("invoices.toastRoleUpdateFailed")));
    }
  };

  const handleDeleteSummaryColumn = async () => {
    if (!deletingColumn) return;
    try {
      const columnId = deletingColumn.id;
      await deleteSummaryColumnFn({ data: { columnId } });
      toast.success(t("invoices.toastColumnDeleted"));
      await patchSummary((cols) => cols.filter((c) => c.id !== columnId));
    } catch (err) {
      toast.error(errText(err, t("invoices.toastColumnDeleteFailed")));
    } finally {
      setDeletingColumn(null);
    }
  };

  const salaryRows = useMemo((): SalaryRow[] => {
    const cells = deductionsQuery.data?.cells ?? {};
    return (summaryQuery.data?.rows ?? []).map((r) => {
      const deductions = cells[r.key] ?? {};
      let deducted = 0;
      for (const l of appliedLists) deducted += deductions[l.id]?.amount ?? 0;
      return { ...r, deductions, net: Math.round((r.grandTotal - deducted) * 100) / 100 };
    });
  }, [summaryQuery.data?.rows, deductionsQuery.data?.cells, appliedLists]);

  // What's left of a deduction list after this month: what the rider owed
  // on it, minus what was taken and what was removed. "Totals only" with
  // nothing decided for the rider yet: nothing was taken.
  const listLeftover = (r: SalaryRow, listId: string): number => {
    const c = r.deductions[listId];
    if (!c) return 0;
    const left = round2(c.remainingBefore - (c.amount ?? 0) - c.waived);
    return left > 0 ? left : 0;
  };
  // Lists whose leftover stays on them ("car:ded:<list id>" each, and
  // "carried" for all of them) and lists whose leftover moves to the debts.
  const sameModeLists = appliedLists.filter((l) => l.leftoverTo !== "debt");
  const debtModeLists = appliedLists.filter((l) => l.leftoverTo === "debt");
  // What moves to the debts ("مديونيات سابقة") this month — the same amount
  // the carryover sync records: a negative salary, plus the leftover of every
  // list set to move it there ("Totals only" with nothing decided: nothing).
  const rowDebtMoved = (r: SalaryRow) =>
    round2(
      (r.net < 0 ? -r.net : 0) +
        debtModeLists.reduce(
          (s, l) =>
            s +
            (isPreviewList(l) && r.deductions[l.id]?.amount === null ? 0 : listLeftover(r, l.id)),
          0,
        ),
    );
  const rowCarriedOf = (r: SalaryRow, ref: string): number => {
    if (ref.startsWith("car:ded:")) return listLeftover(r, ref.slice(8));
    if (ref === "carried")
      return round2(sameModeLists.reduce((s, l) => s + listLeftover(r, l.id), 0));
    // What the rider owed on the lists that move their leftover to the debts.
    if (ref === "debtTotal")
      return round2(
        debtModeLists.reduce((s, l) => s + (r.deductions[l.id]?.remainingBefore ?? 0), 0),
      );
    if (ref === "debtMoved") return rowDebtMoved(r);
    // Everything still owed after this month: what stays on its own list
    // plus what moved to the debts.
    // A list that moves its leftover to the debts but is on "Totals only"
    // with nothing decided for the rider yet moved nothing: what's owed on
    // it is still on the list itself, so it's counted here too.
    if (ref === "owedTotal")
      return round2(
        rowCarriedOf(r, "carried") +
          rowDebtMoved(r) +
          debtModeLists.reduce(
            (s, l) =>
              s +
              (isPreviewList(l) && r.deductions[l.id]?.amount === null ? listLeftover(r, l.id) : 0),
            0,
          ),
      );
    return 0;
  };
  const isCarriedRef = (ref: string) =>
    ref.startsWith("car:") ||
    ref === "carried" ||
    ref === "debtTotal" ||
    ref === "debtMoved" ||
    ref === "owedTotal";

  // One part of a computed column, by name (see SalaryViewSettings).
  const partValue = (r: SalaryRow, ref: string): number => {
    const data = summaryQuery.data;
    if (!data) return 0;
    if (ref === "gross") return r.grandTotal;
    if (ref === "net") return r.net;
    if (isCarriedRef(ref)) return rowCarriedOf(r, ref);
    if (ref.startsWith("inv:")) {
      const name = ref.slice(4);
      return data.invoices
        .filter((i) => i.name === name)
        .reduce((sum, i) => sum + (r.totalsByInvoice[i.id] ?? 0), 0);
    }
    if (ref.startsWith("sc:")) {
      const name = ref.slice(3);
      return data.summaryColumns
        .filter((c) => c.columnName === name)
        .reduce((sum, c) => sum + (r.summaryValues[c.id] ?? 0), 0);
    }
    if (ref.startsWith("ded:")) return r.deductions[ref.slice(4)]?.amount ?? 0;
    if (ref.startsWith("ex:")) {
      const [invoiceName, columnName] = ref.slice(3).split("::");
      return data.invoices
        .filter((i) => i.name === invoiceName)
        .reduce((sum, i) => sum + toNumber(r.dataByInvoice[i.id]?.[columnName]), 0);
    }
    return 0;
  };
  const computedValue = (r: SalaryRow, col: ComputedColumn) =>
    round2(col.parts.reduce((sum, p) => sum + p.sign * partValue(r, p.ref), 0));

  const sortValue = (r: SalaryRow, key: string): unknown => {
    if (key === "name") return r.riderName ?? r.matchedKey;
    if (key === "net") return r.net;
    if (isCarriedRef(key)) return rowCarriedOf(r, key);
    if (key.startsWith("inv:")) return r.totalsByInvoice[key.slice(4)];
    if (key.startsWith("sc:")) return r.summaryValues[key.slice(3)];
    if (key.startsWith("ded:")) return r.deductions[key.slice(4)]?.amount;
    if (key === "gross") return r.grandTotal;
    if (key.startsWith("cmp:")) {
      const col = view.computed.find((c) => c.id === key.slice(4));
      return col ? computedValue(r, col) : null;
    }
    if (key.startsWith("ex:")) {
      const [invoiceId, columnName] = key.slice(3).split("::");
      return r.dataByInvoice[invoiceId]?.[columnName];
    }
    return null;
  };

  // The sort order is frozen when the user picks a sort: editing a row (an
  // advance, a deduction…) changes its values but must not make it jump to a
  // new position. Rows that weren't there when the sort was taken go last.
  const sortOrderRef = useRef<{
    sort: SortState;
    computed: unknown;
    rank: Map<string, number>;
  } | null>(null);

  const visibleRows = useMemo(() => {
    let rows = salaryRows.filter((r) => !excludedRows.has(r.key) && areaOk(r));
    if (negativeOnly) rows = rows.filter((r) => r.net < 0);
    const q = search.trim().toLowerCase();
    if (q) {
      rows = rows.filter(
        (r) =>
          (r.riderName ?? "").toLowerCase().includes(q) ||
          (r.iqamaNumber ?? "").includes(q) ||
          (r.idNumber ?? "").includes(q) ||
          (r.matchedKey ?? "").toLowerCase().includes(q),
      );
    }
    if (!sort) {
      sortOrderRef.current = null;
      return rows;
    }
    let frozen = sortOrderRef.current;
    if (!frozen || frozen.sort !== sort || frozen.computed !== view.computed) {
      const rank = new Map<string, number>();
      sortRows(salaryRows, sort, sortValue).forEach((r, i) => rank.set(r.key, i));
      frozen = { sort, computed: view.computed, rank };
      sortOrderRef.current = frozen;
    }
    const rank = frozen.rank;
    const pos = (r: SalaryRow) => rank.get(r.key) ?? Number.MAX_SAFE_INTEGER;
    return [...rows].sort((a, b) => pos(a) - pos(b));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [salaryRows, excludedRows, negativeOnly, search, sort, areaFilter, view.computed]);

  const areas = useMemo(
    () =>
      [...new Set(salaryRows.map((r) => r.area?.trim()).filter((a): a is string => !!a))].sort(
        (a, b) => a.localeCompare(b, "ar"),
      ),
    [salaryRows],
  );

  const negativeCount = useMemo(() => salaryRows.filter((r) => r.net < 0).length, [salaryRows]);

  // A negative salary is recorded on "مديونيات سابقة" as this month's
  // carryover, so it's deducted in a later month. Kept in step automatically:
  // whenever the negatives shown here differ from what's recorded, they're
  // re-synced (new negatives added, amounts updated, riders no longer
  // negative removed). Only editors write; everyone sees the result.
  const syncingRef = useRef(false);
  const [syncError, setSyncError] = useState(false);
  useEffect(() => {
    if (!canEdit || syncingRef.current || syncError) return;
    if (!summaryQuery.data || !deductionsQuery.data) return;
    if (summaryQuery.isFetching || deductionsQuery.isFetching) return;
    const desired = new Map<
      string,
      { riderId: string | null; matchedKey: string; amount: number }
    >();
    // Custom lists set to move their leftover to the debt list: whatever of
    // this month's amount owed wasn't deducted (and wasn't removed) goes
    // there, on top of a negative salary.
    const debtModeLists = appliedLists.filter((l) => l.leftoverTo === "debt");
    const desiredTransfers = new Map<string, number>();
    for (const r of salaryRows) {
      let owed = r.net < 0 ? -r.net : 0;
      for (const l of debtModeLists) {
        const c = r.deductions[l.id];
        if (!c) continue;
        // "Totals only": nothing decided for this rider yet — nothing moves.
        if (isPreviewList(l) && c.amount === null) continue;
        const left = round2(c.remainingBefore - (c.amount ?? 0) - c.waived);
        if (left > 0) {
          desiredTransfers.set(c.rowId, left);
          owed += left;
        }
      }
      owed = round2(owed);
      if (owed <= 0) continue;
      desired.set(r.key, {
        riderId: r.riderId,
        matchedKey: r.riderId
          ? (r.iqamaNumber ?? r.idNumber ?? r.riderId)
          : (r.matchedKey ?? r.key.replace(/^u:/, "")),
        amount: owed,
      });
    }
    const recorded = deductionsQuery.data.carryovers;
    const recordedKeys = Object.keys(recorded);
    const recordedTransfers = new Map<string, number>();
    for (const byList of Object.values(deductionsQuery.data.cells))
      for (const c of Object.values(byList))
        if (c.transferred > 0) recordedTransfers.set(c.rowId, c.transferred);
    const same = (a: number | undefined, b: number) => a !== undefined && Math.abs(a - b) < 0.005;
    const inSync =
      recordedKeys.length === desired.size &&
      recordedKeys.every((k) => same(desired.get(k)?.amount, recorded[k])) &&
      recordedTransfers.size === desiredTransfers.size &&
      [...recordedTransfers].every(([id, n]) => same(desiredTransfers.get(id), n));
    if (inSync) return;
    // Waits for a short pause, so a run of quick edits syncs once.
    const timer = setTimeout(() => {
      if (syncingRef.current) return;
      syncingRef.current = true;
      const hadNewRows = [...desired.keys()].some((k) => !(k in recorded));
      syncCarryoverFn({
        data: {
          month: Number(month),
          year: Number(year),
          items: [...desired.values()],
          transfers: [...desiredTransfers].map(([rowId, amount]) => ({ rowId, amount })),
        },
      })
        .then(() => {
          // What was just written is now what's recorded — patched in place
          // rather than re-reading the month.
          const current = queryClient.getQueryData<MonthDeductions>(deductionsKey);
          if (current) {
            queryClient.setQueryData<MonthDeductions>(deductionsKey, {
              ...current,
              carryovers: Object.fromEntries([...desired].map(([k, v]) => [k, v.amount] as const)),
              cells: Object.fromEntries(
                Object.entries(current.cells).map(([key, byList]) => [
                  key,
                  Object.fromEntries(
                    Object.entries(byList).map(([listId, c]) => [
                      listId,
                      { ...c, transferred: desiredTransfers.get(c.rowId) ?? 0 },
                    ]),
                  ),
                ]),
              ),
            });
          }
          // A rider newly added to the debt list only gets their own row
          // there from the server — re-read in the background in that case.
          if (hadNewRows && appliedLists.some((l) => l.kind === "debt")) void refreshDeductions();
          else markDeductionsStale();
        })
        .catch((err) => {
          setSyncError(true);
          toast.error(errText(err, t("invoices.carryoverSyncFailed")));
        })
        .finally(() => {
          syncingRef.current = false;
        });
    }, 600);
    return () => clearTimeout(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [
    canEdit,
    salaryRows,
    appliedLists,
    summaryQuery.data,
    summaryQuery.isFetching,
    deductionsQuery.data,
    deductionsQuery.isFetching,
    syncError,
  ]);
  const deductionTotals = useMemo(() => {
    const out: Record<string, number> = {};
    for (const r of salaryRows) {
      for (const l of appliedLists)
        out[l.id] = (out[l.id] ?? 0) + (r.deductions[l.id]?.amount ?? 0);
    }
    return out;
  }, [salaryRows, appliedLists]);

  // The quick summary: each invoice's total and all of them together, each
  // month-level addition/deduction (manual summary columns and the company
  // deduction lists applied this month), their totals, and the net paid.
  // An invoice's own internal deduction columns are already inside its
  // total and are not broken out here — that's the invoice's own summary.
  // "collected / carried" under a deduction tile — only when part was carried.
  const splitOf = (total: number, carried: number) =>
    carried > 0.005
      ? {
          collectedLabel: t("invoices.statsCollected"),
          collected: total - carried,
          carriedLabel: t("invoices.statsCarried"),
          carried,
        }
      : undefined;

  const quickTotals = useMemo(() => {
    const data = summaryQuery.data;
    const invoicesTotal = (data?.invoiceStats ?? []).reduce((s, x) => s + x.total, 0);
    const summaryTotals: Record<string, number> = {};
    let manualAdditions = 0;
    let manualDeductions = 0;
    for (const sc of data?.summaryColumns ?? []) {
      let sum = 0;
      for (const r of salaryRows) sum += r.summaryValues[sc.id] ?? 0;
      summaryTotals[sc.id] = sum;
      if (sc.role === "deduction") manualDeductions += sum;
      else manualAdditions += sum;
    }
    const listsTotal = appliedLists.reduce((s, l) => s + (deductionTotals[l.id] ?? 0), 0);
    const net = salaryRows.reduce((s, r) => s + r.net, 0);

    // A rider whose salary came out negative didn't pay all their deductions:
    // the shortfall is carried to a later month. It's shared across that
    // rider's deductions in proportion to each one, so every deduction shows
    // how much of it was actually collected and how much was carried.
    // Keys: "sc:<columnId>" and "ded:<listId>".
    const carried: Record<string, number> = {};
    let carriedTotal = 0;
    let paidNet = 0;
    const dedRole = (data?.summaryColumns ?? [])
      .filter((c) => c.role === "deduction")
      .map((c) => c.id);
    for (const r of salaryRows) {
      if (r.net >= 0) {
        paidNet += r.net;
        continue;
      }
      carriedTotal += -r.net;
      for (const [k, v] of Object.entries(carriedParts(r, dedRole, appliedLists)))
        carried[k] = (carried[k] ?? 0) + v;
    }
    const carriedDeductions = Object.values(carried).reduce((s, v) => s + v, 0);
    return {
      invoicesTotal,
      summaryTotals,
      manualAdditions,
      allDeductions: manualDeductions + listsTotal,
      collectedDeductions: manualDeductions + listsTotal - carriedDeductions,
      carried,
      carriedTotal,
      net,
      paidNet,
    };
  }, [summaryQuery.data, salaryRows, appliedLists, deductionTotals]);

  const extraColumnList = useMemo(() => {
    if (!summaryQuery.data) return [];
    return [...extraColumns].map((key) => {
      const [invoiceId, columnName] = key.split("::");
      const invoiceName = summaryQuery.data!.invoices.find((i) => i.id === invoiceId)?.name ?? "";
      return { key, invoiceId, columnName, invoiceName };
    });
  }, [summaryQuery.data, extraColumns]);

  const shownComputed = view.computed.filter((c) => shown(`cmp:${c.id}`));
  const hiddenCount = view.hidden.length;

  // Everything a computed column can add up, by name.
  const computedOptions = useMemo(() => {
    const data = summaryQuery.data;
    const out: { ref: string; label: string; defaultSign: 1 | -1 }[] = [];
    const seen = new Set<string>();
    const push = (ref: string, label: string, defaultSign: 1 | -1) => {
      if (seen.has(ref)) return;
      seen.add(ref);
      out.push({ ref, label, defaultSign });
    };
    for (const i of data?.invoices ?? []) push(`inv:${i.name}`, i.name, 1);
    for (const c of data?.summaryColumns ?? [])
      push(
        `sc:${c.columnName}`,
        `${c.columnName} (${roleSign(c.role)})`,
        c.role === "deduction" ? -1 : 1,
      );
    for (const l of deductionsQuery.data?.lists ?? []) push(`ded:${l.id}`, `${l.name} (−)`, -1);
    push("gross", t("invoices.grossSalaryLabel"), 1);
    push("net", t("invoices.netSalaryLabel"), 1);
    for (const l of appliedLists)
      if (l.leftoverTo !== "debt")
        push(`car:ded:${l.id}`, `${t("invoices.carriedPrefix")} ${l.name}`, 1);
    push("carried", t("invoices.carriedColumn"), 1);
    push("debtTotal", t("invoices.debtTotalColumn"), 1);
    push("debtMoved", t("invoices.debtMovedColumn"), 1);
    push("owedTotal", t("invoices.owedTotalColumn"), 1);
    for (const c of data?.availableColumns ?? [])
      push(`ex:${c.invoiceName}::${c.columnName}`, `${c.invoiceName} — ${c.columnName}`, 1);
    return out;
  }, [summaryQuery.data, deductionsQuery.data?.lists, appliedLists, t]);

  const saveComputed = (col: ComputedColumn, hideOthers: boolean) => {
    updateView((prev) => {
      const computed = prev.computed.some((c) => c.id === col.id)
        ? prev.computed.map((c) => (c.id === col.id ? col : c))
        : [...prev.computed, col];
      if (!hideOthers)
        return { ...prev, computed, hidden: prev.hidden.filter((h) => h !== `cmp:${col.id}`) };
      const data = summaryQuery.data;
      const hidden = [
        ...(data?.invoices ?? []).map((i) => `inv:${i.name}`),
        ...(data?.summaryColumns ?? []).map((c) => `sc:${c.columnName}`),
        ...(deductionsQuery.data?.lists ?? []).map((l) => `ded:${l.id}`),
        "gross",
        "net",
        ...(deductionsQuery.data?.lists ?? []).map((l) => `car:ded:${l.id}`),
        "carried",
        "debtTotal",
        "debtMoved",
        "owedTotal",
        ...computed.filter((c) => c.id !== col.id).map((c) => `cmp:${c.id}`),
      ];
      return { computed, hidden: [...new Set(hidden)] };
    });
    if (hideOthers) setExtraColumns(new Set());
  };
  const deleteComputed = (id: string) =>
    updateView((prev) => ({
      computed: prev.computed.filter((c) => c.id !== id),
      hidden: prev.hidden.filter((h) => h !== `cmp:${id}`),
    }));

  // One rider's cell in an applied deduction list's column.
  const deductionCell = (r: SalaryRow, dl: (typeof appliedLists)[number]) => {
    const cell = r.deductions[dl.id];
    return (
      <TableCell className="p-1">
        {cell && cell.waived > 0 ? (
          <div className="flex items-center gap-1 px-1 text-[11px] whitespace-nowrap text-muted-foreground">
            <span className="line-through" dir="ltr">
              {cell.waived.toLocaleString()}
            </span>
            <span>{t("invoices.waivedBadge")}</span>
            {canEdit && (
              <Button
                type="button"
                size="icon"
                variant="ghost"
                className="h-6 w-6"
                title={t("invoices.undoWaive")}
                onClick={() => void handleWaive(cell.rowId, false)}
              >
                <Undo2 className="h-3.5 w-3.5" />
              </Button>
            )}
          </div>
        ) : cell ? (
          <>
            <div className="flex items-center gap-0.5">
              <NumberEditCell
                key={`${cell.rowId}:${cell.amount ?? ""}:${cell.isManual}`}
                initial={cell.amount}
                canEdit={canEdit}
                // A cleared cell means nothing is taken
                // this month (0) — "back to automatic"
                // is its own button below.
                onSave={(value) => handleDeductionSave(cell.rowId, value ?? 0)}
              />
              {canEdit && cell.isManual && (
                <Button
                  type="button"
                  size="icon"
                  variant="ghost"
                  className="h-6 w-6 shrink-0 text-muted-foreground hover:text-primary"
                  title={t("invoices.deductionBackToAuto")}
                  onClick={() => void handleDeductionSave(cell.rowId, null).catch(() => undefined)}
                >
                  <RotateCcw className="h-3.5 w-3.5" />
                </Button>
              )}
              {canEdit && dl.kind === "custom" && (
                <Button
                  type="button"
                  size="icon"
                  variant="ghost"
                  className="h-6 w-6 shrink-0 text-muted-foreground hover:text-destructive"
                  title={t("invoices.waiveDeduction")}
                  onClick={() => void handleWaive(cell.rowId, true)}
                >
                  <X className="h-3.5 w-3.5" />
                </Button>
              )}
            </div>
            <div className="text-[10px] whitespace-nowrap text-muted-foreground">
              {t("invoices.deductionOwedShort")}{" "}
              <span dir="ltr" className="font-semibold text-foreground">
                {round2(cell.remainingBefore).toLocaleString()}
              </span>
              {" · "}
              {t("invoices.deductionRemainingShort")}{" "}
              <span dir="ltr">
                {round2(cell.remainingBefore - (cell.amount ?? 0)).toLocaleString()}
              </span>
              {dl.leftoverTo === "debt" &&
                !(isPreviewList(dl) && cell.amount === null) &&
                cell.remainingBefore - (cell.amount ?? 0) > 0.005 &&
                ` ← ${t("invoices.leftoverToDebtShort")}`}
              {cell.isManual && ` · ${t("invoices.manualBadge")}`}
            </div>
            <div className="text-[10px] whitespace-nowrap text-muted-foreground">
              {t("invoices.netSalaryLabel")}{" "}
              <span
                dir="ltr"
                className={`font-semibold ${r.net < 0 ? "text-destructive" : "text-emerald-700 dark:text-emerald-400"}`}
              >
                {round2(r.net).toLocaleString()}
              </span>
            </div>
          </>
        ) : (
          <span className="px-2 text-xs text-muted-foreground">—</span>
        )}
      </TableCell>
    );
  };

  // Every column of the salary table, in order. Order: invoices, the
  // invoices' own columns picked from the menu, the month's manual
  // columns, the total before company deductions, the deductions, then the
  // net — so the row reads total → minus deductions → what's paid. A
  // computed column sits right after the LAST column it adds up (even if
  // that one is hidden); one that uses nothing in this month goes at the end.
  type TableColumn = {
    key: string;
    head: ReactNode;
    cell: (r: SalaryRow) => ReactNode;
    // The column's heading and value in the Excel export.
    label: string;
    value: (r: SalaryRow) => unknown;
  };
  const tableColumns = ((): TableColumn[] => {
    const data = summaryQuery.data;
    if (!data) return [];
    type Slot = TableColumn & { ref: string; shown: boolean };
    const slots: Slot[] = [];
    for (const inv of data.invoices)
      slots.push({
        ref: `inv:${inv.name}`,
        shown: shown(`inv:${inv.name}`),
        key: `inv:${inv.id}`,
        label: inv.name,
        value: (r) => r.totalsByInvoice[inv.id] ?? "",
        head: (
          <TableHead className={STICKY_HEAD}>
            <SortButton sortKey={`inv:${inv.id}`} sort={sort} onSort={onSort}>
              {inv.name}
            </SortButton>
          </TableHead>
        ),
        cell: (r) => (
          <TableCell dir="ltr" className="text-xs whitespace-nowrap">
            {(r.totalsByInvoice[inv.id] ?? 0).toLocaleString()}
          </TableCell>
        ),
      });
    for (const ec of extraColumnList)
      slots.push({
        ref: `ex:${ec.invoiceName}::${ec.columnName}`,
        shown: true,
        key: `ex:${ec.key}`,
        label: `${ec.invoiceName} — ${ec.columnName}`,
        value: (r) => r.dataByInvoice[ec.invoiceId]?.[ec.columnName] ?? "",
        head: (
          <TableHead className={STICKY_HEAD}>
            <SortButton sortKey={`ex:${ec.key}`} sort={sort} onSort={onSort}>
              {ec.invoiceName} — {ec.columnName}
            </SortButton>
          </TableHead>
        ),
        cell: (r) => (
          <TableCell className="text-xs whitespace-nowrap">
            {String(r.dataByInvoice[ec.invoiceId]?.[ec.columnName] ?? "")}
          </TableCell>
        ),
      });
    for (const sc of data.summaryColumns)
      slots.push({
        ref: `sc:${sc.columnName}`,
        shown: shown(`sc:${sc.columnName}`),
        key: `sc:${sc.id}`,
        label: `${sc.columnName} (${roleSign(sc.role)})`,
        value: (r) => r.summaryValues[sc.id] ?? "",
        head: (
          <TableHead className={STICKY_HEAD}>
            <div className="flex items-center gap-1">
              <SortButton sortKey={`sc:${sc.id}`} sort={sort} onSort={onSort}>
                {sc.columnName}
                <span className={sc.role === "deduction" ? "text-destructive" : "text-emerald-600"}>
                  ({roleSign(sc.role)})
                </span>
              </SortButton>
              {canEdit && (
                <DropdownMenu>
                  <DropdownMenuTrigger asChild>
                    <Button size="icon" variant="ghost" className="h-6 w-6">
                      <MoreVertical className="h-3.5 w-3.5" />
                    </Button>
                  </DropdownMenuTrigger>
                  <DropdownMenuContent align="end">
                    <DropdownMenuItem onClick={() => setFillColumn(sc)}>
                      <Pencil className="h-3.5 w-3.5" />
                      {t("invoices.fillColumnButton")}
                    </DropdownMenuItem>
                    <DropdownMenuItem onClick={() => handleSummaryRoleToggle(sc)}>
                      {sc.role === "addition"
                        ? t("invoices.switchToDeduction")
                        : t("invoices.switchToAddition")}
                    </DropdownMenuItem>
                    <DropdownMenuItem
                      onClick={() => setDeletingColumn(sc)}
                      className="text-destructive focus:text-destructive"
                    >
                      <Trash2 className="h-3.5 w-3.5" />
                      {t("admin.delete")}
                    </DropdownMenuItem>
                  </DropdownMenuContent>
                </DropdownMenu>
              )}
            </div>
            {sc.note && (
              <div className="text-[10px] font-normal text-muted-foreground">{sc.note}</div>
            )}
          </TableHead>
        ),
        cell: (r) => (
          <TableCell className="p-1">
            <SummaryValueCell
              // Re-seeded whenever the saved value changes (a bulk fill, or
              // another edit).
              key={`${r.key}:${sc.id}:${r.summaryValues[sc.id] ?? ""}`}
              initial={r.summaryValues[sc.id]}
              canEdit={canEdit}
              onSave={(value) => handleSummaryCellSave(sc.id, r.key, value)}
            />
          </TableCell>
        ),
      });
    if (appliedLists.length > 0)
      slots.push({
        ref: "gross",
        shown: shown("gross"),
        key: "gross",
        label: t("invoices.grossSalaryLabel"),
        value: (r) => r.grandTotal,
        head: (
          <TableHead className={STICKY_HEAD}>
            <SortButton sortKey="gross" sort={sort} onSort={onSort}>
              {t("invoices.grossSalaryLabel")}
            </SortButton>
          </TableHead>
        ),
        cell: (r) => (
          <TableCell className="text-xs font-semibold whitespace-nowrap" dir="ltr">
            {r.grandTotal.toLocaleString()}
          </TableCell>
        ),
      });
    for (const dl of appliedLists)
      slots.push({
        ref: `ded:${dl.id}`,
        shown: shown(`ded:${dl.id}`),
        key: `ded:${dl.id}`,
        label: `${dl.name} (−)`,
        value: (r) => r.deductions[dl.id]?.amount ?? "",
        head: (
          <TableHead className={STICKY_HEAD}>
            <SortButton sortKey={`ded:${dl.id}`} sort={sort} onSort={onSort}>
              {dl.name}
              <span className="text-destructive">(−)</span>
              {dl.percent !== null && dl.percent !== 0 && (
                <span className="font-normal text-muted-foreground">{dl.percent}%</span>
              )}
            </SortButton>
          </TableHead>
        ),
        cell: (r) => deductionCell(r, dl),
      });
    slots.push({
      ref: "net",
      shown: shown("net"),
      key: "net",
      label: t("invoices.netSalaryLabel"),
      value: (r) => r.net,
      head: (
        <TableHead className={STICKY_HEAD}>
          <SortButton sortKey="net" sort={sort} onSort={onSort}>
            {t("invoices.netSalaryLabel")}
          </SortButton>
        </TableHead>
      ),
      cell: (r) => (
        <TableCell
          className={`text-xs font-bold whitespace-nowrap ${r.net < 0 ? "text-destructive" : ""}`}
          dir="ltr"
        >
          {r.net.toLocaleString()}
          {r.net < 0 && deductionsQuery.data?.carryovers[r.key] !== undefined && (
            <div className="text-[10px] font-normal text-amber-700 dark:text-amber-500">
              {t("invoices.recordedAsDebt")}
            </div>
          )}
        </TableCell>
      ),
    });
    const carriedSlot = (
      ref: string,
      label: string,
    ): TableColumn & { ref: string; shown: boolean } => ({
      ref,
      shown: shown(ref),
      key: ref,
      label,
      value: (r) => rowCarriedOf(r, ref),
      head: (
        <TableHead className={STICKY_HEAD}>
          <SortButton sortKey={ref} sort={sort} onSort={onSort}>
            {label}
          </SortButton>
        </TableHead>
      ),
      cell: (r) => {
        const v = rowCarriedOf(r, ref);
        return (
          <TableCell
            className={`text-xs whitespace-nowrap ${v > 0 ? "font-semibold text-amber-700 dark:text-amber-500" : "text-muted-foreground"}`}
            dir="ltr"
          >
            {v.toLocaleString()}
          </TableCell>
        );
      },
    });
    // Lists whose leftover stays on them: what's left of each, and of all.
    for (const dl of sameModeLists)
      slots.push(carriedSlot(`car:ded:${dl.id}`, `${t("invoices.carriedPrefix")} ${dl.name}`));
    if (sameModeLists.length > 0) slots.push(carriedSlot("carried", t("invoices.carriedColumn")));
    // Lists whose leftover moves to the debts: one pair for all of them —
    // what was owed on them, and what moved to the debts (with a negative
    // salary).
    if (debtModeLists.length > 0)
      slots.push(carriedSlot("debtTotal", t("invoices.debtTotalColumn")));
    slots.push(carriedSlot("debtMoved", t("invoices.debtMovedColumn")));
    slots.push(carriedSlot("owedTotal", t("invoices.owedTotalColumn")));

    const computedCol = (c: ComputedColumn): TableColumn => ({
      key: `cmp:${c.id}`,
      label: c.name,
      value: (r) => computedValue(r, c),
      head: (
        <TableHead className={STICKY_HEAD}>
          <div className="flex items-center gap-1">
            <SortButton sortKey={`cmp:${c.id}`} sort={sort} onSort={onSort}>
              <Sigma className="h-3 w-3 text-primary" />
              {c.name}
            </SortButton>
            <Button
              size="icon"
              variant="ghost"
              className="h-6 w-6"
              title={t("invoices.computedEdit")}
              onClick={() => setComputedDialog({ open: true, column: c })}
            >
              <Pencil className="h-3 w-3" />
            </Button>
          </div>
        </TableHead>
      ),
      cell: (r: SalaryRow) => {
        const v = computedValue(r, c);
        return (
          <TableCell
            dir="ltr"
            className={`bg-primary/5 text-xs font-semibold whitespace-nowrap ${v < 0 ? "text-destructive" : ""}`}
          >
            {v.toLocaleString()}
          </TableCell>
        );
      },
    });

    // Where each computed column goes: after its last part's slot.
    const anchored = new Map<number, ComputedColumn[]>();
    const atEnd: ComputedColumn[] = [];
    for (const c of shownComputed) {
      const refs = new Set(c.parts.map((p) => p.ref));
      let at = -1;
      slots.forEach((sl, i) => {
        if (refs.has(sl.ref)) at = i;
      });
      if (at < 0) atEnd.push(c);
      else anchored.set(at, [...(anchored.get(at) ?? []), c]);
    }
    const out: TableColumn[] = [];
    slots.forEach((sl, i) => {
      if (sl.shown) out.push(sl);
      for (const c of anchored.get(i) ?? []) out.push(computedCol(c));
    });
    for (const c of atEnd) out.push(computedCol(c));
    return out;
  })();

  // Publishing the table as the month's report (see PublishReportDialog).
  const [publishOpen, setPublishOpen] = useState(false);
  const uploadReportFn = useServerFn(uploadReport);
  const setSheetLinkFn = useServerFn(setSheetSalaryLink);
  const syncSheetFn = useServerFn(syncSalarySheet);
  const dispatchPush = usePushDispatch();

  // The month's report sheet linked to this page, if any — kept in step
  // with the table below. `supported` is false until the database has the
  // salary_link column.
  const linkKey = ["salary-report-link", companyId, month, year];
  const linkQuery = useQuery({
    queryKey: linkKey,
    queryFn: async (): Promise<{
      supported: boolean;
      sheet: { id: string; link: SalaryLink } | null;
    }> => {
      const { data: rep, error: repErr } = await supabase
        .from("reports")
        .select("id")
        .eq("company_id", companyId)
        .eq("month", Number(month))
        .eq("year", Number(year))
        .is("day", null)
        .maybeSingle();
      if (repErr) throw repErr;
      if (!rep) {
        // Still checks the column exists, so the dialog can offer linking.
        const { error } = await supabase.from("report_sheets").select("salary_link").limit(1);
        return { supported: !error, sheet: null };
      }
      const { data, error } = await supabase
        .from("report_sheets")
        .select("id, salary_link")
        .eq("report_id", rep.id)
        .not("salary_link", "is", null)
        .order("created_at", { ascending: false })
        .limit(1);
      if (error) return { supported: false, sheet: null };
      const row = data?.[0];
      return {
        supported: true,
        sheet: row ? { id: row.id, link: row.salary_link as unknown as SalaryLink } : null,
      };
    },
  });
  const linkedSheet = linkQuery.data?.sheet ?? null;
  // Only an editor who sees every rider keeps the link in step (a staff
  // account limited to some riders would drop the rest from the report).
  const canSyncLink = canEdit && showUserFilter;

  // A rider's row for the report, from column keys — whether or not the
  // column is shown in the table right now.
  const linkCellValue = (r: SalaryRow, key: string, computed: ComputedColumn[]): unknown => {
    if (key.startsWith("cmp:")) {
      const c =
        computed.find((x) => x.id === key.slice(4)) ??
        view.computed.find((x) => x.id === key.slice(4));
      return c ? computedValue(r, c) : "";
    }
    const v = sortValue(r, key);
    return v === undefined || v === null ? "" : v;
  };
  const buildReportRows = (
    rows: SalaryRow[],
    columns: { key: string; label: string }[],
    computed: ComputedColumn[],
  ) =>
    rows.map((r) => {
      const middle: Record<string, unknown> = {};
      for (const c of columns) middle[c.label] = linkCellValue(r, c.key, computed);
      return buildExportRow(
        {
          riderName: r.riderName,
          iqamaNumber: r.iqamaNumber,
          idNumber: r.idNumber,
          area: r.area,
          matchedKey: r.matchedKey ?? "",
        },
        middle,
        t,
      );
    });
  const rowsHash = (rows: Record<string, unknown>[]) => {
    const text = JSON.stringify(rows);
    let h = 5381;
    for (let i = 0; i < text.length; i++) h = ((h << 5) + h + text.charCodeAt(i)) | 0;
    return `${text.length}:${h >>> 0}`;
  };

  const handlePublish = async (input: {
    keys: string[];
    mode: "new" | "replace" | "merge";
    note: string;
    link: boolean;
  }) => {
    const columns = input.keys
      .map((k) => tableColumns.find((c) => c.key === k))
      .filter((c): c is (typeof tableColumns)[number] => !!c)
      .map((c) => ({ key: c.key, label: c.label }));
    const computed = view.computed.filter((c) => input.keys.includes(`cmp:${c.id}`));
    const rows = buildReportRows(input.link ? salaryRows : visibleRows, columns, computed);
    const headers = rows.length > 0 ? Object.keys(rows[0]) : [];
    try {
      const res = await uploadReportFn({
        data: {
          month: Number(month),
          year: Number(year),
          day: null,
          fileName: `${t("invoices.tabSalary")} — ${monthLabel(Number(month), Number(year), lang)}`,
          storagePath: null,
          headers,
          iqamaColumn: t("invoices.iqamaLabel"),
          idColumn: t("invoices.idNumberLabel"),
          nameColumn: t("admin.riderNameLabel"),
          rows,
          mode: input.mode,
          note: input.note.trim() || null,
        },
      });
      dispatchPush({ source: "report", id: res.reportId, updated: res.merged });
      notifyReportRowsChanged(queryClient, res.reportId);
      if (input.link) {
        try {
          // A linked sheet replaces any earlier link this month.
          if (linkedSheet && linkedSheet.id !== res.sheetId)
            await setSheetLinkFn({ data: { sheetId: linkedSheet.id, link: null } }).catch(
              () => undefined,
            );
          await setSheetLinkFn({
            data: { sheetId: res.sheetId, link: { columns, computed, hash: rowsHash(rows), lang } },
          });
        } catch (err) {
          toast.error(errText(err, t("invoices.publishLinkFailed")));
        }
      }
      queryClient.invalidateQueries({ queryKey: ["admin-reports-monthly"] });
      queryClient.invalidateQueries({ queryKey: ["report-sheets"] });
      await queryClient.invalidateQueries({ queryKey: linkKey });
      toast.success(`${t("invoices.publishReportDone")} (${res.count})`);
    } catch (err) {
      toast.error(errText(err, t("invoices.publishReportFailed")));
      throw err;
    }
  };

  // Keeps the linked sheet in step: whenever the rows it would carry now
  // differ from what was last written, they're re-sent after a short pause
  // (so a run of quick edits syncs once).
  const linkSyncingRef = useRef(false);
  const [linkSyncState, setLinkSyncState] = useState<"idle" | "syncing" | "error">("idle");
  const linkRows = useMemo(() => {
    if (!linkedSheet || !summaryQuery.data || !deductionsQuery.data) return null;
    const { columns, computed } = linkedSheet.link;
    return buildReportRows(salaryRows, columns, computed as ComputedColumn[]);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [linkedSheet, salaryRows, summaryQuery.data, deductionsQuery.data, view.computed, t]);
  const linkHash = useMemo(() => (linkRows ? rowsHash(linkRows) : null), [linkRows]);
  // Sends the rows to the linked sheet now. `manual`: from the "update now"
  // button — sent even if nothing seems to have changed, and says so.
  const runLinkSync = (manual: boolean) => {
    if (!linkedSheet || !linkRows || !linkHash || linkSyncingRef.current) return;
    linkSyncingRef.current = true;
    setLinkSyncState("syncing");
    const hash = linkHash;
    syncSheetFn({
      data: {
        sheetId: linkedSheet.id,
        headers: linkRows.length > 0 ? Object.keys(linkRows[0]) : [],
        iqamaColumn: t("invoices.iqamaLabel"),
        idColumn: t("invoices.idNumberLabel"),
        rows: linkRows,
        hash,
      },
    })
      .then((res) => {
        setLinkSyncState("idle");
        if (!res.synced || !res.reportId) {
          if (manual) toast.error(t("invoices.linkSyncFailed"));
          return void queryClient.invalidateQueries({ queryKey: linkKey });
        }
        queryClient.setQueryData(linkKey, {
          supported: true,
          sheet: { id: linkedSheet.id, link: { ...linkedSheet.link, hash } },
        });
        setLinkSyncedAt(new Date());
        notifyReportRowsChanged(queryClient, res.reportId);
        queryClient.invalidateQueries({ queryKey: ["admin-reports-monthly"] });
        queryClient.invalidateQueries({ queryKey: ["report-sheets"] });
        if (manual) toast.success(t("invoices.linkSyncedNow"));
      })
      .catch((err) => {
        setLinkSyncState("error");
        toast.error(errText(err, t("invoices.linkSyncFailed")));
      })
      .finally(() => {
        linkSyncingRef.current = false;
      });
  };
  const [linkSyncedAt, setLinkSyncedAt] = useState<Date | null>(null);
  useEffect(() => {
    if (!canSyncLink || !linkedSheet || !linkRows || !linkHash) return;
    if (linkedSheet.link.lang && linkedSheet.link.lang !== lang) return;
    if (summaryQuery.isFetching || deductionsQuery.isFetching) return;
    if (linkHash === linkedSheet.link.hash || linkSyncState !== "idle") return;
    // A short pause, so a run of quick edits (typing a number) syncs once.
    const timer = setTimeout(() => runLinkSync(false), 400);
    return () => clearTimeout(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [
    canSyncLink,
    linkedSheet,
    linkHash,
    summaryQuery.isFetching,
    deductionsQuery.isFetching,
    linkSyncState,
  ]);
  const handleUnlink = async () => {
    if (!linkedSheet) return;
    try {
      await setSheetLinkFn({ data: { sheetId: linkedSheet.id, link: null } });
      await queryClient.invalidateQueries({ queryKey: linkKey });
      toast.success(t("invoices.linkRemoved"));
    } catch (err) {
      toast.error(errText(err, t("invoices.linkRemoveFailed")));
    }
  };

  const handleExport = async () => {
    const data = summaryQuery.data;
    if (!data) return;
    const summaryRows = visibleRows.map((r) => {
      const middle: Record<string, unknown> = {};
      for (const c of tableColumns) middle[c.label] = c.value(r);
      if (notes[r.key]) middle[t("invoices.noteTitle")] = notes[r.key];
      return buildExportRow(
        {
          riderName: r.riderName,
          iqamaNumber: r.iqamaNumber,
          idNumber: r.idNumber,
          area: r.area,
          matchedKey: r.matchedKey ?? "",
        },
        middle,
        t,
      );
    });
    const sheets = [{ name: t("invoices.summarySheetName"), rows: summaryRows }];
    for (const inv of data.invoices) {
      const detail = await getInvoiceDetail(supabase, inv.id);
      const columnRoles: Record<string, ColumnRole> = {};
      for (const c of detail.columns) columnRoles[c.columnName] = c.role;
      const invRows = detail.rows.map((r) => {
        const middle: Record<string, unknown> = {};
        for (const c of detail.columns) middle[c.columnName] = r.data[c.columnName] ?? "";
        middle[t("invoices.totalLabel")] = computeInvoiceRowTotal(r.data, columnRoles);
        return buildExportRow(r, middle, t);
      });
      sheets.push({ name: inv.name, rows: invRows });
    }
    triggerExcelDownload(sheets, monthLabel(Number(month), Number(year), lang));
  };

  return (
    <div className="space-y-4">
      {onBack && (
        <Button variant="ghost" size="sm" onClick={onBack} className="gap-1.5">
          <ArrowRight className="h-4 w-4" />
          {t("invoices.backButton")}
        </Button>
      )}

      {summaryQuery.isLoading ? (
        <div className="flex justify-center py-10">
          <Loader2 className="h-6 w-6 animate-spin text-muted-foreground" />
        </div>
      ) : !summaryQuery.data || summaryQuery.data.rows.length === 0 ? (
        <Card>
          <CardContent className="py-8 text-center text-sm text-muted-foreground">
            {t("invoices.monthSummaryEmpty")}
          </CardContent>
        </Card>
      ) : (
        (() => {
          const data = summaryQuery.data!;
          return (
            <>
              {data.invoiceStats.length > 0 && (
                <Card>
                  <CardHeader>
                    <CardTitle className="text-base">{t("invoices.statsTitle")}</CardTitle>
                  </CardHeader>
                  <CardContent className="space-y-4">
                    <StatGroup title={t("invoices.statsInvoicesGroup")}>
                      {data.invoiceStats.map((s) => (
                        <StatTile key={s.id} label={s.name} value={s.total} />
                      ))}
                      <StatTile
                        label={t("invoices.statsInvoicesTotal")}
                        value={quickTotals.invoicesTotal}
                        strong
                      />
                    </StatGroup>
                    {(data.summaryColumns.length > 0 || appliedLists.length > 0) && (
                      <StatGroup title={t("invoices.statsAdjustmentsGroup")}>
                        {data.summaryColumns.map((sc) => (
                          <StatTile
                            key={sc.id}
                            label={`${sc.columnName} (${roleSign(sc.role)})`}
                            value={quickTotals.summaryTotals[sc.id] ?? 0}
                            tone={sc.role === "deduction" ? "deduct" : "add"}
                            split={
                              sc.role === "deduction"
                                ? splitOf(
                                    quickTotals.summaryTotals[sc.id] ?? 0,
                                    quickTotals.carried[`sc:${sc.id}`] ?? 0,
                                  )
                                : undefined
                            }
                          />
                        ))}
                        {appliedLists.map((l) => (
                          <StatTile
                            key={`ded-${l.id}`}
                            label={`${l.name} (−)`}
                            value={deductionTotals[l.id] ?? 0}
                            tone="deduct"
                            split={splitOf(
                              deductionTotals[l.id] ?? 0,
                              quickTotals.carried[`ded:${l.id}`] ?? 0,
                            )}
                          />
                        ))}
                      </StatGroup>
                    )}
                    <StatGroup title={t("invoices.statsTotalsGroup")}>
                      {quickTotals.manualAdditions !== 0 && (
                        <StatTile
                          label={t("invoices.statsAdditionsTotal")}
                          value={quickTotals.manualAdditions}
                          tone="add"
                        />
                      )}
                      <StatTile
                        label={t("invoices.statsDeductionsTotal")}
                        value={quickTotals.allDeductions}
                        tone="deduct"
                        split={splitOf(
                          quickTotals.allDeductions,
                          quickTotals.allDeductions - quickTotals.collectedDeductions,
                        )}
                      />
                      <StatTile label={t("invoices.statsNetTotal")} value={quickTotals.net} />
                      {quickTotals.carriedTotal > 0 && (
                        <StatTile
                          label={t("invoices.statsCarriedTotal")}
                          value={quickTotals.carriedTotal}
                          tone="deduct"
                        />
                      )}
                      <StatTile
                        label={t("invoices.statsPaidNet")}
                        value={quickTotals.paidNet}
                        strong
                      />
                    </StatGroup>
                  </CardContent>
                </Card>
              )}

              {(deductionsQuery.data?.lists ?? []).length > 0 && (
                <Card>
                  <CardHeader className="p-0">
                    <button
                      type="button"
                      onClick={() => setDeductionsOpen((o) => !o)}
                      aria-expanded={deductionsOpen}
                      className="flex w-full items-start justify-between gap-3 rounded-xl p-6 text-start transition-colors hover:bg-accent/40"
                    >
                      <div className="space-y-1.5">
                        <CardTitle className="flex items-center gap-2 text-base">
                          <MinusCircle className="h-4 w-4 text-destructive" />
                          {t("invoices.monthDeductionsTitle")}
                          <Badge variant="secondary" className="font-normal">
                            {t("invoices.deductionAppliedBadge")}{" "}
                            {deductionsQuery.data!.lists.filter((l) => l.applied).length} /{" "}
                            {deductionsQuery.data!.lists.length}
                          </Badge>
                        </CardTitle>
                        <CardDescription>{t("invoices.monthDeductionsDesc")}</CardDescription>
                      </div>
                      <ChevronDown
                        className={`mt-1 h-5 w-5 shrink-0 text-muted-foreground transition-transform duration-200 ${
                          deductionsOpen ? "rotate-180" : ""
                        }`}
                      />
                    </button>
                  </CardHeader>
                  <CardContent className={`space-y-2 ${deductionsOpen ? "" : "hidden"}`}>
                    {deductionsQuery.data!.lists.map((l) => (
                      <MonthDeductionControl
                        key={`${l.id}:${l.applied}:${l.percent ?? ""}`}
                        list={l}
                        canEdit={canEdit}
                        onApply={(p) => handleApplyDeduction(l.id, p)}
                        onPreview={() => handleApplyDeduction(l.id, 0)}
                        onRemove={() => handleRemoveDeduction(l.id)}
                        t={t}
                      />
                    ))}
                  </CardContent>
                </Card>
              )}

              <Card>
                <CardHeader className="flex flex-row flex-wrap items-center justify-between gap-2 space-y-0">
                  <div>
                    <CardTitle className="flex items-center gap-2 text-base">
                      {t("invoices.monthSummaryTitle")}
                      <RiderCount shown={visibleRows.length} t={t} />
                    </CardTitle>
                    <CardDescription>{t("invoices.monthSummaryDesc")}</CardDescription>
                  </div>
                  <div className="flex flex-wrap items-center gap-2">
                    <div className="relative">
                      <Search className="pointer-events-none absolute start-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-muted-foreground" />
                      <Input
                        value={search}
                        onChange={(e) => setSearch(e.target.value)}
                        placeholder={t("invoices.searchPlaceholder")}
                        className="h-8 w-56 ps-8 text-xs"
                      />
                    </div>
                    <Label className="flex cursor-pointer items-center gap-1.5 rounded-md border px-2.5 py-1.5 text-xs font-normal">
                      <Checkbox
                        checked={negativeOnly}
                        onCheckedChange={(v) => setNegativeOnly(!!v)}
                      />
                      {t("invoices.negativeOnly")}
                      {negativeCount > 0 && (
                        <Badge variant="destructive" className="h-4 px-1 text-[10px]">
                          {negativeCount}
                        </Badge>
                      )}
                    </Label>
                    {areas.length > 0 && (
                      <AreaFilterPicker
                        areas={areas}
                        selected={areaFilter}
                        onChange={setAreaFilter}
                        t={t}
                      />
                    )}
                    {showUserFilter && (
                      <UserFilterPicker
                        onPickAreas={(a) => setAreaFilter(a ? new Set(a) : new Set())}
                        t={t}
                      />
                    )}
                    <DropdownMenu>
                      <DropdownMenuTrigger asChild>
                        <Button size="sm" variant="outline" className="gap-1.5">
                          <Columns3 className="h-3.5 w-3.5" />
                          {t("invoices.columnsButton")}
                          {hiddenCount > 0 && (
                            <Badge variant="secondary" className="h-4 px-1 text-[10px]">
                              −{hiddenCount}
                            </Badge>
                          )}
                        </Button>
                      </DropdownMenuTrigger>
                      <DropdownMenuContent
                        align="end"
                        className="max-h-[70vh] w-72 overflow-y-auto"
                      >
                        {hiddenCount > 0 && (
                          <>
                            <DropdownMenuItem
                              onSelect={(e) => e.preventDefault()}
                              onClick={() => updateView((prev) => ({ ...prev, hidden: [] }))}
                            >
                              {t("invoices.columnsShowAll")}
                            </DropdownMenuItem>
                            <DropdownMenuSeparator />
                          </>
                        )}
                        <DropdownMenuLabel className="text-xs">
                          {t("invoices.columnsInvoicesGroup")}
                        </DropdownMenuLabel>
                        {[...new Set(data.invoices.map((i) => i.name))].map((name) => (
                          <DropdownMenuCheckboxItem
                            key={`inv:${name}`}
                            checked={shown(`inv:${name}`)}
                            onSelect={(e) => e.preventDefault()}
                            onCheckedChange={(v) => toggleShown(`inv:${name}`, !!v)}
                          >
                            {name}
                          </DropdownMenuCheckboxItem>
                        ))}
                        {(data.summaryColumns.length > 0 || appliedLists.length > 0) && (
                          <>
                            <DropdownMenuSeparator />
                            <DropdownMenuLabel className="text-xs">
                              {t("invoices.columnsAdjustmentsGroup")}
                            </DropdownMenuLabel>
                            {[...new Set(data.summaryColumns.map((c) => c.columnName))].map(
                              (name) => (
                                <DropdownMenuCheckboxItem
                                  key={`sc:${name}`}
                                  checked={shown(`sc:${name}`)}
                                  onSelect={(e) => e.preventDefault()}
                                  onCheckedChange={(v) => toggleShown(`sc:${name}`, !!v)}
                                >
                                  {name}
                                </DropdownMenuCheckboxItem>
                              ),
                            )}
                            {appliedLists.map((l) => (
                              <DropdownMenuCheckboxItem
                                key={`ded:${l.id}`}
                                checked={shown(`ded:${l.id}`)}
                                onSelect={(e) => e.preventDefault()}
                                onCheckedChange={(v) => toggleShown(`ded:${l.id}`, !!v)}
                              >
                                {l.name} (−)
                              </DropdownMenuCheckboxItem>
                            ))}
                          </>
                        )}
                        <DropdownMenuSeparator />
                        <DropdownMenuLabel className="text-xs">
                          {t("invoices.columnsTotalsGroup")}
                        </DropdownMenuLabel>
                        {appliedLists.length > 0 && (
                          <DropdownMenuCheckboxItem
                            checked={shown("gross")}
                            onSelect={(e) => e.preventDefault()}
                            onCheckedChange={(v) => toggleShown("gross", !!v)}
                          >
                            {t("invoices.grossSalaryLabel")}
                          </DropdownMenuCheckboxItem>
                        )}
                        <DropdownMenuCheckboxItem
                          checked={shown("net")}
                          onSelect={(e) => e.preventDefault()}
                          onCheckedChange={(v) => toggleShown("net", !!v)}
                        >
                          {t("invoices.netSalaryLabel")}
                        </DropdownMenuCheckboxItem>
                        {sameModeLists.map((l) => (
                          <DropdownMenuCheckboxItem
                            key={`car:ded:${l.id}`}
                            checked={shown(`car:ded:${l.id}`)}
                            onSelect={(e) => e.preventDefault()}
                            onCheckedChange={(v) => toggleShown(`car:ded:${l.id}`, !!v)}
                          >
                            {t("invoices.carriedPrefix")} {l.name}
                          </DropdownMenuCheckboxItem>
                        ))}
                        {sameModeLists.length > 0 && (
                          <DropdownMenuCheckboxItem
                            checked={shown("carried")}
                            onSelect={(e) => e.preventDefault()}
                            onCheckedChange={(v) => toggleShown("carried", !!v)}
                          >
                            {t("invoices.carriedColumn")}
                          </DropdownMenuCheckboxItem>
                        )}
                        {debtModeLists.length > 0 && (
                          <DropdownMenuCheckboxItem
                            checked={shown("debtTotal")}
                            onSelect={(e) => e.preventDefault()}
                            onCheckedChange={(v) => toggleShown("debtTotal", !!v)}
                          >
                            {t("invoices.debtTotalColumn")}
                          </DropdownMenuCheckboxItem>
                        )}
                        <DropdownMenuCheckboxItem
                          checked={shown("debtMoved")}
                          onSelect={(e) => e.preventDefault()}
                          onCheckedChange={(v) => toggleShown("debtMoved", !!v)}
                        >
                          {t("invoices.debtMovedColumn")}
                        </DropdownMenuCheckboxItem>
                        <DropdownMenuCheckboxItem
                          checked={shown("owedTotal")}
                          onSelect={(e) => e.preventDefault()}
                          onCheckedChange={(v) => toggleShown("owedTotal", !!v)}
                        >
                          {t("invoices.owedTotalColumn")}
                        </DropdownMenuCheckboxItem>
                        <DropdownMenuSeparator />
                        <DropdownMenuLabel className="text-xs">
                          {t("invoices.columnsComputedGroup")}
                        </DropdownMenuLabel>
                        {view.computed.map((c) => (
                          <div key={c.id} className="flex items-center">
                            <DropdownMenuCheckboxItem
                              className="flex-1"
                              checked={shown(`cmp:${c.id}`)}
                              onSelect={(e) => e.preventDefault()}
                              onCheckedChange={(v) => toggleShown(`cmp:${c.id}`, !!v)}
                            >
                              {c.name}
                            </DropdownMenuCheckboxItem>
                            <Button
                              size="icon"
                              variant="ghost"
                              className="h-7 w-7 shrink-0"
                              title={t("invoices.computedEdit")}
                              onClick={() => setComputedDialog({ open: true, column: c })}
                            >
                              <Pencil className="h-3.5 w-3.5" />
                            </Button>
                          </div>
                        ))}
                        <DropdownMenuItem
                          onClick={() => setComputedDialog({ open: true, column: null })}
                        >
                          <Sigma className="h-3.5 w-3.5" />
                          {t("invoices.computedAddButton")}
                        </DropdownMenuItem>
                        {data.availableColumns.length > 0 && (
                          <>
                            <DropdownMenuSeparator />
                            <DropdownMenuLabel className="text-xs">
                              {t("invoices.columnsExtraGroup")}
                            </DropdownMenuLabel>
                          </>
                        )}
                        {data.availableColumns.map((c) => {
                          const key = `${c.invoiceId}::${c.columnName}`;
                          return (
                            <DropdownMenuCheckboxItem
                              key={key}
                              checked={extraColumns.has(key)}
                              onSelect={(e) => e.preventDefault()}
                              onCheckedChange={(v) =>
                                setExtraColumns((prev) => {
                                  const next = new Set(prev);
                                  if (v) next.add(key);
                                  else next.delete(key);
                                  return next;
                                })
                              }
                            >
                              {c.invoiceName} — {c.columnName}
                            </DropdownMenuCheckboxItem>
                          );
                        })}
                      </DropdownMenuContent>
                    </DropdownMenu>
                    {canEdit && (
                      <Button
                        size="sm"
                        variant="outline"
                        className="gap-1.5"
                        onClick={() => setAddColumnOpen(true)}
                      >
                        <Plus className="h-3.5 w-3.5" />
                        {t("invoices.addColumnButton")}
                      </Button>
                    )}
                    <Button size="sm" variant="outline" onClick={handleExport} className="gap-1.5">
                      <Download className="h-3.5 w-3.5" />
                      {t("invoices.exportButton")}
                    </Button>
                    {canEdit && (
                      <Button
                        size="sm"
                        variant="outline"
                        onClick={() => setPublishOpen(true)}
                        className="gap-1.5"
                      >
                        <Upload className="h-3.5 w-3.5" />
                        {t("invoices.publishReportButton")}
                      </Button>
                    )}
                    {linkedSheet && (
                      <span className="inline-flex items-center gap-1.5 rounded-md border border-emerald-300 bg-emerald-50 px-2 py-1 text-[11px] text-emerald-800 dark:border-emerald-800 dark:bg-emerald-950/40 dark:text-emerald-300">
                        {linkSyncState === "syncing" ? (
                          <Loader2 className="h-3 w-3 animate-spin" />
                        ) : (
                          <Upload className="h-3 w-3" />
                        )}
                        {linkSyncState === "error"
                          ? t("invoices.linkSyncError")
                          : linkSyncState === "syncing"
                            ? t("invoices.linkSyncing")
                            : t("invoices.linkActive")}
                        {linkSyncedAt && linkSyncState === "idle" && (
                          <span dir="ltr" className="opacity-75">
                            {linkSyncedAt.toLocaleTimeString()}
                          </span>
                        )}
                        {canSyncLink && (
                          <>
                            <button
                              type="button"
                              className="ms-1 underline underline-offset-2 disabled:opacity-50"
                              disabled={linkSyncState === "syncing"}
                              onClick={() => runLinkSync(true)}
                            >
                              {t("invoices.linkSyncNow")}
                            </button>
                            <button
                              type="button"
                              className="underline underline-offset-2"
                              onClick={handleUnlink}
                            >
                              {t("invoices.linkRemove")}
                            </button>
                          </>
                        )}
                      </span>
                    )}
                  </div>
                </CardHeader>
                <CardContent className="space-y-2">
                  <p className="text-[11px] text-muted-foreground">
                    {t("invoices.summaryReadOnlyNotice")} {t("invoices.negativeCarryNotice")}
                  </p>
                  {(selectedRows.size > 0 || excludedRows.size > 0) && (
                    <div className="flex flex-wrap items-center gap-2 rounded-md bg-muted px-2.5 py-2">
                      {selectedRows.size > 0 && (
                        <>
                          <span className="text-xs text-muted-foreground">
                            {selectedRows.size} ✓
                          </span>
                          <Button
                            size="sm"
                            variant="outline"
                            className="h-7 text-xs"
                            onClick={() => {
                              setExcludedRows((prev) => new Set([...prev, ...selectedRows]));
                              setSelectedRows(new Set());
                            }}
                          >
                            {t("invoices.excludeSelectedButton")}
                          </Button>
                        </>
                      )}
                      {excludedRows.size > 0 && (
                        <Button
                          size="sm"
                          variant="ghost"
                          className="h-7 text-xs"
                          onClick={() => setExcludedRows(new Set())}
                        >
                          {t("invoices.restoreExcludedButton")} ({excludedRows.size})
                        </Button>
                      )}
                    </div>
                  )}
                  {visibleRows.length === 0 ? (
                    <p className="text-sm text-muted-foreground">{t("invoices.noRowsYet")}</p>
                  ) : (
                    <div className="max-h-[65vh] overflow-auto rounded-md border">
                      <Table wrapperClassName="overflow-visible" className={GRID_TABLE}>
                        <TableHeader>
                          <TableRow>
                            <TableHead className={STICKY_CORNER_CHECK}>
                              <Checkbox
                                checked={
                                  visibleRows.length > 0 &&
                                  visibleRows.every((r) => selectedRows.has(r.key))
                                }
                                onCheckedChange={(v) =>
                                  setSelectedRows(
                                    v ? new Set(visibleRows.map((r) => r.key)) : new Set(),
                                  )
                                }
                              />
                            </TableHead>
                            <TableHead className={STICKY_CORNER_NAME}>
                              <SortButton sortKey="name" sort={sort} onSort={onSort}>
                                {t("admin.riderNameLabel")}
                              </SortButton>
                            </TableHead>
                            {tableColumns.map((c) => (
                              <Fragment key={c.key}>{c.head}</Fragment>
                            ))}
                          </TableRow>
                        </TableHeader>
                        <TableBody>
                          {visibleRows.map((r) => (
                            <TableRow
                              key={r.key}
                              data-state={selectedRows.has(r.key) ? "selected" : undefined}
                              className={r.net < 0 ? NEGATIVE_BG : undefined}
                            >
                              <TableCell
                                className={
                                  r.net < 0
                                    ? STICKY_CHECK_COL.replace("bg-background", NEGATIVE_STICKY_BG)
                                    : STICKY_CHECK_COL
                                }
                              >
                                <Checkbox
                                  checked={selectedRows.has(r.key)}
                                  onCheckedChange={(v) =>
                                    setSelectedRows((prev) => {
                                      const next = new Set(prev);
                                      if (v) next.add(r.key);
                                      else next.delete(r.key);
                                      return next;
                                    })
                                  }
                                />
                              </TableCell>
                              <TableCell
                                className={`${
                                  r.net < 0
                                    ? STICKY_NAME_COL.replace("bg-background", NEGATIVE_STICKY_BG)
                                    : STICKY_NAME_COL
                                } text-xs font-medium whitespace-nowrap`}
                              >
                                {r.riderName ?? (
                                  <Badge variant="outline" className="whitespace-nowrap">
                                    {t("invoices.unmatchedLabel")}: {r.matchedKey}
                                  </Badge>
                                )}
                                <RiderNoteButton
                                  note={notes[r.key]}
                                  riderLabel={r.riderName ?? r.matchedKey ?? ""}
                                  canEdit={canEdit}
                                  onSave={(n) => handleNoteSave(r.key, n)}
                                  t={t}
                                />
                                <IdentitySubtext
                                  iqamaNumber={r.iqamaNumber}
                                  idNumber={r.idNumber}
                                  area={r.area}
                                  t={t}
                                />
                              </TableCell>
                              {tableColumns.map((c) => (
                                <Fragment key={c.key}>{c.cell(r)}</Fragment>
                              ))}
                            </TableRow>
                          ))}
                        </TableBody>
                      </Table>
                    </div>
                  )}
                </CardContent>
              </Card>
            </>
          );
        })()
      )}

      <PublishReportDialog
        open={publishOpen}
        onOpenChange={setPublishOpen}
        columns={tableColumns.map((c) => ({ key: c.key, label: c.label }))}
        riderCount={visibleRows.length}
        allRiderCount={salaryRows.length}
        canLink={canSyncLink && !!linkQuery.data?.supported}
        periodLabel={monthLabel(Number(month), Number(year), lang)}
        t={t}
        onPublish={handlePublish}
      />

      <AddColumnDialog
        open={addColumnOpen}
        onOpenChange={setAddColumnOpen}
        onSubmit={handleAddSummaryColumn}
        selectedCount={selectedRows.size}
        allowIgnore={false}
        t={t}
      />

      <ComputedColumnDialog
        open={computedDialog.open}
        initial={computedDialog.column}
        options={computedOptions}
        onOpenChange={(open) => setComputedDialog((d) => ({ ...d, open }))}
        onSave={saveComputed}
        onDelete={deleteComputed}
        t={t}
      />

      <FillColumnDialog
        columnName={fillColumn?.columnName ?? null}
        onOpenChange={(v) => !v && setFillColumn(null)}
        onSubmit={handleFillSummaryColumn}
        selectedCount={selectedRows.size}
        t={t}
      />

      <AlertDialog open={!!deletingColumn} onOpenChange={(v) => !v && setDeletingColumn(null)}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>
              {t("invoices.deleteColumnConfirmTitle")}: {deletingColumn?.columnName}
            </AlertDialogTitle>
            <AlertDialogDescription>{t("invoices.deleteColumnConfirmDesc")}</AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>{t("admin.cancel")}</AlertDialogCancel>
            <AlertDialogAction
              className="bg-destructive text-destructive-foreground hover:bg-destructive/90"
              onClick={handleDeleteSummaryColumn}
            >
              {t("admin.delete")}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}
