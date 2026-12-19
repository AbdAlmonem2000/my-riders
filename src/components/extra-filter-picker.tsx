import { useState } from "react";
import { ChevronDown } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import type { TranslationKey } from "@/lib/i18n";
import { ClearOneButton } from "@/components/clear-filters-button";
import {
  activeExtraFilterCount,
  type ExtraFilterOption,
  type ExtraFilterState,
} from "@/lib/rider-extra-filter";

// One button per extra-data field (e.g. "الجنسية"), each a multi-select of
// the values riders have — same look as AreaFilterPicker. Nothing picked in
// a field means that field doesn't filter.
export function ExtraFilterPickers({
  options,
  state,
  onChange,
  countFor,
  t,
}: {
  options: ExtraFilterOption[];
  state: ExtraFilterState;
  onChange: (next: ExtraFilterState) => void;
  // How many rows picking `value` under `key` would show given the page's
  // other filters (this field's own pick left out).
  countFor?: (key: string, value: string) => number;
  t: (key: TranslationKey) => string;
}) {
  if (options.length === 0) return null;
  return (
    <>
      {options.map((o) => (
        <ExtraFieldPicker
          key={o.key}
          option={o}
          selected={state[o.key] ?? new Set()}
          onChange={(next) => onChange({ ...state, [o.key]: next })}
          countFor={countFor ? (v) => countFor(o.key, v) : undefined}
          t={t}
        />
      ))}
      {activeExtraFilterCount(state) > 1 && (
        <Button type="button" variant="ghost" onClick={() => onChange({})}>
          {t("admin.extraFilterClear")}
        </Button>
      )}
    </>
  );
}

function ExtraFieldPicker({
  option,
  selected,
  onChange,
  countFor,
  t,
}: {
  option: ExtraFilterOption;
  selected: Set<string>;
  onChange: (next: Set<string>) => void;
  countFor?: (value: string) => number;
  t: (key: TranslationKey) => string;
}) {
  const [open, setOpen] = useState(false);
  const toggle = (v: string) => {
    const next = new Set(selected);
    if (next.has(v)) next.delete(v);
    else next.add(v);
    onChange(next);
  };
  const label =
    selected.size === 0
      ? `${option.key}: ${t("admin.extraFilterAll")}`
      : selected.size === 1
        ? `${option.key}: ${[...selected][0]}`
        : `${option.key}: ${selected.size}`;

  return (
    <div className="flex items-center gap-1">
      <Popover open={open} onOpenChange={setOpen}>
        <PopoverTrigger asChild>
          <Button
            type="button"
            variant="outline"
            role="combobox"
            aria-expanded={open}
            className={`justify-between sm:w-52 ${selected.size > 0 ? "border-primary" : ""}`}
          >
            <span className="truncate">{label}</span>
            <ChevronDown className="h-4 w-4 shrink-0 opacity-50" />
          </Button>
        </PopoverTrigger>
        <PopoverContent className="w-64 p-2" align="start">
          <label className="flex cursor-pointer items-center gap-2 rounded-md px-2 py-1.5 text-sm hover:bg-accent">
            <Checkbox checked={selected.size === 0} onCheckedChange={() => onChange(new Set())} />
            {t("admin.extraFilterAll")}
          </label>
          <div className="mt-1 max-h-56 space-y-0.5 overflow-y-auto">
            {option.values.map((v) => (
              <label
                key={v}
                className="flex cursor-pointer items-center gap-2 rounded-md px-2 py-1.5 text-sm hover:bg-accent"
              >
                <Checkbox checked={selected.has(v)} onCheckedChange={() => toggle(v)} />
                <span className="truncate">{v}</span>
                {countFor && (
                  <span className="ms-auto text-xs text-muted-foreground">{countFor(v)}</span>
                )}
              </label>
            ))}
          </div>
        </PopoverContent>
      </Popover>
      <ClearOneButton show={selected.size > 0} onClear={() => onChange(new Set())} />
    </div>
  );
}
