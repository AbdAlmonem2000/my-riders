import { createFileRoute } from "@tanstack/react-router";
import { MinusCircle } from "lucide-react";
import { useLanguage } from "@/lib/i18n";
import { DeductionsTab } from "@/components/accounts/deductions";
import { AccountsPageHeader } from "@/components/accounts/page-header";
import { useAccountsAccess } from "@/components/accounts/use-accounts";
import { useLinkedReportAutoSync } from "@/components/accounts/linked-report-sync";

export const Route = createFileRoute("/_authenticated/admin/deductions")({
  component: AdminDeductions,
});

// الحسابات ← الخصومات: the company's deduction lists — the two built-in
// ones (سلف، مديونيات سابقة) plus any custom ones. Not tied to a month.
function AdminDeductions() {
  const { t, lang } = useLanguage();
  const { canEdit, companyId, viewOnly, isStaff } = useAccountsAccess("deductions");
  // A change here carries over to a monthly report linked to the salaries.
  useLinkedReportAutoSync(companyId, canEdit && !isStaff, t, lang);
  return (
    <div className="space-y-4">
      <AccountsPageHeader
        icon={MinusCircle}
        title={t("invoices.tabDeductions")}
        description={t("invoices.companyDeductionsDesc")}
        viewOnlyNotice={viewOnly ? t("invoices.viewOnlyNotice") : null}
      />
      {companyId && <DeductionsTab companyId={companyId} canEdit={canEdit} t={t} lang={lang} />}
    </div>
  );
}
