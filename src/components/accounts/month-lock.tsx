import { useState } from "react";
import { toast } from "sonner";
import { Loader2, Lock, LockOpen } from "lucide-react";
import { Button } from "@/components/ui/button";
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
import { errText } from "@/lib/error-text";
import { formatDate } from "@/lib/date-format";
import type { TranslationKey } from "@/lib/i18n";

// The "this month is locked" strip shown on every الحسابات page for a locked
// month; on the Salaries page it also carries the lock/unlock button.
export function MonthLockBar({
  locked,
  lockedAt,
  canToggle,
  onToggle,
  t,
}: {
  locked: boolean;
  lockedAt: string | null;
  canToggle: boolean;
  onToggle?: (locked: boolean) => Promise<void>;
  t: (key: TranslationKey) => string;
}) {
  const [confirmOpen, setConfirmOpen] = useState(false);
  const [busy, setBusy] = useState(false);

  if (!locked && !canToggle) return null;

  const run = async () => {
    if (!onToggle) return;
    setBusy(true);
    try {
      await onToggle(!locked);
      toast.success(t(locked ? "monthLock.toastUnlocked" : "monthLock.toastLocked"));
      setConfirmOpen(false);
    } catch (err) {
      toast.error(errText(err, t("monthLock.toastFailed")));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div
      className={
        locked
          ? "flex flex-wrap items-center justify-between gap-2 rounded-lg border border-amber-300 bg-amber-50 px-3 py-2 text-sm text-amber-900 dark:border-amber-800 dark:bg-amber-950/40 dark:text-amber-200"
          : "flex flex-wrap items-center justify-between gap-2 rounded-lg border bg-muted/30 px-3 py-2 text-sm text-muted-foreground"
      }
    >
      <span className="flex items-center gap-2">
        {locked ? <Lock className="h-4 w-4" /> : <LockOpen className="h-4 w-4" />}
        {locked
          ? `${t("monthLock.lockedNotice")}${lockedAt ? ` — ${formatDate(lockedAt)}` : ""}`
          : t("monthLock.unlockedNotice")}
      </span>
      {canToggle && onToggle && (
        <Button
          size="sm"
          variant={locked ? "outline" : "default"}
          className="gap-1.5"
          onClick={() => setConfirmOpen(true)}
        >
          {locked ? <LockOpen className="h-3.5 w-3.5" /> : <Lock className="h-3.5 w-3.5" />}
          {t(locked ? "monthLock.unlockButton" : "monthLock.lockButton")}
        </Button>
      )}
      <AlertDialog open={confirmOpen} onOpenChange={setConfirmOpen}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>
              {t(locked ? "monthLock.unlockConfirmTitle" : "monthLock.lockConfirmTitle")}
            </AlertDialogTitle>
            <AlertDialogDescription>
              {t(locked ? "monthLock.unlockConfirmDesc" : "monthLock.lockConfirmDesc")}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel disabled={busy}>{t("admin.cancel")}</AlertDialogCancel>
            <AlertDialogAction
              disabled={busy}
              onClick={(e) => {
                e.preventDefault();
                void run();
              }}
            >
              {busy && <Loader2 className="h-4 w-4 animate-spin" />}
              {t(locked ? "monthLock.unlockButton" : "monthLock.lockButton")}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}
