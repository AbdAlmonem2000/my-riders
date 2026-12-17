import { useEffect, useState } from "react";
import { AlertTriangle, Loader2, RotateCcw } from "lucide-react";
import { Button } from "@/components/ui/button";
import { useLanguage } from "@/lib/i18n";
import { missingDays, shortDay, type SyncProgress } from "@/lib/looker-progress";

// A day takes about this long until the first one finishes and gives a real
// measure (Looker export of the 4 sheets + upload to Mandoobi).
const DEFAULT_DAY_MS = 3.5 * 60_000;
// No word from the PC for this long while it should be pulling = it's off.
const STALE_MS = 3 * 60_000;

function useNow(active: boolean) {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!active) return;
    const id = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(id);
  }, [active]);
  return now;
}

function estimate(p: SyncProgress, now: number) {
  const started = Date.parse(p.startedAt) || now;
  const elapsed = Math.max(0, now - started);
  const finished = p.done.length + (p.failed?.length ?? 0);
  const dayStarted = p.current && p.dayStartedAt ? Date.parse(p.dayStartedAt) : NaN;
  const inDay = Number.isFinite(dayStarted) ? Math.max(0, now - dayStarted) : 0;
  // Time the finished days took, per day.
  const perDay =
    finished > 0
      ? Math.max(30_000, (Number.isFinite(dayStarted) ? dayStarted - started : elapsed) / finished)
      : DEFAULT_DAY_MS;
  const stepPart = p.steps > 0 ? p.step / p.steps : 0;
  const partial = p.current ? Math.min(0.95, Math.max(stepPart, inDay / perDay)) : 0;
  const left = Math.max(0, p.total - finished);
  // Never promise less than the days still untouched need.
  const remaining = Math.max(perDay * left - inDay, perDay * Math.max(0, left - 1) + 20_000);
  const percent = Math.min(99, Math.round(((finished + partial) / Math.max(1, p.total)) * 100));
  return { elapsed, remaining: left ? remaining : 0, percent, finished };
}

function useDuration() {
  const { t } = useLanguage();
  return (ms: number) => {
    const mins = Math.round(ms / 60_000);
    if (mins < 1) return t("lookerProgress.lessThanMinute");
    if (mins < 60) return t("lookerProgress.minutes").replace("{m}", String(mins));
    return t("lookerProgress.hours")
      .replace("{h}", String(Math.floor(mins / 60)))
      .replace("{m}", String(mins % 60));
  };
}

const clock = (ms: number) =>
  new Date(ms).toLocaleTimeString("en-US", { hour: "2-digit", minute: "2-digit" });

// Live bar for a pull that is waiting or running.
export function LookerRunningPull({
  label,
  status,
  progress,
  online,
}: {
  label: string;
  status: "pending" | "running";
  progress: SyncProgress | null;
  online: boolean;
}) {
  const { t } = useLanguage();
  const duration = useDuration();
  const now = useNow(status === "running");
  const p = status === "running" ? progress : null;
  const est = p ? estimate(p, now) : null;
  const stale = !!p && !online && now - (Date.parse(p.updatedAt ?? p.startedAt) || now) > STALE_MS;

  return (
    <div
      className="space-y-2 rounded-lg border border-primary/30 bg-primary/5 p-3"
      aria-live="polite"
    >
      <div className="flex flex-wrap items-center justify-between gap-2 text-sm">
        <span className="flex items-center gap-2 font-medium">
          <Loader2 className="h-4 w-4 animate-spin text-primary" />
          {status === "pending" ? t("lookerProgress.waiting") : t("lookerProgress.running")}
          <span className="text-muted-foreground">{label}</span>
        </span>
        {est && <span className="text-sm font-semibold tabular-nums">{est.percent}%</span>}
      </div>

      <div
        className="h-2 overflow-hidden rounded-full bg-muted"
        role="progressbar"
        aria-valuemin={0}
        aria-valuemax={100}
        aria-valuenow={est?.percent}
      >
        {est ? (
          <div
            className="h-full rounded-full bg-primary transition-[width] duration-1000 ease-linear"
            style={{ width: `${Math.max(2, est.percent)}%` }}
          />
        ) : (
          <div className="h-full w-1/3 animate-pulse rounded-full bg-primary/40" />
        )}
      </div>

      {p && est ? (
        <div className="space-y-0.5 text-xs text-muted-foreground">
          <p>
            {t("lookerProgress.daysDone")
              .replace("{done}", String(est.finished))
              .replace("{total}", String(p.total))}
            {p.current && (
              <>
                {" · "}
                {(p.steps > 0 && p.step >= p.steps / 2
                  ? t("lookerProgress.uploadingDay")
                  : t("lookerProgress.exportingDay")
                ).replace("{day}", shortDay(p.current))}
              </>
            )}
          </p>
          <p className="tabular-nums">
            {t("lookerProgress.elapsed").replace("{time}", duration(est.elapsed))}
            {est.remaining > 0 && (
              <>
                {" · "}
                <span className="font-medium text-foreground">
                  {t("lookerProgress.remaining").replace("{time}", duration(est.remaining))}
                </span>
                {" · "}
                {t("lookerProgress.endsAt").replace("{time}", clock(now + est.remaining))}
              </>
            )}
          </p>
          {p.failed?.length > 0 && (
            <p className="text-destructive">
              {t("lookerProgress.failedSoFar").replace(
                "{days}",
                p.failed.map((f) => shortDay(f.date)).join("، "),
              )}
            </p>
          )}
          {stale && (
            <p className="text-amber-600 dark:text-amber-400">{t("lookerProgress.stale")}</p>
          )}
        </div>
      ) : (
        <p className="text-xs text-muted-foreground">
          {status === "pending"
            ? online
              ? t("lookerProgress.waitingHint")
              : t("lookerProgress.waitingOffline")
            : t("lookerProgress.noProgress")}
        </p>
      )}
    </div>
  );
}

// After a pull that stopped before all its days were pulled: which ones made
// it, which didn't, and a button to pull just the rest.
export function LookerStoppedPull({
  progress,
  onContinue,
  disabled,
}: {
  progress: SyncProgress;
  onContinue: (from: string, to: string) => void;
  disabled?: boolean;
}) {
  const { t } = useLanguage();
  const missing = missingDays(progress);
  if (!missing.length) return null;
  const done = [...progress.done].sort();
  const errors = new Map((progress.failed ?? []).map((f) => [f.date, f.error]));
  const from = missing[0];
  const to = missing[missing.length - 1];

  return (
    <div className="space-y-2 rounded-lg border border-destructive/40 bg-destructive/5 p-3">
      <p className="flex items-center gap-2 text-sm font-medium">
        <AlertTriangle className="h-4 w-4 text-destructive" />
        {t("lookerProgress.stoppedTitle")
          .replace("{done}", String(done.length))
          .replace("{total}", String(progress.total))}
      </p>
      <div className="space-y-0.5 text-xs text-muted-foreground">
        {done.length > 0 && (
          <p>{t("lookerProgress.pulledDays").replace("{days}", done.map(shortDay).join("، "))}</p>
        )}
        <p className="text-foreground">
          {t("lookerProgress.missingDays").replace("{days}", missing.map(shortDay).join("، "))}
        </p>
        {missing
          .filter((d) => errors.has(d))
          .slice(0, 3)
          .map((d) => (
            <p key={d} className="break-words text-destructive">
              {shortDay(d)}: {errors.get(d)}
            </p>
          ))}
      </div>
      <Button
        type="button"
        size="sm"
        variant="outline"
        disabled={disabled}
        onClick={() => onContinue(from, to)}
      >
        <RotateCcw className="ms-1.5 h-3.5 w-3.5" />
        {from === to
          ? t("lookerProgress.continueOne").replace("{day}", shortDay(from))
          : t("lookerProgress.continueRange")
              .replace("{from}", shortDay(from))
              .replace("{to}", shortDay(to))}
      </Button>
    </div>
  );
}
