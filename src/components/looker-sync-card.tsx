import { useEffect, useMemo, useRef, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { ChevronDown, CloudDownload, Loader2, RefreshCw, Trash2 } from "lucide-react";
import { supabase } from "@/integrations/supabase/client";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Label } from "@/components/ui/label";
import { Checkbox } from "@/components/ui/checkbox";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { DateInputDMY } from "@/components/date-input-dmy";
import { formatDate, formatDateTime } from "@/lib/date-format";
import { errText } from "@/lib/error-text";
import { useLanguage } from "@/lib/i18n";
import { LookerGoogleLogin } from "@/components/looker-google-login";
import { LookerAutoPullSchedule } from "@/components/looker-auto-pull-schedule";
import { LookerRunningPull, LookerStoppedPull } from "@/components/looker-sync-progress";
import { isProgress, missingDays, type SyncProgress } from "@/lib/looker-progress";

type Status = "pending" | "running" | "done" | "failed";

interface Agent {
  company_id: string;
  machine: string | null;
  last_seen_at: string;
}

interface SyncRequest {
  id: string;
  report_date: string | null;
  // Set for a period: every day from report_date to report_date_to.
  report_date_to: string | null;
  status: Status;
  message: string | null;
  created_at: string;
  finished_at: string | null;
  // How far the PC got (see looker-sync-progress.tsx); null on older rows.
  progress?: unknown;
}

// The two tables aren't in the generated Supabase types yet.
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const db = supabase as any;

// Older runs stored the raw Playwright error (colour codes + a multi-line
// "Call log") — show just its first line.
const ANSI_CODES = new RegExp(String.fromCharCode(27) + "\\[[0-9;]*m", "g");
function cleanMessage(message: string) {
  return message
    .split("\n")
    .map((line) => line.replace(ANSI_CODES, "").split(" Call log:")[0].trim())
    .filter((line) => line && !line.startsWith("Call log:") && !line.startsWith("- "))
    .join(" · ");
}

// The tool checks in every ~20s; a couple of missed polls still counts as on.
const ONLINE_MS = 2 * 60_000;

function yesterdayIso() {
  const d = new Date();
  d.setDate(d.getDate() - 1);
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

const ISO_RE = /^\d{4}-\d{2}-\d{2}$/;
const MAX_RANGE_DAYS = 31;
// Days from `from` to `to`, both included; 0 when the range isn't valid.
function rangeDays(from: string, to: string) {
  if (!ISO_RE.test(from) || !ISO_RE.test(to)) return 0;
  const days = Math.round((Date.parse(to) - Date.parse(from)) / 86_400_000) + 1;
  return days >= 1 ? days : 0;
}

const STATUS_VARIANT: Record<Status, "secondary" | "default" | "destructive" | "outline"> = {
  pending: "outline",
  running: "secondary",
  done: "default",
  failed: "destructive",
};

// Shown on the Reports page only for a company whose PC runs the Looker sync
// tool (it registers itself in looker_sync_agents). Buttons queue a request;
// the tool picks it up, runs it, and writes the result back here.
export function LookerSyncCard() {
  const { t } = useLanguage();
  const queryClient = useQueryClient();
  const [day, setDay] = useState(yesterdayIso);
  const [dayTo, setDayTo] = useState(yesterdayIso);
  const days = rangeDays(day, dayTo);
  const rangeOk = days >= 1 && days <= MAX_RANGE_DAYS && dayTo <= yesterdayIso();
  const [confirmOpen, setConfirmOpen] = useState(false);
  const [sending, setSending] = useState(false);
  const [historyOpen, setHistoryOpen] = useState(false);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [confirmDeleteAll, setConfirmDeleteAll] = useState(false);

  const agentQuery = useQuery({
    queryKey: ["looker-sync-agent"],
    queryFn: async () => {
      const { data, error } = await db
        .from("looker_sync_agents")
        .select("company_id, machine, last_seen_at")
        .maybeSingle();
      // Before the migration runs the table doesn't exist — just hide the card.
      if (error) return null;
      return data as Agent | null;
    },
    refetchInterval: 30_000,
    staleTime: 0,
  });
  const agent = agentQuery.data;

  const requestsQuery = useQuery({
    queryKey: ["looker-sync-requests"],
    enabled: !!agent,
    queryFn: async () => {
      const load = (cols: string) =>
        db
          .from("looker_sync_requests")
          .select(cols)
          .order("created_at", { ascending: false })
          .limit(30);
      const base = "id, report_date, status, message, created_at, finished_at";
      let { data, error } = await load(`${base}, report_date_to, progress`);
      // Before the period / progress migrations run those columns don't exist.
      if (error?.code === "42703") ({ data, error } = await load(`${base}, report_date_to`));
      if (error?.code === "42703") ({ data, error } = await load(base));
      if (error) throw error;
      return (data ?? []) as SyncRequest[];
    },
    staleTime: 0,
    refetchInterval: (q) =>
      (q.state.data as SyncRequest[] | undefined)?.some(
        (r) => r.status === "pending" || r.status === "running",
      )
        ? 4_000
        : 30_000,
  });
  const requests = useMemo(() => requestsQuery.data ?? [], [requestsQuery.data]);
  const busy = requests.filter((r) => r.status === "pending" || r.status === "running");

  // When a request this page watched finishes, refresh the reports list so
  // the new day shows up without a reload.
  const watching = useRef(new Set<string>());
  useEffect(() => {
    for (const r of requests) {
      if (r.status === "pending" || r.status === "running") {
        watching.current.add(r.id);
      } else if (watching.current.has(r.id)) {
        watching.current.delete(r.id);
        queryClient.invalidateQueries({ queryKey: ["admin-reports"] });
        queryClient.invalidateQueries({ queryKey: ["report-sheets"] });
        if (r.status === "done") toast.success(t("looker.finishedToast"));
        else toast.error(r.message || t("looker.status.failed"));
      }
    }
  }, [requests, queryClient, t]);

  if (!agent) return null;

  const requestLabel = (r: SyncRequest) =>
    !r.report_date
      ? t("looker.missingDays")
      : r.report_date_to && r.report_date_to !== r.report_date
        ? `${formatDate(r.report_date)} – ${formatDate(r.report_date_to)}`
        : formatDate(r.report_date);
  const progressOf = (r: SyncRequest): SyncProgress | null =>
    isProgress(r.progress) ? r.progress : null;
  // The newest finished pull, when it stopped before all its days were in.
  const latestDone = requests.find((r) => r.status === "done" || r.status === "failed");
  const stopped =
    busy.length === 0 && latestDone?.status === "failed" && progressOf(latestDone)
      ? { request: latestDone, progress: progressOf(latestDone)! }
      : null;
  const continuePull = (from: string, to: string) => {
    // "Pull the missing days" picks up whatever is still missing by itself.
    if (!stopped?.request.report_date) {
      void send(null);
      return;
    }
    setDay(from);
    setDayTo(to);
    setConfirmOpen(true);
  };

  const online = Date.now() - new Date(agent.last_seen_at).getTime() < ONLINE_MS;
  // The newest finished pull failed because Google wants a sign-in.
  const lastFinished = requests.find((r) => r.status === "done" || r.status === "failed");
  const googleSignInFailedAt =
    lastFinished?.status === "failed" &&
    /جوجل/.test(lastFinished.message ?? "") &&
    /تسجيل دخول/.test(lastFinished.message ?? "")
      ? (lastFinished.finished_at ?? lastFinished.created_at)
      : null;

  const send = async (reportDate: string | null, reportDateTo: string | null = null) => {
    const to = reportDateTo && reportDateTo !== reportDate ? reportDateTo : null;
    if (busy.some((r) => r.report_date === reportDate && (r.report_date_to ?? null) === to)) {
      toast.info(t("looker.alreadyQueued"));
      return;
    }
    setSending(true);
    try {
      const { error } = await db.from("looker_sync_requests").insert({
        company_id: agent.company_id,
        report_date: reportDate,
        ...(to ? { report_date_to: to } : {}),
      });
      if (error) throw error;
      toast.success(t("looker.requested"));
      await queryClient.invalidateQueries({ queryKey: ["looker-sync-requests"] });
    } catch (err) {
      toast.error(errText(err, t("looker.requestFailed")));
    } finally {
      setSending(false);
    }
  };

  // ids: delete those; "all": every finished/waiting request of the company
  // (not only the 30 loaded) — a running one is never deleted.
  const removeRequests = async (ids: string[] | "all") => {
    const key = ["looker-sync-requests"];
    const previous = queryClient.getQueryData<SyncRequest[]>(key);
    const gone = (r: SyncRequest) => (ids === "all" ? r.status !== "running" : ids.includes(r.id));
    queryClient.setQueryData<SyncRequest[]>(key, (old) => old?.filter((r) => !gone(r)));
    for (const r of previous ?? []) if (gone(r)) watching.current.delete(r.id);
    setSelected(new Set());
    const query = db.from("looker_sync_requests").delete();
    const { error } = await (ids === "all" ? query.neq("status", "running") : query.in("id", ids));
    if (error) {
      queryClient.setQueryData(key, previous);
      toast.error(errText(error, t("looker.deleteFailed")));
    }
  };

  const deletable = requests.filter((r) => r.status !== "running");
  const selectedIds = deletable.filter((r) => selected.has(r.id)).map((r) => r.id);
  const allSelected = deletable.length > 0 && selectedIds.length === deletable.length;
  const toggleSelected = (id: string) =>
    setSelected((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });

  return (
    <Card className="animate-in fade-in slide-in-from-bottom-2 duration-500 fill-mode-[backwards]">
      <CardHeader>
        <CardTitle className="flex flex-wrap items-center gap-2">
          <CloudDownload className="h-5 w-5" />
          {t("looker.title")}
          <span
            className={
              "inline-flex items-center gap-1.5 rounded-full px-2 py-0.5 text-xs font-normal " +
              (online
                ? "bg-emerald-500/10 text-emerald-700 dark:text-emerald-400"
                : "bg-amber-500/10 text-amber-700 dark:text-amber-400")
            }
            title={`${t("looker.lastSeen")}: ${formatDateTime(agent.last_seen_at)}`}
          >
            <span
              className={"h-2 w-2 rounded-full " + (online ? "bg-emerald-500" : "bg-amber-500")}
            />
            {online ? t("looker.online") : t("looker.offline")}
          </span>
        </CardTitle>
        <CardDescription>{t("looker.desc")}</CardDescription>
      </CardHeader>
      <CardContent className="space-y-4">
        <div className="grid gap-4 md:grid-cols-2">
          <div className="space-y-2 rounded-lg border p-3">
            <Button
              type="button"
              className="w-full"
              disabled={sending}
              onClick={() => void send(null)}
            >
              {sending ? (
                <Loader2 className="ms-2 h-4 w-4 animate-spin" />
              ) : (
                <CloudDownload className="ms-2 h-4 w-4" />
              )}
              {t("looker.pullNow")}
            </Button>
            <p className="text-xs text-muted-foreground">{t("looker.pullNowHint")}</p>
          </div>
          <div className="space-y-2 rounded-lg border p-3">
            <Label>{t("looker.dayLabel")}</Label>
            <div className="grid gap-2 sm:grid-cols-2">
              <div className="space-y-1">
                <span className="text-xs text-muted-foreground">{t("looker.fromLabel")}</span>
                <DateInputDMY
                  value={day}
                  onChange={(v) => {
                    setDay(v);
                    // Moving the start past the end makes it a one-day pull.
                    if (ISO_RE.test(v) && (!ISO_RE.test(dayTo) || v > dayTo)) setDayTo(v);
                  }}
                />
              </div>
              <div className="space-y-1">
                <span className="text-xs text-muted-foreground">{t("looker.toLabel")}</span>
                <DateInputDMY value={dayTo} onChange={setDayTo} />
              </div>
            </div>
            <Button
              type="button"
              variant="outline"
              className="w-full"
              disabled={sending || !rangeOk}
              onClick={() => setConfirmOpen(true)}
            >
              <RefreshCw className="ms-2 h-4 w-4" />
              {days > 1 ? t("looker.pullRange") : t("looker.pullDay")}
            </Button>
            <p className={"text-xs " + (rangeOk ? "text-muted-foreground" : "text-destructive")}>
              {rangeOk ? t("looker.rangeHint") : t("looker.rangeInvalid")}
            </p>
          </div>
        </div>

        {[...busy].reverse().map((r) => (
          <LookerRunningPull
            key={r.id}
            label={requestLabel(r)}
            status={r.status as "pending" | "running"}
            progress={progressOf(r)}
            online={online}
          />
        ))}

        {stopped && (
          <LookerStoppedPull
            progress={stopped.progress}
            onContinue={continuePull}
            disabled={sending}
          />
        )}

        <LookerAutoPullSchedule companyId={agent.company_id} />

        <LookerGoogleLogin
          companyId={agent.company_id}
          online={online}
          failedAt={googleSignInFailedAt}
        />

        {requests.length > 0 && (
          <div className="rounded-lg border">
            <button
              type="button"
              className="flex w-full items-center justify-between gap-2 px-3 py-2 text-sm font-medium"
              onClick={() => setHistoryOpen((o) => !o)}
              aria-expanded={historyOpen}
            >
              <span className="flex items-center gap-2">
                {t("looker.history")}
                <Badge variant="outline" className="font-normal">
                  {requests.length}
                </Badge>
                {busy.length > 0 && (
                  <span className="flex items-center gap-1 text-xs font-normal text-muted-foreground">
                    <Loader2 className="h-3 w-3 animate-spin" />
                    {t("looker.status.running")}
                  </span>
                )}
              </span>
              <ChevronDown
                className={
                  "h-4 w-4 text-muted-foreground transition-transform" +
                  (historyOpen ? " rotate-180" : "")
                }
              />
            </button>
            {historyOpen && deletable.length > 0 && (
              <div className="flex flex-wrap items-center justify-between gap-2 border-t px-3 py-2">
                <label className="flex cursor-pointer items-center gap-2 text-sm">
                  <Checkbox
                    checked={allSelected ? true : selectedIds.length > 0 ? "indeterminate" : false}
                    onCheckedChange={(v) =>
                      setSelected(v ? new Set(deletable.map((r) => r.id)) : new Set())
                    }
                  />
                  {t("looker.selectAll")}
                </label>
                <div className="flex flex-wrap items-center gap-2">
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    disabled={selectedIds.length === 0}
                    onClick={() => void removeRequests(selectedIds)}
                  >
                    <Trash2 className="ms-1.5 h-3.5 w-3.5" />
                    {t("looker.deleteSelected").replace("{count}", String(selectedIds.length))}
                  </Button>
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    className="text-destructive hover:text-destructive"
                    onClick={() => setConfirmDeleteAll(true)}
                  >
                    <Trash2 className="ms-1.5 h-3.5 w-3.5" />
                    {t("looker.deleteAll")}
                  </Button>
                </div>
              </div>
            )}
            {historyOpen && (
              <div className="max-h-80 space-y-1.5 overflow-y-auto border-t p-2">
                {requests.map((r) => (
                  <div
                    key={r.id}
                    className={
                      "flex items-center justify-between gap-2 rounded-md border px-3 py-1.5 text-sm" +
                      (selected.has(r.id) ? " border-primary/40 bg-primary/5" : "")
                    }
                  >
                    <div className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-0.5">
                      {r.status !== "running" && (
                        <Checkbox
                          checked={selected.has(r.id)}
                          onCheckedChange={() => toggleSelected(r.id)}
                          aria-label={t("looker.selectRequest")}
                        />
                      )}
                      <span className="font-medium">{requestLabel(r)}</span>
                      {(() => {
                        const p = progressOf(r);
                        if (!p || p.total < 2) return null;
                        const missing = r.status === "running" ? 0 : missingDays(p).length;
                        return (
                          <span
                            className={
                              "text-xs tabular-nums " +
                              (missing ? "text-destructive" : "text-muted-foreground")
                            }
                          >
                            {t("lookerProgress.daysShort")
                              .replace("{done}", String(p.done.length))
                              .replace("{total}", String(p.total))}
                          </span>
                        );
                      })()}
                      <span className="text-xs text-muted-foreground">
                        {formatDateTime(r.created_at)}
                      </span>
                      {r.message && (
                        <span className="min-w-0 break-words text-xs text-muted-foreground">
                          {cleanMessage(r.message)}
                        </span>
                      )}
                    </div>
                    <div className="flex shrink-0 items-center gap-1">
                      <Badge variant={STATUS_VARIANT[r.status]} className="gap-1">
                        {r.status === "running" && <Loader2 className="h-3 w-3 animate-spin" />}
                        {t(`looker.status.${r.status}`)}
                      </Badge>
                      {r.status !== "running" && (
                        <Button
                          type="button"
                          size="icon"
                          variant="ghost"
                          className="h-7 w-7 text-muted-foreground hover:text-destructive"
                          title={t("looker.deleteRequest")}
                          onClick={() => void removeRequests([r.id])}
                        >
                          <Trash2 className="h-3.5 w-3.5" />
                        </Button>
                      )}
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>
        )}
      </CardContent>

      <AlertDialog open={confirmDeleteAll} onOpenChange={setConfirmDeleteAll}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>{t("looker.deleteAllTitle")}</AlertDialogTitle>
            <AlertDialogDescription>{t("looker.deleteAllDesc")}</AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>{t("admin.cancel")}</AlertDialogCancel>
            <AlertDialogAction
              className="bg-destructive text-destructive-foreground hover:bg-destructive/90"
              onClick={() => void removeRequests("all")}
            >
              {t("looker.deleteAll")}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

      <AlertDialog open={confirmOpen} onOpenChange={setConfirmOpen}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>
              {days > 1 ? t("looker.confirmRangeTitle") : t("looker.confirmTitle")}
            </AlertDialogTitle>
            <AlertDialogDescription>
              {days > 1
                ? t("looker.confirmRangeDesc")
                    .replace("{from}", formatDate(day))
                    .replace("{to}", formatDate(dayTo))
                    .replace("{count}", String(days))
                : t("looker.confirmDesc").replace("{date}", formatDate(day))}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>{t("admin.cancel")}</AlertDialogCancel>
            <AlertDialogAction onClick={() => void send(day, dayTo)}>
              {t("looker.confirmButton")}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </Card>
  );
}
