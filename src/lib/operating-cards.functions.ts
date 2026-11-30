import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { requireSupabaseAuth } from "@/integrations/supabase/auth-middleware";
import {
  assertOperatingCardAssignment,
  deleteDocumentFileIfOrphaned,
  resolveDocumentsCompany,
} from "@/lib/documents.functions";
import {
  isOperatingCardDocType,
  isValidExpiryDate,
  isValidOperatingCardNumber,
  looksLikeOperatingCardLabel,
  newCustomDocType,
  normalizeSheetDateToIso,
  OPERATING_CARD_LABEL_PREFIX,
  OPERATING_CARD_LABEL_PREFIX_EN,
  OPERATING_CARD_NUMBER_FORMAT,
  OPERATING_CARD_TYPES,
  operatingCardLabelOrFilter,
} from "@/lib/document-status";
import { cellText, looksLikeIdentifier } from "@/lib/rider-identity";
import { fetchAllRows } from "@/lib/supabase-paginate";

// A card group's target: either one of the two fixed slots, or a custom
// "كرت تشغيل <name>" family the admin already defined by naming a custom
// document that way (see OPERATING_CARD_LABEL_PREFIX). Every custom
// doc_type is a one-off per-rider UUID, so riders sharing a custom card can
// only be matched by that exact label, never by doc_type — same rule
// assertOperatingCardAssignment already uses.
const CardTargetSchema = z.union([
  z.object({
    docType: z.enum(["operating_card", "operating_card_extra"]),
    label: z.null().optional(),
  }),
  z.object({
    docType: z.null().optional(),
    label: z
      .string()
      .trim()
      .min(1)
      .max(100)
      .refine(
        looksLikeOperatingCardLabel,
        `اسم الكرت المخصص لازم يبدأ بـ "${OPERATING_CARD_LABEL_PREFIX}" أو "${OPERATING_CARD_LABEL_PREFIX_EN}"`,
      ),
  }),
]);
type CardTarget = z.infer<typeof CardTargetSchema>;

function isFixedTarget(
  target: CardTarget,
): target is { docType: "operating_card" | "operating_card_extra"; label?: null } {
  return target.docType != null;
}

// Applies a target's filter to a query — doc_type for a fixed slot, label
// for a custom family. Untyped like the rest of this file's supabase params:
// the query builder's type narrows per-call in a way a shared helper can't
// usefully express.
// eslint-disable-next-line @typescript-eslint/no-explicit-any
function byTarget(query: any, target: CardTarget): any {
  return isFixedTarget(target)
    ? query.eq("doc_type", target.docType)
    : query.eq("label", target.label);
}

// Resolves (and, the first time a rider is added to a custom family, mints)
// the doc_type that rider's own row for this target should use. A fixed
// slot is always its own literal; a custom family reuses whatever doc_type
// this rider's own matching-label row already has (so re-adding them never
// forks off a duplicate row), or mints a fresh "custom:<uuid>" otherwise.
async function resolveCardDocType(
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  supabaseAdmin: any,
  companyId: string,
  riderId: string,
  target: CardTarget,
): Promise<string> {
  if (isFixedTarget(target)) return target.docType;
  const { data: existing } = await supabaseAdmin
    .from("rider_documents")
    .select("doc_type")
    .eq("company_id", companyId)
    .eq("rider_id", riderId)
    .eq("label", target.label)
    .maybeSingle();
  return existing?.doc_type ?? newCustomDocType();
}

interface RowError {
  rowNumber: number;
  message: string;
}

// operating_cards_access and its three sub-toggles (upload/export/delete)
// only ever exist on a staff account's user_roles row — a real company
// admin or the super admin has no such row and so no way to be personally
// restricted here (same model checkIsAdmin uses: these only apply when
// isStaff). Mirrors the "role === 'user'" gate every other feature's
// resolve*Company helper already uses (see resolveDocumentsCompany,
// resolveReportsCompany) — without this, a staff member denied operating
// cards access (or just its delete/upload sub-permission) could still call
// these functions directly and bypass both the page gate and the UI that
// hides the corresponding buttons.
async function assertOperatingCardsAccess(
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  supabase: any,
  userId: string,
  extra?: "upload" | "delete",
) {
  const { data: role } = await supabase.rpc("get_member_role", { _user_id: userId });
  if (role !== "user") return;
  const { data: access } = await supabase.rpc("get_member_operating_cards_access", {
    _user_id: userId,
  });
  if (!access) throw new Error("غير مصرح: ليس لديك صلاحية الوصول لكروت التشغيل");
  if (extra === "upload") {
    const { data: uploadAccess } = await supabase.rpc("get_member_operating_cards_upload_access", {
      _user_id: userId,
    });
    if (!uploadAccess) throw new Error("غير مصرح: ليس لديك صلاحية رفع شيت كروت التشغيل");
  }
  if (extra === "delete") {
    const { data: deleteAccess } = await supabase.rpc("get_member_operating_cards_delete_access", {
      _user_id: userId,
    });
    if (!deleteAccess) throw new Error("غير مصرح: ليس لديك صلاحية حذف كرت التشغيل");
  }
}

// Every distinct custom "كرت تشغيل <name>" family currently in use anywhere
// in the company — lets the bulk-upload dialog and the list page offer them
// as a target the same way the one fixed slot is offered, without the admin
// having to retype the exact label. A family only shows up here once at
// least one rider already has a document named that way (via the regular
// "add document" flow) — this never invents a new one on its own.
export const listCustomOperatingCardLabels = createServerFn({ method: "GET" })
  .middleware([requireSupabaseAuth])
  .handler(async ({ context }) => {
    const { supabase, userId } = context;
    const companyId = await resolveDocumentsCompany(supabase, userId, false);
    await assertOperatingCardsAccess(supabase, userId);

    const rows = await fetchAllRows<{ label: string | null }>(({ from, to }) =>
      supabase
        .from("rider_documents")
        .select("label")
        .eq("company_id", companyId)
        .or(operatingCardLabelOrFilter())
        .order("id", { ascending: true })
        .range(from, to),
    );
    return [...new Set(rows.map((r) => r.label?.trim()).filter((l): l is string => !!l))].sort(
      (a, b) => a.localeCompare(b, "ar"),
    );
  });

// Bulk-assigns operating cards from a spreadsheet: card number + the
// rider's Iqama number + an optional plate number/expiry date, one row per
// rider. No file is attached here — that's uploaded once per card number
// afterward, from the Operating Cards page (see uploadOperatingCardFile),
// so three riders sharing one card don't need the same file uploaded three
// times. Same raw headers+rows+detected-columns shape the roster upload
// sends — parsing/validation happens here, not in the browser.
const RowSchema = z.record(z.string(), z.unknown());
const BulkInput = z.object({
  target: CardTargetSchema,
  headers: z.array(z.string()),
  iqamaColumn: z.string().nullable(),
  cardNumberColumn: z.string(),
  plateNumberColumn: z.string().nullable(),
  expiryDateColumn: z.string().nullable(),
  rows: z.array(RowSchema),
});

export const bulkAssignOperatingCards = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d: unknown) => BulkInput.parse(d))
  .handler(async ({ data, context }) => {
    const { supabase, userId } = context;
    const companyId = await resolveDocumentsCompany(supabase, userId, true);
    await assertOperatingCardsAccess(supabase, userId, "upload");
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");

    // Every rider referenced, resolved by Iqama number against the full
    // company (service role — a bulk sheet can legitimately span more area
    // than the caller's own allowed_areas can currently SELECT, and a
    // missing match has to be reported either way). Unpaginated, this would
    // silently miss riders past PostgREST's default row cap for a large
    // roster — their rows in the sheet would wrongly report as "rider not
    // found" instead of actually assigning the card.
    const ridersRaw = await fetchAllRows<{
      id: string;
      iqama_number: string | null;
      area: string | null;
      rider_name: string | null;
    }>(({ from, to }) =>
      supabaseAdmin
        .from("riders")
        .select("id, iqama_number, area, rider_name")
        .eq("company_id", companyId)
        .is("deleted_at", null)
        .order("id", { ascending: true })
        .range(from, to),
    );
    const riderByIqama = new Map(
      ridersRaw.filter((r) => r.iqama_number).map((r) => [r.iqama_number as string, r]),
    );

    interface ResolvedRow {
      rowNumber: number;
      riderId: string;
      riderName: string | null;
      area: string | null;
      cardNumber: string;
      plateNumber: string | null;
      expiryDate: string | null;
    }
    const resolved: ResolvedRow[] = [];
    const rowErrors: RowError[] = [];
    data.rows.forEach((row, i) => {
      // Row 1 is the header in every spreadsheet tool, so the first data
      // row is 2 — matches what the admin sees if they open the file.
      const rowNumber = i + 2;
      const iqama = cellText(row, data.iqamaColumn);
      const cardNumberRaw = cellText(row, data.cardNumberColumn);
      // A fully blank row (common at the end of a sheet) is skipped
      // silently rather than reported as an error.
      if (!iqama && !cardNumberRaw) return;

      if (!iqama || !looksLikeIdentifier(iqama)) {
        rowErrors.push({ rowNumber, message: "رقم الإقامة فاضي أو غير صحيح" });
        return;
      }
      if (!cardNumberRaw || !isValidOperatingCardNumber(cardNumberRaw)) {
        rowErrors.push({
          rowNumber,
          message: `رقم كرت التشغيل "${cardNumberRaw ?? ""}" غير صحيح — لازم يكون بالشكل 38-00000000`,
        });
        return;
      }
      const plateNumberRaw = cellText(row, data.plateNumberColumn);
      if (!plateNumberRaw) {
        rowErrors.push({ rowNumber, message: "رقم اللوحة فاضي" });
        return;
      }
      const expiryRaw = cellText(row, data.expiryDateColumn);
      let expiryDate: string | null = null;
      if (expiryRaw) {
        expiryDate = normalizeSheetDateToIso(expiryRaw);
        if (!expiryDate || !isValidExpiryDate(expiryDate)) {
          rowErrors.push({
            rowNumber,
            message: `تاريخ الانتهاء "${expiryRaw}" مش مفهوم — استخدم الشكل يوم/شهر/سنة`,
          });
          return;
        }
      }

      const rider = riderByIqama.get(iqama);
      if (!rider) {
        rowErrors.push({ rowNumber, message: `رقم الإقامة "${iqama}" غير موجود عندك في النظام` });
        return;
      }
      resolved.push({
        rowNumber,
        riderId: rider.id,
        riderName: rider.rider_name,
        area: rider.area,
        cardNumber: cardNumberRaw.trim(),
        plateNumber: plateNumberRaw,
        expiryDate,
      });
    });

    if (resolved.length === 0 && rowErrors.length === 0) {
      throw new Error("الملف فاضي أو الأعمدة مش متعرّف عليها");
    }
    if (rowErrors.length > 0) {
      rowErrors.sort((a, b) => a.rowNumber - b.rowNumber);
      throw new Error(rowErrors.map((e) => `الصف ${e.rowNumber}: ${e.message}`).join("\n"));
    }

    // Cross-row + existing-data validation: the same 3-riders-per-card,
    // same-area rule as a single manual upload (assertOperatingCardAssignment
    // in documents.functions.ts), just evaluated for the whole sheet at once
    // against the full company (not RLS-limited), since a conflict in an
    // area the caller can't even see still has to block the import.
    const { data: existingRaw } = await byTarget(
      supabaseAdmin
        .from("rider_documents")
        .select("rider_id, card_number")
        .eq("company_id", companyId)
        .not("card_number", "is", null),
      data.target,
    );
    const riderById = new Map((ridersRaw ?? []).map((r) => [r.id, r]));

    // Every operating-card row of every type (main slot + extra "كرت تشغيل
    // ..." documents) — the 3-rider limit counts the card number as a whole.
    const allCardRows = (
      await fetchAllRows<{
        rider_id: string;
        card_number: string | null;
        doc_type: string;
        label: string | null;
      }>(({ from, to }) =>
        supabaseAdmin
          .from("rider_documents")
          .select("rider_id, card_number, doc_type, label")
          .eq("company_id", companyId)
          .not("card_number", "is", null)
          .order("id", { ascending: true })
          .range(from, to),
      )
    ).filter((r) => isOperatingCardDocType(r.doc_type, r.label));
    const isTargetRow = (r: { doc_type: string; label: string | null }) =>
      isFixedTarget(data.target)
        ? r.doc_type === data.target.docType
        : r.label?.trim() === data.target.label;

    // A rider moving to a different card in this same sheet no longer
    // counts toward their old card's group.
    const newCardByRider = new Map(resolved.map((r) => [r.riderId, r.cardNumber]));

    const groupErrors: RowError[] = [];
    const cardNumbers = new Set(resolved.map((r) => r.cardNumber));
    for (const cardNumber of cardNumbers) {
      const memberIds = new Set<string>();
      for (const e of existingRaw ?? []) {
        if (e.card_number !== cardNumber) continue;
        const movingTo = newCardByRider.get(e.rider_id);
        if (movingTo && movingTo !== cardNumber) continue;
        memberIds.add(e.rider_id);
      }
      for (const r of resolved) {
        if (r.cardNumber === cardNumber) memberIds.add(r.riderId);
      }

      const members = [...memberIds].map((id) => {
        const sheetRow = resolved.find((r) => r.riderId === id && r.cardNumber === cardNumber);
        const existing = riderById.get(id);
        return {
          id,
          name: sheetRow?.riderName ?? existing?.rider_name ?? "مندوب بدون اسم",
          area: (sheetRow?.area ?? existing?.area ?? null)?.trim() || "بدون منطقة",
        };
      });

      const firstRowForCard = resolved.find((r) => r.cardNumber === cardNumber)!.rowNumber;

      // Places on this number before and after the sheet, every type
      // together (main + extra documents), one per document — the same person
      // on two types takes two places. A rider's existing place of this
      // sheet's type is replaced, not added to; one leaving for another card
      // of this type no longer counts here.
      const placeKey = (riderId: string, slot: string) => `${riderId}|${slot}`;
      const slotOf = (r: { doc_type: string; label: string | null }) =>
        looksLikeOperatingCardLabel(r.label) ? `label:${r.label!.trim()}` : r.doc_type;
      const targetSlot = isFixedTarget(data.target)
        ? data.target.docType
        : `label:${data.target.label.trim()}`;
      const placesBefore = new Set<string>();
      for (const e of allCardRows) {
        if (e.card_number !== cardNumber) continue;
        placesBefore.add(placeKey(e.rider_id, slotOf(e)));
      }
      const placesAfter = new Set<string>();
      for (const e of allCardRows) {
        if (e.card_number !== cardNumber) continue;
        const movingTo = newCardByRider.get(e.rider_id);
        if (isTargetRow(e) && movingTo && movingTo !== cardNumber) continue;
        placesAfter.add(placeKey(e.rider_id, slotOf(e)));
      }
      for (const r of resolved) {
        if (r.cardNumber === cardNumber) placesAfter.add(placeKey(r.riderId, targetSlot));
      }
      // More than 3 already (older data) is left alone as long as the sheet
      // doesn't add a place to it.
      if (placesAfter.size > 3 && placesAfter.size > placesBefore.size) {
        const names = [...new Set([...placesAfter].map((k) => k.split("|")[0]))]
          .map((id) => riderById.get(id)?.rider_name?.trim() || "مندوب بدون اسم")
          .join("، ");
        groupErrors.push({
          rowNumber: firstRowForCard,
          message: `كرت التشغيل رقم ${cardNumber} هيبقى عليه ${placesAfter.size} (الحد الأقصى 3 على الكرت الأساسي والإضافي مع بعض) — ${names}`,
        });
        continue;
      }

      const areas = new Set(members.map((m) => m.area));
      if (areas.size > 1) {
        groupErrors.push({
          rowNumber: firstRowForCard,
          message: `كرت التشغيل رقم ${cardNumber} هيبقى معاه مناديب من مناطق مختلفة: ${members
            .map((m) => `${m.name} (${m.area})`)
            .join("، ")} — لازم يكونوا في نفس المنطقة`,
        });
      }
    }

    if (groupErrors.length > 0) {
      groupErrors.sort((a, b) => a.rowNumber - b.rowNumber);
      throw new Error(groupErrors.map((e) => `الصف ${e.rowNumber}: ${e.message}`).join("\n"));
    }

    // A custom family's doc_type is per-rider — reuse whatever this rider's
    // own row with this exact label already has (resolved in one batched
    // query, not per-row, since a sheet can carry hundreds of rows), or mint
    // a fresh one the first time they're on this card family.
    const target = data.target;
    const docTypeByRider = new Map<string, string>();
    if (!isFixedTarget(target)) {
      const uniqueRiderIds = [...new Set(resolved.map((r) => r.riderId))];
      const { data: existingCustomRows } = await supabaseAdmin
        .from("rider_documents")
        .select("rider_id, doc_type")
        .eq("company_id", companyId)
        .eq("label", target.label)
        .in("rider_id", uniqueRiderIds);
      for (const row of existingCustomRows ?? []) docTypeByRider.set(row.rider_id, row.doc_type);
      for (const riderId of uniqueRiderIds) {
        if (!docTypeByRider.has(riderId)) docTypeByRider.set(riderId, newCustomDocType());
      }
    }

    // Writes go through the caller's own request-scoped client, not the
    // service role — RLS still gates a restricted staff member to their
    // allowed_areas here, same as every other rider_documents write.
    // storage_path/file_name are deliberately left out of the upsert payload
    // so an already-uploaded file is never touched by this.
    const payload = resolved.map((r) => ({
      company_id: companyId,
      rider_id: r.riderId,
      doc_type: isFixedTarget(target) ? target.docType : docTypeByRider.get(r.riderId)!,
      label: isFixedTarget(target) ? null : target.label,
      card_number: r.cardNumber,
      plate_number: r.plateNumber,
      expiry_date: r.expiryDate,
    }));
    const CHUNK = 300;
    for (let i = 0; i < payload.length; i += CHUNK) {
      const { error } = await supabase
        .from("rider_documents")
        .upsert(payload.slice(i, i + CHUNK), { onConflict: "rider_id,doc_type" });
      if (error) throw new Error(error.message);
    }

    // A card number that was sitting in the unassigned-cards list now has
    // riders: they inherit its file (and plate/expiry where the sheet left
    // them blank), and it leaves that list.
    await absorbStockCards(supabaseAdmin, companyId, [...cardNumbers]);

    return { ok: true, count: resolved.length };
  });

// Uploads (or replaces) the one file a card number shares across every
// rider assigned to it, plus its plate number/expiry date — set once at the
// group level instead of once per rider. The file itself is already in
// storage by the time this runs, same pattern as uploadRiderDocument. A
// card can sit unfinished with no expiry while it only has a number
// assigned (e.g. from a bulk sheet), but actually attaching its file
// completes it — a valid expiry is required from this point on, enforced
// here too (not just client-side) since this is the one call that actually
// turns a pending card into a real document.
const GroupFileInput = z.object({
  target: CardTargetSchema,
  cardNumber: z.string().trim().min(1),
  storagePath: z.string().min(1),
  fileName: z.string().min(1),
  expiryDate: z.string(),
});

export const uploadOperatingCardFile = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d: unknown) => GroupFileInput.parse(d))
  .handler(async ({ data, context }) => {
    const { supabase, userId } = context;
    const companyId = await resolveDocumentsCompany(supabase, userId, true);
    await assertOperatingCardsAccess(supabase, userId);

    if (!isValidExpiryDate(data.expiryDate)) {
      throw new Error("تاريخ الانتهاء غير صحيح");
    }

    const prevResult: { data: { storage_path: string | null }[] | null } = await byTarget(
      supabase
        .from("rider_documents")
        .select("storage_path")
        .eq("company_id", companyId)
        .eq("card_number", data.cardNumber),
      data.target,
    );
    const prevRows = prevResult.data;
    const prevPaths = [...new Set((prevRows ?? []).map((r) => r.storage_path).filter(Boolean))];

    const { data: updated, error } = await byTarget(
      supabase
        .from("rider_documents")
        .update({
          storage_path: data.storagePath,
          file_name: data.fileName,
          expiry_date: data.expiryDate,
          uploaded_at: new Date().toISOString(),
        })
        .eq("company_id", companyId)
        .eq("card_number", data.cardNumber),
      data.target,
    ).select("id");
    if (error) throw new Error(error.message);
    if (!updated || updated.length === 0) throw new Error("رقم الكرت ده مش مرتبط بأي مندوب");

    const oldOnly = prevPaths.filter((p) => p !== data.storagePath) as string[];
    if (oldOnly.length > 0) {
      const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
      await supabaseAdmin.storage.from("rider-documents").remove(oldOnly);
    }

    return { ok: true, updated: updated.length };
  });

// Edits a card's plate number/expiry date, and optionally its card number
// itself, without touching its file.
const GroupMetaInput = z.object({
  target: CardTargetSchema,
  cardNumber: z.string().trim().min(1),
  plateNumber: z.string().trim().max(20).nullable(),
  expiryDate: z.string().nullable(),
  // Present only when the admin is renumbering the whole group — every
  // rider currently on `cardNumber` moves to this new number together.
  newCardNumber: z.string().trim().nullable().optional(),
  // Apply to the card number under EVERY operating-card type at once (the
  // main slot and any extra "كرت تشغيل ..." document) — what the Operating
  // Cards page does, since it shows them as one card. Done in one update so
  // a renumber can never leave the card split across two numbers.
  allTypes: z.boolean().optional(),
});

export const updateOperatingCardGroup = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d: unknown) => GroupMetaInput.parse(d))
  .handler(async ({ data, context }) => {
    const { supabase, userId } = context;
    const companyId = await resolveDocumentsCompany(supabase, userId, true);
    await assertOperatingCardsAccess(supabase, userId);
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");

    if (data.expiryDate && !isValidExpiryDate(data.expiryDate)) {
      throw new Error("تاريخ الانتهاء غير صحيح");
    }
    const plateNumber = data.plateNumber?.trim() || null;
    if (!plateNumber) throw new Error("لازم إدخال رقم اللوحة");

    // Every operating-card row on a card number, of any type.
    const cardRowsOn = async (cardNumber: string) => {
      const { data: rows } = await supabaseAdmin
        .from("rider_documents")
        .select("id, rider_id, doc_type, label")
        .eq("company_id", companyId)
        .eq("card_number", cardNumber);
      return (rows ?? []).filter((r) => isOperatingCardDocType(r.doc_type, r.label));
    };

    // The rows this call changes.
    const scopeRows = data.allTypes
      ? await cardRowsOn(data.cardNumber)
      : ((
          (await byTarget(
            supabaseAdmin
              .from("rider_documents")
              .select("id, rider_id, doc_type, label")
              .eq("company_id", companyId)
              .eq("card_number", data.cardNumber),
            data.target,
          )) as { data: { id: string; rider_id: string }[] | null }
        ).data ?? []);
    if (scopeRows.length === 0) throw new Error("رقم الكرت ده مش مرتبط بأي مندوب");

    const newCardNumber = data.newCardNumber?.trim() || null;
    const isRenumbering = !!newCardNumber && newCardNumber !== data.cardNumber;

    if (isRenumbering) {
      if (!isValidOperatingCardNumber(newCardNumber!)) {
        throw new Error(`رقم كرت التشغيل لازم يكون بالشكل ${OPERATING_CARD_NUMBER_FORMAT} بالظبط`);
      }
      const movingIds = [...new Set(scopeRows.map((r) => r.rider_id))];
      // Documents already on the new number, any type — each is one place.
      const onNewRows = await cardRowsOn(newCardNumber!);
      const onNewIds = [...new Set(onNewRows.map((r) => r.rider_id))].filter(
        (id) => !movingIds.includes(id),
      );

      const { data: allRidersRaw } = await supabaseAdmin
        .from("riders")
        .select("id, rider_name, area")
        .in("id", [...movingIds, ...onNewIds]);
      const riderById = new Map(
        (allRidersRaw ?? []).map((r) => [
          r.id,
          r as { rider_name: string | null; area: string | null },
        ]),
      );
      const namesOf = (ids: string[]) =>
        ids.map((id) => riderById.get(id)?.rider_name?.trim() || "مندوب بدون اسم").join("، ");

      // The limit is 3 people on a card number, main + extra together. A
      // card that already has more (older data) can still be renumbered
      // onto a free number — it just can't be merged into another card.
      if (onNewRows.length > 0 && onNewRows.length + scopeRows.length > 3) {
        throw new Error(
          `كرت التشغيل رقم ${newCardNumber} هيبقى عليه ${onNewRows.length + scopeRows.length} (الحد الأقصى 3 على الكرت الأساسي والإضافي مع بعض) — مستخدم حاليًا مع: ${namesOf([...new Set(onNewRows.map((r) => r.rider_id))])}`,
        );
      }
      if (onNewIds.length > 0) {
        const groupArea = riderById.get(movingIds[0])?.area?.trim() || "بدون منطقة";
        const mismatched = onNewIds.filter(
          (id) => (riderById.get(id)?.area?.trim() || "بدون منطقة") !== groupArea,
        );
        if (mismatched.length > 0) {
          const otherArea = riderById.get(mismatched[0])?.area?.trim() || "بدون منطقة";
          throw new Error(
            `كرت التشغيل رقم ${newCardNumber} مستخدم بالفعل في منطقة "${otherArea}" مع: ${namesOf(mismatched)} — لازم يكونوا في نفس المنطقة`,
          );
        }
      }
    }

    // Written through the caller's own client so RLS (a staff member's
    // allowed areas) still applies, limited to exactly the rows above.
    const { data: updated, error } = await supabase
      .from("rider_documents")
      .update({
        plate_number: plateNumber,
        expiry_date: data.expiryDate,
        ...(isRenumbering ? { card_number: newCardNumber } : {}),
      })
      .eq("company_id", companyId)
      .in(
        "id",
        scopeRows.map((r) => r.id),
      )
      .select("id");
    if (error) throw new Error(error.message);
    if (!updated || updated.length === 0) throw new Error("رقم الكرت ده مش مرتبط بأي مندوب");

    return { ok: true, updated: updated.length };
  });

// A rider's card form (stored as vehicle_registration — see the merge
// migration) only ever got onto their documents because they were on a
// card, so once they're off every operating card entirely (removed from
// one, or their whole group deleted), it no longer represents anything and
// leaves with the card. A rider still on another card — either fixed
// (operating_card vs. operating_card_extra) or a custom "كرت تشغيل..."
// family — keeps their form, since it may still belong to that other one.
async function cleanupOrphanedCardForm(
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  supabase: any,
  companyId: string,
  riderId: string,
) {
  const { data: remaining } = await supabase
    .from("rider_documents")
    .select("doc_type, label")
    .eq("rider_id", riderId)
    .eq("company_id", companyId)
    .not("card_number", "is", null);
  if (
    (remaining ?? []).some((d: { doc_type: string; label: string | null }) =>
      isOperatingCardDocType(d.doc_type, d.label),
    )
  ) {
    return;
  }

  const { data: formRow } = await supabase
    .from("rider_documents")
    .select("id, storage_path")
    .eq("rider_id", riderId)
    .eq("company_id", companyId)
    .eq("doc_type", "vehicle_registration")
    .maybeSingle();
  if (!formRow) return;

  const { error } = await supabase.from("rider_documents").delete().eq("id", formRow.id);
  if (error) throw new Error(error.message);
  if (formRow.storage_path) {
    await deleteDocumentFileIfOrphaned(supabase, companyId, formRow.storage_path, formRow.id);
  }
}

// Deletes the whole card group at once: every rider linked to this card
// number loses that document slot entirely (same end state as deleting
// their own document one by one in documents.tsx), plus the shared file
// itself is removed from storage.
const GroupDeleteInput = z.object({
  target: CardTargetSchema,
  cardNumber: z.string().trim().min(1),
});

export const deleteOperatingCardGroup = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d: unknown) => GroupDeleteInput.parse(d))
  .handler(async ({ data, context }) => {
    const { supabase, userId } = context;
    const companyId = await resolveDocumentsCompany(supabase, userId, true);
    await assertOperatingCardsAccess(supabase, userId, "delete");

    const existingResult: { data: { rider_id: string; storage_path: string | null }[] | null } =
      await byTarget(
        supabase
          .from("rider_documents")
          .select("rider_id, storage_path")
          .eq("company_id", companyId)
          .eq("card_number", data.cardNumber),
        data.target,
      );
    const existing = existingResult.data;

    const { data: deleted, error } = await byTarget(
      supabase
        .from("rider_documents")
        .delete()
        .eq("company_id", companyId)
        .eq("card_number", data.cardNumber),
      data.target,
    ).select("id");
    if (error) throw new Error(error.message);
    if (!deleted || deleted.length === 0) throw new Error("رقم الكرت ده مش مرتبط بأي مندوب");

    const paths = [
      ...new Set((existing ?? []).map((r) => r.storage_path).filter(Boolean)),
    ] as string[];
    if (paths.length > 0) {
      const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
      await supabaseAdmin.storage.from("rider-documents").remove(paths);
    }

    for (const r of existing ?? []) {
      await cleanupOrphanedCardForm(supabase, companyId, r.rider_id);
    }

    return { ok: true, deleted: deleted.length };
  });

// Detaches a single rider from a card they share with others, without
// touching the card for anyone else on it — the inverse of
// addRiderToOperatingCard below. Their own row is removed entirely (same end
// state as deleting that document from the Documents page), but the shared
// file is only removed from storage once no other rider on the card still
// points at it.
const RemoveRiderInput = z.object({
  target: CardTargetSchema,
  cardNumber: z.string().trim().min(1),
  riderId: z.string().uuid(),
});

export const removeRiderFromOperatingCard = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d: unknown) => RemoveRiderInput.parse(d))
  .handler(async ({ data, context }) => {
    const { supabase, userId } = context;
    const companyId = await resolveDocumentsCompany(supabase, userId, true);
    await assertOperatingCardsAccess(supabase, userId, "delete");

    const { data: existing } = await byTarget(
      supabase
        .from("rider_documents")
        .select("id, storage_path, file_name, card_number, plate_number, expiry_date")
        .eq("rider_id", data.riderId)
        .eq("company_id", companyId),
      data.target,
    ).maybeSingle();
    if (!existing || existing.card_number !== data.cardNumber) {
      throw new Error("المندوب غير مرتبط بهذا الكرت");
    }

    const { error } = await supabase.from("rider_documents").delete().eq("id", existing.id);
    if (error) throw new Error(error.message);

    // The card's last rider just left: keep the card itself (number, plate,
    // expiry, file) in the unassigned-cards list instead of losing it, so it
    // can be handed to someone else later.
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
    const { count: remaining } = await supabaseAdmin
      .from("rider_documents")
      .select("id", { count: "exact", head: true })
      .eq("company_id", companyId)
      .eq("card_number", data.cardNumber);
    let keptInStock = false;
    if ((remaining ?? 0) === 0) {
      const { error: stockErr } = await stockTable(supabaseAdmin).upsert(
        {
          company_id: companyId,
          card_number: data.cardNumber,
          plate_number: existing.plate_number,
          expiry_date: existing.expiry_date,
          storage_path: existing.storage_path,
          file_name: existing.file_name,
          created_by: userId,
        },
        { onConflict: "company_id,card_number" },
      );
      keptInStock = !stockErr;
    }

    if (existing.storage_path && !keptInStock) {
      await deleteDocumentFileIfOrphaned(supabase, companyId, existing.storage_path, existing.id);
    }

    await cleanupOrphanedCardForm(supabase, companyId, data.riderId);

    return { ok: true };
  });

// Adds an existing rider onto a card that already has 1-2 riders on it,
// inheriting whatever file/plate/expiry the card already carries — the same
// same-area/max-3 rule as every other card assignment path is enforced via
// assertOperatingCardAssignment (service role, company-wide), and a rider
// already sitting on a DIFFERENT card of this same doc_type is rejected
// rather than silently moved (they'd have to be removed from it first).
const AddRiderInput = z.object({
  target: CardTargetSchema,
  cardNumber: z.string().trim().min(1),
  riderId: z.string().uuid(),
});

export const addRiderToOperatingCard = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d: unknown) => AddRiderInput.parse(d))
  .handler(async ({ data, context }) => {
    const { supabase, userId } = context;
    const companyId = await resolveDocumentsCompany(supabase, userId, true);
    await assertOperatingCardsAccess(supabase, userId);
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");

    const { data: rider } = await supabase
      .from("riders")
      .select("id, area")
      .eq("id", data.riderId)
      .eq("company_id", companyId)
      .maybeSingle();
    if (!rider) throw new Error("المندوب غير موجود");

    const riderDocType = await resolveCardDocType(
      supabaseAdmin,
      companyId,
      data.riderId,
      data.target,
    );

    const { data: existingRow } = await byTarget(
      supabase
        .from("rider_documents")
        .select("card_number")
        .eq("rider_id", data.riderId)
        .eq("company_id", companyId),
      data.target,
    ).maybeSingle();
    if (existingRow?.card_number && existingRow.card_number !== data.cardNumber) {
      throw new Error("المندوب مرتبط بالفعل بكرت تشغيل تاني من نفس النوع — لازم يتشال منه الأول");
    }

    await assertOperatingCardAssignment(
      companyId,
      data.riderId,
      rider.area,
      riderDocType,
      data.cardNumber,
      isFixedTarget(data.target) ? null : data.target.label,
    );

    const groupRowResult: {
      data:
        | {
            rider_id: string;
            storage_path: string | null;
            file_name: string | null;
            expiry_date: string | null;
            plate_number: string | null;
            uploaded_at: string | null;
          }[]
        | null;
    } = await byTarget(
      supabase
        .from("rider_documents")
        .select("rider_id, storage_path, file_name, expiry_date, plate_number, uploaded_at")
        .eq("company_id", companyId)
        .eq("card_number", data.cardNumber),
      data.target,
    );
    const groupRow = groupRowResult.data;

    // The card's first rider: its details come from the unassigned-cards
    // list (where it was registered without anyone on it) instead.
    let stock: StockRow | null = null;
    if (!groupRow || groupRow.length === 0) {
      const { data: stockRow } = await stockTable(supabaseAdmin)
        .select(await stockColumns(supabaseAdmin))
        .eq("company_id", companyId)
        .eq("card_number", data.cardNumber)
        .maybeSingle();
      stock = (stockRow as StockRow | null) ?? null;
    }
    const source = groupRow?.[0] ?? stock;

    const { error } = await supabase.from("rider_documents").upsert(
      {
        company_id: companyId,
        rider_id: data.riderId,
        doc_type: riderDocType,
        label: isFixedTarget(data.target) ? null : data.target.label,
        card_number: data.cardNumber,
        storage_path: source?.storage_path ?? null,
        file_name: source?.file_name ?? null,
        expiry_date: source?.expiry_date ?? null,
        plate_number: source?.plate_number ?? null,
        uploaded_at: groupRow?.[0]?.uploaded_at ?? new Date().toISOString(),
      },
      { onConflict: "rider_id,doc_type" },
    );
    if (error) throw new Error(error.message);

    if (stock) {
      await stockTable(supabaseAdmin).delete().eq("id", stock.id);
    }

    // The group's form isn't keyed by card_number — it's just another
    // rider_documents row (doc_type vehicle_registration), one per rider
    // already on the card — so a newly added rider doesn't inherit it
    // automatically the way the card's own file/expiry above does. If any
    // current member of the group already has one, give the new rider the
    // same file, same as EditCardFormDialog would if it were re-run for the
    // whole group right now. Skips a rider who already has their own
    // vehicle_registration (never overwrites a file they uploaded
    // themselves, independent of any card).
    const groupRiderIds = (groupRow ?? []).map((r) => r.rider_id);
    if (groupRiderIds.length > 0) {
      const { data: existingForm } = await supabase
        .from("rider_documents")
        .select("storage_path, file_name")
        .eq("company_id", companyId)
        .eq("doc_type", "vehicle_registration")
        .in("rider_id", groupRiderIds)
        .not("storage_path", "is", null)
        .limit(1)
        .maybeSingle();
      const { data: riderOwnForm } = await supabase
        .from("rider_documents")
        .select("storage_path")
        .eq("company_id", companyId)
        .eq("doc_type", "vehicle_registration")
        .eq("rider_id", data.riderId)
        .maybeSingle();
      if (existingForm?.storage_path && !riderOwnForm?.storage_path) {
        const { error: formErr } = await supabase.from("rider_documents").upsert(
          {
            company_id: companyId,
            rider_id: data.riderId,
            doc_type: "vehicle_registration",
            storage_path: existingForm.storage_path,
            file_name: existingForm.file_name,
            expiry_date: null,
            needs_expiry: false,
            card_number: null,
            plate_number: null,
            uploaded_at: new Date().toISOString(),
          },
          { onConflict: "rider_id,doc_type" },
        );
        if (formErr) throw new Error(formErr.message);
      }
    }

    return { ok: true };
  });

// Uploads the operating card's form (stored as vehicle_registration — it's
// the same physical document, not a separate slot) for every rider sharing
// one card group at once, from the Operating Cards page itself — the same
// "upload once, apply to the whole group" convenience as the card file/
// expiry, even though this form has no card number or expiry of its own
// (it's a plain no-expiry document, just like personal_photo).
const CardFormInput = z.object({
  riderIds: z.array(z.string().uuid()).min(1),
  storagePath: z.string().min(1),
  fileName: z.string().min(1),
});

export const uploadOperatingCardForm = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d: unknown) => CardFormInput.parse(d))
  .handler(async ({ data, context }) => {
    const { supabase, userId } = context;
    const companyId = await resolveDocumentsCompany(supabase, userId, true);
    await assertOperatingCardsAccess(supabase, userId);

    const { data: riders } = await supabase
      .from("riders")
      .select("id")
      .eq("company_id", companyId)
      .in("id", data.riderIds);
    const validRiderIds = new Set((riders ?? []).map((r) => r.id));
    if (validRiderIds.size === 0) throw new Error("المندوبين غير موجودين");

    const { data: prevRows } = await supabase
      .from("rider_documents")
      .select("storage_path")
      .eq("company_id", companyId)
      .eq("doc_type", "vehicle_registration")
      .in("rider_id", [...validRiderIds]);
    const prevPaths = [
      ...new Set((prevRows ?? []).map((r) => r.storage_path).filter(Boolean)),
    ] as string[];

    const payload = [...validRiderIds].map((riderId) => ({
      company_id: companyId,
      rider_id: riderId,
      doc_type: "vehicle_registration",
      storage_path: data.storagePath,
      file_name: data.fileName,
      expiry_date: null,
      needs_expiry: false,
      card_number: null,
      plate_number: null,
      uploaded_at: new Date().toISOString(),
    }));
    const { error } = await supabase
      .from("rider_documents")
      .upsert(payload, { onConflict: "rider_id,doc_type" });
    if (error) throw new Error(error.message);

    const oldOnly = prevPaths.filter((p) => p !== data.storagePath);
    if (oldOnly.length > 0) {
      const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
      await supabaseAdmin.storage.from("rider-documents").remove(oldOnly);
    }

    return { ok: true, updated: validRiderIds.size };
  });

// ============================================================
// Unassigned cards (operating_card_stock).
//
// A card registered with its number, plate, expiry and file but nobody on it
// yet. Its first rider (addRiderToOperatingCard, or a bulk sheet) takes over
// its details and it leaves this list; removing a card's last rider puts it
// back here. The table is only reachable through these functions (service
// role, RLS on with no policies), so every one of them checks the caller's
// company, the plan and the operating-cards permission first.
// ============================================================

interface StockRow {
  id: string;
  card_number: string;
  label: string | null;
  plate_number: string | null;
  expiry_date: string | null;
  storage_path: string | null;
  file_name: string | null;
  created_at: string;
}
const STOCK_COLUMNS =
  "id, card_number, label, plate_number, expiry_date, storage_path, file_name, created_at";

// Whether the card type column is there yet (it's added by a later
// migration than the table itself). Checked once, then remembered briefly so
// the page picks it up soon after the migration runs.
let stockHasLabel: { value: boolean; at: number } | null = null;
// eslint-disable-next-line @typescript-eslint/no-explicit-any
async function stockLabelColumnExists(supabaseAdmin: any): Promise<boolean> {
  if (stockHasLabel && Date.now() - stockHasLabel.at < 60_000) return stockHasLabel.value;
  const { error } = await supabaseAdmin.from("operating_card_stock").select("label").limit(1);
  const value = !error || error.code !== "42703";
  stockHasLabel = { value, at: Date.now() };
  return value;
}
// eslint-disable-next-line @typescript-eslint/no-explicit-any
async function stockColumns(supabaseAdmin: any): Promise<string> {
  return (await stockLabelColumnExists(supabaseAdmin))
    ? STOCK_COLUMNS
    : STOCK_COLUMNS.replace("label, ", "");
}

// Not in the generated Supabase types yet, so kept untyped in one place.
// eslint-disable-next-line @typescript-eslint/no-explicit-any
function stockTable(supabaseAdmin: any): any {
  return supabaseAdmin.from("operating_card_stock");
}

async function resolveStockCompany(
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  supabase: any,
  userId: string,
  write: boolean,
  extra?: "delete",
) {
  const companyId = await resolveDocumentsCompany(supabase, userId, write);
  await assertOperatingCardsAccess(supabase, userId, extra);
  const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
  const { data: company } = await supabaseAdmin
    .from("companies")
    .select("plan_operating_cards_access")
    .eq("id", companyId)
    .maybeSingle();
  if (company && company.plan_operating_cards_access === false) {
    throw new Error("غير مصرح: باقة الشركة لا تتيح كروت التشغيل");
  }
  return { companyId, supabaseAdmin };
}

// Removes a stored file only once no rider document still points at it.
async function removeStockFileIfUnused(
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  supabaseAdmin: any,
  companyId: string,
  storagePath: string | null,
) {
  if (!storagePath) return;
  const { count } = await supabaseAdmin
    .from("rider_documents")
    .select("id", { count: "exact", head: true })
    .eq("company_id", companyId)
    .eq("storage_path", storagePath);
  if ((count ?? 0) === 0) {
    await supabaseAdmin.storage.from("rider-documents").remove([storagePath]);
  }
}

async function assertCardNumberFree(
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  supabaseAdmin: any,
  companyId: string,
  cardNumber: string,
) {
  const { count } = await supabaseAdmin
    .from("rider_documents")
    .select("id", { count: "exact", head: true })
    .eq("company_id", companyId)
    .eq("card_number", cardNumber);
  if ((count ?? 0) > 0) {
    const { data: holders } = await supabaseAdmin
      .from("rider_documents")
      .select("riders(rider_name)")
      .eq("company_id", companyId)
      .eq("card_number", cardNumber);
    const names = [
      ...new Set(
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        (holders ?? []).map((h: any) => h.riders?.rider_name?.trim() || "مندوب بدون اسم"),
      ),
    ].join("، ");
    throw new Error(`كرت التشغيل رقم ${cardNumber} موجود بالفعل مع: ${names}`);
  }
  const { data: inStock } = await stockTable(supabaseAdmin)
    .select("id")
    .eq("company_id", companyId)
    .eq("card_number", cardNumber)
    .maybeSingle();
  if (inStock) throw new Error(`كرت التشغيل رقم ${cardNumber} موجود بالفعل في الكروت غير الموزعة`);
}

// Called after riders were put on these card numbers some other way (a bulk
// sheet): any of them still sitting in the unassigned list hands its file,
// plate and expiry to those riders (only where they have none) and leaves it.
async function absorbStockCards(
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  supabaseAdmin: any,
  companyId: string,
  cardNumbers: string[],
) {
  if (cardNumbers.length === 0) return;
  const { data: stockRows, error } = await stockTable(supabaseAdmin)
    .select(await stockColumns(supabaseAdmin))
    .eq("company_id", companyId)
    .in("card_number", cardNumbers);
  if (error || !stockRows) return;
  for (const s of stockRows as StockRow[]) {
    const fill = async (column: string, value: Record<string, unknown>) => {
      await supabaseAdmin
        .from("rider_documents")
        .update(value)
        .eq("company_id", companyId)
        .eq("card_number", s.card_number)
        .is(column, null);
    };
    if (s.storage_path) {
      await fill("storage_path", { storage_path: s.storage_path, file_name: s.file_name });
    }
    if (s.expiry_date) await fill("expiry_date", { expiry_date: s.expiry_date });
    if (s.plate_number) await fill("plate_number", { plate_number: s.plate_number });
    await stockTable(supabaseAdmin).delete().eq("id", s.id);
  }
}

export const listOperatingCardStock = createServerFn({ method: "GET" })
  .middleware([requireSupabaseAuth])
  .handler(async ({ context }) => {
    const { supabase, userId } = context;
    const { companyId, supabaseAdmin } = await resolveStockCompany(supabase, userId, false);
    const { data, error } = await stockTable(supabaseAdmin)
      .select(await stockColumns(supabaseAdmin))
      .eq("company_id", companyId)
      .order("card_number", { ascending: true });
    // Table not there yet (migration still pending): just no unassigned cards.
    if (error) return [] as StockRow[];
    return (data ?? []) as StockRow[];
  });

const StockCreateInput = z.object({
  cardNumber: z.string().trim().min(1),
  // null = the main operating card, otherwise an extra card type's name.
  label: z
    .string()
    .trim()
    .max(100)
    .refine(
      looksLikeOperatingCardLabel,
      `اسم الكرت المخصص لازم يبدأ بـ "${OPERATING_CARD_LABEL_PREFIX}" أو "${OPERATING_CARD_LABEL_PREFIX_EN}"`,
    )
    .nullable()
    .optional(),
  plateNumber: z.string().trim().min(1).max(20),
  expiryDate: z.string(),
  storagePath: z.string().min(1),
  fileName: z.string().min(1),
});

export const createOperatingCardStock = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d: unknown) => StockCreateInput.parse(d))
  .handler(async ({ data, context }) => {
    const { supabase, userId } = context;
    const { companyId, supabaseAdmin } = await resolveStockCompany(supabase, userId, true);

    if (!isValidOperatingCardNumber(data.cardNumber)) {
      throw new Error(`رقم كرت التشغيل لازم يكون بالشكل ${OPERATING_CARD_NUMBER_FORMAT} بالظبط`);
    }
    if (!isValidExpiryDate(data.expiryDate)) throw new Error("تاريخ الانتهاء غير صحيح");
    // The browser uploaded the file just before this call; it has to be in
    // this company's own folder.
    if (!data.storagePath.startsWith(`${companyId}/`)) throw new Error("مسار الملف غير صحيح");

    await assertCardNumberFree(supabaseAdmin, companyId, data.cardNumber);

    const label = data.label?.trim() || null;
    const hasLabelColumn = await stockLabelColumnExists(supabaseAdmin);
    if (label && !hasLabelColumn) {
      throw new Error(
        "الأنواع الإضافية في «إضافة كرت» لسه بتتفعل على قاعدة البيانات — استخدم «كرت التشغيل» الأساسي دلوقتي، أو جرّب النوع ده بعد شوية",
      );
    }
    const { error } = await stockTable(supabaseAdmin).insert({
      company_id: companyId,
      card_number: data.cardNumber,
      ...(hasLabelColumn ? { label } : {}),
      plate_number: data.plateNumber,
      expiry_date: data.expiryDate,
      storage_path: data.storagePath,
      file_name: data.fileName,
      created_by: userId,
    });
    if (error) {
      if (error.code === "23505") {
        throw new Error(`كرت التشغيل رقم ${data.cardNumber} موجود بالفعل في الكروت غير الموزعة`);
      }
      if (error.code === "42P01" || error.code === "PGRST205") {
        throw new Error("الخاصية دي لسه بتتفعل على قاعدة البيانات، جرّب كمان شوية");
      }
      throw new Error(error.message);
    }
    return { ok: true };
  });

const StockUpdateInput = z.object({
  cardNumber: z.string().trim().min(1),
  newCardNumber: z.string().trim().nullable().optional(),
  plateNumber: z.string().trim().min(1).max(20),
  expiryDate: z.string(),
  storagePath: z.string().min(1).nullable().optional(),
  fileName: z.string().min(1).nullable().optional(),
});

export const updateOperatingCardStock = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d: unknown) => StockUpdateInput.parse(d))
  .handler(async ({ data, context }) => {
    const { supabase, userId } = context;
    const { companyId, supabaseAdmin } = await resolveStockCompany(supabase, userId, true);

    if (!isValidExpiryDate(data.expiryDate)) throw new Error("تاريخ الانتهاء غير صحيح");
    const { data: currentRaw } = await stockTable(supabaseAdmin)
      .select(await stockColumns(supabaseAdmin))
      .eq("company_id", companyId)
      .eq("card_number", data.cardNumber)
      .maybeSingle();
    const current = currentRaw as StockRow | null;
    if (!current) throw new Error("الكرت غير موجود");

    const newCardNumber = data.newCardNumber?.trim() || null;
    const renumber = !!newCardNumber && newCardNumber !== data.cardNumber;
    if (renumber) {
      if (!isValidOperatingCardNumber(newCardNumber!)) {
        throw new Error(`رقم كرت التشغيل لازم يكون بالشكل ${OPERATING_CARD_NUMBER_FORMAT} بالظبط`);
      }
      await assertCardNumberFree(supabaseAdmin, companyId, newCardNumber!);
    }
    if (data.storagePath && !data.storagePath.startsWith(`${companyId}/`)) {
      throw new Error("مسار الملف غير صحيح");
    }

    const { error } = await stockTable(supabaseAdmin)
      .update({
        plate_number: data.plateNumber,
        expiry_date: data.expiryDate,
        ...(renumber ? { card_number: newCardNumber } : {}),
        ...(data.storagePath ? { storage_path: data.storagePath, file_name: data.fileName } : {}),
      })
      .eq("id", current.id);
    if (error) throw new Error(error.message);

    if (data.storagePath && current.storage_path && current.storage_path !== data.storagePath) {
      await removeStockFileIfUnused(supabaseAdmin, companyId, current.storage_path);
    }
    return { ok: true };
  });

export const deleteOperatingCardStock = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d: unknown) => z.object({ cardNumber: z.string().trim().min(1) }).parse(d))
  .handler(async ({ data, context }) => {
    const { supabase, userId } = context;
    const { companyId, supabaseAdmin } = await resolveStockCompany(
      supabase,
      userId,
      true,
      "delete",
    );
    const { data: deleted, error } = await stockTable(supabaseAdmin)
      .delete()
      .eq("company_id", companyId)
      .eq("card_number", data.cardNumber)
      .select("storage_path");
    if (error) throw new Error(error.message);
    if (!deleted || deleted.length === 0) throw new Error("الكرت غير موجود");
    await removeStockFileIfUnused(supabaseAdmin, companyId, deleted[0].storage_path);
    return { ok: true };
  });

export const getOperatingCardStockFileUrl = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d: unknown) =>
    z.object({ cardNumber: z.string().trim().min(1), preview: z.boolean().optional() }).parse(d),
  )
  .handler(async ({ data, context }) => {
    const { supabase, userId } = context;
    const { companyId, supabaseAdmin } = await resolveStockCompany(supabase, userId, false);
    const { data: row } = await stockTable(supabaseAdmin)
      .select("storage_path, file_name")
      .eq("company_id", companyId)
      .eq("card_number", data.cardNumber)
      .maybeSingle();
    if (!row?.storage_path) throw new Error("الكرت ده مفيهوش ملف");
    const { data: signed, error } = await supabaseAdmin.storage
      .from("rider-documents")
      .createSignedUrl(
        row.storage_path,
        60 * 5,
        data.preview ? undefined : { download: row.file_name ?? undefined },
      );
    if (error || !signed) throw new Error(error?.message ?? "تعذر فتح الملف");
    return { url: signed.signedUrl };
  });

// ============================================================
// Unify extra card type names.
//
// The same physical extra card ended up under several names ("كرت تشغيل
// الدمام", "كرت تشغيل كيتا", ...). This renames all of them to one name in
// one go. A rider who had more than one of the merged names on the SAME card
// number keeps a single document (the one with a file, newest first); a
// rider holding them on DIFFERENT card numbers would end up with two
// documents of the same type, so the whole merge is refused and those riders
// are named, so nothing is lost silently. Company admins only.
// ============================================================
const MergeLabelsInput = z.object({
  fromLabels: z.array(z.string().trim().min(1).max(100)).min(1).max(50),
  toLabel: z
    .string()
    .trim()
    .min(1)
    .max(100)
    .refine(
      looksLikeOperatingCardLabel,
      `اسم الكرت لازم يبدأ بـ "${OPERATING_CARD_LABEL_PREFIX}" أو "${OPERATING_CARD_LABEL_PREFIX_EN}"`,
    ),
});

export const mergeOperatingCardLabels = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d: unknown) => MergeLabelsInput.parse(d))
  .handler(async ({ data, context }) => {
    const { supabase, userId } = context;
    const companyId = await resolveDocumentsCompany(supabase, userId, true);
    await assertOperatingCardsAccess(supabase, userId);
    const { data: role } = await supabase.rpc("get_member_role", { _user_id: userId });
    if (role === "user") throw new Error("غير مصرح: توحيد أسماء الكروت لأدمن الشركة بس");
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");

    const toLabel = data.toLabel.trim();
    const labels = [...new Set([...data.fromLabels.map((l) => l.trim()), toLabel])];
    for (const l of labels) {
      if (!looksLikeOperatingCardLabel(l)) throw new Error(`"${l}" مش اسم كرت تشغيل`);
    }

    const rows = await fetchAllRows<{
      id: string;
      rider_id: string;
      label: string | null;
      card_number: string | null;
      storage_path: string | null;
      uploaded_at: string | null;
    }>(({ from, to }) =>
      supabaseAdmin
        .from("rider_documents")
        .select("id, rider_id, label, card_number, storage_path, uploaded_at")
        .eq("company_id", companyId)
        .in("label", labels)
        .order("id", { ascending: true })
        .range(from, to),
    );

    const byRider = new Map<string, typeof rows>();
    for (const r of rows) {
      const list = byRider.get(r.rider_id) ?? [];
      list.push(r);
      byRider.set(r.rider_id, list);
    }

    const conflicts: string[] = [];
    const toDelete: typeof rows = [];
    for (const [riderId, list] of byRider) {
      if (list.length < 2) continue;
      const numbers = new Set(list.map((r) => r.card_number?.trim() || ""));
      if (numbers.size > 1) {
        conflicts.push(riderId);
        continue;
      }
      // Same card number twice: keep the one with a file (newest), drop the rest.
      const keep = [...list].sort(
        (a, b) =>
          Number(!!b.storage_path) - Number(!!a.storage_path) ||
          (b.uploaded_at ?? "").localeCompare(a.uploaded_at ?? ""),
      )[0];
      for (const r of list) if (r.id !== keep.id) toDelete.push(r);
    }

    if (conflicts.length > 0) {
      const { data: namesRaw } = await supabaseAdmin
        .from("riders")
        .select("id, rider_name")
        .in("id", conflicts);
      const details = conflicts.map((id) => {
        const name =
          (namesRaw ?? []).find((n) => n.id === id)?.rider_name?.trim() || "مندوب بدون اسم";
        const numbers = (byRider.get(id) ?? [])
          .map((r) => `${r.label}: ${r.card_number ?? "بدون رقم"}`)
          .join(" / ");
        return `${name} (${numbers})`;
      });
      throw new Error(
        `مينفعش التوحيد — المناديب دول عليهم كروت إضافية بأرقام مختلفة، شيل الزيادة الأول:\n${details.join("\n")}`,
      );
    }

    for (const r of toDelete) {
      const { error } = await supabaseAdmin.from("rider_documents").delete().eq("id", r.id);
      if (error) throw new Error(error.message);
      if (r.storage_path) {
        await deleteDocumentFileIfOrphaned(supabaseAdmin, companyId, r.storage_path, r.id);
      }
    }

    const renameIds = rows
      .filter((r) => r.label !== toLabel && !toDelete.some((d) => d.id === r.id))
      .map((r) => r.id);
    const CHUNK = 200;
    for (let i = 0; i < renameIds.length; i += CHUNK) {
      const { error } = await supabaseAdmin
        .from("rider_documents")
        .update({ label: toLabel })
        .eq("company_id", companyId)
        .in("id", renameIds.slice(i, i + CHUNK));
      if (error) throw new Error(error.message);
    }

    // Unassigned cards registered under one of the old names follow too.
    await stockTable(supabaseAdmin)
      .update({ label: toLabel })
      .eq("company_id", companyId)
      .in("label", labels);

    return { renamed: renameIds.length, removedDuplicates: toDelete.length };
  });
