import { useServerFn } from "@tanstack/react-start";
import { useQuery } from "@tanstack/react-query";
import { useMemo, useState } from "react";
import { History, Loader2, RefreshCw } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { listCompanyActivity } from "@/lib/company-staff.functions";
import { formatDateTime } from "@/lib/date-format";
import type { Lang, TranslationKey } from "@/lib/i18n";
import { ClearOneButton } from "@/components/clear-filters-button";
import { usePersistentState } from "@/lib/use-persistent-state";

// What each logged table is, in the words of the page it's edited on.
const ENTITY_LABELS: Record<string, { ar: string; en: string }> = {
  riders: { ar: "بيانات المناديب", en: "Riders" },
  rider_documents: { ar: "مستندات المناديب", en: "Rider documents" },
  company_documents: { ar: "مستندات الشركة", en: "Company documents" },
  company_letters: { ar: "الخطابات", en: "Letters" },
  company_notes: { ar: "ملاحظات الشركة", en: "Company notes" },
  reports: { ar: "التقارير", en: "Reports" },
  report_sheets: { ar: "شيتات التقارير", en: "Report sheets" },
  rider_reports: { ar: "بيانات التقارير", en: "Report rows" },
  rider_notifications: { ar: "الإشعارات", en: "Notifications" },
  operating_card_stock: { ar: "مخزون كروت التشغيل", en: "Operating card stock" },
  payroll_invoices: { ar: "الفواتير", en: "Invoices" },
  payroll_invoice_sheets: { ar: "شيتات الفواتير", en: "Invoice sheets" },
  payroll_invoice_columns: { ar: "أعمدة الفواتير", en: "Invoice columns" },
  payroll_invoice_rows: { ar: "قيم الفواتير", en: "Invoice values" },
  payroll_summary_columns: { ar: "أعمدة الرواتب اليدوية", en: "Salary manual columns" },
  payroll_summary_values: { ar: "قيم الرواتب اليدوية", en: "Salary manual values" },
  payroll_deduction_lists: { ar: "قوائم الخصومات", en: "Deduction lists" },
  payroll_deduction_rows: { ar: "الخصومات (المناديب)", en: "Deductions (riders)" },
  payroll_deduction_entries: { ar: "خصومات الشهور", en: "Monthly deductions" },
  payroll_deduction_months: { ar: "تطبيق الخصومات على الشهور", en: "Deductions applied" },
  payroll_salary_notes: { ar: "ملاحظات الرواتب", en: "Salary notes" },
};

const FIELD_LABELS: Record<string, { ar: string; en: string }> = {
  rider_name: { ar: "الاسم", en: "name" },
  iqama_number: { ar: "الإقامة", en: "Iqama" },
  id_number: { ar: "الـ ID", en: "ID" },
  area: { ar: "المنطقة", en: "area" },
  photo_url: { ar: "الصورة", en: "photo" },
  extra: { ar: "بيانات إضافية", en: "extra details" },
  deleted_at: { ar: "حذف/استرجاع", en: "delete/restore" },
  blocked: { ar: "الحظر", en: "block" },
  data: { ar: "القيم", en: "values" },
  balance: { ar: "الرصيد", en: "balance" },
  amount: { ar: "المبلغ", en: "amount" },
  note: { ar: "الملحوظة", en: "note" },
  role: { ar: "نوع العمود", en: "column type" },
  name: { ar: "الاسم", en: "name" },
  percent: { ar: "النسبة", en: "percent" },
  rider_id: { ar: "ربط المندوب", en: "rider link" },
  expiry_date: { ar: "تاريخ الانتهاء", en: "expiry date" },
  value: { ar: "القيمة", en: "value" },
};

type T = (key: TranslationKey) => string;

export const ENTITY_LABEL_MAP = ENTITY_LABELS;

export function ActivityLogCard({
  staff = [],
  t,
  lang,
}: {
  staff?: { id: string; displayName: string | null; email: string | null }[];
  t: T;
  lang: Lang;
}) {
  const listFn = useServerFn(listCompanyActivity);
  const [userFilter, setUserFilter] = usePersistentState<string>("activity.user", "all");
  const query = useQuery({
    queryKey: ["company-activity-log", userFilter],
    queryFn: () =>
      listFn({ data: { userId: userFilter === "all" ? null : userFilter, limit: 300 } }),
    staleTime: 0,
  });

  // Staff names: the list passed in (the main account's Users page), or the
  // ones the server sends along (a staff member with the activity log
  // permission, who can't list the company's staff themselves).
  const nameById = useMemo(() => {
    const m = new Map<string, string>(Object.entries(query.data?.names ?? {}));
    for (const s of staff) m.set(s.id, s.displayName || s.email || "—");
    return m;
  }, [staff, query.data?.names]);
  const userOptions = useMemo(
    () => [...nameById.entries()].map(([id, name]) => ({ id, name })),
    [nameById],
  );

  const who = (userId: string) =>
    userId === query.data?.botUserId
      ? t("users.activityLookerBot")
      : userId === query.data?.adminUserId
        ? t("users.activityMainAccount")
        : (nameById.get(userId) ?? t("users.activityDeletedUser"));

  const actionText = (a: "insert" | "update" | "delete") =>
    a === "insert"
      ? t("users.activityInsert")
      : a === "delete"
        ? t("users.activityDelete")
        : t("users.activityUpdate");

  return (
    <Card>
      <CardHeader className="flex flex-row flex-wrap items-center justify-between gap-3 space-y-0">
        <div>
          <CardTitle className="flex items-center gap-2">
            <History className="h-5 w-5 text-primary" />
            {t("users.activityTitle")}
          </CardTitle>
          <CardDescription>{t("users.activityDesc")}</CardDescription>
        </div>
        <div className="flex items-center gap-2">
          <Select value={userFilter} onValueChange={setUserFilter}>
            <SelectTrigger className="w-48">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="all">{t("users.activityAllUsers")}</SelectItem>
              {query.data?.adminUserId && (
                <SelectItem value={query.data.adminUserId}>
                  {t("users.activityMainAccount")}
                </SelectItem>
              )}
              {userOptions.map((s) => (
                <SelectItem key={s.id} value={s.id}>
                  {s.name}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
          <ClearOneButton show={userFilter !== "all"} onClear={() => setUserFilter("all")} />
          <Button
            type="button"
            size="icon"
            variant="outline"
            onClick={() => query.refetch()}
            disabled={query.isFetching}
          >
            <RefreshCw className={`h-4 w-4 ${query.isFetching ? "animate-spin" : ""}`} />
          </Button>
        </div>
      </CardHeader>
      <CardContent>
        {query.isLoading ? (
          <div className="flex justify-center py-6">
            <Loader2 className="h-5 w-5 animate-spin text-muted-foreground" />
          </div>
        ) : !query.data?.ready ? (
          <p className="py-6 text-center text-sm text-muted-foreground">
            {t("users.activityNotReady")}
          </p>
        ) : query.data.items.length === 0 ? (
          <p className="py-6 text-center text-sm text-muted-foreground">
            {t("users.activityEmpty")}
          </p>
        ) : (
          <ul className="max-h-[32rem] divide-y overflow-y-auto rounded-lg border">
            {query.data.items.map((it) => {
              const entity = ENTITY_LABELS[it.entity]?.[lang] ?? it.entity;
              const fields = it.fields
                .filter((f) => f !== "id" && f !== "company_id")
                .map((f) => FIELD_LABELS[f]?.[lang] ?? f);
              return (
                <li key={it.id} className="space-y-1 px-3 py-2.5 text-sm">
                  <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
                    <span className="font-semibold">{who(it.userId)}</span>
                    <Badge
                      variant={it.action === "delete" ? "destructive" : "secondary"}
                      className="text-[10px]"
                    >
                      {actionText(it.action)}
                    </Badge>
                    <span>{entity}</span>
                    {it.rowCount > 1 && (
                      <span className="text-xs text-muted-foreground">
                        ({it.rowCount} {t("users.activityRows")})
                      </span>
                    )}
                    <span className="ms-auto text-xs whitespace-nowrap text-muted-foreground">
                      {formatDateTime(it.updatedAt)}
                    </span>
                  </div>
                  {(it.labels.length > 0 || fields.length > 0) && (
                    <div className="text-xs text-muted-foreground">
                      {it.labels.length > 0 && (
                        <span>
                          {it.labels.join("، ")}
                          {it.rowCount > it.labels.length && " …"}
                        </span>
                      )}
                      {fields.length > 0 && (
                        <span>
                          {it.labels.length > 0 && " — "}
                          {t("users.activityFields")}: {fields.join("، ")}
                        </span>
                      )}
                    </div>
                  )}
                </li>
              );
            })}
          </ul>
        )}
      </CardContent>
    </Card>
  );
}
