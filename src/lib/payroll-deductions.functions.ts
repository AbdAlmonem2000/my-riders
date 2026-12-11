import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { requireSupabaseAuth } from "@/integrations/supabase/auth-middleware";
import {
  indexRiders,
  matchRider,
  looksLikeIdentifier,
  type RiderIdentity,
} from "@/lib/rider-identity";
import { fetchAllRows } from "@/lib/supabase-paginate";
import { resolveAccountsCompany } from "@/lib/payroll-invoices.functions";

// Company deductions (سلف، مديونيات، بنزين…)
// ------------------------------------------------------------
// A list is a name + each rider's balance, uploaded or typed once — it
// doesn't belong to any month. Two lists always exist ("سلف" = advance and
// "مديونيات سابقة" = debt); the admin can add any number of custom ones.
//
// Per rider and month, an entry is either:
//   - 'deduct'    — taken from that month's salary (lowers what's owed), set
//                   by applying the list to the month on the salary page, or
//                   typed by hand there;
//   - 'carryover' — only on the debt list: that month's salary came out
//                   negative, so the shortfall is added to what's owed.
// What's still owed = balance + every carryover − every deduct, so it
// carries over month to month on its own.

export type DeductionListKind = "advance" | "debt" | "custom";

export const FIXED_LIST_NAMES: Record<"advance" | "debt", string> = {
  advance: "سلف",
  debt: "مديونيات سابقة",
};

const toNum = (v: unknown): number | null => {
  if (v === null || v === undefined || v === "") return null;
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
};

const round2 = (n: number) => Math.round(n * 100) / 100;

export const periodKey = (year: number, month: number) =>
  `${year}-${String(month).padStart(2, "0")}`;

// The automatic amount for a month: `percent` of what's still owed (or all
// of it when no percent is set), never below 0.
export function autoDeduction(remaining: number, percent: number | null): number {
  const base = Math.max(0, remaining);
  return percent === null ? round2(base) : round2((base * percent) / 100);
}

// Same identity key the month's salary table groups riders by.
export const deductionRowKey = (riderId: string | null, matchedKey: string) =>
  riderId ?? `u:${matchedKey}`;

type DbRow = {
  id: string;
  list_id?: string;
  rider_id: string | null;
  matched_key: string;
  balance: number;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  riders?: any;
};
type DbEntry = {
  row_id: string;
  list_id?: string;
  month: number;
  year: number;
  amount: number;
  is_manual: boolean;
  kind: "deduct" | "carryover";
};

// How one entry moves what's owed: a deduct lowers it, a carryover raises it.
const owedEffect = (e: DbEntry) => (e.kind === "carryover" ? 1 : -1) * (toNum(e.amount) ?? 0);

async function fetchRows(
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  supabase: any,
  filter: { listId?: string; companyId?: string },
  withRider: boolean,
): Promise<DbRow[]> {
  const cols = withRider
    ? "id, list_id, rider_id, matched_key, balance, riders(rider_name, iqama_number, id_number, area)"
    : "id, list_id, rider_id, matched_key, balance";
  return fetchAllRows<DbRow>(({ from, to }) => {
    let q = supabase.from("payroll_deduction_rows").select(cols);
    if (filter.listId) q = q.eq("list_id", filter.listId);
    if (filter.companyId) q = q.eq("company_id", filter.companyId);
    return q.order("id", { ascending: true }).range(from, to);
  });
}

async function fetchEntries(
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  supabase: any,
  filter: { listId?: string; companyId?: string },
): Promise<DbEntry[]> {
  return fetchAllRows<DbEntry>(({ from, to }) => {
    let q = supabase
      .from("payroll_deduction_entries")
      .select("row_id, list_id, month, year, amount, is_manual, kind");
    if (filter.listId) q = q.eq("list_id", filter.listId);
    if (filter.companyId) q = q.eq("company_id", filter.companyId);
    return q
      .order("row_id", { ascending: true })
      .order("year", { ascending: true })
      .order("month", { ascending: true })
      .order("kind", { ascending: true })
      .range(from, to);
  });
}

const kindOf = (k: unknown): DeductionListKind => (k === "advance" || k === "debt" ? k : "custom");

// ------------------------------------------------------------
// Reads (client-side, under RLS)
// ------------------------------------------------------------
export interface DeductionListSummary {
  id: string;
  name: string;
  kind: DeductionListKind;
  percent: number | null;
  riderCount: number;
  totalBalance: number;
  totalCarried: number;
  totalDeducted: number;
  remaining: number;
}

type DbList = { id: string; name: string; percent: unknown; kind: unknown };

async function fetchLists(
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  supabase: any,
  companyId: string,
): Promise<DbList[]> {
  const { data, error } = await supabase
    .from("payroll_deduction_lists")
    .select("id, name, percent, kind")
    .eq("company_id", companyId)
    .order("created_at", { ascending: true });
  if (error) throw new Error(error.message);
  return (data ?? []) as DbList[];
}

const KIND_ORDER = { advance: 0, debt: 1, custom: 2 } as const;

function summarizeLists(
  lists: DbList[],
  rows: DbRow[],
  entries: DbEntry[],
): DeductionListSummary[] {
  const out = lists.map((l) => {
    const lr = rows.filter((r) => r.list_id === l.id);
    const le = entries.filter((e) => e.list_id === l.id);
    const totalBalance = lr.reduce((s, r) => s + (toNum(r.balance) ?? 0), 0);
    const totalCarried = le
      .filter((e) => e.kind === "carryover")
      .reduce((s, e) => s + (toNum(e.amount) ?? 0), 0);
    const totalDeducted = le
      .filter((e) => e.kind === "deduct")
      .reduce((s, e) => s + (toNum(e.amount) ?? 0), 0);
    return {
      id: l.id,
      name: l.name,
      kind: kindOf(l.kind),
      percent: toNum(l.percent),
      riderCount: lr.length,
      totalBalance,
      totalCarried,
      totalDeducted,
      remaining: round2(totalBalance + totalCarried - totalDeducted),
    };
  });
  // Built-in lists first (advances, then debts), then custom ones.
  return out.sort((a, b) => KIND_ORDER[a.kind] - KIND_ORDER[b.kind]);
}

export async function listDeductionLists(
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  supabase: any,
  companyId: string,
): Promise<DeductionListSummary[]> {
  const [lists, rows, entries] = await Promise.all([
    fetchLists(supabase, companyId),
    fetchRows(supabase, { companyId }, false),
    fetchEntries(supabase, { companyId }),
  ]);
  return summarizeLists(lists, rows, entries);
}

export interface DeductionRowDetail {
  id: string;
  riderId: string | null;
  riderName: string | null;
  iqamaNumber: string | null;
  idNumber: string | null;
  area: string | null;
  matchedKey: string;
  balance: number;
  carried: number;
  deducted: number;
  remaining: number;
  // Per month "YYYY-MM": amount deducted, and (debt list) amount carried in.
  byMonth: Record<string, number>;
  carriedByMonth: Record<string, number>;
  note: string | null;
}

// Each row's note, read on its own so a database that hasn't run the notes
// migration yet still loads the list (just without notes).
async function fetchRowNotes(
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  supabase: any,
  listId: string,
): Promise<Map<string, string>> {
  const out = new Map<string, string>();
  try {
    const rows = await fetchAllRows<{ id: string; note: string | null }>(({ from, to }) =>
      supabase
        .from("payroll_deduction_rows")
        .select("id, note")
        .eq("list_id", listId)
        .not("note", "is", null)
        .order("id", { ascending: true })
        .range(from, to),
    );
    for (const r of rows) if (r.note) out.set(r.id, r.note);
  } catch {
    // column missing — no notes yet
  }
  return out;
}

export interface DeductionPeriod {
  key: string;
  month: number;
  year: number;
}

export async function getDeductionListDetail(
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  supabase: any,
  listId: string,
): Promise<{
  list: { id: string; name: string; percent: number | null; kind: DeductionListKind };
  // Every month with any deduction or carryover in this list, oldest first.
  months: DeductionPeriod[];
  rows: DeductionRowDetail[];
}> {
  const [{ data: list }, rows, entries, notes] = await Promise.all([
    supabase
      .from("payroll_deduction_lists")
      .select("id, name, percent, kind")
      .eq("id", listId)
      .maybeSingle(),
    fetchRows(supabase, { listId }, true),
    fetchEntries(supabase, { listId }),
    fetchRowNotes(supabase, listId),
  ]);
  if (!list) throw new Error("قائمة الخصم غير موجودة أو لا تتبع شركتك");

  const periods = new Map<string, DeductionPeriod>();
  const deductBy = new Map<string, Record<string, number>>();
  const carryBy = new Map<string, Record<string, number>>();
  for (const e of entries) {
    const key = periodKey(e.year, e.month);
    periods.set(key, { key, month: e.month, year: e.year });
    const target = e.kind === "carryover" ? carryBy : deductBy;
    const m = target.get(e.row_id) ?? {};
    m[key] = (m[key] ?? 0) + (toNum(e.amount) ?? 0);
    target.set(e.row_id, m);
  }
  return {
    list: {
      id: list.id,
      name: list.name,
      percent: toNum(list.percent),
      kind: kindOf(list.kind),
    },
    months: [...periods.values()].sort((a, b) => a.key.localeCompare(b.key)),
    rows: rows.map((r) => {
      const balance = toNum(r.balance) ?? 0;
      const byMonth = deductBy.get(r.id) ?? {};
      const carriedByMonth = carryBy.get(r.id) ?? {};
      const deducted = Object.values(byMonth).reduce((s, n) => s + n, 0);
      const carried = Object.values(carriedByMonth).reduce((s, n) => s + n, 0);
      return {
        id: r.id,
        riderId: r.rider_id,
        riderName: r.riders?.rider_name ?? null,
        iqamaNumber: r.riders?.iqama_number ?? null,
        idNumber: r.riders?.id_number ?? null,
        area: r.riders?.area ?? null,
        matchedKey: r.matched_key,
        balance,
        carried,
        deducted,
        remaining: round2(balance + carried - deducted),
        byMonth,
        carriedByMonth,
        note: notes.get(r.id) ?? null,
      };
    }),
  };
}

export interface MonthDeductionCell {
  rowId: string;
  // null = nothing deducted from this rider this month (yet).
  amount: number | null;
  isManual: boolean;
  balance: number;
  // Still owed BEFORE this month (balance + carryovers − deductions of
  // every other month).
  remainingBefore: number;
}

export interface MonthDeductions {
  // Every list the company has, with whether/how it's applied this month.
  lists: {
    id: string;
    name: string;
    kind: DeductionListKind;
    defaultPercent: number | null;
    applied: boolean;
    percent: number | null;
  }[];
  // Per salary row key → per applied list id.
  cells: Record<string, Record<string, MonthDeductionCell>>;
  // This month's negative salaries already recorded on the debt list, per
  // salary row key.
  carryovers: Record<string, number>;
}

export async function getMonthDeductions(
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  supabase: any,
  companyId: string,
  month: number,
  year: number,
): Promise<MonthDeductions> {
  const [lists, { data: monthRows, error: mErr }, rows, entries] = await Promise.all([
    fetchLists(supabase, companyId),
    supabase
      .from("payroll_deduction_months")
      .select("list_id, percent")
      .eq("company_id", companyId)
      .eq("month", month)
      .eq("year", year),
    fetchRows(supabase, { companyId }, false),
    fetchEntries(supabase, { companyId }),
  ]);
  if (mErr) throw new Error(mErr.message);
  const appliedPercent = new Map<string, number | null>(
    (monthRows ?? []).map((m: { list_id: string; percent: unknown }) => [
      m.list_id,
      toNum(m.percent),
    ]),
  );

  const rowById = new Map(rows.map((r) => [r.id, r]));
  const otherMonths = new Map<string, number>(); // row → owed effect
  const thisMonth = new Map<string, DbEntry>(); // row → this month's deduct
  const carryovers: Record<string, number> = {};
  for (const e of entries) {
    if (e.month === month && e.year === year) {
      if (e.kind === "deduct") thisMonth.set(e.row_id, e);
      else {
        const r = rowById.get(e.row_id);
        if (r) {
          const key = deductionRowKey(r.rider_id, r.matched_key);
          carryovers[key] = (carryovers[key] ?? 0) + (toNum(e.amount) ?? 0);
        }
      }
    } else {
      otherMonths.set(e.row_id, (otherMonths.get(e.row_id) ?? 0) + owedEffect(e));
    }
  }

  const cells: MonthDeductions["cells"] = {};
  for (const r of rows) {
    if (!r.list_id || !appliedPercent.has(r.list_id)) continue;
    const key = deductionRowKey(r.rider_id, r.matched_key);
    const balance = toNum(r.balance) ?? 0;
    const entry = thisMonth.get(r.id);
    (cells[key] ??= {})[r.list_id] = {
      rowId: r.id,
      amount: entry ? (toNum(entry.amount) ?? 0) : null,
      isManual: entry?.is_manual ?? false,
      balance,
      remainingBefore: round2(balance + (otherMonths.get(r.id) ?? 0)),
    };
  }

  return {
    lists: lists
      .map((l) => ({
        id: l.id,
        name: l.name,
        kind: kindOf(l.kind),
        defaultPercent: toNum(l.percent),
        applied: appliedPercent.has(l.id),
        percent: appliedPercent.get(l.id) ?? null,
      }))
      .sort((a, b) => KIND_ORDER[a.kind] - KIND_ORDER[b.kind]),
    cells,
    carryovers,
  };
}

export interface DeductionsReportRow {
  key: string;
  riderId: string | null;
  riderName: string | null;
  iqamaNumber: string | null;
  idNumber: string | null;
  area: string | null;
  matchedKey: string;
  perList: Record<
    string,
    {
      balance: number;
      carried: number;
      deducted: number;
      remaining: number;
      byMonth: Record<string, { deducted: number; carried: number }>;
    }
  >;
  totalDeducted: number;
  totalRemaining: number;
}

// Every rider who has (or had) anything in any deduction list: per list,
// the balance, what was carried in, deducted, and is still owed — and the
// same month by month.
export async function getDeductionsReport(
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  supabase: any,
  companyId: string,
): Promise<{
  lists: { id: string; name: string; kind: DeductionListKind }[];
  months: DeductionPeriod[];
  rows: DeductionsReportRow[];
}> {
  const [rawLists, rows, entries] = await Promise.all([
    fetchLists(supabase, companyId),
    fetchRows(supabase, { companyId }, true),
    fetchEntries(supabase, { companyId }),
  ]);
  const lists = summarizeLists(rawLists, rows, entries);
  const entriesByRow = new Map<string, DbEntry[]>();
  const periods = new Map<string, DeductionPeriod>();
  for (const e of entries) {
    const arr = entriesByRow.get(e.row_id) ?? [];
    arr.push(e);
    entriesByRow.set(e.row_id, arr);
    const key = periodKey(e.year, e.month);
    periods.set(key, { key, month: e.month, year: e.year });
  }

  const byKey = new Map<string, DeductionsReportRow>();
  for (const r of rows) {
    if (!r.list_id) continue;
    const key = deductionRowKey(r.rider_id, r.matched_key);
    let out = byKey.get(key);
    if (!out) {
      out = {
        key,
        riderId: r.rider_id,
        riderName: r.riders?.rider_name ?? null,
        iqamaNumber: r.riders?.iqama_number ?? null,
        idNumber: r.riders?.id_number ?? null,
        area: r.riders?.area ?? null,
        matchedKey: r.matched_key,
        perList: {},
        totalDeducted: 0,
        totalRemaining: 0,
      };
      byKey.set(key, out);
    }
    const balance = toNum(r.balance) ?? 0;
    const byMonth: Record<string, { deducted: number; carried: number }> = {};
    let carried = 0;
    let deducted = 0;
    for (const e of entriesByRow.get(r.id) ?? []) {
      const pk = periodKey(e.year, e.month);
      const slot = (byMonth[pk] ??= { deducted: 0, carried: 0 });
      const n = toNum(e.amount) ?? 0;
      if (e.kind === "carryover") {
        slot.carried += n;
        carried += n;
      } else {
        slot.deducted += n;
        deducted += n;
      }
    }
    const remaining = round2(balance + carried - deducted);
    out.perList[r.list_id] = { balance, carried, deducted, remaining, byMonth };
    out.totalDeducted = round2(out.totalDeducted + deducted);
    out.totalRemaining = round2(out.totalRemaining + remaining);
  }
  return {
    lists: lists.map((l) => ({ id: l.id, name: l.name, kind: l.kind })),
    months: [...periods.values()].sort((a, b) => a.key.localeCompare(b.key)),
    rows: [...byKey.values()],
  };
}

// ------------------------------------------------------------
// Mutations
// ------------------------------------------------------------
const PercentSchema = z.number().min(0).max(100).nullable();
const PeriodSchema = {
  month: z.number().int().min(1).max(12),
  year: z.number().int().min(2000).max(2100),
};

async function requireOwnList(
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  supabase: any,
  companyId: string,
  listId: string,
): Promise<{ id: string; kind: DeductionListKind }> {
  const { data: list } = await supabase
    .from("payroll_deduction_lists")
    .select("id, kind")
    .eq("id", listId)
    .eq("company_id", companyId)
    .maybeSingle();
  if (!list) throw new Error("قائمة الخصم غير موجودة أو لا تتبع شركتك");
  return { id: list.id, kind: kindOf(list.kind) };
}

async function ensureFixedLists(
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  supabase: any,
  companyId: string,
  userId: string,
): Promise<Record<"advance" | "debt", string>> {
  const { data: existing, error } = await supabase
    .from("payroll_deduction_lists")
    .select("id, kind")
    .eq("company_id", companyId)
    .in("kind", ["advance", "debt"]);
  if (error) throw new Error(error.message);
  const ids: Partial<Record<"advance" | "debt", string>> = {};
  for (const l of existing ?? []) ids[l.kind as "advance" | "debt"] = l.id;
  for (const kind of ["advance", "debt"] as const) {
    if (ids[kind]) continue;
    const { data: created, error: insErr } = await supabase
      .from("payroll_deduction_lists")
      .insert({
        company_id: companyId,
        name: FIXED_LIST_NAMES[kind],
        kind,
        created_by: userId,
      })
      .select("id")
      .single();
    if (insErr || !created) {
      // A concurrent request created it first — read it back.
      const { data: again } = await supabase
        .from("payroll_deduction_lists")
        .select("id")
        .eq("company_id", companyId)
        .eq("kind", kind)
        .maybeSingle();
      if (!again) throw new Error(insErr?.message ?? "فشل إنشاء قائمة الخصم");
      ids[kind] = again.id;
    } else {
      ids[kind] = created.id;
    }
  }
  return ids as Record<"advance" | "debt", string>;
}

export const ensureFixedDeductionLists = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .handler(async ({ context }) => {
    const { supabase, userId } = context;
    const companyId = await resolveAccountsCompany(supabase, userId, "deductions", true);
    await ensureFixedLists(supabase, companyId, userId);
    return { ok: true };
  });

export const createDeductionList = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d: unknown) =>
    z.object({ name: z.string().trim().min(1).max(200), percent: PercentSchema }).parse(d),
  )
  .handler(async ({ data, context }) => {
    const { supabase, userId } = context;
    const companyId = await resolveAccountsCompany(supabase, userId, "deductions", true);
    const { data: created, error } = await supabase
      .from("payroll_deduction_lists")
      .insert({
        company_id: companyId,
        name: data.name,
        percent: data.percent,
        kind: "custom",
        created_by: userId,
      })
      .select("id")
      .single();
    if (error || !created) throw new Error(error?.message ?? "فشل إنشاء الخصم");
    return { id: created.id as string };
  });

export const updateDeductionList = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d: unknown) =>
    z
      .object({
        listId: z.string().uuid(),
        name: z.string().trim().min(1).max(200),
        percent: PercentSchema,
      })
      .parse(d),
  )
  .handler(async ({ data, context }) => {
    const { supabase, userId } = context;
    const companyId = await resolveAccountsCompany(supabase, userId, "deductions", true);
    const { data: updated, error } = await supabase
      .from("payroll_deduction_lists")
      .update({ name: data.name, percent: data.percent })
      .eq("id", data.listId)
      .eq("company_id", companyId)
      .select("id");
    if (error) throw new Error(error.message);
    if (!updated || updated.length === 0) throw new Error("قائمة الخصم غير موجودة");
    return { ok: true };
  });

export const deleteDeductionList = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d: unknown) => z.object({ listId: z.string().uuid() }).parse(d))
  .handler(async ({ data, context }) => {
    const { supabase, userId } = context;
    const companyId = await resolveAccountsCompany(supabase, userId, "deductions", true);
    const list = await requireOwnList(supabase, companyId, data.listId);
    if (list.kind !== "custom") throw new Error("السلف والمديونيات خصومات ثابتة ومينفعش تتحذف");
    const { error } = await supabase
      .from("payroll_deduction_lists")
      .delete()
      .eq("id", data.listId)
      .eq("company_id", companyId);
    if (error) throw new Error(error.message);
    return { ok: true };
  });

// A sheet of balances (rider Iqama/ID + amount). "replace" sets each listed
// rider's balance to the sheet's number; "add" adds it on top (e.g. this
// month's new advances). Amounts deducted/carried in past months are kept.
export const uploadDeductionSheet = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d: unknown) =>
    z
      .object({
        listId: z.string().uuid(),
        mode: z.enum(["replace", "add"]),
        rows: z
          .array(
            z.object({
              iqama: z.string().trim().max(100).nullable(),
              id: z.string().trim().max(100).nullable(),
              balance: z.number().finite(),
            }),
          )
          .min(1)
          .max(20000),
      })
      .parse(d),
  )
  .handler(async ({ data, context }) => {
    const { supabase, userId } = context;
    const companyId = await resolveAccountsCompany(supabase, userId, "deductions", true);
    await requireOwnList(supabase, companyId, data.listId);

    const riderRows = await fetchAllRows<RiderIdentity>(({ from, to }) =>
      supabase
        .from("riders")
        .select("id, iqama_number, id_number, rider_name")
        .eq("company_id", companyId)
        .is("deleted_at", null)
        .order("id", { ascending: true })
        .range(from, to),
    );
    const index = indexRiders(riderRows);

    // The same rider twice in one sheet → amounts add up.
    const byKey = new Map<
      string,
      { riderId: string | null; matchedKey: string; balance: number }
    >();
    for (const row of data.rows) {
      const iqama = row.iqama && looksLikeIdentifier(row.iqama) ? row.iqama : null;
      const id = row.id && looksLikeIdentifier(row.id) ? row.id : null;
      if (!iqama && !id) continue;
      const match = matchRider(index, iqama, id);
      const matchedKey = iqama ?? (id as string);
      const key = match ? `r:${match.id}` : `u:${matchedKey}`;
      const prev = byKey.get(key);
      if (prev) prev.balance += row.balance;
      else byKey.set(key, { riderId: match?.id ?? null, matchedKey, balance: row.balance });
    }
    const resolved = [...byKey.values()];
    if (resolved.length === 0) throw new Error("لم يتم العثور على أي صفوف صالحة في الملف");

    const existing = await fetchRows(supabase, { listId: data.listId }, false);
    const existingByRider = new Map<string, DbRow>();
    const existingByKey = new Map<string, DbRow>();
    for (const r of existing) {
      if (r.rider_id) existingByRider.set(r.rider_id, r);
      else existingByKey.set(r.matched_key, r);
    }

    const now = new Date().toISOString();
    const updates: Record<string, unknown>[] = [];
    const inserts: Record<string, unknown>[] = [];
    for (const r of resolved) {
      const prev =
        (r.riderId ? existingByRider.get(r.riderId) : undefined) ?? existingByKey.get(r.matchedKey);
      const base = {
        list_id: data.listId,
        company_id: companyId,
        rider_id: r.riderId,
        matched_key: r.matchedKey,
      };
      if (prev) {
        const balance = data.mode === "add" ? (toNum(prev.balance) ?? 0) + r.balance : r.balance;
        updates.push({ ...base, id: prev.id, balance, updated_at: now });
      } else {
        inserts.push({ ...base, balance: r.balance });
      }
    }
    for (let i = 0; i < updates.length; i += 300) {
      const { error } = await supabase
        .from("payroll_deduction_rows")
        .upsert(updates.slice(i, i + 300) as never, { onConflict: "id" });
      if (error) throw new Error(error.message);
    }
    for (let i = 0; i < inserts.length; i += 300) {
      const { error } = await supabase
        .from("payroll_deduction_rows")
        .insert(inserts.slice(i, i + 300) as never);
      if (error) throw new Error(error.message);
    }
    const matched = resolved.filter((r) => r.riderId).length;
    return { matched, unmatched: resolved.length - matched };
  });

// Records a new advance/debt for one rider picked from the system — added on
// top of whatever they already owe in this list (a new row if none yet).
export const addDeductionForRider = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d: unknown) =>
    z
      .object({
        listId: z.string().uuid(),
        riderId: z.string().uuid(),
        amount: z.number().finite(),
        note: z.string().trim().max(2000).nullable().optional(),
      })
      .parse(d),
  )
  .handler(async ({ data, context }) => {
    const { supabase, userId } = context;
    const companyId = await resolveAccountsCompany(supabase, userId, "deductions", true);
    await requireOwnList(supabase, companyId, data.listId);
    const { data: rider } = await supabase
      .from("riders")
      .select("id, iqama_number, id_number")
      .eq("id", data.riderId)
      .eq("company_id", companyId)
      .is("deleted_at", null)
      .maybeSingle();
    if (!rider) throw new Error("المندوب غير موجود أو لا يتبع شركتك");

    const { data: existing } = await supabase
      .from("payroll_deduction_rows")
      .select("id, balance")
      .eq("list_id", data.listId)
      .eq("rider_id", data.riderId)
      .maybeSingle();
    // The note is only sent when one was typed, so adding without a note
    // never touches (or needs) the note column.
    const noteField = data.note ? { note: data.note } : {};
    if (existing) {
      const { error } = await supabase
        .from("payroll_deduction_rows")
        .update({
          balance: (toNum(existing.balance) ?? 0) + data.amount,
          updated_at: new Date().toISOString(),
          ...noteField,
        })
        .eq("id", existing.id);
      if (error) throw new Error(error.message);
      return { ok: true };
    }
    const { error } = await supabase.from("payroll_deduction_rows").insert({
      list_id: data.listId,
      company_id: companyId,
      rider_id: data.riderId,
      matched_key: rider.iqama_number ?? rider.id_number ?? rider.id,
      balance: data.amount,
      ...noteField,
    });
    if (error) throw new Error(error.message);
    return { ok: true };
  });

export const updateDeductionBalance = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d: unknown) =>
    z.object({ rowId: z.string().uuid(), balance: z.number().finite() }).parse(d),
  )
  .handler(async ({ data, context }) => {
    const { supabase, userId } = context;
    const companyId = await resolveAccountsCompany(supabase, userId, "deductions", true);
    const { data: updated, error } = await supabase
      .from("payroll_deduction_rows")
      .update({ balance: data.balance, updated_at: new Date().toISOString() })
      .eq("id", data.rowId)
      .eq("company_id", companyId)
      .select("id");
    if (error) throw new Error(error.message);
    if (!updated || updated.length === 0) throw new Error("الصف غير موجود أو لا يتبع شركتك");
    return { ok: true };
  });

export const setDeductionRowNote = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d: unknown) =>
    z.object({ rowId: z.string().uuid(), note: z.string().trim().max(2000).nullable() }).parse(d),
  )
  .handler(async ({ data, context }) => {
    const { supabase, userId } = context;
    const companyId = await resolveAccountsCompany(supabase, userId, "deductions", true);
    const { data: updated, error } = await supabase
      .from("payroll_deduction_rows")
      .update({ note: data.note || null })
      .eq("id", data.rowId)
      .eq("company_id", companyId)
      .select("id");
    if (error) throw new Error(error.message);
    if (!updated || updated.length === 0) throw new Error("الصف غير موجود أو لا يتبع شركتك");
    return { ok: true };
  });

// Removes riders from a list entirely — their balance and every month's
// amount in it.
export const deleteDeductionRows = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d: unknown) =>
    z.object({ listId: z.string().uuid(), rowIds: z.array(z.string().uuid()).min(1) }).parse(d),
  )
  .handler(async ({ data, context }) => {
    const { supabase, userId } = context;
    const companyId = await resolveAccountsCompany(supabase, userId, "deductions", true);
    for (let i = 0; i < data.rowIds.length; i += 200) {
      const { error } = await supabase
        .from("payroll_deduction_rows")
        .delete()
        .eq("list_id", data.listId)
        .eq("company_id", companyId)
        .in("id", data.rowIds.slice(i, i + 200));
      if (error) throw new Error(error.message);
    }
    return { ok: true };
  });

// Applies (or re-applies) a list to one month: for every rider in that
// month's salary table, deduct `percent` of what they still owe (or all of
// it). An amount typed by hand for this month is never overwritten.
export const applyDeductionToMonth = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d: unknown) =>
    z
      .object({
        listId: z.string().uuid(),
        ...PeriodSchema,
        percent: PercentSchema,
        rowKeys: z.array(z.string().min(1).max(300)).max(20000),
      })
      .parse(d),
  )
  .handler(async ({ data, context }) => {
    const { supabase, userId } = context;
    const companyId = await resolveAccountsCompany(supabase, userId, "salaries", true);
    await requireOwnList(supabase, companyId, data.listId);

    const { error: setErr } = await supabase.from("payroll_deduction_months").upsert(
      {
        list_id: data.listId,
        company_id: companyId,
        month: data.month,
        year: data.year,
        percent: data.percent,
      },
      { onConflict: "list_id,year,month" },
    );
    if (setErr) throw new Error(setErr.message);

    const inMonth = new Set(data.rowKeys);
    const rows = await fetchRows(supabase, { listId: data.listId }, false);
    const entries = await fetchEntries(supabase, { listId: data.listId });
    const otherMonths = new Map<string, number>();
    const thisMonth = new Map<string, DbEntry>();
    for (const e of entries) {
      if (e.month === data.month && e.year === data.year) {
        if (e.kind === "deduct") thisMonth.set(e.row_id, e);
      } else {
        otherMonths.set(e.row_id, (otherMonths.get(e.row_id) ?? 0) + owedEffect(e));
      }
    }

    const now = new Date().toISOString();
    const upserts: Record<string, unknown>[] = [];
    const removeIds: string[] = [];
    for (const r of rows) {
      const existing = thisMonth.get(r.id);
      if (existing?.is_manual) continue;
      if (!inMonth.has(deductionRowKey(r.rider_id, r.matched_key))) {
        if (existing) removeIds.push(r.id);
        continue;
      }
      const remaining = (toNum(r.balance) ?? 0) + (otherMonths.get(r.id) ?? 0);
      const amount = autoDeduction(remaining, data.percent);
      if (amount > 0) {
        upserts.push({
          row_id: r.id,
          list_id: data.listId,
          company_id: companyId,
          month: data.month,
          year: data.year,
          kind: "deduct",
          amount,
          is_manual: false,
          updated_at: now,
        });
      } else if (existing) {
        removeIds.push(r.id);
      }
    }
    for (let i = 0; i < upserts.length; i += 300) {
      const { error } = await supabase
        .from("payroll_deduction_entries")
        .upsert(upserts.slice(i, i + 300) as never, { onConflict: "row_id,year,month,kind" });
      if (error) throw new Error(error.message);
    }
    for (let i = 0; i < removeIds.length; i += 200) {
      const { error } = await supabase
        .from("payroll_deduction_entries")
        .delete()
        .eq("month", data.month)
        .eq("year", data.year)
        .eq("kind", "deduct")
        .in("row_id", removeIds.slice(i, i + 200));
      if (error) throw new Error(error.message);
    }
    return { ok: true };
  });

// Stops deducting this list in this month — every amount taken that month
// (automatic or typed) is removed, so it's owed again.
export const removeDeductionFromMonth = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d: unknown) => z.object({ listId: z.string().uuid(), ...PeriodSchema }).parse(d))
  .handler(async ({ data, context }) => {
    const { supabase, userId } = context;
    const companyId = await resolveAccountsCompany(supabase, userId, "salaries", true);
    await requireOwnList(supabase, companyId, data.listId);
    const { error: eErr } = await supabase
      .from("payroll_deduction_entries")
      .delete()
      .eq("list_id", data.listId)
      .eq("month", data.month)
      .eq("year", data.year)
      .eq("kind", "deduct");
    if (eErr) throw new Error(eErr.message);
    const { error } = await supabase
      .from("payroll_deduction_months")
      .delete()
      .eq("list_id", data.listId)
      .eq("month", data.month)
      .eq("year", data.year);
    if (error) throw new Error(error.message);
    return { ok: true };
  });

// One rider's amount for one month, typed by hand (the same stored value
// the deduction's own page shows). null goes back to the month's automatic
// percent.
export const setDeductionEntry = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d: unknown) =>
    z
      .object({
        rowId: z.string().uuid(),
        ...PeriodSchema,
        amount: z.number().finite().nullable(),
      })
      .parse(d),
  )
  .handler(async ({ data, context }) => {
    const { supabase, userId } = context;
    const companyId = await resolveAccountsCompany(supabase, userId, "salaries", true);
    const { data: row } = await supabase
      .from("payroll_deduction_rows")
      .select("id, list_id, balance")
      .eq("id", data.rowId)
      .eq("company_id", companyId)
      .maybeSingle();
    if (!row) throw new Error("الصف غير موجود أو لا يتبع شركتك");

    let amount = data.amount;
    let isManual = true;
    if (amount === null) {
      isManual = false;
      const { data: setting } = await supabase
        .from("payroll_deduction_months")
        .select("percent")
        .eq("list_id", row.list_id)
        .eq("month", data.month)
        .eq("year", data.year)
        .maybeSingle();
      if (setting) {
        const { data: others, error: oErr } = await supabase
          .from("payroll_deduction_entries")
          .select("row_id, amount, month, year, kind, is_manual")
          .eq("row_id", row.id);
        if (oErr) throw new Error(oErr.message);
        const effectElsewhere = ((others ?? []) as DbEntry[])
          .filter((e) => !(e.month === data.month && e.year === data.year))
          .reduce((s, e) => s + owedEffect(e), 0);
        amount = autoDeduction((toNum(row.balance) ?? 0) + effectElsewhere, toNum(setting.percent));
      }
    }

    if (amount === null || (!isManual && amount <= 0)) {
      const { error } = await supabase
        .from("payroll_deduction_entries")
        .delete()
        .eq("row_id", row.id)
        .eq("month", data.month)
        .eq("year", data.year)
        .eq("kind", "deduct");
      if (error) throw new Error(error.message);
      return { ok: true };
    }
    const { error } = await supabase.from("payroll_deduction_entries").upsert(
      {
        row_id: row.id,
        list_id: row.list_id,
        company_id: companyId,
        month: data.month,
        year: data.year,
        kind: "deduct",
        amount,
        is_manual: isManual,
        updated_at: new Date().toISOString(),
      },
      { onConflict: "row_id,year,month,kind" },
    );
    if (error) throw new Error(error.message);
    return { ok: true };
  });

// Keeps the debt list in step with one month's negative salaries: every
// rider whose net came out below zero gets the shortfall recorded as a
// carryover on "مديونيات سابقة" for that month (so it's deducted in a later
// month), and a carryover for a rider who's no longer negative is removed.
// Called by the salary page whenever what it shows differs from what's
// recorded — safe to repeat.
export const syncSalaryCarryover = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d: unknown) =>
    z
      .object({
        ...PeriodSchema,
        items: z
          .array(
            z.object({
              riderId: z.string().uuid().nullable(),
              matchedKey: z.string().min(1).max(300),
              amount: z.number().finite().positive(),
            }),
          )
          .max(20000),
      })
      .parse(d),
  )
  .handler(async ({ data, context }) => {
    const { supabase, userId } = context;
    const companyId = await resolveAccountsCompany(supabase, userId, "salaries", true);
    // Authorized above for salaries; the debt list/rows it touches belong to
    // the Deductions page's permission, so the write goes through the
    // service client, scoped to this company explicitly.
    const { supabaseAdmin: db } = await import("@/integrations/supabase/client.server");
    const { debt: debtListId } = await ensureFixedLists(db, companyId, userId);

    const rows = await fetchRows(db, { listId: debtListId }, false);
    const byRider = new Map<string, string>();
    const byKey = new Map<string, string>();
    for (const r of rows) {
      if (r.rider_id) byRider.set(r.rider_id, r.id);
      else byKey.set(r.matched_key, r.id);
    }

    const keepRowIds = new Set<string>();
    const now = new Date().toISOString();
    const upserts: Record<string, unknown>[] = [];
    for (const item of data.items) {
      let rowId =
        (item.riderId ? byRider.get(item.riderId) : undefined) ?? byKey.get(item.matchedKey);
      if (!rowId) {
        const { data: created, error } = await db
          .from("payroll_deduction_rows")
          .insert({
            list_id: debtListId,
            company_id: companyId,
            rider_id: item.riderId,
            matched_key: item.matchedKey,
            balance: 0,
          })
          .select("id")
          .single();
        if (error || !created) throw new Error(error?.message ?? "فشل تسجيل المديونية");
        rowId = created.id as string;
      }
      keepRowIds.add(rowId);
      upserts.push({
        row_id: rowId,
        list_id: debtListId,
        company_id: companyId,
        month: data.month,
        year: data.year,
        kind: "carryover",
        amount: round2(item.amount),
        is_manual: false,
        updated_at: now,
      });
    }
    for (let i = 0; i < upserts.length; i += 300) {
      const { error } = await db
        .from("payroll_deduction_entries")
        .upsert(upserts.slice(i, i + 300) as never, { onConflict: "row_id,year,month,kind" });
      if (error) throw new Error(error.message);
    }

    const { data: stale, error: staleErr } = await db
      .from("payroll_deduction_entries")
      .select("row_id")
      .eq("list_id", debtListId)
      .eq("month", data.month)
      .eq("year", data.year)
      .eq("kind", "carryover");
    if (staleErr) throw new Error(staleErr.message);
    const removeIds = (stale ?? [])
      .map((e: { row_id: string }) => e.row_id)
      .filter((id: string) => !keepRowIds.has(id));
    for (let i = 0; i < removeIds.length; i += 200) {
      const { error } = await db
        .from("payroll_deduction_entries")
        .delete()
        .eq("list_id", debtListId)
        .eq("month", data.month)
        .eq("year", data.year)
        .eq("kind", "carryover")
        .in("row_id", removeIds.slice(i, i + 200));
      if (error) throw new Error(error.message);
    }
    return { ok: true };
  });
