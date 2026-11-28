import type { ReactNode } from "react";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";

// The top card every page under "الحسابات" opens with: title, one line of
// description, the view-only notice when relevant, and any page controls
// (e.g. the month picker).
export function AccountsPageHeader({
  icon: Icon,
  title,
  description,
  viewOnlyNotice,
  children,
}: {
  icon: React.ComponentType<{ className?: string }>;
  title: string;
  description: string;
  viewOnlyNotice?: string | null;
  children?: ReactNode;
}) {
  return (
    <Card>
      <CardHeader>
        <CardTitle className="flex items-center gap-2">
          <Icon className="h-5 w-5" />
          {title}
        </CardTitle>
        <CardDescription>{description}</CardDescription>
      </CardHeader>
      {(viewOnlyNotice || children) && (
        <CardContent className="space-y-3">
          {viewOnlyNotice && (
            <p className="rounded-md bg-muted px-3 py-2 text-xs text-muted-foreground">
              {viewOnlyNotice}
            </p>
          )}
          {children}
        </CardContent>
      )}
    </Card>
  );
}

// "عدد المناديب: 12" (or "12 من 40" while a filter/search narrows it).
export function RiderCount({
  shown,
  total,
  t,
}: {
  shown: number;
  total?: number;
  t: (key: import("@/lib/i18n").TranslationKey) => string;
}) {
  return (
    <span className="inline-flex items-center rounded-md bg-muted px-2 py-0.5 text-xs font-normal text-muted-foreground">
      {t("invoices.riderCountShort")}:{" "}
      <span className="ms-1 font-semibold text-foreground">
        {total !== undefined && total !== shown
          ? `${shown.toLocaleString()} / ${total.toLocaleString()}`
          : shown.toLocaleString()}
      </span>
    </span>
  );
}
