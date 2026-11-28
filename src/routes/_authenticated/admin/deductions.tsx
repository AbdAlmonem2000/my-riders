import { createFileRoute } from "@tanstack/react-router";
import { MinusCircle } from "lucide-react";
import { useLanguage } from "@/lib/i18n";
import { DeductionsTab } from "@/components/accounts/deductions";
import { AccountsPageHeader } from "@/components/accounts/page-header";
import { useAccountsAccess } from "@/components/accounts/use-accounts";

export const Route = createFileRoute("/_authenticated/admin/deductions")({
  component: AdminDeductions,
});

// الحسابات ← الخصومات: the company's deduction lists — the two built-in
// ones (سلف، مديونيات سابقة) plus any custom ones. Not tied to a month.
function AdminDeductions() {
  const { t, lang } = useLanguage();
  const { canEdit, companyId, viewOnly } = useAccountsAccess("deductions");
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
