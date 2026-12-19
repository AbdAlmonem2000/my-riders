import { ArrowDownWideNarrow, ArrowUpNarrowWide } from "lucide-react";
import { Button } from "@/components/ui/button";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import type { TranslationKey } from "@/lib/i18n";
import { ClearOneButton } from "@/components/clear-filters-button";

export type SortField = "none" | "name" | "iqama" | "id";
export type SortDir = "asc" | "desc";
export type SortState = { field: SortField; dir: SortDir };

export const DEFAULT_SORT: SortState = { field: "none", dir: "asc" };

const collator = new Intl.Collator(["ar", "en"], { numeric: true, sensitivity: "base" });

// Sorts any list of rider-shaped rows by name / Iqama / ID. Empty values
// always go last whichever direction is picked, so riders missing an ID
// don't crowd the top of a descending list. Numbers compare as numbers
// ("9" before "10"), names compare in Arabic + English order.
export function sortRows<T>(
  rows: T[],
  sort: SortState,
  get: (row: T, field: Exclude<SortField, "none">) => string | null | undefined,
): T[] {
  if (sort.field === "none") return rows;
  const field = sort.field;
  const mul = sort.dir === "asc" ? 1 : -1;
  return [...rows].sort((a, b) => {
    const va = (get(a, field) ?? "").toString().trim();
    const vb = (get(b, field) ?? "").toString().trim();
    if (!va && !vb) return 0;
    if (!va) return 1;
    if (!vb) return -1;
    return collator.compare(va, vb) * mul;
  });
}

// Picker for sorting a rider list (Riders, Documents pages): choose the
// field, then flip ascending/descending with the arrow button.
export function SortPicker({
  value,
  onChange,
  t,
}: {
  value: SortState;
  onChange: (next: SortState) => void;
  t: (key: TranslationKey) => string;
}) {
  return (
    <div className="flex items-center gap-1">
      <Select
        value={value.field}
        onValueChange={(f) => onChange({ ...value, field: f as SortField })}
      >
        <SelectTrigger className="h-9 sm:w-44">
          <SelectValue />
        </SelectTrigger>
        <SelectContent>
          <SelectItem value="none">{t("sort.none")}</SelectItem>
          <SelectItem value="name">{t("sort.byName")}</SelectItem>
          <SelectItem value="iqama">{t("sort.byIqama")}</SelectItem>
          <SelectItem value="id">{t("sort.byId")}</SelectItem>
        </SelectContent>
      </Select>
      <Button
        type="button"
        variant="outline"
        size="icon"
        className="h-9 w-9 shrink-0"
        disabled={value.field === "none"}
        onClick={() => onChange({ ...value, dir: value.dir === "asc" ? "desc" : "asc" })}
        title={value.dir === "asc" ? t("sort.asc") : t("sort.desc")}
        aria-label={value.dir === "asc" ? t("sort.asc") : t("sort.desc")}
      >
        {value.dir === "asc" ? (
          <ArrowUpNarrowWide className="h-4 w-4" />
        ) : (
          <ArrowDownWideNarrow className="h-4 w-4" />
        )}
      </Button>
      <ClearOneButton show={value.field !== "none"} onClear={() => onChange(DEFAULT_SORT)} />
    </div>
  );
}
