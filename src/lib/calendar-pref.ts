import { gregorianToHijri } from "@/lib/hijri";

// Which calendar every displayed date is rendered in — a per-browser
// preference (Gregorian unless the user explicitly switches to Hijri from
// the account menu). Storage only ever holds Gregorian ISO dates; this is
// purely a display choice, applied by formatDate/reportDateLabel.
export type CalendarType = "gregorian" | "hijri";

const STORAGE_KEY = "displayCalendarType";

// Module-level so plain helpers like formatDate (called from render, with
// no hook access) can read it. Starts as Gregorian on both server and the
// first client render — LanguageProvider loads the stored choice in an
// effect, exactly like the language itself, so SSR markup never mismatches.
let current: CalendarType = "gregorian";

export function getDisplayCalendar(): CalendarType {
  return current;
}

export function loadStoredDisplayCalendar(): CalendarType {
  try {
    current = localStorage.getItem(STORAGE_KEY) === "hijri" ? "hijri" : "gregorian";
  } catch {
    current = "gregorian";
  }
  return current;
}

export function storeDisplayCalendar(next: CalendarType) {
  current = next;
  try {
    localStorage.setItem(STORAGE_KEY, next);
    // Date inputs keep their own per-field toggle, but switching the whole
    // app's calendar resets them to match — one choice, not two.
    localStorage.setItem("dateInputCalendarType", next);
  } catch {
    // Private/blocked storage — still applies for this session.
  }
  window.dispatchEvent(
    new CustomEvent<CalendarType>("dateInputCalendarTypeChange", { detail: next }),
  );
}

export const HIJRI_MONTH_NAMES_AR = [
  "محرم",
  "صفر",
  "ربيع الأول",
  "ربيع الآخر",
  "جمادى الأولى",
  "جمادى الآخرة",
  "رجب",
  "شعبان",
  "رمضان",
  "شوال",
  "ذو القعدة",
  "ذو الحجة",
];

export const HIJRI_MONTH_NAMES_EN = [
  "Muharram",
  "Safar",
  "Rabi al-Awwal",
  "Rabi al-Thani",
  "Jumada al-Ula",
  "Jumada al-Akhirah",
  "Rajab",
  "Sha'ban",
  "Ramadan",
  "Shawwal",
  "Dhu al-Qadah",
  "Dhu al-Hijjah",
];

// "25 جمادى الأولى 1448 هـ" for one Gregorian day.
export function hijriDayLabel(
  year: number,
  month: number,
  day: number,
  lang: "ar" | "en" = "ar",
): string {
  const h = gregorianToHijri(year, month, day);
  const names = lang === "en" ? HIJRI_MONTH_NAMES_EN : HIJRI_MONTH_NAMES_AR;
  return `${h.day} ${names[h.month - 1] ?? h.month} ${h.year} ${lang === "en" ? "AH" : "هـ"}`;
}
