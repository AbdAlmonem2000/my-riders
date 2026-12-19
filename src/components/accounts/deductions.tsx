import { useServerFn } from "@tanstack/react-start";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useId, useMemo, useRef, useState } from "react";
import { toast } from "sonner";
import {
  ArrowRight,
  Download,
  Loader2,
  Lock,
  MinusCircle,
  Plus,
  Search,
  Trash2,
  Upload,
  UserPlus,
} from "lucide-react";
import { supabase } from "@/integrations/supabase/client";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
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
  listDeductionLists,
  getDeductionListDetail,
  createDeductionList,
  updateDeductionList,
  type LeftoverTo,
  deleteDeductionList,
  uploadDeductionSheet,
  updateDeductionBalance,
  deleteDeductionRows,
  addDeductionForRider,
  setDeductionRowNote,
  ensureFixedDeductionLists,
  type DeductionRowDetail,
} from "@/lib/payroll-deductions.functions";
import { fetchAllRows } from "@/lib/supabase-paginate";
import { RiderCount } from "@/components/accounts/page-header";
import { monthLabel } from "@/lib/month-label";
import { errText } from "@/lib/error-text";
import { cellText } from "@/lib/rider-identity";
import type { ParsedExcel } from "@/lib/excel";
import type { Lang, TranslationKey } from "@/lib/i18n";
import { notifyPayrollChanged } from "@/components/accounts/linked-report-sync";
import {
  triggerExcelDownload,
  buildExportRow,
  IdentitySubtext,
  NumberEditCell,
  RiderNoteButton,
  SortButton,
  nextSort,
  sortRows,
  STICKY_HEAD,
  STICKY_CORNER_CHECK,
  STICKY_CORNER_NAME,
  STICKY_CHECK_COL,
  STICKY_NAME_COL,
  type SortState,
  GRID_TABLE,
} from "@/components/accounts/shared";
import { ClearFiltersButton } from "@/components/clear-filters-button";
import { usePersistentState } from "@/lib/use-persistent-state";

// A column whose values look numeric in most filled rows — candidates for a
// deduction sheet's balance column.
function numericColumns(parsed: ParsedExcel): string[] {
  const identity = new Set([parsed.iqamaColumn, parsed.idColumn, parsed.nameColumn]);
  return parsed.headers.filter((h) => {
    if (identity.has(h)) return false;
    let filled = 0;
    let numeric = 0;
    for (const r of parsed.rows) {
      const v = String(r[h] ?? "").trim();
      if (!v) continue;
      filled++;
      if (Number.isFinite(Number(v.replace(/,/g, "")))) numeric++;
    }
    return filled > 0 && numeric / filled >= 0.8;
  });
}

function parsePercent(text: string): number | null | "invalid" {
  if (text.trim() === "") return null;
  const n = Number(text);
  return Number.isFinite(n) && n >= 0 && n <= 100 ? n : "invalid";
}

// Custom lists only: where what's left after a month's deduction goes —
// stays on this list, or moves to "مديونيات سابقة" with the negative salary.
function LeftoverChoice({
  value,
  onChange,
  disabled,
  t,
}: {
  value: LeftoverTo;
  onChange: (v: LeftoverTo) => void;
  disabled?: boolean;
  t: (key: TranslationKey) => string;
}) {
  const group = useId();
  return (
    <div className="space-y-1.5">
      <Label>{t("invoices.leftoverLabel")}</Label>
      <div className="grid gap-1.5" role="radiogroup">
        {(["same", "debt"] as const).map((v) => (
          <label
            key={v}
            className={`flex cursor-pointer items-center gap-2 rounded-md border px-3 py-2 text-sm transition-colors ${
              value === v ? "border-primary bg-primary/5" : "hover:bg-muted/50"
            } ${disabled ? "cursor-not-allowed opacity-60" : ""}`}
          >
            <input
              type="radio"
              name={group}
              className="accent-primary"
              checked={value === v}
              disabled={disabled}
              onChange={() => onChange(v)}
            />
            {t(v === "same" ? "invoices.leftoverSame" : "invoices.leftoverDebt")}
          </label>
        ))}
      </div>
    </div>
  );
}

// Pick one rider already in the system (by name / Iqama / ID) and record a
// new advance/debt amount for them — added on top of anything they already
// owe in this list.
function AddForRiderDialog({
  companyId,
  open,
  onOpenChange,
  onSubmit,
  t,
}: {
  companyId: string;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onSubmit: (riderId: string, amount: number, note: string | null) => Promise<void>;
  t: (key: TranslationKey) => string;
}) {
  const ridersQuery = useQuery({
    queryKey: ["accounts-rider-picker", companyId],
    enabled: open,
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
          .eq("company_id", companyId)
          .is("deleted_at", null)
          .order("rider_name", { ascending: true })
          .range(from, to),
      ),
  });
  const [search, setSearch] = useState("");
  const [riderId, setRiderId] = useState<string | null>(null);
  const [amount, setAmount] = useState("");
  const [note, setNote] = useState("");
  const [saving, setSaving] = useState(false);

  const matches = useMemo(() => {
    const q = search.trim().toLowerCase();
    const all = ridersQuery.data ?? [];
    const found = !q
      ? all
      : all.filter(
          (r) =>
            (r.rider_name ?? "").toLowerCase().includes(q) ||
            (r.iqama_number ?? "").includes(q) ||
            (r.id_number ?? "").includes(q),
        );
    return found.slice(0, 30);
  }, [ridersQuery.data, search]);
  const picked = (ridersQuery.data ?? []).find((r) => r.id === riderId) ?? null;

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    const n = Number(amount.trim());
    if (!riderId) return toast.error(t("invoices.addForRiderPickFirst"));
    if (!amount.trim() || !Number.isFinite(n)) return toast.error(t("invoices.toastInvalidNumber"));
    setSaving(true);
    try {
      await onSubmit(riderId, n, note.trim() || null);
      setSearch("");
      setRiderId(null);
      setAmount("");
      setNote("");
      onOpenChange(false);
    } catch {
      // Already toasted by the caller.
    } finally {
      setSaving(false);
    }
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>{t("invoices.addForRiderTitle")}</DialogTitle>
        </DialogHeader>
        <form onSubmit={submit} className="space-y-3">
          <div className="space-y-1.5">
            <Label>{t("invoices.addForRiderRider")}</Label>
            {picked ? (
              <div className="flex items-center justify-between gap-2 rounded-md border px-3 py-2">
                <div className="min-w-0 text-sm">
                  <div className="truncate font-medium">{picked.rider_name || "—"}</div>
                  <IdentitySubtext
                    iqamaNumber={picked.iqama_number}
                    idNumber={picked.id_number}
                    area={picked.area}
                    t={t}
                  />
                </div>
                <Button type="button" size="sm" variant="ghost" onClick={() => setRiderId(null)}>
                  {t("invoices.addForRiderChange")}
                </Button>
              </div>
            ) : (
              <>
                <div className="relative">
                  <Search className="pointer-events-none absolute start-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-muted-foreground" />
                  <Input
                    value={search}
                    onChange={(e) => setSearch(e.target.value)}
                    placeholder={t("invoices.searchPlaceholder")}
                    className="ps-8"
                    autoFocus
                  />
                </div>
                <div className="max-h-56 overflow-y-auto rounded-md border">
                  {ridersQuery.isLoading ? (
                    <div className="flex justify-center py-4">
                      <Loader2 className="h-4 w-4 animate-spin text-muted-foreground" />
                    </div>
                  ) : matches.length === 0 ? (
                    <p className="px-3 py-3 text-xs text-muted-foreground">
                      {t("admin.dashboardSearchNotFound")}
                    </p>
                  ) : (
                    matches.map((r) => (
                      <button
                        key={r.id}
                        type="button"
                        onClick={() => setRiderId(r.id)}
                        className="block w-full border-b px-3 py-2 text-start text-sm last:border-0 hover:bg-accent"
                      >
                        <div className="font-medium">{r.rider_name || "—"}</div>
                        <IdentitySubtext
                          iqamaNumber={r.iqama_number}
                          idNumber={r.id_number}
                          area={r.area}
                          t={t}
                        />
                      </button>
                    ))
                  )}
                </div>
              </>
            )}
          </div>
          <div className="space-y-1.5">
            <Label>{t("invoices.addForRiderAmount")}</Label>
            <Input
              value={amount}
              onChange={(e) => setAmount(e.target.value)}
              inputMode="decimal"
              dir="ltr"
              className="w-40"
            />
            <p className="text-[11px] text-muted-foreground">{t("invoices.addForRiderHint")}</p>
          </div>
          <div className="space-y-1.5">
            <Label>{t("invoices.noteOptionalLabel")}</Label>
            <Textarea
              value={note}
              onChange={(e) => setNote(e.target.value)}
              rows={2}
              placeholder={t("invoices.notePlaceholder")}
            />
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

// One deduction (e.g. "سلف"): each rider's balance, what's been deducted in
// each month it was applied, and what's still owed.
function DeductionListView({
  listId,
  companyId,
  canEdit,
  onBack,
  t,
  lang,
}: {
  listId: string;
  companyId: string;
  canEdit: boolean;
  onBack: () => void;
  t: (key: TranslationKey) => string;
  lang: Lang;
}) {
  const queryClient = useQueryClient();
  const updateListFn = useServerFn(updateDeductionList);
  const uploadFn = useServerFn(uploadDeductionSheet);
  const updateBalanceFn = useServerFn(updateDeductionBalance);
  const deleteRowsFn = useServerFn(deleteDeductionRows);
  const addForRiderFn = useServerFn(addDeductionForRider);
  const setNoteFn = useServerFn(setDeductionRowNote);

  const detailKey = ["payroll-deduction-detail", listId];
  const detailQuery = useQuery({
    queryKey: detailKey,
    queryFn: () => getDeductionListDetail(supabase, listId),
  });
  const refreshAll = async () => {
    await queryClient.invalidateQueries({ queryKey: detailKey });
    queryClient.invalidateQueries({ queryKey: ["payroll-deduction-lists"] });
    queryClient.invalidateQueries({ queryKey: ["payroll-month-deductions"] });
    queryClient.invalidateQueries({ queryKey: ["payroll-deductions-report"] });
    notifyPayrollChanged();
  };

  const [name, setName] = useState<string | null>(null);
  const [percent, setPercent] = useState<string | null>(null);
  const [leftover, setLeftover] = useState<LeftoverTo | null>(null);
  const [savingList, setSavingList] = useState(false);
  const [uploadMode, setUploadMode] = useState<"replace" | "add">("replace");
  const [uploading, setUploading] = useState(false);
  const fileRef = useRef<HTMLInputElement>(null);
  const [pendingSheet, setPendingSheet] = useState<{
    parsed: ParsedExcel;
    candidates: string[];
    column: string;
  } | null>(null);
  const [search, setSearch] = usePersistentState("deductionList.search", "");
  const [sort, setSort] = usePersistentState<SortState>("deductionList.sort", null);
  const [selectedRows, setSelectedRows] = useState<Set<string>>(new Set());
  // Rows queued for deletion — the ticked ones, or a single row's trash icon.
  const [pendingDelete, setPendingDelete] = useState<string[] | null>(null);
  const [addOpen, setAddOpen] = useState(false);

  const list = detailQuery.data?.list;
  const isDebt = list?.kind === "debt";
  const months = detailQuery.data?.months ?? [];
  const nameValue = name ?? list?.name ?? "";
  const percentValue = percent ?? (list?.percent == null ? "" : String(list.percent));
  const leftoverValue: LeftoverTo = leftover ?? list?.leftoverTo ?? "same";

  const handleSaveList = async () => {
    const p = parsePercent(percentValue);
    if (p === "invalid") return toast.error(t("invoices.deductionPercentInvalid"));
    setSavingList(true);
    try {
      await updateListFn({
        data: {
          listId,
          name: nameValue.trim() || list!.name,
          percent: p,
          leftoverTo: leftoverValue,
        },
      });
      toast.success(t("invoices.deductionListSaved"));
      setName(null);
      setPercent(null);
      setLeftover(null);
      await refreshAll();
    } catch (err) {
      toast.error(errText(err, t("invoices.toastCellSaveFailed")));
    } finally {
      setSavingList(false);
    }
  };

  const uploadWithColumn = async (parsed: ParsedExcel, column: string) => {
    setUploading(true);
    try {
      const rows = parsed.rows
        .map((r) => ({
          iqama: cellText(r, parsed.iqamaColumn),
          id: cellText(r, parsed.idColumn),
          balance: Number(
            String(r[column] ?? "")
              .replace(/,/g, "")
              .trim(),
          ),
        }))
        .filter((r) => (r.iqama || r.id) && Number.isFinite(r.balance));
      if (rows.length === 0) throw new Error(t("invoices.toastEmptyFile"));
      const res = await uploadFn({ data: { listId, mode: uploadMode, rows } });
      toast.success(
        lang === "ar"
          ? `تم رفع الشيت (${res.matched} مطابق${res.unmatched ? `، ${res.unmatched} غير معروف` : ""})`
          : `Sheet uploaded (${res.matched} matched${res.unmatched ? `, ${res.unmatched} unmatched` : ""})`,
      );
      setPendingSheet(null);
      if (fileRef.current) fileRef.current.value = "";
      await refreshAll();
    } catch (err) {
      toast.error(errText(err, t("invoices.toastUploadFailed")));
    } finally {
      setUploading(false);
    }
  };

  const handleFile = async (file: File) => {
    try {
      const { parseExcelFile } = await import("@/lib/excel");
      const parsed = await parseExcelFile(file);
      if (!parsed.iqamaColumn && !parsed.idColumn) throw new Error(t("invoices.toastNoIdColumn"));
      if (parsed.rows.length === 0) throw new Error(t("invoices.toastEmptyFile"));
      const candidates = numericColumns(parsed);
      if (candidates.length === 0) throw new Error(t("invoices.deductionNoAmountColumn"));
      if (candidates.length === 1) await uploadWithColumn(parsed, candidates[0]);
      else setPendingSheet({ parsed, candidates, column: candidates[0] });
    } catch (err) {
      toast.error(errText(err, t("invoices.toastUploadFailed")));
      if (fileRef.current) fileRef.current.value = "";
    }
  };

  // The new balance (and what's left) shows immediately; the save runs
  // behind it and everything is re-read in the background afterwards.
  const handleBalanceSave = async (rowId: string, balance: number) => {
    type Detail = Awaited<ReturnType<typeof getDeductionListDetail>>;
    const previous = queryClient.getQueryData<Detail>(detailKey);
    if (previous) {
      queryClient.setQueryData<Detail>(detailKey, {
        ...previous,
        rows: previous.rows.map((r) =>
          r.id === rowId
            ? {
                ...r,
                balance,
                remaining: Math.round((balance + r.carried - r.deducted) * 100) / 100,
              }
            : r,
        ),
      });
    }
    try {
      await updateBalanceFn({ data: { rowId, balance } });
      void refreshAll();
    } catch (err) {
      if (previous) queryClient.setQueryData(detailKey, previous);
      toast.error(errText(err, t("invoices.toastCellSaveFailed")));
      throw err;
    }
  };

  const handleDeleteRows = async () => {
    if (!pendingDelete || pendingDelete.length === 0) return;
    try {
      await deleteRowsFn({ data: { listId, rowIds: pendingDelete } });
      toast.success(t("invoices.toastRowsDeleted"));
      setSelectedRows((prev) => {
        const next = new Set(prev);
        for (const id of pendingDelete) next.delete(id);
        return next;
      });
      await refreshAll();
    } catch (err) {
      toast.error(errText(err, t("invoices.toastRowsDeleteFailed")));
    } finally {
      setPendingDelete(null);
    }
  };

  const handleNoteSave = async (rowId: string, note: string | null) => {
    try {
      await setNoteFn({ data: { rowId, note } });
      toast.success(t("invoices.noteSaved"));
      await queryClient.invalidateQueries({ queryKey: detailKey });
    } catch (err) {
      toast.error(errText(err, t("invoices.toastCellSaveFailed")));
      throw err;
    }
  };

  const handleAddForRider = async (riderId: string, amount: number, note: string | null) => {
    try {
      await addForRiderFn({ data: { listId, riderId, amount, note } });
      toast.success(t("invoices.deductionListSaved"));
      await refreshAll();
    } catch (err) {
      toast.error(errText(err, t("invoices.toastCellSaveFailed")));
      throw err;
    }
  };

  const sortValue = (r: DeductionRowDetail, key: string): unknown => {
    if (key === "name") return r.riderName ?? r.matchedKey;
    if (key === "balance") return r.balance;
    if (key === "deducted") return r.deducted;
    if (key === "carried") return r.carried;
    if (key === "remaining") return r.remaining;
    if (key.startsWith("m:")) return r.byMonth[key.slice(2)];
    return null;
  };

  const rows = useMemo(() => {
    const all = detailQuery.data?.rows ?? [];
    const q = search.trim().toLowerCase();
    const filtered = !q
      ? all
      : all.filter(
          (r) =>
            (r.riderName ?? "").toLowerCase().includes(q) ||
            (r.iqamaNumber ?? "").includes(q) ||
            (r.idNumber ?? "").includes(q) ||
            r.matchedKey.toLowerCase().includes(q),
        );
    return sortRows(filtered, sort, sortValue);
  }, [detailQuery.data?.rows, search, sort]);

  const totals = useMemo(() => {
    let balance = 0;
    let deducted = 0;
    for (const r of detailQuery.data?.rows ?? []) {
      balance += r.balance;
      deducted += r.deducted;
    }
    return { balance, deducted, remaining: balance - deducted };
  }, [detailQuery.data?.rows]);

  const handleExport = () => {
    if (!detailQuery.data) return;
    const out = detailQuery.data.rows.map((r) => {
      const middle: Record<string, unknown> = { [t("invoices.deductionBalance")]: r.balance };
      for (const m of months) middle[monthLabel(m.month, m.year, lang)] = r.byMonth[m.key] ?? "";
      if (isDebt) middle[t("invoices.deductionCarried")] = r.carried;
      middle[t("invoices.deductionDeductedTotal")] = r.deducted;
      middle[t("invoices.deductionRemaining")] = r.remaining;
      if (r.note) middle[t("invoices.noteTitle")] = r.note;
      return buildExportRow(r, middle, t);
    });
    triggerExcelDownload(
      [{ name: detailQuery.data.list.name, rows: out }],
      detailQuery.data.list.name,
    );
  };

  const onSort = (key: string) => setSort((s) => nextSort(s, key));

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
        <>
          <Card>
            <CardHeader>
              <CardTitle className="flex items-center gap-2">
                <MinusCircle className="h-5 w-5 text-destructive" />
                {detailQuery.data.list.name}
              </CardTitle>
              <CardDescription>{t("invoices.deductionListDesc")}</CardDescription>
            </CardHeader>
            <CardContent className="space-y-4">
              <div className="flex flex-wrap items-end gap-3">
                <div className="space-y-1.5">
                  <Label>{t("invoices.nameLabel")}</Label>
                  <Input
                    value={nameValue}
                    onChange={(e) => setName(e.target.value)}
                    disabled={!canEdit}
                    className="w-56"
                  />
                </div>
                <div className="space-y-1.5">
                  <Label>{t("invoices.deductionDefaultPercentLabel")}</Label>
                  <div className="flex items-center gap-1">
                    <Input
                      value={percentValue}
                      onChange={(e) => setPercent(e.target.value)}
                      disabled={!canEdit}
                      inputMode="decimal"
                      dir="ltr"
                      placeholder="—"
                      className="w-24"
                    />
                    <span className="text-sm text-muted-foreground">%</span>
                  </div>
                </div>
                {canEdit && (
                  <Button size="sm" onClick={handleSaveList} disabled={savingList}>
                    {savingList ? <Loader2 className="h-4 w-4 animate-spin" /> : t("invoices.save")}
                  </Button>
                )}
              </div>
              {list?.kind === "custom" && (
                <div className="max-w-md">
                  <LeftoverChoice
                    value={leftoverValue}
                    onChange={setLeftover}
                    disabled={!canEdit}
                    t={t}
                  />
                </div>
              )}
              {canEdit && (
                <div className="space-y-1.5">
                  <Label>{t("invoices.deductionUploadLabel")}</Label>
                  <div className="flex flex-wrap items-center gap-2">
                    <Select
                      value={uploadMode}
                      onValueChange={(v) => setUploadMode(v as "replace" | "add")}
                    >
                      <SelectTrigger className="w-56">
                        <SelectValue />
                      </SelectTrigger>
                      <SelectContent>
                        <SelectItem value="replace">
                          {t("invoices.deductionModeReplace")}
                        </SelectItem>
                        <SelectItem value="add">{t("invoices.deductionModeAdd")}</SelectItem>
                      </SelectContent>
                    </Select>
                    <Input
                      ref={fileRef}
                      type="file"
                      accept=".xlsx,.xls,.csv"
                      disabled={uploading}
                      onChange={(e) => {
                        const f = e.target.files?.[0];
                        if (f) handleFile(f);
                      }}
                      className="max-w-xs"
                    />
                    {uploading ? (
                      <Loader2 className="h-4 w-4 shrink-0 animate-spin" />
                    ) : (
                      <Upload className="h-4 w-4 shrink-0 text-muted-foreground" />
                    )}
                  </div>
                  <p className="text-[11px] text-muted-foreground">
                    {t("invoices.deductionUploadHint")}
                  </p>
                </div>
              )}
              <div className="grid grid-cols-1 gap-2 sm:grid-cols-3">
                {[
                  { label: t("invoices.deductionBalance"), value: totals.balance, tone: "" },
                  {
                    label: t("invoices.deductionDeductedTotal"),
                    value: totals.deducted,
                    tone: "text-destructive",
                  },
                  { label: t("invoices.deductionRemaining"), value: totals.remaining, tone: "" },
                ].map((tile) => (
                  <div key={tile.label} className="rounded-md border px-3 py-2">
                    <div className="text-xs text-muted-foreground">{tile.label}</div>
                    <div className={`font-bold ${tile.tone}`} dir="ltr">
                      {tile.value.toLocaleString()}
                    </div>
                  </div>
                ))}
              </div>
            </CardContent>
          </Card>

          <Card>
            <CardHeader className="flex flex-row flex-wrap items-center justify-between gap-2 space-y-0">
              <CardTitle className="flex items-center gap-2 text-base">
                {t("invoices.rowsTitle")}
                <RiderCount shown={rows.length} t={t} />
              </CardTitle>
              <div className="flex flex-wrap items-center gap-2">
                {canEdit && (
                  <Button size="sm" className="gap-1.5" onClick={() => setAddOpen(true)}>
                    <UserPlus className="h-3.5 w-3.5" />
                    {t("invoices.addForRiderButton")}
                  </Button>
                )}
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
              <p className="text-[11px] text-muted-foreground">
                {t("invoices.deductionMonthsHint")}
                {isDebt && ` ${t("invoices.debtCarryHint")}`}
              </p>
              {canEdit && selectedRows.size > 0 && (
                <div className="flex flex-wrap items-center gap-2 rounded-md bg-muted px-2.5 py-2">
                  <span className="text-xs text-muted-foreground">{selectedRows.size} ✓</span>
                  <Button
                    size="sm"
                    variant="destructive"
                    className="h-7 gap-1 text-xs"
                    onClick={() => setPendingDelete([...selectedRows])}
                  >
                    <Trash2 className="h-3 w-3" />
                    {t("invoices.deleteSelectedButton")}
                  </Button>
                </div>
              )}
              {rows.length === 0 ? (
                <p className="text-sm text-muted-foreground">{t("invoices.noRowsYet")}</p>
              ) : (
                <div className="max-h-[65vh] overflow-auto rounded-md border">
                  <Table wrapperClassName="overflow-visible" className={GRID_TABLE}>
                    <TableHeader>
                      <TableRow>
                        <TableHead className={STICKY_CORNER_CHECK}>
                          <Checkbox
                            checked={rows.length > 0 && rows.every((r) => selectedRows.has(r.id))}
                            onCheckedChange={(v) =>
                              setSelectedRows(v ? new Set(rows.map((r) => r.id)) : new Set())
                            }
                          />
                        </TableHead>
                        <TableHead className={STICKY_CORNER_NAME}>
                          <SortButton sortKey="name" sort={sort} onSort={onSort}>
                            {t("admin.riderNameLabel")}
                          </SortButton>
                        </TableHead>
                        <TableHead className={STICKY_HEAD}>
                          <SortButton sortKey="balance" sort={sort} onSort={onSort}>
                            {t("invoices.deductionBalance")}
                          </SortButton>
                        </TableHead>
                        {months.map((m) => (
                          <TableHead key={m.key} className={STICKY_HEAD}>
                            <SortButton sortKey={`m:${m.key}`} sort={sort} onSort={onSort}>
                              {monthLabel(m.month, m.year, lang)}
                            </SortButton>
                          </TableHead>
                        ))}
                        {isDebt && (
                          <TableHead className={STICKY_HEAD}>
                            <SortButton sortKey="carried" sort={sort} onSort={onSort}>
                              {t("invoices.deductionCarried")}
                            </SortButton>
                          </TableHead>
                        )}
                        <TableHead className={STICKY_HEAD}>
                          <SortButton sortKey="deducted" sort={sort} onSort={onSort}>
                            {t("invoices.deductionDeductedTotal")}
                          </SortButton>
                        </TableHead>
                        <TableHead className={STICKY_HEAD}>
                          <SortButton sortKey="remaining" sort={sort} onSort={onSort}>
                            {t("invoices.deductionRemaining")}
                          </SortButton>
                        </TableHead>
                        {canEdit && <TableHead className={`${STICKY_HEAD} w-10`} />}
                      </TableRow>
                    </TableHeader>
                    <TableBody>
                      {rows.map((r) => (
                        <TableRow
                          key={r.id}
                          data-state={selectedRows.has(r.id) ? "selected" : undefined}
                        >
                          <TableCell className={STICKY_CHECK_COL}>
                            <Checkbox
                              checked={selectedRows.has(r.id)}
                              onCheckedChange={(v) =>
                                setSelectedRows((prev) => {
                                  const next = new Set(prev);
                                  if (v) next.add(r.id);
                                  else next.delete(r.id);
                                  return next;
                                })
                              }
                            />
                          </TableCell>
                          <TableCell
                            className={`${STICKY_NAME_COL} text-xs font-medium whitespace-nowrap`}
                          >
                            {r.riderName ?? (
                              <Badge variant="outline" className="whitespace-nowrap">
                                {t("invoices.unmatchedLabel")}: {r.matchedKey}
                              </Badge>
                            )}
                            <RiderNoteButton
                              note={r.note}
                              riderLabel={r.riderName ?? r.matchedKey}
                              canEdit={canEdit}
                              onSave={(n) => handleNoteSave(r.id, n)}
                              t={t}
                            />
                            <IdentitySubtext
                              iqamaNumber={r.iqamaNumber}
                              idNumber={r.idNumber}
                              area={r.area}
                              t={t}
                            />
                          </TableCell>
                          <TableCell className="p-1">
                            <NumberEditCell
                              key={`b:${r.balance}`}
                              initial={r.balance}
                              canEdit={canEdit}
                              allowBlank={false}
                              onSave={(n) => handleBalanceSave(r.id, n ?? r.balance)}
                            />
                          </TableCell>
                          {months.map((m) => (
                            <TableCell key={m.key} className="text-xs whitespace-nowrap" dir="ltr">
                              {r.byMonth[m.key] === undefined ? (
                                <span className="text-muted-foreground">—</span>
                              ) : (
                                <span className="text-destructive">
                                  −{r.byMonth[m.key].toLocaleString()}
                                </span>
                              )}
                              {r.carriedByMonth[m.key] !== undefined && (
                                <div className="text-[10px] text-amber-700 dark:text-amber-500">
                                  +{r.carriedByMonth[m.key].toLocaleString()}{" "}
                                  {t("invoices.carriedShort")}
                                </div>
                              )}
                            </TableCell>
                          ))}
                          {isDebt && (
                            <TableCell
                              className="text-xs whitespace-nowrap text-amber-700 dark:text-amber-500"
                              dir="ltr"
                            >
                              {r.carried ? r.carried.toLocaleString() : "—"}
                            </TableCell>
                          )}
                          <TableCell
                            className="text-xs whitespace-nowrap text-destructive"
                            dir="ltr"
                          >
                            {r.deducted.toLocaleString()}
                          </TableCell>
                          <TableCell className="text-xs font-bold whitespace-nowrap" dir="ltr">
                            {r.remaining.toLocaleString()}
                          </TableCell>
                          {canEdit && (
                            <TableCell className="p-1">
                              <Button
                                type="button"
                                size="icon"
                                variant="ghost"
                                className="h-7 w-7 text-destructive"
                                title={t("admin.delete")}
                                onClick={() => setPendingDelete([r.id])}
                              >
                                <Trash2 className="h-3.5 w-3.5" />
                              </Button>
                            </TableCell>
                          )}
                        </TableRow>
                      ))}
                    </TableBody>
                  </Table>
                </div>
              )}
            </CardContent>
          </Card>
        </>
      )}

      <Dialog open={!!pendingSheet} onOpenChange={(v) => !v && setPendingSheet(null)}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>{t("invoices.deductionPickAmountColumn")}</DialogTitle>
          </DialogHeader>
          {pendingSheet && (
            <Select
              value={pendingSheet.column}
              onValueChange={(column) => setPendingSheet({ ...pendingSheet, column })}
            >
              <SelectTrigger>
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {pendingSheet.candidates.map((c) => (
                  <SelectItem key={c} value={c}>
                    {c}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          )}
          <DialogFooter>
            <Button
              disabled={uploading}
              onClick={() =>
                pendingSheet && uploadWithColumn(pendingSheet.parsed, pendingSheet.column)
              }
            >
              {uploading ? <Loader2 className="h-4 w-4 animate-spin" /> : t("invoices.fillSubmit")}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <AddForRiderDialog
        companyId={companyId}
        open={addOpen}
        onOpenChange={setAddOpen}
        onSubmit={handleAddForRider}
        t={t}
      />

      <AlertDialog open={!!pendingDelete} onOpenChange={(v) => !v && setPendingDelete(null)}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>{t("invoices.deleteRowsConfirmTitle")}</AlertDialogTitle>
            <AlertDialogDescription>{t("invoices.deductionDeleteRowsDesc")}</AlertDialogDescription>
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

// "الخصومات" tab — the company's deduction lists (سلف، مديونيات، بنزين…).
// Not tied to a month: upload balances once, then apply them month by month
// from the salary tab.
export function DeductionsTab({
  companyId,
  canEdit,
  t,
  lang,
}: {
  companyId: string;
  canEdit: boolean;
  t: (key: TranslationKey) => string;
  lang: Lang;
}) {
  const queryClient = useQueryClient();
  const createFn = useServerFn(createDeductionList);
  const deleteFn = useServerFn(deleteDeductionList);
  const listsKey = ["payroll-deduction-lists", companyId];
  const listsQuery = useQuery({
    queryKey: listsKey,
    queryFn: () => listDeductionLists(supabase, companyId),
  });

  const [selectedListId, setSelectedListId] = useState<string | null>(null);
  const [createOpen, setCreateOpen] = useState(false);
  const [name, setName] = useState("");
  const [percent, setPercent] = useState("");
  const [leftoverTo, setLeftoverTo] = useState<LeftoverTo>("same");
  const [creating, setCreating] = useState(false);
  const [deletingId, setDeletingId] = useState<string | null>(null);

  // "سلف" and "مديونيات سابقة" always exist — created the first time an
  // editor opens this page.
  const ensureFn = useServerFn(ensureFixedDeductionLists);
  const ensuredRef = useRef(false);
  const lists = listsQuery.data;
  useEffect(() => {
    if (!lists || !canEdit || ensuredRef.current) return;
    const kinds = new Set(lists.map((l) => l.kind));
    if (kinds.has("advance") && kinds.has("debt")) return;
    ensuredRef.current = true;
    ensureFn()
      .then(() => queryClient.invalidateQueries({ queryKey: ["payroll-deduction-lists"] }))
      .catch((err) => toast.error(errText(err, t("invoices.toastCreateFailed"))));
  }, [lists, canEdit, ensureFn, queryClient, t]);

  if (selectedListId) {
    return (
      <DeductionListView
        listId={selectedListId}
        companyId={companyId}
        canEdit={canEdit}
        onBack={() => setSelectedListId(null)}
        t={t}
        lang={lang}
      />
    );
  }

  const handleCreate = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!name.trim()) return;
    const p = parsePercent(percent);
    if (p === "invalid") return toast.error(t("invoices.deductionPercentInvalid"));
    setCreating(true);
    try {
      const res = await createFn({ data: { name: name.trim(), percent: p, leftoverTo } });
      setName("");
      setPercent("");
      setLeftoverTo("same");
      setCreateOpen(false);
      queryClient.invalidateQueries({ queryKey: ["payroll-deduction-lists"] });
      setSelectedListId(res.id);
    } catch (err) {
      toast.error(errText(err, t("invoices.toastCreateFailed")));
    } finally {
      setCreating(false);
    }
  };

  const handleDelete = async () => {
    if (!deletingId) return;
    try {
      await deleteFn({ data: { listId: deletingId } });
      toast.success(t("invoices.toastDeleted"));
      queryClient.invalidateQueries({ queryKey: ["payroll-deduction-lists"] });
      queryClient.invalidateQueries({ queryKey: ["payroll-month-deductions"] });
      notifyPayrollChanged();
    } catch (err) {
      toast.error(errText(err, t("invoices.toastDeleteFailed")));
    } finally {
      setDeletingId(null);
    }
  };

  return (
    <Card>
      <CardHeader className="flex flex-row flex-wrap items-center justify-between gap-2 space-y-0">
        <div>
          <CardTitle className="flex items-center gap-2 text-base">
            <MinusCircle className="h-5 w-5 text-destructive" />
            {t("invoices.companyDeductionsTitle")}
          </CardTitle>
          <CardDescription>{t("invoices.companyDeductionsDesc")}</CardDescription>
        </div>
        {canEdit && (
          <Button size="sm" className="gap-1.5" onClick={() => setCreateOpen(true)}>
            <Plus className="h-3.5 w-3.5" />
            {t("invoices.createDeductionList")}
          </Button>
        )}
      </CardHeader>
      <CardContent>
        {listsQuery.isLoading ? (
          <div className="flex justify-center py-6">
            <Loader2 className="h-5 w-5 animate-spin text-muted-foreground" />
          </div>
        ) : (listsQuery.data ?? []).length === 0 ? (
          <p className="py-4 text-center text-sm text-muted-foreground">
            {t("invoices.noDeductionLists")}
          </p>
        ) : (
          <Table className={GRID_TABLE}>
            <TableHeader>
              <TableRow>
                <TableHead>{t("invoices.nameLabel")}</TableHead>
                <TableHead>{t("invoices.riderCountLabel")}</TableHead>
                <TableHead>{t("invoices.deductionBalance")}</TableHead>
                <TableHead>{t("invoices.deductionCarried")}</TableHead>
                <TableHead>{t("invoices.deductionDeductedTotal")}</TableHead>
                <TableHead>{t("invoices.deductionRemaining")}</TableHead>
                <TableHead className="text-end" />
              </TableRow>
            </TableHeader>
            <TableBody>
              {listsQuery.data!.map((l) => (
                <TableRow
                  key={l.id}
                  className="cursor-pointer"
                  onClick={() => setSelectedListId(l.id)}
                >
                  <TableCell className="font-medium whitespace-nowrap">
                    {l.name}
                    {l.percent !== null && (
                      <span className="ms-1.5 text-xs text-muted-foreground">({l.percent}%)</span>
                    )}
                    {l.leftoverTo === "debt" && (
                      <Badge variant="outline" className="ms-1.5 text-[10px]">
                        {t("invoices.leftoverDebtBadge")}
                      </Badge>
                    )}
                    {l.kind !== "custom" && (
                      <Badge variant="secondary" className="ms-1.5 gap-1 text-[10px]">
                        <Lock className="h-2.5 w-2.5" />
                        {t("invoices.fixedBadge")}
                      </Badge>
                    )}
                  </TableCell>
                  <TableCell>{l.riderCount}</TableCell>
                  <TableCell dir="ltr" className="text-start">
                    {l.totalBalance.toLocaleString()}
                  </TableCell>
                  <TableCell dir="ltr" className="text-start text-amber-700 dark:text-amber-500">
                    {l.totalCarried ? l.totalCarried.toLocaleString() : "—"}
                  </TableCell>
                  <TableCell dir="ltr" className="text-start text-destructive">
                    {l.totalDeducted.toLocaleString()}
                  </TableCell>
                  <TableCell dir="ltr" className="text-start font-bold">
                    {l.remaining.toLocaleString()}
                  </TableCell>
                  <TableCell className="text-end" onClick={(e) => e.stopPropagation()}>
                    {canEdit && l.kind === "custom" && (
                      <Button
                        size="icon"
                        variant="ghost"
                        className="h-8 w-8"
                        onClick={() => setDeletingId(l.id)}
                      >
                        <Trash2 className="h-3.5 w-3.5" />
                      </Button>
                    )}
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        )}
      </CardContent>

      <Dialog open={createOpen} onOpenChange={setCreateOpen}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>{t("invoices.createDeductionList")}</DialogTitle>
          </DialogHeader>
          <form onSubmit={handleCreate} className="space-y-3">
            <div className="space-y-1.5">
              <Label>{t("invoices.nameLabel")}</Label>
              <Input
                value={name}
                onChange={(e) => setName(e.target.value)}
                placeholder={t("invoices.deductionNamePlaceholder")}
                autoFocus
                required
              />
            </div>
            <div className="space-y-1.5">
              <Label>{t("invoices.deductionDefaultPercentLabel")}</Label>
              <div className="flex items-center gap-1">
                <Input
                  value={percent}
                  onChange={(e) => setPercent(e.target.value)}
                  inputMode="decimal"
                  dir="ltr"
                  placeholder="20"
                  className="w-24"
                />
                <span className="text-sm text-muted-foreground">%</span>
              </div>
              <p className="text-[11px] text-muted-foreground">
                {t("invoices.deductionPercentHint")}
              </p>
            </div>
            <LeftoverChoice value={leftoverTo} onChange={setLeftoverTo} t={t} />
            <DialogFooter>
              <Button type="submit" disabled={creating}>
                {creating ? (
                  <Loader2 className="h-4 w-4 animate-spin" />
                ) : (
                  t("invoices.createSubmit")
                )}
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>

      <AlertDialog open={!!deletingId} onOpenChange={(v) => !v && setDeletingId(null)}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>{t("invoices.deleteDeductionListTitle")}</AlertDialogTitle>
            <AlertDialogDescription>{t("invoices.deleteDeductionListDesc")}</AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>{t("admin.cancel")}</AlertDialogCancel>
            <AlertDialogAction
              className="bg-destructive text-destructive-foreground hover:bg-destructive/90"
              onClick={handleDelete}
            >
              {t("admin.delete")}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </Card>
  );
}
