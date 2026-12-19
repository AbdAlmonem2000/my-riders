import { useQuery } from "@tanstack/react-query";
import { useMemo, useState } from "react";
import { Download, Loader2, Search } from "lucide-react";
import { supabase } from "@/integrations/supabase/client";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Badge } from "@/components/ui/badge";
import { Checkbox } from "@/components/ui/checkbox";
import { Label } from "@/components/ui/label";
import { Dialog, DialogContent, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { getDeductionsReport, type DeductionsReportRow } from "@/lib/payroll-deductions.functions";
import { monthLabel } from "@/lib/month-label";
import type { Lang, TranslationKey } from "@/lib/i18n";
import {
  triggerExcelDownload,
  buildExportRow,
  IdentitySubtext,
  SortButton,
  nextSort,
  sortRows,
  STICKY_HEAD,
  STICKY_CORNER_NAME,
  STICKY_NAME_COL,
  type SortState,
  GRID_TABLE,
} from "@/components/accounts/shared";
import { RiderCount } from "@/components/accounts/page-header";
import { ClearFiltersButton } from "@/components/clear-filters-button";
import { usePersistentState } from "@/lib/use-persistent-state";

const fmt = (n: number) => n.toLocaleString();

// One rider's full history: for every deduction list, each month's amount
// deducted (and, for debts, carried in from a negative salary), with the
// balance and what's still owed.
function RiderHistoryDialog({
  row,
  lists,
  months,
  onClose,
  t,
  lang,
}: {
  row: DeductionsReportRow;
  lists: { id: string; name: string }[];
  months: { key: string; month: number; year: number }[];
  onClose: () => void;
  t: (key: TranslationKey) => string;
  lang: Lang;
}) {
  const own = lists.filter((l) => row.perList[l.id]);
  return (
    <Dialog open onOpenChange={(v) => !v && onClose()}>
      <DialogContent className="max-w-3xl">
        <DialogHeader>
          <DialogTitle>{row.riderName ?? row.matchedKey}</DialogTitle>
          <IdentitySubtext
            iqamaNumber={row.iqamaNumber}
            idNumber={row.idNumber}
            area={row.area}
            t={t}
          />
        </DialogHeader>
        <div className="max-h-[65vh] space-y-4 overflow-auto">
          {own.map((l) => {
            const d = row.perList[l.id];
            const rows = months.filter((m) => d.byMonth[m.key]);
            return (
              <div key={l.id} className="rounded-md border">
                <div className="flex flex-wrap items-center justify-between gap-2 border-b bg-muted/40 px-3 py-2">
                  <div className="font-medium">{l.name}</div>
                  <div className="flex flex-wrap gap-3 text-xs">
                    <span>
                      {t("invoices.deductionBalance")}: <b dir="ltr">{fmt(d.balance)}</b>
                    </span>
                    {d.carried > 0 && (
                      <span>
                        {t("invoices.deductionCarried")}: <b dir="ltr">{fmt(d.carried)}</b>
                      </span>
                    )}
                    <span className="text-destructive">
                      {t("invoices.deductionDeductedTotal")}: <b dir="ltr">{fmt(d.deducted)}</b>
                    </span>
                    <span>
                      {t("invoices.deductionRemaining")}: <b dir="ltr">{fmt(d.remaining)}</b>
                    </span>
                  </div>
                </div>
                {rows.length === 0 ? (
                  <p className="px-3 py-2 text-xs text-muted-foreground">
                    {t("invoices.reportNothingDeducted")}
                  </p>
                ) : (
                  <Table className={GRID_TABLE}>
                    <TableHeader>
                      <TableRow>
                        <TableHead>{t("invoices.reportMonth")}</TableHead>
                        <TableHead>{t("invoices.reportDeductedInMonth")}</TableHead>
                        {d.carried > 0 && <TableHead>{t("invoices.deductionCarried")}</TableHead>}
                      </TableRow>
                    </TableHeader>
                    <TableBody>
                      {rows.map((m) => (
                        <TableRow key={m.key}>
                          <TableCell className="text-xs">
                            {monthLabel(m.month, m.year, lang)}
                          </TableCell>
                          <TableCell className="text-xs text-destructive" dir="ltr">
                            {d.byMonth[m.key].deducted ? fmt(d.byMonth[m.key].deducted) : "—"}
                          </TableCell>
                          {d.carried > 0 && (
                            <TableCell className="text-xs" dir="ltr">
                              {d.byMonth[m.key].carried ? fmt(d.byMonth[m.key].carried) : "—"}
                            </TableCell>
                          )}
                        </TableRow>
                      ))}
                    </TableBody>
                  </Table>
                )}
              </div>
            );
          })}
        </div>
      </DialogContent>
    </Dialog>
  );
}

export function DeductionsReport({
  companyId,
  t,
  lang,
}: {
  companyId: string;
  t: (key: TranslationKey) => string;
  lang: Lang;
}) {
  const reportQuery = useQuery({
    queryKey: ["payroll-deductions-report", companyId],
    queryFn: () => getDeductionsReport(supabase, companyId),
  });
  const [search, setSearch] = usePersistentState("deductionsReport.search", "");
  const [owingOnly, setOwingOnly] = usePersistentState("deductionsReport.owingOnly", false);
  const [sort, setSort] = usePersistentState<SortState>("deductionsReport.sort", null);
  const [openRow, setOpenRow] = useState<DeductionsReportRow | null>(null);
  const onSort = (key: string) => setSort((s) => nextSort(s, key));

  const data = reportQuery.data;
  const rows = useMemo(() => {
    let all = data?.rows ?? [];
    if (owingOnly) all = all.filter((r) => r.totalRemaining > 0);
    const q = search.trim().toLowerCase();
    if (q) {
      all = all.filter(
        (r) =>
          (r.riderName ?? "").toLowerCase().includes(q) ||
          (r.iqamaNumber ?? "").includes(q) ||
          (r.idNumber ?? "").includes(q) ||
          r.matchedKey.toLowerCase().includes(q),
      );
    }
    return sortRows(all, sort, (r, key) => {
      if (key === "name") return r.riderName ?? r.matchedKey;
      if (key === "deducted") return r.totalDeducted;
      if (key === "remaining") return r.totalRemaining;
      if (key.startsWith("l:")) return r.perList[key.slice(2)]?.remaining;
      return null;
    });
  }, [data?.rows, owingOnly, search, sort]);

  const handleExport = () => {
    if (!data) return;
    const summary = rows.map((r) => {
      const middle: Record<string, unknown> = {};
      for (const l of data.lists) {
        const d = r.perList[l.id];
        middle[`${l.name} — ${t("invoices.deductionDeductedTotal")}`] = d?.deducted ?? "";
        middle[`${l.name} — ${t("invoices.deductionRemaining")}`] = d?.remaining ?? "";
      }
      middle[t("invoices.deductionDeductedTotal")] = r.totalDeducted;
      middle[t("invoices.deductionRemaining")] = r.totalRemaining;
      return buildExportRow(r, middle, t);
    });
    // One line per rider × deduction × month, for anyone who wants to pivot.
    const detail: Record<string, unknown>[] = [];
    for (const r of rows) {
      for (const l of data.lists) {
        const d = r.perList[l.id];
        if (!d) continue;
        for (const m of data.months) {
          const slot = d.byMonth[m.key];
          if (!slot) continue;
          detail.push(
            buildExportRow(
              r,
              {
                [t("invoices.reportDeductionName")]: l.name,
                [t("invoices.reportMonth")]: monthLabel(m.month, m.year, lang),
                [t("invoices.reportDeductedInMonth")]: slot.deducted,
                [t("invoices.deductionCarried")]: slot.carried,
              },
              t,
            ),
          );
        }
      }
    }
    triggerExcelDownload(
      [
        { name: t("invoices.reportTitle"), rows: summary },
        { name: t("invoices.reportDetailSheet"), rows: detail },
      ],
      t("invoices.reportTitle"),
    );
  };

  if (reportQuery.isLoading || !data) {
    return (
      <div className="flex justify-center py-10">
        <Loader2 className="h-6 w-6 animate-spin text-muted-foreground" />
      </div>
    );
  }

  return (
    <Card>
      <CardHeader className="flex flex-row flex-wrap items-center justify-between gap-2 space-y-0">
        <CardTitle className="flex items-center gap-2 text-base">
          {t("invoices.rowsTitle")}
          <RiderCount shown={rows.length} t={t} />
        </CardTitle>
        <div className="flex flex-wrap items-center gap-2">
          <div className="relative">
            <Search className="pointer-events-none absolute start-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-muted-foreground" />
            <Input
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder={t("invoices.searchPlaceholder")}
              className="h-8 w-56 ps-8 text-xs"
            />
          </div>
          <Label className="flex cursor-pointer items-center gap-1.5 rounded-md border px-2.5 py-1.5 text-xs font-normal">
            <Checkbox checked={owingOnly} onCheckedChange={(v) => setOwingOnly(!!v)} />
            {t("invoices.reportOwingOnly")}
          </Label>
          <ClearFiltersButton
            show={search !== "" || owingOnly || sort !== null}
            onClear={() => {
              setSearch("");
              setOwingOnly(false);
              setSort(null);
            }}
            className="h-8"
          />
          <Button size="sm" variant="outline" onClick={handleExport} className="gap-1.5">
            <Download className="h-3.5 w-3.5" />
            {t("invoices.exportButton")}
          </Button>
        </div>
      </CardHeader>
      <CardContent className="space-y-2">
        <p className="text-[11px] text-muted-foreground">{t("invoices.reportClickHint")}</p>
        {rows.length === 0 ? (
          <p className="text-sm text-muted-foreground">{t("invoices.noRowsYet")}</p>
        ) : (
          <div className="max-h-[65vh] overflow-auto rounded-md border">
            <Table wrapperClassName="overflow-visible" className={GRID_TABLE}>
              <TableHeader>
                <TableRow>
                  <TableHead className={STICKY_CORNER_NAME.replace("md:start-10", "md:start-0")}>
                    <SortButton sortKey="name" sort={sort} onSort={onSort}>
                      {t("admin.riderNameLabel")}
                    </SortButton>
                  </TableHead>
                  {data.lists.map((l) => (
                    <TableHead key={l.id} className={STICKY_HEAD}>
                      <SortButton sortKey={`l:${l.id}`} sort={sort} onSort={onSort}>
                        {l.name}
                      </SortButton>
                    </TableHead>
                  ))}
                  <TableHead className={STICKY_HEAD}>
                    <SortButton sortKey="deducted" sort={sort} onSort={onSort}>
                      {t("invoices.deductionDeductedTotal")}
                    </SortButton>
                  </TableHead>
                  <TableHead className={STICKY_HEAD}>
                    <SortButton sortKey="remaining" sort={sort} onSort={onSort}>
                      {t("invoices.deductionRemaining")}
                    </SortButton>
                  </TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {rows.map((r) => (
                  <TableRow key={r.key} className="cursor-pointer" onClick={() => setOpenRow(r)}>
                    <TableCell
                      className={`${STICKY_NAME_COL.replace("md:start-10", "md:start-0")} text-xs font-medium whitespace-nowrap`}
                    >
                      {r.riderName ?? (
                        <Badge variant="outline" className="whitespace-nowrap">
                          {t("invoices.unmatchedLabel")}: {r.matchedKey}
                        </Badge>
                      )}
                      <IdentitySubtext
                        iqamaNumber={r.iqamaNumber}
                        idNumber={r.idNumber}
                        area={r.area}
                        t={t}
                      />
                    </TableCell>
                    {data.lists.map((l) => {
                      const d = r.perList[l.id];
                      return (
                        <TableCell key={l.id} className="text-xs whitespace-nowrap">
                          {d ? (
                            <>
                              <div className="font-semibold" dir="ltr">
                                {fmt(d.remaining)}
                              </div>
                              <div className="text-[10px] text-muted-foreground">
                                {t("invoices.reportTakenShort")}{" "}
                                <span dir="ltr">{fmt(d.deducted)}</span>
                              </div>
                            </>
                          ) : (
                            <span className="text-muted-foreground">—</span>
                          )}
                        </TableCell>
                      );
                    })}
                    <TableCell className="text-xs whitespace-nowrap text-destructive" dir="ltr">
                      {fmt(r.totalDeducted)}
                    </TableCell>
                    <TableCell className="text-xs font-bold whitespace-nowrap" dir="ltr">
                      {fmt(r.totalRemaining)}
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </div>
        )}
      </CardContent>
      {openRow && (
        <RiderHistoryDialog
          row={openRow}
          lists={data.lists}
          months={data.months}
          onClose={() => setOpenRow(null)}
          t={t}
          lang={lang}
        />
      )}
    </Card>
  );
}
