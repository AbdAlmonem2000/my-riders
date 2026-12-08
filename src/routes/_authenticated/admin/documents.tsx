import { createFileRoute } from "@tanstack/react-router";
import { useServerFn } from "@tanstack/react-start";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useMemo, useRef, useState } from "react";
import { listCustomOperatingCardLabels } from "@/lib/operating-cards.functions";
import { toast } from "sonner";
import {
  AlertTriangle,
  CheckCircle2,
  Clock,
  Download,
  Eye,
  FileText,
  Loader2,
  MoreVertical,
  Pencil,
  Plus,
  Search,
  Trash2,
  Upload,
  Users,
  XCircle,
} from "lucide-react";
import { supabase } from "@/integrations/supabase/client";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { StatusBadge } from "@/components/doc-status-badge";
import { DateInputDMY } from "@/components/date-input-dmy";
import { AreaFilterPicker } from "@/components/area-filter-picker";
import { UserFilterPicker } from "@/components/user-filter-picker";
import { RiderPhoto } from "@/components/rider-photo";
import { BulkDocumentsUpload } from "@/components/bulk-documents-upload";
import { ViewModeToggle } from "@/components/view-mode-toggle";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Checkbox } from "@/components/ui/checkbox";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from "@/components/ui/dialog";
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
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import {
  uploadRiderDocument,
  updateRiderDocumentExpiry,
  deleteRiderDocument,
  getRiderDocumentDownloadUrl,
} from "@/lib/documents.functions";
import { checkIsAdmin } from "@/lib/reports.functions";
import { fetchAllRows } from "@/lib/supabase-paginate";
import {
  DOC_TYPES,
  computeDocStatus,
  docTypeNeedsExpiry,
  hasAllowedDocExtension,
  hasAllowedImageExtension,
  isKnownDocType,
  isOperatingCardDocType,
  isValidExpiryDate,
  isValidOperatingCardNumber,
  looksLikeOperatingCardLabel,
  newCustomDocType,
  type DocType,
  type DocStatus,
} from "@/lib/document-status";
import { errText } from "@/lib/error-text";
import { formatDate } from "@/lib/date-format";
import { useLanguage, type TranslationKey } from "@/lib/i18n";
import { useViewMode } from "@/lib/use-view-mode";

// ?rider=<id> opens that rider's documents (and their registered details)
// straight away — how a click on a rider elsewhere (e.g. the Operating Cards
// page) lands on them.
export const Route = createFileRoute("/_authenticated/admin/documents")({
  validateSearch: (search: Record<string, unknown>): { rider?: string } =>
    typeof search.rider === "string" && search.rider ? { rider: search.rider } : {},
  component: AdminDocuments,
});

interface RiderRow {
  id: string;
  rider_name: string | null;
  iqama_number: string | null;
  id_number: string | null;
  photo_url: string | null;
  photo_rotation: number;
  area: string | null;
  extra?: unknown;
}

// Everything the Riders page has on file for this rider — the fixed fields
// plus whatever extra columns the company keeps per rider.
function RiderDetailsSection({
  rider,
  t,
}: {
  rider: RiderRow;
  t: (key: TranslationKey) => string;
}) {
  const extra =
    rider.extra && typeof rider.extra === "object" && !Array.isArray(rider.extra)
      ? Object.entries(rider.extra as Record<string, unknown>).filter(
          ([, v]) => v !== null && v !== undefined && String(v).trim() !== "",
        )
      : [];
  const fields: [string, string, boolean][] = [
    [t("admin.riderNameLabel"), rider.rider_name || "—", false],
    [t("admin.tableIqama"), rider.iqama_number || "—", true],
    [t("admin.tableIdNumber"), rider.id_number || "—", true],
    [t("admin.riderAreaLabel"), rider.area || "—", false],
    ...extra.map(([k, v]): [string, string, boolean] => [k, String(v), false]),
  ];
  return (
    <div className="rounded-lg border p-3">
      <div className="mb-2 text-sm font-medium">{t("documents.riderDetailsTitle")}</div>
      <dl className="grid grid-cols-1 gap-x-4 gap-y-1.5 text-sm sm:grid-cols-2">
        {fields.map(([label, value, mono], i) => (
          <div key={i} className="flex min-w-0 gap-2">
            <dt className="shrink-0 text-muted-foreground">{label}:</dt>
            <dd className={"min-w-0 break-words font-medium" + (mono ? " font-mono" : "")}>
              {value}
            </dd>
          </div>
        ))}
      </dl>
    </div>
  );
}

interface DocRow {
  id: string;
  rider_id: string;
  doc_type: string;
  storage_path: string | null;
  file_name: string | null;
  card_number: string | null;
  plate_number: string | null;
  label: string | null;
  expiry_date: string | null;
  uploaded_at: string;
  needs_expiry: boolean;
  last_updated_by: string;
}

function docTypeKey(dt: DocType): TranslationKey {
  return `documents.type.${dt}` as TranslationKey;
}

// The dedicated Operating Cards page owns the additional card itself
// entirely — grouping up to 3 riders per card, the same-area rule, and bulk
// upload, none of which this page's plain per-rider slot ever offered.
// Showing it here too just let an admin upload through this weaker path by
// mistake, so this page no longer renders or counts that one slot (the main
// operating_card slot stays, since plenty of companies only ever use a
// single card and never touch the Operating Cards page at all). The card's
// own form isn't a separate slot at all — it's stored as a normal
// vehicle_registration document (the two were the same physical document
// anyway), so whichever rider it's been copied onto (by adding them to a
// card that already has one, or by the group upload itself) just shows up
// under the vehicle_registration slot below, same as anyone's own,
// independently-uploaded one would.
const DOCUMENTS_PAGE_DOC_TYPES = DOC_TYPES.filter((dt) => dt !== "operating_card_extra");

// Mirrors DocumentSlot's own needsExpiry branch exactly — a no-expiry slot
// (fixed or a custom one marked that way) counts as "ok" once a doc row
// exists at all, "missing" only when it genuinely doesn't, rather than
// unconditionally running computeDocStatus (which treats a null
// expiry_date as "missing" even when that's just this type's normal,
// permanent state). Without this, every rider's `missing` count was
// inflated by every no-expiry type they'd actually already uploaded, which
// also broke the "لم يُرفع" status filter (it matched almost everyone,
// since almost everyone had at least one of those "missing").
function statusOf(doc: DocRow | undefined, docType: string): DocStatus {
  const needsExpiry = docTypeNeedsExpiry(docType, doc?.needs_expiry);
  return needsExpiry ? computeDocStatus(doc?.expiry_date ?? null).status : doc ? "ok" : "missing";
}

type UploadFn = (
  docType: string,
  file: File,
  expiryDate: string | null,
  cardNumber: string | null,
  label?: string | null,
  plateNumber?: string | null,
  needsExpiry?: boolean | null,
) => Promise<boolean>;
type UpdateExpiryFn = (
  docType: string,
  expiryDate: string,
  cardNumber: string | null,
  plateNumber?: string | null,
) => Promise<boolean>;

function DocumentSlot({
  docType,
  title,
  doc,
  allCardDocs,
  linkedCardNumber,
  saving,
  canWrite,
  t,
  onUpload,
  onUpdateExpiry,
  onDelete,
  onView,
  onDownload,
}: {
  docType: string;
  title: string;
  doc: DocRow | undefined;
  allCardDocs: DocRow[];
  linkedCardNumber: string | null;
  saving: boolean;
  canWrite: boolean;
  t: (key: TranslationKey) => string;
  onUpload: UploadFn;
  onUpdateExpiry: UpdateExpiryFn;
  onDelete: (docType: string) => void;
  onView: (docType: string) => void;
  onDownload: (docType: string) => void;
}) {
  const [mode, setMode] = useState<"view" | "upload" | "editDate">("view");
  const [file, setFile] = useState<File | null>(null);
  const [expiryDate, setExpiryDate] = useState(doc?.expiry_date ?? "");
  const [cardNumber, setCardNumber] = useState(doc?.card_number ?? "");
  const [plateNumber, setPlateNumber] = useState(doc?.plate_number ?? "");
  const [confirmDeleteOpen, setConfirmDeleteOpen] = useState(false);
  const fileRef = useRef<HTMLInputElement>(null);

  const needsExpiry = docTypeNeedsExpiry(docType, doc?.needs_expiry);
  const { status, daysLeft } = needsExpiry
    ? computeDocStatus(doc?.expiry_date ?? null)
    : { status: (doc ? "ok" : "missing") as DocStatus, daysLeft: null };

  const isOperatingCard = isOperatingCardDocType(docType, doc?.label);
  const hasFile = !!doc?.storage_path;

  const cardUsage = useMemo(() => {
    const num = (isOperatingCard ? cardNumber : (doc?.card_number ?? "")).trim();
    if (!num) return 0;
    return new Set(
      allCardDocs
        .filter((d) => d.doc_type === docType && d.card_number === num)
        .map((d) => d.rider_id),
    ).size;
  }, [allCardDocs, cardNumber, doc, docType, isOperatingCard]);

  const startUpload = () => {
    setExpiryDate(doc?.expiry_date ?? "");
    setCardNumber(doc?.card_number ?? "");
    setPlateNumber(doc?.plate_number ?? "");
    setFile(null);
    setMode("upload");
  };

  const startEditDate = () => {
    setExpiryDate(doc?.expiry_date ?? "");
    setCardNumber(doc?.card_number ?? "");
    setPlateNumber(doc?.plate_number ?? "");
    setMode("editDate");
  };

  const submitUpload = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!file) return toast.error(t("documents.toastFileRequired"));
    if (!hasAllowedDocExtension(file.name))
      return toast.error(t("documents.toastInvalidExtension"));
    if (docType === "personal_photo" && !hasAllowedImageExtension(file.name))
      return toast.error(t("documents.toastInvalidImageExtension"));
    if (needsExpiry && (!expiryDate || !isValidExpiryDate(expiryDate))) {
      return toast.error(t("documents.toastInvalidDate"));
    }
    if (isOperatingCard) {
      if (!cardNumber.trim()) return toast.error(t("documents.toastCardNumberRequired"));
      if (!isValidOperatingCardNumber(cardNumber))
        return toast.error(t("documents.toastCardNumberInvalid"));
      if (!plateNumber.trim()) return toast.error(t("documents.toastPlateNumberRequired"));
    }
    const ok = await onUpload(
      docType,
      file,
      needsExpiry ? expiryDate : null,
      isOperatingCard ? cardNumber.trim() : null,
      undefined,
      isOperatingCard ? plateNumber.trim() || null : null,
    );
    if (ok) {
      setMode("view");
      setFile(null);
      if (fileRef.current) fileRef.current.value = "";
    }
  };

  const submitEditDate = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!expiryDate || !isValidExpiryDate(expiryDate)) {
      return toast.error(t("documents.toastInvalidDate"));
    }
    if (isOperatingCard) {
      if (!cardNumber.trim()) return toast.error(t("documents.toastCardNumberRequired"));
      if (!isValidOperatingCardNumber(cardNumber))
        return toast.error(t("documents.toastCardNumberInvalid"));
      if (!plateNumber.trim()) return toast.error(t("documents.toastPlateNumberRequired"));
    }
    const ok = await onUpdateExpiry(
      docType,
      expiryDate,
      isOperatingCard ? cardNumber.trim() : null,
      isOperatingCard ? plateNumber.trim() || null : null,
    );
    if (ok) setMode("view");
  };

  return (
    <div className="rounded-lg border p-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <FileText className="h-4 w-4 shrink-0 text-muted-foreground" />
          <span className="text-sm font-medium">{title}</span>
        </div>
        <StatusBadge status={status} daysLeft={daysLeft} t={t} />
      </div>

      {docType === "vehicle_registration" && (
        <p className="mt-1.5 text-[11px] text-muted-foreground">
          {linkedCardNumber
            ? `${t("documents.linkedCardLabel")} ${linkedCardNumber}`
            : t("documents.linkedCardMissing")}
        </p>
      )}

      {doc ? (
        <div className="mt-2 space-y-0.5 text-xs text-muted-foreground">
          {hasFile ? (
            <div className="truncate">{doc.file_name}</div>
          ) : (
            <div className="font-medium text-amber-600">{t("documents.cardPendingFile")}</div>
          )}
          {needsExpiry && doc.expiry_date && (
            <div>
              {t("documents.expiryDateLabel")}: {formatDate(doc.expiry_date)}
            </div>
          )}
          {hasFile && (
            <div>
              {t("documents.uploadedAtLabel")}: {formatDate(doc.uploaded_at)}
            </div>
          )}
          {doc.last_updated_by === "rider" && (
            <div className="font-medium text-primary">{t("documents.updatedByRiderBadge")}</div>
          )}
          {isOperatingCard && doc.card_number && (
            <div>
              {t("documents.cardNumberLabel")}: {doc.card_number} — {cardUsage}{" "}
              {t("documents.cardCapacitySuffix")}
            </div>
          )}
          {isOperatingCard && doc.plate_number && (
            <div>
              {t("documents.plateNumberLabel")}: {doc.plate_number}
            </div>
          )}
        </div>
      ) : (
        <p className="mt-2 text-xs text-muted-foreground">{t("documents.notUploadedYet")}</p>
      )}

      {mode === "view" && (
        <div className="mt-3 flex flex-wrap items-center gap-1">
          {canWrite && (
            <Button type="button" size="sm" variant="outline" onClick={startUpload}>
              <Upload className="ms-1.5 h-3.5 w-3.5" />
              {hasFile ? t("documents.replaceButton") : t("documents.uploadButton")}
            </Button>
          )}
          {doc && ((canWrite && needsExpiry) || hasFile || canWrite) && (
            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <Button type="button" size="sm" variant="ghost">
                  <MoreVertical className="h-3.5 w-3.5" />
                </Button>
              </DropdownMenuTrigger>
              <DropdownMenuContent align="end">
                {canWrite && needsExpiry && (
                  <DropdownMenuItem onClick={startEditDate}>
                    <Pencil className="h-3.5 w-3.5" />
                    {t("documents.editDateTooltip")}
                  </DropdownMenuItem>
                )}
                {hasFile && (
                  <DropdownMenuItem onClick={() => onView(docType)}>
                    <Eye className="h-3.5 w-3.5" />
                    {t("documents.viewButton")}
                  </DropdownMenuItem>
                )}
                {hasFile && (
                  <DropdownMenuItem onClick={() => onDownload(docType)}>
                    <Download className="h-3.5 w-3.5" />
                    {t("documents.downloadButton")}
                  </DropdownMenuItem>
                )}
                {canWrite && (
                  <>
                    <DropdownMenuSeparator />
                    <DropdownMenuItem
                      onClick={() => setConfirmDeleteOpen(true)}
                      className="text-destructive focus:text-destructive"
                    >
                      <Trash2 className="h-3.5 w-3.5" />
                      {t("documents.deleteButton")}
                    </DropdownMenuItem>
                  </>
                )}
              </DropdownMenuContent>
            </DropdownMenu>
          )}
        </div>
      )}
      <AlertDialog open={confirmDeleteOpen} onOpenChange={setConfirmDeleteOpen}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>{t("documents.deleteConfirmTitle")}</AlertDialogTitle>
            <AlertDialogDescription>{t("documents.deleteConfirmDesc")}</AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>{t("documents.cancelButton")}</AlertDialogCancel>
            <AlertDialogAction
              onClick={() => onDelete(docType)}
              className="bg-destructive text-destructive-foreground hover:bg-destructive/90"
            >
              {t("documents.deleteButton")}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

      {mode === "upload" && (
        <form onSubmit={submitUpload} className="mt-3 space-y-2 rounded-md bg-muted/40 p-2.5">
          <div className="space-y-1">
            <Label className="text-xs">{t("documents.fileLabel")}</Label>
            <Input
              ref={fileRef}
              type="file"
              accept={
                docType === "personal_photo"
                  ? ".jpg,.jpeg,.png,image/jpeg,image/png"
                  : ".jpg,.jpeg,.png,.pdf,image/jpeg,image/png,application/pdf"
              }
              onChange={(e) => setFile(e.target.files?.[0] ?? null)}
            />
          </div>
          {needsExpiry && (
            <div className="space-y-1">
              <Label className="text-xs">{t("documents.expiryDateLabel")}</Label>
              <DateInputDMY value={expiryDate} onChange={setExpiryDate} />
            </div>
          )}
          {isOperatingCard && (
            <div className="space-y-1">
              <Label className="text-xs">{t("documents.cardNumberLabel")}</Label>
              <Input
                value={cardNumber}
                onChange={(e) => setCardNumber(e.target.value)}
                dir="ltr"
                maxLength={11}
                placeholder={t("documents.cardNumberPlaceholder")}
              />
              {cardNumber.trim() && (
                <p className="text-[11px] text-muted-foreground">
                  {cardUsage} {t("documents.cardCapacitySuffix")}
                </p>
              )}
            </div>
          )}
          {isOperatingCard && (
            <div className="space-y-1">
              <Label className="text-xs">{t("documents.plateNumberLabel")}</Label>
              <Input
                value={plateNumber}
                onChange={(e) => setPlateNumber(e.target.value)}
                dir="ltr"
                maxLength={20}
              />
            </div>
          )}
          <div className="flex items-center gap-2 pt-1">
            <Button type="submit" size="sm" disabled={saving}>
              {saving ? (
                <Loader2 className="h-3.5 w-3.5 animate-spin" />
              ) : doc ? (
                t("documents.replaceButton")
              ) : (
                t("documents.uploadButton")
              )}
            </Button>
            <Button type="button" size="sm" variant="ghost" onClick={() => setMode("view")}>
              {t("documents.cancelButton")}
            </Button>
          </div>
        </form>
      )}

      {mode === "editDate" && (
        <form onSubmit={submitEditDate} className="mt-3 space-y-2 rounded-md bg-muted/40 p-2.5">
          <div className="space-y-1">
            <Label className="text-xs">{t("documents.expiryDateLabel")}</Label>
            <DateInputDMY value={expiryDate} onChange={setExpiryDate} />
          </div>
          {isOperatingCard && (
            <div className="space-y-1">
              <Label className="text-xs">{t("documents.cardNumberLabel")}</Label>
              <Input
                value={cardNumber}
                onChange={(e) => setCardNumber(e.target.value)}
                dir="ltr"
                maxLength={11}
                placeholder={t("documents.cardNumberPlaceholder")}
              />
              {cardNumber.trim() && (
                <p className="text-[11px] text-muted-foreground">
                  {cardUsage} {t("documents.cardCapacitySuffix")}
                </p>
              )}
            </div>
          )}
          {isOperatingCard && (
            <div className="space-y-1">
              <Label className="text-xs">{t("documents.plateNumberLabel")}</Label>
              <Input
                value={plateNumber}
                onChange={(e) => setPlateNumber(e.target.value)}
                dir="ltr"
                maxLength={20}
              />
            </div>
          )}
          <div className="flex items-center gap-2 pt-1">
            <Button type="submit" size="sm" disabled={saving}>
              {saving ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : t("admin.save")}
            </Button>
            <Button type="button" size="sm" variant="ghost" onClick={() => setMode("view")}>
              {t("documents.cancelButton")}
            </Button>
          </div>
        </form>
      )}
    </div>
  );
}

function AddCustomDocument({
  saving,
  t,
  onUpload,
}: {
  saving: boolean;
  t: (key: TranslationKey) => string;
  onUpload: UploadFn;
}) {
  const [open, setOpen] = useState(false);
  const [label, setLabel] = useState("");
  const [file, setFile] = useState<File | null>(null);
  const [expiryDate, setExpiryDate] = useState("");
  const [needsExpiry, setNeedsExpiry] = useState(true);
  const [cardNumber, setCardNumber] = useState("");
  const [plateNumber, setPlateNumber] = useState("");
  const fileRef = useRef<HTMLInputElement>(null);

  // Operating-card types already in use in the company ("كرت تشغيل ..."),
  // so the same card isn't created under a slightly different name each
  // time — pick one, or type a new name if it isn't there.
  const customLabelsFn = useServerFn(listCustomOperatingCardLabels);
  const cardLabelsQuery = useQuery({
    queryKey: ["operating-card-custom-labels"],
    queryFn: () => customLabelsFn(),
    enabled: open,
    retry: false,
  });
  const existingCardLabels = cardLabelsQuery.data ?? [];
  const normalizeLabel = (v: string) => v.trim().replace(/\s+/g, " ").toLowerCase();
  const matchingCardLabel =
    existingCardLabels.find((l) => normalizeLabel(l) === normalizeLabel(label)) ?? null;

  const isOperatingCard = looksLikeOperatingCardLabel(label);
  const isNewCardType = isOperatingCard && !matchingCardLabel && existingCardLabels.length > 0;

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!label.trim()) return toast.error(t("documents.toastLabelRequired"));
    if (!file) return toast.error(t("documents.toastFileRequired"));
    if (!hasAllowedDocExtension(file.name))
      return toast.error(t("documents.toastInvalidExtension"));
    if (needsExpiry && (!expiryDate || !isValidExpiryDate(expiryDate))) {
      return toast.error(t("documents.toastInvalidDate"));
    }
    if (isOperatingCard) {
      if (!cardNumber.trim()) return toast.error(t("documents.toastCardNumberRequired"));
      if (!isValidOperatingCardNumber(cardNumber))
        return toast.error(t("documents.toastCardNumberInvalid"));
      if (!plateNumber.trim()) return toast.error(t("documents.toastPlateNumberRequired"));
    }
    const ok = await onUpload(
      newCustomDocType(),
      file,
      needsExpiry ? expiryDate : null,
      isOperatingCard ? cardNumber.trim() : null,
      // Same spelling as the existing card type when it's the same name.
      matchingCardLabel ?? label.trim(),
      isOperatingCard ? plateNumber.trim() || null : null,
      needsExpiry,
    );
    if (ok) {
      setOpen(false);
      setLabel("");
      setFile(null);
      setExpiryDate("");
      setNeedsExpiry(true);
      setCardNumber("");
      setPlateNumber("");
      if (fileRef.current) fileRef.current.value = "";
    }
  };

  if (!open) {
    return (
      <Button
        type="button"
        size="sm"
        variant="outline"
        className="w-full border-dashed"
        onClick={() => setOpen(true)}
      >
        <Plus className="ms-1.5 h-3.5 w-3.5" />
        {t("documents.addCustomButton")}
      </Button>
    );
  }

  return (
    <form onSubmit={submit} className="space-y-2 rounded-lg border border-dashed p-3">
      {existingCardLabels.length > 0 && (
        <div className="space-y-1">
          <Label className="text-xs">{t("documents.existingCardTypeLabel")}</Label>
          <Select
            value={matchingCardLabel ?? ""}
            onValueChange={(v) => {
              setLabel(v);
              setNeedsExpiry(true);
            }}
          >
            <SelectTrigger>
              <SelectValue placeholder={t("documents.existingCardTypePlaceholder")} />
            </SelectTrigger>
            <SelectContent>
              {existingCardLabels.map((l) => (
                <SelectItem key={l} value={l}>
                  {l}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>
      )}
      <div className="space-y-1">
        <Label className="text-xs">{t("documents.customLabelLabel")}</Label>
        <Input
          value={label}
          onChange={(e) => setLabel(e.target.value)}
          placeholder={t("documents.customLabelPlaceholder")}
        />
        <p className="text-[11px] text-muted-foreground">{t("documents.customCardHint")}</p>
        {isNewCardType && (
          <p className="text-[11px] font-medium text-amber-600">
            {t("documents.newCardTypeWarning")}
          </p>
        )}
      </div>
      {isOperatingCard && (
        <div className="space-y-1">
          <Label className="text-xs">{t("documents.cardNumberLabel")}</Label>
          <Input
            value={cardNumber}
            onChange={(e) => setCardNumber(e.target.value)}
            dir="ltr"
            maxLength={11}
            placeholder={t("documents.cardNumberPlaceholder")}
          />
        </div>
      )}
      {isOperatingCard && (
        <div className="space-y-1">
          <Label className="text-xs">{t("documents.plateNumberLabel")}</Label>
          <Input
            value={plateNumber}
            onChange={(e) => setPlateNumber(e.target.value)}
            dir="ltr"
            maxLength={20}
          />
        </div>
      )}
      <div className="space-y-1">
        <Label className="text-xs">{t("documents.fileLabel")}</Label>
        <Input
          ref={fileRef}
          type="file"
          accept=".jpg,.jpeg,.png,.pdf,image/jpeg,image/png,application/pdf"
          onChange={(e) => setFile(e.target.files?.[0] ?? null)}
        />
      </div>
      <label className="flex cursor-pointer items-center gap-2 text-xs">
        <Checkbox checked={needsExpiry} onCheckedChange={(v) => setNeedsExpiry(!!v)} />
        {t("documents.customNeedsExpiryLabel")}
      </label>
      {needsExpiry && (
        <div className="space-y-1">
          <Label className="text-xs">{t("documents.expiryDateLabel")}</Label>
          <DateInputDMY value={expiryDate} onChange={setExpiryDate} />
        </div>
      )}
      <div className="flex items-center gap-2 pt-1">
        <Button type="submit" size="sm" disabled={saving}>
          {saving ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : t("documents.uploadButton")}
        </Button>
        <Button type="button" size="sm" variant="ghost" onClick={() => setOpen(false)}>
          {t("documents.cancelButton")}
        </Button>
      </div>
    </form>
  );
}

function RiderDocumentsDialog({
  rider,
  docs,
  allCardDocs,
  savingDocType,
  canWrite,
  t,
  onUpload,
  onUpdateExpiry,
  onDelete,
  onView,
  onDownload,
  defaultOpen = false,
  onClose,
}: {
  defaultOpen?: boolean;
  onClose?: () => void;
  rider: RiderRow;
  docs: DocRow[];
  allCardDocs: DocRow[];
  savingDocType: string | null;
  canWrite: boolean;
  t: (key: TranslationKey) => string;
  onUpload: UploadFn;
  onUpdateExpiry: UpdateExpiryFn;
  onDelete: (docType: string) => void;
  onView: (docType: string) => void;
  onDownload: (docType: string) => void;
}) {
  const [open, setOpenState] = useState(defaultOpen);
  const setOpen = (v: boolean) => {
    setOpenState(v);
    if (!v) onClose?.();
  };
  const docsByType = useMemo(() => {
    const m = new Map<string, DocRow>();
    for (const d of docs) m.set(d.doc_type, d);
    return m;
  }, [docs]);
  const customDocs = useMemo(
    () =>
      docs
        .filter((d) => !isKnownDocType(d.doc_type))
        .sort((a, b) => (a.uploaded_at < b.uploaded_at ? 1 : -1)),
    [docs],
  );

  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogTrigger asChild>
        <Button size="sm" variant="outline" className="w-full">
          <FileText className="ms-1.5 h-4 w-4" />
          {t("documents.manageButton")}
        </Button>
      </DialogTrigger>
      <DialogContent className="max-h-[85vh] max-w-2xl overflow-y-auto">
        <DialogHeader>
          <DialogTitle>
            {rider.rider_name || rider.iqama_number || rider.id_number || "—"}
          </DialogTitle>
          <DialogDescription>{t("documents.dialogDesc")}</DialogDescription>
        </DialogHeader>
        <div className="space-y-3">
          <RiderDetailsSection rider={rider} t={t} />
          {DOCUMENTS_PAGE_DOC_TYPES.map((dt) => (
            <DocumentSlot
              key={dt}
              docType={dt}
              title={t(docTypeKey(dt))}
              doc={docsByType.get(dt)}
              allCardDocs={allCardDocs}
              linkedCardNumber={docsByType.get("operating_card")?.card_number ?? null}
              saving={savingDocType === dt}
              canWrite={canWrite}
              t={t}
              onUpload={onUpload}
              onUpdateExpiry={onUpdateExpiry}
              onDelete={onDelete}
              onView={onView}
              onDownload={onDownload}
            />
          ))}

          {customDocs.length > 0 && (
            <div className="space-y-3 border-t pt-3">
              <div className="text-xs font-medium text-muted-foreground">
                {t("documents.customSectionTitle")}
              </div>
              {customDocs.map((d) => (
                <DocumentSlot
                  key={d.doc_type}
                  docType={d.doc_type}
                  title={d.label || d.doc_type}
                  doc={d}
                  allCardDocs={allCardDocs}
                  linkedCardNumber={null}
                  saving={savingDocType === d.doc_type}
                  canWrite={canWrite}
                  t={t}
                  onUpload={onUpload}
                  onUpdateExpiry={onUpdateExpiry}
                  onDelete={onDelete}
                  onView={onView}
                  onDownload={onDownload}
                />
              ))}
            </div>
          )}

          {canWrite && (
            <AddCustomDocument saving={savingDocType === "new-custom"} t={t} onUpload={onUpload} />
          )}
        </div>
      </DialogContent>
    </Dialog>
  );
}

const STATUS_FILTERS: { value: "all" | DocStatus; key: TranslationKey }[] = [
  { value: "all", key: "documents.filterAll" },
  { value: "expired", key: "documents.statusExpired" },
  { value: "warning", key: "documents.statusWarning" },
  { value: "ok", key: "documents.statusOk" },
  { value: "missing", key: "documents.statusMissing" },
];

function AdminDocuments() {
  const queryClient = useQueryClient();
  const { t } = useLanguage();
  const isAdminFn = useServerFn(checkIsAdmin);
  const uploadDocFn = useServerFn(uploadRiderDocument);
  const updateExpiryFn = useServerFn(updateRiderDocumentExpiry);
  const deleteDocFn = useServerFn(deleteRiderDocument);
  const downloadUrlFn = useServerFn(getRiderDocumentDownloadUrl);

  const adminCheck = useQuery({
    queryKey: ["is-admin"],
    queryFn: () => isAdminFn(),
  });
  // View-only (and 'none', though that tier can't reach this page at all —
  // see route.tsx) staff can browse and download but never upload/edit/
  // delete — enforced again server-side (and at the storage/RLS layer),
  // this just keeps the UI from offering actions that would be rejected.
  const canWrite = adminCheck.data ? adminCheck.data.documentsAccess === "full" : true;
  const canRotatePhotos = adminCheck.data?.ridersAccess === "full";

  const ridersQuery = useQuery({
    queryKey: ["company-riders"],
    queryFn: () =>
      // A flat .limit() here silently dropped every rider past PostgREST's
      // default row cap once the roster grew past it — paginating through
      // every row (same order, plus `id` as a stable tiebreaker so pages
      // never skip/repeat a row sharing the same created_at) means the
      // full roster always comes back regardless of its size.
      fetchAllRows<RiderRow>(({ from, to }) =>
        supabase
          .from("riders")
          .select(
            "id, iqama_number, id_number, rider_name, photo_url, photo_rotation, area, extra, is_blocked, password_hash",
          )
          .is("deleted_at", null)
          .order("created_at", { ascending: false })
          .order("id", { ascending: true })
          .range(from, to),
      ),
  });

  const docsQuery = useQuery({
    queryKey: ["rider-documents"],
    queryFn: async () => {
      // A flat .limit(N) here silently truncated a large company's full
      // document list (every type, every rider, every custom document) —
      // Postgres has no guaranteed row order without an explicit sort, so
      // whichever rows happened to fall outside the cap (often a row just
      // added/updated, since MVCC can relocate it) simply vanished from
      // this page while the narrower, type-filtered Operating Cards page
      // (well under any cap) kept showing it fine. Paginating through every
      // row instead, ordered by id for a stable, non-overlapping cursor,
      // means this page always sees the company's complete document set
      // regardless of how large it grows.
      const pageSize = 1000;
      const rows: DocRow[] = [];
      for (let from = 0; ; from += pageSize) {
        const { data, error } = await supabase
          .from("rider_documents")
          .select(
            "id, rider_id, doc_type, storage_path, file_name, card_number, plate_number, label, expiry_date, uploaded_at, needs_expiry, last_updated_by",
          )
          .order("id", { ascending: true })
          .range(from, from + pageSize - 1);
        if (error) throw error;
        rows.push(...((data ?? []) as DocRow[]));
        if (!data || data.length < pageSize) break;
      }
      return rows;
    },
  });

  const docsByRider = useMemo(() => {
    const m = new Map<string, DocRow[]>();
    for (const d of docsQuery.data ?? []) {
      const arr = m.get(d.rider_id) ?? [];
      arr.push(d);
      m.set(d.rider_id, arr);
    }
    return m;
  }, [docsQuery.data]);

  const allCardDocs = useMemo(
    () => (docsQuery.data ?? []).filter((d) => isOperatingCardDocType(d.doc_type, d.label)),
    [docsQuery.data],
  );

  // Every operating card number a rider holds (both slots), so the search
  // box can find a rider by their card number too, not just name/ID.
  const cardNumbersByRider = useMemo(() => {
    const m = new Map<string, string[]>();
    for (const d of allCardDocs) {
      if (!d.card_number) continue;
      const arr = m.get(d.rider_id) ?? [];
      arr.push(d.card_number);
      m.set(d.rider_id, arr);
    }
    return m;
  }, [allCardDocs]);

  const riderStatusCounts = useMemo(() => {
    const m = new Map<string, Record<DocStatus, number>>();
    for (const r of ridersQuery.data ?? []) {
      const riderDocs = docsByRider.get(r.id) ?? [];
      const byType = new Map(riderDocs.map((d) => [d.doc_type, d]));
      const counts: Record<DocStatus, number> = { ok: 0, warning: 0, expired: 0, missing: 0 };
      for (const dt of DOCUMENTS_PAGE_DOC_TYPES) {
        counts[statusOf(byType.get(dt), dt)]++;
      }
      for (const d of riderDocs) {
        if (isKnownDocType(d.doc_type)) continue;
        counts[statusOf(d, d.doc_type)]++;
      }
      m.set(r.id, counts);
    }
    return m;
  }, [ridersQuery.data, docsByRider]);

  const areas = useMemo(
    () =>
      [
        ...new Set(
          (ridersQuery.data ?? []).map((r) => r.area?.trim()).filter((a): a is string => !!a),
        ),
      ].sort((a, b) => a.localeCompare(b, "ar")),
    [ridersQuery.data],
  );

  const { rider: focusRiderId } = Route.useSearch();
  const navigate = Route.useNavigate();
  const [search, setSearch] = useState("");
  // Arriving with ?rider=<id>: narrow the list to that rider (so their card
  // is on screen) once the roster has loaded; their dialog opens itself via
  // defaultOpen below.
  const focusAppliedRef = useRef<string | null>(null);
  useEffect(() => {
    if (!focusRiderId || focusAppliedRef.current === focusRiderId) return;
    const r = ridersQuery.data?.find((x) => x.id === focusRiderId);
    if (!r) return;
    focusAppliedRef.current = focusRiderId;
    setSearch(r.iqama_number || r.id_number || r.rider_name || "");
  }, [focusRiderId, ridersQuery.data]);
  const clearFocusRider = () => {
    if (focusRiderId) navigate({ search: {}, replace: true });
  };
  const [statusFilter, setStatusFilter] = useState<"all" | DocStatus>("all");
  // Only meaningful when statusFilter === "missing" — narrows "has
  // something missing" down to "is specifically missing THIS type"
  // (e.g. just the Ajeer contract), instead of any of the 10 slots.
  const [missingDocTypeFilter, setMissingDocTypeFilter] = useState<"all" | DocType>("all");
  const [areaFilter, setAreaFilter] = useState<Set<string>>(new Set());
  const filteredRiders = useMemo(() => {
    const rows = ridersQuery.data ?? [];
    const q = search.trim().toLowerCase();
    let result = rows;
    if (q) {
      result = result.filter((r) =>
        [
          r.rider_name,
          r.iqama_number,
          r.id_number,
          r.area,
          ...(cardNumbersByRider.get(r.id) ?? []),
        ].some((v) => (v ?? "").toLowerCase().includes(q)),
      );
    }
    if (statusFilter === "missing" && missingDocTypeFilter !== "all") {
      result = result.filter((r) => {
        const doc = docsByRider.get(r.id)?.find((d) => d.doc_type === missingDocTypeFilter);
        return statusOf(doc, missingDocTypeFilter) === "missing";
      });
    } else if (statusFilter !== "all") {
      result = result.filter((r) => (riderStatusCounts.get(r.id)?.[statusFilter] ?? 0) > 0);
    }
    if (areaFilter.size > 0) {
      result = result.filter((r) => areaFilter.has(r.area?.trim() || ""));
    }
    return result;
  }, [
    ridersQuery.data,
    search,
    statusFilter,
    missingDocTypeFilter,
    areaFilter,
    riderStatusCounts,
    cardNumbersByRider,
    docsByRider,
  ]);

  const [savingRiderId, setSavingRiderId] = useState<string | null>(null);
  const [savingDocType, setSavingDocType] = useState<string | null>(null);

  const [viewMode, setViewMode] = useViewMode("documents-view-mode");

  const handleUpload = async (
    riderId: string,
    docType: string,
    file: File,
    expiryDate: string | null,
    cardNumber: string | null,
    label?: string | null,
    plateNumber?: string | null,
    needsExpiry?: boolean | null,
  ) => {
    setSavingRiderId(riderId);
    setSavingDocType(docType.startsWith("custom:") ? "new-custom" : docType);
    try {
      const companyId = adminCheck.data?.companyId ?? "shared";
      const extMatch = /\.[a-zA-Z0-9]+$/.exec(file.name);
      const safeExt = extMatch ? extMatch[0].toLowerCase() : "";
      const path = `${companyId}/${riderId}/${docType}-${Date.now()}${safeExt}`;
      const { error: upErr } = await supabase.storage
        .from("rider-documents")
        .upload(path, file, { upsert: true });
      if (upErr) throw new Error(upErr.message);

      await uploadDocFn({
        data: {
          riderId,
          docType,
          storagePath: path,
          fileName: file.name,
          expiryDate,
          cardNumber,
          label: label ?? null,
          plateNumber: plateNumber ?? null,
          needsExpiry: needsExpiry ?? null,
        },
      });
      toast.success(t("documents.toastUploadSuccess"));
      queryClient.invalidateQueries({ queryKey: ["rider-documents"] });
      queryClient.invalidateQueries({ queryKey: ["rider-documents-expiring"] });
      queryClient.invalidateQueries({ queryKey: ["expiry-alerts-docs"] });
      queryClient.invalidateQueries({ queryKey: ["expiry-alerts-full-riders"] });
      return true;
    } catch (err) {
      console.error("uploadRiderDocument failed", err);
      toast.error(errText(err, t("documents.toastUploadFailed")));
      return false;
    } finally {
      setSavingRiderId(null);
      setSavingDocType(null);
    }
  };

  const handleUpdateExpiry = async (
    riderId: string,
    docType: string,
    expiryDate: string,
    cardNumber: string | null,
    plateNumber?: string | null,
  ) => {
    setSavingRiderId(riderId);
    setSavingDocType(docType);
    try {
      await updateExpiryFn({
        data: { riderId, docType, expiryDate, cardNumber, plateNumber: plateNumber ?? null },
      });
      toast.success(t("documents.toastExpiryUpdateSuccess"));
      queryClient.invalidateQueries({ queryKey: ["rider-documents"] });
      queryClient.invalidateQueries({ queryKey: ["rider-documents-expiring"] });
      queryClient.invalidateQueries({ queryKey: ["expiry-alerts-docs"] });
      queryClient.invalidateQueries({ queryKey: ["expiry-alerts-full-riders"] });
      return true;
    } catch (err) {
      toast.error(errText(err, t("documents.toastExpiryUpdateFailed")));
      return false;
    } finally {
      setSavingRiderId(null);
      setSavingDocType(null);
    }
  };

  const handleDelete = async (riderId: string, docType: string) => {
    try {
      await deleteDocFn({ data: { riderId, docType } });
      toast.success(t("documents.toastDeleteSuccess"));
      queryClient.invalidateQueries({ queryKey: ["rider-documents"] });
      queryClient.invalidateQueries({ queryKey: ["rider-documents-expiring"] });
      queryClient.invalidateQueries({ queryKey: ["expiry-alerts-docs"] });
      queryClient.invalidateQueries({ queryKey: ["expiry-alerts-full-riders"] });
    } catch (err) {
      toast.error(errText(err, t("documents.toastDeleteFailed")));
    }
  };

  const handleView = async (riderId: string, docType: string) => {
    try {
      const { url } = await downloadUrlFn({ data: { riderId, docType, preview: true } });
      window.open(url, "_blank");
    } catch (err) {
      toast.error(errText(err, t("documents.toastDownloadFailed")));
    }
  };

  const handleDownload = async (riderId: string, docType: string) => {
    try {
      const { url } = await downloadUrlFn({ data: { riderId, docType } });
      window.open(url, "_blank");
    } catch (err) {
      toast.error(errText(err, t("documents.toastDownloadFailed")));
    }
  };

  return (
    <div className="animate-in fade-in slide-in-from-bottom-2 space-y-6 duration-500">
      <Card>
        <CardHeader className="flex flex-row flex-wrap items-start justify-between gap-3">
          <div>
            <CardTitle>{t("documents.pageTitle")}</CardTitle>
            <CardDescription>{t("documents.pageDesc")}</CardDescription>
            {!canWrite && (
              <p className="mt-1 text-xs font-medium text-amber-600">
                {t("documents.viewOnlyNote")}
              </p>
            )}
          </div>
          <div className="flex flex-wrap items-center gap-2">
            {canWrite && (ridersQuery.data?.length ?? 0) > 0 && (
              <BulkDocumentsUpload
                riders={ridersQuery.data ?? []}
                docs={docsQuery.data ?? []}
                companyId={adminCheck.data?.companyId}
                t={t}
                onUploaded={() => {
                  queryClient.invalidateQueries({ queryKey: ["rider-documents"] });
                  queryClient.invalidateQueries({ queryKey: ["rider-documents-expiring"] });
                  queryClient.invalidateQueries({ queryKey: ["expiry-alerts-docs"] });
                  queryClient.invalidateQueries({ queryKey: ["expiry-alerts-full-riders"] });
                  queryClient.invalidateQueries({ queryKey: ["company-riders"] });
                }}
              />
            )}
            <ViewModeToggle mode={viewMode} onChange={setViewMode} />
          </div>
        </CardHeader>
        <CardContent>
          {ridersQuery.isLoading && (
            <div className="flex justify-center py-6">
              <Loader2 className="h-5 w-5 animate-spin text-muted-foreground" />
            </div>
          )}
          {ridersQuery.data && ridersQuery.data.length === 0 && (
            <p className="py-6 text-center text-sm text-muted-foreground">
              {t("documents.noRiders")}
            </p>
          )}
          {ridersQuery.data && ridersQuery.data.length > 0 && (
            <>
              <div className="mb-3 flex flex-col gap-2 sm:flex-row">
                <div className="relative flex-1">
                  <Search className="pointer-events-none absolute end-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" />
                  <Input
                    value={search}
                    onChange={(e) => setSearch(e.target.value)}
                    placeholder={t("documents.searchPlaceholder")}
                    className="pe-9"
                  />
                </div>
                <Select
                  value={statusFilter}
                  onValueChange={(v) => {
                    setStatusFilter(v as "all" | DocStatus);
                    if (v !== "missing") setMissingDocTypeFilter("all");
                  }}
                >
                  <SelectTrigger className="sm:w-52">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    {STATUS_FILTERS.map((f) => (
                      <SelectItem key={f.value} value={f.value}>
                        {t(f.key)}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
                {statusFilter === "missing" && (
                  <Select
                    value={missingDocTypeFilter}
                    onValueChange={(v) => setMissingDocTypeFilter(v as "all" | DocType)}
                  >
                    <SelectTrigger className="sm:w-52">
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectItem value="all">{t("documents.missingAnyTypeOption")}</SelectItem>
                      {DOCUMENTS_PAGE_DOC_TYPES.map((dt) => (
                        <SelectItem key={dt} value={dt}>
                          {t(docTypeKey(dt))}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                )}
                {areas.length > 0 && (
                  <AreaFilterPicker
                    areas={areas}
                    selected={areaFilter}
                    onChange={setAreaFilter}
                    t={t}
                  />
                )}
                {!adminCheck.data?.isStaff && (
                  <UserFilterPicker
                    onPickAreas={(a) => setAreaFilter(a ? new Set(a) : new Set())}
                    t={t}
                  />
                )}
              </div>
              {filteredRiders.length === 0 ? (
                <p className="py-6 text-center text-sm text-muted-foreground">
                  {t("documents.searchNoResults")}
                </p>
              ) : viewMode === "table" ? (
                <div className="overflow-hidden rounded-xl border">
                  <div className="max-h-120 overflow-auto">
                    <Table wrapperClassName="overflow-visible">
                      <TableHeader className="sticky top-0 z-10 bg-muted [&_th]:h-9 [&_th]:text-xs">
                        <TableRow className="hover:bg-transparent">
                          <TableHead className="min-w-45">{t("documents.tableRider")}</TableHead>
                          <TableHead className="whitespace-nowrap">
                            {t("documents.tableArea")}
                          </TableHead>
                          <TableHead className="whitespace-nowrap">
                            {t("documents.tableStatus")}
                          </TableHead>
                          <TableHead className="whitespace-nowrap text-end">
                            {t("documents.tableActions")}
                          </TableHead>
                        </TableRow>
                      </TableHeader>
                      <TableBody>
                        {filteredRiders.map((r) => {
                          const counts = riderStatusCounts.get(r.id) ?? {
                            ok: 0,
                            warning: 0,
                            expired: 0,
                            missing: 0,
                          };
                          return (
                            <TableRow key={r.id}>
                              <TableCell>
                                <div className="flex items-center gap-2.5">
                                  {r.photo_url ? (
                                    <RiderPhoto
                                      riderId={r.id}
                                      src={r.photo_url}
                                      alt={r.rider_name ?? ""}
                                      rotation={r.photo_rotation}
                                      canRotate={canRotatePhotos}
                                      className="h-9 w-9 shrink-0 rounded-full border border-border"
                                    />
                                  ) : (
                                    <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-muted text-muted-foreground">
                                      <Users className="h-4 w-4" />
                                    </div>
                                  )}
                                  <div className="min-w-0">
                                    <div className="truncate font-medium">
                                      {r.rider_name || "—"}
                                    </div>
                                    <div className="truncate font-mono text-xs text-muted-foreground">
                                      {r.iqama_number || r.id_number || "—"}
                                    </div>
                                  </div>
                                </div>
                              </TableCell>
                              <TableCell className="whitespace-nowrap text-xs text-muted-foreground">
                                {r.area || "—"}
                              </TableCell>
                              <TableCell>
                                <div className="flex items-center gap-2.5 text-xs">
                                  {counts.expired > 0 && (
                                    <span className="flex items-center gap-1 font-medium text-red-600">
                                      <XCircle className="h-3.5 w-3.5" />
                                      {counts.expired}
                                    </span>
                                  )}
                                  {counts.warning > 0 && (
                                    <span className="flex items-center gap-1 font-medium text-amber-600">
                                      <AlertTriangle className="h-3.5 w-3.5" />
                                      {counts.warning}
                                    </span>
                                  )}
                                  {counts.ok > 0 && (
                                    <span className="flex items-center gap-1 font-medium text-emerald-600">
                                      <CheckCircle2 className="h-3.5 w-3.5" />
                                      {counts.ok}
                                    </span>
                                  )}
                                  {counts.missing > 0 && (
                                    <span className="text-muted-foreground">
                                      {counts.missing}/{DOCUMENTS_PAGE_DOC_TYPES.length}{" "}
                                      <Clock className="inline h-3 w-3" />
                                    </span>
                                  )}
                                </div>
                              </TableCell>
                              <TableCell className="text-end">
                                <RiderDocumentsDialog
                                  rider={r}
                                  defaultOpen={r.id === focusRiderId}
                                  onClose={clearFocusRider}
                                  docs={docsByRider.get(r.id) ?? []}
                                  allCardDocs={allCardDocs}
                                  savingDocType={savingRiderId === r.id ? savingDocType : null}
                                  canWrite={canWrite}
                                  t={t}
                                  onUpload={(
                                    docType,
                                    file,
                                    expiryDate,
                                    cardNumber,
                                    label,
                                    plateNumber,
                                    needsExpiry,
                                  ) =>
                                    handleUpload(
                                      r.id,
                                      docType,
                                      file,
                                      expiryDate,
                                      cardNumber,
                                      label,
                                      plateNumber,
                                      needsExpiry,
                                    )
                                  }
                                  onUpdateExpiry={(docType, expiryDate, cardNumber, plateNumber) =>
                                    handleUpdateExpiry(
                                      r.id,
                                      docType,
                                      expiryDate,
                                      cardNumber,
                                      plateNumber,
                                    )
                                  }
                                  onDelete={(docType) => handleDelete(r.id, docType)}
                                  onView={(docType) => handleView(r.id, docType)}
                                  onDownload={(docType) => handleDownload(r.id, docType)}
                                />
                              </TableCell>
                            </TableRow>
                          );
                        })}
                      </TableBody>
                    </Table>
                  </div>
                </div>
              ) : (
                <div className="grid grid-cols-2 gap-4 sm:grid-cols-3 lg:grid-cols-4">
                  {filteredRiders.map((r, i) => {
                    const counts = riderStatusCounts.get(r.id) ?? {
                      ok: 0,
                      warning: 0,
                      expired: 0,
                      missing: 0,
                    };
                    return (
                      <div
                        key={r.id}
                        className="animate-in fade-in flex flex-col items-center rounded-xl border bg-card p-5 text-center duration-300 fill-mode-[backwards]"
                        style={{ animationDelay: `${Math.min(i * 30, 300)}ms` }}
                      >
                        {r.photo_url ? (
                          <RiderPhoto
                            riderId={r.id}
                            src={r.photo_url}
                            alt={r.rider_name ?? ""}
                            rotation={r.photo_rotation}
                            canRotate={canRotatePhotos}
                            className="h-28 w-28 shrink-0 rounded-full border border-border"
                          />
                        ) : (
                          <div className="flex h-28 w-28 shrink-0 items-center justify-center rounded-full bg-muted text-muted-foreground">
                            <Users className="h-10 w-10" />
                          </div>
                        )}
                        <div className="mt-3 w-full min-w-0">
                          <div className="truncate text-base font-semibold">
                            {r.rider_name || "—"}
                          </div>
                          {r.id_number && (
                            <div
                              className="mt-0.5 truncate font-mono text-xs text-muted-foreground"
                              dir="ltr"
                            >
                              ID: {r.id_number}
                            </div>
                          )}
                          {r.iqama_number && (
                            <div
                              className="truncate font-mono text-xs text-muted-foreground"
                              dir="ltr"
                            >
                              {t("documents.iqamaLabel")}: {r.iqama_number}
                            </div>
                          )}
                          {r.area && (
                            <div className="mt-1 text-xs text-muted-foreground">{r.area}</div>
                          )}
                        </div>

                        <div className="mt-2 flex flex-wrap items-center justify-center gap-2 text-xs">
                          {counts.expired > 0 && (
                            <span className="flex items-center gap-1 font-medium text-red-600">
                              <XCircle className="h-3.5 w-3.5" />
                              {counts.expired}
                            </span>
                          )}
                          {counts.warning > 0 && (
                            <span className="flex items-center gap-1 font-medium text-amber-600">
                              <AlertTriangle className="h-3.5 w-3.5" />
                              {counts.warning}
                            </span>
                          )}
                          {counts.ok > 0 && (
                            <span className="flex items-center gap-1 font-medium text-emerald-600">
                              <CheckCircle2 className="h-3.5 w-3.5" />
                              {counts.ok}
                            </span>
                          )}
                          {counts.missing > 0 && (
                            <span className="text-muted-foreground">
                              {counts.missing}/{DOCUMENTS_PAGE_DOC_TYPES.length}{" "}
                              <Clock className="inline h-3 w-3" />
                            </span>
                          )}
                        </div>

                        <div className="mt-4 w-full">
                          <RiderDocumentsDialog
                            rider={r}
                            defaultOpen={r.id === focusRiderId}
                            onClose={clearFocusRider}
                            docs={docsByRider.get(r.id) ?? []}
                            allCardDocs={allCardDocs}
                            savingDocType={savingRiderId === r.id ? savingDocType : null}
                            canWrite={canWrite}
                            t={t}
                            onUpload={(
                              docType,
                              file,
                              expiryDate,
                              cardNumber,
                              label,
                              plateNumber,
                              needsExpiry,
                            ) =>
                              handleUpload(
                                r.id,
                                docType,
                                file,
                                expiryDate,
                                cardNumber,
                                label,
                                plateNumber,
                                needsExpiry,
                              )
                            }
                            onUpdateExpiry={(docType, expiryDate, cardNumber, plateNumber) =>
                              handleUpdateExpiry(r.id, docType, expiryDate, cardNumber, plateNumber)
                            }
                            onDelete={(docType) => handleDelete(r.id, docType)}
                            onView={(docType) => handleView(r.id, docType)}
                            onDownload={(docType) => handleDownload(r.id, docType)}
                          />
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}
            </>
          )}
        </CardContent>
      </Card>
    </div>
  );
}
