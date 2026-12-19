import { countBy } from "@/lib/rider-extra-filter";
import { createFileRoute } from "@tanstack/react-router";
import { useDocumentViewer } from "@/components/document-viewer";
import { RiderQuickViewDialog, prefetchRiderQuickView } from "@/components/rider-quick-view-dialog";
import { useServerFn } from "@tanstack/react-start";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useMemo, useRef, useState } from "react";
import { toast } from "sonner";
import {
  CreditCard,
  Download,
  Eye,
  FileSpreadsheet,
  Loader2,
  MoreVertical,
  Pencil,
  Plus,
  Search,
  Trash2,
  Upload,
  UserPlus,
  Users,
  X,
} from "lucide-react";
import { supabase } from "@/integrations/supabase/client";
import { shrinkImageForUpload } from "@/lib/shrink-image";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle, CardDescription } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Badge } from "@/components/ui/badge";
import { Checkbox } from "@/components/ui/checkbox";
import { StatusBadge } from "@/components/doc-status-badge";
import { DateInputDMY } from "@/components/date-input-dmy";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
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
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { AreaFilterPicker } from "@/components/area-filter-picker";
import { UserFilterPicker } from "@/components/user-filter-picker";
import { getRiderDocumentDownloadUrl } from "@/lib/documents.functions";
import {
  addRiderToOperatingCard,
  bulkAssignOperatingCards,
  createOperatingCardStock,
  deleteOperatingCardGroup,
  deleteOperatingCardStock,
  getOperatingCardStockFileUrl,
  listCustomOperatingCardLabels,
  listOperatingCardStock,
  removeRiderFromOperatingCard,
  updateOperatingCardGroup,
  updateOperatingCardStock,
  uploadOperatingCardForm,
  uploadOperatingCardFile,
} from "@/lib/operating-cards.functions";
import { checkIsAdmin } from "@/lib/reports.functions";
import {
  hasAllowedDocExtension,
  isValidExpiryDate,
  isValidOperatingCardNumber,
  looksLikeOperatingCardLabel,
  operatingCardLabelOrFilter,
  OPERATING_CARD_TYPES,
  computeDocStatus,
  type DocStatus,
  type DocType,
} from "@/lib/document-status";
import { errText } from "@/lib/error-text";
import { formatDate } from "@/lib/date-format";
import { useLanguage, type TranslationKey } from "@/lib/i18n";
import { fetchAllRows } from "@/lib/supabase-paginate";
import { ClearFiltersButton } from "@/components/clear-filters-button";
import { usePersistentState } from "@/lib/use-persistent-state";

const CARD_SEARCH_FIELDS = ["all", "name", "iqama", "id", "card", "plate"] as const;
type CardSearchField = (typeof CARD_SEARCH_FIELDS)[number];

export const Route = createFileRoute("/_authenticated/admin/operating-cards")({
  component: AdminOperatingCards,
});

interface RiderLite {
  id: string;
  rider_name: string | null;
  iqama_number: string | null;
  id_number: string | null;
  area: string | null;
}

interface CardDocRow {
  id: string;
  rider_id: string;
  doc_type: string;
  label: string | null;
  card_number: string | null;
  plate_number: string | null;
  expiry_date: string | null;
  storage_path: string | null;
  file_name: string | null;
}

// Either the one fixed "operating_card" (or the legacy "operating_card_extra")
// slot, or a custom "كرت تشغيل <name>" family — the same shape the server's
// mutation functions expect, see operating-cards.functions.ts.
type CardTarget =
  | { docType: "operating_card" | "operating_card_extra"; label: null }
  | { docType: null; label: string };

function groupTarget(group: CardGroup): CardTarget {
  return group.label
    ? { docType: null, label: group.label }
    : { docType: group.docType as "operating_card" | "operating_card_extra", label: null };
}

// Both operating-card slots enforce their own 3-rider cap independently (see
// assertOperatingCardAssignment in documents.functions.ts), so the same card
// number could legitimately carry a different set of riders in each slot —
// grouped by (doc_type, card_number) together rather than by number alone.
interface CardGroup {
  key: string;
  docType: string;
  // Set only for a custom "كرت تشغيل <name>" family — the grouping key for
  // these (see `groups` below) and null for the two fixed slots, where
  // docType alone already groups correctly.
  label: string | null;
  cardNumber: string;
  // Only set when every rider in the group shares the exact same file —
  // a group bulk-assigned a card number but never given a file (or one
  // uploaded per-rider before this feature existed) has no single group file.
  groupFile: { storagePath: string; fileName: string } | null;
  // One rider whose file can represent the whole group when opening/
  // downloading it — the group's own shared file when every rider matches,
  // otherwise whichever rider happens to have one (an older,
  // per-rider-uploaded card). Null when no one in the group has a file yet.
  fileRiderId: string | null;
  // The card's form is stored as vehicle_registration (the same physical
  // document — see the merge migration) and isn't keyed by card_number like
  // the card file is — it's just another rider_documents row, one per
  // rider on the group — so this is whichever member rider's form row
  // represents the group (every member is kept in sync with the same one,
  // see EditCardFormDialog/addRiderToOperatingCard), null if none has one.
  formFileRiderId: string | null;
  plateNumber: string | null;
  expiryDate: string | null;
  // "missing" here means no file yet, same as a status badge's "missing"
  // means no document at all — the fields (card number, area) can already
  // be assigned via a bulk sheet before the actual file exists.
  status: DocStatus;
  daysLeft: number | null;
  riders: {
    riderId: string;
    riderName: string;
    iqamaNumber: string | null;
    idNumber: string | null;
    idText: string;
    area: string | null;
    hasFile: boolean;
    // This rider's own doc_type for this row — identical across every
    // member for a fixed slot, but unique per rider for a custom family
    // (each custom document is its own "custom:<uuid>"), so a download/
    // view action always needs this, never the group's own `docType`.
    docType: string;
  }[];
}

// A card registered without any rider on it yet (operating_card_stock).
interface StockCard {
  id: string;
  card_number: string;
  // null = the main operating card, otherwise the extra card type's name.
  label: string | null;
  plate_number: string | null;
  expiry_date: string | null;
  storage_path: string | null;
  file_name: string | null;
}

// What the page shows as ONE row: everything sharing a card number — the
// same physical card can be on riders under different document types (the
// main card slot and an extra "كرت تشغيل ..." document), which used to show
// as separate rows — or an unassigned card with nobody on it yet.
interface CardRow {
  key: string;
  cardNumber: string;
  groups: CardGroup[];
  // The group new riders are added to / whose file represents the card: the
  // main card slot when there is one.
  primary: CardGroup | null;
  stock: StockCard | null;
  typeLabels: string[];
  plateNumber: string | null;
  expiryDate: string | null;
  status: DocStatus;
  daysLeft: number | null;
  hasFile: boolean;
  riders: (CardGroup["riders"][number] & { target: CardTarget })[];
}

// The doc_type to pass when opening/downloading `group.fileRiderId`'s file —
// that rider's own doc_type, not the group's (which, for a custom family, is
// just whichever member happened to create the group first and may not be
// the same rider).
function fileDocTypeFor(group: CardGroup): string {
  return group.riders.find((r) => r.riderId === group.fileRiderId)?.docType ?? group.docType;
}

// "unassigned" = registered cards nobody is on yet.
type StatusFilter = "all" | DocStatus | "unassigned";

const STATUS_FILTERS: { value: StatusFilter; key: TranslationKey }[] = [
  { value: "all", key: "documents.filterAll" },
  { value: "expired", key: "documents.statusExpired" },
  { value: "warning", key: "documents.statusWarning" },
  { value: "ok", key: "documents.statusOk" },
  { value: "missing", key: "documents.statusMissing" },
  { value: "unassigned", key: "operatingCards.unassignedBadge" },
];

function docTypeKey(dt: string): TranslationKey {
  return `documents.type.${dt}` as TranslationKey;
}

// Lets an admin add/replace the whole card's file, plate number, and expiry
// date in one action, instead of once per rider sharing the card — across
// every document type the card number is on, or on an unassigned card.
function EditCardGroupDialog({
  row,
  companyId,
  open,
  onOpenChange,
  t,
}: {
  row: CardRow;
  companyId: string;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  t: (key: TranslationKey) => string;
}) {
  const queryClient = useQueryClient();
  const updateMetaFn = useServerFn(updateOperatingCardGroup);
  const uploadFileFn = useServerFn(uploadOperatingCardFile);
  const updateStockFn = useServerFn(updateOperatingCardStock);
  const uploadFormFn = useServerFn(uploadOperatingCardForm);
  const [cardNumber, setCardNumber] = useState(row.cardNumber);
  const [plateNumber, setPlateNumber] = useState(row.plateNumber ?? "");
  const [expiryDate, setExpiryDate] = useState(row.expiryDate ?? "");
  const [file, setFile] = useState<File | null>(null);
  // The card's form (vehicle_registration), uploaded for every rider on the
  // card — optional, so the card alone, the form alone, or both can be saved.
  const [formFile, setFormFile] = useState<File | null>(null);
  const [saving, setSaving] = useState(false);
  const fileRef = useRef<HTMLInputElement>(null);
  const hasRiders = row.riders.length > 0;
  const hasForm = row.groups.some((g) => g.formFileRiderId);
  const currentFileName =
    row.stock?.file_name ?? row.groups.find((g) => g.groupFile)?.groupFile?.fileName ?? null;

  const invalidateAll = () => {
    queryClient.invalidateQueries({ queryKey: ["operating-card-stock"] });
    queryClient.invalidateQueries({ queryKey: ["operating-cards-docs"] });
    queryClient.invalidateQueries({ queryKey: ["rider-documents"] });
    queryClient.invalidateQueries({ queryKey: ["rider-documents-expiring"] });
    queryClient.invalidateQueries({ queryKey: ["expiry-alerts-docs"] });
    queryClient.invalidateQueries({ queryKey: ["expiry-alerts-full-riders"] });
  };

  // Puts a file in storage (a large photo is shrunk first) and returns
  // where it went and the name it was saved under.
  const putFile = async (f: File, prefix: string, forCardNumber: string) => {
    const ready = await shrinkImageForUpload(f);
    const extMatch = /\.[a-zA-Z0-9]+$/.exec(ready.name);
    const safeExt = extMatch ? extMatch[0].toLowerCase() : "";
    const safeCard = forCardNumber.replace(/[^0-9A-Za-z-]/g, "");
    const path = `${companyId}/cards/${prefix}-${safeCard}-${Date.now()}${safeExt}`;
    const { error: upErr } = await supabase.storage
      .from("rider-documents")
      .upload(path, ready, { upsert: true });
    if (upErr) throw new Error(upErr.message);
    return { path, name: ready.name };
  };

  // Links an uploaded form to every rider on the card.
  const linkForm = (stored: { path: string; name: string }) =>
    uploadFormFn({
      data: {
        riderIds: [...new Set(row.riders.map((r) => r.riderId))],
        storagePath: stored.path,
        fileName: stored.name,
      },
    });

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    // Only the form was picked and nothing about the card changed: save just
    // the form, without re-checking the card's own fields.
    const cardChanged =
      !!file ||
      cardNumber.trim() !== row.cardNumber ||
      plateNumber.trim() !== (row.plateNumber ?? "") ||
      expiryDate !== (row.expiryDate ?? "");
    if (formFile && !hasAllowedDocExtension(formFile.name)) {
      return toast.error(t("documents.toastInvalidExtension"));
    }
    if (!cardChanged && !formFile) {
      onOpenChange(false);
      return;
    }
    if (!cardChanged && formFile) {
      setSaving(true);
      try {
        await linkForm(await putFile(formFile, "form", row.cardNumber));
        toast.success(t("operatingCards.toastFormSaveSuccess"));
        invalidateAll();
        onOpenChange(false);
      } catch (err) {
        toast.error(errText(err, t("operatingCards.toastFormSaveFailed")));
      } finally {
        setSaving(false);
      }
      return;
    }
    if (!cardNumber.trim()) return toast.error(t("documents.toastCardNumberRequired"));
    if (!isValidOperatingCardNumber(cardNumber)) {
      return toast.error(t("documents.toastCardNumberInvalid"));
    }
    if (!plateNumber.trim()) return toast.error(t("documents.toastPlateNumberRequired"));
    if (file && !hasAllowedDocExtension(file.name)) {
      return toast.error(t("documents.toastInvalidExtension"));
    }
    // A card number can sit unfinished with no expiry (e.g. just assigned
    // via a bulk sheet), but actually uploading its file completes it —
    // from this point on it needs a real expiry date. An unassigned card
    // always has one.
    if ((file || row.groups.length === 0) && (!expiryDate || !isValidExpiryDate(expiryDate))) {
      return toast.error(t("documents.toastInvalidDate"));
    }
    setSaving(true);
    try {
      const savedCardNumber = cardNumber.trim();
      const renumber = savedCardNumber !== row.cardNumber;
      // Both files go up together.
      const [storedCard, storedForm] = await Promise.all([
        file ? putFile(file, row.primary?.docType ?? "stock", savedCardNumber) : null,
        formFile && hasRiders ? putFile(formFile, "form", savedCardNumber) : null,
      ]);

      if (row.groups.length === 0) {
        await updateStockFn({
          data: {
            cardNumber: row.cardNumber,
            newCardNumber: renumber ? savedCardNumber : null,
            plateNumber: plateNumber.trim(),
            expiryDate,
            storagePath: storedCard?.path ?? null,
            fileName: storedCard?.name ?? null,
          },
        });
      }
      // Card details: only when something the file upload below doesn't
      // already set has changed (the number, the plate, or the expiry with
      // no new file). One call for every type on this number, so a renumber
      // moves the main card and its extra documents together or not at all.
      const metaNeeded =
        renumber ||
        plateNumber.trim() !== (row.plateNumber ?? "") ||
        (!storedCard && expiryDate !== (row.expiryDate ?? ""));
      if (row.primary && metaNeeded) {
        await updateMetaFn({
          data: {
            target: groupTarget(row.primary),
            cardNumber: row.cardNumber,
            newCardNumber: renumber ? savedCardNumber : null,
            plateNumber: plateNumber.trim() || null,
            expiryDate: expiryDate || null,
            allTypes: true,
          },
        });
      }
      // The card file for every type on the number, and the form, together.
      // The rename above (if any) already moved every row to the new number,
      // so the file is matched by that new number.
      await Promise.all([
        ...(storedCard
          ? row.groups.map((group) =>
              uploadFileFn({
                data: {
                  target: groupTarget(group),
                  cardNumber: savedCardNumber,
                  storagePath: storedCard.path,
                  fileName: storedCard.name,
                  expiryDate,
                },
              }),
            )
          : []),
        storedForm ? linkForm(storedForm) : null,
      ]);
      toast.success(t("operatingCards.toastGroupSaveSuccess"));
      invalidateAll();
      onOpenChange(false);
    } catch (err) {
      toast.error(errText(err, t("operatingCards.toastGroupSaveFailed")));
    } finally {
      setSaving(false);
    }
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle dir="ltr">{row.cardNumber}</DialogTitle>
          <DialogDescription>{t("operatingCards.editGroupDesc")}</DialogDescription>
        </DialogHeader>
        <form onSubmit={submit} className="space-y-3">
          <div className="space-y-1.5">
            <Label className="text-xs">{t("documents.cardNumberLabel")}</Label>
            <Input
              value={cardNumber}
              onChange={(e) => setCardNumber(e.target.value)}
              dir="ltr"
              maxLength={11}
              placeholder={t("documents.cardNumberPlaceholder")}
            />
          </div>
          <div className="space-y-1.5">
            <Label className="text-xs">{t("documents.plateNumberLabel")}</Label>
            <Input
              value={plateNumber}
              onChange={(e) => setPlateNumber(e.target.value)}
              dir="ltr"
              maxLength={20}
            />
          </div>
          <div className="space-y-1.5">
            <Label className="text-xs">{t("documents.expiryDateLabel")}</Label>
            <DateInputDMY value={expiryDate} onChange={setExpiryDate} />
          </div>
          <div className="space-y-1.5">
            <Label className="text-xs">{t("documents.fileLabel")}</Label>
            <Input
              ref={fileRef}
              type="file"
              accept=".jpg,.jpeg,.png,.pdf,image/jpeg,image/png,application/pdf"
              onChange={(e) => setFile(e.target.files?.[0] ?? null)}
            />
            {currentFileName && !file && (
              <p className="truncate text-[11px] text-muted-foreground">
                {t("operatingCards.currentFileLabel")}: {currentFileName}
              </p>
            )}
          </div>
          {hasRiders && (
            <div className="space-y-1.5 border-t pt-3">
              <Label className="text-xs">{t("operatingCards.formFileLabel")}</Label>
              <Input
                type="file"
                accept=".jpg,.jpeg,.png,.pdf,image/jpeg,image/png,application/pdf"
                onChange={(e) => setFormFile(e.target.files?.[0] ?? null)}
              />
              <p className="text-[11px] text-muted-foreground">
                {hasForm ? t("operatingCards.formExistsHint") : t("operatingCards.formMissingHint")}
              </p>
            </div>
          )}
          <div className="flex items-center gap-2 pt-1">
            <Button type="submit" size="sm" disabled={saving}>
              {saving ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : t("admin.save")}
            </Button>
            <Button type="button" size="sm" variant="ghost" onClick={() => onOpenChange(false)}>
              {t("documents.cancelButton")}
            </Button>
          </div>
        </form>
      </DialogContent>
    </Dialog>
  );
}

// Adds an existing rider onto a card that still has room (<3 riders),
// restricted to the card's own area — a candidate already holding a card of
// this same type elsewhere is filtered out client-side too, even though the
// server rejects it either way, so the list only ever shows riders who can
// actually be added.
function AddRiderToCardDialog({
  group,
  excludeRiderIds,
  riders,
  cardDocs,
  open,
  onOpenChange,
  t,
}: {
  group: CardGroup;
  excludeRiderIds: string[];
  riders: RiderLite[];
  cardDocs: CardDocRow[];
  open: boolean;
  onOpenChange: (open: boolean) => void;
  t: (key: TranslationKey) => string;
}) {
  const queryClient = useQueryClient();
  const addRiderFn = useServerFn(addRiderToOperatingCard);
  const [search, setSearch] = useState("");
  const [addingId, setAddingId] = useState<string | null>(null);

  // A card with nobody on it yet takes its area from whoever is added first.
  const hasRiders = group.riders.length > 0;
  const groupArea = group.riders[0]?.area?.trim() || null;
  const candidates = useMemo(() => {
    const existingIds = new Set([...group.riders.map((r) => r.riderId), ...excludeRiderIds]);
    const alreadyAssigned = new Set(
      cardDocs
        .filter((d) =>
          group.label
            ? d.label === group.label && d.card_number
            : d.doc_type === group.docType && d.card_number,
        )
        .map((d) => d.rider_id),
    );
    const q = search.trim().toLowerCase();
    return riders.filter((r) => {
      if (existingIds.has(r.id)) return false;
      if (alreadyAssigned.has(r.id)) return false;
      if (hasRiders && (r.area?.trim() || null) !== groupArea) return false;
      if (!q) return true;
      return (
        (r.rider_name ?? "").toLowerCase().includes(q) ||
        (r.iqama_number ?? "").toLowerCase().includes(q) ||
        (r.id_number ?? "").toLowerCase().includes(q)
      );
    });
  }, [riders, cardDocs, group, groupArea, hasRiders, excludeRiderIds, search]);

  const handleAdd = async (riderId: string) => {
    setAddingId(riderId);
    try {
      await addRiderFn({
        data: {
          target: groupTarget(group),
          cardNumber: group.cardNumber,
          riderId,
        },
      });
      toast.success(t("operatingCards.toastAddRiderSuccess"));
      queryClient.invalidateQueries({ queryKey: ["operating-card-stock"] });
      queryClient.invalidateQueries({ queryKey: ["operating-cards-docs"] });
      queryClient.invalidateQueries({ queryKey: ["rider-documents"] });
      queryClient.invalidateQueries({ queryKey: ["rider-documents-expiring"] });
      queryClient.invalidateQueries({ queryKey: ["expiry-alerts-docs"] });
      queryClient.invalidateQueries({ queryKey: ["expiry-alerts-full-riders"] });
      onOpenChange(false);
      setSearch("");
    } catch (err) {
      toast.error(errText(err, t("operatingCards.toastAddRiderFailed")));
    } finally {
      setAddingId(null);
    }
  };

  return (
    <Dialog
      open={open}
      onOpenChange={(v) => {
        onOpenChange(v);
        if (!v) setSearch("");
      }}
    >
      <DialogContent>
        <DialogHeader>
          <DialogTitle dir="ltr">{group.cardNumber}</DialogTitle>
          <DialogDescription>{t("operatingCards.addRiderDialogDesc")}</DialogDescription>
        </DialogHeader>
        <div className="space-y-3">
          <div className="relative">
            <Search className="absolute start-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" />
            <Input
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder={t("operatingCards.addRiderSearchPlaceholder")}
              className="ps-9"
              autoFocus
            />
          </div>
          <div className="max-h-72 space-y-1 overflow-y-auto">
            {candidates.length === 0 && (
              <p className="py-6 text-center text-sm text-muted-foreground">
                {t("operatingCards.addRiderEmpty")}
              </p>
            )}
            {candidates.map((r) => (
              <div
                key={r.id}
                className="flex items-center justify-between gap-2 rounded-md border px-3 py-2"
              >
                <div className="min-w-0">
                  <p className="truncate text-sm font-medium">{r.rider_name || "—"}</p>
                  <p className="font-mono text-xs text-muted-foreground" dir="ltr">
                    {r.id_number || r.iqama_number || "—"}
                  </p>
                </div>
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  disabled={addingId === r.id}
                  onClick={() => handleAdd(r.id)}
                >
                  {addingId === r.id ? (
                    <Loader2 className="h-3.5 w-3.5 animate-spin" />
                  ) : (
                    t("operatingCards.addRiderAction")
                  )}
                </Button>
              </div>
            ))}
          </div>
        </div>
      </DialogContent>
    </Dialog>
  );
}

// Registers a card on its own — its type, number, plate, expiry and file —
// without putting anyone on it yet. A number that's already registered is
// refused up front, naming who has it. Once saved, the caller can go
// straight on to adding riders to it.
function AddStockCardDialog({
  companyId,
  customLabels,
  holdersByNumber,
  open,
  onOpenChange,
  onCreated,
  t,
}: {
  companyId: string;
  // Extra card types defined in the documents ("كرت تشغيل ...").
  customLabels: string[];
  // Card number -> names of the riders already on it ([] for a registered
  // card with nobody on it yet).
  holdersByNumber: Map<string, string[]>;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onCreated: (cardNumber: string) => void;
  t: (key: TranslationKey) => string;
}) {
  const queryClient = useQueryClient();
  const createStockFn = useServerFn(createOperatingCardStock);
  const MAIN = "__main__";
  const [cardType, setCardType] = useState(MAIN);
  const [cardNumber, setCardNumber] = useState("");
  const [plateNumber, setPlateNumber] = useState("");
  const [expiryDate, setExpiryDate] = useState("");
  const [file, setFile] = useState<File | null>(null);
  const [saving, setSaving] = useState(false);

  const reset = () => {
    setCardType(MAIN);
    setCardNumber("");
    setPlateNumber("");
    setExpiryDate("");
    setFile(null);
  };

  const trimmedNumber = cardNumber.trim();
  const holders = isValidOperatingCardNumber(trimmedNumber)
    ? (holdersByNumber.get(trimmedNumber) ?? null)
    : null;

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!trimmedNumber) return toast.error(t("documents.toastCardNumberRequired"));
    if (!isValidOperatingCardNumber(trimmedNumber)) {
      return toast.error(t("documents.toastCardNumberInvalid"));
    }
    if (holders) return toast.error(t("operatingCards.cardExistsError"));
    if (!plateNumber.trim()) return toast.error(t("documents.toastPlateNumberRequired"));
    if (!expiryDate || !isValidExpiryDate(expiryDate)) {
      return toast.error(t("documents.toastInvalidDate"));
    }
    if (!file) return toast.error(t("documents.toastFileRequired"));
    if (!hasAllowedDocExtension(file.name)) {
      return toast.error(t("documents.toastInvalidExtension"));
    }
    setSaving(true);
    try {
      const extMatch = /\.[a-zA-Z0-9]+$/.exec(file.name);
      const safeExt = extMatch ? extMatch[0].toLowerCase() : "";
      const safeCard = trimmedNumber.replace(/[^0-9A-Za-z-]/g, "");
      const path = `${companyId}/cards/stock-${safeCard}-${Date.now()}${safeExt}`;
      const { error: upErr } = await supabase.storage
        .from("rider-documents")
        .upload(path, file, { upsert: true });
      if (upErr) throw new Error(upErr.message);
      try {
        await createStockFn({
          data: {
            cardNumber: trimmedNumber,
            label: cardType === MAIN ? null : cardType,
            plateNumber: plateNumber.trim(),
            expiryDate,
            storagePath: path,
            fileName: file.name,
          },
        });
      } catch (err) {
        // Don't leave the just-uploaded file behind when the card was refused.
        await supabase.storage.from("rider-documents").remove([path]);
        throw err;
      }
      toast.success(t("operatingCards.toastAddCardSuccess"));
      // Wait for the list to include the new card before handing it on, so
      // the "add riders" step can find it.
      await queryClient.invalidateQueries({ queryKey: ["operating-card-stock"] });
      const created = trimmedNumber;
      reset();
      onOpenChange(false);
      onCreated(created);
    } catch (err) {
      toast.error(errText(err, t("operatingCards.toastAddCardFailed")));
    } finally {
      setSaving(false);
    }
  };

  return (
    <Dialog
      open={open}
      onOpenChange={(v) => {
        onOpenChange(v);
        if (!v) reset();
      }}
    >
      <DialogContent>
        <DialogHeader>
          <DialogTitle>{t("operatingCards.addCardTitle")}</DialogTitle>
          <DialogDescription>{t("operatingCards.addCardDesc")}</DialogDescription>
        </DialogHeader>
        <form onSubmit={submit} className="space-y-3">
          <div className="space-y-1.5">
            <Label className="text-xs">{t("operatingCards.cardTypeLabel")}</Label>
            <Select value={cardType} onValueChange={setCardType}>
              <SelectTrigger>
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value={MAIN}>
                  {t("documents.type.operating_card" as TranslationKey)}
                </SelectItem>
                {customLabels.map((label) => (
                  <SelectItem key={label} value={label}>
                    {label}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
          <div className="space-y-1.5">
            <Label className="text-xs">{t("documents.cardNumberLabel")}</Label>
            <Input
              value={cardNumber}
              onChange={(e) => setCardNumber(e.target.value)}
              dir="ltr"
              maxLength={11}
              placeholder={t("documents.cardNumberPlaceholder")}
              aria-invalid={!!holders}
            />
            {holders && (
              <p className="text-xs font-medium text-destructive">
                {holders.length > 0
                  ? `${t("operatingCards.cardExistsWith")}: ${holders.join("، ")}`
                  : t("operatingCards.cardExistsUnassigned")}
              </p>
            )}
          </div>
          <div className="space-y-1.5">
            <Label className="text-xs">{t("documents.plateNumberLabel")}</Label>
            <Input
              value={plateNumber}
              onChange={(e) => setPlateNumber(e.target.value)}
              dir="ltr"
              maxLength={20}
            />
          </div>
          <div className="space-y-1.5">
            <Label className="text-xs">{t("documents.expiryDateLabel")}</Label>
            <DateInputDMY value={expiryDate} onChange={setExpiryDate} />
          </div>
          <div className="space-y-1.5">
            <Label className="text-xs">{t("documents.fileLabel")}</Label>
            <Input
              type="file"
              accept=".jpg,.jpeg,.png,.pdf,image/jpeg,image/png,application/pdf"
              onChange={(e) => setFile(e.target.files?.[0] ?? null)}
            />
          </div>
          <div className="flex items-center gap-2 pt-1">
            <Button type="submit" size="sm" disabled={saving || !!holders}>
              {saving ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : t("admin.save")}
            </Button>
            <Button type="button" size="sm" variant="ghost" onClick={() => onOpenChange(false)}>
              {t("documents.cancelButton")}
            </Button>
          </div>
        </form>
      </DialogContent>
    </Dialog>
  );
}

interface BulkRowError {
  text: string;
}

type BulkCardChoice = { kind: "fixed" } | { kind: "custom"; label: string };

// Upload a sheet of card_number + rider Iqama (+ optional plate/expiry) and
// assign them all at once — same validation rules as a single manual
// assignment (3 riders max per card, all in the same area), checked across
// the whole sheet before anything is saved.
function BulkUploadDialog({
  open,
  onOpenChange,
  customLabels,
  t,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  customLabels: string[];
  t: (key: TranslationKey) => string;
}) {
  const queryClient = useQueryClient();
  const bulkFn = useServerFn(bulkAssignOperatingCards);
  const [file, setFile] = useState<File | null>(null);
  const [choice, setChoice] = useState<BulkCardChoice>({ kind: "fixed" });
  const [uploading, setUploading] = useState(false);
  const [errors, setErrors] = useState<BulkRowError[] | null>(null);
  const fileRef = useRef<HTMLInputElement>(null);

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!file) return toast.error(t("admin.toastSelectFile"));
    setUploading(true);
    setErrors(null);
    try {
      const { parseOperatingCardsExcel } = await import("@/lib/excel");
      const parsed = await parseOperatingCardsExcel(file);
      if (!parsed.iqamaColumn) throw new Error(t("operatingCards.toastNoIqamaColumn"));
      if (!parsed.cardNumberColumn) throw new Error(t("operatingCards.toastNoCardColumn"));
      if (!parsed.plateNumberColumn) throw new Error(t("operatingCards.toastNoPlateColumn"));
      if (parsed.rows.length === 0) throw new Error(t("admin.toastEmptyFile"));

      const res = await bulkFn({
        data: {
          target:
            choice.kind === "fixed"
              ? { docType: "operating_card" as const, label: null }
              : { docType: null, label: choice.label },
          headers: parsed.headers,
          iqamaColumn: parsed.iqamaColumn,
          cardNumberColumn: parsed.cardNumberColumn,
          plateNumberColumn: parsed.plateNumberColumn,
          expiryDateColumn: parsed.expiryDateColumn,
          rows: parsed.rows,
        },
      });
      toast.success(t("operatingCards.toastBulkSuccess").replace("{count}", String(res.count)));
      setFile(null);
      if (fileRef.current) fileRef.current.value = "";
      queryClient.invalidateQueries({ queryKey: ["operating-cards-docs"] });
      queryClient.invalidateQueries({ queryKey: ["rider-documents"] });
      queryClient.invalidateQueries({ queryKey: ["rider-documents-expiring"] });
      queryClient.invalidateQueries({ queryKey: ["expiry-alerts-docs"] });
      queryClient.invalidateQueries({ queryKey: ["expiry-alerts-full-riders"] });
      onOpenChange(false);
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      setErrors(message.split("\n").map((text) => ({ text })));
    } finally {
      setUploading(false);
    }
  };

  return (
    <Dialog
      open={open}
      onOpenChange={(v) => {
        onOpenChange(v);
        if (!v) {
          setErrors(null);
          setFile(null);
        }
      }}
    >
      <DialogContent className="max-h-[90vh] overflow-y-auto">
        <DialogHeader>
          <DialogTitle>{t("operatingCards.bulkUploadTitle")}</DialogTitle>
          <DialogDescription>{t("operatingCards.bulkUploadDesc")}</DialogDescription>
        </DialogHeader>
        <form onSubmit={submit} className="space-y-3">
          <div className="space-y-1.5">
            <Label className="text-xs">{t("operatingCards.bulkTargetLabel")}</Label>
            <div className="flex flex-wrap gap-2">
              <Button
                type="button"
                size="sm"
                variant={choice.kind === "fixed" ? "default" : "outline"}
                onClick={() => setChoice({ kind: "fixed" })}
              >
                {t("documents.type.operating_card")}
              </Button>
              {customLabels.map((label) => (
                <Button
                  key={label}
                  type="button"
                  size="sm"
                  variant={
                    choice.kind === "custom" && choice.label === label ? "default" : "outline"
                  }
                  onClick={() => setChoice({ kind: "custom", label })}
                >
                  {label}
                </Button>
              ))}
            </div>
          </div>
          <div className="space-y-1.5">
            <Label className="text-xs">{t("operatingCards.bulkFileLabel")}</Label>
            <Input
              ref={fileRef}
              type="file"
              accept=".xlsx,.xls,.csv"
              onChange={(e) => setFile(e.target.files?.[0] ?? null)}
            />
          </div>
          {errors && errors.length > 0 && (
            <div className="max-h-56 overflow-y-auto rounded-md border border-destructive/30 bg-destructive/5 p-2.5">
              {errors.map((er, i) => (
                <p key={i} className="text-xs text-destructive">
                  {er.text}
                </p>
              ))}
            </div>
          )}
          <div className="flex items-center gap-2 pt-1">
            <Button type="submit" size="sm" disabled={uploading || !file}>
              {uploading ? (
                <Loader2 className="h-3.5 w-3.5 animate-spin" />
              ) : (
                t("operatingCards.bulkUploadButton")
              )}
            </Button>
            <Button type="button" size="sm" variant="ghost" onClick={() => onOpenChange(false)}>
              {t("documents.cancelButton")}
            </Button>
          </div>
        </form>
      </DialogContent>
    </Dialog>
  );
}

function AdminOperatingCards() {
  const { t } = useLanguage();
  const queryClient = useQueryClient();
  const [quickViewRider, setQuickViewRider] = useState<{
    riderId: string;
    riderName: string;
    iqamaNumber: string | null;
    idNumber: string | null;
    area: string | null;
  } | null>(null);
  const isAdminFn = useServerFn(checkIsAdmin);
  const downloadUrlFn = useServerFn(getRiderDocumentDownloadUrl);
  const deleteGroupFn = useServerFn(deleteOperatingCardGroup);
  const removeRiderFn = useServerFn(removeRiderFromOperatingCard);
  const customLabelsFn = useServerFn(listCustomOperatingCardLabels);
  const listStockFn = useServerFn(listOperatingCardStock);
  const deleteStockFn = useServerFn(deleteOperatingCardStock);
  const stockUrlFn = useServerFn(getOperatingCardStockFileUrl);
  const [addCardOpen, setAddCardOpen] = useState(false);
  const [search, setSearch] = usePersistentState("cards.search", "");
  const [searchField, setSearchField] = usePersistentState<CardSearchField>(
    "cards.searchField",
    "all",
  );
  const [bulkOpen, setBulkOpen] = useState(false);
  const [editingGroupKey, setEditingGroupKey] = useState<string | null>(null);
  const [deletingGroupKey, setDeletingGroupKey] = useState<string | null>(null);
  const [addingToGroupKey, setAddingToGroupKey] = useState<string | null>(null);
  const [removingRider, setRemovingRider] = useState<{
    target: CardTarget;
    cardNumber: string;
    riderId: string;
    riderName: string;
  } | null>(null);

  const adminCheck = useQuery({
    queryKey: ["is-admin"],
    queryFn: () => isAdminFn(),
  });
  const canWrite = adminCheck.data ? adminCheck.data.documentsAccess === "full" : true;
  const isStaff = !!adminCheck.data?.isStaff;
  const companyId = adminCheck.data?.companyId ?? null;
  const canUploadSheet = canWrite && (adminCheck.data?.operatingCardsUploadAccess ?? true);
  const canExport = adminCheck.data ? adminCheck.data.operatingCardsExportAccess : true;
  const canDeleteCard = canWrite && (adminCheck.data?.operatingCardsDeleteAccess ?? true);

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

  const ridersQuery = useQuery({
    queryKey: ["operating-cards-riders"],
    queryFn: () =>
      // A flat .limit() here silently dropped every rider past PostgREST's
      // default row cap once the roster grew past it — see the same fix on
      // the Riders/Documents pages.
      fetchAllRows<RiderLite>(({ from, to }) =>
        supabase
          .from("riders")
          .select("id, rider_name, iqama_number, id_number, area")
          .is("deleted_at", null)
          .order("id", { ascending: true })
          .range(from, to),
      ),
  });

  const CARD_DOC_COLUMNS =
    "id, rider_id, doc_type, label, card_number, plate_number, expiry_date, storage_path, file_name";

  const cardDocsQuery = useQuery({
    queryKey: ["operating-cards-docs"],
    queryFn: async () => {
      // Same silent-truncation risk as above — a company with enough
      // operating-card/form documents could cross the cap and have whole
      // card groups just missing from this page. Fetched as two passes —
      // the two fixed slots (+ the card's form), and any custom "كرت
      // تشغيل..." family — since a custom doc_type is a one-off per rider
      // and so can't be matched with a plain .in() the way the fixed ones
      // are; it's only found by its admin-typed label.
      const fixed = await fetchAllRows<CardDocRow>(({ from, to }) =>
        supabase
          .from("rider_documents")
          .select(CARD_DOC_COLUMNS)
          .in("doc_type", [...OPERATING_CARD_TYPES, "vehicle_registration"])
          .order("id", { ascending: true })
          .range(from, to),
      );
      const custom = await fetchAllRows<CardDocRow>(({ from, to }) =>
        supabase
          .from("rider_documents")
          .select(CARD_DOC_COLUMNS)
          .or(operatingCardLabelOrFilter())
          .order("id", { ascending: true })
          .range(from, to),
      );
      return [...fixed, ...custom];
    },
  });

  const customLabelsQuery = useQuery({
    queryKey: ["operating-card-custom-labels"],
    queryFn: () => customLabelsFn(),
  });

  const stockQuery = useQuery({
    queryKey: ["operating-card-stock"],
    queryFn: () => listStockFn() as Promise<StockCard[]>,
  });

  const isLoading = ridersQuery.isLoading || cardDocsQuery.isLoading;

  const areas = useMemo(
    () =>
      [
        ...new Set(
          (ridersQuery.data ?? []).map((r) => r.area?.trim()).filter((a): a is string => !!a),
        ),
      ].sort((a, b) => a.localeCompare(b, "ar")),
    [ridersQuery.data],
  );
  const [areaFilter, setAreaFilter] = usePersistentState<Set<string>>("cards.areas", new Set());
  // The riders a picked staff member is limited to (empty = no limit).
  const [userRiders, setUserRiders] = usePersistentState<Set<string>>(
    "cards.userRiders",
    new Set(),
  );

  const groups = useMemo(() => {
    const riderById = new Map((ridersQuery.data ?? []).map((r) => [r.id, r]));
    const byKey = new Map<string, CardGroup>();
    for (const d of cardDocsQuery.data ?? []) {
      const cardNumber = d.card_number?.trim();
      if (!cardNumber) continue;
      // A custom family's doc_type is a one-off per rider, so its riders can
      // only be grouped by the shared label they all typed — a fixed slot's
      // doc_type is the same for everyone on it, so that alone groups fine.
      const isCustom = looksLikeOperatingCardLabel(d.label);
      const label = isCustom ? d.label!.trim() : null;
      const key = isCustom ? `label:${label}:${cardNumber}` : `${d.doc_type}:${cardNumber}`;
      const rider = riderById.get(d.rider_id);
      const group = byKey.get(key) ?? {
        key,
        docType: d.doc_type,
        label,
        cardNumber,
        groupFile: null,
        fileRiderId: null,
        formFileRiderId: null,
        plateNumber: null,
        expiryDate: null,
        status: "missing" as DocStatus,
        daysLeft: null,
        riders: [],
      };
      group.plateNumber ??= d.plate_number;
      group.expiryDate ??= d.expiry_date;
      group.riders.push({
        riderId: d.rider_id,
        riderName: rider?.rider_name || "—",
        iqamaNumber: rider?.iqama_number ?? null,
        idNumber: rider?.id_number ?? null,
        idText: rider?.id_number || rider?.iqama_number || "—",
        area: rider?.area ?? null,
        hasFile: !!d.storage_path,
        docType: d.doc_type,
      });
      byKey.set(key, group);
    }
    const formRiderIds = new Set(
      (cardDocsQuery.data ?? [])
        .filter((d) => d.doc_type === "vehicle_registration" && d.storage_path)
        .map((d) => d.rider_id),
    );
    for (const group of byKey.values()) {
      // A group's file is only shown as "the" file once every rider in it
      // points at the exact same storage object — otherwise there's no
      // single file to represent at the group level (groupFile stays null).
      const docsForGroup = (cardDocsQuery.data ?? []).filter((d) =>
        group.label
          ? d.label?.trim() === group.label && d.card_number?.trim() === group.cardNumber
          : d.doc_type === group.docType && d.card_number?.trim() === group.cardNumber,
      );
      const paths = new Set(docsForGroup.map((d) => d.storage_path));
      if (paths.size === 1) {
        const only = docsForGroup[0];
        if (only.storage_path && only.file_name) {
          group.groupFile = { storagePath: only.storage_path, fileName: only.file_name };
        }
      }
      // A representative rider to open the card's file through, even when
      // the group doesn't have one single shared file (an older,
      // per-rider-uploaded card).
      group.fileRiderId = group.groupFile
        ? group.riders[0].riderId
        : (group.riders.find((r) => r.hasFile)?.riderId ?? null);
      group.formFileRiderId =
        group.riders.find((r) => formRiderIds.has(r.riderId))?.riderId ?? null;
      const computed = group.fileRiderId ? computeDocStatus(group.expiryDate) : null;
      group.status = computed?.status ?? "missing";
      group.daysLeft = computed?.daysLeft ?? null;
    }
    return [...byKey.values()].sort((a, b) => a.cardNumber.localeCompare(b.cardNumber));
  }, [cardDocsQuery.data, ridersQuery.data]);

  // One row per card NUMBER: every document type the number is on (the main
  // card slot, an extra "كرت تشغيل ..." document) is merged into a single
  // row, plus unassigned cards that nobody is on yet.
  const rows = useMemo(() => {
    const typeLabel = (g: CardGroup) => g.label ?? t(docTypeKey(g.docType as DocType));
    const byNumber = new Map<string, CardGroup[]>();
    for (const g of groups) {
      const list = byNumber.get(g.cardNumber) ?? [];
      list.push(g);
      byNumber.set(g.cardNumber, list);
    }
    const stockByNumber = new Map((stockQuery.data ?? []).map((s) => [s.card_number.trim(), s]));
    const numbers = new Set([...byNumber.keys(), ...stockByNumber.keys()]);
    const result: CardRow[] = [];
    for (const cardNumber of numbers) {
      const cardGroups = byNumber.get(cardNumber) ?? [];
      // A card that has riders never shows its (stale) unassigned entry.
      const stock = cardGroups.length === 0 ? (stockByNumber.get(cardNumber) ?? null) : null;
      const primary =
        cardGroups.find((g) => g.docType === "operating_card") ??
        cardGroups.find((g) => g.fileRiderId) ??
        cardGroups[0] ??
        null;
      const withFile = cardGroups.find((g) => g.fileRiderId) ?? null;
      const expiryDate = primary?.expiryDate ?? withFile?.expiryDate ?? stock?.expiry_date ?? null;
      const hasFile = !!withFile || !!stock?.storage_path;
      const computed = hasFile ? computeDocStatus(expiryDate) : null;
      result.push({
        key: `card:${cardNumber}`,
        cardNumber,
        groups: cardGroups,
        primary,
        stock,
        typeLabels: cardGroups.length
          ? [...new Set(cardGroups.map(typeLabel))]
          : [stock?.label ?? t("documents.type.operating_card" as TranslationKey)],
        plateNumber:
          primary?.plateNumber ??
          cardGroups.find((g) => g.plateNumber)?.plateNumber ??
          stock?.plate_number ??
          null,
        expiryDate,
        status: computed?.status ?? "missing",
        daysLeft: computed?.daysLeft ?? null,
        hasFile,
        riders: cardGroups.flatMap((g) => g.riders.map((r) => ({ ...r, target: groupTarget(g) }))),
      });
    }
    return result.sort((a, b) => a.cardNumber.localeCompare(b.cardNumber));
  }, [groups, stockQuery.data, t]);

  // Who already has each registered card number — the add-card dialog
  // refuses a duplicate and names them.
  const holdersByNumber = useMemo(
    () => new Map(rows.map((r) => [r.cardNumber, [...new Set(r.riders.map((x) => x.riderName))]])),
    [rows],
  );

  const [statusFilter, setStatusFilter] = usePersistentState<StatusFilter>("cards.status", "all");

  // Card type filter: "all", a fixed slot's doc_type ("operating_card"), or
  // an extra type's name ("كرت تشغيل ...").
  const [typeFilter, setTypeFilter] = usePersistentState<string>("cards.type", "all");
  const filtersActive =
    search.trim() !== "" ||
    searchField !== "all" ||
    areaFilter.size > 0 ||
    userRiders.size > 0 ||
    statusFilter !== "all" ||
    typeFilter !== "all";
  const clearFilters = () => {
    setSearch("");
    setSearchField("all");
    setAreaFilter(new Set());
    setUserRiders(new Set());
    setStatusFilter("all");
    setTypeFilter("all");
  };
  const groupTypeKey = (g: CardGroup) => g.label ?? g.docType;
  const stockTypeKey = (stock: StockCard) => stock.label ?? "operating_card";
  const typeOptions = useMemo(() => {
    const map = new Map<string, string>();
    for (const r of rows) {
      for (const g of r.groups) {
        map.set(groupTypeKey(g), g.label ?? t(docTypeKey(g.docType as DocType)));
      }
      if (r.stock) {
        map.set(
          stockTypeKey(r.stock),
          r.stock.label ?? t("documents.type.operating_card" as TranslationKey),
        );
      }
    }
    return [...map.entries()].sort((a, b) =>
      a[0] === "operating_card"
        ? -1
        : b[0] === "operating_card"
          ? 1
          : a[1].localeCompare(b[1], "ar"),
    );
  }, [rows, t]);
  const rowHasType = (r: CardRow, type: string) =>
    r.groups.some((g) => groupTypeKey(g) === type) || (!!r.stock && stockTypeKey(r.stock) === type);

  // Each filter on its own, so every picker counts how many cards each of
  // its options would leave given all the OTHER filters already picked.
  const searchQ = search.trim().toLowerCase();
  const searchPass = (g: CardRow) => {
    if (!searchQ) return true;
    // The search-type picker narrows which field the typed text is
    // matched against, so a bare number isn't ambiguous (is it a card,
    // a plate, an Iqama?). "all" keeps the old match-anything behaviour.
    const has = (v: string | null | undefined) => (v ?? "").toLowerCase().includes(searchQ);
    const f = searchField;
    return (
      ((f === "all" || f === "card") && has(g.cardNumber)) ||
      ((f === "all" || f === "plate") && has(g.plateNumber)) ||
      g.riders.some(
        (r) =>
          ((f === "all" || f === "name") && has(r.riderName)) ||
          ((f === "all" || f === "iqama") && has(r.iqamaNumber)) ||
          ((f === "all" || f === "id") && has(r.idNumber)),
      )
    );
  };
  const userPass = (g: CardRow) =>
    userRiders.size === 0 || g.riders.some((r) => userRiders.has(r.riderId));
  const areaPass = (g: CardRow) =>
    areaFilter.size === 0 || g.riders.some((r) => areaFilter.has(r.area?.trim() || ""));
  const statusOk = (g: CardRow, st: StatusFilter) =>
    st === "all" || (st === "unassigned" ? g.riders.length === 0 : g.status === st);
  const statusPass = (g: CardRow) => statusOk(g, statusFilter);
  const typePass = (g: CardRow) => typeFilter === "all" || rowHasType(g, typeFilter);
  const commonRows = useMemo(
    () => rows.filter((g) => searchPass(g) && userPass(g)),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [rows, searchQ, searchField, userRiders],
  );
  const statusCounts = useMemo(() => {
    const base = commonRows.filter((g) => areaPass(g) && typePass(g));
    const out = new Map<string, number>();
    for (const f of STATUS_FILTERS)
      out.set(f.value, base.filter((g) => statusOk(g, f.value)).length);
    return out;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [commonRows, areaFilter, typeFilter]);
  const typeCounts = useMemo(() => {
    const base = commonRows.filter((g) => areaPass(g) && statusPass(g));
    const out = new Map<string, number>([["all", base.length]]);
    for (const [key] of typeOptions) out.set(key, base.filter((g) => rowHasType(g, key)).length);
    return out;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [commonRows, areaFilter, statusFilter, typeOptions]);
  const areaCounts = useMemo(
    () =>
      countBy(
        commonRows.filter((g) => statusPass(g) && typePass(g)),
        (g) => g.riders.map((r) => r.area?.trim() || ""),
      ),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [commonRows, statusFilter, typeFilter],
  );
  const filteredRows = useMemo(
    () => commonRows.filter((g) => areaPass(g) && statusPass(g) && typePass(g)),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [commonRows, areaFilter, statusFilter, typeFilter],
  );

  // Ticked cards (by row key). Only the ones still shown count — changing a
  // filter never acts on cards you can't see.
  const [selectedKeys, setSelectedKeys] = useState<Set<string>>(new Set());
  const selectedRows = filteredRows.filter((g) => selectedKeys.has(g.key));
  const allShownSelected = filteredRows.length > 0 && selectedRows.length === filteredRows.length;
  const toggleSelected = (key: string, on: boolean) =>
    setSelectedKeys((prev) => {
      const next = new Set(prev);
      if (on) next.add(key);
      else next.delete(key);
      return next;
    });
  const toggleAllShown = (on: boolean) =>
    setSelectedKeys(on ? new Set(filteredRows.map((g) => g.key)) : new Set());
  const [bulkDeleteOpen, setBulkDeleteOpen] = useState(false);
  const [bulkDeleting, setBulkDeleting] = useState(false);

  // One row per rider (not per card) — reads like the bulk-upload sheet,
  // so it can also serve as a starting point for a re-upload. An unassigned
  // card is one line with the rider columns left empty. xlsx is loaded on
  // demand, same reasoning as the rider roster's own export.
  // With a card type picked, only that type's riders (and unassigned cards of
  // that type) are exported.
  const exportCards = async (cards: CardRow[]) => {
    const XLSX = await import("xlsx");
    const lines = cards.flatMap((g) => {
      const base = {
        [t("operatingCards.tableCardNumber")]: g.cardNumber,
        [t("documents.plateNumberLabel")]: g.plateNumber ?? "",
        [t("documents.expiryDateLabel")]: g.expiryDate ?? "",
      };
      if (g.riders.length === 0) {
        if (typeFilter !== "all" && !(g.stock && stockTypeKey(g.stock) === typeFilter)) return [];
        return [
          {
            ...base,
            [t("operatingCards.tableType")]: t("operatingCards.unassignedBadge"),
            [t("admin.riderNameLabel")]: "",
            [t("admin.tableIqama")]: "",
            [t("admin.tableIdNumber")]: "",
            [t("admin.riderAreaLabel")]: "",
          },
        ];
      }
      return g.riders.flatMap((r): Record<string, string>[] => {
        const group = g.groups.find(
          (x) =>
            x.label === r.target.label && (r.target.label ? true : x.docType === r.target.docType),
        );
        if (typeFilter !== "all" && (!group || groupTypeKey(group) !== typeFilter)) return [];
        return [
          {
            ...base,
            [t("operatingCards.tableType")]:
              group?.label ?? t(docTypeKey((group?.docType ?? "operating_card") as DocType)),
            [t("admin.riderNameLabel")]: r.riderName,
            [t("admin.tableIqama")]: r.iqamaNumber ?? "",
            [t("admin.tableIdNumber")]: r.idNumber ?? "",
            [t("admin.riderAreaLabel")]: r.area ?? "",
          },
        ];
      });
    });
    const sheet = XLSX.utils.json_to_sheet(lines);
    const workbook = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(workbook, sheet, "Operating Cards");
    const buffer = XLSX.write(workbook, { bookType: "xlsx", type: "array" });
    const blob = new Blob([buffer], {
      type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
    });
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.href = url;
    link.download = `operating-cards-${new Date().toISOString().slice(0, 10)}.xlsx`;
    document.body.appendChild(link);
    link.click();
    link.remove();
    URL.revokeObjectURL(url);
  };
  const handleExportExcel = () => exportCards(filteredRows);

  // Deletes every ticked card (all its types, or the unassigned card),
  // carrying on past a failure and reporting how many went through.
  const handleBulkDelete = async () => {
    setBulkDeleting(true);
    let done = 0;
    const failed: string[] = [];
    for (const row of selectedRows) {
      try {
        for (const group of row.groups) {
          await deleteGroupFn({
            data: { target: groupTarget(group), cardNumber: group.cardNumber },
          });
        }
        if (row.stock) await deleteStockFn({ data: { cardNumber: row.cardNumber } });
        done++;
      } catch {
        failed.push(row.cardNumber);
      }
    }
    setBulkDeleting(false);
    setBulkDeleteOpen(false);
    setSelectedKeys(new Set());
    invalidateCards();
    if (failed.length === 0) {
      toast.success(`${t("operatingCards.bulkDeleteSuccess")} (${done})`);
    } else {
      toast.error(`${t("operatingCards.bulkDeletePartial")}: ${failed.join("، ")}`, {
        duration: 15000,
      });
    }
  };

  const editingRow = rows.find((g) => g.key === editingGroupKey) ?? null;
  const deletingRow = rows.find((g) => g.key === deletingGroupKey) ?? null;
  // "<row key>::<group key>" — which card, and which of its types (empty for
  // an unassigned card, which gets the main card type).
  const addingSep = addingToGroupKey?.indexOf("::") ?? -1;
  const addingToRow =
    addingSep >= 0
      ? (rows.find((g) => g.key === addingToGroupKey!.slice(0, addingSep)) ?? null)
      : null;
  const addingGroupKey = addingSep >= 0 ? addingToGroupKey!.slice(addingSep + 2) : "";

  const invalidateCards = () => {
    queryClient.invalidateQueries({ queryKey: ["operating-card-stock"] });
    queryClient.invalidateQueries({ queryKey: ["operating-cards-docs"] });
    queryClient.invalidateQueries({ queryKey: ["rider-documents"] });
    queryClient.invalidateQueries({ queryKey: ["rider-documents-expiring"] });
    queryClient.invalidateQueries({ queryKey: ["expiry-alerts-docs"] });
    queryClient.invalidateQueries({ queryKey: ["expiry-alerts-full-riders"] });
  };

  const handleDeleteGroup = async () => {
    if (!deletingRow) return;
    try {
      for (const group of deletingRow.groups) {
        await deleteGroupFn({
          data: { target: groupTarget(group), cardNumber: group.cardNumber },
        });
      }
      if (deletingRow.stock) {
        await deleteStockFn({ data: { cardNumber: deletingRow.cardNumber } });
      }
      toast.success(t("operatingCards.toastDeleteSuccess"));
      invalidateCards();
    } catch (err) {
      toast.error(errText(err, t("operatingCards.toastDeleteFailed")));
    } finally {
      setDeletingGroupKey(null);
    }
  };

  // Optimistic: the rider disappears from the card the moment the removal is
  // confirmed, and the server work (delete, keep the card in stock if it's
  // now empty, tidy up files) runs in the background — the page re-syncs
  // when it's done, or puts the rider back if it failed.
  const handleRemoveRider = () => {
    if (!removingRider) return;
    const { target, cardNumber, riderId } = removingRider;
    setRemovingRider(null);
    queryClient.setQueryData<CardDocRow[]>(["operating-cards-docs"], (old) =>
      old?.filter(
        (d) =>
          !(
            d.rider_id === riderId &&
            d.card_number === cardNumber &&
            (target.docType ? d.doc_type === target.docType : d.label === target.label)
          ),
      ),
    );
    removeRiderFn({ data: { target, cardNumber, riderId } })
      .then(() => toast.success(t("operatingCards.toastRemoveRiderSuccess")))
      .catch((err) => toast.error(errText(err, t("operatingCards.toastRemoveRiderFailed"))))
      .finally(() => invalidateCards());
  };

  // The card's own file: through a rider on it, or the unassigned card's file.
  const openCardFile = async (g: CardRow, download: boolean) => {
    const group = g.primary?.fileRiderId ? g.primary : g.groups.find((x) => x.fileRiderId);
    if (group?.fileRiderId) {
      return download
        ? handleDownload(group.fileRiderId, fileDocTypeFor(group))
        : handleView(group.fileRiderId, fileDocTypeFor(group));
    }
    if (g.stock?.storage_path) {
      try {
        const { url } = await stockUrlFn({
          data: { cardNumber: g.cardNumber, preview: !download },
        });
        window.open(url, "_blank");
      } catch (err) {
        toast.error(errText(err, t("documents.toastDownloadFailed")));
      }
    }
  };

  // Group a new rider joins: the card's main slot, or — for an unassigned
  // card — a fresh main-slot group with nobody on it yet.
  const addTargetFor = (g: CardRow): CardGroup =>
    g.primary ?? {
      key: g.key,
      docType: "operating_card",
      // The type the card was registered as (main card or an extra type).
      label: g.stock?.label ?? null,
      cardNumber: g.cardNumber,
      groupFile: null,
      fileRiderId: null,
      formFileRiderId: null,
      plateNumber: g.plateNumber,
      expiryDate: g.expiryDate,
      status: g.status,
      daysLeft: g.daysLeft,
      riders: [],
    };

  return (
    <div className="animate-in fade-in slide-in-from-bottom-2 space-y-5 duration-500">
      {viewer}
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h2 className="text-2xl font-bold">{t("operatingCards.pageTitle")}</h2>
          <p className="text-sm text-muted-foreground">{t("operatingCards.pageDesc")}</p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          {canExport && (
            <Button type="button" size="sm" variant="outline" onClick={handleExportExcel}>
              <FileSpreadsheet className="ms-1.5 h-3.5 w-3.5" />
              {t("operatingCards.exportButton")}
            </Button>
          )}
          {canWrite && companyId && (
            <Button type="button" size="sm" variant="outline" onClick={() => setAddCardOpen(true)}>
              <Plus className="ms-1.5 h-3.5 w-3.5" />
              {t("operatingCards.addCardButton")}
            </Button>
          )}
          {canUploadSheet && (
            <Button type="button" size="sm" onClick={() => setBulkOpen(true)}>
              <Upload className="ms-1.5 h-3.5 w-3.5" />
              {t("operatingCards.bulkUploadButton")}
            </Button>
          )}
        </div>
      </div>

      {canWrite && companyId && (
        <AddStockCardDialog
          companyId={companyId}
          customLabels={customLabelsQuery.data ?? []}
          holdersByNumber={holdersByNumber}
          open={addCardOpen}
          onOpenChange={setAddCardOpen}
          onCreated={(cardNumber) => setAddingToGroupKey(`card:${cardNumber}::`)}
          t={t}
        />
      )}
      {canUploadSheet && (
        <BulkUploadDialog
          open={bulkOpen}
          onOpenChange={setBulkOpen}
          customLabels={customLabelsQuery.data ?? []}
          t={t}
        />
      )}
      {editingRow && companyId && (
        <EditCardGroupDialog
          row={editingRow}
          companyId={companyId}
          open={!!editingGroupKey}
          onOpenChange={(v) => setEditingGroupKey(v ? editingGroupKey : null)}
          t={t}
        />
      )}
      <AlertDialog open={!!deletingGroupKey} onOpenChange={(v) => !v && setDeletingGroupKey(null)}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>{t("operatingCards.deleteConfirmTitle")}</AlertDialogTitle>
            <AlertDialogDescription>{t("operatingCards.deleteConfirmDesc")}</AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>{t("documents.cancelButton")}</AlertDialogCancel>
            <AlertDialogAction
              onClick={handleDeleteGroup}
              className="bg-destructive text-destructive-foreground hover:bg-destructive/90"
            >
              {t("documents.deleteButton")}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
      <AlertDialog
        open={bulkDeleteOpen}
        onOpenChange={(v) => !bulkDeleting && setBulkDeleteOpen(v)}
      >
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>
              {t("operatingCards.bulkDeleteConfirmTitle")} ({selectedRows.length})
            </AlertDialogTitle>
            <AlertDialogDescription>{t("operatingCards.deleteConfirmDesc")}</AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel disabled={bulkDeleting}>
              {t("documents.cancelButton")}
            </AlertDialogCancel>
            <AlertDialogAction
              onClick={(e) => {
                e.preventDefault();
                handleBulkDelete();
              }}
              disabled={bulkDeleting}
              className="bg-destructive text-destructive-foreground hover:bg-destructive/90"
            >
              {bulkDeleting ? (
                <Loader2 className="h-4 w-4 animate-spin" />
              ) : (
                t("documents.deleteButton")
              )}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
      {addingToRow && (
        <AddRiderToCardDialog
          group={
            addingToRow.groups.find((x) => x.key === addingGroupKey) ?? addTargetFor(addingToRow)
          }
          excludeRiderIds={[]}
          riders={ridersQuery.data ?? []}
          cardDocs={cardDocsQuery.data ?? []}
          open={!!addingToGroupKey}
          onOpenChange={(v) => setAddingToGroupKey(v ? addingToGroupKey : null)}
          t={t}
        />
      )}
      <RiderQuickViewDialog
        rider={quickViewRider}
        onOpenChange={(v) => !v && setQuickViewRider(null)}
        onView={handleView}
        onDownload={handleDownload}
        t={t}
      />
      <AlertDialog open={!!removingRider} onOpenChange={(v) => !v && setRemovingRider(null)}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>{t("operatingCards.removeRiderConfirmTitle")}</AlertDialogTitle>
            <AlertDialogDescription>
              {removingRider?.riderName} — {t("operatingCards.removeRiderConfirmDesc")}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>{t("documents.cancelButton")}</AlertDialogCancel>
            <AlertDialogAction
              onClick={handleRemoveRider}
              className="bg-destructive text-destructive-foreground hover:bg-destructive/90"
            >
              {t("documents.deleteButton")}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

      <Card>
        <CardHeader className="pb-2">
          <CardTitle className="flex items-center gap-2 text-base">
            <CreditCard className="h-4 w-4" />
            {t("operatingCards.listTitle")}
          </CardTitle>
          <CardDescription>
            {t("operatingCards.listDesc")} (
            {filteredRows.length === rows.length
              ? filteredRows.length
              : `${filteredRows.length} ${t("filters.outOf")} ${rows.length}`}
            )
          </CardDescription>
          {/* Search on its own full-width row, filters on the row below — so
              the search box never gets squeezed as filters are added. */}
          <div className="flex flex-col gap-2 pt-2 sm:flex-row">
            <Select value={searchField} onValueChange={(v) => setSearchField(v as CardSearchField)}>
              <SelectTrigger className="sm:w-48">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {CARD_SEARCH_FIELDS.map((f) => (
                  <SelectItem key={f} value={f}>
                    {t(`operatingCards.searchBy.${f}` as TranslationKey)}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
            <div className="relative flex-1">
              <Search className="absolute start-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" />
              <Input
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                placeholder={
                  searchField === "all"
                    ? t("operatingCards.searchPlaceholder")
                    : t(`operatingCards.searchBy.${searchField}` as TranslationKey)
                }
                className="ps-9"
              />
            </div>
          </div>
          <div className="flex flex-col gap-2 pt-2 sm:flex-row sm:flex-wrap">
            <Select value={statusFilter} onValueChange={(v) => setStatusFilter(v as StatusFilter)}>
              <SelectTrigger className="sm:w-52">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {STATUS_FILTERS.map((f) => (
                  <SelectItem key={f.value} value={f.value}>
                    {t(f.key)} ({statusCounts.get(f.value) ?? 0})
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
            {typeOptions.length > 1 && (
              <Select value={typeFilter} onValueChange={setTypeFilter}>
                <SelectTrigger className="sm:w-56">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="all">
                    {t("operatingCards.allTypes")} ({typeCounts.get("all") ?? 0})
                  </SelectItem>
                  {typeOptions.map(([key, label]) => (
                    <SelectItem key={key} value={key}>
                      {label} ({typeCounts.get(key) ?? 0})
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
            {!isStaff && (
              <UserFilterPicker
                onPickAreas={(a) => setAreaFilter(a ? new Set(a) : new Set())}
                onPickRiders={(ids) => setUserRiders(ids ? new Set(ids) : new Set())}
                selectedAreas={areaFilter}
                selectedRiders={userRiders}
                t={t}
              />
            )}
            <ClearFiltersButton show={filtersActive} onClear={clearFilters} />
          </div>
        </CardHeader>
        <CardContent>
          {isLoading && (
            <div className="flex justify-center py-10">
              <Loader2 className="h-6 w-6 animate-spin text-muted-foreground" />
            </div>
          )}
          {!isLoading && filteredRows.length === 0 && (
            <p className="py-10 text-center text-sm text-muted-foreground">
              {t("operatingCards.empty")}
            </p>
          )}
          {!isLoading && selectedRows.length > 0 && (
            <div className="mb-3 flex flex-wrap items-center gap-2 rounded-lg border bg-muted/50 px-3 py-2">
              <span className="text-sm font-medium">
                {t("operatingCards.selectedCount")}: {selectedRows.length}
              </span>
              <div className="ms-auto flex flex-wrap items-center gap-2">
                {canExport && (
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    onClick={() => exportCards(selectedRows)}
                  >
                    <FileSpreadsheet className="ms-1.5 h-3.5 w-3.5" />
                    {t("operatingCards.exportSelected")}
                  </Button>
                )}
                {canDeleteCard && (
                  <Button
                    type="button"
                    size="sm"
                    variant="destructive"
                    onClick={() => setBulkDeleteOpen(true)}
                  >
                    <Trash2 className="ms-1.5 h-3.5 w-3.5" />
                    {t("operatingCards.deleteSelected")}
                  </Button>
                )}
                <Button
                  type="button"
                  size="sm"
                  variant="ghost"
                  onClick={() => toggleAllShown(false)}
                >
                  {t("operatingCards.clearSelection")}
                </Button>
              </div>
            </div>
          )}
          {!isLoading && filteredRows.length > 0 && (
            <div className="overflow-hidden rounded-xl border">
              <div className="max-h-[36rem] overflow-auto">
                <Table wrapperClassName="overflow-visible">
                  <TableHeader className="sticky top-0 z-10 bg-muted [&_th]:h-9 [&_th]:text-xs">
                    <TableRow className="hover:bg-transparent">
                      <TableHead className="w-10">
                        <Checkbox
                          checked={allShownSelected}
                          onCheckedChange={(v) => toggleAllShown(!!v)}
                          aria-label={t("operatingCards.selectAll")}
                        />
                      </TableHead>
                      <TableHead className="whitespace-nowrap">
                        {t("operatingCards.tableCardNumber")}
                      </TableHead>
                      <TableHead className="whitespace-nowrap">
                        {t("operatingCards.tableType")}
                      </TableHead>
                      <TableHead className="whitespace-nowrap">
                        {t("documents.plateNumberLabel")}
                      </TableHead>
                      <TableHead className="whitespace-nowrap">
                        {t("operatingCards.tableCount")}
                      </TableHead>
                      <TableHead className="whitespace-nowrap">
                        {t("operatingCards.tableStatus")}
                      </TableHead>
                      <TableHead className="whitespace-nowrap">
                        {t("documents.expiryDateLabel")}
                      </TableHead>
                      <TableHead className="min-w-[280px]">
                        {t("operatingCards.tableRiders")}
                      </TableHead>
                      <TableHead className="sticky end-0 z-20 w-12 bg-muted" />
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {filteredRows.map((g) => {
                      const mixedTypes = g.groups.length > 1;
                      // One place per document, main + extra together — the
                      // same person on both takes two of the 3 places.
                      const distinctCount = g.riders.length;
                      return (
                        <TableRow
                          key={g.key}
                          data-state={selectedKeys.has(g.key) ? "selected" : undefined}
                        >
                          <TableCell className="w-10">
                            <Checkbox
                              checked={selectedKeys.has(g.key)}
                              onCheckedChange={(v) => toggleSelected(g.key, !!v)}
                              aria-label={g.cardNumber}
                            />
                          </TableCell>
                          <TableCell className="whitespace-nowrap font-mono text-sm" dir="ltr">
                            {g.cardNumber}
                          </TableCell>
                          <TableCell className="text-sm">
                            <div className="space-y-0.5">
                              {g.typeLabels.map((label) => (
                                <div key={label} className="whitespace-nowrap">
                                  {label}
                                </div>
                              ))}
                              {g.stock && (
                                <Badge variant="outline" className="text-[10px]">
                                  {t("operatingCards.unassignedBadge")}
                                </Badge>
                              )}
                            </div>
                          </TableCell>
                          <TableCell className="whitespace-nowrap font-mono text-sm" dir="ltr">
                            {g.plateNumber || "—"}
                          </TableCell>
                          <TableCell className="whitespace-nowrap">
                            <Badge
                              variant={distinctCount > 3 ? "destructive" : "secondary"}
                              className="gap-1 text-xs"
                              title={
                                distinctCount > 3 ? t("operatingCards.overLimitHint") : undefined
                              }
                            >
                              <Users className="h-3 w-3" />
                              {distinctCount}/3
                            </Badge>
                          </TableCell>
                          <TableCell
                            className="whitespace-nowrap"
                            data-sort={g.hasFile && g.daysLeft != null ? String(g.daysLeft) : ""}
                          >
                            {g.hasFile ? (
                              <StatusBadge status={g.status} daysLeft={g.daysLeft} t={t} />
                            ) : (
                              <span className="text-xs font-medium text-amber-600">
                                {t("documents.cardPendingFile")}
                              </span>
                            )}
                          </TableCell>
                          <TableCell
                            className="whitespace-nowrap text-sm text-muted-foreground"
                            data-sort={g.expiryDate ?? ""}
                          >
                            {g.expiryDate ? formatDate(g.expiryDate) : "—"}
                          </TableCell>
                          <TableCell>
                            <div className="space-y-1.5">
                              {g.groups.length === 0 && (
                                <div className="space-y-1">
                                  <p className="text-xs text-muted-foreground">
                                    {t("operatingCards.unassignedHint")}
                                  </p>
                                  {canWrite && (
                                    <Button
                                      type="button"
                                      size="sm"
                                      variant="ghost"
                                      className="h-6 gap-1 px-1.5 text-xs text-primary hover:text-primary"
                                      onClick={() => setAddingToGroupKey(`${g.key}::`)}
                                    >
                                      <UserPlus className="h-3 w-3" />
                                      {t("operatingCards.addRiderButton")}
                                    </Button>
                                  )}
                                </div>
                              )}
                              {g.groups.map((grp) => {
                                // No limit — a card over 3 is just shown in red.
                                const canAddHere = canWrite;
                                return (
                                  <div
                                    key={grp.key}
                                    className={
                                      mixedTypes
                                        ? "space-y-1 rounded-md border px-2 py-1.5"
                                        : "space-y-1"
                                    }
                                  >
                                    {mixedTypes && (
                                      <p className="text-[11px] font-semibold text-muted-foreground">
                                        {grp.label ?? t(docTypeKey(grp.docType as DocType))}
                                      </p>
                                    )}
                                    {grp.riders.map((r) => (
                                      <div
                                        key={`${r.riderId}:${r.docType}`}
                                        className="flex min-w-0 items-center gap-1"
                                      >
                                        <button
                                          type="button"
                                          className="min-w-0 flex-1 rounded px-1 text-start hover:bg-muted"
                                          title={t("operatingCards.openRiderHint")}
                                          onMouseEnter={() =>
                                            prefetchRiderQuickView(queryClient, r.riderId)
                                          }
                                          onClick={() =>
                                            setQuickViewRider({
                                              riderId: r.riderId,
                                              riderName: r.riderName,
                                              iqamaNumber: r.iqamaNumber,
                                              idNumber: r.idNumber,
                                              area: r.area,
                                            })
                                          }
                                        >
                                          <div className="text-sm font-medium hover:underline">
                                            {r.riderName}
                                          </div>
                                          <div className="flex flex-wrap gap-x-2 text-[11px] text-muted-foreground">
                                            <span>
                                              {t("admin.tableIdNumber")}:{" "}
                                              <span className="font-mono">{r.idNumber || "—"}</span>
                                            </span>
                                            <span>
                                              {t("admin.tableIqama")}:{" "}
                                              <span className="font-mono">
                                                {r.iqamaNumber || "—"}
                                              </span>
                                            </span>
                                            {r.area && <span>· {r.area}</span>}
                                          </div>
                                        </button>
                                        {canDeleteCard && (
                                          <Button
                                            type="button"
                                            size="icon"
                                            variant="ghost"
                                            className="h-5 w-5 shrink-0 text-muted-foreground hover:text-destructive"
                                            title={t("operatingCards.removeRiderButton")}
                                            onClick={() =>
                                              setRemovingRider({
                                                target: groupTarget(grp),
                                                cardNumber: g.cardNumber,
                                                riderId: r.riderId,
                                                riderName: r.riderName,
                                              })
                                            }
                                          >
                                            <X className="h-3 w-3" />
                                          </Button>
                                        )}
                                      </div>
                                    ))}
                                    {canAddHere && (
                                      <Button
                                        type="button"
                                        size="sm"
                                        variant="ghost"
                                        className="h-6 gap-1 px-1.5 text-xs text-primary hover:text-primary"
                                        onClick={() => setAddingToGroupKey(`${g.key}::${grp.key}`)}
                                      >
                                        <UserPlus className="h-3 w-3" />
                                        {t("operatingCards.addRiderButton")}
                                      </Button>
                                    )}
                                  </div>
                                );
                              })}
                            </div>
                          </TableCell>
                          <TableCell className="sticky end-0 z-10 bg-background text-end shadow-[-4px_0_6px_-4px_rgb(0_0_0/0.15)]">
                            <DropdownMenu>
                              <DropdownMenuTrigger asChild>
                                <Button type="button" size="sm" variant="ghost">
                                  <MoreVertical className="h-4 w-4" />
                                </Button>
                              </DropdownMenuTrigger>
                              <DropdownMenuContent align="end">
                                {canWrite && (
                                  <DropdownMenuItem onClick={() => setEditingGroupKey(g.key)}>
                                    <Pencil className="h-3.5 w-3.5" />
                                    {t("operatingCards.editGroupButton")}
                                  </DropdownMenuItem>
                                )}
                                {g.hasFile && (
                                  <>
                                    <DropdownMenuItem onClick={() => openCardFile(g, false)}>
                                      <Eye className="h-3.5 w-3.5" />
                                      {t("documents.viewButton")}
                                    </DropdownMenuItem>
                                    <DropdownMenuItem onClick={() => openCardFile(g, true)}>
                                      <Download className="h-3.5 w-3.5" />
                                      {t("documents.downloadButton")}
                                    </DropdownMenuItem>
                                  </>
                                )}
                                {(() => {
                                  const formRiderId =
                                    g.groups.find((x) => x.formFileRiderId)?.formFileRiderId ??
                                    null;
                                  return (
                                    formRiderId && (
                                      <>
                                        <DropdownMenuItem
                                          onClick={() =>
                                            handleView(formRiderId, "vehicle_registration")
                                          }
                                        >
                                          <Eye className="h-3.5 w-3.5" />
                                          {t("operatingCards.viewFormButton")}
                                        </DropdownMenuItem>
                                        <DropdownMenuItem
                                          onClick={() =>
                                            handleDownload(formRiderId, "vehicle_registration")
                                          }
                                        >
                                          <Download className="h-3.5 w-3.5" />
                                          {t("operatingCards.downloadFormButton")}
                                        </DropdownMenuItem>
                                      </>
                                    )
                                  );
                                })()}
                                {canDeleteCard && (
                                  <DropdownMenuItem
                                    onClick={() => setDeletingGroupKey(g.key)}
                                    className="text-destructive focus:text-destructive"
                                  >
                                    <Trash2 className="h-3.5 w-3.5" />
                                    {t("documents.deleteButton")}
                                  </DropdownMenuItem>
                                )}
                              </DropdownMenuContent>
                            </DropdownMenu>
                          </TableCell>
                        </TableRow>
                      );
                    })}
                  </TableBody>
                </Table>
              </div>
            </div>
          )}
        </CardContent>
      </Card>
    </div>
  );
}
