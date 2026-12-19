import { createFileRoute } from "@tanstack/react-router";
import { useServerFn } from "@tanstack/react-start";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useMemo, useRef, useState } from "react";
import { toast } from "sonner";
import {
  AlertTriangle,
  ArrowDown,
  ArrowUp,
  Eye,
  EyeOff,
  Link2,
  Loader2,
  RefreshCw,
  Search,
  Unlink,
  UserCog,
  Users,
  Radio,
} from "lucide-react";
import { supabase } from "@/integrations/supabase/client";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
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
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { checkIsAdmin } from "@/lib/reports.functions";
import {
  getHurrierConnection,
  hurrierConnectStart,
  hurrierConnectVerify,
  hurrierDisconnect,
  hurrierResendCode,
  hurrierSyncNow,
} from "@/lib/hurrier.functions";
import { errText } from "@/lib/error-text";
import { fetchAllRows } from "@/lib/supabase-paginate";
import { useLanguage, type TranslationKey } from "@/lib/i18n";
import { ClearFiltersButton } from "@/components/clear-filters-button";
import { usePersistentState } from "@/lib/use-persistent-state";

export const Route = createFileRoute("/_authenticated/admin/live")({
  component: LivePage,
});

// Partner Center's own statuses, in the order they're listed/sorted.
type LiveStatus =
  | "working"
  | "ready"
  | "late"
  | "break"
  | "starting"
  | "ending"
  | "available"
  | "temp_not_working"
  | "not_working"
  | "other";
const STATUSES: LiveStatus[] = [
  "working",
  "ready",
  "late",
  "break",
  "starting",
  "ending",
  "available",
  "temp_not_working",
  "not_working",
  "other",
];
// Always shown as cards on top; the rest only when someone is in them.
const MAIN_STATUSES: LiveStatus[] = ["working", "ready", "late", "break"];

type Summary = Record<string, number | null>;

interface LiveRow {
  external_id: string;
  rider_id: string | null;
  rider_name: string | null;
  status: string | null;
  status_label: string | null;
  metrics: Record<string, number | string | null>;
  updated_at: string;
  riders: { rider_name: string | null; id_number: string | null } | null;
}

const GREEN = {
  dot: "bg-emerald-500",
  badge: "bg-emerald-100 text-emerald-800 dark:bg-emerald-950 dark:text-emerald-300",
};
const GREY = { dot: "bg-muted-foreground/50", badge: "bg-muted text-muted-foreground" };
const STATUS_STYLE: Record<LiveStatus, { dot: string; badge: string }> = {
  working: GREEN,
  ready: {
    dot: "bg-sky-500",
    badge: "bg-sky-100 text-sky-800 dark:bg-sky-950 dark:text-sky-300",
  },
  late: {
    dot: "bg-red-500",
    badge: "bg-red-100 text-red-800 dark:bg-red-950 dark:text-red-300",
  },
  break: {
    dot: "bg-amber-500",
    badge: "bg-amber-100 text-amber-800 dark:bg-amber-950 dark:text-amber-300",
  },
  starting: {
    dot: "bg-teal-500",
    badge: "bg-teal-100 text-teal-800 dark:bg-teal-950 dark:text-teal-300",
  },
  ending: {
    dot: "bg-indigo-500",
    badge: "bg-indigo-100 text-indigo-800 dark:bg-indigo-950 dark:text-indigo-300",
  },
  available: GREEN,
  temp_not_working: {
    dot: "bg-orange-500",
    badge: "bg-orange-100 text-orange-800 dark:bg-orange-950 dark:text-orange-300",
  },
  not_working: GREY,
  other: { dot: "bg-violet-500", badge: "bg-violet-100 text-violet-800 dark:bg-violet-950" },
};

// The rider columns, in order. Shift start/end are shown as one column.
type Col = "utr" | "acceptance_rate" | "wallet_balance" | "vehicle" | "shift" | "phone";
const COLS: Col[] = ["utr", "acceptance_rate", "wallet_balance", "vehicle", "shift", "phone"];

const timeFmt = new Intl.DateTimeFormat("en-GB", {
  hour: "2-digit",
  minute: "2-digit",
  timeZone: "Asia/Riyadh",
});
const hhmm = (iso: unknown) => {
  if (typeof iso !== "string") return null;
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? null : timeFmt.format(d);
};
const fmtNum = (v: unknown, digits = 2) =>
  typeof v === "number" ? v.toLocaleString("en-US", { maximumFractionDigits: digits }) : "—";

const asStatus = (s: string | null): LiveStatus =>
  STATUSES.includes(s as LiveStatus) ? (s as LiveStatus) : "other";

function useNow(intervalMs: number) {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const id = setInterval(() => setNow(Date.now()), intervalMs);
    return () => clearInterval(id);
  }, [intervalMs]);
  return now;
}

function sinceText(iso: string | null, now: number, t: (k: TranslationKey) => string) {
  if (!iso) return t("live.never");
  const mins = Math.max(0, Math.floor((now - new Date(iso).getTime()) / 60_000));
  if (mins < 1) return t("live.justNow");
  if (mins < 60) return t("live.minutesAgo").replace("{n}", String(mins));
  return t("live.hoursAgo").replace("{n}", String(Math.floor(mins / 60)));
}

function LivePage() {
  const { t } = useLanguage();
  const queryClient = useQueryClient();
  const isAdminFn = useServerFn(checkIsAdmin);
  const getConnectionFn = useServerFn(getHurrierConnection);
  const syncFn = useServerFn(hurrierSyncNow);
  const resendFn = useServerFn(hurrierResendCode);
  const disconnectFn = useServerFn(hurrierDisconnect);

  const adminCheck = useQuery({ queryKey: ["is-admin"], queryFn: () => isAdminFn() });
  const isStaff = !!adminCheck.data?.isStaff;
  const companyId = adminCheck.data?.companyId ?? null;
  const now = useNow(30_000);

  // Admins: the full link (email, error). Staff: only the state, no email.
  const connectionQuery = useQuery({
    queryKey: ["hurrier-connection"],
    queryFn: () => getConnectionFn(),
    enabled: !!adminCheck.data && !isStaff,
  });
  const statusQuery = useQuery({
    queryKey: ["hurrier-status"],
    queryFn: async () => {
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const { data, error } = await (supabase as any).rpc("get_hurrier_status");
      if (error) throw error;
      const row = (data as { status: string; last_synced_at: string | null }[] | null)?.[0];
      return row ?? null;
    },
    enabled: !!adminCheck.data,
  });

  const connection = connectionQuery.data?.connection ?? null;
  const status = isStaff ? (statusQuery.data?.status ?? null) : (connection?.status ?? null);
  const lastSyncedAt = isStaff
    ? (statusQuery.data?.last_synced_at ?? null)
    : (connection?.lastSyncedAt ?? null);
  const linked = status === "connected" || status === "needs_reauth" || status === "error";

  const ridersQuery = useQuery({
    queryKey: ["hurrier-live-riders"],
    queryFn: () =>
      fetchAllRows<LiveRow>(({ from, to }) =>
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        (supabase as any)
          .from("hurrier_live_riders")
          .select(
            "external_id, rider_id, rider_name, status, status_label, metrics, updated_at, riders(rider_name, id_number)",
          )
          .order("external_id", { ascending: true })
          .range(from, to),
      ),
    enabled: linked,
  });

  // Realtime: a pull rewrites many rows at once, so changes are gathered
  // for half a second and then read again in one go.
  useEffect(() => {
    if (!companyId || !linked) return;
    let timer: ReturnType<typeof setTimeout> | null = null;
    const refresh = () => {
      if (timer) clearTimeout(timer);
      timer = setTimeout(() => {
        void queryClient.invalidateQueries({ queryKey: ["hurrier-live-riders"] });
        void queryClient.invalidateQueries({ queryKey: ["hurrier-connection"] });
        void queryClient.invalidateQueries({ queryKey: ["hurrier-status"] });
      }, 500);
    };
    const channel = supabase
      .channel(`hurrier-live-${companyId}`)
      .on(
        "postgres_changes",
        {
          event: "*",
          schema: "public",
          table: "hurrier_live_riders",
          filter: `company_id=eq.${companyId}`,
        },
        refresh,
      )
      .on(
        "postgres_changes",
        {
          event: "*",
          schema: "public",
          table: "hurrier_connections",
          filter: `company_id=eq.${companyId}`,
        },
        refresh,
      )
      .subscribe();
    return () => {
      if (timer) clearTimeout(timer);
      void supabase.removeChannel(channel);
    };
  }, [companyId, linked, queryClient]);

  // While the page is open, ask for a pull every minute; the server only
  // pulls if the data is stale, and Realtime brings the result back.
  useEffect(() => {
    if (status !== "connected") return;
    const tick = () => void syncFn({ data: {} }).catch(() => undefined);
    tick();
    const id = setInterval(tick, 60_000);
    return () => clearInterval(id);
  }, [status, syncFn]);

  const [modal, setModal] = useState<{ step: "credentials" | "code"; email: string } | null>(null);
  const [syncing, setSyncing] = useState(false);
  const [reauthing, setReauthing] = useState(false);
  const [confirmDisconnect, setConfirmDisconnect] = useState(false);
  const [disconnecting, setDisconnecting] = useState(false);

  const refetchAll = () => {
    void queryClient.invalidateQueries({ queryKey: ["hurrier-connection"] });
    void queryClient.invalidateQueries({ queryKey: ["hurrier-status"] });
    void queryClient.invalidateQueries({ queryKey: ["hurrier-live-riders"] });
  };

  const handleSyncNow = async () => {
    setSyncing(true);
    try {
      await syncFn({ data: { force: true } });
      refetchAll();
    } catch (err) {
      toast.error(errText(err, t("live.failed")));
      refetchAll();
    } finally {
      setSyncing(false);
    }
  };

  // Session ended: straight to the code step — reusing a login still
  // waiting for its code, or starting one with the saved login.
  const handleReauth = async () => {
    const pendingEmail = connectionQuery.data?.pendingEmail;
    if (pendingEmail) {
      setModal({ step: "code", email: pendingEmail });
      return;
    }
    setReauthing(true);
    try {
      const res = await resendFn();
      if (res.needsCode) setModal({ step: "code", email: res.email });
      else {
        toast.success(t("live.connectedToast"));
        refetchAll();
      }
    } catch (err) {
      toast.error(errText(err, t("live.failed")));
    } finally {
      setReauthing(false);
    }
  };

  const handleDisconnect = async () => {
    setDisconnecting(true);
    try {
      await disconnectFn();
      toast.success(t("live.disconnectedToast"));
      setConfirmDisconnect(false);
      queryClient.setQueryData(["hurrier-live-riders"], []);
      refetchAll();
    } catch (err) {
      toast.error(errText(err, t("live.failed")));
    } finally {
      setDisconnecting(false);
    }
  };

  if (adminCheck.isLoading || (!isStaff && connectionQuery.isLoading) || statusQuery.isLoading) {
    return (
      <div className="flex justify-center py-16">
        <Loader2 className="h-6 w-6 animate-spin text-muted-foreground" />
      </div>
    );
  }

  const header = (
    <div className="flex items-center gap-2">
      <Radio className="h-5 w-5 text-primary" />
      <div>
        <h1 className="text-xl font-semibold">{t("live.title")}</h1>
        <p className="text-sm text-muted-foreground">{t("live.desc")}</p>
      </div>
    </div>
  );

  if (!linked) {
    return (
      <div className="space-y-4">
        {header}
        <Card className="mx-auto max-w-2xl">
          <CardContent className="flex flex-col items-center gap-4 py-12 text-center">
            <div className="flex h-16 w-16 items-center justify-center rounded-full bg-primary/10">
              <Link2 className="h-8 w-8 text-primary" />
            </div>
            <div className="space-y-1">
              <h2 className="text-lg font-semibold">{t("live.connectTitle")}</h2>
              <p className="max-w-md text-sm text-muted-foreground">
                {isStaff ? t("live.notLinkedStaff") : t("live.connectDesc")}
              </p>
            </div>
            {!isStaff && (
              <Button
                size="lg"
                onClick={() =>
                  setModal(
                    connectionQuery.data?.pendingEmail
                      ? { step: "code", email: connectionQuery.data.pendingEmail }
                      : { step: "credentials", email: "" },
                  )
                }
              >
                <Link2 className="h-4 w-4" />
                {t("live.connectButton")}
              </Button>
            )}
          </CardContent>
        </Card>
        {modal && (
          <ConnectDialog
            initial={modal}
            onClose={() => setModal(null)}
            onDone={() => {
              setModal(null);
              refetchAll();
            }}
          />
        )}
      </div>
    );
  }

  const statusChip =
    status === "connected"
      ? { label: t("live.statusConnected"), dot: "bg-emerald-500", pulse: true }
      : status === "needs_reauth"
        ? { label: t("live.statusNeedsReauth"), dot: "bg-amber-500", pulse: false }
        : { label: t("live.statusError"), dot: "bg-destructive", pulse: false };

  return (
    <div className="space-y-4">
      {header}

      {!isStaff && (
        <Card>
          <CardContent className="flex flex-col gap-3 p-4 sm:flex-row sm:items-center sm:justify-between">
            <div className="flex min-w-0 flex-wrap items-center gap-x-4 gap-y-1 text-sm">
              <span className="inline-flex items-center gap-2 font-medium">
                <span className="relative flex h-2.5 w-2.5">
                  {statusChip.pulse && (
                    <span
                      className={`absolute inline-flex h-full w-full animate-ping rounded-full opacity-60 ${statusChip.dot}`}
                    />
                  )}
                  <span
                    className={`relative inline-flex h-2.5 w-2.5 rounded-full ${statusChip.dot}`}
                  />
                </span>
                {statusChip.label}
              </span>
              <span className="truncate text-muted-foreground" dir="ltr">
                {connection?.email}
              </span>
              <span className="text-muted-foreground">
                {t("live.lastUpdate")}: {sinceText(lastSyncedAt, now, t)}
              </span>
            </div>
            <div className="flex flex-wrap gap-2">
              <Button
                size="sm"
                variant="outline"
                onClick={() => void handleSyncNow()}
                disabled={syncing || status === "needs_reauth"}
              >
                <RefreshCw className={`h-4 w-4 ${syncing ? "animate-spin" : ""}`} />
                {t("live.refreshNow")}
              </Button>
              <Button
                size="sm"
                variant="outline"
                onClick={() => setModal({ step: "credentials", email: "" })}
              >
                <UserCog className="h-4 w-4" />
                {t("live.changeAccount")}
              </Button>
              <Button
                size="sm"
                variant="ghost"
                className="text-destructive hover:text-destructive"
                onClick={() => setConfirmDisconnect(true)}
              >
                <Unlink className="h-4 w-4" />
                {t("live.disconnect")}
              </Button>
            </div>
          </CardContent>
          {status === "error" && connection?.lastError && (
            <p className="border-t px-4 py-2 text-xs text-destructive">{connection.lastError}</p>
          )}
        </Card>
      )}

      {!isStaff && status === "needs_reauth" && (
        <div className="flex flex-col gap-3 rounded-lg border border-amber-300 bg-amber-50 p-4 text-amber-900 sm:flex-row sm:items-center sm:justify-between dark:border-amber-800 dark:bg-amber-950/40 dark:text-amber-200">
          <span className="flex items-center gap-2 text-sm font-medium">
            <AlertTriangle className="h-4 w-4 shrink-0" />
            {t("live.reauthBanner")}
          </span>
          <Button
            size="sm"
            className="bg-amber-600 text-white hover:bg-amber-700"
            onClick={() => void handleReauth()}
            disabled={reauthing}
          >
            {reauthing && <Loader2 className="h-4 w-4 animate-spin" />}
            {t("live.reauthButton")}
          </Button>
        </div>
      )}

      {isStaff && (
        <p className="text-xs text-muted-foreground">
          {t("live.lastUpdate")}: {sinceText(lastSyncedAt, now, t)}
        </p>
      )}

      <LiveData
        rows={ridersQuery.data ?? []}
        loading={ridersQuery.isLoading}
        now={now}
        summary={isStaff ? null : (connection?.summary ?? null)}
      />

      {modal && (
        <ConnectDialog
          initial={modal}
          onClose={() => setModal(null)}
          onDone={() => {
            setModal(null);
            refetchAll();
          }}
        />
      )}

      <AlertDialog open={confirmDisconnect} onOpenChange={setConfirmDisconnect}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>{t("live.disconnectTitle")}</AlertDialogTitle>
            <AlertDialogDescription>{t("live.disconnectDesc")}</AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel disabled={disconnecting}>{t("live.cancel")}</AlertDialogCancel>
            <AlertDialogAction
              className="bg-destructive text-destructive-foreground hover:bg-destructive/90"
              disabled={disconnecting}
              onClick={(e) => {
                e.preventDefault();
                void handleDisconnect();
              }}
            >
              {disconnecting && <Loader2 className="h-4 w-4 animate-spin" />}
              {t("live.disconnect")}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}

// ---------------------------------------------------------------------------

function ConnectDialog({
  initial,
  onClose,
  onDone,
}: {
  initial: { step: "credentials" | "code"; email: string };
  onClose: () => void;
  onDone: () => void;
}) {
  const { t } = useLanguage();
  const startFn = useServerFn(hurrierConnectStart);
  const verifyFn = useServerFn(hurrierConnectVerify);
  const resendFn = useServerFn(hurrierResendCode);
  const [step, setStep] = useState(initial.step);
  const [email, setEmail] = useState(initial.email);
  const [password, setPassword] = useState("");
  const [showPassword, setShowPassword] = useState(false);
  const [code, setCode] = useState("");
  const [busy, setBusy] = useState(false);
  const [resending, setResending] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const done = () => {
    toast.success(t("live.connectedToast"));
    onDone();
  };

  const submitCredentials = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      const res = await startFn({ data: { email: email.trim(), password } });
      if (res.needsCode) {
        setStep("code");
        setCode("");
      } else done();
    } catch (err) {
      setError(errText(err, t("live.failed")));
    } finally {
      setBusy(false);
    }
  };

  const submitCode = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      await verifyFn({ data: { code: code.trim() } });
      done();
    } catch (err) {
      setError(errText(err, t("live.failed")));
    } finally {
      setBusy(false);
    }
  };

  const resend = async () => {
    setResending(true);
    setError(null);
    try {
      const res = await resendFn();
      if (!res.needsCode) done();
      else toast.success(t("live.resent"));
    } catch (err) {
      setError(errText(err, t("live.failed")));
    } finally {
      setResending(false);
    }
  };

  return (
    <Dialog open onOpenChange={(o) => !o && !busy && onClose()}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            <Link2 className="h-5 w-5 text-primary" />
            {t("live.connectTitle")}
          </DialogTitle>
          <DialogDescription>
            {step === "credentials" ? t("live.credentialsHint") : t("live.codeSent")}
          </DialogDescription>
        </DialogHeader>

        {/* Two steps, shown as a short progress line. */}
        <div className="flex gap-1.5">
          <span className="h-1 flex-1 rounded-full bg-primary" />
          <span
            className={`h-1 flex-1 rounded-full ${step === "code" ? "bg-primary" : "bg-muted"}`}
          />
        </div>

        {step === "credentials" ? (
          <form onSubmit={(e) => void submitCredentials(e)} className="space-y-4">
            <div className="space-y-1.5">
              <Label htmlFor="hurrier-email">{t("live.emailLabel")}</Label>
              <Input
                id="hurrier-email"
                type="email"
                dir="ltr"
                autoComplete="off"
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                required
                autoFocus
              />
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="hurrier-password">{t("live.passwordLabel")}</Label>
              <div className="relative" dir="ltr">
                <Input
                  id="hurrier-password"
                  type={showPassword ? "text" : "password"}
                  dir="ltr"
                  autoComplete="new-password"
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  className="pe-10"
                  required
                />
                <button
                  type="button"
                  onClick={() => setShowPassword((v) => !v)}
                  title={showPassword ? t("live.hidePassword") : t("live.showPassword")}
                  className="absolute inset-y-0 end-0 flex w-10 items-center justify-center text-muted-foreground hover:text-foreground"
                >
                  {showPassword ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
                </button>
              </div>
            </div>
            {error && <p className="text-sm text-destructive">{error}</p>}
            <Button type="submit" className="w-full" disabled={busy || !email || !password}>
              {busy && <Loader2 className="h-4 w-4 animate-spin" />}
              {t("live.continue")}
            </Button>
          </form>
        ) : (
          <form onSubmit={(e) => void submitCode(e)} className="space-y-4">
            {email && (
              <p className="text-center text-sm text-muted-foreground" dir="ltr">
                {email}
              </p>
            )}
            <div className="space-y-1.5">
              <Label htmlFor="hurrier-code">{t("live.codeLabel")}</Label>
              <Input
                id="hurrier-code"
                inputMode="numeric"
                autoComplete="one-time-code"
                dir="ltr"
                className="text-center text-lg tracking-[0.4em]"
                value={code}
                onChange={(e) => setCode(e.target.value.replace(/\s/g, ""))}
                required
                autoFocus
              />
            </div>
            {error && <p className="text-sm text-destructive">{error}</p>}
            <Button type="submit" className="w-full" disabled={busy || !code}>
              {busy && <Loader2 className="h-4 w-4 animate-spin" />}
              {t("live.confirm")}
            </Button>
            <div className="flex items-center justify-between text-sm">
              <button
                type="button"
                className="text-muted-foreground hover:text-foreground disabled:opacity-50"
                onClick={() => {
                  setStep("credentials");
                  setError(null);
                }}
                disabled={busy}
              >
                {t("live.back")}
              </button>
              <button
                type="button"
                className="inline-flex items-center gap-1 font-medium text-primary hover:underline disabled:opacity-50"
                onClick={() => void resend()}
                disabled={resending || busy}
              >
                {resending && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
                {t("live.resend")}
              </button>
            </div>
          </form>
        )}
      </DialogContent>
    </Dialog>
  );
}

// ---------------------------------------------------------------------------

type SortKey = "name" | "id" | "status" | Col;

function LiveData({
  rows,
  loading,
  now,
  summary,
}: {
  rows: LiveRow[];
  loading: boolean;
  now: number;
  // Company-wide numbers (admins only).
  summary: Summary | null;
}) {
  const { t } = useLanguage();
  const [search, setSearch] = usePersistentState("live.search", "");
  const [statusFilter, setStatusFilter] = usePersistentState<LiveStatus | "all">(
    "live.status",
    "all",
  );
  const [sort, setSort] = usePersistentState<{ key: SortKey; dir: 1 | -1 }>("live.sort", {
    key: "status",
    dir: 1,
  });
  const filtersActive =
    search.trim() !== "" || statusFilter !== "all" || sort.key !== "status" || sort.dir !== 1;
  const clearFilters = () => {
    setSearch("");
    setStatusFilter("all");
    setSort({ key: "status", dir: 1 });
  };

  const name = (r: LiveRow) => r.riders?.rider_name || r.rider_name || "—";
  const idText = (r: LiveRow) => r.riders?.id_number || r.external_id;

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    return rows.filter((r) => {
      if (statusFilter !== "all" && asStatus(r.status) !== statusFilter) return false;
      if (!q) return true;
      return [name(r), idText(r), r.external_id, String(r.metrics?.phone ?? "")].some((v) =>
        v.toLowerCase().includes(q),
      );
    });
  }, [rows, search, statusFilter]);

  const sorted = useMemo(() => {
    const value = (r: LiveRow): string | number => {
      if (sort.key === "name") return name(r);
      if (sort.key === "id") return idText(r);
      if (sort.key === "status") return STATUSES.indexOf(asStatus(r.status));
      const v = r.metrics?.[sort.key === "shift" ? "shift_started_at" : sort.key];
      return typeof v === "number" ? v : (v ?? "");
    };
    return [...filtered].sort((a, b) => {
      const va = value(a);
      const vb = value(b);
      const c =
        typeof va === "number" && typeof vb === "number"
          ? va - vb
          : String(va).localeCompare(String(vb), "ar");
      return c * sort.dir;
    });
  }, [filtered, sort]);

  // Status counts from all rows (not the status filter), so the cards keep
  // their numbers while one of them is selected; search still applies.
  const counts = useMemo(() => {
    const q = search.trim().toLowerCase();
    const c = Object.fromEntries(STATUSES.map((s) => [s, 0])) as Record<LiveStatus, number>;
    for (const r of rows) {
      if (q && ![name(r), idText(r), r.external_id].some((v) => v.toLowerCase().includes(q)))
        continue;
      c[asStatus(r.status)] += 1;
    }
    return c;
  }, [rows, search]);

  const avg = (key: string) => {
    const vals = filtered
      .map((r) => r.metrics?.[key])
      .filter((v): v is number => typeof v === "number");
    return vals.length ? vals.reduce((a, b) => a + b, 0) / vals.length : null;
  };
  const avgUtr = avg("utr");
  const avgAcceptance = avg("acceptance_rate");

  const shownStatuses = STATUSES.filter((s) => MAIN_STATUSES.includes(s) || counts[s] > 0);

  const toggleSort = (key: SortKey) =>
    setSort((s) => (s.key === key ? { key, dir: s.dir === 1 ? -1 : 1 } : { key, dir: 1 }));

  const SortHead = ({ k, children }: { k: SortKey; children: React.ReactNode }) => (
    <TableHead>
      <button
        type="button"
        onClick={() => toggleSort(k)}
        className="inline-flex items-center gap-1 whitespace-nowrap hover:text-foreground"
      >
        {children}
        {sort.key === k &&
          (sort.dir === 1 ? <ArrowUp className="h-3 w-3" /> : <ArrowDown className="h-3 w-3" />)}
      </button>
    </TableHead>
  );

  const cell = (r: LiveRow, c: Col): React.ReactNode => {
    const m = r.metrics ?? {};
    if (c === "utr") return fmtNum(m.utr);
    if (c === "acceptance_rate")
      return typeof m.acceptance_rate === "number" ? `${fmtNum(m.acceptance_rate, 1)}%` : "—";
    if (c === "wallet_balance")
      return (
        <span
          className={
            typeof m.wallet_balance === "number" && m.wallet_balance < 0 ? "text-destructive" : ""
          }
        >
          {fmtNum(m.wallet_balance)}
        </span>
      );
    if (c === "shift") {
      const a = hhmm(m.shift_started_at);
      const b = hhmm(m.shift_ended_at);
      return a || b ? `${a ?? "?"} – ${b ?? "?"}` : "—";
    }
    const v = m[c];
    return v == null || v === "" ? "—" : String(v);
  };

  return (
    <>
      {summary && (
        <div className="grid grid-cols-2 gap-3 sm:grid-cols-4 lg:grid-cols-7">
          <Kpi label={t("live.sum.checkedIn")} value={summary.checked_in} />
          <Kpi label={t("live.sum.checkedInLate")} value={summary.checked_in_late} />
          <Kpi label={t("live.sum.notCheckedIn")} value={summary.not_checked_in} />
          <Kpi label={t("live.sum.ordersTotal")} value={summary.orders_total} />
          <Kpi label={t("live.sum.ordersCompleted")} value={summary.orders_completed} />
          <Kpi label={t("live.sum.ordersCanceled")} value={summary.orders_canceled} />
          <Kpi label={t("live.sum.acceptance")} value={summary.acceptance_rate} suffix="%" />
        </div>
      )}

      <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-5 xl:grid-cols-7">
        <Kpi label={t("live.kpiTotal")} value={filtered.length} icon />
        {shownStatuses.map((s) => (
          <Kpi
            key={s}
            label={t(`live.status.${s}`)}
            value={counts[s]}
            dot={STATUS_STYLE[s].dot}
            active={statusFilter === s}
            onClick={() => setStatusFilter((f) => (f === s ? "all" : s))}
          />
        ))}
        <Kpi label={t("live.avgUtr")} value={avgUtr} />
        <Kpi label={t("live.avgAcceptance")} value={avgAcceptance} suffix="%" />
      </div>

      <Card>
        <CardHeader className="flex flex-col gap-3 space-y-0 sm:flex-row sm:items-center sm:justify-between">
          <div>
            <CardTitle className="flex items-center gap-2 text-base">
              {t("live.ridersTitle")}
              <Badge variant="secondary" className="font-normal">
                {sorted.length}
              </Badge>
            </CardTitle>
            <CardDescription className="sr-only">{t("live.desc")}</CardDescription>
          </div>
          <div className="flex flex-col gap-2 sm:flex-row">
            <div className="relative">
              <Search className="pointer-events-none absolute start-2.5 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" />
              <Input
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                placeholder={t("live.searchPlaceholder")}
                className="h-9 w-full ps-8 sm:w-64"
              />
            </div>
            <Select
              value={statusFilter}
              onValueChange={(v) => setStatusFilter(v as LiveStatus | "all")}
            >
              <SelectTrigger className="h-9 w-full sm:w-44">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="all">{t("live.allStatuses")}</SelectItem>
                {STATUSES.map((s) => (
                  <SelectItem key={s} value={s}>
                    {t(`live.status.${s}`)}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
            <ClearFiltersButton show={filtersActive} onClear={clearFilters} />
          </div>
        </CardHeader>
        <CardContent className="p-0">
          {loading ? (
            <div className="flex justify-center py-10">
              <Loader2 className="h-5 w-5 animate-spin text-muted-foreground" />
            </div>
          ) : sorted.length === 0 ? (
            <p className="py-10 text-center text-sm text-muted-foreground">
              {rows.length === 0 ? t("live.empty") : t("live.noMatches")}
            </p>
          ) : (
            <div className="overflow-x-auto">
              <Table>
                <TableHeader>
                  <TableRow>
                    <SortHead k="name">{t("live.colName")}</SortHead>
                    <SortHead k="id">{t("live.colId")}</SortHead>
                    <SortHead k="status">{t("live.colStatus")}</SortHead>
                    {COLS.map((c) => (
                      <SortHead key={c} k={c}>
                        {t(`live.col.${c}`)}
                      </SortHead>
                    ))}
                    <TableHead className="whitespace-nowrap">{t("live.colUpdated")}</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {sorted.map((r) => {
                    const s = asStatus(r.status);
                    const reason = r.metrics?.break_reason;
                    return (
                      <TableRow key={r.external_id}>
                        <TableCell className="font-medium whitespace-nowrap">
                          {name(r)}
                          {!r.rider_id && (
                            <span className="ms-2 rounded bg-muted px-1.5 py-0.5 text-[10px] font-normal text-muted-foreground">
                              {t("live.notInRoster")}
                            </span>
                          )}
                        </TableCell>
                        <TableCell className="font-mono text-xs" dir="ltr">
                          {idText(r)}
                        </TableCell>
                        <TableCell>
                          <span
                            className={`inline-flex items-center gap-1.5 rounded-full px-2 py-0.5 text-xs font-medium whitespace-nowrap ${STATUS_STYLE[s].badge}`}
                          >
                            <span className={`h-1.5 w-1.5 rounded-full ${STATUS_STYLE[s].dot}`} />
                            {s === "other" && r.status ? r.status : t(`live.status.${s}`)}
                          </span>
                          {typeof reason === "string" && reason && (
                            <span className="ms-1.5 text-[11px] whitespace-nowrap text-muted-foreground">
                              {reason}
                            </span>
                          )}
                        </TableCell>
                        {COLS.map((c) => (
                          <TableCell
                            key={c}
                            className="text-sm whitespace-nowrap tabular-nums"
                            dir="ltr"
                          >
                            {cell(r, c)}
                          </TableCell>
                        ))}
                        <TableCell className="text-xs whitespace-nowrap text-muted-foreground">
                          {sinceText(r.updated_at, now, t)}
                        </TableCell>
                      </TableRow>
                    );
                  })}
                </TableBody>
              </Table>
            </div>
          )}
        </CardContent>
      </Card>
    </>
  );
}

function Kpi({
  label,
  value,
  suffix,
  dot,
  icon,
  active,
  onClick,
}: {
  label: string;
  value: number | null | undefined;
  suffix?: string;
  dot?: string;
  icon?: boolean;
  active?: boolean;
  onClick?: () => void;
}) {
  const body = (
    <>
      <span className="flex items-center gap-1.5 text-xs text-muted-foreground">
        {dot && <span className={`h-2 w-2 rounded-full ${dot}`} />}
        {icon && <Users className="h-3.5 w-3.5" />}
        <span className="truncate">{label}</span>
      </span>
      <span className="text-2xl font-semibold tabular-nums">
        {typeof value === "number"
          ? `${value.toLocaleString("en-US", { maximumFractionDigits: 2 })}${suffix ?? ""}`
          : "—"}
      </span>
    </>
  );
  const cls = `flex flex-col gap-1 rounded-xl border bg-card p-3 text-start shadow-sm transition-colors ${
    active ? "border-primary ring-1 ring-primary" : ""
  }`;
  return onClick ? (
    <button type="button" onClick={onClick} className={`${cls} hover:bg-accent/40`}>
      {body}
    </button>
  ) : (
    <div className={cls}>{body}</div>
  );
}
