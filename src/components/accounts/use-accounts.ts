import { useEffect, useMemo, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { useServerFn } from "@tanstack/react-start";
import { checkIsAdmin } from "@/lib/reports.functions";

// Shared by every page under "الحسابات": the caller's company and whether
// they can edit (invoicesAccess), plus the selected month — remembered in
// the browser so moving between Invoices and Salaries keeps the same month.
const PERIOD_KEY = "accountsPeriod";

export type AccountsSection = "invoices" | "deductions" | "salaries" | "report";

// `section` picks which page's own permission decides canEdit — each page
// under الحسابات is granted separately (see checkIsAdmin).
export function useAccountsAccess(section: AccountsSection) {
  const isAdminFn = useServerFn(checkIsAdmin);
  const adminCheck = useQuery({ queryKey: ["is-admin"], queryFn: () => isAdminFn() });
  const d = adminCheck.data;
  const tier =
    section === "invoices"
      ? d?.invoicesAccess
      : section === "deductions"
        ? d?.deductionsAccess
        : section === "salaries"
          ? d?.salariesAccess
          : d?.deductionsReportAccess
            ? "view"
            : "none";
  const canEdit = d ? tier === "full" : true;
  const companyId = d?.companyId ?? null;
  return {
    adminCheck,
    canEdit,
    companyId,
    isStaff: !!d?.isStaff,
    viewOnly: !!d && section !== "report" && !canEdit,
  };
}

export function useAccountsPeriod() {
  const now = useMemo(() => new Date(), []);
  const [month, setMonthState] = useState(String(now.getMonth() + 1));
  const [year, setYearState] = useState(String(now.getFullYear()));
  // False until the remembered month is read: pages wait for it instead of
  // loading the current month first and then the remembered one (two full
  // loads of the heaviest reads on every visit).
  const [ready, setReady] = useState(false);

  useEffect(() => {
    try {
      const stored = JSON.parse(localStorage.getItem(PERIOD_KEY) ?? "null");
      if (stored && /^\d{1,2}$/.test(stored.month) && /^\d{4}$/.test(stored.year)) {
        setMonthState(stored.month);
        setYearState(stored.year);
      }
    } catch {
      // Nothing stored / storage blocked — current month.
    }
    setReady(true);
  }, []);

  const save = (m: string, y: string) => {
    try {
      if (/^\d{4}$/.test(y))
        localStorage.setItem(PERIOD_KEY, JSON.stringify({ month: m, year: y }));
    } catch {
      // Not remembered — fine.
    }
  };
  const setMonth = (m: string) => {
    setMonthState(m);
    save(m, year);
  };
  const setYear = (y: string) => {
    setYearState(y);
    save(month, y);
  };
  return { month, year, setMonth, setYear, ready };
}
