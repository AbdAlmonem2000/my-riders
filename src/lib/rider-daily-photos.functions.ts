import { zodInput } from "@/lib/zod-input";
import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { requireSupabaseAuth } from "@/integrations/supabase/auth-middleware";
import {
  indexRiders,
  matchRider,
  looksLikeIdentifier,
  type RiderIdentity,
} from "@/lib/rider-identity";
import { resolveReportsCompany } from "@/lib/reports.functions";
import { fetchAllRows } from "@/lib/supabase-paginate";

// A day's rider photos arrive as a small sheet next to that day's report:
// each row is a rider's Iqama and/or ID plus a link to the photo. Only riders
// already on file are matched (a photo alone never creates a rider), and one
// photo is kept per rider per day — re-uploading the same day replaces it.
const UploadDailyPhotosInput = z.object({
  date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  rows: z
    .array(
      z.object({
        iqama: z.string().trim().max(100).nullable(),
        id: z.string().trim().max(100).nullable(),
        url: z.string().trim().min(1).max(2000),
      }),
    )
    .min(1)
    .max(20000),
});

export const uploadRiderDailyPhotos = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator(zodInput(UploadDailyPhotosInput))
  .handler(async ({ data, context }) => {
    const { supabase, userId } = context;
    const companyId = await resolveReportsCompany(supabase, userId);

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

    // Last row wins for a rider listed twice in the same sheet.
    const urlByRider = new Map<string, string>();
    let unmatched = 0;
    let invalidUrl = 0;
    for (const row of data.rows) {
      if (!/^https?:\/\//i.test(row.url)) {
        invalidUrl++;
        continue;
      }
      const iqama = row.iqama && looksLikeIdentifier(row.iqama) ? row.iqama : null;
      const id = row.id && looksLikeIdentifier(row.id) ? row.id : null;
      const match = iqama || id ? matchRider(index, iqama, id) : null;
      if (!match) {
        unmatched++;
        continue;
      }
      urlByRider.set(match.id, row.url);
    }
    if (urlByRider.size === 0) {
      throw new Error(
        invalidUrl > 0 && unmatched === 0
          ? "لم يتم العثور على روابط صور صحيحة (يجب أن تبدأ بـ http)"
          : "لم يتم مطابقة أي مندوب من شيت الصور برقم الإقامة أو الـ ID",
      );
    }

    const records = [...urlByRider.entries()].map(([riderId, url]) => ({
      company_id: companyId,
      rider_id: riderId,
      photo_date: data.date,
      photo_url: url,
    }));
    const CHUNK = 500;
    for (let i = 0; i < records.length; i += CHUNK) {
      const { error } = await supabase
        .from("rider_daily_photos")
        .upsert(records.slice(i, i + CHUNK), { onConflict: "rider_id,photo_date" });
      if (error) throw new Error(error.message);
    }
    return { matched: urlByRider.size, unmatched, invalidUrl };
  });
