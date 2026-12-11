import { createFileRoute } from "@tanstack/react-router";
import { useMemo, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useServerFn } from "@tanstack/react-start";
import { toast } from "sonner";
import { Bot, CloudDownload, Loader2, LogIn, Pencil, Plus, RefreshCw, Trash2 } from "lucide-react";
import { supabase } from "@/integrations/supabase/client";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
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
import { DateInputDMY } from "@/components/date-input-dmy";
import { formatDate, formatDateTime } from "@/lib/date-format";
import { errText } from "@/lib/error-text";
import { useLanguage } from "@/lib/i18n";
import { provisionLookerBot, removeLookerCompany } from "@/lib/looker-admin.functions";

export const Route = createFileRoute("/_authenticated/super-admin/looker")({
  component: LookerCompaniesPage,
});

type LoginStatus = "none" | "pending" | "opened" | "done" | "failed";

interface PullCompany {
  company_id: string;
  google_email: string;
  start_date: string | null;
  enabled: boolean;
  mandoobi_email: string | null;
  bot_user_id: string | null;
  creds_saved: boolean;
  login_status: LoginStatus;
  login_message: string | null;
  login_requested_at: string | null;
  created_at: string;
}

interface Agent {
  company_id: string;
  machine: string | null;
  last_seen_at: string;
}

// The new table isn't in the generated Supabase types.
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const db = supabase as any;

// The PC checks in every ~30s; a couple of missed beats still counts as on.
const ONLINE_MS = 2 * 60_000;

const LOGIN_VARIANT: Record<LoginStatus, "secondary" | "default" | "destructive" | "outline"> = {
  none: "outline",
  pending: "secondary",
  opened: "secondary",
  done: "default",
  failed: "destructive",
};

function weekAgoIso() {
  const d = new Date();
  d.setDate(d.getDate() - 7);
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

function LookerCompaniesPage() {
  const { t } = useLanguage();
  const queryClient = useQueryClient();

  const rows = useQuery({
    queryKey: ["looker-pull-companies"],
    queryFn: async () => {
      const { data, error } = await db
        .from("looker_sync_companies")
        .select(
          "company_id, google_email, start_date, enabled, mandoobi_email, bot_user_id, creds_saved, login_status, login_message, login_requested_at, created_at",
        )
        .order("created_at", { ascending: true });
      if (error) {
        // The migration hasn't been run yet.
        if (/looker_sync_companies/.test(error.message ?? "")) return null;
        throw new Error(error.message);
      }
      return (data ?? []) as PullCompany[];
    },
    staleTime: 0,
    // Keep polling while the PC still has something to pick up.
    refetchInterval: (q) =>
      (q.state.data as PullCompany[] | null | undefined)?.some(
        (r) => r.login_status === "pending" || r.login_status === "opened" || !r.creds_saved,
      )
        ? 4000
        : 30_000,
  });

  const companies = useQuery({
    queryKey: ["looker-pull-company-names"],
    queryFn: async () => {
      const { data, error } = await supabase.from("companies").select("id, name").order("name");
      if (error) throw new Error(error.message);
      return data ?? [];
    },
  });

  const agents = useQuery({
    queryKey: ["looker-pull-agents"],
    queryFn: async () => {
      const { data, error } = await db
        .from("looker_sync_agents")
        .select("company_id, machine, last_seen_at");
      if (error) return [] as Agent[];
      return (data ?? []) as Agent[];
    },
    refetchInterval: 30_000,
  });

  const nameOf = useMemo(() => {
    const m = new Map((companies.data ?? []).map((c) => [c.id, c.name]));
    return (id: string) => m.get(id) ?? id.slice(0, 8);
  }, [companies.data]);

  const agentOf = useMemo(
    () => new Map((agents.data ?? []).map((a) => [a.company_id, a])),
    [agents.data],
  );
  const lastSeen = (agents.data ?? []).reduce<string | null>(
    (max, a) => (!max || a.last_seen_at > max ? a.last_seen_at : max),
    null,
  );
  const pcOnline = !!lastSeen && Date.now() - new Date(lastSeen).getTime() < ONLINE_MS;

  const [editing, setEditing] = useState<PullCompany | "new" | null>(null);
  const [deleting, setDeleting] = useState<PullCompany | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const provisionFn = useServerFn(provisionLookerBot);
  const removeFn = useServerFn(removeLookerCompany);

  const refresh = () => {
    queryClient.invalidateQueries({ queryKey: ["looker-pull-companies"] });
    queryClient.invalidateQueries({ queryKey: ["looker-pull-agents"] });
  };

  const update = async (row: PullCompany, patch: Record<string, unknown>, done?: string) => {
    setBusy(row.company_id);
    try {
      const { error } = await db
        .from("looker_sync_companies")
        .update(patch)
        .eq("company_id", row.company_id);
      if (error) throw new Error(error.message);
      if (done) toast.success(done);
      refresh();
    } catch (e) {
      toast.error(errText(e, t("lookerAdmin.saveFailed")));
    } finally {
      setBusy(null);
    }
  };

  const requestLogin = (row: PullCompany) =>
    update(
      row,
      {
        login_status: "pending",
        login_message: null,
        login_requested_at: new Date().toISOString(),
      },
      t("lookerAdmin.loginRequested"),
    );

  const remove = async () => {
    if (!deleting) return;
    const row = deleting;
    setDeleting(null);
    setBusy(row.company_id);
    try {
      await removeFn({ data: { companyId: row.company_id } });
      toast.success(t("lookerAdmin.deleted"));
      refresh();
    } catch (e) {
      toast.error(errText(e, t("lookerAdmin.saveFailed")));
    } finally {
      setBusy(null);
    }
  };

  const provision = async (row: PullCompany) => {
    setBusy(row.company_id);
    try {
      await provisionFn({ data: { companyId: row.company_id } });
      toast.success(t("lookerAdmin.botReady"));
      refresh();
    } catch (e) {
      toast.error(errText(e, t("lookerAdmin.saveFailed")));
    } finally {
      setBusy(null);
    }
  };

  const loginLabel: Record<LoginStatus, string> = {
    none: t("lookerAdmin.loginNone"),
    pending: t("lookerAdmin.loginPending"),
    opened: t("lookerAdmin.loginOpened"),
    done: t("lookerAdmin.loginDone"),
    failed: t("lookerAdmin.loginFailed"),
  };

  const list = rows.data ?? [];
  const usedIds = new Set(list.map((r) => r.company_id));

  return (
    <Card className="animate-in fade-in slide-in-from-bottom-2 duration-500 fill-mode-[backwards]">
      <CardHeader>
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="space-y-1.5">
            <CardTitle className="flex flex-wrap items-center gap-2">
              <CloudDownload className="h-5 w-5" />
              {t("lookerAdmin.title")}
              {rows.data !== null && (
                <Badge variant={pcOnline ? "default" : "destructive"} className="font-normal">
                  {pcOnline ? t("lookerAdmin.pcOnline") : t("lookerAdmin.pcOffline")}
                </Badge>
              )}
            </CardTitle>
            <CardDescription>{t("lookerAdmin.desc")}</CardDescription>
          </div>
          {rows.data !== null && (
            <Button onClick={() => setEditing("new")} disabled={rows.isLoading}>
              <Plus className="h-4 w-4" />
              {t("lookerAdmin.add")}
            </Button>
          )}
        </div>
      </CardHeader>
      <CardContent className="space-y-3">
        {rows.isLoading ? (
          <div className="flex justify-center py-8">
            <Loader2 className="h-6 w-6 animate-spin text-muted-foreground" />
          </div>
        ) : rows.isError ? (
          <p className="text-sm text-destructive">
            {errText(rows.error, t("lookerAdmin.saveFailed"))}
          </p>
        ) : rows.data === null ? (
          <p className="rounded-md border border-dashed p-4 text-sm text-muted-foreground">
            {t("lookerAdmin.notReady")}
          </p>
        ) : list.length === 0 ? (
          <p className="rounded-md border border-dashed p-4 text-center text-sm text-muted-foreground">
            {t("lookerAdmin.empty")}
          </p>
        ) : (
          list.map((row) => {
            const agent = agentOf.get(row.company_id);
            const seen = agent && Date.now() - new Date(agent.last_seen_at).getTime() < ONLINE_MS;
            const waitingLogin = row.login_status === "pending" || row.login_status === "opened";
            return (
              <div
                key={row.company_id}
                className={`space-y-3 rounded-lg border p-4 ${row.enabled ? "" : "bg-muted/40 opacity-75"}`}
              >
                <div className="flex flex-wrap items-start justify-between gap-2">
                  <div className="min-w-0 space-y-1">
                    <div className="font-semibold">{nameOf(row.company_id)}</div>
                    <div className="text-xs text-muted-foreground" dir="ltr">
                      {row.google_email}
                    </div>
                    {row.start_date && (
                      <div className="text-xs text-muted-foreground">
                        {t("lookerAdmin.startDate")}: {formatDate(row.start_date)}
                      </div>
                    )}
                  </div>
                  <div className="flex flex-wrap items-center gap-1.5">
                    {!row.enabled && <Badge variant="outline">{t("lookerAdmin.disabled")}</Badge>}
                    <Badge variant={seen ? "default" : "outline"} className="font-normal">
                      {seen ? t("lookerAdmin.agentOn") : t("lookerAdmin.agentOff")}
                    </Badge>
                    <Badge
                      variant={
                        !row.bot_user_id ? "destructive" : row.creds_saved ? "secondary" : "outline"
                      }
                      className="font-normal"
                    >
                      <Bot className="h-3 w-3" />
                      {!row.bot_user_id
                        ? t("lookerAdmin.botMissing")
                        : row.creds_saved
                          ? t("lookerAdmin.botReadyBadge")
                          : t("lookerAdmin.credsWaiting")}
                    </Badge>
                    <Badge variant={LOGIN_VARIANT[row.login_status]} className="font-normal">
                      {waitingLogin && <Loader2 className="h-3 w-3 animate-spin" />}
                      {loginLabel[row.login_status]}
                    </Badge>
                  </div>
                </div>

                {row.login_message && (
                  <p
                    className={`text-xs ${row.login_status === "failed" ? "text-destructive" : "text-muted-foreground"}`}
                  >
                    {row.login_message}
                  </p>
                )}
                {!row.bot_user_id && (
                  <p className="text-xs text-muted-foreground">{t("lookerAdmin.botMissingHint")}</p>
                )}
                {row.login_status === "opened" && (
                  <p className="text-xs text-muted-foreground">{t("lookerAdmin.openedHint")}</p>
                )}

                <div className="flex flex-wrap items-center gap-2">
                  <Button
                    size="sm"
                    variant={row.login_status === "done" ? "outline" : "default"}
                    disabled={busy === row.company_id || waitingLogin}
                    onClick={() => requestLogin(row)}
                  >
                    <LogIn className="h-4 w-4" />
                    {row.login_status === "done"
                      ? t("lookerAdmin.reLogin")
                      : t("lookerAdmin.requestLogin")}
                  </Button>
                  <Button
                    size="sm"
                    variant={row.bot_user_id ? "outline" : "default"}
                    disabled={busy === row.company_id}
                    onClick={() => provision(row)}
                    title={t("lookerAdmin.botResetHint")}
                  >
                    {busy === row.company_id ? (
                      <Loader2 className="h-4 w-4 animate-spin" />
                    ) : row.bot_user_id ? (
                      <RefreshCw className="h-4 w-4" />
                    ) : (
                      <Bot className="h-4 w-4" />
                    )}
                    {row.bot_user_id ? t("lookerAdmin.botReset") : t("lookerAdmin.botCreate")}
                  </Button>
                  <Button
                    size="sm"
                    variant="outline"
                    disabled={busy === row.company_id}
                    onClick={() => setEditing(row)}
                  >
                    <Pencil className="h-4 w-4" />
                    {t("lookerAdmin.edit")}
                  </Button>
                  <label className="flex cursor-pointer items-center gap-2 px-2 text-sm">
                    <Checkbox
                      checked={row.enabled}
                      disabled={busy === row.company_id}
                      onCheckedChange={(v) =>
                        update(
                          row,
                          { enabled: v === true },
                          v === true
                            ? t("lookerAdmin.enabledToast")
                            : t("lookerAdmin.disabledToast"),
                        )
                      }
                    />
                    {t("lookerAdmin.enabled")}
                  </label>
                  <Button
                    size="sm"
                    variant="ghost"
                    className="ms-auto text-destructive hover:text-destructive"
                    disabled={busy === row.company_id}
                    onClick={() => setDeleting(row)}
                  >
                    <Trash2 className="h-4 w-4" />
                    {t("lookerAdmin.delete")}
                  </Button>
                </div>
                {row.login_requested_at && waitingLogin && (
                  <p className="text-[11px] text-muted-foreground">
                    {t("lookerAdmin.requestedAt")}: {formatDateTime(row.login_requested_at)}
                  </p>
                )}
              </div>
            );
          })
        )}
      </CardContent>

      {editing && (
        <CompanyDialog
          row={editing === "new" ? null : editing}
          companies={(companies.data ?? []).filter((c) => editing !== "new" || !usedIds.has(c.id))}
          nameOf={nameOf}
          onClose={() => setEditing(null)}
          onSaved={() => {
            setEditing(null);
            refresh();
          }}
        />
      )}

      <AlertDialog open={!!deleting} onOpenChange={(o) => !o && setDeleting(null)}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>{t("lookerAdmin.deleteTitle")}</AlertDialogTitle>
            <AlertDialogDescription>
              {deleting ? nameOf(deleting.company_id) : ""} — {t("lookerAdmin.deleteDesc")}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>{t("lookerAdmin.cancel")}</AlertDialogCancel>
            <AlertDialogAction
              onClick={remove}
              className="bg-destructive text-destructive-foreground hover:bg-destructive/90"
            >
              {t("lookerAdmin.delete")}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </Card>
  );
}

function CompanyDialog({
  row,
  companies,
  nameOf,
  onClose,
  onSaved,
}: {
  row: PullCompany | null;
  companies: { id: string; name: string }[];
  nameOf: (id: string) => string;
  onClose: () => void;
  onSaved: () => void;
}) {
  const { t } = useLanguage();
  const isNew = !row;
  const [companyId, setCompanyId] = useState(row?.company_id ?? "");
  const [googleEmail, setGoogleEmail] = useState(row?.google_email ?? "");
  const [startDate, setStartDate] = useState(row?.start_date ?? weekAgoIso());
  const [openLogin, setOpenLogin] = useState(true);
  const [saving, setSaving] = useState(false);

  const provisionFn = useServerFn(provisionLookerBot);
  const valid = !!companyId && EMAIL_RE.test(googleEmail.trim());

  const save = async () => {
    if (!valid) return;
    setSaving(true);
    try {
      const fields: Record<string, unknown> = {
        google_email: googleEmail.trim().toLowerCase(),
        start_date: startDate || null,
      };
      if (isNew && openLogin) {
        fields.login_status = "pending";
        fields.login_requested_at = new Date().toISOString();
      }
      const { error } = isNew
        ? await db.from("looker_sync_companies").insert({ company_id: companyId, ...fields })
        : await db.from("looker_sync_companies").update(fields).eq("company_id", companyId);
      if (error) throw new Error(error.message);
      // A new company gets its own pull account right away.
      if (isNew) await provisionFn({ data: { companyId } });
      toast.success(isNew ? t("lookerAdmin.added") : t("lookerAdmin.saved"));
      onSaved();
    } catch (e) {
      toast.error(errText(e, t("lookerAdmin.saveFailed")));
    } finally {
      setSaving(false);
    }
  };

  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="max-w-lg">
        <DialogHeader>
          <DialogTitle>
            {isNew
              ? t("lookerAdmin.addTitle")
              : `${t("lookerAdmin.editTitle")}: ${nameOf(companyId)}`}
          </DialogTitle>
          <DialogDescription>{t("lookerAdmin.dialogDesc")}</DialogDescription>
        </DialogHeader>
        <div className="space-y-4">
          {isNew && (
            <div className="space-y-1.5">
              <Label>{t("lookerAdmin.company")}</Label>
              <Select value={companyId} onValueChange={setCompanyId}>
                <SelectTrigger>
                  <SelectValue placeholder={t("lookerAdmin.companyPlaceholder")} />
                </SelectTrigger>
                <SelectContent>
                  {companies.map((c) => (
                    <SelectItem key={c.id} value={c.id}>
                      {c.name}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
          )}
          <div className="space-y-1.5">
            <Label htmlFor="looker-google">{t("lookerAdmin.googleEmail")}</Label>
            <Input
              id="looker-google"
              type="email"
              dir="ltr"
              value={googleEmail}
              onChange={(e) => setGoogleEmail(e.target.value)}
              placeholder="info@company.com"
            />
            <p className="text-xs text-muted-foreground">{t("lookerAdmin.googleEmailHint")}</p>
          </div>
          <div className="space-y-1.5">
            <Label>{t("lookerAdmin.startDate")}</Label>
            <DateInputDMY value={startDate} onChange={setStartDate} />
            <p className="text-xs text-muted-foreground">{t("lookerAdmin.startDateHint")}</p>
          </div>
          {isNew && (
            <label className="flex cursor-pointer items-start gap-2 text-sm">
              <Checkbox
                className="mt-0.5"
                checked={openLogin}
                onCheckedChange={(v) => setOpenLogin(v === true)}
              />
              <span>{t("lookerAdmin.openLoginNow")}</span>
            </label>
          )}
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={onClose} disabled={saving}>
            {t("lookerAdmin.cancel")}
          </Button>
          <Button onClick={save} disabled={!valid || saving}>
            {saving && <Loader2 className="h-4 w-4 animate-spin" />}
            {t("lookerAdmin.save")}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
