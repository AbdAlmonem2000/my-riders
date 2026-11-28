import { createFileRoute } from "@tanstack/react-router";
import { useServerFn } from "@tanstack/react-start";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useMemo, useRef, useState } from "react";
import { toast } from "sonner";
import {
  ArrowLeftRight,
  Building2,
  Check,
  Gift,
  Loader2,
  Receipt,
  Settings,
  Sparkles,
  X,
} from "lucide-react";
import { supabase } from "@/integrations/supabase/client";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import {
  getPaymentReceiptUrl,
  listCompaniesForPayments,
  listCompanyPayments,
  markCompanyPaid,
  unmarkCompanyPaid,
  updateCompanyPaymentPlan,
} from "@/lib/payments.functions";
import { MONTH_NAMES_AR, MONTH_NAMES_EN } from "@/lib/month-label";
import { errText } from "@/lib/error-text";
import { hasAllowedDocExtension } from "@/lib/document-status";
import { formatDate } from "@/lib/date-format";
import { useLanguage, type TranslationKey } from "@/lib/i18n";

export const Route = createFileRoute("/_authenticated/super-admin/payments")({
  component: PaymentsPage,
});

const MONTHS = Array.from({ length: 12 }, (_, i) => i + 1);

type PlanType = "monthly" | "exempt" | "one_time";
type PaymentType = "cash" | "transfer" | "free";

interface CompanyRow {
  id: string;
  name: string;
  logo_url: string | null;
  created_at: string;
  payment_plan_type: string;
  monthly_fee: number | null;
  first_payment_fee: number | null;
  first_payment_month: number | null;
  first_payment_year: number | null;
  one_time_fee: number | null;
  one_time_payment_month: number | null;
  one_time_payment_year: number | null;
}

interface PaymentInfo {
  payment_type: PaymentType;
  storage_path: string | null;
  file_name: string | null;
}

// A month+year pair, used by both the first-payment and one-time-payment
// fields below — each is a one-off that happened in exactly one specific
// month, not a recurring thing, so the amount only has to be set once but
// still needs to say when.
function MonthYearPicker({
  month,
  year,
  years,
  monthNames,
  onMonthChange,
  onYearChange,
}: {
  month: number;
  year: number;
  years: number[];
  monthNames: string[];
  onMonthChange: (month: number) => void;
  onYearChange: (year: number) => void;
}) {
  return (
    <div className="flex items-center gap-2">
      <Select value={String(month)} onValueChange={(v) => onMonthChange(Number(v))}>
        <SelectTrigger className="flex-1">
          <SelectValue />
        </SelectTrigger>
        <SelectContent>
          {MONTHS.map((m) => (
            <SelectItem key={m} value={String(m)}>
              {monthNames[m - 1]}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
      <Select value={String(year)} onValueChange={(v) => onYearChange(Number(v))}>
        <SelectTrigger className="w-24">
          <SelectValue />
        </SelectTrigger>
        <SelectContent>
          {years.map((y) => (
            <SelectItem key={y} value={String(y)}>
              {y}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
    </div>
  );
}

// Per-company billing arrangement — independent of any single month's own
// mark. Switching to "exempt"/"one_time" here is what hides the monthly
// grid for this company below (see PaymentsPage), since neither is a
// recurring thing to check off month by month.
function CompanySettingsPopover({
  company,
  years,
  monthNames,
  t,
}: {
  company: CompanyRow;
  years: number[];
  monthNames: string[];
  t: (key: TranslationKey) => string;
}) {
  const queryClient = useQueryClient();
  const updateFn = useServerFn(updateCompanyPaymentPlan);
  const now = new Date();
  const [open, setOpen] = useState(false);
  const [planType, setPlanType] = useState<PlanType>(
    (company.payment_plan_type as PlanType) ?? "monthly",
  );
  const [monthlyFee, setMonthlyFee] = useState(company.monthly_fee?.toString() ?? "");
  const [firstPaymentFee, setFirstPaymentFee] = useState(
    company.first_payment_fee?.toString() ?? "",
  );
  const [firstPaymentMonth, setFirstPaymentMonth] = useState(
    company.first_payment_month ?? now.getMonth() + 1,
  );
  const [firstPaymentYear, setFirstPaymentYear] = useState(
    company.first_payment_year ?? now.getFullYear(),
  );
  const [oneTimeFee, setOneTimeFee] = useState(company.one_time_fee?.toString() ?? "");
  const [oneTimePaymentMonth, setOneTimePaymentMonth] = useState(
    company.one_time_payment_month ?? now.getMonth() + 1,
  );
  const [oneTimePaymentYear, setOneTimePaymentYear] = useState(
    company.one_time_payment_year ?? now.getFullYear(),
  );
  const [saving, setSaving] = useState(false);

  const resetFromCompany = () => {
    setPlanType((company.payment_plan_type as PlanType) ?? "monthly");
    setMonthlyFee(company.monthly_fee?.toString() ?? "");
    setFirstPaymentFee(company.first_payment_fee?.toString() ?? "");
    setFirstPaymentMonth(company.first_payment_month ?? now.getMonth() + 1);
    setFirstPaymentYear(company.first_payment_year ?? now.getFullYear());
    setOneTimeFee(company.one_time_fee?.toString() ?? "");
    setOneTimePaymentMonth(company.one_time_payment_month ?? now.getMonth() + 1);
    setOneTimePaymentYear(company.one_time_payment_year ?? now.getFullYear());
  };

  const submit = async () => {
    setSaving(true);
    try {
      await updateFn({
        data: {
          companyId: company.id,
          planType,
          monthlyFee: monthlyFee.trim() ? Number(monthlyFee) : null,
          firstPaymentFee: firstPaymentFee.trim() ? Number(firstPaymentFee) : null,
          firstPaymentMonth,
          firstPaymentYear,
          oneTimeFee: oneTimeFee.trim() ? Number(oneTimeFee) : null,
          oneTimePaymentMonth,
          oneTimePaymentYear,
        },
      });
      toast.success(t("superAdmin.paymentsToastPlanSaved"));
      queryClient.invalidateQueries({ queryKey: ["companies-payments"] });
      setOpen(false);
    } catch (err) {
      toast.error(errText(err, t("superAdmin.paymentsToastMarkFailed")));
    } finally {
      setSaving(false);
    }
  };

  return (
    <Popover
      open={open}
      onOpenChange={(v) => {
        setOpen(v);
        if (v) resetFromCompany();
      }}
    >
      <PopoverTrigger asChild>
        <Button type="button" size="icon" variant="ghost" className="h-6 w-6 shrink-0">
          <Settings className="h-3.5 w-3.5" />
        </Button>
      </PopoverTrigger>
      <PopoverContent className="w-80">
        <div className="space-y-3">
          <p className="truncate text-sm font-medium">{company.name}</p>
          <div className="space-y-1.5">
            <Label className="text-xs text-muted-foreground">
              {t("superAdmin.paymentsPlanTypeLabel")}
            </Label>
            <Select value={planType} onValueChange={(v) => setPlanType(v as PlanType)}>
              <SelectTrigger>
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="monthly">{t("superAdmin.paymentsPlanMonthly")}</SelectItem>
                <SelectItem value="exempt">{t("superAdmin.paymentsPlanExempt")}</SelectItem>
                <SelectItem value="one_time">{t("superAdmin.paymentsPlanOneTime")}</SelectItem>
              </SelectContent>
            </Select>
          </div>
          {planType === "monthly" && (
            <>
              <div className="space-y-1.5">
                <Label className="text-xs text-muted-foreground">
                  {t("superAdmin.paymentsFirstFeeLabel")}
                </Label>
                <Input
                  type="number"
                  min={0}
                  step="0.01"
                  value={firstPaymentFee}
                  onChange={(e) => setFirstPaymentFee(e.target.value)}
                  dir="ltr"
                />
              </div>
              {firstPaymentFee.trim() && (
                <div className="space-y-1.5">
                  <Label className="text-xs text-muted-foreground">
                    {t("superAdmin.paymentsFirstFeeMonthLabel")}
                  </Label>
                  <MonthYearPicker
                    month={firstPaymentMonth}
                    year={firstPaymentYear}
                    years={years}
                    monthNames={monthNames}
                    onMonthChange={setFirstPaymentMonth}
                    onYearChange={setFirstPaymentYear}
                  />
                </div>
              )}
              <div className="space-y-1.5">
                <Label className="text-xs text-muted-foreground">
                  {t("superAdmin.paymentsMonthlyFeeLabel")}
                </Label>
                <Input
                  type="number"
                  min={0}
                  step="0.01"
                  value={monthlyFee}
                  onChange={(e) => setMonthlyFee(e.target.value)}
                  dir="ltr"
                />
              </div>
            </>
          )}
          {planType === "one_time" && (
            <>
              <div className="space-y-1.5">
                <Label className="text-xs text-muted-foreground">
                  {t("superAdmin.paymentsOneTimeFeeLabel")}
                </Label>
                <Input
                  type="number"
                  min={0}
                  step="0.01"
                  value={oneTimeFee}
                  onChange={(e) => setOneTimeFee(e.target.value)}
                  dir="ltr"
                />
              </div>
              {oneTimeFee.trim() && (
                <div className="space-y-1.5">
                  <Label className="text-xs text-muted-foreground">
                    {t("superAdmin.paymentsOneTimeFeeMonthLabel")}
                  </Label>
                  <MonthYearPicker
                    month={oneTimePaymentMonth}
                    year={oneTimePaymentYear}
                    years={years}
                    monthNames={monthNames}
                    onMonthChange={setOneTimePaymentMonth}
                    onYearChange={setOneTimePaymentYear}
                  />
                </div>
              )}
            </>
          )}
          <Button type="button" size="sm" className="w-full" disabled={saving} onClick={submit}>
            {saving ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : t("admin.save")}
          </Button>
        </div>
      </PopoverContent>
    </Popover>
  );
}

// One cell in the company × month grid: a plain toggle button that opens a
// small popover to actually mark/unmark paid (as cash or a free month) and
// optionally attach a receipt, rather than acting on a single click — a
// whole month's payment (and whatever file sits under it) is too
// consequential to flip by accident on a dense grid like this.
function PaymentCell({
  companyId,
  companyName,
  year,
  month,
  payment,
  monthName,
  allowFree = true,
  t,
}: {
  companyId: string;
  companyName: string;
  year: number;
  month: number;
  payment: PaymentInfo | undefined;
  monthName: string;
  allowFree?: boolean;
  t: (key: TranslationKey) => string;
}) {
  const queryClient = useQueryClient();
  const markFn = useServerFn(markCompanyPaid);
  const unmarkFn = useServerFn(unmarkCompanyPaid);
  const getUrlFn = useServerFn(getPaymentReceiptUrl);
  const [open, setOpen] = useState(false);
  const [saving, setSaving] = useState(false);
  const [file, setFile] = useState<File | null>(null);
  const fileRef = useRef<HTMLInputElement>(null);

  const invalidate = () => queryClient.invalidateQueries({ queryKey: ["company-payments", year] });

  const uploadReceipt = async () => {
    if (!file) return null;
    if (!hasAllowedDocExtension(file.name)) {
      throw new Error(t("documents.toastInvalidExtension"));
    }
    const extMatch = /\.[a-zA-Z0-9]+$/.exec(file.name);
    const safeExt = extMatch ? extMatch[0].toLowerCase() : "";
    const path = `${companyId}/${year}-${String(month).padStart(2, "0")}/${crypto.randomUUID()}${safeExt}`;
    const { error } = await supabase.storage
      .from("payment-receipts")
      .upload(path, file, { upsert: true });
    if (error) throw new Error(error.message);
    return { storagePath: path, fileName: file.name };
  };

  const handleMark = async (paymentType: PaymentType) => {
    setSaving(true);
    try {
      const uploaded = await uploadReceipt();
      await markFn({
        data: {
          companyId,
          year,
          month,
          paymentType,
          storagePath: uploaded?.storagePath ?? null,
          fileName: uploaded?.fileName ?? null,
        },
      });
      toast.success(t("superAdmin.paymentsToastMarkedSuccess"));
      setFile(null);
      setOpen(false);
      invalidate();
    } catch (err) {
      toast.error(errText(err, t("superAdmin.paymentsToastMarkFailed")));
    } finally {
      setSaving(false);
    }
  };

  const handleAttachReceipt = async () => {
    if (!payment) return;
    setSaving(true);
    try {
      const uploaded = await uploadReceipt();
      if (!uploaded) return;
      await markFn({
        data: {
          companyId,
          year,
          month,
          paymentType: payment.payment_type,
          storagePath: uploaded.storagePath,
          fileName: uploaded.fileName,
        },
      });
      toast.success(t("superAdmin.paymentsToastReceiptSaved"));
      setFile(null);
      if (fileRef.current) fileRef.current.value = "";
      invalidate();
    } catch (err) {
      toast.error(errText(err, t("superAdmin.paymentsToastMarkFailed")));
    } finally {
      setSaving(false);
    }
  };

  const handleUnmark = async () => {
    setSaving(true);
    try {
      await unmarkFn({ data: { companyId, year, month } });
      toast.success(t("superAdmin.paymentsToastUnmarkedSuccess"));
      setOpen(false);
      invalidate();
    } catch (err) {
      toast.error(errText(err, t("superAdmin.paymentsToastMarkFailed")));
    } finally {
      setSaving(false);
    }
  };

  const handleViewReceipt = async () => {
    try {
      const { url } = await getUrlFn({ data: { companyId, year, month } });
      window.open(url, "_blank");
    } catch (err) {
      toast.error(errText(err, t("documents.toastDownloadFailed")));
    }
  };

  const isPaid = !!payment;
  const cellStyle: Record<PaymentType, { className: string; icon: React.ReactNode }> = {
    cash: {
      className:
        "border-emerald-300 bg-emerald-50 text-emerald-600 hover:bg-emerald-100 dark:border-emerald-800 dark:bg-emerald-950 dark:text-emerald-400",
      icon: <Check className="h-4 w-4" />,
    },
    transfer: {
      className:
        "border-sky-300 bg-sky-50 text-sky-600 hover:bg-sky-100 dark:border-sky-800 dark:bg-sky-950 dark:text-sky-400",
      icon: <ArrowLeftRight className="h-4 w-4" />,
    },
    free: {
      className:
        "border-violet-300 bg-violet-50 text-violet-600 hover:bg-violet-100 dark:border-violet-800 dark:bg-violet-950 dark:text-violet-400",
      icon: <Gift className="h-4 w-4" />,
    },
  };
  const badgeKey: Record<PaymentType, TranslationKey> = {
    cash: "superAdmin.paymentsCashBadge",
    transfer: "superAdmin.paymentsTransferBadge",
    free: "superAdmin.paymentsFreeBadge",
  };

  return (
    <Popover
      open={open}
      onOpenChange={(v) => {
        setOpen(v);
        if (!v) setFile(null);
      }}
    >
      <PopoverTrigger asChild>
        <button
          type="button"
          title={`${companyName} — ${monthName}`}
          className={
            "mx-auto flex h-8 w-8 items-center justify-center rounded-md border transition-colors " +
            (isPaid
              ? cellStyle[payment.payment_type].className
              : "border-dashed border-muted-foreground/30 text-transparent hover:border-muted-foreground/60 hover:bg-muted")
          }
        >
          {isPaid ? cellStyle[payment.payment_type].icon : <Check className="h-4 w-4" />}
        </button>
      </PopoverTrigger>
      <PopoverContent className="w-72">
        <div className="space-y-3">
          <div>
            <p className="truncate text-sm font-medium">{companyName}</p>
            <p className="text-xs text-muted-foreground">
              {monthName}
              {isPaid && (
                <>
                  {" — "}
                  {t(badgeKey[payment.payment_type])}
                </>
              )}
            </p>
          </div>
          {isPaid ? (
            <>
              {payment?.file_name ? (
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  className="w-full"
                  onClick={handleViewReceipt}
                >
                  <Receipt className="ms-1.5 h-3.5 w-3.5" />
                  {t("superAdmin.paymentsViewReceiptButton")}
                </Button>
              ) : (
                <div className="space-y-1.5">
                  <Label className="text-xs text-muted-foreground">
                    {t("superAdmin.paymentsReceiptOptionalLabel")}
                  </Label>
                  <Input
                    ref={fileRef}
                    type="file"
                    accept=".jpg,.jpeg,.png,.pdf,image/jpeg,image/png,application/pdf"
                    onChange={(e) => setFile(e.target.files?.[0] ?? null)}
                  />
                  {file && (
                    <Button
                      type="button"
                      size="sm"
                      className="w-full"
                      disabled={saving}
                      onClick={handleAttachReceipt}
                    >
                      {saving ? (
                        <Loader2 className="h-3.5 w-3.5 animate-spin" />
                      ) : (
                        t("superAdmin.paymentsAttachReceiptButton")
                      )}
                    </Button>
                  )}
                </div>
              )}
              <Button
                type="button"
                size="sm"
                variant="ghost"
                className="w-full text-destructive hover:text-destructive"
                disabled={saving}
                onClick={handleUnmark}
              >
                {saving ? (
                  <Loader2 className="ms-1.5 h-3.5 w-3.5 animate-spin" />
                ) : (
                  <X className="ms-1.5 h-3.5 w-3.5" />
                )}
                {t("superAdmin.paymentsUnmarkButton")}
              </Button>
            </>
          ) : (
            <>
              <div className="space-y-1.5">
                <Label className="text-xs text-muted-foreground">
                  {t("superAdmin.paymentsReceiptOptionalLabel")}
                </Label>
                <Input
                  ref={fileRef}
                  type="file"
                  accept=".jpg,.jpeg,.png,.pdf,image/jpeg,image/png,application/pdf"
                  onChange={(e) => setFile(e.target.files?.[0] ?? null)}
                />
              </div>
              <div className="grid grid-cols-1 gap-2">
                <Button
                  type="button"
                  size="sm"
                  className="bg-sky-600 text-white hover:bg-sky-700"
                  disabled={saving}
                  onClick={() => handleMark("transfer")}
                >
                  {saving ? (
                    <Loader2 className="h-3.5 w-3.5 animate-spin" />
                  ) : (
                    <>
                      <ArrowLeftRight className="ms-1.5 h-3.5 w-3.5" />
                      {t("superAdmin.paymentsMarkTransferButton")}
                    </>
                  )}
                </Button>
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  className="border-emerald-300 text-emerald-700 hover:bg-emerald-50 dark:border-emerald-800 dark:text-emerald-400 dark:hover:bg-emerald-950"
                  disabled={saving}
                  onClick={() => handleMark("cash")}
                >
                  <Check className="ms-1.5 h-3.5 w-3.5" />
                  {t("superAdmin.paymentsMarkCashButton")}
                </Button>
                {allowFree && (
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    disabled={saving}
                    onClick={() => handleMark("free")}
                  >
                    <Gift className="ms-1.5 h-3.5 w-3.5" />
                    {t("superAdmin.paymentsMarkFreeButton")}
                  </Button>
                )}
              </div>
            </>
          )}
        </div>
      </PopoverContent>
    </Popover>
  );
}

function PaymentsPage() {
  const { t, lang } = useLanguage();
  const listPaymentsFn = useServerFn(listCompanyPayments);
  const currentYear = new Date().getFullYear();
  const [year, setYear] = useState(currentYear);
  const years = useMemo(() => {
    const list: number[] = [];
    for (let y = currentYear + 1; y >= currentYear - 3; y--) list.push(y);
    return list;
  }, [currentYear]);

  const listCompaniesFn = useServerFn(listCompaniesForPayments);
  const companiesQuery = useQuery({
    queryKey: ["companies-payments"],
    queryFn: () => listCompaniesFn(),
  });
  const paymentsQuery = useQuery({
    queryKey: ["company-payments", year],
    queryFn: () => listPaymentsFn({ data: { year } }),
  });

  const paymentByKey = useMemo(() => {
    const map = new Map<string, PaymentInfo>();
    for (const p of paymentsQuery.data ?? []) {
      map.set(`${p.company_id}:${p.month}`, {
        payment_type: (p.payment_type as PaymentType) ?? "cash",
        storage_path: p.storage_path,
        file_name: p.file_name,
      });
    }
    return map;
  }, [paymentsQuery.data]);

  const monthNames = lang === "en" ? MONTH_NAMES_EN : MONTH_NAMES_AR;
  const companies = (companiesQuery.data ?? []) as CompanyRow[];
  const isLoading = companiesQuery.isLoading || paymentsQuery.isLoading;
  const loadError = companiesQuery.error ?? paymentsQuery.error;

  return (
    <div className="animate-in fade-in slide-in-from-bottom-2 space-y-5 duration-500">
      <div>
        <h2 className="text-2xl font-bold">{t("superAdmin.paymentsPageTitle")}</h2>
        <p className="text-sm text-muted-foreground">{t("superAdmin.paymentsPageDesc")}</p>
      </div>

      <Card>
        <CardHeader className="pb-2">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <CardTitle className="text-base">{t("superAdmin.paymentsGridTitle")}</CardTitle>
              <CardDescription>
                {companies.length} {t("superAdmin.paymentsCompaniesCountSuffix")}
              </CardDescription>
            </div>
            <div className="space-y-1">
              <Label className="text-xs text-muted-foreground">
                {t("superAdmin.paymentsYearLabel")}
              </Label>
              <Select value={String(year)} onValueChange={(v) => setYear(Number(v))}>
                <SelectTrigger className="w-28">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {years.map((y) => (
                    <SelectItem key={y} value={String(y)}>
                      {y}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
          </div>
        </CardHeader>
        <CardContent>
          {isLoading ? (
            <div className="flex justify-center py-10">
              <Loader2 className="h-6 w-6 animate-spin text-muted-foreground" />
            </div>
          ) : loadError ? (
            <p className="py-10 text-center text-sm text-destructive">
              {errText(loadError, t("superAdmin.paymentsLoadFailed"))}
            </p>
          ) : companies.length === 0 ? (
            <p className="py-10 text-center text-sm text-muted-foreground">
              {t("superAdmin.paymentsNoCompanies")}
            </p>
          ) : (
            <div className="overflow-hidden rounded-xl border">
              <div className="max-h-[36rem] overflow-auto">
                <Table wrapperClassName="overflow-visible">
                  <TableHeader className="sticky top-0 z-20 bg-muted [&_th]:h-9 [&_th]:text-xs">
                    <TableRow className="hover:bg-transparent">
                      <TableHead className="min-w-[160px] bg-muted md:sticky md:start-0 md:z-20 md:min-w-[280px]">
                        {t("superAdmin.paymentsCompanyColumn")}
                      </TableHead>
                      {MONTHS.map((m) => (
                        <TableHead key={m} className="whitespace-nowrap text-center">
                          {monthNames[m - 1]}
                        </TableHead>
                      ))}
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {companies.map((c) => (
                      <TableRow key={c.id}>
                        <TableCell className="max-w-[220px] bg-background md:sticky md:start-0 md:z-10 md:max-w-[300px] md:shadow-[-4px_0_6px_-4px_rgb(0_0_0/0.15)]">
                          <div className="flex items-center gap-2">
                            {c.logo_url ? (
                              <img
                                src={c.logo_url}
                                alt=""
                                className="h-8 w-8 shrink-0 rounded-md border border-border bg-background object-contain p-0.5"
                              />
                            ) : (
                              <div className="flex h-8 w-8 shrink-0 items-center justify-center rounded-md bg-primary/10 text-primary">
                                <Building2 className="h-4 w-4" />
                              </div>
                            )}
                            <div className="min-w-0 flex-1">
                              <div
                                className="text-xs leading-tight font-medium break-words"
                                title={c.name}
                              >
                                {c.name}
                              </div>
                              <div className="text-[11px] leading-tight break-words text-muted-foreground">
                                {formatDate(c.created_at)}
                                {c.payment_plan_type === "monthly" &&
                                  c.first_payment_fee != null && (
                                    <>
                                      {" · "}
                                      {t("superAdmin.paymentsFirstFeeShort")} {c.first_payment_fee}
                                    </>
                                  )}
                                {c.payment_plan_type === "monthly" && c.monthly_fee != null && (
                                  <>
                                    {" · "}
                                    {t("superAdmin.paymentsMonthlyFeeShort")} {c.monthly_fee}
                                  </>
                                )}
                              </div>
                            </div>
                            <CompanySettingsPopover
                              company={c}
                              years={years}
                              monthNames={monthNames}
                              t={t}
                            />
                          </div>
                        </TableCell>
                        {c.payment_plan_type === "monthly" ? (
                          MONTHS.map((m) => (
                            <TableCell key={m} className="text-center">
                              <div className="flex flex-col items-center gap-1">
                                <PaymentCell
                                  companyId={c.id}
                                  companyName={c.name}
                                  year={year}
                                  month={m}
                                  payment={paymentByKey.get(`${c.id}:${m}`)}
                                  monthName={monthNames[m - 1]}
                                  t={t}
                                />
                                {c.first_payment_year === year && c.first_payment_month === m && (
                                  <span
                                    title={`${t("superAdmin.paymentsFirstPaymentBadge")} — ${c.first_payment_fee ?? ""}`}
                                    className="flex h-5 items-center justify-center gap-0.5 rounded-md border border-amber-300 bg-amber-50 px-1 text-[10px] font-medium whitespace-nowrap text-amber-700 dark:border-amber-800 dark:bg-amber-950 dark:text-amber-400"
                                  >
                                    <Sparkles className="h-3 w-3 shrink-0" />
                                    {c.first_payment_fee}
                                  </span>
                                )}
                              </div>
                            </TableCell>
                          ))
                        ) : c.payment_plan_type === "one_time" ? (
                          MONTHS.map((m) =>
                            c.one_time_payment_year === year && c.one_time_payment_month === m ? (
                              <TableCell key={m} className="text-center">
                                <div className="flex flex-col items-center gap-1">
                                  <PaymentCell
                                    companyId={c.id}
                                    companyName={c.name}
                                    year={year}
                                    month={m}
                                    payment={paymentByKey.get(`${c.id}:${m}`)}
                                    monthName={monthNames[m - 1]}
                                    allowFree={false}
                                    t={t}
                                  />
                                  <Badge
                                    variant="secondary"
                                    className="whitespace-nowrap text-[10px]"
                                  >
                                    {t("superAdmin.paymentsOneTimeBadge")}
                                    {c.one_time_fee != null ? ` — ${c.one_time_fee}` : ""}
                                  </Badge>
                                </div>
                              </TableCell>
                            ) : (
                              <TableCell key={m} className="text-center text-muted-foreground">
                                —
                              </TableCell>
                            ),
                          )
                        ) : (
                          <TableCell colSpan={12} className="text-center">
                            <Badge variant="secondary">{t("superAdmin.paymentsExemptBadge")}</Badge>
                          </TableCell>
                        )}
                      </TableRow>
                    ))}
                  </TableBody>
                </Table>
              </div>
            </div>
          )}
        </CardContent>
      </Card>
    </div>
  );
}
