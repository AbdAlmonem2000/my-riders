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
import { fetchAllRows } from "@/lib/supabase-paginate";

const RowSchema = z.record(z.string(), z.unknown());

// A plain number: an integer or decimal, optionally with thousands commas.
// A percentage ("95.00%") or anything with letters is deliberately NOT
// treated as summable — adding two percentages/rates is meaningless.
export function numericCell(v: unknown): number | null {
  if (typeof v === "number") return Number.isFinite(v) ? v : null;
  if (typeof v !== "string") return null;
  const s = v.trim();
  if (!s || s.includes("%")) return null;
  const cleaned = s.replace(/,/g, "");
  if (!/^-?\d*\.?\d+$/.test(cleaned)) return null;
  const n = Number(cleaned);
  return Number.isFinite(n) ? n : null;
}

export function formatSum(sum: number): string {
  return Number.isInteger(sum) ? String(sum) : String(Number(sum.toFixed(4)));
}

// Lay one upload's row on top of what's already stored for that rider in a
// month (the "merge another sheet" flow — a distances sheet + a ratings
// sheet, etc.). Any non-blank incoming cell wins; blank incoming cells keep
// the stored value, so re-uploading a partial sheet never wipes data.
export function overlayReportRows(
  stored: Record<string, unknown>,
  incoming: Record<string, unknown>,
): Record<string, unknown> {
  const out: Record<string, unknown> = { ...stored };
  for (const [k, v] of Object.entries(incoming)) {
    if (v !== undefined && v !== null && v !== "") out[k] = v;
  }
  return out;
}

export function unionColumns(a: unknown, b: string[]): string[] {
  const base = Array.isArray(a) ? (a as unknown[]).map(String) : [];
  const seen = new Set(base);
  const merged = [...base];
  for (const c of b) {
    if (!seen.has(c)) {
      seen.add(c);
      merged.push(c);
    }
  }
  return merged;
}

// Merge a rider's repeated rows within one report: numeric columns are
// added, blank cells are filled from whichever row has a value, everything
// else keeps the first row's value.
export function mergeReportRows(
  a: Record<string, unknown>,
  b: Record<string, unknown>,
  headers: string[],
): Record<string, unknown> {
  const out: Record<string, unknown> = { ...a };
  const keys = headers.length > 0 ? headers : [...new Set([...Object.keys(a), ...Object.keys(b)])];
  for (const k of keys) {
    const av = a[k];
    const bv = b[k];
    const an = numericCell(av);
    const bn = numericCell(bv);
    if (an !== null && bn !== null) {
      out[k] = formatSum(an + bn);
    } else if (
      (av === undefined || av === null || av === "") &&
      bv !== undefined &&
      bv !== null &&
      bv !== ""
    ) {
      out[k] = bv;
    }
  }
  return out;
}

const UploadInput = z
  .object({
    month: z.number().int().min(1).max(12),
    year: z.number().int().min(2000).max(2100),
    // null means a whole-month report (the monthly reports page) — no
    // specific day, same as every report before the daily feature existed.
    day: z.number().int().min(1).max(31).nullable(),
    fileName: z.string().min(1),
    storagePath: z.string().nullable(),
    headers: z.array(z.string()),
    iqamaColumn: z.string().nullable(),
    idColumn: z.string().nullable(),
    nameColumn: z.string().nullable(),
    rows: z.array(RowSchema),
    // "new"     -> fail if a report already exists for this day/month
    // "replace" -> drop the existing one and start fresh
    // "merge"   -> keep it, add this sheet's columns onto each rider's row
    mode: z.enum(["new", "replace", "merge"]).optional(),
    note: z.string().trim().max(2000).nullable().optional(),
  })
  .refine((d) => d.iqamaColumn || d.idColumn, {
    message: "يجب وجود عمود رقم الإقامة أو الـ ID على الأقل",
  })
  .refine(
    (d) => {
      if (d.day === null) return true;
      const date = new Date(Date.UTC(d.year, d.month - 1, d.day));
      return (
        date.getUTCFullYear() === d.year &&
        date.getUTCMonth() === d.month - 1 &&
        date.getUTCDate() === d.day
      );
    },
    { message: "التاريخ غير صحيح" },
  );

async function getCallerCompany(
  supabase: ReturnType<typeof getSupabaseFromContext>,
  userId: string,
) {
  const [{ data: isSuper }, { data: companyId }] = await Promise.all([
    supabase.rpc("is_super_admin", { _user_id: userId }),
    supabase.rpc("get_user_company", { _user_id: userId }),
  ]);
  return { isSuperAdmin: !!isSuper, companyId: (companyId as string | null) ?? null };
}

// Resolves the caller's company for the Reports feature specifically.
// Unlike getCallerCompany/resolveActiveCompany (admin-only), this also
// accepts a staff account (role 'user') whose reports_access is 'full' —
// reports are never area-scoped (one sheet covers every area at once), so
// unlike documents/riders/letters there's no allowed_areas check here.
export async function resolveReportsCompany(
  supabase: ReturnType<typeof getSupabaseFromContext>,
  userId: string,
): Promise<string> {
  const { data: companyId } = await supabase.rpc("get_member_company", { _user_id: userId });
  if (!companyId) {
    throw new Error("هذا الحساب غير مرتبط بشركة، لا يمكن رفع تقارير");
  }
  const { data: isActive } = await supabase.rpc("is_company_active", {
    _company_id: companyId,
  });
  if (!isActive) {
    throw new Error("هذا الحساب موقوف مؤقتًا من قبل الإدارة، تواصل معهم لإعادة التفعيل");
  }
  // Checked explicitly (not just left to RLS) because uploadReport writes
  // riders through the service client, which bypasses the plan's policies.
  const { data: planAccess } = await supabase.rpc("get_company_plan_reports_access", {
    _company_id: companyId,
  });
  if (planAccess !== "full") {
    throw new Error("غير مصرح: باقة الشركة لا تتيح رفع التقارير وإدارتها");
  }
  const { data: role } = await supabase.rpc("get_member_role", { _user_id: userId });
  if (role === "user") {
    const { data: access } = await supabase.rpc("get_member_reports_access", {
      _user_id: userId,
    });
    if (access !== "full") {
      throw new Error("غير مصرح: صلاحيتك على التقارير للعرض فقط");
    }
  }
  return companyId as string;
}

// Helper for typing without exporting supabase
function getSupabaseFromContext(ctx: {
  supabase: unknown;
}): // eslint-disable-next-line @typescript-eslint/no-explicit-any
any {
  return ctx.supabase;
}

export const uploadReport = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator(zodInput(UploadInput))
  .handler(async ({ data, context }) => {
    const { supabase, userId } = context;
    const companyId = await resolveReportsCompany(supabase, userId);
    // Uploading a report also creates/backfills the company's riders, which a
    // plan or staff account without the Riders page couldn't do under RLS.
    // resolveReportsCompany has already authorized the caller for this
    // company, so every riders query below is scoped to it explicitly.
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");

    // Check for an existing report for this exact day (or, for a monthly
    // report, this exact month) within this company. .eq() with a literal
    // null is unreliable across supabase-js/PostgREST versions, so a null
    // day is matched with .is() instead.
    let existingQuery = supabase
      .from("reports")
      .select("id, storage_path")
      .eq("company_id", companyId)
      .eq("month", data.month)
      .eq("year", data.year);
    existingQuery =
      data.day === null ? existingQuery.is("day", null) : existingQuery.eq("day", data.day);
    const { data: existing } = await existingQuery.maybeSingle();

    const mode = data.mode ?? "new";
    const mergeIntoExisting = !!existing && mode === "merge";

    if (existing && mode === "new") {
      throw new Error(
        data.day === null
          ? "يوجد تقرير لهذا الشهر بالفعل. اختر «استبدال» أو «دمج مع الموجود»."
          : "يوجد تقرير لهذا اليوم بالفعل. اختر «استبدال» أو «دمج مع الموجود».",
      );
    }
    if (existing && mode === "replace") {
      // Deleting the report row cascades its sheets and rider rows, but the
      // stored files stay behind unless removed explicitly.
      const { data: oldSheets } = await supabase
        .from("report_sheets")
        .select("storage_path")
        .eq("report_id", existing.id);
      const orphans = [
        existing.storage_path,
        ...(oldSheets ?? []).map((s) => s.storage_path),
      ].filter((p): p is string => !!p);
      if (orphans.length > 0) {
        await supabaseAdmin.storage.from("reports").remove(orphans);
      }
      await supabase.from("reports").delete().eq("id", existing.id);
    }

    let report: { id: string };
    if (mergeIntoExisting) {
      report = { id: existing!.id };
      if (data.note?.trim()) {
        await supabase.from("reports").update({ note: data.note.trim() }).eq("id", report.id);
      }
    } else {
      const { data: created, error: reportErr } = await supabase
        .from("reports")
        .insert({
          company_id: companyId,
          month: data.month,
          year: data.year,
          day: data.day,
          file_name: data.fileName,
          storage_path: data.storagePath,
          uploaded_by: userId,
          rider_count: 0,
          note: data.note?.trim() || null,
          // The live table also carries a legacy `title` column (outside
          // this app's own schema/migrations) with a NOT NULL unique
          // constraint on (company_id, month, year, title) — every row
          // left at its shared default collided the moment a second day
          // was uploaded in the same month, regardless of `day`. This app
          // never reads `title` anywhere; giving it a day-specific value
          // (or, for a monthly report, a fixed "monthly" suffix — there's
          // only ever one of those per company/month/year) just keeps every
          // row distinct so that legacy constraint never fires.
          title:
            data.day === null
              ? `${data.year}-${String(data.month).padStart(2, "0")}-monthly`
              : `${data.year}-${String(data.month).padStart(2, "0")}-${String(data.day).padStart(2, "0")}`,
        })
        .select("id")
        .single();
      if (reportErr || !created) {
        // 23505 = unique_violation — the "existing" lookup above missed it
        // (e.g. a second submission landing moments after the first one
        // already committed), so this is still genuinely "a report for this
        // day already exists," just caught at the database instead of
        // upfront. Surfacing the raw Postgres message here would otherwise
        // leak straight to the admin instead of the same clear choice the
        // upfront check already gives them.
        if (reportErr?.code === "23505") {
          throw new Error(
            data.day === null
              ? "يوجد تقرير لهذا الشهر بالفعل. اختر «استبدال» أو «دمج مع الموجود»."
              : "يوجد تقرير لهذا اليوم بالفعل. اختر «استبدال» أو «دمج مع الموجود».",
          );
        }
        throw new Error(reportErr?.message ?? "فشل إنشاء التقرير");
      }
      report = created;
    }

    type Row = Record<string, unknown>;

    // Everything from here on can fail partway through (a bad sheet, a
    // write error, a timeout) after the `reports` row above was already
    // created fresh this call — without this, a failed upload would leave
    // that empty row behind, permanently blocking any future "new" upload
    // for the same day with a false "already exists" (the row is real, it
    // just never finished). The catch below undoes exactly that row (never
    // one we were only merging into) so a failed attempt can always be
    // retried cleanly.
    try {
      // Resolve every report row against riders already on file. A rider is
      // keyed by an Iqama number and/or a separate ID number — established up
      // front via the rider-directory sheet, or the first time they appear in
      // any report. A monthly report row only has to carry ONE of those
      // numbers: matchRider() finds the existing rider by either, so an
      // ID-only report still lands on the right person instead of minting a
      // duplicate. A monthly report is never the authority on identity, so an
      // existing name/number is left untouched and only blank fields get
      // backfilled — the directory owns name/photo/extra data.
      // Unpaginated, this would silently miss riders past PostgREST's
      // default row cap for a large roster — a rider past the cap would
      // never match an existing row here and get re-inserted as a brand-new
      // duplicate rider on every report that mentions them.
      const existingRiders = await fetchAllRows<RiderIdentity>(({ from, to }) =>
        supabaseAdmin
          .from("riders")
          .select("id, iqama_number, id_number, rider_name")
          .eq("company_id", companyId)
          .is("deleted_at", null)
          .order("id", { ascending: true })
          .range(from, to),
      );
      const riderIndex = indexRiders(existingRiders);
      const existingById = new Map(existingRiders.map((r) => [r.id, r]));

      interface Resolved {
        riderId: string | null;
        iqama: string | null;
        idNumber: string | null;
        name: string | null;
        row: Row;
      }
      // When the same rider shows up on more than one row of the same sheet
      // (e.g. one line per shift), the rows are merged into a single record:
      // plain numeric columns are added together, and a blank cell is filled
      // from a later row that has a value. So orders 5 + orders 6 becomes 11.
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
        const name = cellText(row, data.nameColumn);
        const match = matchRider(riderIndex, rawIqama, rawId);
        const dedupKey = match ? `r:${match.id}` : `n:${rawIqama ?? ""}|${rawId ?? ""}`;
        const prev = resolvedByKey.get(dedupKey);
        if (prev) {
          prev.row = mergeReportRows(prev.row, row, data.headers);
          prev.name ??= name;
          prev.iqama ??= rawIqama;
          prev.idNumber ??= rawId;
        } else {
          resolvedByKey.set(dedupKey, {
            riderId: match?.id ?? null,
            iqama: rawIqama,
            idNumber: rawId,
            name,
            row: { ...row },
          });
        }
      }
      const resolvedRows = [...resolvedByKey.values()];

      if (resolvedRows.length === 0 && malformed > 0) {
        // Nothing usable in the sheet — the outer catch below undoes the
        // report row it just created (never one we were only merging into).
        throw new Error(
          "الملف غير مقسّم إلى أعمدة بشكل صحيح — تأكد من أن رقم الإقامة/الـ ID في عمود مستقل (Excel) أو مفصول بفاصلة (CSV).",
        );
      }

      // Backfill blank identity fields on matched riders, batched into one
      // upsert-by-id instead of one UPDATE per row — a first-time ID backfill
      // across a large company can touch hundreds of rows, and awaiting them
      // serially is slow enough to blow the serverless function's time limit.
      const patchPayload: {
        id: string;
        company_id: string;
        iqama_number: string | null;
        id_number: string | null;
        rider_name: string | null;
      }[] = [];
      for (const r of resolvedRows) {
        if (!r.riderId) continue;
        const ex = existingById.get(r.riderId)!;
        const nextIqama = ex.iqama_number ?? r.iqama;
        const nextId = ex.id_number ?? r.idNumber;
        const nextName = ex.rider_name ?? r.name;
        if (
          nextIqama !== ex.iqama_number ||
          nextId !== ex.id_number ||
          nextName !== ex.rider_name
        ) {
          patchPayload.push({
            id: r.riderId,
            company_id: companyId,
            iqama_number: nextIqama,
            id_number: nextId,
            rider_name: nextName,
          });
        }
      }
      // Rows written to the DB in one call — kept modest so no single request
      // is large enough to trip a body-size or gateway timeout on a big sheet.
      const WRITE_CHUNK = 300;

      for (let i = 0; i < patchPayload.length; i += WRITE_CHUNK) {
        const slice = patchPayload.slice(i, i + WRITE_CHUNK);
        const { error } = await supabaseAdmin.from("riders").upsert(slice, { onConflict: "id" });
        if (error) throw new Error(error.message);
      }

      // Create riders seen for the first time. A row carrying only an ID
      // becomes an ID-only rider (iqama_number stays null) rather than
      // stuffing the ID into the Iqama column. `.select()` on the write hands
      // back the generated ids directly — no separate re-read (a `.in()` over
      // hundreds of numbers builds a URL long enough to be rejected).
      const newRows = resolvedRows.filter((r) => !r.riderId);
      if (newRows.length > 0) {
        const withIqama = newRows.filter((r) => r.iqama);
        const idOnly = newRows.filter((r) => !r.iqama);
        const createdList: RiderIdentity[] = [];

        for (let i = 0; i < withIqama.length; i += WRITE_CHUNK) {
          const slice = withIqama.slice(i, i + WRITE_CHUNK);
          // A plain insert, not an upsert: `resolvedByKey` above already
          // merged any rows that share an Iqama within this same sheet, and
          // `riderIndex` (built from non-deleted riders only) already routed
          // anyone matching an existing rider to the update path instead of
          // here — so every row in `withIqama` is a genuinely new Iqama. An
          // upsert here would need `onConflict` to target
          // riders_company_iqama_uk, but that index is partial (`WHERE
          // deleted_at IS NULL`, so a soft-deleted rider's Iqama can be
          // reused) and PostgREST's on_conflict can't express a partial
          // index's predicate — Postgres then rejects the statement outright
          // with "no unique or exclusion constraint matching the ON CONFLICT
          // specification", for every row, not just real duplicates.
          const { data: c, error } = await supabaseAdmin
            .from("riders")
            .insert(
              slice.map((r) => ({
                company_id: companyId,
                iqama_number: r.iqama,
                id_number: r.idNumber,
                rider_name: r.name,
              })),
            )
            .select("id, iqama_number, id_number");
          if (error) throw new Error(error.message);
          createdList.push(...((c ?? []) as RiderIdentity[]));
        }

        for (let i = 0; i < idOnly.length; i += WRITE_CHUNK) {
          const slice = idOnly.slice(i, i + WRITE_CHUNK);
          const { data: c, error } = await supabaseAdmin
            .from("riders")
            .insert(
              slice.map((r) => ({
                company_id: companyId,
                iqama_number: null,
                id_number: r.idNumber,
                rider_name: r.name,
              })),
            )
            .select("id, iqama_number, id_number");
          if (error) throw new Error(error.message);
          createdList.push(...((c ?? []) as RiderIdentity[]));
        }

        const createdIndex = indexRiders(createdList);
        for (const r of resolvedRows) {
          if (r.riderId) continue;
          const m = matchRider(createdIndex, r.iqama, r.idNumber);
          if (m) r.riderId = m.id;
        }
      }

      const withRider = resolvedRows.filter(
        (r): r is Resolved & { riderId: string } => !!r.riderId,
      );

      // Record this upload as one sheet of the month's report.
      const { data: sheet, error: sheetErr } = await supabase
        .from("report_sheets")
        .insert({
          report_id: report.id,
          company_id: companyId,
          file_name: data.fileName,
          storage_path: data.storagePath,
          headers: data.headers as Json,
          rider_count: withRider.length,
        })
        .select("id")
        .single();
      if (sheetErr || !sheet) throw new Error(sheetErr?.message ?? "فشل تسجيل الشيت");
      const sheetId: string = sheet.id;
      // Only the cells this sheet actually filled are attributed to it, so
      // deleting the sheet later strips exactly those columns and no others.
      const sourcesFor = (row: Row): Record<string, string> => {
        const out: Record<string, string> = {};
        for (const [k, v] of Object.entries(row)) {
          if (v !== undefined && v !== null && v !== "") out[k] = sheetId;
        }
        return out;
      };

      if (mergeIntoExisting) {
        // Pull the rows this month already has for the riders in this sheet,
        // then lay the new columns on top (or insert a fresh row for a rider
        // who wasn't in the earlier sheet).
        const riderIds = withRider.map((r) => r.riderId);
        const existingRR = new Map<
          string,
          {
            id: string;
            data: Record<string, unknown>;
            columns: unknown;
            column_sources: Record<string, string>;
          }
        >();
        for (let i = 0; i < riderIds.length; i += 200) {
          const slice = riderIds.slice(i, i + 200);
          const { data: rows, error } = await supabase
            .from("rider_reports")
            .select("id, rider_id, data, columns, column_sources")
            .eq("report_id", report.id)
            .in("rider_id", slice);
          if (error) throw new Error(error.message);
          for (const row of rows ?? []) {
            existingRR.set(row.rider_id, {
              id: row.id,
              data: (row.data ?? {}) as Record<string, unknown>,
              columns: row.columns,
              column_sources: (row.column_sources ?? {}) as Record<string, string>,
            });
          }
        }

        type RRRow = {
          company_id: string;
          report_id: string;
          rider_id: string;
          data: Json;
          columns: Json;
          column_sources: Json;
        };
        const updates: (RRRow & { id: string })[] = [];
        const inserts: RRRow[] = [];
        for (const r of withRider) {
          const ex = existingRR.get(r.riderId);
          const base: RRRow = {
            company_id: companyId,
            report_id: report.id,
            rider_id: r.riderId,
            data: (ex ? overlayReportRows(ex.data, r.row) : r.row) as Json,
            columns: (ex ? unionColumns(ex.columns, data.headers) : data.headers) as Json,
            column_sources: (ex
              ? { ...ex.column_sources, ...sourcesFor(r.row) }
              : sourcesFor(r.row)) as Json,
          };
          if (ex) updates.push({ ...base, id: ex.id });
          else inserts.push(base);
        }

        for (let i = 0; i < updates.length; i += WRITE_CHUNK) {
          const { error } = await supabase
            .from("rider_reports")
            .upsert(updates.slice(i, i + WRITE_CHUNK), { onConflict: "id" });
          if (error) throw new Error(error.message);
        }
        for (let i = 0; i < inserts.length; i += WRITE_CHUNK) {
          const { error } = await supabase
            .from("rider_reports")
            .insert(inserts.slice(i, i + WRITE_CHUNK));
          if (error) throw new Error(error.message);
        }

        const { count } = await supabase
          .from("rider_reports")
          .select("id", { count: "exact", head: true })
          .eq("report_id", report.id);
        await supabase
          .from("reports")
          .update({ rider_count: count ?? 0 })
          .eq("id", report.id);

        return { reportId: report.id, count: withRider.length, merged: true, sheetId };
      }

      const riderReportsPayload = withRider.map((r) => ({
        company_id: companyId,
        report_id: report.id,
        rider_id: r.riderId,
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        data: r.row as any,
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        columns: data.headers as any,
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        column_sources: sourcesFor(r.row) as any,
      }));

      for (let i = 0; i < riderReportsPayload.length; i += WRITE_CHUNK) {
        const chunk = riderReportsPayload.slice(i, i + WRITE_CHUNK);
        const { error } = await supabase.from("rider_reports").insert(chunk);
        if (error) throw new Error(error.message);
      }

      await supabase
        .from("reports")
        .update({ rider_count: riderReportsPayload.length })
        .eq("id", report.id);

      return { reportId: report.id, count: riderReportsPayload.length, merged: false, sheetId };
    } catch (err) {
      if (!mergeIntoExisting) {
        await supabase.from("reports").delete().eq("id", report.id);
        if (data.storagePath) {
          await supabaseAdmin.storage.from("reports").remove([data.storagePath]);
        }
      }
      throw err;
    }
  });

// Lets an admin (or reports_access='full' staff) correct one rider's
// already-uploaded values for one report, without re-uploading the whole
// sheet. Only the VALUES of columns that already exist on this row can
// change here — inventing a brand-new column stays uploadReport's job
// (which also has to track column_sources for it); merging onto the
// existing `data` server-side (rather than trusting the client to resend
// every untouched field) means a partial payload can never wipe a column
// it simply didn't include.
const UpdateRiderReportDataInput = z.object({
  reportId: z.string().uuid(),
  riderId: z.string().uuid(),
  data: z.record(z.string(), z.string()),
});

export const updateRiderReportData = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator(zodInput(UpdateRiderReportDataInput))
  .handler(async ({ data, context }) => {
    const { supabase, userId } = context;
    const companyId = await resolveReportsCompany(supabase, userId);

    const { data: existing } = await supabase
      .from("rider_reports")
      .select("id, data, columns, column_sources")
      .eq("report_id", data.reportId)
      .eq("rider_id", data.riderId)
      .eq("company_id", companyId)
      .maybeSingle();
    if (!existing) throw new Error("التقرير غير موجود أو لا يتبع شركتك");

    const existingData = (existing.data ?? {}) as Record<string, unknown>;
    // Same fallback the edit form itself uses to decide which fields to show
    // (a row with no `columns` array yet still has real keys in `data`) — a
    // legacy row shaped that way must still be editable, not rejected as
    // "every field is a new column" just because `columns` happens to be empty.
    const existingCols = new Set(
      Array.isArray(existing.columns) && existing.columns.length > 0
        ? (existing.columns as unknown[]).map(String)
        : Object.keys(existingData),
    );
    if (Object.keys(data.data).some((k) => !existingCols.has(k))) {
      throw new Error("لا يمكن إضافة عمود جديد من هنا");
    }

    // The edit form can only ever produce strings (it's a set of plain text
    // inputs), but it resends every column, not just the one actually
    // touched — without this, an untouched numeric column (e.g. an order
    // count stored as a JSON number) would silently turn into a JSON string
    // on every save, which Excel then exports as text instead of a number.
    // Re-parsing anything that still looks like a plain number restores it
    // to a number exactly when nothing about it actually changed — but only
    // when doing so round-trips back to the exact same text; a phone number
    // or zero-padded code (e.g. "0501234567") matches numericCell's regex
    // too, and re-parsing THAT would silently drop its leading zero, so it's
    // left as a string unless String(n) reproduces it exactly.
    const coerced: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(data.data)) {
      const n = numericCell(v);
      coerced[k] = n !== null && String(n) === v ? n : v;
    }
    const merged = { ...existingData, ...coerced };

    // column_sources (which sheet originally supplied each column) is left
    // untouched for a column that already had one — handleDownloadSheet
    // filters a rider's row down to exactly the columns still attributed to
    // a given sheet, so a corrected value has to keep its original
    // attribution to show up there with its new value. A column that was
    // blank at upload (sourcesFor only ever attributes a non-blank cell)
    // never got one in the first place; now that the admin has filled it
    // in, it's attributed to this report's most recently uploaded sheet so
    // it isn't invisible to every sheet's download forever.
    const existingSources = (existing.column_sources ?? {}) as Record<string, string>;
    const unattributed = Object.keys(data.data).filter((k) => !existingSources[k]);
    let sourcesUpdate: Record<string, string> | null = null;
    if (unattributed.length > 0) {
      const { data: latestSheet } = await supabase
        .from("report_sheets")
        .select("id")
        .eq("report_id", data.reportId)
        .order("created_at", { ascending: false })
        .limit(1)
        .maybeSingle();
      if (latestSheet) {
        sourcesUpdate = { ...existingSources };
        for (const k of unattributed) sourcesUpdate[k] = latestSheet.id;
      }
    }

    const { error } = await supabase
      .from("rider_reports")
      .update({
        data: merged as Json,
        ...(sourcesUpdate ? { column_sources: sourcesUpdate as Json } : {}),
      })
      .eq("id", existing.id);
    if (error) throw new Error(error.message);
    return { ok: true };
  });

export const deleteReport = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator(zodInput(z.object({ id: z.string().uuid() })))
  .handler(async ({ data, context }) => {
    const { supabase } = context;
    const { data: rep } = await supabase
      .from("reports")
      .select("storage_path")
      .eq("id", data.id)
      .maybeSingle();
    const { data: sheets } = await supabase
      .from("report_sheets")
      .select("storage_path")
      .eq("report_id", data.id);
    const paths = [rep?.storage_path, ...(sheets ?? []).map((s) => s.storage_path)].filter(
      (p): p is string => !!p,
    );
    if (paths.length > 0) {
      const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
      await supabaseAdmin.storage.from("reports").remove(paths);
    }
    // RLS filters a DELETE's WHERE clause rather than rejecting it, so a
    // blocked delete would otherwise return success with nothing removed.
    const { data: deleted, error } = await supabase
      .from("reports")
      .delete()
      .eq("id", data.id)
      .select("id");
    if (error) throw new Error(error.message);
    if (!deleted || deleted.length === 0) {
      throw new Error("لم يتم حذف التقرير — تأكد أن التقرير يتبع شركتك");
    }
    return { ok: true };
  });

// Delete one sheet from a month's report: strip the columns it contributed
// from every rider row, drop any rider left with an empty row, and remove
// the whole month's report if that was its last sheet.
export const deleteReportSheet = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator(zodInput(z.object({ sheetId: z.string().uuid() })))
  .handler(async ({ data, context }) => {
    const { supabase } = context;
    const { data: sheet } = await supabase
      .from("report_sheets")
      .select("id, report_id, storage_path")
      .eq("id", data.sheetId)
      .maybeSingle();
    if (!sheet) throw new Error("الشيت غير موجود أو لا يتبع شركتك");

    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");

    const { data: siblings } = await supabase
      .from("report_sheets")
      .select("id, file_name, storage_path")
      .eq("report_id", sheet.report_id);
    const others = (siblings ?? []).filter((s) => s.id !== data.sheetId);

    // Last sheet — the whole month's report goes with it.
    if (others.length === 0) {
      const { data: rep } = await supabase
        .from("reports")
        .select("storage_path")
        .eq("id", sheet.report_id)
        .maybeSingle();
      const paths = [rep?.storage_path, sheet.storage_path].filter((p): p is string => !!p);
      if (paths.length > 0) await supabaseAdmin.storage.from("reports").remove(paths);
      const { data: del, error } = await supabase
        .from("reports")
        .delete()
        .eq("id", sheet.report_id)
        .select("id");
      if (error) throw new Error(error.message);
      if (!del || del.length === 0) {
        throw new Error("لم يتم الحذف — تأكد أن التقرير يتبع شركتك");
      }
      return { deletedReport: true, removed: 0 };
    }

    // Paginated: a report can carry more than 1000 riders, and a plain select
    // stops there — the rest would keep the removed sheet's columns.
    const rrRows = await fetchAllRows<{
      id: string;
      rider_id: string;
      report_id: string;
      company_id: string;
      data: Json;
      columns: Json;
      column_sources: Json;
    }>(({ from, to }) =>
      supabase
        .from("rider_reports")
        .select("id, rider_id, report_id, company_id, data, columns, column_sources")
        .eq("report_id", sheet.report_id)
        .order("id", { ascending: true })
        .range(from, to),
    );

    const updates: {
      id: string;
      rider_id: string;
      report_id: string;
      company_id: string;
      data: Json;
      columns: Json;
      column_sources: Json;
    }[] = [];
    const removeIds: string[] = [];
    for (const rr of rrRows ?? []) {
      const sources = (rr.column_sources ?? {}) as Record<string, string>;
      const oldData = (rr.data ?? {}) as Record<string, unknown>;
      const nextData: Record<string, unknown> = {};
      const nextSources: Record<string, string> = {};
      for (const [k, v] of Object.entries(oldData)) {
        if (sources[k] === data.sheetId) continue;
        nextData[k] = v;
        if (sources[k]) nextSources[k] = sources[k];
      }
      const hasValue = Object.values(nextData).some(
        (v) => v !== undefined && v !== null && v !== "",
      );
      if (!hasValue) {
        removeIds.push(rr.id);
        continue;
      }
      const oldCols = Array.isArray(rr.columns) ? (rr.columns as unknown[]).map(String) : [];
      updates.push({
        id: rr.id,
        rider_id: rr.rider_id,
        report_id: rr.report_id,
        company_id: rr.company_id,
        data: nextData as Json,
        columns: oldCols.filter((c) => c in nextData) as Json,
        column_sources: nextSources as Json,
      });
    }

    const CHUNK = 300;
    for (let i = 0; i < updates.length; i += CHUNK) {
      const { error } = await supabase
        .from("rider_reports")
        .upsert(updates.slice(i, i + CHUNK), { onConflict: "id" });
      if (error) throw new Error(error.message);
    }
    for (let i = 0; i < removeIds.length; i += CHUNK) {
      const { error } = await supabase
        .from("rider_reports")
        .delete()
        .in("id", removeIds.slice(i, i + CHUNK));
      if (error) throw new Error(error.message);
    }

    if (sheet.storage_path) {
      await supabaseAdmin.storage.from("reports").remove([sheet.storage_path]);
    }
    await supabase.from("report_sheets").delete().eq("id", data.sheetId);

    // Keep reports.storage_path/file_name pointing at a sheet that still exists.
    const { data: rep } = await supabase
      .from("reports")
      .select("storage_path")
      .eq("id", sheet.report_id)
      .maybeSingle();
    if (rep && rep.storage_path === sheet.storage_path) {
      const fallback = others.find((s) => s.storage_path) ?? others[0];
      await supabase
        .from("reports")
        .update({ storage_path: fallback.storage_path ?? null, file_name: fallback.file_name })
        .eq("id", sheet.report_id);
    }

    const { count } = await supabase
      .from("rider_reports")
      .select("id", { count: "exact", head: true })
      .eq("report_id", sheet.report_id);
    await supabase
      .from("reports")
      .update({ rider_count: count ?? 0 })
      .eq("id", sheet.report_id);

    return { deletedReport: false, removed: removeIds.length };
  });

type Tier = "none" | "view" | "full";
type DocTier = "none" | "view_only" | "full";
const TIER_RANK: Record<string, number> = { none: 0, view: 1, view_only: 1, full: 2 };
function minTier<T extends string>(a: T, b: T): T {
  return TIER_RANK[a] <= TIER_RANK[b] ? a : b;
}

export interface DashboardFiltersPeriod {
  metricColumns: string[];
  donutColumn: string | null;
  barColumn: string | null;
}
// Keyed by period ("<year>-<month>", the month the filter was picked for —
// see persistDashboardFilters in each dashboard page) within each scope, so
// picking columns while looking at September doesn't carry over (or get
// silently overwritten) when the admin switches to October — a company
// upload different columns month to month, so last month's pick may not
// even exist this month.
export interface DashboardFilters {
  daily: Record<string, DashboardFiltersPeriod>;
  monthly: Record<string, DashboardFiltersPeriod>;
}
export const EMPTY_DASHBOARD_FILTERS_PERIOD: DashboardFiltersPeriod = {
  metricColumns: [],
  donutColumn: null,
  barColumn: null,
};

// The company's one shared dashboard_filters jsonb blob, tolerant of
// anything missing/malformed (a brand-new company, a shape from before
// per-month filters existed, or just a month that was never saved) by
// falling back to "no filter picked" instead of throwing.
function parseDashboardFilters(raw: unknown): DashboardFilters {
  const obj = raw && typeof raw === "object" ? (raw as Record<string, unknown>) : {};
  const parsePeriod = (v: unknown): DashboardFiltersPeriod => {
    if (!v || typeof v !== "object") return { ...EMPTY_DASHBOARD_FILTERS_PERIOD };
    const s = v as Record<string, unknown>;
    return {
      metricColumns: Array.isArray(s.metricColumns) ? s.metricColumns.map(String) : [],
      donutColumn: typeof s.donutColumn === "string" ? s.donutColumn : null,
      barColumn: typeof s.barColumn === "string" ? s.barColumn : null,
    };
  };
  const parseScope = (v: unknown): Record<string, DashboardFiltersPeriod> => {
    if (!v || typeof v !== "object") return {};
    const out: Record<string, DashboardFiltersPeriod> = {};
    for (const [key, val] of Object.entries(v as Record<string, unknown>)) {
      // The pre-per-month shape stored the scope's fields directly
      // (metricColumns as an array, donutColumn as a string, ...) instead
      // of nesting them under a period key — none of THOSE values are
      // plain objects, so they're skipped here and that company just
      // starts fresh per month instead of misreading e.g. "donutColumn" as
      // a period key.
      if (!val || typeof val !== "object" || Array.isArray(val)) continue;
      out[key] = parsePeriod(val);
    }
    return out;
  };
  return { daily: parseScope(obj.daily), monthly: parseScope(obj.monthly) };
}

export const checkIsAdmin = createServerFn({ method: "GET" })
  .middleware([requireSupabaseAuth])
  .handler(async ({ context }) => {
    const { supabase, userId } = context;
    // getCallerCompany is also used to gate real authorization elsewhere
    // (report uploads, roster uploads, ...) and must stay admin-only, so
    // staff detection is done here instead, as a separate, additive check
    // that only affects what this client-facing "who am I" endpoint reports.
    //
    // Own user_roles row only ("Users can read their own roles" RLS policy)
    // — used for the "Hello, <name>" greeting and the staff self-service
    // account page. Most rows (companies created before this feature, or a
    // real admin who never set one) simply have no name yet. Fetched
    // together with the company lookup: every page waits on this endpoint.
    const [{ isSuperAdmin, companyId: adminCompanyId }, { data: myRoleRow }] = await Promise.all([
      getCallerCompany(supabase, userId),
      supabase
        .from("user_roles")
        .select("display_name, expiry_notify_days")
        .eq("user_id", userId)
        .maybeSingle(),
    ]);
    const displayName = (myRoleRow?.display_name as string | null) ?? null;
    const personalExpiryNotifyDays = (myRoleRow?.expiry_notify_days as number | null) ?? null;

    let companyId = adminCompanyId;
    let isStaff = false;
    let overviewAccess = true;
    let ridersAccess: Tier = "full";
    let ridersCreateAccess = true;
    let ridersDeleteAccess = true;
    let ridersBlockAccess = true;
    let reportsAccess: Tier = "full";
    // Its own standalone permission, never intersected with reportsAccess —
    // confirmed explicitly when this feature was built: payroll data is
    // sensitive enough to warrant a separate grant from report viewing.
    let invoicesAccess: Tier = "full";
    // The other pages under الحسابات, each granted separately.
    let deductionsAccess: Tier = "full";
    let salariesAccess: Tier = "full";
    let deductionsReportAccess = true;
    let documentsAccess: DocTier = "full";
    let lettersAccess: Tier = "full";
    let allowedAreas: string[] | null = null;
    let allowedRiders: string[] | null = null;
    let notificationsAccess = true;
    // Plan-only sub-toggles (no per-staff permission exists for either —
    // the super admin controls these per company, same shape as
    // operatingCardsAccess/expiryAlertsAccess below) that independently
    // show/hide just the DAILY variant of Reports/Overview; the base
    // reportsAccess/overviewAccess above still gates the whole nav group
    // (including the monthly variant).
    let reportsDailyAccess = true;
    let overviewDailyAccess = true;
    // Who may change the shared dashboard column filters (see
    // dashboard_filters below) — always true for a real admin/super admin,
    // never a plan ceiling, only ever narrowed for a staff account below.
    let canEditDashboardFilters = true;
    let operatingCardsAccess = true;
    let operatingCardsUploadAccess = true;
    let operatingCardsExportAccess = true;
    let operatingCardsDeleteAccess = true;
    let expiryAlertsAccess = true;
    // The activity log ("who did what"): always for the real admin (on the
    // Users page), a per-staff permission otherwise.
    let activityLogAccess = true;
    // Users and Company Profile are never a staff permission — a staff
    // account simply never sees them, so these two only ever matter for a
    // real company admin (gated below by the plan).
    let usersAccess = true;
    let companyProfileAccess = true;

    const fetchCompanyRow = (id: string) =>
      supabase
        .from("companies")
        .select(
          "name, logo_url, is_suspended, roster_file_name, roster_uploaded_at, plan_overview_access, plan_overview_daily_access, plan_riders_access, plan_reports_access, plan_reports_daily_access, plan_invoices_access, plan_deductions_access, plan_salaries_access, plan_deductions_report_access, plan_documents_access, plan_letters_access, plan_notifications_access, plan_users_access, plan_company_profile_access, plan_operating_cards_access, plan_expiry_alerts_access, expiry_notify_days, dashboard_filters",
        )
        .eq("id", id)
        .maybeSingle();
    let companyRowPromise: ReturnType<typeof fetchCompanyRow> | null = null;

    if (!isSuperAdmin && !companyId) {
      const { data: memberCompanyId } = await supabase.rpc("get_member_company", {
        _user_id: userId,
      });
      if (memberCompanyId) {
        companyId = memberCompanyId as string;
        isStaff = true;
        // The company row doesn't depend on the staff permissions below —
        // start it now so both load together instead of one after the other.
        companyRowPromise = fetchCompanyRow(companyId);
        const [
          { data: overview },
          { data: riders },
          { data: ridersCreate },
          { data: ridersDelete },
          { data: ridersBlock },
          { data: reports },
          { data: invoices },
          { data: deductions },
          { data: salaries },
          { data: deductionsReport },
          { data: documents },
          { data: letters },
          { data: notifications },
          { data: operatingCards },
          { data: operatingCardsUpload },
          { data: operatingCardsExport },
          { data: operatingCardsDelete },
          { data: expiryAlerts },
          { data: dashboardFiltersEdit },
          { data: activityLog },
          { data: areas },
          { data: ridersAllowList },
        ] = await Promise.all([
          supabase.rpc("get_member_overview_access", { _user_id: userId }),
          supabase.rpc("get_member_riders_access", { _user_id: userId }),
          supabase.rpc("get_member_riders_create_access", { _user_id: userId }),
          supabase.rpc("get_member_riders_delete_access", { _user_id: userId }),
          supabase.rpc("get_member_riders_block_access", { _user_id: userId }),
          supabase.rpc("get_member_reports_access", { _user_id: userId }),
          supabase.rpc("get_member_invoices_access", { _user_id: userId }),
          supabase.rpc("get_member_deductions_access", { _user_id: userId }),
          supabase.rpc("get_member_salaries_access", { _user_id: userId }),
          supabase.rpc("get_member_deductions_report_access", { _user_id: userId }),
          supabase.rpc("get_member_documents_access", { _user_id: userId }),
          supabase.rpc("get_member_letters_access", { _user_id: userId }),
          supabase.rpc("get_member_notifications_access", { _user_id: userId }),
          supabase.rpc("get_member_operating_cards_access", { _user_id: userId }),
          supabase.rpc("get_member_operating_cards_upload_access", { _user_id: userId }),
          supabase.rpc("get_member_operating_cards_export_access", { _user_id: userId }),
          supabase.rpc("get_member_operating_cards_delete_access", { _user_id: userId }),
          supabase.rpc("get_member_expiry_alerts_access", { _user_id: userId }),
          supabase.rpc("get_member_dashboard_filters_edit_access", { _user_id: userId }),
          // Before the migration runs the function doesn't exist: no access.
          supabase.rpc("get_member_activity_log_access", { _user_id: userId }),
          supabase.rpc("get_member_allowed_areas", { _user_id: userId }),
          supabase.rpc("get_member_allowed_riders", { _user_id: userId }),
        ]);
        overviewAccess = !!overview;
        ridersAccess = (riders as Tier | null) ?? "none";
        ridersCreateAccess = !!ridersCreate;
        ridersDeleteAccess = !!ridersDelete;
        ridersBlockAccess = !!ridersBlock;
        reportsAccess = (reports as Tier | null) ?? "none";
        invoicesAccess = (invoices as Tier | null) ?? "none";
        deductionsAccess = (deductions as Tier | null) ?? "none";
        salariesAccess = (salaries as Tier | null) ?? "none";
        deductionsReportAccess = !!deductionsReport;
        documentsAccess = (documents as DocTier | null) ?? "none";
        lettersAccess = (letters as Tier | null) ?? "none";
        notificationsAccess = !!notifications;
        operatingCardsAccess = !!operatingCards;
        operatingCardsUploadAccess = !!operatingCardsUpload;
        operatingCardsExportAccess = !!operatingCardsExport;
        operatingCardsDeleteAccess = !!operatingCardsDelete;
        expiryAlertsAccess = !!expiryAlerts;
        canEditDashboardFilters = !!dashboardFiltersEdit;
        activityLogAccess = !!activityLog;
        allowedAreas = (areas as string[] | null) ?? null;
        allowedRiders = (ridersAllowList as string[] | null) ?? null;
      }
    }

    let companyName: string | null = null;
    let companyLogoUrl: string | null = null;
    let isSuspended = false;
    let rosterFileName: string | null = null;
    let rosterUploadedAt: string | null = null;
    let companyExpiryNotifyDays = 30;
    let dashboardFilters: DashboardFilters = { daily: {}, monthly: {} };
    if (companyId) {
      const { data } = await (companyRowPromise ?? fetchCompanyRow(companyId));
      companyName = (data?.name as string | undefined) ?? null;
      companyLogoUrl = (data?.logo_url as string | undefined) ?? null;
      isSuspended = (data?.is_suspended as boolean | undefined) ?? false;
      rosterFileName = (data?.roster_file_name as string | undefined) ?? null;
      rosterUploadedAt = (data?.roster_uploaded_at as string | undefined) ?? null;
      companyExpiryNotifyDays = (data?.expiry_notify_days as number | undefined) ?? 30;
      dashboardFilters = parseDashboardFilters(data?.dashboard_filters);

      // The company's plan is the ceiling on what anyone in it can reach —
      // a real admin's access IS the plan (they carry no personal
      // restriction of their own), while a staff account's access is
      // whichever is narrower between their personal permission and the
      // company's plan, so a restricted-plan company can't be routed
      // around by handing a staff member broader personal permissions.
      const planOverview = (data?.plan_overview_access as boolean | undefined) ?? false;
      const planOverviewDaily = (data?.plan_overview_daily_access as boolean | undefined) ?? true;
      const planRiders = (data?.plan_riders_access as Tier | undefined) ?? "none";
      const planReports = (data?.plan_reports_access as Tier | undefined) ?? "none";
      const planReportsDaily = (data?.plan_reports_daily_access as boolean | undefined) ?? true;
      const planInvoices = (data?.plan_invoices_access as Tier | undefined) ?? "none";
      const planDeductions = (data?.plan_deductions_access as Tier | undefined) ?? "none";
      const planSalaries = (data?.plan_salaries_access as Tier | undefined) ?? "none";
      const planDeductionsReport =
        (data?.plan_deductions_report_access as boolean | undefined) ?? false;
      const planDocuments = (data?.plan_documents_access as DocTier | undefined) ?? "none";
      const planLetters = (data?.plan_letters_access as Tier | undefined) ?? "none";
      const planNotifications = (data?.plan_notifications_access as boolean | undefined) ?? true;
      const planUsers = (data?.plan_users_access as boolean | undefined) ?? true;
      const planCompanyProfile = (data?.plan_company_profile_access as boolean | undefined) ?? true;
      const planOperatingCards = (data?.plan_operating_cards_access as boolean | undefined) ?? true;
      const planExpiryAlerts = (data?.plan_expiry_alerts_access as boolean | undefined) ?? true;
      if (isStaff) {
        overviewAccess = overviewAccess && planOverview;
        overviewDailyAccess = overviewDailyAccess && planOverviewDaily;
        ridersAccess = minTier(ridersAccess, planRiders);
        reportsAccess = minTier(reportsAccess, planReports);
        reportsDailyAccess = reportsDailyAccess && planReportsDaily;
        invoicesAccess = minTier(invoicesAccess, planInvoices);
        deductionsAccess = minTier(deductionsAccess, planDeductions);
        salariesAccess = minTier(salariesAccess, planSalaries);
        deductionsReportAccess = deductionsReportAccess && planDeductionsReport;
        documentsAccess = minTier(documentsAccess, planDocuments);
        lettersAccess = minTier(lettersAccess, planLetters);
        notificationsAccess = notificationsAccess && planNotifications;
        operatingCardsAccess = operatingCardsAccess && planOperatingCards;
        expiryAlertsAccess = expiryAlertsAccess && planExpiryAlerts;
        // Staff never has these two regardless of plan — nothing to
        // intersect, just make sure the returned value reflects reality.
        usersAccess = false;
        companyProfileAccess = false;
      } else if (!isSuperAdmin) {
        overviewAccess = planOverview;
        overviewDailyAccess = planOverviewDaily;
        ridersAccess = planRiders;
        reportsAccess = planReports;
        reportsDailyAccess = planReportsDaily;
        invoicesAccess = planInvoices;
        deductionsAccess = planDeductions;
        salariesAccess = planSalaries;
        deductionsReportAccess = planDeductionsReport;
        documentsAccess = planDocuments;
        lettersAccess = planLetters;
        notificationsAccess = planNotifications;
        usersAccess = planUsers;
        companyProfileAccess = planCompanyProfile;
        operatingCardsAccess = planOperatingCards;
        expiryAlertsAccess = planExpiryAlerts;
      }
    }
    // Deleting/blocking a rider outright is never something the company plan
    // restricts on its own — each is a per-staff-member permission,
    // meaningful only once ridersAccess (after the plan ceiling above) is
    // 'full'. A real admin (or the super admin) always has both.
    const canCreateRiders =
      isSuperAdmin || (!isStaff && !!companyId) || (ridersAccess === "full" && ridersCreateAccess);
    const canDeleteRiders =
      isSuperAdmin || (!isStaff && !!companyId) || (ridersAccess === "full" && ridersDeleteAccess);
    const canBlockRiders =
      isSuperAdmin || (!isStaff && !!companyId) || (ridersAccess === "full" && ridersBlockAccess);
    // A personal override always wins over the company's default — set once
    // in the company profile, and only ever a fallback for a user who never
    // set their own.
    const expiryNotifyDays = personalExpiryNotifyDays ?? companyExpiryNotifyDays;
    return {
      isAdmin: isSuperAdmin || !!companyId,
      isSuperAdmin,
      isStaff,
      displayName,
      overviewAccess,
      overviewDailyAccess,
      ridersAccess,
      canCreateRiders,
      canDeleteRiders,
      canBlockRiders,
      reportsAccess,
      reportsDailyAccess,
      invoicesAccess,
      deductionsAccess,
      salariesAccess,
      deductionsReportAccess,
      documentsAccess,
      lettersAccess,
      notificationsAccess,
      operatingCardsAccess,
      operatingCardsUploadAccess,
      operatingCardsExportAccess,
      operatingCardsDeleteAccess,
      expiryAlertsAccess,
      canEditDashboardFilters,
      activityLogAccess,
      dashboardFilters,
      usersAccess,
      companyProfileAccess,
      allowedAreas,
      allowedRiders,
      personalExpiryNotifyDays,
      companyExpiryNotifyDays,
      expiryNotifyDays,
      companyId,
      rosterFileName,
      rosterUploadedAt,
      companyName,
      companyLogoUrl,
      isSuspended,
      userId,
    };
  });

// ── Monthly report sheets linked to the Salaries page ─────────────────────
// A sheet published from the Salaries page can stay linked to it: its
// `salary_link` keeps the columns picked there, and a fingerprint of the
// rows last written. The Salaries page re-sends the rows whenever they
// differ, and syncSalarySheet rewrites exactly that sheet's cells in place —
// the report, its other sheets, its note and its hidden flag are kept, and
// no new notification goes out.
const SalaryLinkSchema = z.object({
  columns: z.array(z.object({ key: z.string(), label: z.string() })),
  // The computed columns among them, as defined when linked (they're kept
  // per browser on the Salaries page, so another editor may not have them).
  computed: z.array(z.unknown()),
  hash: z.string(),
  // The page's language when linked: the rider name/Iqama/ID headings are
  // in it, so only an editor using the same language re-syncs.
  lang: z.string().optional(),
});
export type SalaryLink = z.infer<typeof SalaryLinkSchema>;

const MISSING_LINK_COLUMN =
  "يتطلب ربط التقرير بالرواتب تحديث قاعدة البيانات أولًا (عمود salary_link).";

export const setSheetSalaryLink = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator(
    zodInput(z.object({ sheetId: z.string().uuid(), link: SalaryLinkSchema.nullable() })),
  )
  .handler(async ({ data, context }) => {
    const { supabase, userId } = context;
    const companyId = await resolveReportsCompany(supabase, userId);
    const { data: rows, error } = await supabase
      .from("report_sheets")
      .update({ salary_link: data.link as Json })
      .eq("id", data.sheetId)
      .eq("company_id", companyId)
      .select("id");
    if (error) throw new Error(error.code === "42703" ? MISSING_LINK_COLUMN : error.message);
    if (!rows || rows.length === 0) throw new Error("الشيت غير موجود أو لا يتبع شركتك");
    return { ok: true };
  });

const SyncSalarySheetInput = z.object({
  sheetId: z.string().uuid(),
  headers: z.array(z.string()),
  iqamaColumn: z.string(),
  idColumn: z.string(),
  rows: z.array(RowSchema),
  hash: z.string(),
});

export const syncSalarySheet = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator(zodInput(SyncSalarySheetInput))
  .handler(async ({ data, context }) => {
    const { supabase, userId } = context;
    const companyId = await resolveReportsCompany(supabase, userId);
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");

    const { data: sheet, error: sheetErr } = await supabase
      .from("report_sheets")
      .select("id, report_id, headers, salary_link")
      .eq("id", data.sheetId)
      .eq("company_id", companyId)
      .maybeSingle();
    if (sheetErr) throw new Error(sheetErr.message);
    if (!sheet || !sheet.salary_link) return { synced: false, reportId: null, count: 0 };
    const link = SalaryLinkSchema.safeParse(sheet.salary_link);
    if (!link.success) return { synced: false, reportId: null, count: 0 };

    // Each row → its rider, by Iqama or ID. Riders were created when the
    // sheet was first published; a row matching no one is left out.
    const existingRiders = await fetchAllRows<RiderIdentity>(({ from, to }) =>
      supabaseAdmin
        .from("riders")
        .select("id, iqama_number, id_number, rider_name")
        .eq("company_id", companyId)
        .is("deleted_at", null)
        .order("id", { ascending: true })
        .range(from, to),
    );
    const riderIndex = indexRiders(existingRiders);
    const byRider = new Map<string, Record<string, unknown>>();
    for (const row of data.rows) {
      const iq = cellText(row, data.iqamaColumn);
      const id = cellText(row, data.idColumn);
      const m = matchRider(
        riderIndex,
        iq && looksLikeIdentifier(iq) ? iq : null,
        id && looksLikeIdentifier(id) ? id : null,
      );
      if (m && !byRider.has(m.id)) byRider.set(m.id, row);
    }
    const matchedCount = byRider.size;

    const rrRows = await fetchAllRows<{
      id: string;
      rider_id: string;
      data: Json;
      columns: Json;
      column_sources: Json;
    }>(({ from, to }) =>
      supabase
        .from("rider_reports")
        .select("id, rider_id, data, columns, column_sources")
        .eq("report_id", sheet.report_id)
        .order("id", { ascending: true })
        .range(from, to),
    );

    const oldHeaders = new Set(Array.isArray(sheet.headers) ? sheet.headers.map(String) : []);
    type RRWrite = {
      company_id: string;
      report_id: string;
      rider_id: string;
      data: Json;
      columns: Json;
      column_sources: Json;
    };
    const updates: (RRWrite & { id: string })[] = [];
    const inserts: RRWrite[] = [];
    const removeIds: string[] = [];
    const filled = (v: unknown) => v !== undefined && v !== null && v !== "";
    const withRow = (
      baseData: Record<string, unknown>,
      baseCols: string[],
      baseSources: Record<string, string>,
      row: Record<string, unknown> | undefined,
    ) => {
      if (!row) return { d: baseData, c: baseCols, s: baseSources };
      const d = { ...baseData, ...row };
      const s = { ...baseSources };
      for (const [k, v] of Object.entries(row)) if (filled(v)) s[k] = data.sheetId;
      return { d, c: unionColumns(baseCols, data.headers), s };
    };

    for (const rr of rrRows) {
      const oldData = (rr.data ?? {}) as Record<string, unknown>;
      const oldSources = (rr.column_sources ?? {}) as Record<string, string>;
      const oldCols = Array.isArray(rr.columns) ? rr.columns.map(String) : Object.keys(oldData);
      // This sheet's own cells come out first; another sheet's stay.
      const mine = (k: string) =>
        oldSources[k] === data.sheetId || (!oldSources[k] && oldHeaders.has(k));
      const keptData: Record<string, unknown> = {};
      const keptSources: Record<string, string> = {};
      for (const [k, v] of Object.entries(oldData)) {
        if (mine(k)) continue;
        keptData[k] = v;
        if (oldSources[k]) keptSources[k] = oldSources[k];
      }
      const keptCols = oldCols.filter((c) => !mine(c) || c in keptData);
      const row = byRider.get(rr.rider_id);
      byRider.delete(rr.rider_id);
      if (!row && !Object.values(keptData).some(filled)) {
        removeIds.push(rr.id);
        continue;
      }
      const next = withRow(keptData, keptCols, keptSources, row);
      if (
        JSON.stringify(next.d) === JSON.stringify(oldData) &&
        JSON.stringify(next.c) === JSON.stringify(oldCols) &&
        JSON.stringify(next.s) === JSON.stringify(oldSources)
      )
        continue;
      updates.push({
        id: rr.id,
        company_id: companyId,
        report_id: sheet.report_id,
        rider_id: rr.rider_id,
        data: next.d as Json,
        columns: next.c as Json,
        column_sources: next.s as Json,
      });
    }
    // Riders not in the report yet.
    for (const [riderId, row] of byRider) {
      const next = withRow({}, [], {}, row);
      inserts.push({
        company_id: companyId,
        report_id: sheet.report_id,
        rider_id: riderId,
        data: next.d as Json,
        columns: next.c as Json,
        column_sources: next.s as Json,
      });
    }

    const CHUNK = 300;
    for (let i = 0; i < updates.length; i += CHUNK) {
      const { error } = await supabase
        .from("rider_reports")
        .upsert(updates.slice(i, i + CHUNK), { onConflict: "id" });
      if (error) throw new Error(error.message);
    }
    for (let i = 0; i < inserts.length; i += CHUNK) {
      const { error } = await supabase.from("rider_reports").insert(inserts.slice(i, i + CHUNK));
      if (error) throw new Error(error.message);
    }
    for (let i = 0; i < removeIds.length; i += 200) {
      const { error } = await supabase
        .from("rider_reports")
        .delete()
        .in("id", removeIds.slice(i, i + 200));
      if (error) throw new Error(error.message);
    }

    const { count } = await supabase
      .from("rider_reports")
      .select("id", { count: "exact", head: true })
      .eq("report_id", sheet.report_id);
    await supabase
      .from("report_sheets")
      .update({
        headers: data.headers as Json,
        rider_count: matchedCount,
        salary_link: { ...link.data, hash: data.hash } as Json,
      })
      .eq("id", data.sheetId);
    await supabase
      .from("reports")
      .update({ rider_count: count ?? 0 })
      .eq("id", sheet.report_id);

    return {
      synced: true,
      reportId: sheet.report_id as string,
      count: count ?? 0,
      changed: updates.length + inserts.length + removeIds.length,
    };
  });
