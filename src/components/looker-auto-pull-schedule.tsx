import { useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { AlarmClock, Loader2 } from "lucide-react";
import { supabase } from "@/integrations/supabase/client";
import { Checkbox } from "@/components/ui/checkbox";
import { Label } from "@/components/ui/label";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { errText } from "@/lib/error-text";
import { useLanguage } from "@/lib/i18n";

// The table isn't in the generated Supabase types yet.
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const db = supabase as any;

interface Schedule {
  auto_pull_enabled: boolean;
  // "HH:MM:SS" (Saudi time), null = the default (from 09:00).
  auto_pull_time: string | null;
}

const DEFAULT = "default";
const READY_HOUR = 9;
// Every half hour of the day.
const TIMES = Array.from({ length: 48 }, (_, i) => {
  const h = Math.floor(i / 2);
  const m = i % 2 ? 30 : 0;
  return `${String(h).padStart(2, "0")}:${String(m).padStart(2, "0")}`;
});

function timeLabel(hhmm: string, lang: "ar" | "en") {
  const [h, m] = hhmm.split(":").map(Number);
  const h12 = h % 12 === 0 ? 12 : h % 12;
  const suffix = lang === "ar" ? (h < 12 ? "ص" : "م") : h < 12 ? "AM" : "PM";
  return `${h12}:${String(m).padStart(2, "0")} ${suffix}`;
}

// When the PC pulls this company's days from Looker by itself each day — on
// or off, and at what time (Saudi time). Saved in looker_sync_schedules,
// which the tool on the PC reads every minute.
export function LookerAutoPullSchedule({ companyId }: { companyId: string }) {
  const { t, lang } = useLanguage();
  const queryClient = useQueryClient();
  const [saving, setSaving] = useState(false);

  const query = useQuery({
    queryKey: ["looker-sync-schedule", companyId],
    queryFn: async () => {
      const { data, error } = await db
        .from("looker_sync_schedules")
        .select("auto_pull_enabled, auto_pull_time")
        .eq("company_id", companyId)
        .maybeSingle();
      // Before the migration runs the table doesn't exist — hide the box.
      if (error) return { ready: false as const };
      return { ready: true as const, row: (data as Schedule | null) ?? null };
    },
    staleTime: 30_000,
  });

  if (!query.data?.ready) return null;
  const row = query.data.row;
  const enabled = row?.auto_pull_enabled ?? true;
  const time = row?.auto_pull_time ? row.auto_pull_time.slice(0, 5) : null;

  const save = async (next: Schedule) => {
    setSaving(true);
    try {
      const { error } = await db
        .from("looker_sync_schedules")
        .upsert({ company_id: companyId, ...next }, { onConflict: "company_id" });
      if (error) throw new Error(error.message);
      await queryClient.invalidateQueries({ queryKey: ["looker-sync-schedule", companyId] });
      toast.success(t("lookerSchedule.saved"));
    } catch (err) {
      toast.error(errText(err, t("lookerSchedule.saveFailed")));
    } finally {
      setSaving(false);
    }
  };

  const early = !!time && Number(time.slice(0, 2)) < READY_HOUR;

  return (
    <div className="space-y-2 rounded-lg border p-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <Label className="flex items-center gap-2">
          <AlarmClock className="h-4 w-4" />
          {t("lookerSchedule.title")}
          {saving && <Loader2 className="h-3.5 w-3.5 animate-spin text-muted-foreground" />}
        </Label>
        <label className="flex cursor-pointer items-center gap-2 text-sm">
          <Checkbox
            checked={enabled}
            disabled={saving}
            onCheckedChange={(v) =>
              void save({ auto_pull_enabled: !!v, auto_pull_time: row?.auto_pull_time ?? null })
            }
          />
          {t("lookerSchedule.enabled")}
        </label>
      </div>
      {enabled && (
        <div className="flex flex-wrap items-center gap-2">
          <span className="text-sm">{t("lookerSchedule.timeLabel")}</span>
          <Select
            value={time ?? DEFAULT}
            disabled={saving}
            onValueChange={(v) =>
              void save({ auto_pull_enabled: true, auto_pull_time: v === DEFAULT ? null : v })
            }
          >
            <SelectTrigger className="w-56">
              <SelectValue />
            </SelectTrigger>
            <SelectContent className="max-h-72">
              <SelectItem value={DEFAULT}>{t("lookerSchedule.default")}</SelectItem>
              {TIMES.map((hhmm) => (
                <SelectItem key={hhmm} value={hhmm}>
                  {timeLabel(hhmm, lang)}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
          <span className="text-xs text-muted-foreground">{t("lookerSchedule.saudiTime")}</span>
        </div>
      )}
      <p className={"text-xs " + (early ? "text-amber-600" : "text-muted-foreground")}>
        {!enabled
          ? t("lookerSchedule.offHint")
          : early
            ? t("lookerSchedule.earlyHint")
            : t("lookerSchedule.hint")}
      </p>
    </div>
  );
}
