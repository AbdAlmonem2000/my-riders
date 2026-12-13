import { createFileRoute } from "@tanstack/react-router";
import { Wallet } from "lucide-react";
import { useLanguage } from "@/lib/i18n";
import { MonthYearPicker } from "@/components/accounts/shared";
import { MonthlySummaryView } from "@/components/accounts/salary";
import { AccountsPageHeader } from "@/components/accounts/page-header";
import { useAccountsAccess, useAccountsPeriod } from "@/components/accounts/use-accounts";

export const Route = createFileRoute("/_authenticated/admin/salaries")({
  component: AdminSalaries,
});

// الحسابات ← الرواتب: one month's salaries — every invoice's net per rider,
// the month's manual columns, minus whichever company deductions are
// applied this month.
function AdminSalaries() {
  const { t, lang } = useLanguage();
  const { canEdit, companyId, viewOnly, isStaff } = useAccountsAccess("salaries");
  const { month, year, setMonth, setYear, ready } = useAccountsPeriod();
  return (
    <div className="space-y-4">
      <AccountsPageHeader
        icon={Wallet}
        title={t("invoices.tabSalary")}
        description={t("invoices.salaryPageDesc")}
        viewOnlyNotice={viewOnly ? t("invoices.viewOnlyNotice") : null}
      >
        <MonthYearPicker
          month={month}
          year={year}
          onMonthChange={setMonth}
          onYearChange={setYear}
          lang={lang}
        />
      </AccountsPageHeader>
      {companyId && ready && year.length === 4 && (
        <MonthlySummaryView
          key={`${month}-${year}`}
          companyId={companyId}
          month={month}
          year={year}
          canEdit={canEdit}
          showUserFilter={!isStaff}
          t={t}
          lang={lang}
        />
      )}
    </div>
  );
}
