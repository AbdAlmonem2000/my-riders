import { useServerFn } from "@tanstack/react-start";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useMemo, useRef, useState } from "react";
import { toast } from "sonner";
import {
  ArrowRight,
  Columns3,
  Download,
  Loader2,
  MinusCircle,
  MoreVertical,
  Pencil,
  Plus,
  Search,
  Trash2,
  RotateCcw,
  Undo2,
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
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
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
} from "@/components/accounts/shared";

// A salary row with this month's company deductions merged in.
type SalaryRow = MonthlySummaryRow & {
  deductions: Record<string, MonthDeductionCell>;
  // grandTotal (every invoice + the month's manual columns) minus this
  // month's company deductions — what the rider actually gets.
  net: number;
};

const NEGATIVE_BG = "bg-red-50 dark:bg-red-950/40";

const round2 = (n: number) => Math.round(n * 100) / 100;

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
  onRemove: () => Promise<void>;
  t: (key: TranslationKey) => string;
}) {
  const initial = list.applied ? list.percent : list.defaultPercent;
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
        {list.applied && (
          <Badge variant="destructive" className="ms-2 text-[10px]">
            {t("invoices.deductionAppliedBadge")}
          </Badge>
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
            ) : list.applied ? (
              t("invoices.deductionReapply")
            ) : (
              t("invoices.deductionApply")
            )}
          </Button>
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
    </div>
  );
}

export function MonthlySummaryView({
  companyId,
  month,
  year,
  canEdit,
  onBack,
  t,
  lang,
}: {
  companyId: string;
  month: string;
  year: string;
  canEdit: boolean;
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

  const handleApplyDeduction = async (listId: string, percent: number | null) => {
    try {
      await applyDeductionFn({
        data: {
          listId,
          month: Number(month),
          year: Number(year),
          percent,
          rowKeys: (summaryQuery.data?.rows ?? []).map((r) => r.key),
        },
      });
      toast.success(t("invoices.deductionAppliedToast"));
      await refreshDeductions();
    } catch (err) {
      toast.error(errText(err, t("invoices.toastCellSaveFailed")));
    }
  };

  const handleRemoveDeduction = async (listId: string) => {
    try {
      await removeDeductionFn({ data: { listId, month: Number(month), year: Number(year) } });
      await refreshDeductions();
    } catch (err) {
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
  const [selectedRows, setSelectedRows] = useState<Set<string>>(new Set());
  const [excludedRows, setExcludedRows] = useState<Set<string>>(new Set());
  const [extraColumns, setExtraColumns] = useState<Set<string>>(new Set());
  const [addColumnOpen, setAddColumnOpen] = useState(false);
  const [fillColumn, setFillColumn] = useState<MonthlySummaryManualColumn | null>(null);
  const [deletingColumn, setDeletingColumn] = useState<MonthlySummaryManualColumn | null>(null);

  // "For everyone" means every rider currently in the summary (minus any
  // excluded from view); "selected" means the ticked rows.
  const targetRowKeys = (scope: FillScope): string[] =>
    scope === "selected"
      ? [...selectedRows]
      : (summaryQuery.data?.rows ?? []).filter((r) => !excludedRows.has(r.key)).map((r) => r.key);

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

  const sortValue = (r: SalaryRow, key: string): unknown => {
    if (key === "name") return r.riderName ?? r.matchedKey;
    if (key === "net") return r.net;
    if (key.startsWith("inv:")) return r.totalsByInvoice[key.slice(4)];
    if (key.startsWith("sc:")) return r.summaryValues[key.slice(3)];
    if (key.startsWith("ded:")) return r.deductions[key.slice(4)]?.amount;
    if (key.startsWith("ex:")) {
      const [invoiceId, columnName] = key.slice(3).split("::");
      return r.dataByInvoice[invoiceId]?.[columnName];
    }
    return null;
  };

  const visibleRows = useMemo(() => {
    let rows = salaryRows.filter((r) => !excludedRows.has(r.key));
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
    return sortRows(rows, sort, sortValue);
  }, [salaryRows, excludedRows, negativeOnly, search, sort]);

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
    return {
      invoicesTotal,
      summaryTotals,
      manualAdditions,
      allDeductions: manualDeductions + listsTotal,
      net,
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

  const handleExport = async () => {
    const data = summaryQuery.data;
    if (!data) return;
    const summaryRows = visibleRows.map((r) => {
      const middle: Record<string, unknown> = {};
      for (const inv of data.invoices) middle[inv.name] = r.totalsByInvoice[inv.id] ?? "";
      for (const ec of extraColumnList) {
        middle[`${ec.invoiceName} — ${ec.columnName}`] =
          r.dataByInvoice[ec.invoiceId]?.[ec.columnName] ?? "";
      }
      for (const sc of data.summaryColumns) {
        middle[`${sc.columnName} (${roleSign(sc.role)})`] = r.summaryValues[sc.id] ?? "";
      }
      for (const dl of appliedLists) {
        middle[`${dl.name} (−)`] = r.deductions[dl.id]?.amount ?? "";
      }
      middle[t("invoices.netSalaryLabel")] = r.net;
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
                          />
                        ))}
                        {appliedLists.map((l) => (
                          <StatTile
                            key={`ded-${l.id}`}
                            label={`${l.name} (−)`}
                            value={deductionTotals[l.id] ?? 0}
                            tone="deduct"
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
                      />
                      <StatTile
                        label={t("invoices.statsNetTotal")}
                        value={quickTotals.net}
                        strong
                      />
                    </StatGroup>
                  </CardContent>
                </Card>
              )}

              {(deductionsQuery.data?.lists ?? []).length > 0 && (
                <Card>
                  <CardHeader>
                    <CardTitle className="flex items-center gap-2 text-base">
                      <MinusCircle className="h-4 w-4 text-destructive" />
                      {t("invoices.monthDeductionsTitle")}
                    </CardTitle>
                    <CardDescription>{t("invoices.monthDeductionsDesc")}</CardDescription>
                  </CardHeader>
                  <CardContent className="space-y-2">
                    {deductionsQuery.data!.lists.map((l) => (
                      <MonthDeductionControl
                        key={`${l.id}:${l.applied}:${l.percent ?? ""}`}
                        list={l}
                        canEdit={canEdit}
                        onApply={(p) => handleApplyDeduction(l.id, p)}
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
                      <RiderCount shown={visibleRows.length} total={salaryRows.length} t={t} />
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
                    <DropdownMenu>
                      <DropdownMenuTrigger asChild>
                        <Button size="sm" variant="outline" className="gap-1.5">
                          <Columns3 className="h-3.5 w-3.5" />
                          {t("invoices.extraColumnsButton")}
                        </Button>
                      </DropdownMenuTrigger>
                      <DropdownMenuContent align="end" className="max-h-80 overflow-y-auto">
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
                      <Table wrapperClassName="overflow-visible">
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
                            {data.invoices.map((inv) => (
                              <TableHead key={inv.id} className={STICKY_HEAD}>
                                <SortButton sortKey={`inv:${inv.id}`} sort={sort} onSort={onSort}>
                                  {inv.name}
                                </SortButton>
                              </TableHead>
                            ))}
                            {extraColumnList.map((ec) => (
                              <TableHead key={ec.key} className={STICKY_HEAD}>
                                <SortButton sortKey={`ex:${ec.key}`} sort={sort} onSort={onSort}>
                                  {ec.invoiceName} — {ec.columnName}
                                </SortButton>
                              </TableHead>
                            ))}
                            {data.summaryColumns.map((sc) => (
                              <TableHead key={sc.id} className={STICKY_HEAD}>
                                <div className="flex items-center gap-1">
                                  <SortButton sortKey={`sc:${sc.id}`} sort={sort} onSort={onSort}>
                                    {sc.columnName}
                                    <span
                                      className={
                                        sc.role === "deduction"
                                          ? "text-destructive"
                                          : "text-emerald-600"
                                      }
                                    >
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
                                        <DropdownMenuItem
                                          onClick={() => handleSummaryRoleToggle(sc)}
                                        >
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
                                  <div className="text-[10px] font-normal text-muted-foreground">
                                    {sc.note}
                                  </div>
                                )}
                              </TableHead>
                            ))}
                            {appliedLists.map((dl) => (
                              <TableHead key={dl.id} className={STICKY_HEAD}>
                                <SortButton sortKey={`ded:${dl.id}`} sort={sort} onSort={onSort}>
                                  {dl.name}
                                  <span className="text-destructive">(−)</span>
                                  {dl.percent !== null && (
                                    <span className="font-normal text-muted-foreground">
                                      {dl.percent}%
                                    </span>
                                  )}
                                </SortButton>
                              </TableHead>
                            ))}
                            <TableHead className={STICKY_HEAD}>
                              <SortButton sortKey="net" sort={sort} onSort={onSort}>
                                {t("invoices.netSalaryLabel")}
                              </SortButton>
                            </TableHead>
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
                                    ? STICKY_CHECK_COL.replace("bg-background", NEGATIVE_BG)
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
                                    ? STICKY_NAME_COL.replace("bg-background", NEGATIVE_BG)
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
                              {data.invoices.map((inv) => (
                                <TableCell
                                  key={inv.id}
                                  dir="ltr"
                                  className="text-xs whitespace-nowrap"
                                >
                                  {(r.totalsByInvoice[inv.id] ?? 0).toLocaleString()}
                                </TableCell>
                              ))}
                              {extraColumnList.map((ec) => (
                                <TableCell key={ec.key} className="text-xs whitespace-nowrap">
                                  {String(r.dataByInvoice[ec.invoiceId]?.[ec.columnName] ?? "")}
                                </TableCell>
                              ))}
                              {data.summaryColumns.map((sc) => (
                                <TableCell key={sc.id} className="p-1">
                                  <SummaryValueCell
                                    // Re-seeded whenever the saved value
                                    // changes (a bulk fill, or another edit).
                                    key={`${r.key}:${sc.id}:${r.summaryValues[sc.id] ?? ""}`}
                                    initial={r.summaryValues[sc.id]}
                                    canEdit={canEdit}
                                    onSave={(value) => handleSummaryCellSave(sc.id, r.key, value)}
                                  />
                                </TableCell>
                              ))}
                              {appliedLists.map((dl) => {
                                const cell = r.deductions[dl.id];
                                return (
                                  <TableCell key={dl.id} className="p-1">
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
                                            onSave={(value) =>
                                              handleDeductionSave(cell.rowId, value ?? 0)
                                            }
                                          />
                                          {canEdit && cell.isManual && (
                                            <Button
                                              type="button"
                                              size="icon"
                                              variant="ghost"
                                              className="h-6 w-6 shrink-0 text-muted-foreground hover:text-primary"
                                              title={t("invoices.deductionBackToAuto")}
                                              onClick={() =>
                                                void handleDeductionSave(cell.rowId, null).catch(
                                                  () => undefined,
                                                )
                                              }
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
                                          {t("invoices.deductionRemainingShort")}{" "}
                                          <span dir="ltr">
                                            {round2(
                                              cell.remainingBefore - (cell.amount ?? 0),
                                            ).toLocaleString()}
                                          </span>
                                          {dl.leftoverTo === "debt" &&
                                            cell.remainingBefore - (cell.amount ?? 0) > 0.005 &&
                                            ` ← ${t("invoices.leftoverToDebtShort")}`}
                                          {cell.isManual && ` · ${t("invoices.manualBadge")}`}
                                        </div>
                                      </>
                                    ) : (
                                      <span className="px-2 text-xs text-muted-foreground">—</span>
                                    )}
                                  </TableCell>
                                );
                              })}
                              <TableCell
                                className={`text-xs font-bold whitespace-nowrap ${r.net < 0 ? "text-destructive" : ""}`}
                                dir="ltr"
                              >
                                {r.net.toLocaleString()}
                                {r.net < 0 &&
                                  deductionsQuery.data?.carryovers[r.key] !== undefined && (
                                    <div className="text-[10px] font-normal text-amber-700 dark:text-amber-500">
                                      {t("invoices.recordedAsDebt")}
                                    </div>
                                  )}
                              </TableCell>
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

      <AddColumnDialog
        open={addColumnOpen}
        onOpenChange={setAddColumnOpen}
        onSubmit={handleAddSummaryColumn}
        selectedCount={selectedRows.size}
        allowIgnore={false}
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
