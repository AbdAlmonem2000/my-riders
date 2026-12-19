import { createFileRoute } from "@tanstack/react-router";
import { useDocumentViewer } from "@/components/document-viewer";
import { useServerFn } from "@tanstack/react-start";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useMemo, useRef, useState } from "react";
import { listCustomOperatingCardLabels } from "@/lib/operating-cards.functions";
import { toast } from "sonner";
import {
  AlertTriangle,
  CarFront,
  CheckCircle2,
  ClipboardList,
  Clock,
  Download,
  Eye,
  FileText,
  IdCard,
  Loader2,
  MessageSquareText,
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
import { ExtraFilterPickers } from "@/components/extra-filter-picker";
import { DEFAULT_SORT, SortPicker, sortRows, type SortState } from "@/components/sort-picker";
import {
  activeExtraFilterCount,
  buildExtraFilterOptions,
  countBy,
  extraFacetCount,
  matchesExtraFilter,
  type ExtraFilterState,
} from "@/lib/rider-extra-filter";
import { UserFilterPicker } from "@/components/user-filter-picker";
import { RiderPhoto } from "@/components/rider-photo";
import { BulkDocumentsUpload } from "@/components/bulk-documents-upload";
import { ViewModeToggle } from "@/components/view-mode-toggle";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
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
  updateRiderDocumentNote,
  syncRiderPhotos,
} from "@/lib/documents.functions";
import { hasDocThumbnail, makeDocThumbnail } from "@/lib/doc-thumbnail";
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
import { ClearFiltersButton, ResultCount } from "@/components/clear-filters-button";
import { usePersistentState } from "@/lib/use-persistent-state";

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
  is_blocked?: boolean | null;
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
  note?: string | null;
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
  note?: string | null,
) => Promise<boolean>;
type UpdateNoteFn = (docType: string, note: string | null) => Promise<boolean>;
type UpdateExpiryFn = (
  docType: string,
  expiryDate: string,
  cardNumber: string | null,
  plateNumber?: string | null,
) => Promise<boolean>;

// "Add text with the document" — optional, like the expiry date: a tick
// opens a text box, unticking drops the text.
function NoteField({
  enabled,
  onEnabledChange,
  value,
  onChange,
  t,
}: {
  enabled: boolean;
  onEnabledChange: (v: boolean) => void;
  value: string;
  onChange: (v: string) => void;
  t: (key: TranslationKey) => string;
}) {
  return (
    <div className="space-y-1">
      <label className="flex cursor-pointer items-center gap-2 text-xs">
        <Checkbox checked={enabled} onCheckedChange={(v) => onEnabledChange(!!v)} />
        {t("documents.noteToggle")}
      </label>
      {enabled && (
        <Textarea
          value={value}
          onChange={(e) => onChange(e.target.value)}
          maxLength={500}
          rows={2}
          placeholder={t("documents.notePlaceholder")}
        />
      )}
    </div>
  );
}

function DocumentSlot({
  riderId,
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
  onUpdateNote,
  onDelete,
  onView,
  onDownload,
}: {
  riderId: string;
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
  onUpdateNote: UpdateNoteFn;
  onDelete: (docType: string) => void;
  onView: (docType: string) => void;
  onDownload: (docType: string) => void;
}) {
  const [mode, setMode] = useState<"view" | "upload" | "editDate" | "editNote">("view");
  const [noteOn, setNoteOn] = useState(!!doc?.note);
  const [note, setNote] = useState(doc?.note ?? "");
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
    setNoteOn(!!doc?.note);
    setNote(doc?.note ?? "");
    setFile(null);
    setMode("upload");
  };

  const startEditNote = () => {
    setNoteOn(true);
    setNote(doc?.note ?? "");
    setMode("editNote");
  };

  const submitEditNote = async (e: React.FormEvent) => {
    e.preventDefault();
    const ok = await onUpdateNote(docType, noteOn ? note.trim() || null : null);
    if (ok) setMode("view");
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
      undefined,
      noteOn ? note.trim() || null : null,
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
    <div className="rounded-lg border p-2.5 text-[13px]">
      <div className="flex flex-wrap items-center justify-between gap-1.5">
        <div className="flex min-w-0 items-center gap-1.5">
          <FileText className="h-3.5 w-3.5 shrink-0 text-muted-foreground" />
          <span className="truncate text-xs font-semibold">{title}</span>
        </div>
        <StatusBadge status={status} daysLeft={daysLeft} t={t} />
      </div>

      {hasFile && (
        <DocThumb
          riderId={riderId}
          doc={doc}
          docType={docType}
          onView={onView}
          className="mt-2 h-20 w-full"
        />
      )}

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
          {doc.note && (
            <div className="mt-1 flex items-start gap-1.5 whitespace-pre-wrap rounded-md bg-muted/60 px-2 py-1.5 text-foreground">
              <MessageSquareText className="mt-0.5 h-3.5 w-3.5 shrink-0 text-muted-foreground" />
              <span className="min-w-0 break-words">{doc.note}</span>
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
                {canWrite && (
                  <DropdownMenuItem onClick={startEditNote}>
                    <MessageSquareText className="h-3.5 w-3.5" />
                    {t(doc.note ? "documents.editNote" : "documents.addNote")}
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
          <NoteField
            enabled={noteOn}
            onEnabledChange={setNoteOn}
            value={note}
            onChange={setNote}
            t={t}
          />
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

      {mode === "editNote" && (
        <form onSubmit={submitEditNote} className="mt-3 space-y-2 rounded-md bg-muted/40 p-2.5">
          <NoteField
            enabled={noteOn}
            onEnabledChange={setNoteOn}
            value={note}
            onChange={setNote}
            t={t}
          />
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
  labelSuggestions = [],
  t,
  onUpload,
}: {
  saving: boolean;
  // Names of additional documents already added for other riders (this
  // rider's own left out), offered as one-click picks under the name box.
  labelSuggestions?: string[];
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
  const [noteOn, setNoteOn] = useState(false);
  const [note, setNote] = useState("");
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

  // Previous names matching what's typed so far (all of them while empty),
  // the one already typed out in full left out.
  const typed = normalizeLabel(label);
  const shownSuggestions = labelSuggestions
    .filter((l) => {
      const n = normalizeLabel(l);
      return n !== typed && (!typed || n.includes(typed));
    })
    .slice(0, 12);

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
      noteOn ? note.trim() || null : null,
    );
    if (ok) {
      setOpen(false);
      setLabel("");
      setFile(null);
      setExpiryDate("");
      setNeedsExpiry(true);
      setCardNumber("");
      setPlateNumber("");
      setNoteOn(false);
      setNote("");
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
        {shownSuggestions.length > 0 && (
          <div className="space-y-1">
            <p className="text-[11px] text-muted-foreground">
              {t("documents.customLabelSuggestions")}
            </p>
            <div className="flex flex-wrap gap-1.5">
              {shownSuggestions.map((l) => (
                <button
                  key={l}
                  type="button"
                  onClick={() => setLabel(l)}
                  className="rounded-full border bg-muted/50 px-2.5 py-0.5 text-xs hover:border-primary hover:bg-primary/10"
                >
                  {l}
                </button>
              ))}
            </div>
          </div>
        )}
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
      <NoteField
        enabled={noteOn}
        onEnabledChange={setNoteOn}
        value={note}
        onChange={setNote}
        t={t}
      />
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

// Extra fields that are really car details — shown in the car card on the
// profile instead of mixed into "extra data".
const CAR_KEY = /سيار|عربي|موديل|مركب|ماركة|لون|car|vehicle|model/i;

// A small preview of an uploaded document — an image scaled down, or a
// PDF's first page — built once per file and kept in the query cache.
// Click opens the full file, same as "view".
function DocThumb({
  riderId,
  doc,
  docType,
  onView,
  className,
}: {
  riderId: string;
  doc: DocRow | undefined;
  docType: string;
  onView: (docType: string) => void;
  className: string;
}) {
  const downloadUrlFn = useServerFn(getRiderDocumentDownloadUrl);
  const fileName = doc?.file_name ?? doc?.storage_path ?? "";
  const canPreview = !!doc?.storage_path && hasDocThumbnail(fileName);
  const thumb = useQuery({
    queryKey: ["rider-doc-thumb", doc?.id, doc?.storage_path],
    enabled: canPreview,
    staleTime: Infinity,
    gcTime: 30 * 60_000,
    retry: 1,
    queryFn: async () => {
      const { url } = await downloadUrlFn({ data: { riderId, docType, preview: true } });
      return makeDocThumbnail(fileName, url);
    },
  });
  if (!doc?.storage_path) {
    return (
      <div
        className={`flex items-center justify-center rounded-lg border border-dashed bg-muted/40 text-muted-foreground ${className}`}
      >
        <FileText className="h-8 w-8 opacity-40" />
      </div>
    );
  }
  return (
    <button
      type="button"
      onClick={() => onView(docType)}
      className={`group relative flex items-center justify-center overflow-hidden rounded-lg border bg-muted/40 ${className}`}
    >
      {thumb.data ? (
        <img
          src={thumb.data}
          alt=""
          className="h-full w-full object-cover object-top transition-transform duration-300 group-hover:scale-105"
        />
      ) : canPreview && thumb.isLoading ? (
        <Loader2 className="h-5 w-5 animate-spin text-muted-foreground" />
      ) : (
        <FileText className="h-10 w-10 text-muted-foreground" />
      )}
      <span className="absolute inset-0 flex items-center justify-center bg-black/0 text-white opacity-0 transition group-hover:bg-black/30 group-hover:opacity-100">
        <Eye className="h-6 w-6" />
      </span>
    </button>
  );
}

// A Saudi-style number plate drawn from whatever was typed as the plate
// number: Arabic letters on top, digits/Latin below, the KSA strip beside.
function PlateView({ plate }: { plate: string }) {
  const arabic = plate.match(/[؀-ۿ]/g)?.join(" ") ?? "";
  const latin = plate.replace(/[؀-ۿ]/g, "").replace(/\s+/g, " ").trim();
  return (
    <div
      dir="ltr"
      className="mx-auto flex w-full max-w-64 overflow-hidden rounded-lg border-[3px] border-neutral-800 bg-white text-neutral-900 shadow-sm dark:border-neutral-300"
    >
      <div className="flex-1">
        {arabic && (
          <div
            className="border-b-2 border-neutral-800 py-1 text-center text-xl font-bold"
            dir="rtl"
          >
            {arabic}
          </div>
        )}
        <div className="py-1.5 text-center font-mono text-2xl font-bold tracking-wider">
          {latin || plate}
        </div>
      </div>
      <div className="flex w-10 flex-col items-center justify-center gap-1 border-s-2 border-neutral-800 bg-neutral-50 text-[10px] font-bold">
        <span className="text-emerald-700">●</span>
        KSA
      </div>
    </div>
  );
}

function ProfileCard({
  icon: Icon,
  title,
  children,
  className = "",
}: {
  icon: React.ComponentType<{ className?: string }>;
  title: string;
  children: React.ReactNode;
  className?: string;
}) {
  return (
    <div className={`rounded-xl border bg-card p-4 shadow-sm ${className}`}>
      <div className="mb-3 flex items-center gap-2 font-semibold">
        <Icon className="h-5 w-5 text-primary" />
        {title}
      </div>
      {children}
    </div>
  );
}

function InfoLine({ label, value, mono }: { label: string; value: string; mono?: boolean }) {
  return (
    <div className="flex items-baseline justify-between gap-3 py-1 text-sm">
      <span className="shrink-0 text-muted-foreground">{label}</span>
      <span
        className={"min-w-0 break-words text-end font-semibold" + (mono ? " font-mono" : "")}
        dir={mono ? "ltr" : undefined}
      >
        {value}
      </span>
    </div>
  );
}

// One rider's whole file in one place — opened by clicking the rider on the
// Documents page: their details, a card per key document (with a preview),
// plate, car details, and below that every document slot to upload/renew.
function RiderProfileDialog({
  rider,
  open,
  onOpenChange,
  docs,
  allCardDocs,
  labelSuggestions,
  savingDocType,
  canWrite,
  canRotatePhotos,
  t,
  onUpload,
  onUpdateExpiry,
  onUpdateNote,
  onDelete,
  onView,
  onDownload,
}: {
  rider: RiderRow;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  docs: DocRow[];
  allCardDocs: DocRow[];
  labelSuggestions: string[];
  savingDocType: string | null;
  canWrite: boolean;
  canRotatePhotos: boolean;
  t: (key: TranslationKey) => string;
  onUpload: UploadFn;
  onUpdateExpiry: UpdateExpiryFn;
  onUpdateNote: UpdateNoteFn;
  onDelete: (docType: string) => void;
  onView: (docType: string) => void;
  onDownload: (docType: string) => void;
}) {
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
  const counts = useMemo(() => {
    const c: Record<DocStatus, number> = { ok: 0, warning: 0, expired: 0, missing: 0 };
    for (const dt of DOCUMENTS_PAGE_DOC_TYPES) c[statusOf(docsByType.get(dt), dt)]++;
    for (const d of customDocs) c[statusOf(d, d.doc_type)]++;
    return c;
  }, [docsByType, customDocs]);

  const extra = Object.entries(
    rider.extra && typeof rider.extra === "object" && !Array.isArray(rider.extra)
      ? (rider.extra as Record<string, unknown>)
      : {},
  )
    .filter(([, v]) => v !== null && v !== undefined && String(v).trim() !== "")
    .map(([k, v]) => [k, String(v)] as const);
  const carFields = extra.filter(([k]) => CAR_KEY.test(k));
  const otherFields = extra.filter(([k]) => !CAR_KEY.test(k));

  const operatingCard = docsByType.get("operating_card");
  const plate = operatingCard?.plate_number?.trim() || "";

  const overall: { label: TranslationKey; className: string } =
    counts.expired > 0
      ? { label: "profile.hasExpired", className: "bg-red-100 text-red-700" }
      : counts.warning > 0
        ? { label: "profile.needsAttention", className: "bg-amber-100 text-amber-700" }
        : counts.missing > 0
          ? { label: "profile.hasMissing", className: "bg-muted text-muted-foreground" }
          : { label: "profile.allValid", className: "bg-emerald-100 text-emerald-700" };

  const statusLine = (dt: string) => {
    const d = docsByType.get(dt);
    const needsExpiry = docTypeNeedsExpiry(dt, d?.needs_expiry);
    const { status, daysLeft } = needsExpiry
      ? computeDocStatus(d?.expiry_date ?? null)
      : { status: (d ? "ok" : "missing") as DocStatus, daysLeft: null };
    return (
      <div className="flex items-center justify-between gap-2 py-1 text-sm">
        <span className="text-muted-foreground">{t("documents.expiryDateLabel")}</span>
        <span className="flex items-center gap-2">
          {d?.expiry_date && <span className="font-semibold">{formatDate(d.expiry_date)}</span>}
          <StatusBadge status={status} daysLeft={daysLeft} t={t} />
        </span>
      </div>
    );
  };

  const slotProps = {
    riderId: rider.id,
    allCardDocs,
    canWrite,
    t,
    onUpload,
    onUpdateExpiry,
    onUpdateNote,
    onDelete,
    onView,
    onDownload,
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-h-[95vh] w-[96vw] max-w-6xl gap-0 overflow-y-auto bg-muted/40 p-0 sm:rounded-2xl">
        <DialogHeader className="sr-only">
          <DialogTitle>
            {rider.rider_name || rider.iqama_number || rider.id_number || "—"}
          </DialogTitle>
          <DialogDescription>{t("documents.dialogDesc")}</DialogDescription>
        </DialogHeader>
        <div className="space-y-4 p-4 sm:p-6">
          {/* Header: photo, name, status, identifiers, document stats */}
          <div className="flex flex-col gap-5 rounded-2xl border bg-card p-5 shadow-sm md:flex-row md:items-center">
            <div className="flex items-center gap-4">
              {rider.photo_url ? (
                <RiderPhoto
                  riderId={rider.id}
                  src={rider.photo_url}
                  alt={rider.rider_name ?? ""}
                  rotation={rider.photo_rotation}
                  canRotate={canRotatePhotos}
                  className="h-28 w-28 shrink-0 rounded-2xl border border-border object-cover"
                />
              ) : (
                <div className="flex h-28 w-28 shrink-0 items-center justify-center rounded-2xl bg-muted text-muted-foreground">
                  <Users className="h-10 w-10" />
                </div>
              )}
              <div className="min-w-0 space-y-1.5">
                <div className="text-xl font-bold sm:text-2xl">{rider.rider_name || "—"}</div>
                <div className="flex flex-wrap items-center gap-1.5">
                  <span
                    className={`inline-flex items-center gap-1.5 rounded-full px-2.5 py-0.5 text-xs font-medium ${
                      rider.is_blocked
                        ? "bg-red-100 text-red-700"
                        : "bg-emerald-100 text-emerald-700"
                    }`}
                  >
                    <span className="h-1.5 w-1.5 rounded-full bg-current" />
                    {t(rider.is_blocked ? "profile.blocked" : "profile.active")}
                  </span>
                  <span
                    className={`rounded-full px-2.5 py-0.5 text-xs font-medium ${overall.className}`}
                  >
                    {t(overall.label)}
                  </span>
                </div>
                <div className="space-y-0.5 text-sm text-muted-foreground">
                  {rider.iqama_number && (
                    <div>
                      {t("admin.tableIqama")}:{" "}
                      <span className="font-mono font-semibold text-foreground" dir="ltr">
                        {rider.iqama_number}
                      </span>
                    </div>
                  )}
                  {rider.id_number && (
                    <div>
                      {t("admin.tableIdNumber")}:{" "}
                      <span className="font-mono font-semibold text-foreground" dir="ltr">
                        {rider.id_number}
                      </span>
                    </div>
                  )}
                  {rider.area && (
                    <div>
                      {t("admin.riderAreaLabel")}:{" "}
                      <span className="font-semibold text-foreground">{rider.area}</span>
                    </div>
                  )}
                </div>
              </div>
            </div>
            <div className="grid flex-1 grid-cols-2 gap-2 sm:grid-cols-4 md:ms-auto md:max-w-lg">
              {(
                [
                  ["ok", "profile.statValid", CheckCircle2, "text-emerald-600"],
                  ["warning", "profile.statExpiring", AlertTriangle, "text-amber-600"],
                  ["expired", "profile.statExpired", XCircle, "text-red-600"],
                  ["missing", "profile.statMissing", Clock, "text-muted-foreground"],
                ] as const
              ).map(([key, label, Icon, color]) => (
                <div key={key} className="rounded-xl border bg-muted/30 p-3 text-center">
                  <Icon className={`mx-auto h-5 w-5 ${color}`} />
                  <div className="mt-1 text-2xl font-bold">{counts[key]}</div>
                  <div className="text-xs text-muted-foreground">{t(label)}</div>
                </div>
              ))}
            </div>
          </div>

          {/* Key documents */}
          <div className="grid gap-4 md:grid-cols-3">
            <ProfileCard icon={IdCard} title={t("profile.idCard")}>
              <DocThumb
                riderId={rider.id}
                doc={docsByType.get("iqama_photo")}
                docType="iqama_photo"
                onView={onView}
                className="mb-3 h-36 w-full"
              />
              <InfoLine label={t("admin.tableIqama")} value={rider.iqama_number || "—"} mono />
              {statusLine("iqama_photo")}
            </ProfileCard>

            <ProfileCard icon={CarFront} title={t("profile.plate")}>
              <div className="flex h-36 items-center justify-center">
                {plate ? (
                  <PlateView plate={plate} />
                ) : (
                  <p className="text-sm text-muted-foreground">{t("profile.noPlate")}</p>
                )}
              </div>
              <InfoLine
                label={t("documents.cardNumberLabel")}
                value={operatingCard?.card_number || "—"}
                mono
              />
              {statusLine("operating_card")}
            </ProfileCard>

            <ProfileCard icon={FileText} title={t("documents.type.driving_license")}>
              <DocThumb
                riderId={rider.id}
                doc={docsByType.get("driving_license")}
                docType="driving_license"
                onView={onView}
                className="mb-3 h-36 w-full"
              />
              {statusLine("driving_license")}
            </ProfileCard>
          </div>

          {/* Car and any other details kept on the rider */}
          <div className="grid gap-4 md:grid-cols-2">
            <ProfileCard icon={CarFront} title={t("profile.car")}>
              {plate && <InfoLine label={t("documents.plateNumberLabel")} value={plate} mono />}
              {carFields.map(([k, v]) => (
                <InfoLine key={k} label={k} value={v} />
              ))}
              {!plate && carFields.length === 0 && (
                <p className="text-sm text-muted-foreground">{t("profile.noCar")}</p>
              )}
            </ProfileCard>
            <ProfileCard icon={ClipboardList} title={t("admin.riderExtraLabel")}>
              {otherFields.length > 0 ? (
                otherFields.map(([k, v]) => <InfoLine key={k} label={k} value={v} />)
              ) : (
                <p className="flex items-center gap-2 text-sm text-muted-foreground">
                  <CheckCircle2 className="h-4 w-4 text-emerald-600" />
                  {t("profile.noExtra")}
                </p>
              )}
            </ProfileCard>
          </div>

          {/* Every document — upload, renew, view, download */}
          <div className="rounded-2xl border bg-card p-4 shadow-sm">
            <div className="mb-3 flex items-center gap-2 font-semibold">
              <FileText className="h-5 w-5 text-primary" />
              {t("profile.allDocs")}
            </div>
            <div className="grid grid-cols-1 gap-2.5 min-[480px]:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4">
              {DOCUMENTS_PAGE_DOC_TYPES.map((dt) => (
                <DocumentSlot
                  key={dt}
                  docType={dt}
                  title={t(docTypeKey(dt))}
                  doc={docsByType.get(dt)}
                  linkedCardNumber={docsByType.get("operating_card")?.card_number ?? null}
                  saving={savingDocType === dt}
                  {...slotProps}
                />
              ))}
              {customDocs.map((d) => (
                <DocumentSlot
                  key={d.doc_type}
                  docType={d.doc_type}
                  title={d.label || d.doc_type}
                  doc={d}
                  linkedCardNumber={null}
                  saving={savingDocType === d.doc_type}
                  {...slotProps}
                />
              ))}
            </div>
            {canWrite && (
              <div className="mt-3">
                <AddCustomDocument
                  saving={savingDocType === "new-custom"}
                  labelSuggestions={labelSuggestions.filter(
                    (l) =>
                      !docs.some(
                        (d) =>
                          d.doc_type.startsWith("custom:") &&
                          (d.label ?? "").trim().toLowerCase() === l.toLowerCase(),
                      ),
                  )}
                  t={t}
                  onUpload={onUpload}
                />
              </div>
            )}
          </div>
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
  const updateNoteFn = useServerFn(updateRiderDocumentNote);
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

  // Once per visit, in the background: riders whose photo and "الصورة
  // الشخصية" document drifted apart are brought back to one image.
  const syncPhotosFn = useServerFn(syncRiderPhotos);
  const photoSync = useQuery({
    queryKey: ["sync-rider-photos"],
    enabled: adminCheck.data?.documentsAccess === "full",
    staleTime: 10 * 60_000,
    retry: false,
    queryFn: () => syncPhotosFn(),
  });
  useEffect(() => {
    if (!photoSync.data?.fixed) return;
    queryClient.invalidateQueries({ queryKey: ["company-riders"] });
    queryClient.invalidateQueries({ queryKey: ["rider-documents"] });
  }, [photoSync.data, queryClient]);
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
      const baseCols =
        "id, rider_id, doc_type, storage_path, file_name, card_number, plate_number, label, expiry_date, uploaded_at, needs_expiry, last_updated_by";
      // `note` comes from a later migration — fall back to the old column
      // list until it has been run.
      let cols = `${baseCols}, note`;
      for (let from = 0; ; from += pageSize) {
        let { data, error } = await supabase
          .from("rider_documents")
          .select(cols)
          .order("id", { ascending: true })
          .range(from, from + pageSize - 1);
        if (error && cols !== baseCols && /\bnote\b/.test(error.message)) {
          cols = baseCols;
          ({ data, error } = await supabase
            .from("rider_documents")
            .select(cols)
            .order("id", { ascending: true })
            .range(from, from + pageSize - 1));
        }
        if (error) throw error;
        rows.push(...((data ?? []) as unknown as DocRow[]));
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
  // Names of every additional document already added for any rider, most
  // used first — offered as suggestions when adding another one, so the
  // same document isn't typed again under a slightly different name.
  const customLabelSuggestions = useMemo(() => {
    const counts = new Map<string, { label: string; n: number }>();
    for (const d of docsQuery.data ?? []) {
      if (!d.doc_type.startsWith("custom:")) continue;
      const label = d.label?.trim().replace(/\s+/g, " ");
      if (!label) continue;
      const key = label.toLowerCase();
      const cur = counts.get(key);
      if (cur) cur.n++;
      else counts.set(key, { label, n: 1 });
    }
    return [...counts.values()]
      .sort((a, b) => b.n - a.n || a.label.localeCompare(b.label, "ar"))
      .map((x) => x.label);
  }, [docsQuery.data]);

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
  const [search, setSearch] = usePersistentState("documents.search", "");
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
  }, [focusRiderId, ridersQuery.data, setSearch]);
  const clearFocusRider = () => {
    if (focusRiderId) navigate({ search: {}, replace: true });
  };
  // The rider whose profile is open — one shared instance for the page
  // instead of one dialog per rider.
  const [openRiderId, setOpenRiderId] = useState<string | null>(null);
  useEffect(() => {
    if (focusRiderId && ridersQuery.data?.some((x) => x.id === focusRiderId))
      setOpenRiderId(focusRiderId);
  }, [focusRiderId, ridersQuery.data]);
  const openRider = openRiderId
    ? (ridersQuery.data?.find((x) => x.id === openRiderId) ?? null)
    : null;
  const [statusFilter, setStatusFilter] = usePersistentState<"all" | DocStatus>(
    "documents.status",
    "all",
  );
  // Only meaningful when statusFilter === "missing" — narrows "has
  // something missing" down to "is specifically missing THIS type"
  // (e.g. just the Ajeer contract), instead of any of the 10 slots.
  const [missingDocTypeFilter, setMissingDocTypeFilter] = usePersistentState<"all" | DocType>(
    "documents.missingType",
    "all",
  );
  const [areaFilter, setAreaFilter] = usePersistentState<Set<string>>("documents.areas", new Set());
  const [extraFilter, setExtraFilter] = usePersistentState<ExtraFilterState>("documents.extra", {});
  // The riders a picked staff member is limited to (empty = no limit).
  const [userRiders, setUserRiders] = usePersistentState<Set<string>>(
    "documents.userRiders",
    new Set(),
  );
  const [riderSort, setRiderSort] = usePersistentState<SortState>("documents.sort", DEFAULT_SORT);
  const filtersActive =
    search.trim() !== "" ||
    statusFilter !== "all" ||
    missingDocTypeFilter !== "all" ||
    areaFilter.size > 0 ||
    userRiders.size > 0 ||
    activeExtraFilterCount(extraFilter) > 0 ||
    riderSort.field !== "none";
  const clearFilters = () => {
    setSearch("");
    setStatusFilter("all");
    setMissingDocTypeFilter("all");
    setAreaFilter(new Set());
    setUserRiders(new Set());
    setExtraFilter({});
    setRiderSort(DEFAULT_SORT);
    clearFocusRider();
  };
  const extraFilterOptions = useMemo(
    () => buildExtraFilterOptions(ridersQuery.data ?? []),
    [ridersQuery.data],
  );
  // Each filter on its own, so every picker can count how many riders each
  // of its options would leave given all the OTHER filters already picked.
  const searchPass = useMemo(() => {
    const q = search.trim().toLowerCase();
    return (r: RiderRow) =>
      !q ||
      [
        r.rider_name,
        r.iqama_number,
        r.id_number,
        r.area,
        ...(cardNumbersByRider.get(r.id) ?? []),
      ].some((v) => (v ?? "").toLowerCase().includes(q));
  }, [search, cardNumbersByRider]);
  const areaPass = (r: { area: string | null }) =>
    areaFilter.size === 0 || areaFilter.has(r.area?.trim() || "");
  const userPass = (r: { id: string }) => userRiders.size === 0 || userRiders.has(r.id);
  const statusPass = (r: { id: string }) => {
    if (statusFilter === "missing" && missingDocTypeFilter !== "all") {
      const doc = docsByRider.get(r.id)?.find((d) => d.doc_type === missingDocTypeFilter);
      return statusOf(doc, missingDocTypeFilter) === "missing";
    }
    return statusFilter === "all" || (riderStatusCounts.get(r.id)?.[statusFilter] ?? 0) > 0;
  };
  // Search + user: the filters no picker counts against.
  const commonRiders = useMemo(
    () => (ridersQuery.data ?? []).filter((r) => searchPass(r) && userPass(r)),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [ridersQuery.data, searchPass, userRiders],
  );
  // Everything except the status pickers.
  const baseRiders = useMemo(
    () => commonRiders.filter((r) => areaPass(r) && matchesExtraFilter(r.extra, extraFilter)),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [commonRiders, areaFilter, extraFilter],
  );
  const statusOptionCounts = useMemo(() => {
    const counts: Record<string, number> = { all: baseRiders.length };
    for (const f of STATUS_FILTERS) {
      if (f.value === "all") continue;
      const st = f.value;
      counts[st] = baseRiders.filter((r) => (riderStatusCounts.get(r.id)?.[st] ?? 0) > 0).length;
    }
    return counts;
  }, [baseRiders, riderStatusCounts]);
  const missingTypeCounts = useMemo(() => {
    const counts = new Map<string, number>();
    for (const dt of DOCUMENTS_PAGE_DOC_TYPES) {
      counts.set(
        dt,
        baseRiders.filter(
          (r) =>
            statusOf(
              docsByRider.get(r.id)?.find((d) => d.doc_type === dt),
              dt,
            ) === "missing",
        ).length,
      );
    }
    return counts;
  }, [baseRiders, docsByRider]);
  const areaCounts = useMemo(
    () =>
      countBy(
        commonRiders.filter((r) => statusPass(r) && matchesExtraFilter(r.extra, extraFilter)),
        (r) => r.area?.trim() || "",
      ),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [commonRiders, extraFilter, statusFilter, missingDocTypeFilter, riderStatusCounts, docsByRider],
  );
  const extraFacetRows = useMemo(
    () => commonRiders.filter((r) => areaPass(r) && statusPass(r)),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [commonRiders, areaFilter, statusFilter, missingDocTypeFilter, riderStatusCounts, docsByRider],
  );
  const filteredRiders = useMemo(
    () =>
      sortRows(baseRiders.filter(statusPass), riderSort, (r, f) =>
        f === "name" ? r.rider_name : f === "iqama" ? r.iqama_number : r.id_number,
      ),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [baseRiders, riderSort, statusFilter, missingDocTypeFilter, riderStatusCounts, docsByRider],
  );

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
    note?: string | null,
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
          ...(note !== undefined ? { note } : {}),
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

  const handleUpdateNote = async (riderId: string, docType: string, note: string | null) => {
    setSavingRiderId(riderId);
    setSavingDocType(docType);
    try {
      await updateNoteFn({ data: { riderId, docType, note } });
      toast.success(t("documents.noteSaved"));
      queryClient.invalidateQueries({ queryKey: ["rider-documents"] });
      return true;
    } catch (err) {
      toast.error(errText(err, t("documents.noteSaveFailed")));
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
      // The personal photo is also the rider's profile photo — gone too.
      if (docType === "personal_photo")
        queryClient.invalidateQueries({ queryKey: ["company-riders"] });
      queryClient.invalidateQueries({ queryKey: ["rider-documents-expiring"] });
      queryClient.invalidateQueries({ queryKey: ["expiry-alerts-docs"] });
      queryClient.invalidateQueries({ queryKey: ["expiry-alerts-full-riders"] });
    } catch (err) {
      toast.error(errText(err, t("documents.toastDeleteFailed")));
    }
  };

  const { openViewer, viewer } = useDocumentViewer();
  const handleView = (riderId: string, docType: string) => {
    openViewer({
      load: () => downloadUrlFn({ data: { riderId, docType, preview: true } }),
    });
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
      {viewer}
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
              <div className="mb-3 flex flex-col gap-2 sm:flex-row sm:flex-wrap">
                <div className="relative flex-1 sm:min-w-64">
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
                        {t(f.key)} ({statusOptionCounts[f.value] ?? 0})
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
                      <SelectItem value="all">
                        {t("documents.missingAnyTypeOption")} ({statusOptionCounts.missing ?? 0})
                      </SelectItem>
                      {DOCUMENTS_PAGE_DOC_TYPES.map((dt) => (
                        <SelectItem key={dt} value={dt}>
                          {t(docTypeKey(dt))} ({missingTypeCounts.get(dt) ?? 0})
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
                    counts={areaCounts}
                    t={t}
                  />
                )}
                {!adminCheck.data?.isStaff && (
                  <UserFilterPicker
                    onPickAreas={(a) => setAreaFilter(a ? new Set(a) : new Set())}
                    onPickRiders={(ids) => setUserRiders(ids ? new Set(ids) : new Set())}
                    selectedAreas={areaFilter}
                    selectedRiders={userRiders}
                    t={t}
                  />
                )}
                <ExtraFilterPickers
                  options={extraFilterOptions}
                  state={extraFilter}
                  onChange={setExtraFilter}
                  countFor={(k, v) => extraFacetCount(extraFacetRows, extraFilter, k, v)}
                  t={t}
                />
                <SortPicker value={riderSort} onChange={setRiderSort} t={t} />
                <ClearFiltersButton show={filtersActive} onClear={clearFilters} />
              </div>
              <ResultCount
                shown={filteredRiders.length}
                total={ridersQuery.data.length}
                className="mb-2"
              />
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
                            <TableRow
                              key={r.id}
                              className="cursor-pointer"
                              onClick={() => setOpenRiderId(r.id)}
                            >
                              <TableCell>
                                <div className="flex items-center gap-2.5">
                                  {r.photo_url ? (
                                    <span onClick={(e) => e.stopPropagation()}>
                                      <RiderPhoto
                                        riderId={r.id}
                                        src={r.photo_url}
                                        alt={r.rider_name ?? ""}
                                        rotation={r.photo_rotation}
                                        canRotate={canRotatePhotos}
                                        className="h-9 w-9 shrink-0 rounded-full border border-border"
                                      />
                                    </span>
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
                                <Button
                                  size="sm"
                                  variant="outline"
                                  className="w-full"
                                  onClick={(e) => {
                                    e.stopPropagation();
                                    setOpenRiderId(r.id);
                                  }}
                                >
                                  <FileText className="ms-1.5 h-4 w-4" />
                                  {t("profile.openButton")}
                                </Button>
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
                        role="button"
                        tabIndex={0}
                        onClick={() => setOpenRiderId(r.id)}
                        onKeyDown={(e) => {
                          if (e.key === "Enter") setOpenRiderId(r.id);
                        }}
                        className="animate-in fade-in flex cursor-pointer flex-col items-center rounded-xl border bg-card p-5 text-center transition-shadow duration-300 fill-mode-[backwards] hover:border-primary/40 hover:shadow-md"
                        style={{ animationDelay: `${Math.min(i * 30, 300)}ms` }}
                      >
                        {r.photo_url ? (
                          <span onClick={(e) => e.stopPropagation()}>
                            <RiderPhoto
                              riderId={r.id}
                              src={r.photo_url}
                              alt={r.rider_name ?? ""}
                              rotation={r.photo_rotation}
                              canRotate={canRotatePhotos}
                              className="h-28 w-28 shrink-0 rounded-full border border-border"
                            />
                          </span>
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
                          <Button
                            size="sm"
                            variant="outline"
                            className="w-full"
                            onClick={(e) => {
                              e.stopPropagation();
                              setOpenRiderId(r.id);
                            }}
                          >
                            <FileText className="ms-1.5 h-4 w-4" />
                            {t("profile.openButton")}
                          </Button>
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
      {openRider && (
        <RiderProfileDialog
          key={openRider.id}
          rider={openRider}
          open
          onOpenChange={(v) => {
            if (v) return;
            setOpenRiderId(null);
            clearFocusRider();
          }}
          docs={docsByRider.get(openRider.id) ?? []}
          allCardDocs={allCardDocs}
          labelSuggestions={customLabelSuggestions}
          savingDocType={savingRiderId === openRider.id ? savingDocType : null}
          canWrite={canWrite}
          canRotatePhotos={canRotatePhotos}
          t={t}
          onUpload={(
            docType,
            file,
            expiryDate,
            cardNumber,
            label,
            plateNumber,
            needsExpiry,
            note,
          ) =>
            handleUpload(
              openRider.id,
              docType,
              file,
              expiryDate,
              cardNumber,
              label,
              plateNumber,
              needsExpiry,
              note,
            )
          }
          onUpdateNote={(docType, note) => handleUpdateNote(openRider.id, docType, note)}
          onUpdateExpiry={(docType, expiryDate, cardNumber, plateNumber) =>
            handleUpdateExpiry(openRider.id, docType, expiryDate, cardNumber, plateNumber)
          }
          onDelete={(docType) => handleDelete(openRider.id, docType)}
          onView={(docType) => handleView(openRider.id, docType)}
          onDownload={(docType) => handleDownload(openRider.id, docType)}
        />
      )}
    </div>
  );
}
