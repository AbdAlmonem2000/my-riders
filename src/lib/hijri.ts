// Hijri <-> Gregorian conversion backed by the browser/runtime's own ICU data
// (the "islamic-umalqura" calendar, the official Saudi civil calendar), not a
// hand-rolled arithmetic approximation — those drift by days over decades
// because Umm al-Qura month lengths follow a published lookup table, not a
// fixed formula. Intl can only go Gregorian -> Hijri directly, so the reverse
// direction is a binary search: the calendar is monotonic with real time, so
// searching for the Gregorian day whose Hijri tuple matches the target always
// works in ~17 steps across the supported range.
const DAY_MS = 86400000;
const SEARCH_LO = Math.floor(Date.UTC(1937, 0, 1) / DAY_MS);
const SEARCH_HI = Math.floor(Date.UTC(2200, 0, 1) / DAY_MS);

const hijriFormatter = new Intl.DateTimeFormat("en-u-ca-islamic-umalqura", {
  year: "numeric",
  month: "numeric",
  day: "numeric",
  timeZone: "UTC",
});

export interface HijriDate {
  year: number;
  month: number;
  day: number;
}

function hijriTupleAtDayIndex(dayIndex: number): [number, number, number] {
  const parts = hijriFormatter.formatToParts(new Date(dayIndex * DAY_MS));
  const get = (type: string) => Number(parts.find((p) => p.type === type)?.value);
  return [get("year"), get("month"), get("day")];
}

function cmpTuple(a: [number, number, number], b: [number, number, number]): number {
  return a[0] - b[0] || a[1] - b[1] || a[2] - b[2];
}

export function gregorianToHijri(year: number, month: number, day: number): HijriDate {
  const dayIndex = Math.floor(Date.UTC(year, month - 1, day) / DAY_MS);
  const [y, m, d] = hijriTupleAtDayIndex(dayIndex);
  return { year: y, month: m, day: d };
}

// Hijri months are always 29 or 30 days — trying to resolve day 30 is enough
// to tell which, since hijriToGregorian returns null for a day that doesn't
// exist in that month.
export function hijriMonthLength(year: number, month: number): 29 | 30 {
  return hijriToGregorian(year, month, 30) ? 30 : 29;
}

// Returns null when no Gregorian day in the supported range maps to this
// exact Hijri tuple — an out-of-range year, or an impossible day/month
// combination (e.g. day 30 in a 29-day Hijri month).
export function hijriToGregorian(year: number, month: number, day: number): HijriDate | null {
  const target: [number, number, number] = [year, month, day];
  let lo = SEARCH_LO;
  let hi = SEARCH_HI;
  while (lo <= hi) {
    const mid = Math.floor((lo + hi) / 2);
    const cmp = cmpTuple(hijriTupleAtDayIndex(mid), target);
    if (cmp === 0) {
      const d = new Date(mid * DAY_MS);
      return { year: d.getUTCFullYear(), month: d.getUTCMonth() + 1, day: d.getUTCDate() };
    }
    if (cmp < 0) lo = mid + 1;
    else hi = mid - 1;
  }
  return null;
}
