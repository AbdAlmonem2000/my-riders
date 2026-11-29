// How a company limits the report columns a rider sees on their own lookup
// page, stored in companies.rider_visible_columns (jsonb):
//   { "hidden": ["col", …] } — the columns picked by the admin are hidden,
//                              every other column shows (current format; a
//                              column added in a later report shows by
//                              default).
//   ["col", …]               — legacy whitelist: ONLY these columns show.
//                              Still honoured until the admin saves the
//                              setting again, which rewrites it as above.
//   null                     — no restriction.
export type RiderColumnsSetting =
  { mode: "hide"; hidden: string[] } | { mode: "show"; visible: string[] } | null;

export function parseRiderColumnsSetting(raw: unknown): RiderColumnsSetting {
  if (Array.isArray(raw)) {
    const visible = raw.map(String);
    return visible.length > 0 ? { mode: "show", visible } : null;
  }
  if (raw && typeof raw === "object" && Array.isArray((raw as { hidden?: unknown }).hidden)) {
    const hidden = ((raw as { hidden: unknown[] }).hidden ?? []).map(String);
    return hidden.length > 0 ? { mode: "hide", hidden } : null;
  }
  return null;
}

// A predicate for "should this column show to the rider", or null when
// nothing is restricted (show everything).
export function riderColumnFilter(raw: unknown): ((column: string) => boolean) | null {
  const setting = parseRiderColumnsSetting(raw);
  if (!setting) return null;
  if (setting.mode === "hide") {
    const hidden = new Set(setting.hidden);
    return (c) => !hidden.has(c);
  }
  const visible = new Set(setting.visible);
  return (c) => visible.has(c);
}
