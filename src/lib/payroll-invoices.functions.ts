import { zodInput } from "@/lib/zod-input";
import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { requireSupabaseAuth } from "@/integrations/supabase/auth-middleware";
import type { Json } from "@/integrations/supabase/types";
import {
  indexRiders,
  matchRider,
  cellText,
  looksLikeIdentifier,
  type RiderIdentity,
} from "@/lib/rider-identity";
import { numericCell, overlayReportRows, mergeReportRows } from "@/lib/reports.functions";
import { fetchAllRows } from "@/lib/supabase-paginate";
import { isIdentityHeader } from "@/lib/column-aliases";

const RowSchema = z.record(z.string(), z.unknown());
export type ColumnRole = "ignore" | "addition" | "deduction";

// The pages under "الحسابات", each its own permission — gated the same two
// ways every other page is: a company-plan ceiling the super admin sets,
// intersected with the staff member's own personal grant (a real admin IS
// the plan, carrying no personal restriction of its own). The deductions
// report is read-only, so it's a plain on/off rather than a tier.
export type AccountsSection = "invoices" | "deductions" | "salaries" | "report";

const SECTION_RPC: Record<AccountsSection, { plan: string; member: string; label: string }> = {
  invoices: {
    plan: "get_company_plan_invoices_access",
    member: "get_member_invoices_access",
    label: "الفواتير",
  },
  deductions: {
    plan: "get_company_plan_deductions_access",
    member: "get_member_deductions_access",
    label: "الخصومات",
  },
  salaries: {
    plan: "get_company_plan_salaries_access",
    member: "get_member_salaries_access",
    label: "الرواتب",
  },
  report: {
    plan: "get_company_plan_deductions_report_access",
    member: "get_member_deductions_report_access",
    label: "تقرير الخصومات",
  },
};

const allows = (access: unknown, requireFull: boolean) =>
  access === true
    ? !requireFull
    : requireFull
      ? access === "full"
      : access === "view" || access === "full";

export async function resolveAccountsCompany(
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  supabase: any,
  userId: string,
  section: AccountsSection,
  requireFull: boolean,
): Promise<string> {
  const { data: companyId } = await supabase.rpc("get_member_company", { _user_id: userId });
  if (!companyId) {
    throw new Error("هذا الحساب غير مرتبط بشركة");
  }
  // Every remaining check only needs the company id, so they run together
  // instead of one round trip after another — this runs before every save
  // on the accounts pages, so it used to be most of a save's wait.
  const rpc = SECTION_RPC[section];
  const [{ data: isActive }, { data: planAccess }, { data: role }, { data: access }] =
    await Promise.all([
      supabase.rpc("is_company_active", { _company_id: companyId }),
      supabase.rpc(rpc.plan, { _company_id: companyId }),
      supabase.rpc("get_member_role", { _user_id: userId }),
      // Only meaningful for a staff account — for a real admin there's no
      // matching staff row, so it just comes back null and is ignored.
      supabase.rpc(rpc.member, { _user_id: userId }),
    ]);
  if (!isActive) {
    throw new Error("هذا الحساب موقوف مؤقتًا من قبل الإدارة");
  }
  if (!allows(planAccess, requireFull)) {
    throw new Error(
      `غير مصرح: باقة الشركة لا تتيح ${requireFull ? "تعديل " : ""}صفحة ${rpc.label}`,
    );
  }
  if (role === "user") {
    if (!allows(access, requireFull)) {
      throw new Error(
        requireFull
          ? `غير مصرح: صلاحيتك على ${rpc.label} للعرض فقط`
          : `غير مصرح بالوصول لصفحة ${rpc.label}`,
      );
    }
  }
  return companyId as string;
}

// The Invoices page's own check (most of this file).
export function resolveInvoicesCompany(
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  supabase: any,
  userId: string,
  requireFull: boolean,
): Promise<string> {
  return resolveAccountsCompany(supabase, userId, "invoices", requireFull);
}

// Σ(addition columns) − Σ(deduction columns). There is no separate "manual
// adjustment" field — an admin-added top-up/deduction is just a regular
// column (see addInvoiceManualColumn) tagged addition/deduction like any
// uploaded one, so it already participates here with no special case. A
// column with no numeric value in this row (blank, or text) simply
// contributes nothing — never treated as zero in a way that would make an
// addition column's absence look like a deduction.
export function computeInvoiceRowTotal(
  data: Record<string, unknown>,
  columnRoles: Record<string, ColumnRole>,
): number {
  let total = 0;
  for (const [col, role] of Object.entries(columnRoles)) {
    if (role === "ignore") continue;
    const n = numericCell(data[col]);
    if (n === null) continue;
    total += role === "addition" ? n : -n;
  }
  return total;
}

// Reads (unlike every mutation below) are plain client-side functions, not
// createServerFn endpoints — exactly like reports.tsx/reports-monthly.tsx
// read rider_reports directly through the browser's own authenticated
// client. RLS (both the personal invoices_access tier and the company-plan
// ceiling) is the real authorization boundary either way; `companyId` here
// is only a convenience filter the caller already has from checkIsAdmin,
// same as every other direct client read in this app. Going through
// createServerFn instead would also require every jsonb `data` field to
// satisfy TanStack Start's stricter serializable-return-type check, which a
// plain `Record<string, unknown>` (arbitrary company-uploaded columns) can
// never fully satisfy.
export interface InvoiceSummary {
  id: string;
  name: string;
  month: number;
  year: number;
  createdAt: string;
  riderCount: number;
}

export async function listInvoices(
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  supabase: any,
  companyId: string,
  month: number,
  year: number,
  // The rider count per invoice costs one more round of requests; the
  // month summary doesn't show it, so it skips them.
  { withCounts = true }: { withCounts?: boolean } = {},
): Promise<InvoiceSummary[]> {
  const { data: invoices, error } = await supabase
    .from("payroll_invoices")
    .select("id, name, month, year, created_at")
    .eq("company_id", companyId)
    .eq("month", month)
    .eq("year", year)
    .order("created_at", { ascending: false });
  if (error) throw new Error(error.message);

  const ids = (invoices ?? []).map((i: { id: string }) => i.id);
  const countByInvoice = new Map<string, number>();
  const counts = await Promise.all(
    (withCounts ? ids : []).map((id: string) =>
      supabase
        .from("payroll_invoice_rows")
        .select("id", { count: "exact", head: true })
        .eq("invoice_id", id),
    ),
  );
  if (withCounts)
    ids.forEach((id: string, i: number) => countByInvoice.set(id, counts[i].count ?? 0));
  return (invoices ?? []).map(
    (i: { id: string; name: string; month: number; year: number; created_at: string }) => ({
      id: i.id,
      name: i.name,
      month: i.month,
      year: i.year,
      createdAt: i.created_at,
      riderCount: countByInvoice.get(i.id) ?? 0,
    }),
  );
}

export const createInvoice = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator(
    zodInput(
      z.object({
        name: z.string().trim().min(1).max(200),
        month: z.number().int().min(1).max(12),
        year: z.number().int().min(2000).max(2100),
      }),
    ),
  )
  .handler(async ({ data, context }) => {
    const { supabase, userId } = context;
    const companyId = await resolveInvoicesCompany(supabase, userId, true);
    const { data: created, error } = await supabase
      .from("payroll_invoices")
      .insert({
        company_id: companyId,
        name: data.name,
        month: data.month,
        year: data.year,
        created_by: userId,
      })
      .select("id")
      .single();
    if (error || !created) throw new Error(error?.message ?? "فشل إنشاء الفاتورة");
    return { id: created.id as string };
  });

export const deleteInvoice = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator(zodInput(z.object({ invoiceId: z.string().uuid() })))
  .handler(async ({ data, context }) => {
    const { supabase, userId } = context;
    const companyId = await resolveInvoicesCompany(supabase, userId, true);
    const { data: deleted, error } = await supabase
      .from("payroll_invoices")
      .delete()
      .eq("id", data.invoiceId)
      .eq("company_id", companyId)
      .select("id");
    if (error) throw new Error(error.message);
    if (!deleted || deleted.length === 0)
      throw new Error("لم يتم الحذف — تأكد أن الفاتورة تتبع شركتك");
    return { ok: true };
  });

export interface InvoiceRowDetail {
  id: string;
  riderId: string | null;
  riderName: string | null;
  iqamaNumber: string | null;
  idNumber: string | null;
  area: string | null;
  matchedKey: string;
  data: Record<string, unknown>;
}

export interface InvoiceColumnInfo {
  columnName: string;
  role: ColumnRole;
  displayOrder: number;
  // True for a column the admin added directly (see addInvoiceManualColumn)
  // rather than one that came from an uploaded sheet — no sheet ever backs
  // it, so updateInvoiceRowData must never attribute an edit to it onto a
  // sheet (see that function's own comment).
  isManual: boolean;
  note: string | null;
  // Set for a calculated column (see addInvoiceFormulaColumn) — its value
  // is never stored, always recomputed by applyFormulas.
  formula: ColumnFormula | null;
}

export type FormulaOperand = { kind: "column"; column: string } | { kind: "number"; value: number };
export type FormulaOp = "+" | "-" | "*" | "/";
export interface ColumnFormula {
  a: FormulaOperand;
  op: FormulaOp;
  b: FormulaOperand;
}

const FormulaOperandSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("column"), column: z.string().min(1) }),
  z.object({ kind: z.literal("number"), value: z.number().finite() }),
]);
const ColumnFormulaSchema = z.object({
  a: FormulaOperandSchema,
  op: z.enum(["+", "-", "*", "/"]),
  b: FormulaOperandSchema,
});

function parseFormula(raw: unknown): ColumnFormula | null {
  const parsed = ColumnFormulaSchema.safeParse(raw);
  return parsed.success ? parsed.data : null;
}

// Fills in every calculated column for one rider, in column order — so a
// calculated column can build on an earlier one ("سعر الطلب" first, then
// "سعر بعد العمولة" from it, then "الإجمالي الجديد" from that). A missing or
// non-numeric operand, or a division by zero, leaves the cell blank rather
// than inventing a 0. Results are rounded to 2 decimals.
// A calculated column's value is never stored — but the admin can still
// type a different number for ONE rider (e.g. a higher order price for a few
// riders while everyone else keeps the formula's). That per-rider value is
// kept in the row's data under this prefixed key, so it can never collide
// with a real column, and applyFormulas uses it instead of the formula —
// every later calculated column and the total then build on it as usual.
export const FORMULA_OVERRIDE_PREFIX = "__override__:";
export function formulaOverrideKey(columnName: string): string {
  return FORMULA_OVERRIDE_PREFIX + columnName;
}
export function isFormulaOverrideKey(key: string): boolean {
  return key.startsWith(FORMULA_OVERRIDE_PREFIX);
}

export function applyFormulas(
  data: Record<string, unknown>,
  columns: { columnName: string; formula: ColumnFormula | null }[],
): Record<string, unknown> {
  if (!columns.some((c) => c.formula)) return data;
  const out: Record<string, unknown> = { ...data };
  const operand = (o: FormulaOperand): number | null =>
    o.kind === "number" ? o.value : numericCell(out[o.column]);
  for (const c of columns) {
    if (!c.formula) continue;
    const override = numericCell(out[formulaOverrideKey(c.columnName)]);
    if (override !== null) {
      out[c.columnName] = override;
      continue;
    }
    const a = operand(c.formula.a);
    const b = operand(c.formula.b);
    let v: number | null = null;
    if (a !== null && b !== null) {
      if (c.formula.op === "+") v = a + b;
      else if (c.formula.op === "-") v = a - b;
      else if (c.formula.op === "*") v = a * b;
      else if (b !== 0) v = a / b;
    }
    if (v === null || !Number.isFinite(v)) delete out[c.columnName];
    else out[c.columnName] = Math.round(v * 100) / 100;
  }
  return out;
}

export function formulaLabel(f: ColumnFormula): string {
  const side = (o: FormulaOperand) => (o.kind === "number" ? String(o.value) : o.column);
  const op = { "+": "+", "-": "−", "*": "×", "/": "÷" }[f.op];
  return `${side(f.a)} ${op} ${side(f.b)}`;
}

export interface InvoiceSheetInfo {
  id: string;
  fileName: string;
  riderCount: number;
  createdAt: string;
}

export interface InvoiceDetailResult {
  invoice: { id: string; name: string; month: number; year: number; createdAt: string };
  sheets: InvoiceSheetInfo[];
  columns: InvoiceColumnInfo[];
  rows: InvoiceRowDetail[];
}

export async function getInvoiceDetail(
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  supabase: any,
  invoiceId: string,
): Promise<InvoiceDetailResult> {
  // Independent reads — fetched together rather than one after another.
  const [
    { data: invoice },
    { data: sheets, error: sheetsErr },
    { data: columns, error: colsErr },
    rows,
  ] = await Promise.all([
    supabase
      .from("payroll_invoices")
      .select("id, name, month, year, created_at")
      .eq("id", invoiceId)
      .maybeSingle(),
    supabase
      .from("payroll_invoice_sheets")
      .select("id, file_name, rider_count, created_at")
      .eq("invoice_id", invoiceId)
      .order("created_at", { ascending: true }),
    supabase
      .from("payroll_invoice_columns")
      .select("column_name, role, display_order, is_manual, note, formula")
      .eq("invoice_id", invoiceId)
      .order("display_order", { ascending: true }),
    // Unpaginated, a large invoice would silently truncate its table,
    // search, export, and the monthly summary at PostgREST's default row
    // cap with no error.
    fetchAllRows<{
      id: string;
      rider_id: string | null;
      matched_key: string;
      data: Record<string, unknown>;
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      riders: any;
    }>(({ from, to }) =>
      supabase
        .from("payroll_invoice_rows")
        .select(
          "id, rider_id, matched_key, data, riders(rider_name, iqama_number, id_number, area)",
        )
        .eq("invoice_id", invoiceId)
        .order("id", { ascending: true })
        .range(from, to),
    ),
  ]);
  if (!invoice) throw new Error("الفاتورة غير موجودة أو لا تتبع شركتك");
  if (sheetsErr) throw new Error(sheetsErr.message);
  if (colsErr) throw new Error(colsErr.message);

  // An uploaded sheet's own Iqama/ID/name column is how its rows were
  // matched to riders, never a value column. Newer uploads don't register
  // it at all (see uploadInvoiceSheet); this also hides it on invoices
  // uploaded before that — the same details already show under each
  // rider's name.
  const columnInfos: InvoiceColumnInfo[] = (columns ?? [])
    .filter(
      (c: { column_name: string; is_manual: boolean; formula: unknown }) =>
        c.is_manual || c.formula || !isIdentityHeader(c.column_name),
    )
    .map(
      (c: {
        column_name: string;
        role: string;
        display_order: number;
        is_manual: boolean;
        note: string | null;
        formula: unknown;
      }) => ({
        columnName: c.column_name,
        role: c.role as ColumnRole,
        displayOrder: c.display_order,
        isManual: c.is_manual,
        note: c.note,
        formula: parseFormula(c.formula),
      }),
    );

  const detailRows: InvoiceRowDetail[] = rows.map(
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    (r: any) => ({
      id: r.id as string,
      riderId: (r.rider_id as string | null) ?? null,
      riderName: r.riders?.rider_name ?? null,
      iqamaNumber: r.riders?.iqama_number ?? null,
      idNumber: r.riders?.id_number ?? null,
      area: r.riders?.area ?? null,
      matchedKey: r.matched_key as string,
      data: applyFormulas((r.data ?? {}) as Record<string, unknown>, columnInfos),
    }),
  );

  // Beyond the header names isIdentityHeader knows, any uploaded column
  // whose values are just each rider's own Iqama / ID / name (e.g. a
  // platform's "rider_id" column) is hidden too — those details already show
  // under the rider's name, and are never edited or calculated on.
  const identityByValue = new Set<string>();
  for (const c of columnInfos) {
    if (c.isManual || c.formula) continue;
    let filled = 0;
    let hits = 0;
    for (const r of detailRows) {
      const v = r.data[c.columnName];
      if (v === undefined || v === null || v === "") continue;
      filled++;
      const sv = String(v).trim();
      if (sv === r.iqamaNumber || sv === r.idNumber || sv === r.matchedKey || sv === r.riderName) {
        hits++;
      }
    }
    if (filled > 0 && hits / filled >= 0.8) identityByValue.add(c.columnName);
  }
  const visibleColumns = identityByValue.size
    ? columnInfos.filter((c) => !identityByValue.has(c.columnName))
    : columnInfos;

  return {
    invoice: {
      id: invoice.id as string,
      name: invoice.name as string,
      month: invoice.month as number,
      year: invoice.year as number,
      createdAt: invoice.created_at as string,
    },
    sheets: (sheets ?? []).map(
      (s: { id: string; file_name: string; rider_count: number; created_at: string }) => ({
        id: s.id,
        fileName: s.file_name,
        riderCount: s.rider_count,
        createdAt: s.created_at,
      }),
    ),
    columns: visibleColumns,
    rows: detailRows,
  };
}

export interface MonthlySummaryColumnMeta {
  invoiceId: string;
  invoiceName: string;
  columnName: string;
  role: ColumnRole;
}

export interface MonthlySummaryInvoiceStat {
  id: string;
  name: string;
  total: number;
}

export interface MonthlySummaryColumnStat {
  columnName: string;
  role: ColumnRole;
  total: number;
}

export interface MonthlySummaryRow {
  key: string;
  riderId: string | null;
  riderName: string | null;
  iqamaNumber: string | null;
  idNumber: string | null;
  area: string | null;
  matchedKey: string | null;
  totalsByInvoice: Record<string, number>;
  // Every raw column value per invoice, not just its net total — lets the
  // summary page optionally show any individual uploaded column (e.g.
  // "completed_orders" from the HungerStation invoice) instead of only that
  // invoice's bottom line.
  dataByInvoice: Record<string, Record<string, unknown>>;
  // The month summary's own manual columns (see payroll_summary_columns),
  // keyed by column id — only present for a rider that has a value.
  summaryValues: Record<string, number>;
  grandTotal: number;
}

export interface MonthlySummaryManualColumn {
  id: string;
  columnName: string;
  role: "addition" | "deduction";
  note: string | null;
}

export interface MonthlySummaryResult {
  invoices: { id: string; name: string }[];
  // Every (invoice, column) pair seen this month, for the "pick extra
  // columns to show" control.
  availableColumns: MonthlySummaryColumnMeta[];
  invoiceStats: MonthlySummaryInvoiceStat[];
  columnStats: MonthlySummaryColumnStat[];
  summaryColumns: MonthlySummaryManualColumn[];
  rows: MonthlySummaryRow[];
}

// Riders routinely earn from more than one platform in the same month
// (HungerStation, Keeta, ...), each uploaded as its own separate invoice,
// plus the company's own deduction sheets (advances, debts, fuel — usually
// uploaded as a sheet INSIDE one of those invoices, not as a separate one).
// This merges every invoice already created for the month into one view:
// each invoice's own already-netted total becomes one column, summed into a
// grand total per rider — no new upload or table, purely a read-side
// aggregate over what uploadInvoiceSheet/setInvoiceColumnRole/
// updateInvoiceRowData already computed.
export async function getMonthlySummary(
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  supabase: any,
  companyId: string,
  month: number,
  year: number,
): Promise<MonthlySummaryResult> {
  // The month's manual columns don't depend on the invoices — read
  // alongside them instead of after every invoice has loaded. (A query
  // builder only sends when awaited/then'd — Promise.resolve starts it now.)
  const sColsPromise: Promise<{
    data: { id: string; column_name: string; role: string; note: string | null }[] | null;
    error: { message: string } | null;
  }> = Promise.resolve(
    supabase
      .from("payroll_summary_columns")
      .select("id, column_name, role, note")
      .eq("company_id", companyId)
      .eq("month", month)
      .eq("year", year)
      .order("created_at", { ascending: true }),
  );
  const invoices = await listInvoices(supabase, companyId, month, year, { withCounts: false });
  const rowMap = new Map<string, MonthlySummaryRow>();
  const availableColumns: MonthlySummaryColumnMeta[] = [];
  const invoiceStats: MonthlySummaryInvoiceStat[] = [];
  // Keyed by `${columnName}::${role}` — the same column name could
  // legitimately carry a different role in two different invoices (rare but
  // possible), so each distinct (name, role) pair gets its own tile instead
  // of silently mixing additions and deductions under one number.
  const columnStatsMap = new Map<string, MonthlySummaryColumnStat>();

  const details = await Promise.all(invoices.map((inv) => getInvoiceDetail(supabase, inv.id)));
  for (const [idx, inv] of invoices.entries()) {
    const detail = details[idx];
    const columnRoles: Record<string, ColumnRole> = {};
    for (const c of detail.columns) {
      columnRoles[c.columnName] = c.role;
      availableColumns.push({
        invoiceId: inv.id,
        invoiceName: inv.name,
        columnName: c.columnName,
        role: c.role,
      });
    }

    let invoiceTotal = 0;
    for (const r of detail.rows) {
      const key = r.riderId ?? `u:${r.matchedKey}`;
      const total = computeInvoiceRowTotal(r.data, columnRoles);
      invoiceTotal += total;
      let entry = rowMap.get(key);
      if (!entry) {
        entry = {
          key,
          riderId: r.riderId,
          riderName: r.riderName,
          iqamaNumber: r.iqamaNumber,
          idNumber: r.idNumber,
          area: r.area,
          matchedKey: r.riderId ? null : r.matchedKey,
          totalsByInvoice: {},
          dataByInvoice: {},
          summaryValues: {},
          grandTotal: 0,
        };
        rowMap.set(key, entry);
      }
      entry.totalsByInvoice[inv.id] = (entry.totalsByInvoice[inv.id] ?? 0) + total;
      entry.dataByInvoice[inv.id] = r.data;
      entry.grandTotal += total;

      for (const [col, role] of Object.entries(columnRoles)) {
        if (role === "ignore") continue;
        const n = numericCell(r.data[col]);
        if (n === null) continue;
        const statKey = `${col}::${role}`;
        const stat = columnStatsMap.get(statKey) ?? { columnName: col, role, total: 0 };
        stat.total += n;
        columnStatsMap.set(statKey, stat);
      }
    }
    invoiceStats.push({ id: inv.id, name: inv.name, total: invoiceTotal });
  }

  // The summary's own manual columns, applied on top of every invoice's
  // net — a value for a row key no longer in any invoice is simply not
  // shown (and not counted), it isn't an error.
  const { data: sCols, error: sColsErr } = await sColsPromise;
  if (sColsErr) throw new Error(sColsErr.message);
  const summaryColumns: MonthlySummaryManualColumn[] = (sCols ?? []).map(
    (c: { id: string; column_name: string; role: string; note: string | null }) => ({
      id: c.id,
      columnName: c.column_name,
      role: c.role === "deduction" ? "deduction" : "addition",
      note: c.note,
    }),
  );
  if (summaryColumns.length > 0) {
    const roleById = new Map(summaryColumns.map((c) => [c.id, c.role]));
    const totalById = new Map<string, number>();
    const ids = summaryColumns.map((c) => c.id);
    const values = await fetchAllRows<{ column_id: string; row_key: string; value: number }>(
      ({ from, to }) =>
        supabase
          .from("payroll_summary_values")
          .select("column_id, row_key, value")
          .in("column_id", ids)
          .order("column_id", { ascending: true })
          .order("row_key", { ascending: true })
          .range(from, to),
    );
    for (const v of values) {
      const entry = rowMap.get(v.row_key);
      if (!entry) continue;
      const n = Number(v.value);
      if (!Number.isFinite(n)) continue;
      entry.summaryValues[v.column_id] = n;
      entry.grandTotal += roleById.get(v.column_id) === "deduction" ? -n : n;
      totalById.set(v.column_id, (totalById.get(v.column_id) ?? 0) + n);
    }
    for (const c of summaryColumns) {
      columnStatsMap.set(`summary::${c.id}`, {
        columnName: c.columnName,
        role: c.role,
        total: totalById.get(c.id) ?? 0,
      });
    }
  }

  return {
    invoices: invoices.map((i) => ({ id: i.id, name: i.name })),
    availableColumns,
    invoiceStats,
    columnStats: [...columnStatsMap.values()],
    summaryColumns,
    rows: [...rowMap.values()],
  };
}

const UploadInvoiceSheetInput = z
  .object({
    invoiceId: z.string().uuid(),
    fileName: z.string().min(1),
    headers: z.array(z.string()),
    iqamaColumn: z.string().nullable(),
    idColumn: z.string().nullable(),
    nameColumn: z.string().nullable().optional(),
    rows: z.array(RowSchema),
  })
  .refine((d) => d.iqamaColumn || d.idColumn, {
    message: "يجب وجود عمود رقم الإقامة أو الـ ID على الأقل",
  });

export const uploadInvoiceSheet = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator(zodInput(UploadInvoiceSheetInput))
  .handler(async ({ data, context }) => {
    const { supabase, userId } = context;
    const companyId = await resolveInvoicesCompany(supabase, userId, true);

    const { data: invoice } = await supabase
      .from("payroll_invoices")
      .select("id")
      .eq("id", data.invoiceId)
      .eq("company_id", companyId)
      .maybeSingle();
    if (!invoice) throw new Error("الفاتورة غير موجودة أو لا تتبع شركتك");

    // Only riders already on file are ever matched — unlike report uploads,
    // a payroll sheet never mints a brand-new rider from an unrecognized ID
    // (see the migration's note: a money sheet's typo or a since-deleted
    // rider shouldn't silently become a new placeholder rider).
    // Unpaginated, this would silently miss riders past PostgREST's default
    // row cap for a large roster — a rider past the cap would never match
    // an existing row here and get misreported as "unmatched".
    const riderRows = await fetchAllRows<RiderIdentity>(({ from, to }) =>
      supabase
        .from("riders")
        .select("id, iqama_number, id_number, rider_name")
        .eq("company_id", companyId)
        .is("deleted_at", null)
        .order("id", { ascending: true })
        .range(from, to),
    );
    const riderIndex = indexRiders(riderRows);

    type Row = Record<string, unknown>;
    // The Iqama/ID/name columns only identify the rider (and already show
    // under their name in the table) — used for matching below, but never
    // stored as invoice values or registered as columns.
    const identityCols = new Set(
      [data.iqamaColumn, data.idColumn, data.nameColumn].filter((c): c is string => !!c),
    );
    const valueHeaders = data.headers.filter((h) => !identityCols.has(h));
    const valuesOnly = (row: Row): Row => {
      const out: Row = {};
      for (const [k, v] of Object.entries(row)) if (!identityCols.has(k)) out[k] = v;
      return out;
    };
    interface Resolved {
      riderId: string | null;
      matchedKey: string;
      row: Row;
    }
    const resolvedByKey = new Map<string, Resolved>();
    let malformed = 0;
    for (const row of data.rows) {
      const rawIqama0 = cellText(row, data.iqamaColumn);
      const rawId0 = cellText(row, data.idColumn);
      const rawIqama = rawIqama0 && looksLikeIdentifier(rawIqama0) ? rawIqama0 : null;
      const rawId = rawId0 && looksLikeIdentifier(rawId0) ? rawId0 : null;
      if (!rawIqama && !rawId) {
        if (rawIqama0 || rawId0) malformed++;
        continue;
      }
      const match = matchRider(riderIndex, rawIqama, rawId);
      const matchedKey = rawIqama ?? (rawId as string);
      const dedupKey = match ? `r:${match.id}` : `u:${matchedKey}`;
      const prev = resolvedByKey.get(dedupKey);
      if (prev) {
        prev.row = mergeReportRows(prev.row, valuesOnly(row), valueHeaders);
      } else {
        resolvedByKey.set(dedupKey, {
          riderId: match?.id ?? null,
          matchedKey,
          row: valuesOnly(row),
        });
      }
    }
    const resolvedRows = [...resolvedByKey.values()];
    if (resolvedRows.length === 0) {
      throw new Error(
        malformed > 0
          ? "الملف غير مقسّم إلى أعمدة بشكل صحيح — تأكد من أن رقم الإقامة/الـ ID في عمود مستقل (Excel) أو مفصول بفاصلة (CSV)."
          : "لم يتم العثور على أي صفوف صالحة في الملف",
      );
    }

    const { data: sheet, error: sheetErr } = await supabase
      .from("payroll_invoice_sheets")
      .insert({
        invoice_id: data.invoiceId,
        company_id: companyId,
        file_name: data.fileName,
        headers: data.headers as Json,
        rider_count: resolvedRows.length,
      })
      .select("id")
      .single();
    if (sheetErr || !sheet) throw new Error(sheetErr?.message ?? "فشل تسجيل الشيت");
    const sheetId: string = sheet.id;

    const sourcesFor = (row: Row): Record<string, string> => {
      const out: Record<string, string> = {};
      for (const [k, v] of Object.entries(row)) {
        if (v !== undefined && v !== null && v !== "") out[k] = sheetId;
      }
      return out;
    };

    const matchedRiderIds = resolvedRows
      .filter((r): r is Resolved & { riderId: string } => !!r.riderId)
      .map((r) => r.riderId);
    // Looked up for EVERY resolved row, not just the still-unmatched ones —
    // a row that was unmatched on an earlier upload (rider didn't exist yet)
    // but matches a real rider now must still be found by its old
    // matched_key, or it silently stays behind as an orphaned duplicate
    // instead of merging into the now-identified rider's row.
    const allKeys = resolvedRows.map((r) => r.matchedKey);

    type ExistingRow = {
      id: string;
      data: Record<string, unknown>;
      column_sources: Record<string, string>;
    };
    const existingByRider = new Map<string, ExistingRow>();
    const existingByKey = new Map<string, ExistingRow>();
    const FETCH_CHUNK = 200;
    for (let i = 0; i < matchedRiderIds.length; i += FETCH_CHUNK) {
      const slice = matchedRiderIds.slice(i, i + FETCH_CHUNK);
      const { data: rows, error } = await supabase
        .from("payroll_invoice_rows")
        .select("id, rider_id, data, column_sources")
        .eq("invoice_id", data.invoiceId)
        .in("rider_id", slice);
      if (error) throw new Error(error.message);
      for (const r of rows ?? []) {
        if (!r.rider_id) continue;
        existingByRider.set(r.rider_id, {
          id: r.id,
          data: (r.data ?? {}) as Record<string, unknown>,
          column_sources: (r.column_sources ?? {}) as Record<string, string>,
        });
      }
    }
    for (let i = 0; i < allKeys.length; i += FETCH_CHUNK) {
      const slice = allKeys.slice(i, i + FETCH_CHUNK);
      const { data: rows, error } = await supabase
        .from("payroll_invoice_rows")
        .select("id, matched_key, data, column_sources")
        .eq("invoice_id", data.invoiceId)
        .is("rider_id", null)
        .in("matched_key", slice);
      if (error) throw new Error(error.message);
      for (const r of rows ?? []) {
        existingByKey.set(r.matched_key, {
          id: r.id,
          data: (r.data ?? {}) as Record<string, unknown>,
          column_sources: (r.column_sources ?? {}) as Record<string, string>,
        });
      }
    }

    type PayrollRow = {
      invoice_id: string;
      company_id: string;
      rider_id: string | null;
      matched_key: string;
      data: Json;
      column_sources: Json;
    };
    const updates: (PayrollRow & { id: string })[] = [];
    const inserts: PayrollRow[] = [];
    for (const r of resolvedRows) {
      // A rider who was unmatched on an earlier upload (and so got stored
      // under matched_key with no rider_id) may have since been matched —
      // check existingByKey too, even when this row now resolves to a real
      // rider, so that old row is migrated onto the real identity instead
      // of being left behind as an orphaned duplicate.
      const existing =
        (r.riderId ? existingByRider.get(r.riderId) : undefined) ?? existingByKey.get(r.matchedKey);
      const base: PayrollRow = {
        invoice_id: data.invoiceId,
        company_id: companyId,
        rider_id: r.riderId,
        matched_key: r.matchedKey,
        data: (existing ? overlayReportRows(existing.data, r.row) : r.row) as Json,
        column_sources: (existing
          ? { ...existing.column_sources, ...sourcesFor(r.row) }
          : sourcesFor(r.row)) as Json,
      };
      if (existing) updates.push({ ...base, id: existing.id });
      else inserts.push(base);
    }

    const WRITE_CHUNK = 300;
    for (let i = 0; i < updates.length; i += WRITE_CHUNK) {
      const { error } = await supabase.from("payroll_invoice_rows").upsert(
        updates
          .slice(i, i + WRITE_CHUNK)
          .map((u) => ({ ...u, updated_at: new Date().toISOString() })),
        { onConflict: "id" },
      );
      if (error) throw new Error(error.message);
    }
    for (let i = 0; i < inserts.length; i += WRITE_CHUNK) {
      const chunk = inserts.slice(i, i + WRITE_CHUNK);
      const { error } = await supabase.from("payroll_invoice_rows").insert(chunk);
      if (!error) continue;
      // A unique_violation on this batch almost always means a
      // double-submitted upload (a double-click, or the same sheet
      // uploaded from two tabs) raced this one and already inserted a row
      // for the same rider a moment ago — one colliding row would
      // otherwise fail this entire chunk's INSERT and silently drop every
      // other legitimately-new row in it too. Falling back to inserting
      // this chunk one row at a time turns just the conflicting row into
      // a merge instead of losing the whole batch.
      if (error.code !== "23505") throw new Error(error.message);
      for (const row of chunk) {
        const { error: rowErr } = await supabase.from("payroll_invoice_rows").insert(row);
        if (!rowErr) continue;
        if (rowErr.code !== "23505" || !row.rider_id) throw new Error(rowErr.message);
        const { data: conflict, error: fetchErr } = await supabase
          .from("payroll_invoice_rows")
          .select("id, data, column_sources")
          .eq("invoice_id", row.invoice_id)
          .eq("rider_id", row.rider_id)
          .maybeSingle();
        if (fetchErr || !conflict) throw new Error(rowErr.message);
        const mergedData = overlayReportRows(
          (conflict.data ?? {}) as Record<string, unknown>,
          row.data as Record<string, unknown>,
        );
        const mergedSources = {
          ...((conflict.column_sources ?? {}) as Record<string, string>),
          ...(row.column_sources as Record<string, string>),
        };
        const { error: updateErr } = await supabase
          .from("payroll_invoice_rows")
          .update({
            data: mergedData as Json,
            column_sources: mergedSources as Json,
            updated_at: new Date().toISOString(),
          })
          .eq("id", conflict.id);
        if (updateErr) throw new Error(updateErr.message);
      }
    }

    // Register any newly-seen column names with the safe 'ignore' default —
    // an already-known column (from an earlier sheet) keeps whatever role
    // the admin already gave it.
    const { data: existingCols, error: existingColsErr } = await supabase
      .from("payroll_invoice_columns")
      .select("column_name")
      .eq("invoice_id", data.invoiceId);
    if (existingColsErr) throw new Error(existingColsErr.message);
    const existingColNames = new Set((existingCols ?? []).map((c) => c.column_name as string));
    const newCols = valueHeaders.filter((h) => !existingColNames.has(h));
    if (newCols.length > 0) {
      const { error } = await supabase.from("payroll_invoice_columns").insert(
        newCols.map((name, i) => ({
          invoice_id: data.invoiceId,
          column_name: name,
          role: "ignore",
          display_order: existingColNames.size + i,
        })),
      );
      if (error) throw new Error(error.message);
    }

    return {
      sheetId,
      matchedCount: matchedRiderIds.length,
      unmatchedCount: resolvedRows.length - matchedRiderIds.length,
    };
  });

// Delete one uploaded sheet from an invoice: strip exactly the columns it
// contributed from every row, drop a row left with no remaining value in any
// column. A manually-added column (see addInvoiceManualColumn) is never
// attributed to any sheet, so its value always survives this untouched —
// a row that's purely a manual entry stays alive even if every sheet that
// ever touched it is later removed. The invoice container itself is never
// auto-deleted here — unlike a report (which only exists because of its
// sheets), an invoice is a batch the admin named and manages explicitly.
export const deleteInvoiceSheet = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator(zodInput(z.object({ sheetId: z.string().uuid() })))
  .handler(async ({ data, context }) => {
    const { supabase, userId } = context;
    const companyId = await resolveInvoicesCompany(supabase, userId, true);

    const { data: sheet } = await supabase
      .from("payroll_invoice_sheets")
      .select("id, invoice_id")
      .eq("id", data.sheetId)
      .eq("company_id", companyId)
      .maybeSingle();
    if (!sheet) throw new Error("الشيت غير موجود أو لا يتبع شركتك");

    const { data: rows, error: rowsErr } = await supabase
      .from("payroll_invoice_rows")
      .select("id, invoice_id, company_id, rider_id, matched_key, data, column_sources")
      .eq("invoice_id", sheet.invoice_id);
    if (rowsErr) throw new Error(rowsErr.message);

    const updates: {
      id: string;
      invoice_id: string;
      company_id: string;
      rider_id: string | null;
      matched_key: string;
      data: Json;
      column_sources: Json;
    }[] = [];
    const removeIds: string[] = [];
    for (const r of rows ?? []) {
      const sources = (r.column_sources ?? {}) as Record<string, string>;
      const oldData = (r.data ?? {}) as Record<string, unknown>;
      const nextData: Record<string, unknown> = {};
      const nextSources: Record<string, string> = {};
      for (const [k, v] of Object.entries(oldData)) {
        if (sources[k] === data.sheetId) continue;
        nextData[k] = v;
        if (sources[k]) nextSources[k] = sources[k];
      }
      const hasValue = Object.entries(nextData).some(
        ([k, v]) => !isFormulaOverrideKey(k) && v !== undefined && v !== null && v !== "",
      );
      if (!hasValue) {
        removeIds.push(r.id);
        continue;
      }
      updates.push({
        id: r.id,
        invoice_id: r.invoice_id,
        company_id: r.company_id,
        rider_id: r.rider_id,
        matched_key: r.matched_key,
        data: nextData as Json,
        column_sources: nextSources as Json,
      });
    }

    const CHUNK = 300;
    for (let i = 0; i < updates.length; i += CHUNK) {
      const { error } = await supabase.from("payroll_invoice_rows").upsert(
        updates.slice(i, i + CHUNK).map((u) => ({ ...u, updated_at: new Date().toISOString() })),
        { onConflict: "id" },
      );
      if (error) throw new Error(error.message);
    }
    for (let i = 0; i < removeIds.length; i += CHUNK) {
      const { error } = await supabase
        .from("payroll_invoice_rows")
        .delete()
        .in("id", removeIds.slice(i, i + CHUNK));
      if (error) throw new Error(error.message);
    }

    await supabase.from("payroll_invoice_sheets").delete().eq("id", data.sheetId);
    return { removed: removeIds.length };
  });

export const setInvoiceColumnRole = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator(
    zodInput(
      z.object({
        invoiceId: z.string().uuid(),
        columnName: z.string().min(1),
        role: z.enum(["ignore", "addition", "deduction"]),
      }),
    ),
  )
  .handler(async ({ data, context }) => {
    const { supabase, userId } = context;
    const companyId = await resolveInvoicesCompany(supabase, userId, true);

    const { data: invoice } = await supabase
      .from("payroll_invoices")
      .select("id")
      .eq("id", data.invoiceId)
      .eq("company_id", companyId)
      .maybeSingle();
    if (!invoice) throw new Error("الفاتورة غير موجودة أو لا تتبع شركتك");

    const { data: updated, error } = await supabase
      .from("payroll_invoice_columns")
      .update({ role: data.role })
      .eq("invoice_id", data.invoiceId)
      .eq("column_name", data.columnName)
      .select("invoice_id");
    if (error) throw new Error(error.message);
    if (!updated || updated.length === 0) throw new Error("العمود غير موجود في هذه الفاتورة");
    return { ok: true };
  });

// Bulk variant of setInvoiceColumnRole — the admin selects several columns
// at once (checkboxes) and applies one role to all of them in a single
// round trip, instead of clicking through each column's picker one at a
// time.
export const setInvoiceColumnRoles = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator(
    zodInput(
      z.object({
        invoiceId: z.string().uuid(),
        columnNames: z.array(z.string().min(1)).min(1),
        role: z.enum(["ignore", "addition", "deduction"]),
      }),
    ),
  )
  .handler(async ({ data, context }) => {
    const { supabase, userId } = context;
    const companyId = await resolveInvoicesCompany(supabase, userId, true);

    const { data: invoice } = await supabase
      .from("payroll_invoices")
      .select("id")
      .eq("id", data.invoiceId)
      .eq("company_id", companyId)
      .maybeSingle();
    if (!invoice) throw new Error("الفاتورة غير موجودة أو لا تتبع شركتك");

    const { error } = await supabase
      .from("payroll_invoice_columns")
      .update({ role: data.role })
      .eq("invoice_id", data.invoiceId)
      .in("column_name", data.columnNames);
    if (error) throw new Error(error.message);
    return { ok: true };
  });

// Lets the admin correct any already-uploaded cell value directly in the
// table — mirrors updateRiderReportData's same defenses: submitted keys
// must already be known columns of this invoice (never invent a new one
// from here), and a resent value that merely LOOKS numeric only gets
// re-parsed back to a number when doing so round-trips to the exact same
// text, so a zero-padded code or phone number never silently loses its
// leading zero.
const UpdateInvoiceRowDataInput = z.object({
  rowId: z.string().uuid(),
  data: z.record(z.string(), z.string()),
});

export const updateInvoiceRowData = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator(zodInput(UpdateInvoiceRowDataInput))
  .handler(async ({ data, context }) => {
    const { supabase, userId } = context;
    const companyId = await resolveInvoicesCompany(supabase, userId, true);

    const { data: existing, error: rowErr } = await supabase
      .from("payroll_invoice_rows")
      .select("id, invoice_id, data, column_sources")
      .eq("id", data.rowId)
      .eq("company_id", companyId)
      .maybeSingle();
    if (rowErr) throw new Error(rowErr.message);
    if (!existing) throw new Error("الصف غير موجود أو لا يتبع شركتك");

    const { data: cols, error: colsErr } = await supabase
      .from("payroll_invoice_columns")
      .select("column_name, is_manual, formula")
      .eq("invoice_id", existing.invoice_id);
    if (colsErr) throw new Error(colsErr.message);
    const manualCols = new Set(
      (cols ?? []).filter((c) => c.is_manual).map((c) => c.column_name as string),
    );
    const existingCols = new Set((cols ?? []).map((c) => c.column_name as string));
    // A calculated column itself is never stored — only its per-rider
    // override key (see formulaOverrideKey) may be written for it.
    const overrideKeys = new Set(
      (cols ?? [])
        .filter((c) => parseFormula(c.formula))
        .map((c) => formulaOverrideKey(c.column_name as string)),
    );
    if (
      Object.keys(data.data).some(
        (k) => !overrideKeys.has(k) && (!existingCols.has(k) || isFormulaOverrideKey(k)),
      )
    ) {
      throw new Error("لا يمكن إضافة عمود جديد من هنا");
    }

    const existingData = (existing.data ?? {}) as Record<string, unknown>;
    const coerced: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(data.data)) {
      const n = numericCell(v);
      coerced[k] = n !== null && String(n) === v ? n : v;
    }
    const merged = { ...existingData, ...coerced };
    // Clearing an override means "back to the formula" — drop the key.
    for (const k of Object.keys(coerced)) {
      if (overrideKeys.has(k) && (coerced[k] === "" || coerced[k] === null)) delete merged[k];
    }

    // A column blank at upload never got a column_sources entry (sourcesFor
    // only attributes a non-blank cell) — now that the admin has filled it
    // in, it's attributed to the invoice's most recently uploaded sheet so
    // deleting a DIFFERENT sheet later doesn't wipe a value no sheet ever
    // claimed. A manual column (never backed by any sheet) is deliberately
    // excluded here — attributing it to an unrelated sheet would make
    // deleteInvoiceSheet wrongly strip it if that sheet is later deleted.
    const existingSources = (existing.column_sources ?? {}) as Record<string, string>;
    const unattributed = Object.keys(data.data).filter(
      (k) => !existingSources[k] && !manualCols.has(k) && !overrideKeys.has(k),
    );
    let sourcesUpdate: Record<string, string> | null = null;
    if (unattributed.length > 0) {
      const { data: latestSheet } = await supabase
        .from("payroll_invoice_sheets")
        .select("id")
        .eq("invoice_id", existing.invoice_id)
        .order("created_at", { ascending: false })
        .limit(1)
        .maybeSingle();
      if (latestSheet) {
        sourcesUpdate = { ...existingSources };
        for (const k of unattributed) sourcesUpdate[k] = latestSheet.id;
      }
    }

    const { error } = await supabase
      .from("payroll_invoice_rows")
      .update({
        data: merged as Json,
        ...(sourcesUpdate ? { column_sources: sourcesUpdate as Json } : {}),
        updated_at: new Date().toISOString(),
      })
      .eq("id", existing.id);
    if (error) throw new Error(error.message);
    return { ok: true };
  });

// Lets the admin create their own column (e.g. "مكافأة رمضان", "خصم
// غياب") instead of one that came from an uploaded sheet, tag it
// addition/deduction up front, and optionally fill one value across every
// rider already in the invoice right away — any row can still be tweaked
// individually afterward through the normal per-cell edit, exactly like an
// uploaded column.
const AddManualColumnInput = z.object({
  invoiceId: z.string().uuid(),
  columnName: z.string().trim().min(1).max(100),
  role: z.enum(["ignore", "addition", "deduction"]),
  note: z.string().trim().max(500).nullable().optional(),
  value: z.string().trim().max(200).nullable().optional(),
  // Omitted/null = every rider already in the invoice; otherwise only these.
  rowIds: z.array(z.string().uuid()).max(20000).nullable().optional(),
});

// Writes one value into one column for every row of an invoice (rowIds
// null) or only the given rows. An empty value clears the cell instead.
async function fillInvoiceColumn(
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  supabase: any,
  invoiceId: string,
  columnName: string,
  value: string,
  rowIds: string[] | null,
) {
  const n = numericCell(value);
  const coerced = n !== null && String(n) === value ? n : value;
  type RowLite = {
    id: string;
    invoice_id: string;
    company_id: string;
    rider_id: string | null;
    matched_key: string;
    data: Json;
  };
  const applyTo = async (rows: RowLite[]) => {
    if (rows.length === 0) return;
    const now = new Date().toISOString();
    const updates = rows.map((r) => {
      const next = { ...((r.data ?? {}) as Record<string, unknown>) };
      if (value === "") delete next[columnName];
      else next[columnName] = coerced;
      return {
        id: r.id,
        invoice_id: r.invoice_id,
        company_id: r.company_id,
        rider_id: r.rider_id,
        matched_key: r.matched_key,
        data: next as Json,
        updated_at: now,
      };
    });
    const { error } = await supabase
      .from("payroll_invoice_rows")
      .upsert(updates, { onConflict: "id" });
    if (error) throw new Error(error.message);
  };
  const CHUNK = 300;
  const cols = "id, invoice_id, company_id, rider_id, matched_key, data";
  if (rowIds) {
    for (let i = 0; i < rowIds.length; i += CHUNK) {
      const { data: rows, error } = await supabase
        .from("payroll_invoice_rows")
        .select(cols)
        .eq("invoice_id", invoiceId)
        .in("id", rowIds.slice(i, i + CHUNK));
      if (error) throw new Error(error.message);
      await applyTo((rows ?? []) as RowLite[]);
    }
    return;
  }
  const rows = await fetchAllRows<RowLite>(({ from, to }) =>
    supabase
      .from("payroll_invoice_rows")
      .select(cols)
      .eq("invoice_id", invoiceId)
      .order("id", { ascending: true })
      .range(from, to),
  );
  // Chunks are independent rows — written together, not one after another.
  const chunks: RowLite[][] = [];
  for (let i = 0; i < rows.length; i += CHUNK) chunks.push(rows.slice(i, i + CHUNK));
  await Promise.all(chunks.map(applyTo));
}

export const addInvoiceManualColumn = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator(zodInput(AddManualColumnInput))
  .handler(async ({ data, context }) => {
    const { supabase, userId } = context;
    const companyId = await resolveInvoicesCompany(supabase, userId, true);

    const { data: invoice } = await supabase
      .from("payroll_invoices")
      .select("id")
      .eq("id", data.invoiceId)
      .eq("company_id", companyId)
      .maybeSingle();
    if (!invoice) throw new Error("الفاتورة غير موجودة أو لا تتبع شركتك");

    const { data: existingCols, error: existingColsErr } = await supabase
      .from("payroll_invoice_columns")
      .select("column_name")
      .eq("invoice_id", data.invoiceId);
    if (existingColsErr) throw new Error(existingColsErr.message);
    const existingColNames = new Set((existingCols ?? []).map((c) => c.column_name as string));
    if (existingColNames.has(data.columnName)) {
      throw new Error("يوجد عمود بهذا الاسم بالفعل في هذه الفاتورة");
    }

    const { error: insertErr } = await supabase.from("payroll_invoice_columns").insert({
      invoice_id: data.invoiceId,
      column_name: data.columnName,
      role: data.role,
      is_manual: true,
      note: data.note?.trim() || null,
      display_order: existingColNames.size,
    });
    if (insertErr) throw new Error(insertErr.message);

    if (data.value != null && data.value !== "") {
      await fillInvoiceColumn(
        supabase,
        data.invoiceId,
        data.columnName,
        data.value,
        data.rowIds ?? null,
      );
    }

    return { ok: true };
  });

// Removes the selected rows from an invoice entirely — unlike
// deleteInvoiceSheet (which only strips the columns one sheet contributed),
// this drops the whole row, data from every sheet/manual column included.
export const deleteInvoiceRows = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator(
    zodInput(z.object({ invoiceId: z.string().uuid(), rowIds: z.array(z.string().uuid()).min(1) })),
  )
  .handler(async ({ data, context }) => {
    const { supabase, userId } = context;
    const companyId = await resolveInvoicesCompany(supabase, userId, true);

    const { data: invoice } = await supabase
      .from("payroll_invoices")
      .select("id")
      .eq("id", data.invoiceId)
      .eq("company_id", companyId)
      .maybeSingle();
    if (!invoice) throw new Error("الفاتورة غير موجودة أو لا تتبع شركتك");

    const CHUNK = 200;
    for (let i = 0; i < data.rowIds.length; i += CHUNK) {
      const { error } = await supabase
        .from("payroll_invoice_rows")
        .delete()
        .eq("invoice_id", data.invoiceId)
        .in("id", data.rowIds.slice(i, i + CHUNK));
      if (error) throw new Error(error.message);
    }
    return { ok: true };
  });

// Re-fills an already-added manual column with one value — for every rider
// in the invoice, or only the selected ones — e.g. changing a flat bonus
// for everyone after the column was created. Uploaded columns are excluded:
// their values belong to the sheet they came from.
export const fillInvoiceManualColumn = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator(
    zodInput(
      z.object({
        invoiceId: z.string().uuid(),
        columnName: z.string().min(1),
        value: z.string().trim().max(200),
        rowIds: z.array(z.string().uuid()).max(20000).nullable().optional(),
      }),
    ),
  )
  .handler(async ({ data, context }) => {
    const { supabase, userId } = context;
    const companyId = await resolveInvoicesCompany(supabase, userId, true);
    const { data: invoice } = await supabase
      .from("payroll_invoices")
      .select("id")
      .eq("id", data.invoiceId)
      .eq("company_id", companyId)
      .maybeSingle();
    if (!invoice) throw new Error("الفاتورة غير موجودة أو لا تتبع شركتك");
    const { data: col } = await supabase
      .from("payroll_invoice_columns")
      .select("is_manual, formula")
      .eq("invoice_id", data.invoiceId)
      .eq("column_name", data.columnName)
      .maybeSingle();
    if (!col) throw new Error("العمود غير موجود في هذه الفاتورة");
    const isFormula = !!parseFormula(col.formula);
    if (!col.is_manual && !isFormula) {
      throw new Error("التعبئة الجماعية متاحة للأعمدة اليدوية والمحسوبة فقط");
    }
    // A calculated column is filled through its per-rider override (a blank
    // value puts those riders back on the formula).
    await fillInvoiceColumn(
      supabase,
      data.invoiceId,
      isFormula ? formulaOverrideKey(data.columnName) : data.columnName,
      data.value,
      data.rowIds ?? null,
    );
    return { ok: true };
  });

// ------------------------------------------------------------
// Month-summary manual columns (payroll_summary_columns/_values)
// ------------------------------------------------------------
// row keys are the summary's own row identity (see getMonthlySummary): the
// rider's uuid, or "u:<raw iqama/ID>" for an unmatched row.
const RowKeys = z.array(z.string().min(1).max(300)).max(20000);

async function upsertSummaryValues(
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  supabase: any,
  companyId: string,
  columnId: string,
  rowKeys: string[],
  value: number | null,
) {
  const CHUNK = 500;
  for (let i = 0; i < rowKeys.length; i += CHUNK) {
    const slice = rowKeys.slice(i, i + CHUNK);
    if (value === null) {
      const { error } = await supabase
        .from("payroll_summary_values")
        .delete()
        .eq("column_id", columnId)
        .in("row_key", slice);
      if (error) throw new Error(error.message);
      continue;
    }
    const now = new Date().toISOString();
    const { error } = await supabase.from("payroll_summary_values").upsert(
      slice.map((k) => ({
        column_id: columnId,
        company_id: companyId,
        row_key: k,
        value,
        updated_at: now,
      })),
      { onConflict: "column_id,row_key" },
    );
    if (error) throw new Error(error.message);
  }
}

async function requireSummaryColumn(
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  supabase: any,
  companyId: string,
  columnId: string,
) {
  const { data: col } = await supabase
    .from("payroll_summary_columns")
    .select("id")
    .eq("id", columnId)
    .eq("company_id", companyId)
    .maybeSingle();
  if (!col) throw new Error("العمود غير موجود أو لا يتبع شركتك");
}

export const addSummaryColumn = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator(
    zodInput(
      z.object({
        month: z.number().int().min(1).max(12),
        year: z.number().int().min(2000).max(2100),
        columnName: z.string().trim().min(1).max(100),
        role: z.enum(["addition", "deduction"]),
        note: z.string().trim().max(500).nullable().optional(),
        value: z.number().finite().nullable().optional(),
        // Who the starting value applies to — every rider in the summary,
        // or only the selected ones. Ignored without a value.
        rowKeys: RowKeys.optional(),
      }),
    ),
  )
  .handler(async ({ data, context }) => {
    const { supabase, userId } = context;
    const companyId = await resolveAccountsCompany(supabase, userId, "salaries", true);
    const { data: created, error } = await supabase
      .from("payroll_summary_columns")
      .insert({
        company_id: companyId,
        month: data.month,
        year: data.year,
        column_name: data.columnName,
        role: data.role,
        note: data.note?.trim() || null,
        created_by: userId,
      })
      .select("id")
      .single();
    if (error || !created) {
      if (error?.code === "23505") {
        throw new Error("يوجد عمود بهذا الاسم بالفعل في ملخص هذا الشهر");
      }
      throw new Error(error?.message ?? "فشلت إضافة العمود");
    }
    if (data.value != null && data.rowKeys && data.rowKeys.length > 0) {
      await upsertSummaryValues(supabase, companyId, created.id, data.rowKeys, data.value);
    }
    return { id: created.id as string };
  });

// One value for many riders at once (the "everyone / selected" fill) or for
// a single rider (one cell edit). null clears the value.
export const setSummaryColumnValues = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator(
    zodInput(
      z.object({
        columnId: z.string().uuid(),
        rowKeys: RowKeys.min(1),
        value: z.number().finite().nullable(),
      }),
    ),
  )
  .handler(async ({ data, context }) => {
    const { supabase, userId } = context;
    const companyId = await resolveAccountsCompany(supabase, userId, "salaries", true);
    await requireSummaryColumn(supabase, companyId, data.columnId);
    await upsertSummaryValues(supabase, companyId, data.columnId, data.rowKeys, data.value);
    return { ok: true };
  });

export const setSummaryColumnRole = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator(
    zodInput(z.object({ columnId: z.string().uuid(), role: z.enum(["addition", "deduction"]) })),
  )
  .handler(async ({ data, context }) => {
    const { supabase, userId } = context;
    const companyId = await resolveAccountsCompany(supabase, userId, "salaries", true);
    const { data: updated, error } = await supabase
      .from("payroll_summary_columns")
      .update({ role: data.role })
      .eq("id", data.columnId)
      .eq("company_id", companyId)
      .select("id");
    if (error) throw new Error(error.message);
    if (!updated || updated.length === 0) throw new Error("العمود غير موجود أو لا يتبع شركتك");
    return { ok: true };
  });

export const deleteSummaryColumn = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator(zodInput(z.object({ columnId: z.string().uuid() })))
  .handler(async ({ data, context }) => {
    const { supabase, userId } = context;
    const companyId = await resolveAccountsCompany(supabase, userId, "salaries", true);
    const { data: deleted, error } = await supabase
      .from("payroll_summary_columns")
      .delete()
      .eq("id", data.columnId)
      .eq("company_id", companyId)
      .select("id");
    if (error) throw new Error(error.message);
    if (!deleted || deleted.length === 0) throw new Error("العمود غير موجود أو لا يتبع شركتك");
    return { ok: true };
  });

// ------------------------------------------------------------
// Calculated columns
// ------------------------------------------------------------
async function requireOwnInvoice(
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  supabase: any,
  companyId: string,
  invoiceId: string,
) {
  const { data: invoice } = await supabase
    .from("payroll_invoices")
    .select("id")
    .eq("id", invoiceId)
    .eq("company_id", companyId)
    .maybeSingle();
  if (!invoice) throw new Error("الفاتورة غير موجودة أو لا تتبع شركتك");
}

// e.g. "سعر الطلب" = "إجمالي الطلبات" ÷ "عدد الطلبات". Operands may only be
// columns that already exist in this invoice (so a formula can build on an
// earlier calculated column, never on a later one) or a fixed number.
export const addInvoiceFormulaColumn = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator(
    zodInput(
      z.object({
        invoiceId: z.string().uuid(),
        columnName: z.string().trim().min(1).max(100),
        role: z.enum(["ignore", "addition", "deduction"]),
        formula: ColumnFormulaSchema,
      }),
    ),
  )
  .handler(async ({ data, context }) => {
    const { supabase, userId } = context;
    const companyId = await resolveInvoicesCompany(supabase, userId, true);
    await requireOwnInvoice(supabase, companyId, data.invoiceId);

    const { data: existingCols, error } = await supabase
      .from("payroll_invoice_columns")
      .select("column_name")
      .eq("invoice_id", data.invoiceId);
    if (error) throw new Error(error.message);
    const names = new Set((existingCols ?? []).map((c) => c.column_name as string));
    if (names.has(data.columnName)) throw new Error("يوجد عمود بهذا الاسم بالفعل في هذه الفاتورة");
    for (const o of [data.formula.a, data.formula.b]) {
      if (o.kind === "column" && !names.has(o.column)) {
        throw new Error(`العمود "${o.column}" غير موجود في هذه الفاتورة`);
      }
    }

    const { error: insertErr } = await supabase.from("payroll_invoice_columns").insert({
      invoice_id: data.invoiceId,
      column_name: data.columnName,
      role: data.role,
      is_manual: false,
      formula: data.formula as unknown as Json,
      display_order: names.size,
    });
    if (insertErr) throw new Error(insertErr.message);
    return { ok: true };
  });

// Removes an admin-made column (manual or calculated). Uploaded columns are
// removed by deleting their sheet instead. A column another calculated
// column still uses can't be removed until that one is.
export const deleteInvoiceColumn = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator(
    zodInput(z.object({ invoiceId: z.string().uuid(), columnName: z.string().min(1) })),
  )
  .handler(async ({ data, context }) => {
    const { supabase, userId } = context;
    const companyId = await resolveInvoicesCompany(supabase, userId, true);
    await requireOwnInvoice(supabase, companyId, data.invoiceId);

    const { data: cols, error } = await supabase
      .from("payroll_invoice_columns")
      .select("column_name, is_manual, formula")
      .eq("invoice_id", data.invoiceId);
    if (error) throw new Error(error.message);
    const target = (cols ?? []).find((c) => c.column_name === data.columnName);
    if (!target) throw new Error("العمود غير موجود في هذه الفاتورة");
    if (!target.is_manual && !target.formula) {
      throw new Error("تُحذف الأعمدة المرفوعة من شيت بحذف الشيت نفسه");
    }
    const dependent = (cols ?? []).find((c) => {
      const f = parseFormula(c.formula);
      return (
        f &&
        c.column_name !== data.columnName &&
        [f.a, f.b].some((o) => o.kind === "column" && o.column === data.columnName)
      );
    });
    if (dependent) {
      throw new Error(
        `هذا العمود مستخدم في العمود المحسوب "${dependent.column_name}" — احذفه أولًا`,
      );
    }

    if (target.is_manual) {
      await fillInvoiceColumn(supabase, data.invoiceId, data.columnName, "", null);
    } else {
      // Its per-rider overrides would otherwise linger and silently apply to
      // a future calculated column given the same name.
      await fillInvoiceColumn(
        supabase,
        data.invoiceId,
        formulaOverrideKey(data.columnName),
        "",
        null,
      );
    }
    const { error: delErr } = await supabase
      .from("payroll_invoice_columns")
      .delete()
      .eq("invoice_id", data.invoiceId)
      .eq("column_name", data.columnName);
    if (delErr) throw new Error(delErr.message);
    return { ok: true };
  });

// Edits an admin-made column: rename it (a manual column's stored values and
// any calculated column that uses it follow the new name), change a
// calculated column's formula, or a manual column's note. Uploaded columns
// keep the name they came with.
export const updateInvoiceColumn = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator(
    zodInput(
      z.object({
        invoiceId: z.string().uuid(),
        columnName: z.string().min(1),
        newName: z.string().trim().min(1).max(100),
        formula: ColumnFormulaSchema.optional(),
        note: z.string().trim().max(500).nullable().optional(),
      }),
    ),
  )
  .handler(async ({ data, context }) => {
    const { supabase, userId } = context;
    const companyId = await resolveInvoicesCompany(supabase, userId, true);
    await requireOwnInvoice(supabase, companyId, data.invoiceId);

    const { data: cols, error } = await supabase
      .from("payroll_invoice_columns")
      .select("column_name, is_manual, formula, display_order")
      .eq("invoice_id", data.invoiceId);
    if (error) throw new Error(error.message);
    const target = (cols ?? []).find((c) => c.column_name === data.columnName);
    if (!target) throw new Error("العمود غير موجود في هذه الفاتورة");
    if (!target.is_manual && !target.formula) {
      throw new Error("لا يمكن تعديل عمود مرفوع من شيت");
    }
    const renamed = data.newName !== data.columnName;
    if (renamed && (cols ?? []).some((c) => c.column_name === data.newName)) {
      throw new Error("يوجد عمود بهذا الاسم بالفعل في هذه الفاتورة");
    }

    const patch: { column_name?: string; formula?: Json; note?: string | null } = {};
    if (renamed) patch.column_name = data.newName;
    if (data.formula) {
      if (!target.formula) throw new Error("هذا ليس عمودًا محسوبًا");
      // Operands must be columns that come BEFORE this one, so two
      // calculated columns can never depend on each other in a loop.
      const earlier = new Set(
        (cols ?? [])
          .filter((c) => c.display_order < target.display_order)
          .map((c) => c.column_name as string),
      );
      for (const o of [data.formula.a, data.formula.b]) {
        if (o.kind === "column" && !earlier.has(o.column)) {
          throw new Error(`العمود "${o.column}" يجب أن يكون قبل هذا العمود`);
        }
      }
      patch.formula = data.formula as unknown as Json;
    }
    if (data.note !== undefined && target.is_manual) patch.note = data.note || null;

    if (Object.keys(patch).length > 0) {
      const { error: upErr } = await supabase
        .from("payroll_invoice_columns")
        .update(patch)
        .eq("invoice_id", data.invoiceId)
        .eq("column_name", data.columnName);
      if (upErr) throw new Error(upErr.message);
    }

    if (renamed) {
      // Calculated columns that reference the old name.
      for (const c of cols ?? []) {
        const f = parseFormula(c.formula);
        if (!f || c.column_name === data.columnName) continue;
        const swap = (o: FormulaOperand): FormulaOperand =>
          o.kind === "column" && o.column === data.columnName
            ? { kind: "column", column: data.newName }
            : o;
        const next = { ...f, a: swap(f.a), b: swap(f.b) };
        if (JSON.stringify(next) === JSON.stringify(f)) continue;
        const { error: fErr } = await supabase
          .from("payroll_invoice_columns")
          .update({ formula: next as unknown as Json })
          .eq("invoice_id", data.invoiceId)
          .eq("column_name", c.column_name);
        if (fErr) throw new Error(fErr.message);
      }
      // A manual column's values are stored under its name in every row; a
      // calculated column's per-rider overrides under its override key.
      const fromKey = target.is_manual ? data.columnName : formulaOverrideKey(data.columnName);
      const toKey = target.is_manual ? data.newName : formulaOverrideKey(data.newName);
      {
        const rows = await fetchAllRows<{
          id: string;
          invoice_id: string;
          company_id: string;
          rider_id: string | null;
          matched_key: string;
          data: Json;
        }>(({ from, to }) =>
          supabase
            .from("payroll_invoice_rows")
            .select("id, invoice_id, company_id, rider_id, matched_key, data")
            .eq("invoice_id", data.invoiceId)
            .order("id", { ascending: true })
            .range(from, to),
        );
        const now = new Date().toISOString();
        const updates = rows
          .filter((r) => fromKey in ((r.data ?? {}) as Record<string, unknown>))
          .map((r) => {
            const next = { ...((r.data ?? {}) as Record<string, unknown>) };
            next[toKey] = next[fromKey];
            delete next[fromKey];
            return { ...r, data: next as Json, updated_at: now };
          });
        for (let i = 0; i < updates.length; i += 300) {
          const { error: rErr } = await supabase
            .from("payroll_invoice_rows")
            .upsert(updates.slice(i, i + 300), { onConflict: "id" });
          if (rErr) throw new Error(rErr.message);
        }
      }
    }
    return { ok: true };
  });

// ------------------------------------------------------------
// Salary notes — one optional note per rider per month, keyed like the
// salary table's rows (rider uuid, or 'u:<raw key>' while unmatched).
// ------------------------------------------------------------
export async function getSalaryNotes(
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  supabase: any,
  companyId: string,
  month: number,
  year: number,
): Promise<Record<string, string>> {
  const { data, error } = await supabase
    .from("payroll_salary_notes")
    .select("row_key, note")
    .eq("company_id", companyId)
    .eq("month", month)
    .eq("year", year);
  // Before the notes migration runs the table doesn't exist — just no notes.
  if (error) return {};
  const out: Record<string, string> = {};
  for (const r of (data ?? []) as { row_key: string; note: string }[]) out[r.row_key] = r.note;
  return out;
}

export const setSalaryNote = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator(
    zodInput(
      z.object({
        month: z.number().int().min(1).max(12),
        year: z.number().int().min(2000).max(2100),
        rowKey: z.string().min(1).max(300),
        note: z.string().trim().max(2000).nullable(),
      }),
    ),
  )
  .handler(async ({ data, context }) => {
    const { supabase, userId } = context;
    const companyId = await resolveAccountsCompany(supabase, userId, "salaries", true);
    if (!data.note) {
      const { error } = await supabase
        .from("payroll_salary_notes")
        .delete()
        .eq("company_id", companyId)
        .eq("month", data.month)
        .eq("year", data.year)
        .eq("row_key", data.rowKey);
      if (error) throw new Error(error.message);
      return { ok: true };
    }
    const { error } = await supabase.from("payroll_salary_notes").upsert(
      {
        company_id: companyId,
        month: data.month,
        year: data.year,
        row_key: data.rowKey,
        note: data.note,
        updated_by: userId,
        updated_at: new Date().toISOString(),
      },
      { onConflict: "company_id,year,month,row_key" },
    );
    if (error) throw new Error(error.message);
    return { ok: true };
  });

// ------------------------------------------------------------
// Month lock: once a month's salaries are final, locking it stops every
// change to that month's money (enforced by database triggers — see the
// payroll_month_locks migration). Read with the caller's own client.
// ------------------------------------------------------------
export type MonthLock = { locked: boolean; lockedAt: string | null; supported: boolean };

export async function getMonthLock(
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  supabase: any,
  companyId: string,
  month: number,
  year: number,
): Promise<MonthLock> {
  const { data, error } = await supabase
    .from("payroll_month_locks")
    .select("locked_at")
    .eq("company_id", companyId)
    .eq("month", month)
    .eq("year", year)
    .maybeSingle();
  // Before the migration runs the table doesn't exist — never locked.
  if (error) return { locked: false, lockedAt: null, supported: false };
  return { locked: !!data, lockedAt: data?.locked_at ?? null, supported: true };
}

export const setMonthLock = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator(
    zodInput(
      z.object({
        month: z.number().int().min(1).max(12),
        year: z.number().int().min(2000).max(2100),
        locked: z.boolean(),
      }),
    ),
  )
  .handler(async ({ data, context }) => {
    const { supabase, userId } = context;
    // Only someone with full access to the Salaries page may lock/unlock.
    const companyId = await resolveAccountsCompany(supabase, userId, "salaries", true);
    if (data.locked) {
      const { error } = await supabase.from("payroll_month_locks").upsert(
        {
          company_id: companyId,
          month: data.month,
          year: data.year,
          locked_by: userId,
          locked_at: new Date().toISOString(),
        },
        { onConflict: "company_id,year,month" },
      );
      if (error) throw new Error(error.message);
    } else {
      const { error } = await supabase
        .from("payroll_month_locks")
        .delete()
        .eq("company_id", companyId)
        .eq("month", data.month)
        .eq("year", data.year);
      if (error) throw new Error(error.message);
    }
    return { ok: true };
  });
