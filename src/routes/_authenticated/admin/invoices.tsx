import { createFileRoute } from "@tanstack/react-router";
import { useServerFn } from "@tanstack/react-start";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { toast } from "sonner";
import { FileText, Loader2, MoreVertical, Plus, Trash2 } from "lucide-react";
import { supabase } from "@/integrations/supabase/client";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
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
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { createInvoice, deleteInvoice, listInvoices } from "@/lib/payroll-invoices.functions";
import { errText } from "@/lib/error-text";
import { useLanguage } from "@/lib/i18n";
import { GRID_TABLE, MonthYearPicker } from "@/components/accounts/shared";
import { InvoiceDetail } from "@/components/accounts/invoice-detail";
import { AccountsPageHeader } from "@/components/accounts/page-header";
import {
  useAccountsAccess,
  useAccountsPeriod,
  useMonthLock,
} from "@/components/accounts/use-accounts";
import { MonthLockBar } from "@/components/accounts/month-lock";
import {
  notifyPayrollChanged,
  useLinkedReportAutoSync,
} from "@/components/accounts/linked-report-sync";

export const Route = createFileRoute("/_authenticated/admin/invoices")({
  component: AdminInvoices,
});

// الحسابات ← الفواتير: the month's platform invoices (one per platform /
// batch), each made of uploaded sheets and admin-made columns.
function AdminInvoices() {
  const queryClient = useQueryClient();
  const { t, lang } = useLanguage();
  const createInvoiceFn = useServerFn(createInvoice);
  const deleteInvoiceFn = useServerFn(deleteInvoice);

  const { canEdit: canEditAccess, companyId, viewOnly, isStaff } = useAccountsAccess("invoices");
  // A change here carries over to a monthly report linked to the salaries.
  useLinkedReportAutoSync(companyId, canEditAccess && !isStaff, t, lang);
  const { month, year, setMonth, setYear, ready: periodReady } = useAccountsPeriod();
  // A locked month (salaries final, locked from the Salaries page) can't be
  // edited here either until it's unlocked.
  const lock = useMonthLock(companyId, month, year);
  const canEdit = canEditAccess && !lock.locked && !lock.loading;
  const lockBar = lock.locked ? (
    <MonthLockBar locked lockedAt={lock.lockedAt} canToggle={false} t={t} />
  ) : null;
  const [selectedInvoiceId, setSelectedInvoiceId] = useState<string | null>(null);

  const invoicesQueryKey = ["payroll-invoices", month, year];
  const invoicesQuery = useQuery({
    queryKey: invoicesQueryKey,
    queryFn: () => listInvoices(supabase, companyId as string, Number(month), Number(year)),
    enabled: !!companyId && periodReady,
  });

  const [createOpen, setCreateOpen] = useState(false);
  const [newName, setNewName] = useState("");
  const [creating, setCreating] = useState(false);
  const [deletingId, setDeletingId] = useState<string | null>(null);

  const handleCreate = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!newName.trim()) return;
    const monthNum = Number(month);
    const yearNum = Number(year);
    if (!monthNum || !yearNum || year.length !== 4) return;
    setCreating(true);
    try {
      const res = await createInvoiceFn({
        data: { name: newName.trim(), month: monthNum, year: yearNum },
      });
      toast.success(t("invoices.toastCreated"));
      setNewName("");
      setCreateOpen(false);
      queryClient.invalidateQueries({ queryKey: invoicesQueryKey });
      setSelectedInvoiceId(res.id);
    } catch (err) {
      toast.error(errText(err, t("invoices.toastCreateFailed")));
    } finally {
      setCreating(false);
    }
  };

  const handleDelete = async (id: string) => {
    try {
      await deleteInvoiceFn({ data: { invoiceId: id } });
      toast.success(t("invoices.toastDeleted"));
      queryClient.invalidateQueries({ queryKey: invoicesQueryKey });
      queryClient.invalidateQueries({
        queryKey: ["payroll-invoices-summary", companyId, month, year],
      });
      notifyPayrollChanged();
      if (selectedInvoiceId === id) setSelectedInvoiceId(null);
    } catch (err) {
      toast.error(errText(err, t("invoices.toastDeleteFailed")));
    } finally {
      setDeletingId(null);
    }
  };

  if (selectedInvoiceId && companyId) {
    return (
      <div className="space-y-4">
        {lockBar}
        <InvoiceDetail
          invoiceId={selectedInvoiceId}
          canEdit={canEdit}
          companyId={companyId}
          month={month}
          year={year}
          onBack={() => setSelectedInvoiceId(null)}
          t={t}
          lang={lang}
        />
      </div>
    );
  }

  return (
    <div className="space-y-4">
      <AccountsPageHeader
        icon={FileText}
        title={t("invoices.tabInvoices")}
        description={t("invoices.invoicesPageDesc")}
        viewOnlyNotice={viewOnly ? t("invoices.viewOnlyNotice") : null}
      >
        <MonthYearPicker
          month={month}
          year={year}
          onMonthChange={setMonth}
          onYearChange={setYear}
          lang={lang}
        />
        {lockBar}
      </AccountsPageHeader>

      <Card>
        <CardHeader className="flex flex-row flex-wrap items-center justify-between gap-2 space-y-0">
          <CardTitle className="flex items-center gap-2 text-base">
            <FileText className="h-5 w-5" />
            {t("invoices.tabInvoices")}
          </CardTitle>
          <div className="flex flex-wrap items-center gap-2">
            {canEdit && (
              <Dialog open={createOpen} onOpenChange={setCreateOpen}>
                <Button onClick={() => setCreateOpen(true)} className="gap-1.5">
                  <Plus className="h-4 w-4" />
                  {t("invoices.createButton")}
                </Button>
                <DialogContent>
                  <DialogHeader>
                    <DialogTitle>{t("invoices.createButton")}</DialogTitle>
                  </DialogHeader>
                  <form onSubmit={handleCreate} className="space-y-3">
                    <div className="space-y-1.5">
                      <Label>{t("invoices.nameLabel")}</Label>
                      <Input
                        value={newName}
                        onChange={(e) => setNewName(e.target.value)}
                        placeholder={t("invoices.namePlaceholder")}
                        autoFocus
                        required
                      />
                    </div>
                    <DialogFooter>
                      <Button type="submit" disabled={creating}>
                        {creating ? (
                          <Loader2 className="h-4 w-4 animate-spin" />
                        ) : (
                          t("invoices.createSubmit")
                        )}
                      </Button>
                    </DialogFooter>
                  </form>
                </DialogContent>
              </Dialog>
            )}
          </div>
        </CardHeader>
        <CardContent>
          {invoicesQuery.isLoading ? (
            <div className="flex justify-center py-8">
              <Loader2 className="h-6 w-6 animate-spin text-muted-foreground" />
            </div>
          ) : (invoicesQuery.data ?? []).length === 0 ? (
            <p className="py-8 text-center text-sm text-muted-foreground">
              {t("invoices.emptyList")}
            </p>
          ) : (
            <Table className={GRID_TABLE}>
              <TableHeader>
                <TableRow>
                  <TableHead>{t("invoices.nameLabel")}</TableHead>
                  <TableHead>{t("invoices.riderCountLabel")}</TableHead>
                  <TableHead className="text-end" />
                </TableRow>
              </TableHeader>
              <TableBody>
                {invoicesQuery.data!.map((inv) => (
                  <TableRow
                    key={inv.id}
                    className="cursor-pointer"
                    onClick={() => setSelectedInvoiceId(inv.id)}
                  >
                    <TableCell className="font-medium">{inv.name}</TableCell>
                    <TableCell>{inv.riderCount}</TableCell>
                    <TableCell className="text-end" onClick={(e) => e.stopPropagation()}>
                      {canEdit && (
                        <DropdownMenu>
                          <DropdownMenuTrigger asChild>
                            <Button size="sm" variant="ghost">
                              <MoreVertical className="h-4 w-4" />
                            </Button>
                          </DropdownMenuTrigger>
                          <DropdownMenuContent align="end">
                            <DropdownMenuItem
                              onClick={() => setDeletingId(inv.id)}
                              className="text-destructive focus:text-destructive"
                            >
                              <Trash2 className="h-3.5 w-3.5" />
                              {t("admin.delete")}
                            </DropdownMenuItem>
                          </DropdownMenuContent>
                        </DropdownMenu>
                      )}
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          )}
        </CardContent>
      </Card>

      <AlertDialog open={!!deletingId} onOpenChange={(v) => !v && setDeletingId(null)}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>{t("invoices.deleteConfirmTitle")}</AlertDialogTitle>
            <AlertDialogDescription>{t("invoices.deleteConfirmDesc")}</AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>{t("admin.cancel")}</AlertDialogCancel>
            <AlertDialogAction
              className="bg-destructive text-destructive-foreground hover:bg-destructive/90"
              onClick={() => deletingId && handleDelete(deletingId)}
            >
              {t("admin.delete")}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}
