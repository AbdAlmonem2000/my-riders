import { useState, type ReactNode } from "react";
import { toast } from "sonner";
import { ArrowDown, ArrowUp, ArrowUpDown, Loader2, StickyNote } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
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
import type { ColumnRole } from "@/lib/payroll-invoices.functions";
import { numericCell } from "@/lib/reports.functions";
import { MONTH_NAMES_AR, MONTH_NAMES_EN } from "@/lib/month-label";
import type { Lang, TranslationKey } from "@/lib/i18n";

// Shared by every export button on this page — builds one sheet of a
// (possibly multi-sheet) workbook.
export async function triggerExcelDownload(
  sheets: { name: string; rows: Record<string, unknown>[] }[],
  fileName: string,
) {
  const XLSX = await import("xlsx");
  const workbook = XLSX.utils.book_new();
  const usedNames = new Set<string>();
  for (const s of sheets) {
    const sheet = XLSX.utils.json_to_sheet(s.rows);
    // Sheet names can't exceed 31 chars or contain []:*?/\ — a platform name
    // (e.g. a company's own chosen invoice name) could easily hit either.
    // Two different invoices can also share a name (or collide only once
    // truncated to 31 chars) — SheetJS throws outright on a duplicate sheet
    // name, so a numbered suffix is appended until it's unique.
    const base = (s.name.replace(/[[\]:*?/\\]/g, " ").slice(0, 31) || "Sheet").trim() || "Sheet";
    let safeName = base;
    let suffix = 2;
    while (usedNames.has(safeName)) {
      safeName = `${base.slice(0, 28)} ${suffix}`;
      suffix++;
    }
    usedNames.add(safeName);
    XLSX.utils.book_append_sheet(workbook, sheet, safeName);
  }
  const buffer = XLSX.write(workbook, { bookType: "xlsx", type: "array" });
  const blob = new Blob([buffer], {
    type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
  });
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = `${fileName.replace(/\.[^./]+$/, "")}.xlsx`;
  document.body.appendChild(link);
  link.click();
  link.remove();
  URL.revokeObjectURL(url);
}

export interface RowIdentity {
  riderName: string | null;
  iqamaNumber: string | null;
  idNumber: string | null;
  area: string | null;
  matchedKey: string;
}

// Every exported sheet (per-invoice or the monthly summary) follows the same
// column order: name, Iqama, ID, then whatever data the sheet is about, with
// the rider's area always LAST — regardless of whether the original upload
// only ever carried an Iqama or only an ID, both (and the area) come from
// the rider's own record, not from whichever column happened to be in the
// uploaded sheet.
export function buildExportRow(
  identity: RowIdentity,
  middle: Record<string, unknown>,
  t: (key: TranslationKey) => string,
): Record<string, unknown> {
  const row: Record<string, unknown> = {};
  row[t("admin.riderNameLabel")] =
    identity.riderName ?? `${t("invoices.unmatchedLabel")}: ${identity.matchedKey}`;
  row[t("invoices.iqamaLabel")] = identity.iqamaNumber ?? "";
  row[t("invoices.idNumberLabel")] = identity.idNumber ?? "";
  Object.assign(row, middle);
  row[t("rider.areaLabel")] = identity.area ?? "";
  return row;
}

export function MonthYearPicker({
  month,
  year,
  onMonthChange,
  onYearChange,
  lang,
}: {
  month: string;
  year: string;
  onMonthChange: (v: string) => void;
  onYearChange: (v: string) => void;
  lang: Lang;
}) {
  return (
    <div className="flex items-center gap-2">
      <Select value={month} onValueChange={onMonthChange}>
        <SelectTrigger className="w-36">
          <SelectValue />
        </SelectTrigger>
        <SelectContent>
          {(lang === "en" ? MONTH_NAMES_EN : MONTH_NAMES_AR).map((name, i) => (
            <SelectItem key={i + 1} value={String(i + 1)}>
              {name}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
      <Input
        value={year}
        onChange={(e) => onYearChange(e.target.value.replace(/\D/g, "").slice(0, 4))}
        inputMode="numeric"
        dir="ltr"
        placeholder="YYYY"
        className="w-24"
      />
    </div>
  );
}

export function ColumnRolePicker({
  value,
  onChange,
  disabled,
  t,
}: {
  value: ColumnRole;
  onChange: (v: ColumnRole) => void;
  disabled: boolean;
  t: (key: TranslationKey) => string;
}) {
  const options: { value: ColumnRole; label: string }[] = [
    { value: "ignore", label: t("invoices.roleIgnore") },
    { value: "addition", label: t("invoices.roleAddition") },
    { value: "deduction", label: t("invoices.roleDeduction") },
  ];
  return (
    <div className="flex flex-wrap gap-1">
      {options.map((opt) => (
        <Button
          key={opt.value}
          type="button"
          size="sm"
          variant={value === opt.value ? "default" : "outline"}
          disabled={disabled}
          className="h-7 px-2 text-xs"
          onClick={() => onChange(opt.value)}
        >
          {opt.label}
        </Button>
      ))}
    </div>
  );
}

export function roleSign(role: ColumnRole): string {
  if (role === "addition") return "+";
  if (role === "deduction") return "−";
  return "";
}

// Shown under the rider's name in every table — identity details (Iqama,
// ID, area) never participate in any addition/deduction/edit, so they never
// need their own big column in the wide data table; this is purely a
// read-only caption.
export function IdentitySubtext({
  iqamaNumber,
  idNumber,
  area,
  t,
}: {
  iqamaNumber: string | null;
  idNumber: string | null;
  area: string | null;
  t: (key: TranslationKey) => string;
}) {
  const parts: string[] = [];
  if (iqamaNumber) parts.push(`${t("invoices.iqamaLabel")}: ${iqamaNumber}`);
  if (idNumber) parts.push(`${t("invoices.idNumberLabel")}: ${idNumber}`);
  if (area) parts.push(area);
  if (parts.length === 0) return null;
  return (
    <div className="mt-0.5 text-[10px] leading-tight whitespace-nowrap text-muted-foreground">
      {parts.join(" · ")}
    </div>
  );
}

// One figure in a "ملخص سريع" grid.
export function StatTile({
  label,
  value,
  tone,
  strong,
  split,
}: {
  label: string;
  value: number;
  tone?: "add" | "deduct" | "neutral";
  strong?: boolean;
  // A deduction's total split into what was collected and what was carried.
  split?: { collectedLabel: string; collected: number; carriedLabel: string; carried: number };
}) {
  const color = tone === "deduct" ? "text-destructive" : tone === "add" ? "text-emerald-600" : "";
  const fmt = (n: number) => (Math.round(n * 100) / 100).toLocaleString();
  return (
    <div
      className={`rounded-md border px-3 py-2 ${strong ? "border-primary/40 bg-primary/5" : ""}`}
    >
      <div className="truncate text-xs text-muted-foreground" title={label}>
        {label}
      </div>
      <div className={`font-bold ${color}`} dir="ltr">
        {fmt(value)}
      </div>
      {split && (
        <div className="mt-1 space-y-0.5 border-t pt-1 text-[11px] leading-tight">
          <div className="flex justify-between gap-2">
            <span className="text-muted-foreground">{split.collectedLabel}</span>
            <span dir="ltr" className="font-semibold text-emerald-700">
              {fmt(split.collected)}
            </span>
          </div>
          <div className="flex justify-between gap-2">
            <span className="text-muted-foreground">{split.carriedLabel}</span>
            <span dir="ltr" className="font-semibold text-amber-600">
              {fmt(split.carried)}
            </span>
          </div>
        </div>
      )}
    </div>
  );
}

// A titled group of tiles inside the summary card.
export function StatGroup({ title, children }: { title: string; children: ReactNode }) {
  return (
    <div className="space-y-1.5">
      <div className="text-xs font-medium text-muted-foreground">{title}</div>
      <div className="grid grid-cols-2 gap-2 sm:grid-cols-3 md:grid-cols-4">{children}</div>
    </div>
  );
}

// A per-rider note that never takes a column: a small icon next to the
// rider's name — filled amber when there is a note (hover shows it, click
// opens it), and only for editors a faint icon to add one.
export function RiderNoteButton({
  note,
  riderLabel,
  canEdit,
  onSave,
  t,
}: {
  note: string | null | undefined;
  riderLabel: string;
  canEdit: boolean;
  onSave: (note: string | null) => Promise<void>;
  t: (key: TranslationKey) => string;
}) {
  const [open, setOpen] = useState(false);
  const [text, setText] = useState("");
  const [saving, setSaving] = useState(false);
  const has = !!note && note.trim() !== "";
  if (!has && !canEdit) return null;

  const save = async () => {
    setSaving(true);
    try {
      await onSave(text.trim() === "" ? null : text.trim());
      setOpen(false);
    } catch {
      // the caller already showed the error
    } finally {
      setSaving(false);
    }
  };

  return (
    <>
      <button
        type="button"
        onClick={(e) => {
          e.stopPropagation();
          setText(note ?? "");
          setOpen(true);
        }}
        title={has ? note! : t("invoices.noteAdd")}
        className={
          "ms-1 inline-flex h-5 w-5 shrink-0 items-center justify-center rounded align-middle " +
          (has
            ? "text-amber-500 hover:text-amber-600"
            : "text-muted-foreground/40 hover:text-muted-foreground")
        }
      >
        <StickyNote className={`h-3.5 w-3.5 ${has ? "fill-amber-200 dark:fill-amber-900" : ""}`} />
      </button>
      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent className="sm:max-w-md">
          <DialogHeader>
            <DialogTitle>
              {t("invoices.noteTitle")} — {riderLabel}
            </DialogTitle>
          </DialogHeader>
          {canEdit ? (
            <Textarea
              value={text}
              onChange={(e) => setText(e.target.value)}
              rows={5}
              autoFocus
              placeholder={t("invoices.notePlaceholder")}
            />
          ) : (
            <p className="whitespace-pre-wrap text-sm">{note}</p>
          )}
          {canEdit && (
            <DialogFooter className="gap-2">
              {has && (
                <Button
                  type="button"
                  variant="ghost"
                  className="text-destructive"
                  disabled={saving}
                  onClick={() => {
                    setText("");
                    void (async () => {
                      setSaving(true);
                      try {
                        await onSave(null);
                        setOpen(false);
                      } catch {
                        // already shown
                      } finally {
                        setSaving(false);
                      }
                    })();
                  }}
                >
                  {t("invoices.noteDelete")}
                </Button>
              )}
              <Button type="button" onClick={save} disabled={saving}>
                {saving ? <Loader2 className="h-4 w-4 animate-spin" /> : t("invoices.save")}
              </Button>
            </DialogFooter>
          )}
        </DialogContent>
      </Dialog>
    </>
  );
}

// The header row sticks to the top of the table's scroll box, and the
// checkbox + rider-name columns stick to its start edge while scrolling
// sideways — the name column is offset by the checkbox column's fixed width
// so the two never overlap.
export const STICKY_HEAD = "sticky top-0 z-20 bg-background whitespace-nowrap text-xs";

// Pinning the side columns only kicks in from tablet width up — on a phone
// they'd eat the whole screen and leave no room for the values themselves.
export const STICKY_CORNER_CHECK =
  "sticky top-0 z-30 bg-background w-10 min-w-10 max-w-10 md:start-0";

export const STICKY_CORNER_NAME =
  "sticky top-0 z-30 bg-background whitespace-nowrap text-xs md:start-10";

export const STICKY_CHECK_COL = "bg-background w-10 min-w-10 max-w-10 md:sticky md:start-0 md:z-10";

export const STICKY_NAME_COL = "bg-background md:sticky md:start-10 md:z-10";

// Every accounts table draws a line between each column and each row.
// border-separate (not collapse) so the lines stay on the sticky header and
// the pinned name/checkbox columns while scrolling; the outer frame comes
// from the scroll box's own border, so the last column/row get none.
// Everything in a cell sits in the middle of its column: the text, the
// flex rows inside it (sort buttons, edit boxes + their icons) and the
// numbers typed into an edit box.
export const GRID_TABLE =
  "border-separate border-spacing-0 [&_th]:border-b [&_th]:border-e [&_td]:border-b [&_td]:border-e [&_th]:border-border [&_td]:border-border [&_tr>*:last-child]:border-e-0 [&_tbody>tr:last-child>td]:border-b-0 [&_th]:text-center [&_td]:text-center [&_th_.flex]:justify-center [&_td_.flex]:justify-center [&_td_input]:text-center";

export type FillScope = "all" | "selected";

// "Everyone" vs "only the riders ticked in the table" — the second choice
// is only offered when something is actually ticked.
export function ScopePicker({
  value,
  onChange,
  selectedCount,
  t,
}: {
  value: FillScope;
  onChange: (v: FillScope) => void;
  selectedCount: number;
  t: (key: TranslationKey) => string;
}) {
  if (selectedCount === 0) {
    return <p className="text-[11px] text-muted-foreground">{t("invoices.scopeAllHint")}</p>;
  }
  return (
    <div className="flex flex-wrap gap-1">
      <Button
        type="button"
        size="sm"
        variant={value === "all" ? "default" : "outline"}
        className="h-7 px-2 text-xs"
        onClick={() => onChange("all")}
      >
        {t("invoices.scopeAll")}
      </Button>
      <Button
        type="button"
        size="sm"
        variant={value === "selected" ? "default" : "outline"}
        className="h-7 px-2 text-xs"
        onClick={() => onChange("selected")}
      >
        {t("invoices.scopeSelected")} ({selectedCount})
      </Button>
    </div>
  );
}

export function AddDeductPicker({
  value,
  onChange,
  t,
}: {
  value: ColumnRole;
  onChange: (v: ColumnRole) => void;
  t: (key: TranslationKey) => string;
}) {
  return (
    <div className="flex flex-wrap gap-1">
      {(["addition", "deduction"] as const).map((r) => (
        <Button
          key={r}
          type="button"
          size="sm"
          variant={value === r ? "default" : "outline"}
          className="h-7 px-2 text-xs"
          onClick={() => onChange(r)}
        >
          {r === "addition" ? t("invoices.roleAddition") : t("invoices.roleDeduction")}
        </Button>
      ))}
    </div>
  );
}

// Used by both the invoice page and the month summary: name the column,
// mark it addition/deduction, and optionally give it a starting value for
// every rider or only the ticked ones — any rider can still be edited
// individually in the table afterward.
export function AddColumnDialog({
  open,
  onOpenChange,
  onSubmit,
  selectedCount,
  allowIgnore = true,
  t,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onSubmit: (input: {
    columnName: string;
    role: ColumnRole;
    value: string;
    note: string;
    scope: FillScope;
  }) => Promise<void>;
  selectedCount: number;
  allowIgnore?: boolean;
  t: (key: TranslationKey) => string;
}) {
  const [columnName, setColumnName] = useState("");
  const [role, setRole] = useState<ColumnRole>("addition");
  const [value, setValue] = useState("");
  const [note, setNote] = useState("");
  const [scope, setScope] = useState<FillScope>("all");
  const [saving, setSaving] = useState(false);

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!columnName.trim()) return;
    setSaving(true);
    try {
      await onSubmit({
        columnName: columnName.trim(),
        role,
        value: value.trim(),
        note,
        scope: selectedCount > 0 ? scope : "all",
      });
      setColumnName("");
      setRole("addition");
      setValue("");
      setNote("");
      setScope("all");
      onOpenChange(false);
    } catch {
      // The caller already showed the error toast — keep the dialog open.
    } finally {
      setSaving(false);
    }
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>{t("invoices.addColumnButton")}</DialogTitle>
        </DialogHeader>
        <form onSubmit={submit} className="space-y-3">
          <div className="space-y-1.5">
            <Label>{t("invoices.columnNameLabel")}</Label>
            <Input
              value={columnName}
              onChange={(e) => setColumnName(e.target.value)}
              autoFocus
              required
            />
          </div>
          <div className="space-y-1.5">
            <Label>{t("invoices.roleLabel")}</Label>
            {allowIgnore ? (
              <ColumnRolePicker value={role} onChange={setRole} disabled={false} t={t} />
            ) : (
              <AddDeductPicker value={role} onChange={setRole} t={t} />
            )}
          </div>
          <div className="space-y-1.5">
            <Label>{t("invoices.columnValueLabel")}</Label>
            <Input value={value} onChange={(e) => setValue(e.target.value)} inputMode="decimal" />
            <ScopePicker value={scope} onChange={setScope} selectedCount={selectedCount} t={t} />
          </div>
          <div className="space-y-1.5">
            <Label>{t("invoices.columnNoteLabel")}</Label>
            <Input value={note} onChange={(e) => setNote(e.target.value)} />
          </div>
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

// Sets one value in an existing manual column for everyone (or only the
// ticked riders) in one go. A blank value clears it.
export function FillColumnDialog({
  columnName,
  onOpenChange,
  onSubmit,
  selectedCount,
  t,
}: {
  columnName: string | null;
  onOpenChange: (open: boolean) => void;
  onSubmit: (input: { value: string; scope: FillScope }) => Promise<void>;
  selectedCount: number;
  t: (key: TranslationKey) => string;
}) {
  const [value, setValue] = useState("");
  const [scope, setScope] = useState<FillScope>("all");
  const [saving, setSaving] = useState(false);

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    setSaving(true);
    try {
      await onSubmit({ value: value.trim(), scope: selectedCount > 0 ? scope : "all" });
      setValue("");
      setScope("all");
      onOpenChange(false);
    } catch {
      // Error already toasted by the caller.
    } finally {
      setSaving(false);
    }
  };

  return (
    <Dialog open={columnName !== null} onOpenChange={onOpenChange}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>
            {t("invoices.fillColumnTitle")}: {columnName}
          </DialogTitle>
        </DialogHeader>
        <form onSubmit={submit} className="space-y-3">
          <div className="space-y-1.5">
            <Label>{t("invoices.fillValueLabel")}</Label>
            <Input
              value={value}
              onChange={(e) => setValue(e.target.value)}
              inputMode="decimal"
              autoFocus
            />
            <p className="text-[11px] text-muted-foreground">{t("invoices.fillBlankHint")}</p>
          </div>
          <ScopePicker value={scope} onChange={setScope} selectedCount={selectedCount} t={t} />
          <DialogFooter>
            <Button type="submit" disabled={saving}>
              {saving ? <Loader2 className="h-4 w-4 animate-spin" /> : t("invoices.fillSubmit")}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

// One editable cell of a month-summary manual column — saved on blur; a
// blank cell clears that rider's value.
export function SummaryValueCell({
  initial,
  canEdit,
  onSave,
}: {
  initial: number | undefined;
  canEdit: boolean;
  onSave: (value: number | null) => Promise<void>;
}) {
  const [text, setText] = useState(initial === undefined ? "" : String(initial));
  const [saving, setSaving] = useState(false);
  const [invalid, setInvalid] = useState(false);

  const handleBlur = async () => {
    const trimmed = text.trim();
    const original = initial === undefined ? "" : String(initial);
    if (trimmed === original) return;
    const n = trimmed === "" ? null : Number(trimmed);
    if (n !== null && !Number.isFinite(n)) {
      setInvalid(true);
      return;
    }
    setInvalid(false);
    setSaving(true);
    try {
      await onSave(n);
    } catch {
      setText(original);
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="flex items-center gap-1">
      <Input
        value={text}
        onChange={(e) => setText(e.target.value)}
        onBlur={handleBlur}
        disabled={!canEdit}
        inputMode="decimal"
        dir="ltr"
        className={`h-7 w-24 text-xs ${invalid ? "border-destructive" : ""}`}
      />
      {saving && <Loader2 className="h-3 w-3 shrink-0 animate-spin text-muted-foreground" />}
    </div>
  );
}

// A number cell saved on blur. A blank cell saves null (callers decide what
// null means — "back to automatic" for a deduction amount).
export function NumberEditCell({
  initial,
  canEdit,
  onSave,
  allowBlank = true,
}: {
  initial: number | null;
  canEdit: boolean;
  onSave: (value: number | null) => Promise<void>;
  allowBlank?: boolean;
}) {
  const original = initial === null ? "" : String(initial);
  const [text, setText] = useState(original);
  const [saving, setSaving] = useState(false);
  const [invalid, setInvalid] = useState(false);

  const handleBlur = async () => {
    const trimmed = text.trim();
    if (trimmed === original) return;
    if (trimmed === "" && !allowBlank) {
      setText(original);
      return;
    }
    const n = trimmed === "" ? null : Number(trimmed);
    if (n !== null && !Number.isFinite(n)) {
      setInvalid(true);
      return;
    }
    setInvalid(false);
    setSaving(true);
    try {
      await onSave(n);
    } catch {
      setText(original);
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="flex items-center gap-1">
      <Input
        value={text}
        onChange={(e) => setText(e.target.value)}
        onBlur={handleBlur}
        disabled={!canEdit}
        inputMode="decimal"
        dir="ltr"
        className={`h-7 w-24 text-xs ${invalid ? "border-destructive" : ""}`}
      />
      {saving && <Loader2 className="h-3 w-3 shrink-0 animate-spin text-muted-foreground" />}
    </div>
  );
}

// Click-to-sort column headers shared by every table on the accounts pages:
// first click ascending (smallest first), second descending, third back to
// the table's natural order.
export type SortState = { key: string; dir: "asc" | "desc" } | null;

export function nextSort(current: SortState, key: string): SortState {
  if (!current || current.key !== key) return { key, dir: "asc" };
  if (current.dir === "asc") return { key, dir: "desc" };
  return null;
}

// Numbers compare as numbers, everything else as text; blanks always sink
// to the bottom whichever way the column is sorted.
export function compareCells(a: unknown, b: unknown, dir: "asc" | "desc"): number {
  const blank = (v: unknown) => v === undefined || v === null || v === "";
  if (blank(a) && blank(b)) return 0;
  if (blank(a)) return 1;
  if (blank(b)) return -1;
  const na = numericCell(a);
  const nb = numericCell(b);
  const cmp = na !== null && nb !== null ? na - nb : String(a).localeCompare(String(b), "ar");
  return dir === "asc" ? cmp : -cmp;
}

export function sortRows<T>(
  rows: T[],
  sort: SortState,
  valueOf: (row: T, key: string) => unknown,
): T[] {
  if (!sort) return rows;
  return [...rows].sort((x, y) =>
    compareCells(valueOf(x, sort.key), valueOf(y, sort.key), sort.dir),
  );
}

export function SortButton({
  sortKey,
  sort,
  onSort,
  children,
}: {
  sortKey: string;
  sort: SortState;
  onSort: (key: string) => void;
  children: React.ReactNode;
}) {
  const active = sort?.key === sortKey;
  const Icon = !active ? ArrowUpDown : sort!.dir === "asc" ? ArrowUp : ArrowDown;
  return (
    <button
      type="button"
      onClick={() => onSort(sortKey)}
      className="inline-flex items-center gap-1 hover:text-foreground"
    >
      {children}
      <Icon className={`h-3 w-3 shrink-0 ${active ? "text-foreground" : "opacity-40"}`} />
    </button>
  );
}
