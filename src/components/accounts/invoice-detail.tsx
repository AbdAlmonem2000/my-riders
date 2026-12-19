import { useServerFn } from "@tanstack/react-start";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { memo, useCallback, useMemo, useRef, useState } from "react";
import { toast } from "sonner";
import {
  ArrowRight,
  Download,
  Calculator,
  Loader2,
  MoreVertical,
  Pencil,
  Plus,
  RotateCcw,
  Search,
  Trash2,
  Upload,
} from "lucide-react";
import { supabase } from "@/integrations/supabase/client";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Checkbox } from "@/components/ui/checkbox";
import {
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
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
import { Badge } from "@/components/ui/badge";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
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
  getInvoiceDetail,
  uploadInvoiceSheet,
  deleteInvoiceSheet,
  setInvoiceColumnRole,
  setInvoiceColumnRoles,
  updateInvoiceRowData,
  addInvoiceManualColumn,
  fillInvoiceManualColumn,
  deleteInvoiceRows,
  computeInvoiceRowTotal,
  applyFormulas,
  formulaLabel,
  formulaOverrideKey,
  isFormulaOverrideKey,
  addInvoiceFormulaColumn,
  deleteInvoiceColumn,
  updateInvoiceColumn,
  type ColumnFormula,
  type FormulaOperand,
  type FormulaOp,
  type ColumnRole,
  type InvoiceRowDetail,
  type InvoiceColumnInfo,
} from "@/lib/payroll-invoices.functions";
import { monthLabel } from "@/lib/month-label";
import { numericCell } from "@/lib/reports.functions";
import { errText } from "@/lib/error-text";
import type { Lang, TranslationKey } from "@/lib/i18n";
import {
  triggerExcelDownload,
  buildExportRow,
  ColumnRolePicker,
  roleSign,
  IdentitySubtext,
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
  SortButton,
  nextSort,
  sortRows,
  type SortState,
  GRID_TABLE,
} from "@/components/accounts/shared";
import { RiderCount } from "@/components/accounts/page-header";
import { notifyPayrollChanged } from "@/components/accounts/linked-report-sync";
import { ClearFiltersButton } from "@/components/clear-filters-button";
import { usePersistentState } from "@/lib/use-persistent-state";

// Memoized: saving one cell patches only that row in the query cache, so
// every other row (hundreds of them, each full of inputs) is skipped instead
// of re-rendering the whole table after every edit.
export const InvoiceRowLine = memo(function InvoiceRowLine({
  row,
  columns,
  columnRoles,
  canEdit,
  selected,
  onToggleSelect,
  onSaveCell,
  t,
}: {
  row: InvoiceRowDetail;
  columns: InvoiceColumnInfo[];
  columnRoles: Record<string, ColumnRole>;
  canEdit: boolean;
  selected: boolean;
  onToggleSelect: (rowId: string, checked: boolean) => void;
  onSaveCell: (rowId: string, columnName: string, value: string) => void;
  t: (key: TranslationKey) => string;
}) {
  // Keyed by column name for a plain column, and by its override key (see
  // formulaOverrideKey) for a calculated one — "" there means "use the
  // formula".
  const [cellValues, setCellValues] = useState<Record<string, string>>(() => {
    const init: Record<string, string> = {};
    for (const c of columns) {
      const key = c.formula ? formulaOverrideKey(c.columnName) : c.columnName;
      init[key] = String(row.data[key] ?? "");
    }
    return init;
  });
  // The calculated cell being edited, and what it showed when focused — so
  // clicking into one and out again without changing anything never turns
  // the formula's own result into a fixed override.
  const [focused, setFocused] = useState<{ key: string; seed: string } | null>(null);

  // What the total should reflect RIGHT NOW — the saved data overlaid with
  // whatever's currently typed in the cells (even before it's blurred and
  // persisted), with every calculated column recomputed from that, so
  // editing a number updates its calculated columns and the total
  // immediately instead of waiting for the save round-trip.
  const mergedData = useMemo(
    () => applyFormulas({ ...row.data, ...cellValues }, columns),
    [row.data, cellValues, columns],
  );
  const total = useMemo(
    () => computeInvoiceRowTotal(mergedData, columnRoles),
    [mergedData, columnRoles],
  );

  const save = (key: string, value: string) => {
    const original = String(row.data[key] ?? "");
    if (value === original) return;
    onSaveCell(row.id, key, value);
  };

  const handleFormulaFocus = (columnName: string) => {
    const key = formulaOverrideKey(columnName);
    const current = cellValues[key] ?? "";
    const seed =
      current !== ""
        ? current
        : mergedData[columnName] === undefined
          ? ""
          : String(mergedData[columnName]);
    setCellValues((prev) => ({ ...prev, [key]: seed }));
    setFocused({ key, seed });
  };

  const handleFormulaBlur = (columnName: string) => {
    const key = formulaOverrideKey(columnName);
    const value = (cellValues[key] ?? "").trim();
    const unchanged = focused?.key === key && value === focused.seed.trim();
    setFocused(null);
    if (unchanged) {
      // Back to whatever was saved — the formula itself when there's no
      // override yet.
      setCellValues((prev) => ({ ...prev, [key]: String(row.data[key] ?? "") }));
      return;
    }
    setCellValues((prev) => ({ ...prev, [key]: value }));
    save(key, value);
  };

  const resetOverride = (columnName: string) => {
    const key = formulaOverrideKey(columnName);
    setCellValues((prev) => ({ ...prev, [key]: "" }));
    save(key, "");
  };

  return (
    <TableRow data-state={selected ? "selected" : undefined}>
      <TableCell className={STICKY_CHECK_COL}>
        <Checkbox checked={selected} onCheckedChange={(v) => onToggleSelect(row.id, !!v)} />
      </TableCell>
      <TableCell className={`${STICKY_NAME_COL} text-xs font-medium whitespace-nowrap`}>
        {row.riderName ?? (
          <Badge variant="outline" className="whitespace-nowrap">
            {t("invoices.unmatchedLabel")}: {row.matchedKey}
          </Badge>
        )}
        <IdentitySubtext
          iqamaNumber={row.iqamaNumber}
          idNumber={row.idNumber}
          area={row.area}
          t={t}
        />
      </TableCell>
      {columns.map((c) => {
        if (c.formula) {
          const key = formulaOverrideKey(c.columnName);
          const isFocused = focused?.key === key;
          const overridden = !isFocused && (cellValues[key] ?? "") !== "";
          const computed = mergedData[c.columnName];
          const shown = isFocused
            ? (cellValues[key] ?? "")
            : computed === undefined
              ? ""
              : Number(computed).toLocaleString();
          if (!canEdit) {
            return (
              <TableCell
                key={c.columnName}
                className={
                  "px-2 text-xs font-medium whitespace-nowrap " +
                  (overridden ? "bg-amber-100 dark:bg-amber-950/40" : "bg-muted/40")
                }
                dir="ltr"
              >
                {shown || "—"}
              </TableCell>
            );
          }
          return (
            <TableCell key={c.columnName} className="p-1">
              <div className="flex items-center gap-1">
                <Input
                  value={shown}
                  placeholder="—"
                  onFocus={() => handleFormulaFocus(c.columnName)}
                  onChange={(e) => setCellValues((prev) => ({ ...prev, [key]: e.target.value }))}
                  onBlur={() => handleFormulaBlur(c.columnName)}
                  title={
                    overridden ? t("invoices.formulaOverrideHint") : t("invoices.formulaEditHint")
                  }
                  className={
                    "h-7 w-24 text-xs font-medium " +
                    (overridden
                      ? "border-amber-400 bg-amber-50 dark:bg-amber-950/40"
                      : "bg-muted/40")
                  }
                />
                {overridden && (
                  <button
                    type="button"
                    onClick={() => resetOverride(c.columnName)}
                    title={t("invoices.formulaOverrideReset")}
                    className="shrink-0 text-muted-foreground hover:text-foreground"
                  >
                    <RotateCcw className="h-3 w-3" />
                  </button>
                )}
              </div>
            </TableCell>
          );
        }
        return (
          <TableCell key={c.columnName} className="p-1">
            <Input
              value={cellValues[c.columnName] ?? ""}
              onChange={(e) =>
                setCellValues((prev) => ({ ...prev, [c.columnName]: e.target.value }))
              }
              onBlur={() => save(c.columnName, cellValues[c.columnName] ?? "")}
              disabled={!canEdit}
              className="h-7 w-24 text-xs"
            />
          </TableCell>
        );
      })}
      <TableCell className="text-xs font-bold whitespace-nowrap" dir="ltr">
        {total.toLocaleString()}
      </TableCell>
    </TableRow>
  );
});

export function InvoiceDetail({
  invoiceId,
  canEdit,
  companyId,
  month,
  year,
  onBack,
  t,
  lang,
}: {
  invoiceId: string;
  canEdit: boolean;
  companyId: string;
  month: string;
  year: string;
  onBack: () => void;
  t: (key: TranslationKey) => string;
  lang: Lang;
}) {
  const queryClient = useQueryClient();
  const uploadSheetFn = useServerFn(uploadInvoiceSheet);
  const deleteSheetFn = useServerFn(deleteInvoiceSheet);
  const setRoleFn = useServerFn(setInvoiceColumnRole);
  const setRolesFn = useServerFn(setInvoiceColumnRoles);
  const updateCellFn = useServerFn(updateInvoiceRowData);
  const addColumnFn = useServerFn(addInvoiceManualColumn);
  const fillColumnFn = useServerFn(fillInvoiceManualColumn);
  const addFormulaFn = useServerFn(addInvoiceFormulaColumn);
  const deleteColumnFn = useServerFn(deleteInvoiceColumn);
  const deleteRowsFn = useServerFn(deleteInvoiceRows);

  const detailQueryKey = ["payroll-invoice-detail", invoiceId];
  const summaryQueryKey = ["payroll-invoices-summary", companyId, month, year];
  // The month's salaries changed: a monthly report linked to them follows.
  const invalidateSummary = () => {
    notifyPayrollChanged();
    return queryClient.invalidateQueries({ queryKey: summaryQueryKey });
  };

  const detailQuery = useQuery({
    queryKey: detailQueryKey,
    queryFn: () => getInvoiceDetail(supabase, invoiceId),
  });

  const [uploading, setUploading] = useState(false);
  const fileRef = useRef<HTMLInputElement>(null);
  const [deletingSheetId, setDeletingSheetId] = useState<string | null>(null);
  const [selectedColumns, setSelectedColumns] = useState<Set<string>>(new Set());
  const [selectedRows, setSelectedRows] = useState<Set<string>>(new Set());
  const [search, setSearch] = usePersistentState("invoice.search", "");
  const [addColumnOpen, setAddColumnOpen] = useState(false);
  const [fillColumn, setFillColumn] = useState<string | null>(null);
  const [formulaOpen, setFormulaOpen] = useState(false);
  const [deletingColumn, setDeletingColumn] = useState<string | null>(null);
  const [editingColumn, setEditingColumn] = useState<InvoiceColumnInfo | null>(null);
  const [sort, setSort] = usePersistentState<SortState>("invoice.sort", null);
  const updateColumnFn = useServerFn(updateInvoiceColumn);
  const [confirmDeleteRows, setConfirmDeleteRows] = useState(false);
  // Each row keeps its own typed cell values (InvoiceRowLine), seeded once
  // on mount — bumped after a bulk change (add/fill column) so every row
  // re-seeds from the freshly refetched data instead of showing stale cells.
  const [rowsVersion, setRowsVersion] = useState(0);

  // Bulk column changes (add / fill / delete) are applied to the loaded
  // invoice right away instead of re-reading the whole invoice — that read
  // is what made them slow. The cache is only marked stale for the next visit.
  type DetailData = Awaited<ReturnType<typeof getInvoiceDetail>>;
  const patchDetail = (fn: (old: DetailData) => DetailData) => {
    const old = queryClient.getQueryData<DetailData>(detailQueryKey);
    if (!old) return queryClient.invalidateQueries({ queryKey: detailQueryKey });
    queryClient.setQueryData<DetailData>(detailQueryKey, fn(old));
    setRowsVersion((v) => v + 1);
    return queryClient.invalidateQueries({ queryKey: detailQueryKey, refetchType: "none" });
  };
  // Same storage rule as the server's fillInvoiceColumn: a plain number is
  // kept as a number, anything else as text; blank removes the value.
  const setRowValues = (
    rows: DetailData["rows"],
    key: string,
    value: string,
    rowIds: Set<string> | null,
  ): DetailData["rows"] => {
    const n = numericCell(value);
    const coerced = n !== null && String(n) === value ? n : value;
    return rows.map((r) => {
      if (rowIds && !rowIds.has(r.id)) return r;
      const data = { ...r.data };
      if (value === "") delete data[key];
      else data[key] = coerced;
      return { ...r, data };
    });
  };

  const handleUpload = async (file: File) => {
    setUploading(true);
    try {
      const { parseExcelFile } = await import("@/lib/excel");
      const parsed = await parseExcelFile(file);
      if (!parsed.iqamaColumn && !parsed.idColumn) throw new Error(t("invoices.toastNoIdColumn"));
      if (parsed.rows.length === 0) throw new Error(t("invoices.toastEmptyFile"));
      const res = await uploadSheetFn({
        data: {
          invoiceId,
          fileName: file.name,
          headers: parsed.headers,
          iqamaColumn: parsed.iqamaColumn,
          idColumn: parsed.idColumn,
          nameColumn: parsed.nameColumn,
          rows: parsed.rows as Record<string, unknown>[],
        },
      });
      toast.success(
        lang === "ar"
          ? `تم رفع الشيت (${res.matchedCount} مطابق${res.unmatchedCount ? `، ${res.unmatchedCount} غير معروف` : ""})`
          : `Sheet uploaded (${res.matchedCount} matched${res.unmatchedCount ? `, ${res.unmatchedCount} unmatched` : ""})`,
      );
      if (fileRef.current) fileRef.current.value = "";
      await queryClient.invalidateQueries({ queryKey: detailQueryKey });
      setRowsVersion((v) => v + 1);
      queryClient.invalidateQueries({ queryKey: ["payroll-invoices"] });
      invalidateSummary();
    } catch (err) {
      toast.error(errText(err, t("invoices.toastUploadFailed")));
    } finally {
      setUploading(false);
    }
  };

  const handleDeleteSheet = async (sheetId: string) => {
    try {
      await deleteSheetFn({ data: { sheetId } });
      toast.success(t("invoices.toastSheetDeleted"));
      queryClient.invalidateQueries({ queryKey: detailQueryKey });
      queryClient.invalidateQueries({ queryKey: ["payroll-invoices"] });
      invalidateSummary();
    } catch (err) {
      toast.error(errText(err, t("invoices.toastSheetDeleteFailed")));
    } finally {
      setDeletingSheetId(null);
    }
  };

  const handleRoleChange = async (columnName: string, role: ColumnRole) => {
    // Optimistic — the whole point is the total recomputes instantly; a
    // round-trip-then-refetch before updating the picker would feel laggy
    // for something this frequently toggled.
    queryClient.setQueryData(
      detailQueryKey,
      (old: Awaited<ReturnType<typeof getInvoiceDetail>> | undefined) =>
        old
          ? {
              ...old,
              columns: old.columns.map((c) => (c.columnName === columnName ? { ...c, role } : c)),
            }
          : old,
    );
    try {
      await setRoleFn({ data: { invoiceId, columnName, role } });
      invalidateSummary();
    } catch (err) {
      toast.error(errText(err, t("invoices.toastRoleUpdateFailed")));
      queryClient.invalidateQueries({ queryKey: detailQueryKey });
    }
  };

  const handleBulkRoleChange = async (role: ColumnRole) => {
    const columnNames = [...selectedColumns];
    if (columnNames.length === 0) return;
    queryClient.setQueryData(
      detailQueryKey,
      (old: Awaited<ReturnType<typeof getInvoiceDetail>> | undefined) =>
        old
          ? {
              ...old,
              columns: old.columns.map((c) =>
                columnNames.includes(c.columnName) ? { ...c, role } : c,
              ),
            }
          : old,
    );
    try {
      await setRolesFn({ data: { invoiceId, columnNames, role } });
      setSelectedColumns(new Set());
      invalidateSummary();
    } catch (err) {
      toast.error(errText(err, t("invoices.toastRoleUpdateFailed")));
      queryClient.invalidateQueries({ queryKey: detailQueryKey });
    }
  };

  // Optimistic: the cell (and the row's total) already show the new value,
  // so the cache is patched right away and the save runs in the background
  // — nothing waits on the round-trip. On failure the table re-syncs from
  // the server so it never keeps showing a value that wasn't saved.
  const saveQueueRef = useRef<Promise<unknown>>(Promise.resolve());
  const handleCellSaveImpl = (rowId: string, columnName: string, value: string) => {
    queryClient.setQueryData(
      detailQueryKey,
      (old: Awaited<ReturnType<typeof getInvoiceDetail>> | undefined) =>
        old
          ? {
              ...old,
              rows: old.rows.map((r) => {
                if (r.id !== rowId) return r;
                const data = { ...r.data };
                if (value === "" && isFormulaOverrideKey(columnName)) delete data[columnName];
                else data[columnName] = value;
                return { ...r, data };
              }),
            }
          : old,
    );
    // Saves go out one at a time, in the order they were made — a fast run
    // of edits (tabbing across a row) never has several writes to the same
    // row racing each other, where a later one could read the row before an
    // earlier one landed and quietly put the old value back. A failed save
    // is retried once before giving up.
    const send = () => updateCellFn({ data: { rowId, data: { [columnName]: value } } });
    saveQueueRef.current = saveQueueRef.current
      .then(() => send().catch(() => send()))
      .then(() => invalidateSummary())
      .catch(async (err) => {
        toast.error(errText(err, t("invoices.toastCellSaveFailed")));
        await queryClient.invalidateQueries({ queryKey: detailQueryKey });
        setRowsVersion((v) => v + 1);
      });
  };
  // Stable identities, so the memoized rows don't all re-render whenever
  // this component does.
  const cellSaveRef = useRef(handleCellSaveImpl);
  cellSaveRef.current = handleCellSaveImpl;
  const handleCellSave = useCallback(
    (rowId: string, columnName: string, value: string) =>
      cellSaveRef.current(rowId, columnName, value),
    [],
  );
  const handleToggleRow = useCallback((rowId: string, checked: boolean) => {
    setSelectedRows((prev) => {
      const next = new Set(prev);
      if (checked) next.add(rowId);
      else next.delete(rowId);
      return next;
    });
  }, []);

  const handleAddColumn = async (input: {
    columnName: string;
    role: ColumnRole;
    value: string;
    note: string;
    scope: FillScope;
  }) => {
    try {
      const rowIds = input.scope === "selected" ? [...selectedRows] : null;
      await addColumnFn({
        data: {
          invoiceId,
          columnName: input.columnName,
          role: input.role,
          value: input.value || null,
          note: input.note || null,
          rowIds,
        },
      });
      toast.success(t("invoices.toastColumnAdded"));
      const value = (input.value ?? "").trim();
      await patchDetail((old) => ({
        ...old,
        columns: [
          ...old.columns,
          {
            columnName: input.columnName,
            role: input.role,
            displayOrder: old.columns.length,
            isManual: true,
            note: input.note?.trim() || null,
            formula: null,
          },
        ],
        rows: value
          ? setRowValues(old.rows, input.columnName, value, rowIds ? new Set(rowIds) : null)
          : old.rows,
      }));
      invalidateSummary();
    } catch (err) {
      toast.error(errText(err, t("invoices.toastColumnAddFailed")));
      throw err;
    }
  };

  const handleAddFormula = async (input: {
    columnName: string;
    role: ColumnRole;
    formula: ColumnFormula;
  }) => {
    try {
      await addFormulaFn({ data: { invoiceId, ...input } });
      toast.success(t("invoices.toastColumnAdded"));
      await queryClient.invalidateQueries({ queryKey: detailQueryKey });
      setRowsVersion((v) => v + 1);
      invalidateSummary();
    } catch (err) {
      toast.error(errText(err, t("invoices.toastColumnAddFailed")));
      throw err;
    }
  };

  const handleEditColumn = async (input: {
    newName: string;
    formula?: ColumnFormula;
    note?: string | null;
  }) => {
    if (!editingColumn) return;
    try {
      await updateColumnFn({
        data: { invoiceId, columnName: editingColumn.columnName, ...input },
      });
      toast.success(t("invoices.deductionListSaved"));
      await queryClient.invalidateQueries({ queryKey: detailQueryKey });
      setRowsVersion((v) => v + 1);
      invalidateSummary();
    } catch (err) {
      toast.error(errText(err, t("invoices.toastCellSaveFailed")));
      throw err;
    }
  };

  const handleDeleteColumn = async () => {
    if (!deletingColumn) return;
    try {
      const columnName = deletingColumn;
      await deleteColumnFn({ data: { invoiceId, columnName } });
      toast.success(t("invoices.toastColumnDeleted"));
      const overrideKey = formulaOverrideKey(columnName);
      await patchDetail((old) => ({
        ...old,
        columns: old.columns.filter((c) => c.columnName !== columnName),
        rows: old.rows.map((r) => {
          if (!(columnName in r.data) && !(overrideKey in r.data)) return r;
          const data = { ...r.data };
          delete data[columnName];
          delete data[overrideKey];
          return { ...r, data };
        }),
      }));
      invalidateSummary();
    } catch (err) {
      toast.error(errText(err, t("invoices.toastColumnDeleteFailed")));
    } finally {
      setDeletingColumn(null);
    }
  };

  const handleFillColumn = async (input: { value: string; scope: FillScope }) => {
    if (!fillColumn) return;
    try {
      const columnName = fillColumn;
      const rowIds = input.scope === "selected" ? [...selectedRows] : null;
      await fillColumnFn({
        data: { invoiceId, columnName, value: input.value, rowIds },
      });
      toast.success(t("invoices.toastColumnFilled"));
      await patchDetail((old) => {
        const isFormula = !!old.columns.find((c) => c.columnName === columnName)?.formula;
        return {
          ...old,
          rows: setRowValues(
            old.rows,
            isFormula ? formulaOverrideKey(columnName) : columnName,
            input.value.trim(),
            rowIds ? new Set(rowIds) : null,
          ),
        };
      });
      invalidateSummary();
    } catch (err) {
      toast.error(errText(err, t("invoices.toastColumnFillFailed")));
      throw err;
    }
  };

  const handleDeleteRows = async () => {
    const rowIds = [...selectedRows];
    if (rowIds.length === 0) return;
    try {
      await deleteRowsFn({ data: { invoiceId, rowIds } });
      toast.success(t("invoices.toastRowsDeleted"));
      setSelectedRows(new Set());
      queryClient.invalidateQueries({ queryKey: detailQueryKey });
      queryClient.invalidateQueries({ queryKey: ["payroll-invoices"] });
      invalidateSummary();
    } catch (err) {
      toast.error(errText(err, t("invoices.toastRowsDeleteFailed")));
    } finally {
      setConfirmDeleteRows(false);
    }
  };

  const columnRoles = useMemo(() => {
    const map: Record<string, ColumnRole> = {};
    for (const c of detailQuery.data?.columns ?? []) map[c.columnName] = c.role;
    return map;
  }, [detailQuery.data?.columns]);

  const filteredRows = useMemo(() => {
    const rows = detailQuery.data?.rows ?? [];
    const cols = detailQuery.data?.columns ?? [];
    const q = search.trim().toLowerCase();
    const filtered = !q
      ? rows
      : rows.filter(
          (r) =>
            (r.riderName ?? "").toLowerCase().includes(q) ||
            (r.iqamaNumber ?? "").includes(q) ||
            (r.idNumber ?? "").includes(q) ||
            r.matchedKey.toLowerCase().includes(q),
        );
    return sortRows(filtered, sort, (r, key) => {
      if (key === "name") return r.riderName ?? r.matchedKey;
      const full = applyFormulas(r.data, cols);
      if (key === "total") return computeInvoiceRowTotal(full, columnRoles);
      return full[key.slice(2)];
    });
  }, [detailQuery.data?.rows, detailQuery.data?.columns, search, sort, columnRoles]);
  const onSort = (key: string) => setSort((s) => nextSort(s, key));

  // The invoice's own summary: every numeric column summed over all its
  // riders, the additions and deductions inside it, and the invoice total.
  const invoiceTotals = useMemo(() => {
    const data = detailQuery.data;
    const byColumn: { columnName: string; role: ColumnRole; total: number }[] = [];
    if (!data) return { byColumn, additions: 0, deductions: 0, net: 0 };
    const full = data.rows.map((r) => applyFormulas(r.data, data.columns));
    let additions = 0;
    let deductions = 0;
    for (const c of data.columns) {
      let total = 0;
      let any = false;
      for (const d of full) {
        const n = numericCell(d[c.columnName]);
        if (n === null) continue;
        total += n;
        any = true;
      }
      if (!any) continue;
      byColumn.push({ columnName: c.columnName, role: c.role, total });
      if (c.role === "addition") additions += total;
      else if (c.role === "deduction") deductions += total;
    }
    return { byColumn, additions, deductions, net: additions - deductions };
  }, [detailQuery.data]);

  const handleExport = () => {
    const data = detailQuery.data;
    if (!data) return;
    const exportRows = data.rows.map((r) => {
      // Recomputed here, not read from the cache as-is — a cell edited since
      // the last fetch has only its raw value patched into the cache.
      const full = applyFormulas(r.data, data.columns);
      const middle: Record<string, unknown> = {};
      for (const c of data.columns) middle[c.columnName] = full[c.columnName] ?? "";
      middle[t("invoices.totalLabel")] = computeInvoiceRowTotal(full, columnRoles);
      return buildExportRow(r, middle, t);
    });
    triggerExcelDownload([{ name: data.invoice.name, rows: exportRows }], data.invoice.name);
  };

  return (
    <div className="space-y-4">
      <Button variant="ghost" size="sm" onClick={onBack} className="gap-1.5">
        <ArrowRight className="h-4 w-4" />
        {t("invoices.backButton")}
      </Button>

      {detailQuery.isLoading || !detailQuery.data ? (
        <div className="flex justify-center py-10">
          <Loader2 className="h-6 w-6 animate-spin text-muted-foreground" />
        </div>
      ) : (
        (() => {
          const { invoice, sheets, columns, rows } = detailQuery.data;
          return (
            <>
              <Card>
                <CardHeader>
                  <CardTitle>{invoice.name}</CardTitle>
                  <CardDescription>{monthLabel(invoice.month, invoice.year, lang)}</CardDescription>
                </CardHeader>
              </Card>

              {invoiceTotals.byColumn.length > 0 && (
                <Card>
                  <CardHeader>
                    <CardTitle className="text-base">{t("invoices.invoiceStatsTitle")}</CardTitle>
                  </CardHeader>
                  <CardContent className="space-y-4">
                    <StatGroup title={t("invoices.statsColumnsGroup")}>
                      {invoiceTotals.byColumn.map((c) => (
                        <StatTile
                          key={c.columnName}
                          label={
                            c.role === "ignore"
                              ? c.columnName
                              : `${c.columnName} (${roleSign(c.role)})`
                          }
                          value={c.total}
                          tone={
                            c.role === "deduction"
                              ? "deduct"
                              : c.role === "addition"
                                ? "add"
                                : "neutral"
                          }
                        />
                      ))}
                    </StatGroup>
                    <StatGroup title={t("invoices.statsTotalsGroup")}>
                      <StatTile
                        label={t("invoices.statsInvoiceAdditions")}
                        value={invoiceTotals.additions}
                        tone="add"
                      />
                      <StatTile
                        label={t("invoices.statsInvoiceDeductions")}
                        value={invoiceTotals.deductions}
                        tone="deduct"
                      />
                      <StatTile
                        label={t("invoices.statsInvoiceNet")}
                        value={invoiceTotals.net}
                        strong
                      />
                    </StatGroup>
                  </CardContent>
                </Card>
              )}

              <Card>
                <CardHeader>
                  <CardTitle className="text-base">{t("invoices.sheetsTitle")}</CardTitle>
                </CardHeader>
                <CardContent className="space-y-3">
                  {canEdit && (
                    <div className="flex items-center gap-2">
                      <Input
                        ref={fileRef}
                        type="file"
                        accept=".xlsx,.xls,.csv"
                        disabled={uploading}
                        onChange={(e) => {
                          const f = e.target.files?.[0];
                          if (f) handleUpload(f);
                        }}
                        className="max-w-xs"
                      />
                      {uploading ? (
                        <Loader2 className="h-4 w-4 shrink-0 animate-spin" />
                      ) : (
                        <Upload className="h-4 w-4 shrink-0 text-muted-foreground" />
                      )}
                    </div>
                  )}
                  {sheets.length === 0 ? (
                    <p className="text-sm text-muted-foreground">{t("invoices.noSheetsYet")}</p>
                  ) : (
                    <ul className="space-y-1.5">
                      {sheets.map((s) => (
                        <li
                          key={s.id}
                          className="flex items-center justify-between gap-2 rounded-md border px-3 py-2 text-sm"
                        >
                          <span className="min-w-0 truncate">
                            {s.fileName}{" "}
                            <span className="text-muted-foreground">({s.riderCount})</span>
                          </span>
                          {canEdit && (
                            <Button
                              size="icon"
                              variant="ghost"
                              className="shrink-0"
                              onClick={() => setDeletingSheetId(s.id)}
                            >
                              <Trash2 className="h-3.5 w-3.5" />
                            </Button>
                          )}
                        </li>
                      ))}
                    </ul>
                  )}
                </CardContent>
              </Card>

              <Card>
                <CardHeader className="flex flex-row flex-wrap items-center justify-between gap-2 space-y-0">
                  <div>
                    <CardTitle className="text-base">{t("invoices.columnsTitle")}</CardTitle>
                    <CardDescription>{t("invoices.columnsDesc")}</CardDescription>
                  </div>
                  {canEdit && (
                    <div className="flex flex-wrap gap-2">
                      <Button
                        size="sm"
                        variant="outline"
                        className="gap-1.5"
                        onClick={() => setFormulaOpen(true)}
                        disabled={columns.length === 0}
                      >
                        <Calculator className="h-3.5 w-3.5" />
                        {t("invoices.formulaColumnButton")}
                      </Button>
                      <Button
                        size="sm"
                        variant="outline"
                        className="gap-1.5"
                        onClick={() => setAddColumnOpen(true)}
                      >
                        <Plus className="h-3.5 w-3.5" />
                        {t("invoices.addColumnButton")}
                      </Button>
                    </div>
                  )}
                </CardHeader>
                {columns.length > 0 && (
                  <CardContent className="space-y-2">
                    {canEdit && selectedColumns.size > 0 && (
                      <div className="flex flex-wrap items-center gap-2 rounded-md bg-muted px-2.5 py-2">
                        <span className="text-xs text-muted-foreground">
                          {selectedColumns.size} ✓
                        </span>
                        <Button
                          size="sm"
                          variant="outline"
                          className="h-7 text-xs"
                          onClick={() => handleBulkRoleChange("ignore")}
                        >
                          {t("invoices.roleIgnore")}
                        </Button>
                        <Button
                          size="sm"
                          variant="outline"
                          className="h-7 text-xs"
                          onClick={() => handleBulkRoleChange("addition")}
                        >
                          {t("invoices.roleAddition")}
                        </Button>
                        <Button
                          size="sm"
                          variant="outline"
                          className="h-7 text-xs"
                          onClick={() => handleBulkRoleChange("deduction")}
                        >
                          {t("invoices.roleDeduction")}
                        </Button>
                      </div>
                    )}
                    <div className="max-h-72 overflow-y-auto rounded-md border">
                      <Table wrapperClassName="overflow-visible" className={GRID_TABLE}>
                        <TableHeader>
                          <TableRow>
                            {canEdit && (
                              <TableHead className={`${STICKY_HEAD} w-8`}>
                                <Checkbox
                                  checked={
                                    columns.length > 0 && selectedColumns.size === columns.length
                                  }
                                  onCheckedChange={(v) =>
                                    setSelectedColumns(
                                      v ? new Set(columns.map((c) => c.columnName)) : new Set(),
                                    )
                                  }
                                />
                              </TableHead>
                            )}
                            <TableHead className={STICKY_HEAD}>
                              {t("invoices.columnNameLabel")}
                            </TableHead>
                            <TableHead className={`${STICKY_HEAD} text-end`}>
                              {t("invoices.roleLabel")}
                            </TableHead>
                          </TableRow>
                        </TableHeader>
                        <TableBody>
                          {columns.map((c) => (
                            <TableRow key={c.columnName}>
                              {canEdit && (
                                <TableCell className="w-8">
                                  <Checkbox
                                    checked={selectedColumns.has(c.columnName)}
                                    onCheckedChange={(v) =>
                                      setSelectedColumns((prev) => {
                                        const next = new Set(prev);
                                        if (v) next.add(c.columnName);
                                        else next.delete(c.columnName);
                                        return next;
                                      })
                                    }
                                  />
                                </TableCell>
                              )}
                              <TableCell className="text-xs font-medium">
                                {c.columnName}
                                {c.isManual && (
                                  <Badge variant="secondary" className="ms-1.5 text-[10px]">
                                    {t("invoices.manualBadge")}
                                  </Badge>
                                )}
                                {c.formula && (
                                  <>
                                    <Badge variant="secondary" className="ms-1.5 text-[10px]">
                                      {t("invoices.formulaBadge")}
                                    </Badge>
                                    <div
                                      className="mt-0.5 text-[10px] text-muted-foreground"
                                      dir="auto"
                                    >
                                      = {formulaLabel(c.formula)}
                                    </div>
                                  </>
                                )}
                                {c.note && (
                                  <div className="mt-0.5 text-[10px] text-muted-foreground">
                                    {c.note}
                                  </div>
                                )}
                              </TableCell>
                              <TableCell className="text-end">
                                <div className="flex flex-wrap items-center justify-end gap-1">
                                  <ColumnRolePicker
                                    value={c.role}
                                    disabled={!canEdit}
                                    onChange={(role) => handleRoleChange(c.columnName, role)}
                                    t={t}
                                  />
                                  {canEdit && (c.isManual || c.formula) && (
                                    <DropdownMenu>
                                      <DropdownMenuTrigger asChild>
                                        <Button
                                          type="button"
                                          size="icon"
                                          variant="ghost"
                                          className="h-7 w-7"
                                        >
                                          <MoreVertical className="h-4 w-4" />
                                        </Button>
                                      </DropdownMenuTrigger>
                                      <DropdownMenuContent align="end">
                                        <DropdownMenuItem onClick={() => setEditingColumn(c)}>
                                          <Pencil className="h-3.5 w-3.5" />
                                          {t("invoices.editColumn")}
                                        </DropdownMenuItem>
                                        {(c.isManual || c.formula) && (
                                          <DropdownMenuItem
                                            onClick={() => setFillColumn(c.columnName)}
                                          >
                                            <Pencil className="h-3.5 w-3.5" />
                                            {t("invoices.fillColumnButton")}
                                          </DropdownMenuItem>
                                        )}
                                        <DropdownMenuItem
                                          onClick={() => setDeletingColumn(c.columnName)}
                                          className="text-destructive focus:text-destructive"
                                        >
                                          <Trash2 className="h-3.5 w-3.5" />
                                          {t("admin.delete")}
                                        </DropdownMenuItem>
                                      </DropdownMenuContent>
                                    </DropdownMenu>
                                  )}
                                </div>
                              </TableCell>
                            </TableRow>
                          ))}
                        </TableBody>
                      </Table>
                    </div>
                  </CardContent>
                )}
              </Card>

              <Card>
                <CardHeader className="flex flex-row flex-wrap items-center justify-between gap-2 space-y-0">
                  <div>
                    <CardTitle className="flex items-center gap-2 text-base">
                      {t("invoices.rowsTitle")}
                      <RiderCount shown={filteredRows.length} t={t} />
                    </CardTitle>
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
                    <ClearFiltersButton
                      show={search !== "" || sort !== null}
                      onClear={() => {
                        setSearch("");
                        setSort(null);
                      }}
                      className="h-8"
                    />
                    <Button size="sm" variant="outline" onClick={handleExport} className="gap-1.5">
                      <Download className="h-3.5 w-3.5" />
                      {t("invoices.exportButton")}
                    </Button>
                  </div>
                </CardHeader>
                <CardContent className="space-y-2">
                  {canEdit && selectedRows.size > 0 && (
                    <div className="flex flex-wrap items-center gap-2 rounded-md bg-muted px-2.5 py-2">
                      <span className="text-xs text-muted-foreground">{selectedRows.size} ✓</span>
                      <Button
                        size="sm"
                        variant="destructive"
                        className="h-7 gap-1 text-xs"
                        onClick={() => setConfirmDeleteRows(true)}
                      >
                        <Trash2 className="h-3 w-3" />
                        {t("invoices.deleteSelectedButton")}
                      </Button>
                    </div>
                  )}
                  {rows.length === 0 ? (
                    <p className="text-sm text-muted-foreground">{t("invoices.noRowsYet")}</p>
                  ) : filteredRows.length === 0 ? (
                    <p className="text-sm text-muted-foreground">{t("invoices.noRowsYet")}</p>
                  ) : (
                    <div className="max-h-[65vh] overflow-auto rounded-md border">
                      <Table wrapperClassName="overflow-visible" className={GRID_TABLE}>
                        <TableHeader>
                          <TableRow>
                            <TableHead className={STICKY_CORNER_CHECK}>
                              <Checkbox
                                checked={
                                  filteredRows.length > 0 &&
                                  filteredRows.every((r) => selectedRows.has(r.id))
                                }
                                onCheckedChange={(v) =>
                                  setSelectedRows(
                                    v ? new Set(filteredRows.map((r) => r.id)) : new Set(),
                                  )
                                }
                              />
                            </TableHead>
                            <TableHead className={STICKY_CORNER_NAME}>
                              <SortButton sortKey="name" sort={sort} onSort={onSort}>
                                {t("admin.riderNameLabel")}
                              </SortButton>
                            </TableHead>
                            {columns.map((c) => (
                              <TableHead key={c.columnName} className={STICKY_HEAD}>
                                <SortButton
                                  sortKey={`c:${c.columnName}`}
                                  sort={sort}
                                  onSort={onSort}
                                >
                                  {c.columnName}
                                  {c.role !== "ignore" && (
                                    <span className="text-muted-foreground">
                                      ({roleSign(c.role)})
                                    </span>
                                  )}
                                </SortButton>
                              </TableHead>
                            ))}
                            <TableHead className={STICKY_HEAD}>
                              <SortButton sortKey="total" sort={sort} onSort={onSort}>
                                {t("invoices.totalLabel")}
                              </SortButton>
                            </TableHead>
                          </TableRow>
                        </TableHeader>
                        <TableBody>
                          {filteredRows.map((r) => (
                            <InvoiceRowLine
                              key={`${r.id}:${rowsVersion}`}
                              row={r}
                              columns={columns}
                              columnRoles={columnRoles}
                              canEdit={canEdit}
                              selected={selectedRows.has(r.id)}
                              onToggleSelect={handleToggleRow}
                              onSaveCell={handleCellSave}
                              t={t}
                            />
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
        onSubmit={handleAddColumn}
        selectedCount={selectedRows.size}
        t={t}
      />

      <FillColumnDialog
        columnName={fillColumn}
        onOpenChange={(v) => !v && setFillColumn(null)}
        onSubmit={handleFillColumn}
        selectedCount={selectedRows.size}
        t={t}
      />

      <FormulaColumnDialog
        open={formulaOpen}
        onOpenChange={setFormulaOpen}
        columns={(detailQuery.data?.columns ?? []).map((c) => c.columnName)}
        onSubmit={handleAddFormula}
        t={t}
      />

      {editingColumn?.formula ? (
        <FormulaColumnDialog
          key={editingColumn.columnName}
          open
          onOpenChange={(v) => !v && setEditingColumn(null)}
          columns={(detailQuery.data?.columns ?? [])
            .filter((c) => c.displayOrder < editingColumn.displayOrder)
            .map((c) => c.columnName)}
          initial={{ columnName: editingColumn.columnName, formula: editingColumn.formula }}
          onSubmit={(input) =>
            handleEditColumn({ newName: input.columnName, formula: input.formula })
          }
          t={t}
        />
      ) : editingColumn ? (
        <EditManualColumnDialog
          key={editingColumn.columnName}
          column={editingColumn}
          onOpenChange={(v) => !v && setEditingColumn(null)}
          onSubmit={(input) => handleEditColumn(input)}
          t={t}
        />
      ) : null}

      <AlertDialog open={!!deletingColumn} onOpenChange={(v) => !v && setDeletingColumn(null)}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>
              {t("invoices.deleteColumnConfirmTitle")}: {deletingColumn}
            </AlertDialogTitle>
            <AlertDialogDescription>
              {t("invoices.deleteInvoiceColumnConfirmDesc")}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>{t("admin.cancel")}</AlertDialogCancel>
            <AlertDialogAction
              className="bg-destructive text-destructive-foreground hover:bg-destructive/90"
              onClick={handleDeleteColumn}
            >
              {t("admin.delete")}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

      <AlertDialog open={!!deletingSheetId} onOpenChange={(v) => !v && setDeletingSheetId(null)}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>{t("invoices.deleteSheetConfirmTitle")}</AlertDialogTitle>
            <AlertDialogDescription>{t("invoices.deleteSheetConfirmDesc")}</AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>{t("admin.cancel")}</AlertDialogCancel>
            <AlertDialogAction
              className="bg-destructive text-destructive-foreground hover:bg-destructive/90"
              onClick={() => deletingSheetId && handleDeleteSheet(deletingSheetId)}
            >
              {t("admin.delete")}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

      <AlertDialog open={confirmDeleteRows} onOpenChange={setConfirmDeleteRows}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>{t("invoices.deleteRowsConfirmTitle")}</AlertDialogTitle>
            <AlertDialogDescription>{t("invoices.deleteRowsConfirmDesc")}</AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>{t("admin.cancel")}</AlertDialogCancel>
            <AlertDialogAction
              className="bg-destructive text-destructive-foreground hover:bg-destructive/90"
              onClick={handleDeleteRows}
            >
              {t("admin.delete")}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}

export const NUMBER_OPERAND = "__number__";

export function OperandPicker({
  columns,
  value,
  onChange,
  t,
}: {
  columns: string[];
  value: { pick: string; number: string };
  onChange: (v: { pick: string; number: string }) => void;
  t: (key: TranslationKey) => string;
}) {
  return (
    <div className="flex flex-wrap items-center gap-2">
      <Select value={value.pick} onValueChange={(pick) => onChange({ ...value, pick })}>
        <SelectTrigger className="h-9 w-48">
          <SelectValue placeholder={t("invoices.formulaPickColumn")} />
        </SelectTrigger>
        <SelectContent>
          {columns.map((c) => (
            <SelectItem key={c} value={c}>
              {c}
            </SelectItem>
          ))}
          <SelectItem value={NUMBER_OPERAND}>{t("invoices.formulaFixedNumber")}</SelectItem>
        </SelectContent>
      </Select>
      {value.pick === NUMBER_OPERAND && (
        <Input
          value={value.number}
          onChange={(e) => onChange({ ...value, number: e.target.value })}
          inputMode="decimal"
          dir="ltr"
          className="h-9 w-24"
          placeholder="0"
        />
      )}
    </div>
  );
}

// "عمود محسوب": first value, an operator, second value — each value is an
// existing column (uploaded, manual, or an earlier calculated one) or a
// fixed number. Recomputed per rider whenever its source values change.
export function FormulaColumnDialog({
  open,
  onOpenChange,
  columns,
  onSubmit,
  initial,
  t,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  columns: string[];
  onSubmit: (input: {
    columnName: string;
    role: ColumnRole;
    formula: ColumnFormula;
  }) => Promise<void>;
  // Set when editing an existing calculated column (its role is changed
  // from the columns list instead, so it isn't asked for here).
  initial?: { columnName: string; formula: ColumnFormula };
  t: (key: TranslationKey) => string;
}) {
  const fromOperand = (o?: FormulaOperand) =>
    !o
      ? { pick: "", number: "" }
      : o.kind === "number"
        ? { pick: NUMBER_OPERAND, number: String(o.value) }
        : { pick: o.column, number: "" };
  const [columnName, setColumnName] = useState(initial?.columnName ?? "");
  const [a, setA] = useState(fromOperand(initial?.formula.a));
  const [op, setOp] = useState<FormulaOp>(initial?.formula.op ?? "/");
  const [b, setB] = useState(fromOperand(initial?.formula.b));
  const [role, setRole] = useState<ColumnRole>("ignore");
  const [saving, setSaving] = useState(false);

  const toOperand = (v: { pick: string; number: string }): FormulaOperand | null => {
    if (v.pick === NUMBER_OPERAND) {
      const n = Number(v.number.trim());
      return v.number.trim() !== "" && Number.isFinite(n) ? { kind: "number", value: n } : null;
    }
    return v.pick ? { kind: "column", column: v.pick } : null;
  };

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    const fa = toOperand(a);
    const fb = toOperand(b);
    if (!columnName.trim() || !fa || !fb) {
      toast.error(t("invoices.formulaIncomplete"));
      return;
    }
    setSaving(true);
    try {
      await onSubmit({ columnName: columnName.trim(), role, formula: { a: fa, op, b: fb } });
      setColumnName("");
      setA({ pick: "", number: "" });
      setOp("/");
      setB({ pick: "", number: "" });
      setRole("ignore");
      onOpenChange(false);
    } catch {
      // Already toasted by the caller.
    } finally {
      setSaving(false);
    }
  };

  const ops: { value: FormulaOp; label: string }[] = [
    { value: "/", label: "÷" },
    { value: "*", label: "×" },
    { value: "+", label: "+" },
    { value: "-", label: "−" },
  ];

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>
            {initial ? t("invoices.editColumn") : t("invoices.formulaColumnButton")}
          </DialogTitle>
        </DialogHeader>
        <form onSubmit={submit} className="space-y-3">
          <p className="text-xs text-muted-foreground">{t("invoices.formulaHint")}</p>
          <div className="space-y-1.5">
            <Label>{t("invoices.columnNameLabel")}</Label>
            <Input
              value={columnName}
              onChange={(e) => setColumnName(e.target.value)}
              placeholder={t("invoices.formulaNamePlaceholder")}
              autoFocus
              required
            />
          </div>
          <div className="space-y-1.5">
            <Label>{t("invoices.formulaFirstValue")}</Label>
            <OperandPicker columns={columns} value={a} onChange={setA} t={t} />
          </div>
          <div className="flex gap-1">
            {ops.map((o) => (
              <Button
                key={o.value}
                type="button"
                size="sm"
                variant={op === o.value ? "default" : "outline"}
                className="h-8 w-10 text-base"
                onClick={() => setOp(o.value)}
              >
                {o.label}
              </Button>
            ))}
          </div>
          <div className="space-y-1.5">
            <Label>{t("invoices.formulaSecondValue")}</Label>
            <OperandPicker columns={columns} value={b} onChange={setB} t={t} />
          </div>
          {!initial && (
            <div className="space-y-1.5">
              <Label>{t("invoices.roleLabel")}</Label>
              <ColumnRolePicker value={role} onChange={setRole} disabled={false} t={t} />
              <p className="text-[11px] text-muted-foreground">{t("invoices.formulaRoleHint")}</p>
            </div>
          )}
          <DialogFooter>
            <Button type="submit" disabled={saving}>
              {saving ? <Loader2 className="h-4 w-4 animate-spin" /> : t("invoices.createSubmit")}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

// Rename a manual column or change its note (its values are set from the
// table itself, or for everyone at once with "تعيين قيمة").
export function EditManualColumnDialog({
  column,
  onOpenChange,
  onSubmit,
  t,
}: {
  column: InvoiceColumnInfo;
  onOpenChange: (open: boolean) => void;
  onSubmit: (input: { newName: string; note: string | null }) => Promise<void>;
  t: (key: TranslationKey) => string;
}) {
  const [name, setName] = useState(column.columnName);
  const [note, setNote] = useState(column.note ?? "");
  const [saving, setSaving] = useState(false);

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!name.trim()) return;
    setSaving(true);
    try {
      await onSubmit({ newName: name.trim(), note: note.trim() || null });
      onOpenChange(false);
    } catch {
      // Already toasted by the caller.
    } finally {
      setSaving(false);
    }
  };

  return (
    <Dialog open onOpenChange={onOpenChange}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>{t("invoices.editColumn")}</DialogTitle>
        </DialogHeader>
        <form onSubmit={submit} className="space-y-3">
          <div className="space-y-1.5">
            <Label>{t("invoices.columnNameLabel")}</Label>
            <Input value={name} onChange={(e) => setName(e.target.value)} autoFocus required />
          </div>
          <div className="space-y-1.5">
            <Label>{t("invoices.columnNoteLabel")}</Label>
            <Input value={note} onChange={(e) => setNote(e.target.value)} />
          </div>
          <DialogFooter>
            <Button type="submit" disabled={saving}>
              {saving ? <Loader2 className="h-4 w-4 animate-spin" /> : t("invoices.save")}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
