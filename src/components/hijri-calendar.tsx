import { useEffect, useRef, useState } from "react";
import { ChevronLeft, ChevronRight, ChevronsLeft, ChevronsRight } from "lucide-react";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import { gregorianToHijri, hijriMonthLength, hijriToGregorian, type HijriDate } from "@/lib/hijri";

const HIJRI_MONTH_NAMES = [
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
// English abbreviations, matching the Gregorian picker's own weekday
// labels (it never localizes them either) — keeps the two pickers looking
// like the same widget when toggling between them. Sunday-first in the
// array; the page's own RTL direction visually mirrors this row, same as
// it does for the Gregorian grid.
const WEEKDAY_LABELS = ["Su", "Mo", "Tu", "We", "Th", "Fr", "Sa"];

const ISO_RE = /^(\d{4})-(\d{2})-(\d{2})$/;

function isoOf(y: number, m: number, d: number): string {
  return `${String(y).padStart(4, "0")}-${String(m).padStart(2, "0")}-${String(d).padStart(2, "0")}`;
}

function addHijriMonths(year: number, month: number, delta: number): HijriDate {
  const total = year * 12 + (month - 1) + delta;
  return { year: Math.floor(total / 12), month: (((total % 12) + 12) % 12) + 1, day: 1 };
}

function sameHijriDay(a: HijriDate | null, b: HijriDate): boolean {
  return !!a && a.year === b.year && a.month === b.month && a.day === b.day;
}

export function HijriCalendarGrid({
  selectedIso,
  onSelect,
}: {
  selectedIso: string;
  onSelect: (iso: string) => void;
}) {
  const now = new Date();
  const todayHijri = gregorianToHijri(now.getFullYear(), now.getMonth() + 1, now.getDate());

  const isoMatch = ISO_RE.exec(selectedIso || "");
  const selectedHijri = isoMatch
    ? gregorianToHijri(Number(isoMatch[1]), Number(isoMatch[2]), Number(isoMatch[3]))
    : null;

  const [view, setView] = useState<HijriDate>(() => selectedHijri ?? todayHijri);

  // Re-centers the visible month whenever the selected date changes from
  // outside (typing a full date, or picking one), but not on every render —
  // otherwise clicking the month/year nav arrows below would get yanked
  // straight back to the selected date before the user sees the new month.
  const lastSelectedIso = useRef(selectedIso);
  useEffect(() => {
    if (selectedIso === lastSelectedIso.current) return;
    lastSelectedIso.current = selectedIso;
    if (selectedHijri) setView(selectedHijri);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selectedIso]);

  const monthLength = hijriMonthLength(view.year, view.month);
  const firstOfMonth = hijriToGregorian(view.year, view.month, 1);
  const startWeekday = firstOfMonth
    ? new Date(firstOfMonth.year, firstOfMonth.month - 1, firstOfMonth.day).getDay()
    : 0;

  const cells: (number | null)[] = [
    ...Array.from({ length: startWeekday }, () => null),
    ...Array.from({ length: monthLength }, (_, i) => i + 1),
  ];
  const weeks: (number | null)[][] = [];
  for (let i = 0; i < cells.length; i += 7) weeks.push(cells.slice(i, i + 7));

  const handleDayClick = (day: number) => {
    const g = hijriToGregorian(view.year, view.month, day);
    if (!g) return;
    onSelect(isoOf(g.year, g.month, g.day));
  };

  return (
    <div className="bg-background p-3">
      <div className="mb-2 flex items-center justify-between gap-1">
        <Button
          type="button"
          variant="ghost"
          size="icon"
          className="h-8 w-8"
          onClick={() => setView((v) => ({ year: v.year - 1, month: v.month, day: 1 }))}
          title="السنة السابقة"
        >
          <ChevronsRight className="size-4 rtl:rotate-180" />
        </Button>
        <Button
          type="button"
          variant="ghost"
          size="icon"
          className="h-8 w-8"
          onClick={() => setView((v) => addHijriMonths(v.year, v.month, -1))}
          title="الشهر السابق"
        >
          <ChevronRight className="size-4 rtl:rotate-180" />
        </Button>
        <span className="flex-1 select-none text-center text-sm font-medium">
          {HIJRI_MONTH_NAMES[view.month - 1]} {view.year}
        </span>
        <Button
          type="button"
          variant="ghost"
          size="icon"
          className="h-8 w-8"
          onClick={() => setView((v) => addHijriMonths(v.year, v.month, 1))}
          title="الشهر التالي"
        >
          <ChevronLeft className="size-4 rtl:rotate-180" />
        </Button>
        <Button
          type="button"
          variant="ghost"
          size="icon"
          className="h-8 w-8"
          onClick={() => setView((v) => ({ year: v.year + 1, month: v.month, day: 1 }))}
          title="السنة التالية"
        >
          <ChevronsLeft className="size-4 rtl:rotate-180" />
        </Button>
      </div>
      <div className="flex">
        {WEEKDAY_LABELS.map((w) => (
          <div
            key={w}
            className="text-muted-foreground flex-1 select-none text-center text-[0.8rem] font-normal"
          >
            {w}
          </div>
        ))}
      </div>
      {weeks.map((week, wi) => (
        <div key={wi} className="mt-2 flex w-full">
          {week.map((day, ci) => (
            <div key={ci} className="flex-1 text-center">
              {day !== null && (
                <Button
                  type="button"
                  variant="ghost"
                  size="icon"
                  onClick={() => handleDayClick(day)}
                  className={cn(
                    "h-8 w-8 font-normal",
                    sameHijriDay(selectedHijri, { year: view.year, month: view.month, day }) &&
                      "bg-primary text-primary-foreground hover:bg-primary hover:text-primary-foreground",
                    !sameHijriDay(selectedHijri, { year: view.year, month: view.month, day }) &&
                      sameHijriDay(todayHijri, { year: view.year, month: view.month, day }) &&
                      "bg-accent text-accent-foreground",
                  )}
                >
                  {day}
                </Button>
              )}
            </div>
          ))}
        </div>
      ))}
    </div>
  );
}
