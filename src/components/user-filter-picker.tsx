import { useServerFn } from "@tanstack/react-start";
import { useQuery } from "@tanstack/react-query";
import { useState } from "react";
import { listCompanyStaff } from "@/lib/company-staff.functions";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import type { TranslationKey } from "@/lib/i18n";
import { ClearOneButton } from "@/components/clear-filters-button";

// A shortcut for the area filter next to it: pick a staff member and the
// page shows exactly what that staff member can see — their allowed_areas
// becomes the area selection, and when they're limited to specific riders
// (allowed_riders), the page is narrowed to just those riders too. E.g.
// staff member Malik is handed 12 named riders, so picking "Malik" here
// shows those 12 and nobody else.
// Admin-only (listCompanyStaff itself is admin-gated), so the caller should
// only render this for a real company admin, not a staff account.
//
// `selectedAreas` / `selectedRiders` (the filters it feeds): the box shows
// the staff member whose scope is the one applied, and empties again once
// those filters are cleared.
export function UserFilterPicker({
  onPickAreas,
  onPickRiders,
  selectedAreas,
  selectedRiders,
  t,
}: {
  onPickAreas: (areas: string[] | null) => void;
  onPickRiders: (riderIds: string[] | null) => void;
  selectedAreas?: Set<string>;
  selectedRiders?: Set<string>;
  t: (key: TranslationKey) => string;
}) {
  const listFn = useServerFn(listCompanyStaff);
  const staffQuery = useQuery({
    queryKey: ["company-staff"],
    queryFn: () => listFn(),
  });
  const [picked, setPicked] = useState<string>("");

  if (!staffQuery.data || staffQuery.data.length === 0) return null;

  const sameSet = (list: string[] | null, set: Set<string> | undefined) => {
    const a = list ?? [];
    const size = set?.size ?? 0;
    return a.length === size && a.every((x) => set!.has(x));
  };
  const scoped = staffQuery.data.filter(
    (s) => (s.allowedAreas?.length ?? 0) > 0 || (s.allowedRiders?.length ?? 0) > 0,
  );
  const value =
    !selectedAreas && !selectedRiders
      ? picked
      : (scoped.find(
          (s) => sameSet(s.allowedAreas, selectedAreas) && sameSet(s.allowedRiders, selectedRiders),
        )?.id ??
        // The area filter was narrowed by hand afterwards — still the same
        // staff member's riders.
        ((selectedRiders?.size ?? 0) > 0
          ? scoped.find(
              (s) => (s.allowedRiders?.length ?? 0) > 0 && sameSet(s.allowedRiders, selectedRiders),
            )?.id
          : undefined) ??
        "");

  const clear = () => {
    setPicked("");
    onPickAreas(null);
    onPickRiders(null);
  };

  return (
    <div className="flex items-center gap-1">
      <Select
        value={value}
        onValueChange={(v) => {
          setPicked(v);
          if (v === "__none__") {
            clear();
            return;
          }
          const staff = staffQuery.data?.find((s) => s.id === v);
          onPickAreas(staff?.allowedAreas ?? null);
          onPickRiders(staff?.allowedRiders ?? null);
        }}
      >
        <SelectTrigger
          className={`sm:w-52 ${value && value !== "__none__" ? "border-primary" : ""}`}
        >
          <SelectValue placeholder={t("admin.filterByUserPlaceholder")} />
        </SelectTrigger>
        <SelectContent>
          <SelectItem value="__none__">{t("admin.filterByUserNone")}</SelectItem>
          {staffQuery.data.map((s) => (
            <SelectItem key={s.id} value={s.id}>
              {s.displayName || s.email || "—"}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
      <ClearOneButton
        show={(!!value && value !== "__none__") || (selectedRiders?.size ?? 0) > 0}
        onClear={clear}
      />
    </div>
  );
}
