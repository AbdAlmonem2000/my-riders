import { createFileRoute } from "@tanstack/react-router";
import { Wallet } from "lucide-react";
import { useLanguage } from "@/lib/i18n";
import { MonthYearPicker } from "@/components/accounts/shared";
import { MonthlySummaryView } from "@/components/accounts/salary";
import { AccountsPageHeader } from "@/components/accounts/page-header";
import {
  useAccountsAccess,
  useAccountsPeriod,
  useMonthLock,
} from "@/components/accounts/use-accounts";
import { MonthLockBar } from "@/components/accounts/month-lock";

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
  // A locked month (salaries final) is read-only: no applying/cancelling a
  // deduction, no edits — until someone with full access unlocks it.
  const lock = useMonthLock(companyId, month, year);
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
        {lock.supported && (
          <MonthLockBar
            locked={lock.locked}
            lockedAt={lock.lockedAt}
            canToggle={canEdit}
            onToggle={lock.setLocked}
            t={t}
          />
        )}
      </AccountsPageHeader>
      {companyId && ready && year.length === 4 && (
        <MonthlySummaryView
          key={`${month}-${year}`}
          companyId={companyId}
          month={month}
          year={year}
          canEdit={canEdit && !lock.locked && !lock.loading}
          canPublish={canEdit}
          showUserFilter={!isStaff}
          t={t}
          lang={lang}
        />
      )}
    </div>
  );
}
