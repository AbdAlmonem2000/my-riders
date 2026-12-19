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

// Columns that hold one value per person (phone, IBAN, account number…) are
// never a useful filter, whatever their values happen to be.
const PERSONAL_KEY =
  /(phone|mobile|tel|whats|iban|account|email|جوال|جوّال|هاتف|موبايل|تليفون|تلفون|واتس|ايبان|آيبان|إيبان|حساب|بريد|ايميل|إيميل)/i;

// A key is offered as a filter only when its values really repeat: most
// riders share one of a few values (nationality, vehicle type…). A column
// where nearly every rider has their own value (a phone number) is skipped
// even when the company has only a few dozen riders.
function isRepeating(distinct: number, filled: number): boolean {
  if (distinct === 0 || distinct > MAX_VALUES_PER_KEY) return false;
  if (distinct >= filled) return false;
  return distinct <= Math.max(1, Math.floor(filled * 0.6));
}

export function buildExtraFilterOptions(riders: { extra?: unknown }[]): ExtraFilterOption[] {
  const byKey = new Map<string, Set<string>>();
  const filledByKey = new Map<string, number>();
  for (const r of riders) {
    for (const [k, v] of Object.entries(riderExtraObject(r.extra))) {
      const text = valueText(v);
      if (!text) continue;
      let set = byKey.get(k);
      if (!set) byKey.set(k, (set = new Set()));
      set.add(text);
      filledByKey.set(k, (filledByKey.get(k) ?? 0) + 1);
    }
  }
  return [...byKey]
    .filter(
      ([key, vals]) => !PERSONAL_KEY.test(key) && isRepeating(vals.size, filledByKey.get(key) ?? 0),
    )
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

// For the count beside each extra-filter value: how many of `rows` (already
// narrowed by every other filter on the page) pass the extra filter with
// `key` set to just `value` and every other key as picked.
export function extraFacetCount(
  rows: { extra?: unknown }[],
  state: ExtraFilterState,
  key: string,
  value: string,
): number {
  const probe: ExtraFilterState = { ...state, [key]: new Set([value]) };
  let n = 0;
  for (const r of rows) if (matchesExtraFilter(r.extra, probe)) n++;
  return n;
}

// Same idea for the area picker: rows per area.
export function countBy<T>(rows: T[], keyOf: (row: T) => string | string[]): Map<string, number> {
  const out = new Map<string, number>();
  for (const r of rows) {
    const k = keyOf(r);
    for (const one of new Set(Array.isArray(k) ? k : [k])) out.set(one, (out.get(one) ?? 0) + 1);
  }
  return out;
}
