import { zodInput } from "@/lib/zod-input";
import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { requireSupabaseAuth } from "@/integrations/supabase/auth-middleware";
import { fetchAllRows } from "@/lib/supabase-paginate";
import {
  docTypeNeedsExpiry,
  hasAllowedDocExtension,
  hasAllowedImageExtension,
  isCustomDocType,
  isKnownDocType,
  isOperatingCardDocType,
  isValidExpiryDate,
  isValidOperatingCardNumber,
  looksLikeOperatingCardLabel,
  OPERATING_CARD_NUMBER_FORMAT,
  OPERATING_CARD_TYPES,
} from "@/lib/document-status";

// Accepts either one of the fixed doc types or a client-generated
// "custom:<uuid>" one — never arbitrary text, since doc_type also becomes a
// storage path segment.
const DocTypeSchema = z
  .string()
  .refine((v) => isKnownDocType(v) || isCustomDocType(v), "نوع المستند غير صحيح");
// Most slots require a real expiry date; the couple that never expire
// (docTypeNeedsExpiry) send null instead — validated per-request in each
// handler below, since which is which depends on the doc type in the same
// payload.
const ExpiryDateSchema = z.string().nullable().optional();

function resolveExpiryDate(
  docType: string,
  expiryDate: string | null | undefined,
  customNeedsExpiry?: boolean | null,
): string | null {
  if (!docTypeNeedsExpiry(docType, customNeedsExpiry)) return null;
  if (!expiryDate || !isValidExpiryDate(expiryDate)) {
    throw new Error("تاريخ الانتهاء غير صحيح");
  }
  return expiryDate;
}

// Resolves the caller's company for the Documents feature specifically.
// Unlike resolveActiveCompany (riders.functions.ts, admin-only — guards
// unrelated actions like report/roster uploads that staff must never reach),
// this also accepts a restricted staff account (role 'user') within its own
// company. A full write (upload / edit date / delete) additionally requires
// that staff member's documents_access to be 'full' — a view-only staff
// account can still read/download, just not write.
export async function resolveDocumentsCompany(
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  supabase: any,
  userId: string,
  requireFullAccess: boolean,
): Promise<string> {
  // The user-only lookups are asked together; only the company's active
  // check has to wait for the company id. Runs before every documents action.
  const [{ data: companyId }, { data: role }, { data: access }] = await Promise.all([
    supabase.rpc("get_member_company", { _user_id: userId }),
    requireFullAccess
      ? supabase.rpc("get_member_role", { _user_id: userId })
      : Promise.resolve({ data: null }),
    requireFullAccess
      ? supabase.rpc("get_member_documents_access", { _user_id: userId })
      : Promise.resolve({ data: null }),
  ]);
  if (!companyId) throw new Error("هذا الحساب غير مرتبط بشركة");
  const { data: isActive } = await supabase.rpc("is_company_active", {
    _company_id: companyId,
  });
  if (!isActive) {
    throw new Error("هذا الحساب موقوف مؤقتًا من قبل الإدارة، تواصل معهم لإعادة التفعيل");
  }
  if (requireFullAccess && role === "user" && access !== "full") {
    throw new Error("غير مصرح: صلاحيتك على المستندات للعرض والتنزيل فقط");
  }
  return companyId as string;
}

// Operating card (and its extra slot): max 3 riders per card, and every
// rider on a card must share the same area. Checked against every OTHER
// rider currently on this card number within the same doc_type (self
// excluded, so re-saving your own card is fine, and the two slots track
// their card numbers independently). Shared by both the initial upload and
// a later date/card-only edit, since either one can change which card a
// rider is assigned to. Applies identically regardless of who's uploading —
// a real company admin can hit this exactly like a staff member — and the
// error names the conflicting riders and their area so whoever hits it can
// actually resolve it instead of guessing.
//
// Deliberately runs on supabaseAdmin (service role), never the caller's own
// request-scoped client: a staff account restricted to one area only sees
// rider_documents within its own allowed_areas under RLS, so checking with
// that client would silently miss a conflicting card already used by a
// rider in a DIFFERENT area — exactly the gap that let the same card number
// end up assigned across two areas at once. This check is a company-wide
// invariant, not something scoped to what the caller personally can see.
export async function assertOperatingCardAssignment(
  companyId: string,
  riderId: string,
  riderArea: string | null,
  docType: string,
  cardNumber: string,
  // Present only for a custom "كرت تشغيل..." document — since every
  // custom doc_type is a one-off UUID, riders sharing this card can only be
  // found by matching the exact same admin-typed label, not doc_type.
  label?: string | null,
) {
  const { supabaseAdmin } = await import("@/integrations/supabase/client.server");

  // No limit on how many riders share a card number — a card with more
  // than 3 (main + extra types together) is only flagged in red on the
  // Operating Cards page. Riders on the same card must still share an area.
  const isCustomCardGroup =
    !OPERATING_CARD_TYPES.has(docType) && looksLikeOperatingCardLabel(label);
  let sameCardQuery = supabaseAdmin
    .from("rider_documents")
    .select("rider_id")
    .eq("company_id", companyId)
    .eq("card_number", cardNumber)
    .neq("rider_id", riderId);
  sameCardQuery = isCustomCardGroup
    ? sameCardQuery.eq("label", label!.trim())
    : sameCardQuery.eq("doc_type", docType);
  const { data: sameCardRaw } = await sameCardQuery;
  const otherRiderIds = [
    ...new Set((sameCardRaw ?? []).map((r: { rider_id: string }) => r.rider_id)),
  ];
  if (otherRiderIds.length === 0) return;

  const { data: othersRaw } = await supabaseAdmin
    .from("riders")
    .select("id, rider_name, area")
    .in("id", otherRiderIds);
  const others = (othersRaw ?? []) as {
    id: string;
    rider_name: string | null;
    area: string | null;
  }[];
  const namesOf = (list: typeof others) =>
    list.map((o) => o.rider_name?.trim() || "مندوب بدون اسم").join("، ");

  const myArea = riderArea?.trim() || null;
  const mismatched = others.filter((o) => (o.area?.trim() || null) !== myArea);
  if (mismatched.length > 0) {
    const otherArea = mismatched[0].area?.trim() || "بدون منطقة";
    throw new Error(
      `كرت التشغيل رقم ${cardNumber} مستخدم بالفعل في منطقة "${otherArea}" مع: ${namesOf(mismatched)} — يجب أن يكونوا في نفس المنطقة`,
    );
  }
}

// An operating card's file is shared across every rider on that card (see
// uploadOperatingCardFile in operating-cards.functions.ts), so deleting one
// rider's row must not blindly remove the storage object out from under the
// others still pointing at it. Scoped to the company (not admin-wide) since
// every row sharing a path is guaranteed to already be visible to whoever
// can delete one of them — same area, same company.
export async function deleteDocumentFileIfOrphaned(
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  supabase: any,
  companyId: string,
  storagePath: string,
  excludeRowId: string,
) {
  const { data: others } = await supabase
    .from("rider_documents")
    .select("id")
    .eq("company_id", companyId)
    .eq("storage_path", storagePath)
    .neq("id", excludeRowId)
    .limit(1);
  if ((others ?? []).length > 0) return;
  const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
  await supabaseAdmin.storage.from("rider-documents").remove([storagePath]);
}

// Keeps the rider's public profile photo (riders.photo_url, in the public
// rider-photos bucket — read as a plain <img src> everywhere: roster,
// riders list, letters, the rider's own page) and the private "الصورة
// الشخصية" document (rider_documents, behind a signed URL like every other
// document) showing the exact same image, by copying the bytes across
// buckets whenever either side changes. Called from here (admin uploads the
// document) and from rider-photo.functions.ts (the rider uploads their own
// photo from their public page) — the two directions this needs to run in.
export async function copyBetweenBuckets(
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  supabaseAdmin: any,
  fromBucket: string,
  fromPath: string,
  toBucket: string,
  toPath: string,
): Promise<void> {
  const { error } = await supabaseAdmin.storage
    .from(fromBucket)
    .copy(fromPath, toPath, { destinationBucket: toBucket });
  if (error) throw new Error(error.message ?? "تعذر نسخ الصورة");
}

// ------------------------------------------------------------
// Rider photo ⇄ "الصورة الشخصية" document
// ------------------------------------------------------------
// One photo, three places: the Documents slot, the rider's own page, and
// the rider's data (admin edit). Whichever changes it, both copies (the
// public riders.photo_url and the private document) end up the same image.

const PUBLIC_PHOTO_MARK = "/storage/v1/object/public/rider-photos/";

// The path inside the rider-photos bucket, or null for an outside link.
export function publicPhotoPath(url: string | null | undefined): string | null {
  if (!url) return null;
  const i = url.indexOf(PUBLIC_PHOTO_MARK);
  if (i < 0) return null;
  const path = url.slice(i + PUBLIC_PHOTO_MARK.length).split("?")[0];
  try {
    return decodeURIComponent(path) || null;
  } catch {
    return path || null;
  }
}

// Every upload path ends "-<Date.now()>.<ext>" — when that copy was made.
function stampOf(path: string | null | undefined): number | null {
  const m = path ? /-(\d{12,14})\.[a-z0-9]+$/i.exec(path) : null;
  return m ? Number(m[1]) : null;
}

const extOf = (path: string) => (/\.[a-zA-Z0-9]+$/.exec(path)?.[0] ?? ".jpg").toLowerCase();

// Copies a public rider photo into the private personal_photo document.
export async function mirrorPhotoToDocument(
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  db: any,
  companyId: string,
  riderId: string,
  publicPath: string,
): Promise<void> {
  const ext = extOf(publicPath);
  const privatePath = `${companyId}/${riderId}/personal_photo-${Date.now()}${ext}`;
  await copyBetweenBuckets(db, "rider-photos", publicPath, "rider-documents", privatePath);
  const { data: prev } = await db
    .from("rider_documents")
    .select("storage_path")
    .eq("rider_id", riderId)
    .eq("doc_type", "personal_photo")
    .maybeSingle();
  const { error } = await db.from("rider_documents").upsert(
    {
      company_id: companyId,
      rider_id: riderId,
      doc_type: "personal_photo",
      storage_path: privatePath,
      file_name: `photo${ext}`,
      card_number: null,
      plate_number: null,
      expiry_date: null,
      needs_expiry: false,
      label: null,
      uploaded_at: new Date().toISOString(),
    },
    { onConflict: "rider_id,doc_type" },
  );
  if (error) throw new Error(error.message);
  if (prev?.storage_path && prev.storage_path !== privatePath) {
    await db.storage.from("rider-documents").remove([prev.storage_path]);
  }
}

// Copies the personal_photo document out to the public rider photo.
export async function mirrorDocumentToPhoto(
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  db: any,
  riderId: string,
  storagePath: string,
): Promise<void> {
  const publicPath = `${riderId}-${Date.now()}${extOf(storagePath)}`;
  await copyBetweenBuckets(db, "rider-documents", storagePath, "rider-photos", publicPath);
  const { data: pub } = db.storage.from("rider-photos").getPublicUrl(publicPath);
  const { error } = await db
    .from("riders")
    .update({ photo_url: pub.publicUrl, photo_rotation: 0 })
    .eq("id", riderId);
  if (error) throw new Error(error.message);
}

// Deleting the photo on one side deletes it on the other too — otherwise
// the copy left behind kept showing, and the photo sync below (which fills
// in whichever side is missing) brought the deleted one straight back.
export async function removeRiderProfilePhoto(
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  db: any,
  companyId: string,
  riderId: string,
): Promise<void> {
  const { data: rider } = await db
    .from("riders")
    .select("photo_url")
    .eq("id", riderId)
    .eq("company_id", companyId)
    .maybeSingle();
  if (!rider?.photo_url) return;
  const { error } = await db
    .from("riders")
    .update({ photo_url: null, photo_rotation: 0 })
    .eq("id", riderId)
    .eq("company_id", companyId);
  if (error) throw new Error(error.message);
  const pub = publicPhotoPath(rider.photo_url);
  if (pub) await db.storage.from("rider-photos").remove([pub]);
}

export async function removePersonalPhotoDocument(
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  db: any,
  companyId: string,
  riderId: string,
): Promise<void> {
  const { data: doc } = await db
    .from("rider_documents")
    .select("id, storage_path")
    .eq("rider_id", riderId)
    .eq("doc_type", "personal_photo")
    .eq("company_id", companyId)
    .maybeSingle();
  if (!doc) return;
  const { error } = await db.from("rider_documents").delete().eq("id", doc.id);
  if (error) throw new Error(error.message);
  if (doc.storage_path) {
    await deleteDocumentFileIfOrphaned(db, companyId, doc.storage_path, doc.id);
  }
}

// Brings riders whose two copies drifted apart (photos changed before the
// two were linked, or from the rider's data) back to one image: the newer
// copy wins; a rider with only one copy gets it in the other place too.
// Runs in the background when the Documents page opens; a bounded number
// per call so it never holds the page up.
export const syncRiderPhotos = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .handler(async ({ context }) => {
    const { supabase, userId } = context;
    let companyId: string;
    try {
      companyId = await resolveDocumentsCompany(supabase, userId, true);
    } catch {
      return { fixed: 0 }; // view-only accounts don't write
    }
    const { supabaseAdmin: db } = await import("@/integrations/supabase/client.server");
    // Paginated: a plain select stops at 1000 rows, which silently left
    // every rider past that out of the sync on a large roster.
    const [riders, docs] = await Promise.all([
      fetchAllRows<{ id: string; photo_url: string | null }>(({ from, to }) =>
        db
          .from("riders")
          .select("id, photo_url")
          .eq("company_id", companyId)
          .is("deleted_at", null)
          .order("id", { ascending: true })
          .range(from, to),
      ),
      fetchAllRows<{ rider_id: string; storage_path: string | null }>(({ from, to }) =>
        db
          .from("rider_documents")
          .select("rider_id, storage_path")
          .eq("company_id", companyId)
          .eq("doc_type", "personal_photo")
          .order("id", { ascending: true })
          .range(from, to),
      ),
    ]);
    const docBy = new Map<string, string>();
    for (const d of docs) if (d.storage_path) docBy.set(d.rider_id, d.storage_path);

    // Copies made by one upload are seconds apart; more than this apart
    // means one side was changed on its own later.
    const SAME_UPLOAD_MS = 10 * 60_000;
    const jobs: (() => Promise<void>)[] = [];
    for (const r of riders) {
      const pub = publicPhotoPath(r.photo_url);
      const doc = docBy.get(r.id) ?? null;
      if (pub && !doc) jobs.push(() => mirrorPhotoToDocument(db, companyId, r.id, pub));
      else if (doc && !pub) {
        // The document is the main photo — it replaces an empty photo or an
        // outside link.
        jobs.push(() => mirrorDocumentToPhoto(db, r.id, doc));
      } else if (pub && doc) {
        const tp = stampOf(pub);
        const td = stampOf(doc);
        if (tp === null || td === null || Math.abs(tp - td) <= SAME_UPLOAD_MS) continue;
        jobs.push(() =>
          tp > td
            ? mirrorPhotoToDocument(db, companyId, r.id, pub)
            : mirrorDocumentToPhoto(db, r.id, doc),
        );
      }
    }

    // At most 40 attempts per call (not 40 successes: riders whose file is
    // broken used to be retried, one by one, on every page open), picked at
    // random so a few broken files can't keep the rest from ever syncing,
    // and run 5 at a time.
    const LIMIT = 40;
    const BATCH = 5;
    for (let i = jobs.length - 1; i > 0; i--) {
      const j = Math.floor(Math.random() * (i + 1));
      [jobs[i], jobs[j]] = [jobs[j], jobs[i]];
    }
    const picked = jobs.slice(0, LIMIT);
    let fixed = 0;
    for (let i = 0; i < picked.length; i += BATCH) {
      const results = await Promise.allSettled(picked.slice(i, i + BATCH).map((job) => job()));
      for (const res of results) {
        if (res.status === "fulfilled") fixed++;
        // A missing/broken file on one rider shouldn't stop the rest.
        else console.error("syncRiderPhotos", res.reason);
      }
    }
    return { fixed };
  });

const UploadInput = z.object({
  riderId: z.string().uuid(),
  docType: DocTypeSchema,
  storagePath: z.string().min(1),
  fileName: z.string().min(1),
  expiryDate: ExpiryDateSchema,
  cardNumber: z.string().nullable().optional(),
  // Required only the first time a custom (non-fixed) document is created —
  // the 7 fixed slots get their name from the UI translations instead.
  label: z.string().max(100).nullable().optional(),
  // Only meaningful (and only ever sent) the first time a custom document
  // is created — whether THIS particular custom type carries an expiry
  // date at all. Ignored for the 7 fixed slots, which already know this
  // from their own type key.
  needsExpiry: z.boolean().nullable().optional(),
  // Only meaningful for an operating-card-type document (fixed or a custom
  // one named "كرت تشغيل...").
  plateNumber: z.string().trim().max(20).nullable().optional(),
  // Optional free text kept with the document. Omitted = keep whatever was
  // there; null/empty = clear it.
  note: z.string().max(500).nullable().optional(),
});

const NOTE_MIGRATION_MSG =
  "يجب تشغيل ملف الـ migration الخاص بنص المستندات (20261212040000_rider_documents_note.sql) أولًا";
function isMissingNoteColumn(err: { message?: string } | null | undefined): boolean {
  return !!err?.message && /\bnote\b/.test(err.message);
}

// Uploads (or replaces) one rider's document. The file itself is already in
// storage by the time this runs — the client uploads it directly then calls
// this to record it — so validation here is defense in depth, the real gate
// is the client's file-picker check before it ever uploads.
export const uploadRiderDocument = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator(zodInput(UploadInput))
  .handler(async ({ data, context }) => {
    const { supabase, userId } = context;
    const companyId = await resolveDocumentsCompany(supabase, userId, true);

    if (!hasAllowedDocExtension(data.fileName)) {
      throw new Error("امتداد الملف غير مسموح — يُقبل فقط JPG أو PNG أو PDF");
    }
    if (data.docType === "personal_photo" && !hasAllowedImageExtension(data.fileName)) {
      throw new Error("يجب أن تكون الصورة الشخصية بصيغة JPG أو PNG فقط");
    }

    const { data: rider } = await supabase
      .from("riders")
      .select("id, area")
      .eq("id", data.riderId)
      .eq("company_id", companyId)
      .maybeSingle();
    if (!rider) throw new Error("المندوب غير موجود");

    // storagePath is client-supplied — the client's own upload just before
    // this call is RLS-scoped to the admin's company, but nothing stops a
    // caller from pointing this at some OTHER existing object instead (e.g.
    // another company's doc, if its path is guessed). Requiring the prefix
    // this company/rider's own uploads always use keeps the DB row — and,
    // for personal_photo, the public-bucket mirror below — pinned to a file
    // this admin was actually allowed to write.
    if (!data.storagePath.startsWith(`${companyId}/${data.riderId}/`)) {
      throw new Error("مسار الملف غير صالح");
    }

    const { data: prev } = await supabase
      .from("rider_documents")
      .select("storage_path, label, needs_expiry")
      .eq("rider_id", data.riderId)
      .eq("doc_type", data.docType)
      .maybeSingle();

    let label: string | null = null;
    if (!isKnownDocType(data.docType)) {
      label = data.label?.trim() || prev?.label || null;
      if (!label) throw new Error("يجب إدخال اسم المستند");
    }
    // A fixed slot's expiry requirement is baked into its type key; a
    // custom one is whatever was chosen when it was created (or re-chosen
    // now, on re-upload), defaulting to "needs an expiry" if never set.
    const needsExpiry = data.needsExpiry ?? prev?.needs_expiry ?? true;

    const cardNumber = data.cardNumber?.trim() || null;
    const isCard = isOperatingCardDocType(data.docType, label);
    const plateNumber = data.plateNumber?.trim() || null;

    if (isCard) {
      if (!cardNumber) throw new Error("يجب إدخال رقم كرت التشغيل");
      if (!isValidOperatingCardNumber(cardNumber)) {
        throw new Error(
          `يجب أن يكون رقم كرت التشغيل بالصيغة ${OPERATING_CARD_NUMBER_FORMAT} تمامًا`,
        );
      }
      if (!plateNumber) throw new Error("يجب إدخال رقم اللوحة");
      await assertOperatingCardAssignment(
        companyId,
        data.riderId,
        rider.area,
        data.docType,
        cardNumber,
        label,
      );
    }

    // The note column comes from a later migration — read it separately so
    // uploads keep working before that migration has been run.
    let prevNote: string | null = null;
    if (data.note === undefined) {
      const { data: noteRow } = await supabase
        .from("rider_documents")
        .select("note")
        .eq("rider_id", data.riderId)
        .eq("doc_type", data.docType)
        .maybeSingle();
      prevNote = (noteRow as { note?: string | null } | null)?.note ?? null;
    }
    const note = data.note === undefined ? prevNote : data.note?.trim() || null;

    const row = {
      company_id: companyId,
      rider_id: data.riderId,
      doc_type: data.docType,
      storage_path: data.storagePath,
      file_name: data.fileName,
      card_number: isCard ? cardNumber : null,
      plate_number: isCard ? plateNumber : null,
      expiry_date: resolveExpiryDate(data.docType, data.expiryDate, needsExpiry),
      needs_expiry: needsExpiry,
      label,
      uploaded_at: new Date().toISOString(),
      // Admin just uploaded this — any "updated by the rider" flag from a
      // prior self-service renewal (iqama_photo/driving_license) no
      // longer applies.
      last_updated_by: "admin",
    };
    let { error } = await supabase
      .from("rider_documents")
      .upsert({ ...row, note }, { onConflict: "rider_id,doc_type" });
    if (error && isMissingNoteColumn(error)) {
      if (note) throw new Error(NOTE_MIGRATION_MSG);
      ({ error } = await supabase
        .from("rider_documents")
        .upsert(row, { onConflict: "rider_id,doc_type" }));
    }
    if (error) throw new Error(error.message);

    if (prev?.storage_path && prev.storage_path !== data.storagePath) {
      const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
      await supabaseAdmin.storage.from("rider-documents").remove([prev.storage_path]);
    }

    // The "personal photo" document IS the rider's profile photo — mirror
    // it into the public rider-photos bucket and point riders.photo_url at
    // it, so it shows up as the same image everywhere that field is read
    // (roster, riders list, the rider's own page), not just in Documents.
    if (data.docType === "personal_photo") {
      const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
      const extMatch = /\.[a-zA-Z0-9]+$/.exec(data.fileName);
      const ext = extMatch ? extMatch[0].toLowerCase() : ".jpg";
      const publicPath = `${data.riderId}-${Date.now()}${ext}`;
      await copyBetweenBuckets(
        supabaseAdmin,
        "rider-documents",
        data.storagePath,
        "rider-photos",
        publicPath,
      );
      const { data: pub } = supabaseAdmin.storage.from("rider-photos").getPublicUrl(publicPath);
      // A new photo was just uploaded — any rotation set to correct the OLD
      // image (updateRiderPhotoRotation) no longer applies to it.
      await supabaseAdmin
        .from("riders")
        .update({ photo_url: pub.publicUrl, photo_rotation: 0 })
        .eq("id", data.riderId);
    }

    return { ok: true };
  });

const UpdateExpiryInput = z.object({
  riderId: z.string().uuid(),
  docType: DocTypeSchema,
  expiryDate: ExpiryDateSchema,
  cardNumber: z.string().nullable().optional(),
  plateNumber: z.string().trim().max(20).nullable().optional(),
});

// Changes just the expiry date (and, for an operating card, the card number)
// of an already-uploaded document — no new file needed.
export const updateRiderDocumentExpiry = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator(zodInput(UpdateExpiryInput))
  .handler(async ({ data, context }) => {
    const { supabase, userId } = context;
    const companyId = await resolveDocumentsCompany(supabase, userId, true);

    const { data: existing } = await supabase
      .from("rider_documents")
      .select("id, card_number, label, needs_expiry")
      .eq("rider_id", data.riderId)
      .eq("doc_type", data.docType)
      .eq("company_id", companyId)
      .maybeSingle();
    if (!existing) throw new Error("يجب رفع الملف أولًا قبل تعديل تاريخه");
    if (!docTypeNeedsExpiry(data.docType, existing.needs_expiry)) {
      throw new Error("هذا النوع من المستندات ليس له تاريخ انتهاء");
    }

    const isCard = isOperatingCardDocType(data.docType, existing.label);
    const plateNumber = data.plateNumber?.trim() || null;
    let cardNumber: string | null = existing.card_number;
    if (isCard) {
      const newCardNumber = data.cardNumber?.trim() || null;
      if (!newCardNumber) throw new Error("يجب إدخال رقم كرت التشغيل");
      if (!isValidOperatingCardNumber(newCardNumber)) {
        throw new Error(
          `يجب أن يكون رقم كرت التشغيل بالصيغة ${OPERATING_CARD_NUMBER_FORMAT} تمامًا`,
        );
      }
      if (!plateNumber) throw new Error("يجب إدخال رقم اللوحة");
      if (newCardNumber !== existing.card_number) {
        const { data: rider } = await supabase
          .from("riders")
          .select("id, area")
          .eq("id", data.riderId)
          .eq("company_id", companyId)
          .maybeSingle();
        if (!rider) throw new Error("المندوب غير موجود");
        await assertOperatingCardAssignment(
          companyId,
          data.riderId,
          rider.area,
          data.docType,
          newCardNumber,
          existing.label,
        );
      }
      cardNumber = newCardNumber;
    }

    const { error } = await supabase
      .from("rider_documents")
      .update({
        expiry_date: resolveExpiryDate(data.docType, data.expiryDate, existing.needs_expiry),
        card_number: cardNumber,
        ...(isCard ? { plate_number: plateNumber } : {}),
        // Admin just corrected this by hand — any "updated by the rider"
        // flag from a prior self-service renewal no longer applies.
        last_updated_by: "admin",
      })
      .eq("rider_id", data.riderId)
      .eq("doc_type", data.docType)
      .eq("company_id", companyId);
    if (error) throw new Error(error.message);

    return { ok: true };
  });

// Sets (or clears) just the free text kept with an existing document.
export const updateRiderDocumentNote = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator(
    zodInput(
      z.object({
        riderId: z.string().uuid(),
        docType: DocTypeSchema,
        note: z.string().max(500).nullable(),
      }),
    ),
  )
  .handler(async ({ data, context }) => {
    const { supabase, userId } = context;
    const companyId = await resolveDocumentsCompany(supabase, userId, true);
    const { data: updated, error } = await supabase
      .from("rider_documents")
      .update({ note: data.note?.trim() || null })
      .eq("rider_id", data.riderId)
      .eq("doc_type", data.docType)
      .eq("company_id", companyId)
      .select("id");
    if (error) throw new Error(isMissingNoteColumn(error) ? NOTE_MIGRATION_MSG : error.message);
    if (!updated?.length) throw new Error("المستند غير موجود");
    return { ok: true };
  });

export const deleteRiderDocument = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator(zodInput(z.object({ riderId: z.string().uuid(), docType: DocTypeSchema })))
  .handler(async ({ data, context }) => {
    const { supabase, userId } = context;
    const companyId = await resolveDocumentsCompany(supabase, userId, true);

    const { data: existing } = await supabase
      .from("rider_documents")
      .select("id, storage_path")
      .eq("rider_id", data.riderId)
      .eq("doc_type", data.docType)
      .eq("company_id", companyId)
      .maybeSingle();
    if (!existing) throw new Error("المستند غير موجود");

    const { error } = await supabase
      .from("rider_documents")
      .delete()
      .eq("rider_id", data.riderId)
      .eq("doc_type", data.docType)
      .eq("company_id", companyId);
    if (error) throw new Error(error.message);

    if (existing.storage_path) {
      await deleteDocumentFileIfOrphaned(supabase, companyId, existing.storage_path, existing.id);
    }

    // The personal photo document IS the rider's profile photo.
    if (data.docType === "personal_photo") {
      const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
      await removeRiderProfilePhoto(supabaseAdmin, companyId, data.riderId);
    }

    return { ok: true };
  });

export const getRiderDocumentDownloadUrl = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator(
    zodInput(
      z.object({
        riderId: z.string().uuid(),
        docType: DocTypeSchema,
        preview: z.boolean().optional(),
      }),
    ),
  )
  .handler(async ({ data, context }) => {
    const { supabase } = context;
    const { data: doc } = await supabase
      .from("rider_documents")
      .select("storage_path, file_name")
      .eq("rider_id", data.riderId)
      .eq("doc_type", data.docType)
      .maybeSingle();
    if (!doc) throw new Error("المستند غير موجود");
    if (!doc.storage_path) throw new Error("لم يتم رفع ملف لهذا المستند بعد");

    // Preview opens the file inline (a PDF or image tab); otherwise the
    // `download` option forces the browser to save it under its real name.
    const { data: signed, error } = await supabase.storage
      .from("rider-documents")
      .createSignedUrl(
        doc.storage_path,
        60,
        data.preview ? undefined : { download: doc.file_name ?? undefined },
      );
    if (error || !signed) throw new Error(error?.message ?? "تعذر تجهيز رابط الملف");
    // The in-app viewer picks how to show the file from its name.
    return { url: signed.signedUrl, fileName: doc.file_name ?? doc.storage_path };
  });
