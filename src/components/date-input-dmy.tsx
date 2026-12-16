import { useEffect, useRef, useState } from "react";
import { CalendarIcon } from "lucide-react";
import { Input } from "@/components/ui/input";
import { Button } from "@/components/ui/button";
import { Calendar } from "@/components/ui/calendar";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { useLanguage } from "@/lib/i18n";
import { gregorianToHijri, hijriToGregorian } from "@/lib/hijri";
import { HijriCalendarGrid } from "@/components/hijri-calendar";

function digitsOnly(v: string): string {
  return v.replace(/\D/g, "");
}

const ISO_RE = /^(\d{4})-(\d{2})-(\d{2})$/;
const CALENDAR_STORAGE_KEY = "dateInputCalendarType";
// Several DateInputDMY instances are often mounted together (a from/to date
// range, several document rows) — broadcasting a toggle so they all switch
// together, instead of each only picking up the shared preference on its
// next mount, keeps one range/table from showing a mix of calendars.
const CALENDAR_TYPE_EVENT = "dateInputCalendarTypeChange";

type CalendarType = "gregorian" | "hijri";

function loadStoredCalendarType(): CalendarType {
  try {
    return localStorage.getItem(CALENDAR_STORAGE_KEY) === "hijri" ? "hijri" : "gregorian";
  } catch {
    return "gregorian";
  }
}

function saveStoredCalendarType(calendar: CalendarType) {
  try {
    localStorage.setItem(CALENDAR_STORAGE_KEY, calendar);
  } catch {
    // Private/blocked storage — the toggle still works for this field, it
    // just won't be remembered for the next one.
  }
  window.dispatchEvent(new CustomEvent<CalendarType>(CALENDAR_TYPE_EVENT, { detail: calendar }));
}

// The three typed fields always hold a day/month/year in whichever calendar
// is currently selected, but the ISO string this component emits/receives is
// always Gregorian — every caller already expects and stores that, so the
// Hijri option stays entirely internal to this one component.
function fieldsFromIso(iso: string, calendar: CalendarType): { d: string; m: string; y: string } {
  const p = ISO_RE.exec(iso || "");
  if (!p) return { d: "", m: "", y: "" };
  if (calendar === "gregorian") return { d: p[3], m: p[2], y: p[1] };
  const h = gregorianToHijri(Number(p[1]), Number(p[2]), Number(p[3]));
  return {
    d: String(h.day).padStart(2, "0"),
    m: String(h.month).padStart(2, "0"),
    y: String(h.year),
  };
}

// A single digit already means something ("4" is the 4th month) — padded to
// two digits here even before the field is padded on screen, so leaving it
// at one digit never wrongly reads as an incomplete/invalid date.
function isoFromFields(d: string, m: string, y: string, calendar: CalendarType): string {
  const complete =
    d.length >= 1 && d.length <= 2 && m.length >= 1 && m.length <= 2 && y.length === 4;
  if (!complete) return "";
  if (calendar === "gregorian") return `${y}-${m.padStart(2, "0")}-${d.padStart(2, "0")}`;
  const g = hijriToGregorian(Number(y), Number(m), Number(d));
  if (!g) return "";
  return `${String(g.year).padStart(4, "0")}-${String(g.month).padStart(2, "0")}-${String(g.day).padStart(2, "0")}`;
}

// A native <input type="date"> formats itself by the browser's own UI
// language, not this app's lang/dir — so on an English-locale browser it
// shows mm/dd/yyyy even inside this Arabic, RTL app, regardless of the
// page's own language toggle. This renders the order explicitly instead,
// plus a calendar button for picking a date visually, and a toggle for
// typing the day/month/year in the Hijri calendar instead of the Gregorian
// one — either path updates the same ISO "yyyy-mm-dd" (Gregorian) string
// every caller already expects (empty string while the three typed segments
// aren't all filled in yet, or while they don't form a real date).
export function DateInputDMY({
  value,
  onChange,
  id,
}: {
  value: string;
  onChange: (value: string) => void;
  id?: string;
}) {
  const { t } = useLanguage();
  const [calendar, setCalendar] = useState<CalendarType>(loadStoredCalendarType);
  const [fields] = useState(() => fieldsFromIso(value, calendar));
  const [day, setDay] = useState(fields.d);
  const [month, setMonth] = useState(fields.m);
  const [year, setYear] = useState(fields.y);
  const [calendarOpen, setCalendarOpen] = useState(false);

  // Picks up a calendar-type toggle made on another DateInputDMY instance
  // mounted at the same time (e.g. the other end of a from/to date range),
  // so both switch together instead of only the one the user clicked.
  useEffect(() => {
    const handler = (e: Event) => {
      const next = (e as CustomEvent<CalendarType>).detail;
      setCalendar(next);
      const f = fieldsFromIso(value, next);
      setDay(f.d);
      setMonth(f.m);
      setYear(f.y);
    };
    window.addEventListener(CALENDAR_TYPE_EVENT, handler);
    return () => window.removeEventListener(CALENDAR_TYPE_EVENT, handler);
  }, [value]);

  // Tracks the exact ISO string this component itself last emitted, so the
  // resync effect below can tell "the parent echoed back what we just sent"
  // apart from "the parent loaded an unrelated value" (switching which
  // document/row is being edited) — the two look identical by value alone
  // once the echo is the empty string. Before this was a same-value
  // heuristic, editing just the year of an existing date (select-all-on-
  // focus, then retyping the 4 digits one at a time) went through a
  // mid-edit state with less than 4 year digits; emit() correctly reports
  // that as incomplete and calls onChange(""), but the old heuristic didn't
  // recognize "" as its own echo and wiped the day/month fields too —
  // clearing the whole on-screen date over a one-digit edit to the year.
  const lastEmitted = useRef(value);

  useEffect(() => {
    if (value === lastEmitted.current) return;
    const fields = fieldsFromIso(value, calendar);
    setDay(fields.d);
    setMonth(fields.m);
    setYear(fields.y);
    lastEmitted.current = value;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [value]);

  const monthRef = useRef<HTMLInputElement>(null);
  const yearRef = useRef<HTMLInputElement>(null);
  const dayRef = useRef<HTMLInputElement>(null);

  const emit = (d: string, m: string, y: string) => {
    const iso = isoFromFields(d, m, y, calendar);
    lastEmitted.current = iso;
    onChange(iso);
  };

  // Switching calendars re-derives the three fields from the authoritative
  // (always-Gregorian) `value`, rather than trying to reinterpret whatever
  // digits happen to be on screen — a mid-typed, incomplete date just clears
  // instead of being misread as the other calendar.
  const handleCalendarTypeChange = (next: CalendarType) => {
    setCalendar(next);
    saveStoredCalendarType(next);
    const fields = fieldsFromIso(value, next);
    setDay(fields.d);
    setMonth(fields.m);
    setYear(fields.y);
  };

  // Reads the field's own current text, not the render's state: when the
  // field auto-jumps to the next one right after its 2nd digit, this blur
  // fires before React has re-rendered with that digit — padding the stale
  // one-digit state turned a typed "01" into "00" and "12" into "01".
  const padOnBlur = (e: React.FocusEvent<HTMLInputElement>, set: (v: string) => void) => {
    const v = digitsOnly(e.currentTarget.value);
    if (v.length === 1) set(v.padStart(2, "0"));
  };

  // A field that already holds a value (editing an existing date) selects
  // itself on focus, so the very next keystroke replaces it outright
  // instead of inserting into it.
  const selectOnFocus = (e: React.FocusEvent<HTMLInputElement>) => e.target.select();

  // Shared by both visual pickers below — the Gregorian one hands back a
  // Date, the Hijri one already resolves its own clicked day straight to a
  // Gregorian ISO string, so this is the single place that updates the
  // on-screen fields and notifies the parent either way.
  const applySelectedIso = (iso: string) => {
    const fields = fieldsFromIso(iso, calendar);
    setDay(fields.d);
    setMonth(fields.m);
    setYear(fields.y);
    lastEmitted.current = iso;
    onChange(iso);
    setCalendarOpen(false);
  };

  const isoParsed = ISO_RE.exec(value || "");
  const selectedDate = isoParsed
    ? new Date(Number(isoParsed[1]), Number(isoParsed[2]) - 1, Number(isoParsed[3]))
    : undefined;

  const handleCalendarSelect = (date: Date | undefined) => {
    if (!date) return;
    applySelectedIso(
      `${String(date.getFullYear()).padStart(4, "0")}-${String(date.getMonth() + 1).padStart(2, "0")}-${String(date.getDate()).padStart(2, "0")}`,
    );
  };

  return (
    <div id={id} dir="ltr" className="flex flex-wrap items-center gap-1.5">
      <Input
        ref={dayRef}
        value={day}
        onChange={(e) => {
          const v = digitsOnly(e.target.value).slice(0, 2);
          setDay(v);
          emit(v, month, year);
          // Like any date field: a full day (2 digits, or a single digit that
          // can't start a valid two-digit day, e.g. "4") jumps to the month.
          if (v.length === 2 || (v.length === 1 && Number(v) > 3)) {
            monthRef.current?.focus();
          }
        }}
        onFocus={selectOnFocus}
        onBlur={(e) => padOnBlur(e, setDay)}
        inputMode="numeric"
        autoComplete="off"
        placeholder="DD"
        maxLength={2}
        className="w-12 text-center"
      />
      <span className="text-muted-foreground">/</span>
      <Input
        ref={monthRef}
        value={month}
        onChange={(e) => {
          const v = digitsOnly(e.target.value).slice(0, 2);
          setMonth(v);
          emit(day, v, year);
          if (v.length === 2 || (v.length === 1 && Number(v) > 1)) {
            yearRef.current?.focus();
          }
        }}
        onKeyDown={(e) => {
          if (e.key === "Backspace" && month === "") dayRef.current?.focus();
        }}
        onFocus={selectOnFocus}
        onBlur={(e) => padOnBlur(e, setMonth)}
        inputMode="numeric"
        autoComplete="off"
        placeholder="MM"
        maxLength={2}
        className="w-12 text-center"
      />
      <span className="text-muted-foreground">/</span>
      <Input
        ref={yearRef}
        value={year}
        onChange={(e) => {
          const v = digitsOnly(e.target.value).slice(0, 4);
          setYear(v);
          emit(day, month, v);
        }}
        onKeyDown={(e) => {
          if (e.key === "Backspace" && year === "") monthRef.current?.focus();
        }}
        onFocus={selectOnFocus}
        inputMode="numeric"
        autoComplete="off"
        placeholder="YYYY"
        maxLength={4}
        className="w-16 text-center"
      />
      <Popover open={calendarOpen} onOpenChange={setCalendarOpen}>
        <PopoverTrigger asChild>
          <Button type="button" variant="outline" size="icon" className="h-9 w-9 shrink-0">
            <CalendarIcon className="h-4 w-4" />
          </Button>
        </PopoverTrigger>
        <PopoverContent className="w-auto p-0" align="start">
          {calendar === "gregorian" ? (
            <Calendar
              mode="single"
              captionLayout="dropdown"
              selected={selectedDate}
              onSelect={handleCalendarSelect}
              defaultMonth={selectedDate}
            />
          ) : (
            <HijriCalendarGrid selectedIso={value} onSelect={applySelectedIso} />
          )}
        </PopoverContent>
      </Popover>
      <Button
        type="button"
        variant="outline"
        size="sm"
        className="h-9 shrink-0 px-2 text-xs"
        onClick={() => handleCalendarTypeChange(calendar === "gregorian" ? "hijri" : "gregorian")}
        title={calendar === "gregorian" ? t("dateInput.hijri") : t("dateInput.gregorian")}
      >
        {calendar === "gregorian" ? t("dateInput.gregorian") : t("dateInput.hijri")}
      </Button>
    </div>
  );
}
