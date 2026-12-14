// Filtering riders by their extra data (the sheet columns kept per rider in
// `riders.extra`, e.g. nationality). Each key becomes a filter whose options
// are the values riders actually have. Keys with too many different values
// (phone numbers, IBANs…) aren't offered: a list of hundreds of one-off
// values isn't a useful filter — the search box covers those.

export type ExtraFilterState = Record<string, Set<string>>;

export interface ExtraFilterOption {
  key: string;
  values: string[];
}

const MAX_VALUES_PER_KEY = 60;

export function riderExtraObject(extra: unknown): Record<string, unknown> {
  return extra && typeof extra === "object" && !Array.isArray(extra)
    ? (extra as Record<string, unknown>)
    : {};
}

function valueText(v: unknown): string {
  return v == null ? "" : String(v).trim();
}

export function buildExtraFilterOptions(riders: { extra?: unknown }[]): ExtraFilterOption[] {
  const byKey = new Map<string, Set<string>>();
  for (const r of riders) {
    for (const [k, v] of Object.entries(riderExtraObject(r.extra))) {
      const text = valueText(v);
      if (!text) continue;
      let set = byKey.get(k);
      if (!set) byKey.set(k, (set = new Set()));
      set.add(text);
    }
  }
  return [...byKey]
    .filter(([, vals]) => vals.size > 0 && vals.size <= MAX_VALUES_PER_KEY)
    .map(([key, vals]) => ({ key, values: [...vals].sort((a, b) => a.localeCompare(b, "ar")) }))
    .sort((a, b) => a.key.localeCompare(b.key, "ar"));
}

// A rider passes when, for every key with something picked, their value is
// one of the picked ones.
export function matchesExtraFilter(extra: unknown, state: ExtraFilterState): boolean {
  const obj = riderExtraObject(extra);
  for (const [k, picked] of Object.entries(state)) {
    if (picked.size === 0) continue;
    if (!picked.has(valueText(obj[k]))) return false;
  }
  return true;
}

export function activeExtraFilterCount(state: ExtraFilterState): number {
  return Object.values(state).reduce((n, s) => n + (s.size > 0 ? 1 : 0), 0);
}
