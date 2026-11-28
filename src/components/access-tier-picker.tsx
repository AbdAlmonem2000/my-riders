import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Label } from "@/components/ui/label";
import type { TranslationKey } from "@/lib/i18n";

// Shared between the staff (per-user) and company (per-plan) permission
// UIs — both gate the same five pages with the same tier shapes, just at
// different scopes (see src/routes/_authenticated/admin/users.tsx and
// super-admin/index.tsx).
export type TieredAccess = "none" | "view" | "full";
export type DocumentsAccess = "none" | "view_only" | "full";

export function tierLabel(
  tier: TieredAccess,
  fullKey: TranslationKey,
  t: (key: TranslationKey) => string,
) {
  if (tier === "none") return t("users.accessNoneLabel");
  if (tier === "view") return t("users.accessViewLabel");
  return t(fullKey);
}

export function TierPicker({
  value,
  fullLabelKey,
  onChange,
  t,
}: {
  value: TieredAccess;
  fullLabelKey: TranslationKey;
  onChange: (v: TieredAccess) => void;
  t: (key: TranslationKey) => string;
}) {
  const options: { value: TieredAccess; label: string }[] = [
    { value: "none", label: t("users.accessNoneLabel") },
    { value: "view", label: t("users.accessViewLabel") },
    { value: "full", label: t(fullLabelKey) },
  ];
  return (
    <div className="flex flex-wrap gap-2">
      {options.map((opt) => (
        <Button
          key={opt.value}
          type="button"
          size="sm"
          variant={value === opt.value ? "default" : "outline"}
          onClick={() => onChange(opt.value)}
        >
          {opt.label}
        </Button>
      ))}
    </div>
  );
}

export function DocumentsAccessPicker({
  value,
  onChange,
  t,
}: {
  value: DocumentsAccess;
  onChange: (v: DocumentsAccess) => void;
  t: (key: TranslationKey) => string;
}) {
  const options: { value: DocumentsAccess; label: string }[] = [
    { value: "none", label: t("users.accessNoneLabel") },
    { value: "view_only", label: t("users.documentsAccessViewOnly") },
    { value: "full", label: t("users.documentsAccessFull") },
  ];
  return (
    <div className="flex flex-wrap gap-2">
      {options.map((opt) => (
        <Button
          key={opt.value}
          type="button"
          size="sm"
          variant={value === opt.value ? "default" : "outline"}
          onClick={() => onChange(opt.value)}
        >
          {opt.label}
        </Button>
      ))}
    </div>
  );
}

// The four pages under "الحسابات", each its own permission — same block for
// a staff member (users page) and a company's plan (super admin).
export interface AccountsAccess {
  invoicesAccess: TieredAccess;
  deductionsAccess: TieredAccess;
  salariesAccess: TieredAccess;
  deductionsReportAccess: boolean;
}

export function AccountsAccessFields({
  value,
  onChange,
  t,
}: {
  value: AccountsAccess;
  onChange: (next: AccountsAccess) => void;
  t: (key: TranslationKey) => string;
}) {
  const rows: {
    key: "invoicesAccess" | "deductionsAccess" | "salariesAccess";
    label: TranslationKey;
    full: TranslationKey;
  }[] = [
    {
      key: "invoicesAccess",
      label: "admin.navAccountsInvoices",
      full: "users.invoicesAccessFullLabel",
    },
    {
      key: "deductionsAccess",
      label: "admin.navAccountsDeductions",
      full: "users.deductionsAccessFullLabel",
    },
    {
      key: "salariesAccess",
      label: "admin.navAccountsSalaries",
      full: "users.salariesAccessFullLabel",
    },
  ];
  return (
    <div className="space-y-2 rounded-md border p-2.5">
      <div className="text-xs font-semibold">{t("admin.navInvoices")}</div>
      {rows.map((r) => (
        <div key={r.key} className="space-y-1 ps-2">
          <Label className="text-xs text-muted-foreground">{t(r.label)}</Label>
          <TierPicker
            value={value[r.key]}
            fullLabelKey={r.full}
            onChange={(v) => onChange({ ...value, [r.key]: v })}
            t={t}
          />
        </div>
      ))}
      <label className="flex cursor-pointer items-center gap-2 ps-2 text-sm">
        <Checkbox
          checked={value.deductionsReportAccess}
          onCheckedChange={(v) => onChange({ ...value, deductionsReportAccess: !!v })}
        />
        {t("admin.navAccountsReport")}
      </label>
    </div>
  );
}

// "الحسابات: الفواتير (عرض) · الرواتب (إدارة) · تقرير الخصومات" — or null
// when none of the four is granted.
export function accountsAccessSummary(
  v: AccountsAccess,
  t: (key: TranslationKey) => string,
): string | null {
  const parts: string[] = [];
  const tier = (x: TieredAccess) =>
    x === "full" ? t("users.accessManageShort") : t("users.accessViewLabel");
  if (v.invoicesAccess !== "none")
    parts.push(`${t("admin.navAccountsInvoices")} (${tier(v.invoicesAccess)})`);
  if (v.deductionsAccess !== "none")
    parts.push(`${t("admin.navAccountsDeductions")} (${tier(v.deductionsAccess)})`);
  if (v.salariesAccess !== "none")
    parts.push(`${t("admin.navAccountsSalaries")} (${tier(v.salariesAccess)})`);
  if (v.deductionsReportAccess) parts.push(t("admin.navAccountsReport"));
  return parts.length ? parts.join(" · ") : null;
}
