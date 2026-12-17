import { useEffect, useRef, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { CornerDownLeft, Delete, KeyRound, Loader2, LogIn, Send } from "lucide-react";
import { supabase } from "@/integrations/supabase/client";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { errText } from "@/lib/error-text";
import { useLanguage } from "@/lib/i18n";

type LoginStatus = "requested" | "open" | "done" | "failed" | "closed";

interface LoginSession {
  status: LoginStatus;
  message: string | null;
  google_email: string | null;
  frame: string | null;
}

// The tables aren't in the generated Supabase types yet.
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const db = supabase as any;

const SESSION_KEY = ["looker-login-session"];

// The company signs in to Google itself, from here: the pull PC opens Google
// in the company's Chrome profile and sends a picture of the page; clicks
// and typing on the picture are sent back and done there (remote-login.mjs
// in the pull tool).
export function LookerGoogleLogin({
  companyId,
  online,
  failedAt,
}: {
  companyId: string;
  online: boolean;
  // When the last pull failed because Google wanted a sign-in (null: it didn't).
  failedAt: string | null;
}) {
  const { t } = useLanguage();
  const queryClient = useQueryClient();
  const [open, setOpen] = useState(false);
  const [starting, setStarting] = useState(false);
  const [text, setText] = useState("");
  const shotRef = useRef<HTMLDivElement>(null);

  // Hidden until the sign-in tables exist (the migration is run by hand).
  const availableQuery = useQuery({
    queryKey: ["looker-login-available"],
    queryFn: async () => {
      const { error } = await db
        .from("looker_login_sessions")
        .select("company_id", { head: true, count: "exact" });
      return !error;
    },
    staleTime: 10 * 60_000,
  });

  const sessionQuery = useQuery({
    queryKey: SESSION_KEY,
    enabled: open,
    queryFn: async () => {
      const { data, error } = await db
        .from("looker_login_sessions")
        .select("status, message, google_email, frame")
        .maybeSingle();
      if (error) throw error;
      return data as LoginSession | null;
    },
    staleTime: 0,
    // Only polled while the dialog is open and the sign-in is going on.
    refetchInterval: (q) => {
      const s = (q.state.data as LoginSession | null | undefined)?.status;
      return s === "requested" || s === "open" ? 1000 : false;
    },
  });
  const session = sessionQuery.data ?? null;
  const live = session?.status === "requested" || session?.status === "open";

  // When the company last signed in successfully: a sign-in after the failed
  // pull means it's fixed, even before the next pull has run. Only the
  // status and time — the picture is loaded by the dialog alone.
  const signedInQuery = useQuery({
    queryKey: ["looker-login-signed-in"],
    enabled: !!availableQuery.data && !!failedAt,
    queryFn: async () => {
      const { data } = await db
        .from("looker_login_sessions")
        .select("updated_at")
        .eq("status", "done")
        .maybeSingle();
      return (data?.updated_at as string | undefined) ?? null;
    },
    staleTime: 0,
  });
  const signedInAt = signedInQuery.data ?? null;
  const highlight = !!failedAt && !(signedInAt && Date.parse(signedInAt) > Date.parse(failedAt));

  // Signed in: say so once and refresh the requests list.
  const lastStatus = useRef<LoginStatus | null>(null);
  useEffect(() => {
    const s = session?.status ?? null;
    if (lastStatus.current && lastStatus.current !== s && s === "done") {
      toast.success(t("lookerLogin.doneToast"));
      void queryClient.invalidateQueries({ queryKey: ["looker-sync-requests"] });
      void queryClient.invalidateQueries({ queryKey: ["looker-login-signed-in"] });
    }
    lastStatus.current = s;
  }, [session?.status, queryClient, t]);

  const start = async () => {
    setOpen(true);
    if (live) return;
    setStarting(true);
    try {
      const { error } = await db.from("looker_login_sessions").upsert(
        {
          company_id: companyId,
          status: "requested",
          message: null,
          frame: null,
          updated_at: new Date().toISOString(),
        },
        { onConflict: "company_id" },
      );
      if (error) throw error;
      await queryClient.invalidateQueries({ queryKey: SESSION_KEY });
    } catch (err) {
      toast.error(errText(err, t("lookerLogin.startFailed")));
      setOpen(false);
    } finally {
      setStarting(false);
    }
  };

  const close = async () => {
    setOpen(false);
    if (!live) return;
    await db
      .from("looker_login_sessions")
      .update({ status: "closed", message: null, frame: null })
      .eq("company_id", companyId);
    void queryClient.invalidateQueries({ queryKey: SESSION_KEY });
  };

  const send = async (input: { kind: string; x?: number; y?: number; text?: string }) => {
    if (session?.status !== "open") return;
    const { error } = await db
      .from("looker_login_inputs")
      .insert({ company_id: companyId, ...input });
    if (error) toast.error(errText(error, t("lookerLogin.sendFailed")));
  };

  const onPictureClick = (e: React.MouseEvent<HTMLImageElement>) => {
    const r = e.currentTarget.getBoundingClientRect();
    shotRef.current?.focus();
    void send({
      kind: "click",
      x: (e.clientX - r.left) / r.width,
      y: (e.clientY - r.top) / r.height,
    });
  };

  // Typing straight onto the picture: letters are sent in small batches so
  // each key isn't its own request.
  const pending = useRef("");
  const flushTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const flushTyped = () => {
    if (flushTimer.current) clearTimeout(flushTimer.current);
    flushTimer.current = null;
    const typed = pending.current;
    pending.current = "";
    if (typed) void send({ kind: "type", text: typed });
  };
  const onKeyDown = (e: React.KeyboardEvent<HTMLDivElement>) => {
    if (e.ctrlKey || e.metaKey || e.altKey) return;
    if (e.key.length === 1) {
      e.preventDefault();
      pending.current += e.key;
      if (flushTimer.current) clearTimeout(flushTimer.current);
      flushTimer.current = setTimeout(flushTyped, 300);
    } else if (
      ["Enter", "Backspace", "Tab", "Escape", "ArrowUp", "ArrowDown", "Delete"].includes(e.key)
    ) {
      e.preventDefault();
      flushTyped();
      void send({ kind: "key", text: e.key });
    }
  };
  const onPaste = (e: React.ClipboardEvent<HTMLDivElement>) => {
    const pasted = e.clipboardData.getData("text").slice(0, 500);
    if (!pasted) return;
    e.preventDefault();
    flushTyped();
    void send({ kind: "type", text: pasted });
  };

  const sendText = () => {
    const value = text;
    if (!value) return;
    setText("");
    void send({ kind: "type", text: value.slice(0, 500) });
  };

  if (!availableQuery.data) return null;

  return (
    <>
      <div
        className={
          "flex flex-wrap items-center justify-between gap-2 rounded-lg border p-3 " +
          (highlight ? "border-amber-500/50 bg-amber-500/10" : "")
        }
      >
        <p className="text-sm">{highlight ? t("lookerLogin.needed") : t("lookerLogin.hint")}</p>
        <Button
          type="button"
          variant={highlight ? "default" : "outline"}
          size="sm"
          disabled={starting || !online}
          title={online ? undefined : t("lookerLogin.offline")}
          onClick={() => void start()}
        >
          {starting ? (
            <Loader2 className="ms-1.5 h-4 w-4 animate-spin" />
          ) : (
            <LogIn className="ms-1.5 h-4 w-4" />
          )}
          {t("lookerLogin.button")}
        </Button>
      </div>

      <Dialog open={open} onOpenChange={(o) => (o ? setOpen(true) : void close())}>
        <DialogContent className="max-w-4xl">
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2">
              <KeyRound className="h-5 w-5" />
              {t("lookerLogin.title")}
            </DialogTitle>
            <DialogDescription>
              {t("lookerLogin.desc").replace("{email}", session?.google_email ?? "")}
            </DialogDescription>
          </DialogHeader>

          {session?.status === "open" && session.frame ? (
            <div className="space-y-3">
              <div
                ref={shotRef}
                tabIndex={0}
                onKeyDown={onKeyDown}
                onPaste={onPaste}
                className="overflow-hidden rounded-md border outline-none focus:ring-2 focus:ring-primary"
                dir="ltr"
              >
                <img
                  src={session.frame}
                  alt=""
                  className="block w-full cursor-pointer select-none"
                  draggable={false}
                  onClick={onPictureClick}
                  onWheel={(e) => void send({ kind: "scroll", y: Math.round(e.deltaY) })}
                />
              </div>
              <p className="text-xs text-muted-foreground">{t("lookerLogin.howTo")}</p>
              <div className="flex flex-wrap items-center gap-2">
                <Input
                  dir="ltr"
                  className="min-w-[14rem] flex-1"
                  value={text}
                  placeholder={t("lookerLogin.typePlaceholder")}
                  autoComplete="off"
                  onChange={(e) => setText(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === "Enter") {
                      e.preventDefault();
                      sendText();
                    }
                  }}
                />
                <Button type="button" variant="outline" size="sm" onClick={sendText}>
                  <Send className="ms-1.5 h-4 w-4" />
                  {t("lookerLogin.typeButton")}
                </Button>
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  onClick={() => void send({ kind: "key", text: "Enter" })}
                >
                  <CornerDownLeft className="ms-1.5 h-4 w-4" />
                  Enter
                </Button>
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  onClick={() => void send({ kind: "key", text: "Backspace" })}
                >
                  <Delete className="ms-1.5 h-4 w-4" />
                  {t("lookerLogin.backspace")}
                </Button>
              </div>
            </div>
          ) : live || starting ? (
            <div className="flex h-48 flex-col items-center justify-center gap-2 text-sm text-muted-foreground">
              <Loader2 className="h-6 w-6 animate-spin" />
              {session?.message || t("lookerLogin.opening")}
            </div>
          ) : (
            <div className="flex h-32 items-center justify-center text-center text-sm">
              {session?.message ||
                (session?.status === "done" ? t("lookerLogin.doneToast") : t("lookerLogin.ended"))}
            </div>
          )}

          <div className="flex justify-end">
            <Button type="button" variant="ghost" onClick={() => void close()}>
              {live ? t("lookerLogin.cancel") : t("lookerLogin.close")}
            </Button>
          </div>
        </DialogContent>
      </Dialog>
    </>
  );
}
