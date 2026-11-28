import { createFileRoute } from "@tanstack/react-router";
import { ClipboardList } from "lucide-react";
import { useLanguage } from "@/lib/i18n";
import { DeductionsReport } from "@/components/accounts/deductions-report";
import { AccountsPageHeader } from "@/components/accounts/page-header";
import { useAccountsAccess } from "@/components/accounts/use-accounts";

export const Route = createFileRoute("/_authenticated/admin/deductions-report")({
  component: AdminDeductionsReport,
});

// الحسابات ← تقرير الخصومات: per rider, how much each deduction (advances,
// debts, custom) took from them, in which month, and what's still owed.
function AdminDeductionsReport() {
  const { t, lang } = useLanguage();
  const { companyId } = useAccountsAccess("report");
  return (
    <div className="space-y-4">
      <AccountsPageHeader
        icon={ClipboardList}
        title={t("invoices.reportTitle")}
        description={t("invoices.reportDesc")}
      />
      {companyId && <DeductionsReport companyId={companyId} t={t} lang={lang} />}
    </div>
  );
}
