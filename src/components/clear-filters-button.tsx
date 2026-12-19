import { X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { useLanguage } from "@/lib/i18n";
import { cn } from "@/lib/utils";

// "إلغاء الفلتر" — shown next to a page's filters only while at least one of
// them is set, and puts every filter (search, areas, status, sort…) back to
// its default in one click.
export function ClearFiltersButton({
  show,
  onClear,
  className,
}: {
  show: boolean;
  onClear: () => void;
  className?: string;
}) {
  const { t } = useLanguage();
  if (!show) return null;
  return (
    <Button
      type="button"
      variant="ghost"
      size="sm"
      onClick={onClear}
      className={cn("h-9 gap-1 text-destructive hover:text-destructive", className)}
    >
      <X className="h-4 w-4" />
      {t("filters.clear")}
    </Button>
  );
}

// A small "×" beside a single filter control, clearing just that one.
export function ClearOneButton({
  show,
  onClear,
  className,
}: {
  show: boolean;
  onClear: () => void;
  className?: string;
}) {
  const { t } = useLanguage();
  if (!show) return null;
  return (
    <Button
      type="button"
      variant="ghost"
      size="icon"
      onClick={onClear}
      title={t("filters.clearOne")}
      aria-label={t("filters.clearOne")}
      className={cn("h-9 w-9 shrink-0 text-muted-foreground hover:text-destructive", className)}
    >
      <X className="h-4 w-4" />
    </Button>
  );
}

// "النتائج: 12 من 49" — how many rows the filters picked leave, out of all
// of them. With nothing filtered out it shows just the total.
export function ResultCount({
  shown,
  total,
  className,
}: {
  shown: number;
  total: number;
  className?: string;
}) {
  const { t } = useLanguage();
  return (
    <p className={cn("text-xs text-muted-foreground", className)}>
      {shown === total ? (
        <>
          {t("filters.total")}: <span className="font-semibold text-foreground">{total}</span>
        </>
      ) : (
        <>
          {t("filters.results")}: <span className="font-semibold text-foreground">{shown}</span>{" "}
          {t("filters.outOf")} {total}
        </>
      )}
    </p>
  );
}
