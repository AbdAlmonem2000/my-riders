// The Salaries page's numbers, outside the page: each rider's row with the
// month's company deductions merged in, and the value of every column it
// can show. The page itself uses these, and so does the background sync
// that keeps a monthly report linked to it up to date from other pages
// (the deductions page) — so both always work a value out the same way.
import type { MonthlySummaryResult, MonthlySummaryRow } from "@/lib/payroll-invoices.functions";
import type { MonthDeductionCell, MonthDeductions } from "@/lib/payroll-deductions.functions";
import { buildExportRow } from "@/components/accounts/shared";
import type { TranslationKey } from "@/lib/i18n";

// A salary row with this month's company deductions merged in.
export type SalaryRow = MonthlySummaryRow & {
  deductions: Record<string, MonthDeductionCell>;
  // grandTotal (every invoice + the month's manual columns) minus this
  // month's company deductions — what the rider actually gets.
  net: number;
};

// A computed column: a name, and the columns it adds up, each as + or −.
export type ComputedPart = { ref: string; sign: 1 | -1 };
export type ComputedColumn = { id: string; name: string; parts: ComputedPart[] };

export type AppliedList = MonthDeductions["lists"][number];

export const round2 = (n: number) => Math.round(n * 100) / 100;

export const toNumber = (v: unknown): number => {
  if (v === null || v === undefined || v === "") return 0;
  const n = Number(String(v).replace(/,/g, ""));
  return Number.isFinite(n) ? n : 0;
};

// A deduction list applied with 0% is "show the totals only": nothing is
// taken automatically, each rider's cell shows what they owe, and the
// amounts are typed by hand (or the list is re-applied for real).
export const isPreviewList = (l: { applied: boolean; percent: number | null }) =>
  l.applied && l.percent === 0;

export const appliedListsOf = (deductions: MonthDeductions | undefined): AppliedList[] =>
  (deductions?.lists ?? []).filter((l) => l.applied);

export function buildSalaryRows(
  summaryRows: MonthlySummaryRow[] | undefined,
  cells: MonthDeductions["cells"] | undefined,
  appliedLists: AppliedList[],
): SalaryRow[] {
  return (summaryRows ?? []).map((r) => {
    const deductions = cells?.[r.key] ?? {};
    let deducted = 0;
    for (const l of appliedLists) deducted += deductions[l.id]?.amount ?? 0;
    return { ...r, deductions, net: Math.round((r.grandTotal - deducted) * 100) / 100 };
  });
}

// Every column's value for a rider, for one month.
export function salaryValues(
  summary: MonthlySummaryResult | undefined,
  appliedLists: AppliedList[],
) {
  // What's left of a deduction list after this month: what the rider owed
  // on it, minus what was taken and what was removed. "Totals only" with
  // nothing decided for the rider yet: nothing was taken.
  const listLeftover = (r: SalaryRow, listId: string): number => {
    const c = r.deductions[listId];
    if (!c) return 0;
    const left = round2(c.remainingBefore - (c.amount ?? 0) - c.waived);
    return left > 0 ? left : 0;
  };
  // Lists whose leftover stays on them ("car:ded:<list id>" each, and
  // "carried" for all of them) and lists whose leftover moves to the debts.
  const sameModeLists = appliedLists.filter((l) => l.leftoverTo !== "debt");
  const debtModeLists = appliedLists.filter((l) => l.leftoverTo === "debt");
  // What moves to the debts ("مديونيات سابقة") this month — the same amount
  // the carryover sync records: a negative salary, plus the leftover of every
  // list set to move it there ("Totals only" with nothing decided: nothing).
  const rowDebtMoved = (r: SalaryRow) =>
    round2(
      (r.net < 0 ? -r.net : 0) +
        debtModeLists.reduce(
          (s, l) =>
            s +
            (isPreviewList(l) && r.deductions[l.id]?.amount === null ? 0 : listLeftover(r, l.id)),
          0,
        ),
    );
  const rowCarriedOf = (r: SalaryRow, ref: string): number => {
    if (ref.startsWith("car:ded:")) return listLeftover(r, ref.slice(8));
    if (ref === "carried")
      return round2(sameModeLists.reduce((s, l) => s + listLeftover(r, l.id), 0));
    // What the rider owed on the lists that move their leftover to the debts.
    if (ref === "debtTotal")
      return round2(
        debtModeLists.reduce((s, l) => s + (r.deductions[l.id]?.remainingBefore ?? 0), 0),
      );
    if (ref === "debtMoved") return rowDebtMoved(r);
    // Everything still owed after this month: what stays on its own list
    // plus what moved to the debts. A list that moves its leftover to the
    // debts but is on "Totals only" with nothing decided for the rider yet
    // moved nothing: what's owed on it is still on the list itself, so it's
    // counted here too.
    if (ref === "owedTotal")
      return round2(
        rowCarriedOf(r, "carried") +
          rowDebtMoved(r) +
          debtModeLists.reduce(
            (s, l) =>
              s +
              (isPreviewList(l) && r.deductions[l.id]?.amount === null ? listLeftover(r, l.id) : 0),
            0,
          ),
      );
    return 0;
  };
  const isCarriedRef = (ref: string) =>
    ref.startsWith("car:") ||
    ref === "carried" ||
    ref === "debtTotal" ||
    ref === "debtMoved" ||
    ref === "owedTotal";

  // One part of a computed column, by name (see SalaryViewSettings).
  const partValue = (r: SalaryRow, ref: string): number => {
    if (!summary) return 0;
    if (ref === "gross") return r.grandTotal;
    if (ref === "net") return r.net;
    if (isCarriedRef(ref)) return rowCarriedOf(r, ref);
    if (ref.startsWith("inv:")) {
      const name = ref.slice(4);
      return summary.invoices
        .filter((i) => i.name === name)
        .reduce((sum, i) => sum + (r.totalsByInvoice[i.id] ?? 0), 0);
    }
    if (ref.startsWith("sc:")) {
      const name = ref.slice(3);
      return summary.summaryColumns
        .filter((c) => c.columnName === name)
        .reduce((sum, c) => sum + (r.summaryValues[c.id] ?? 0), 0);
    }
    if (ref.startsWith("ded:")) return r.deductions[ref.slice(4)]?.amount ?? 0;
    if (ref.startsWith("ex:")) {
      const [invoiceName, columnName] = ref.slice(3).split("::");
      return summary.invoices
        .filter((i) => i.name === invoiceName)
        .reduce((sum, i) => sum + toNumber(r.dataByInvoice[i.id]?.[columnName]), 0);
    }
    return 0;
  };
  const computedValue = (r: SalaryRow, col: ComputedColumn) =>
    round2(col.parts.reduce((sum, p) => sum + p.sign * partValue(r, p.ref), 0));

  // A column's value by its key in the table (ids, not names):
  //   inv:<invoice id>  sc:<column id>  ded:<list id>  ex:<invoice id>::<column>
  //   gross  net  cmp:<computed id>  and the carried-over refs above.
  const columnValue = (r: SalaryRow, key: string, computed: ComputedColumn[]): unknown => {
    if (key === "name") return r.riderName ?? r.matchedKey;
    if (key === "net") return r.net;
    if (isCarriedRef(key)) return rowCarriedOf(r, key);
    if (key.startsWith("inv:")) return r.totalsByInvoice[key.slice(4)];
    if (key.startsWith("sc:")) return r.summaryValues[key.slice(3)];
    if (key.startsWith("ded:")) return r.deductions[key.slice(4)]?.amount;
    if (key === "gross") return r.grandTotal;
    if (key.startsWith("cmp:")) {
      const col = computed.find((c) => c.id === key.slice(4));
      return col ? computedValue(r, col) : null;
    }
    if (key.startsWith("ex:")) {
      const [invoiceId, columnName] = key.slice(3).split("::");
      return r.dataByInvoice[invoiceId]?.[columnName];
    }
    return null;
  };

  return {
    sameModeLists,
    debtModeLists,
    listLeftover,
    rowDebtMoved,
    rowCarriedOf,
    isCarriedRef,
    partValue,
    computedValue,
    columnValue,
  };
}

// The rows a linked monthly report carries: rider name, Iqama and ID, the
// picked columns, then the area — the same as the Excel export.
export function buildReportRows(
  rows: SalaryRow[],
  columns: { key: string; label: string }[],
  valueOf: (r: SalaryRow, key: string) => unknown,
  t: (key: TranslationKey) => string,
) {
  return rows.map((r) => {
    const middle: Record<string, unknown> = {};
    for (const c of columns) {
      const v = valueOf(r, c.key);
      middle[c.label] = v === undefined || v === null ? "" : v;
    }
    return buildExportRow(
      {
        riderName: r.riderName,
        iqamaNumber: r.iqamaNumber,
        idNumber: r.idNumber,
        area: r.area,
        matchedKey: r.matchedKey ?? "",
      },
      middle,
      t,
    );
  });
}

// A fingerprint of a report's rows: the sync only writes when it changed.
export function rowsHash(rows: Record<string, unknown>[]) {
  const text = JSON.stringify(rows);
  let h = 5381;
  for (let i = 0; i < text.length; i++) h = ((h << 5) + h + text.charCodeAt(i)) | 0;
  return `${text.length}:${h >>> 0}`;
}
