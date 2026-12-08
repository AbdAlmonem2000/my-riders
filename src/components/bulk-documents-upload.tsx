import { useMemo, useRef, useState } from "react";
import { useServerFn } from "@tanstack/react-start";
import { toast } from "sonner";
import { CheckCircle2, FolderUp, Loader2, Trash2, XCircle } from "lucide-react";
import { supabase } from "@/integrations/supabase/client";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Checkbox } from "@/components/ui/checkbox";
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
import { uploadRiderDocument } from "@/lib/documents.functions";
import {
  DOC_TYPES,
  docTypeNeedsExpiry,
  hasAllowedDocExtension,
  hasAllowedImageExtension,
  isKnownDocType,
  isValidExpiryDate,
  looksLikeOperatingCardLabel,
  newCustomDocType,
  OPERATING_CARD_TYPES,
} from "@/lib/document-status";
import { errText } from "@/lib/error-text";
import type { TranslationKey } from "@/lib/i18n";

// Bulk upload: pick one document type, drop many files at once, and each file
// is matched to its rider by the Iqama / ID number found in its file name
// (e.g. "2456789012.jpg" or "2456789012_2027-05-01.pdf" — a date in the name
// pre-fills the expiry). Every row is reviewed (and can be corrected) before
// anything is uploaded; each upload then goes through the exact same storage
// path + uploadRiderDocument server function as a single-rider upload, so
// every server-side rule still applies per file.
//
// Operating cards are left out on purpose: each needs its own card number and
// plate, plus the shared-card/same-area rules — the Operating Cards page
// already has its own group upload for that.

export interface BulkRider {
  id: string;
  rider_name: string | null;
  iqama_number: string | null;
  id_number: string | null;
}

export interface BulkDoc {
  rider_id: string;
  doc_type: string;
  label: string | null;
  needs_expiry: boolean;
}

type RowStatus = "pending" | "uploading" | "done" | "error";

interface Row {
  id: string;
  file: File;
  key: string;
  expiry: string;
  status: RowStatus;
  error?: string;
}

const NEW_CUSTOM = "custom-new";
const BULK_FIXED_TYPES = DOC_TYPES.filter((dt) => !OPERATING_CARD_TYPES.has(dt));

// Arabic-Indic / Persian digits → ASCII, so a file named with Arabic digits
// still matches the stored number.
function normalizeDigits(s: string): string {
  return s
    .replace(/[٠-٩]/g, (c) => String(c.charCodeAt(0) - 0x0660))
    .replace(/[۰-۹]/g, (c) => String(c.charCodeAt(0) - 0x06f0));
}

function digitKey(s: string | null | undefined): string {
  return normalizeDigits(s ?? "").replace(/\D/g, "");
}

function baseName(name: string): string {
  return normalizeDigits(name.replace(/\.[^.]+$/, ""));
}

function dateFromFileName(name: string): string {
  const base = baseName(name);
  const ymd = /(\d{4})[-_.](\d{1,2})[-_.](\d{1,2})/.exec(base);
  const dmy = /(\d{1,2})[-_.](\d{1,2})[-_.](\d{4})/.exec(base);
  let iso = "";
  if (ymd) iso = `${ymd[1]}-${ymd[2].padStart(2, "0")}-${ymd[3].padStart(2, "0")}`;
  else if (dmy) iso = `${dmy[3]}-${dmy[2].padStart(2, "0")}-${dmy[1].padStart(2, "0")}`;
  return iso && isValidExpiryDate(iso) ? iso : "";
}

function docTypeKey(dt: string): TranslationKey {
  return `documents.type.${dt}` as TranslationKey;
}

export function BulkDocumentsUpload({
  riders,
  docs,
  companyId,
  t,
  onUploaded,
}: {
  riders: BulkRider[];
  docs: BulkDoc[];
  companyId: string | null | undefined;
  t: (key: TranslationKey) => string;
  onUploaded: () => void;
}) {
  const uploadDocFn = useServerFn(uploadRiderDocument);
  const [open, setOpen] = useState(false);
  const [typeChoice, setTypeChoice] = useState<string>("driver_card");
  const [newLabel, setNewLabel] = useState("");
  const [newNeedsExpiry, setNewNeedsExpiry] = useState(true);
  const [rows, setRows] = useState<Row[]>([]);
  const [allDate, setAllDate] = useState("");
  // DateInputDMY only reads its value on mount — bumping this remounts the
  // per-row inputs after "apply to all" so they show the new date.
  const [dateVersion, setDateVersion] = useState(0);
  const [running, setRunning] = useState(false);
  const fileRef = useRef<HTMLInputElement>(null);

  const riderByKey = useMemo(() => {
    const m = new Map<string, BulkRider>();
    for (const r of riders) {
      for (const k of [digitKey(r.iqama_number), digitKey(r.id_number)]) {
        if (k && !m.has(k)) m.set(k, r);
      }
    }
    return m;
  }, [riders]);

  // Existing custom (non-card) document names in the company, so the same
  // custom document is reused by name rather than duplicated.
  const customLabels = useMemo(() => {
    const m = new Map<string, boolean>();
    for (const d of docs) {
      if (isKnownDocType(d.doc_type) || !d.label?.trim()) continue;
      if (looksLikeOperatingCardLabel(d.label)) continue;
      const label = d.label.trim();
      if (!m.has(label)) m.set(label, d.needs_expiry);
    }
    return [...m.entries()].sort((a, b) => a[0].localeCompare(b[0], "ar"));
  }, [docs]);

  const isFixed = isKnownDocType(typeChoice);
  const customLabel = isFixed
    ? null
    : typeChoice === NEW_CUSTOM
      ? newLabel.trim()
      : typeChoice.slice("label:".length);
  const needsExpiry = isFixed
    ? docTypeNeedsExpiry(typeChoice)
    : typeChoice === NEW_CUSTOM
      ? newNeedsExpiry
      : (customLabels.find(([l]) => l === customLabel)?.[1] ?? true);
  const imageOnly = typeChoice === "personal_photo";

  // The doc_type this rider's row will be saved under: the fixed key, or —
  // for a custom document — the rider's existing one with the same name
  // (so it's replaced), else a fresh custom key.
  const existingDocFor = (riderId: string) =>
    docs.find((d) =>
      isFixed
        ? d.rider_id === riderId && d.doc_type === typeChoice
        : d.rider_id === riderId && !isKnownDocType(d.doc_type) && d.label?.trim() === customLabel,
    );

  const riderCounts = useMemo(() => {
    const m = new Map<string, number>();
    for (const r of rows) {
      const rider = riderByKey.get(digitKey(r.key));
      if (rider) m.set(rider.id, (m.get(rider.id) ?? 0) + 1);
    }
    return m;
  }, [rows, riderByKey]);

  const rowProblem = (row: Row): string | null => {
    if (!hasAllowedDocExtension(row.file.name)) return t("documents.toastInvalidExtension");
    if (imageOnly && !hasAllowedImageExtension(row.file.name))
      return t("documents.toastInvalidImageExtension");
    const rider = riderByKey.get(digitKey(row.key));
    if (!rider) return t("bulkDocs.noRider");
    if ((riderCounts.get(rider.id) ?? 0) > 1) return t("bulkDocs.duplicateRider");
    if (needsExpiry && (!row.expiry || !isValidExpiryDate(row.expiry)))
      return t("bulkDocs.dateRequired");
    return null;
  };

  const addFiles = (files: FileList | null) => {
    if (!files) return;
    const added: Row[] = [...files].map((file) => {
      const runs = baseName(file.name).match(/\d{5,}/g) ?? [];
      const key = runs.find((r) => riderByKey.has(r)) ?? runs[0] ?? "";
      return {
        id: crypto.randomUUID(),
        file,
        key,
        expiry: dateFromFileName(file.name),
        status: "pending",
      };
    });
    setRows((prev) => [...prev, ...added]);
    if (fileRef.current) fileRef.current.value = "";
  };

  const updateRow = (id: string, patch: Partial<Row>) =>
    setRows((prev) => prev.map((r) => (r.id === id ? { ...r, ...patch } : r)));

  const applyDateToAll = () => {
    if (!isValidExpiryDate(allDate)) return toast.error(t("documents.toastInvalidDate"));
    setRows((prev) => prev.map((r) => (r.status === "done" ? r : { ...r, expiry: allDate })));
    setDateVersion((v) => v + 1);
  };

  const reset = () => {
    setRows([]);
    setAllDate("");
    setNewLabel("");
    setNewNeedsExpiry(true);
  };

  const pendingRows = rows.filter((r) => r.status !== "done");
  const readyRows = pendingRows.filter((r) => !rowProblem(r));
  const doneCount = rows.filter((r) => r.status === "done").length;

  const uploadOne = async (row: Row) => {
    const rider = riderByKey.get(digitKey(row.key))!;
    const docType = isFixed
      ? typeChoice
      : (existingDocFor(rider.id)?.doc_type ?? newCustomDocType());
    const extMatch = /\.[a-zA-Z0-9]+$/.exec(row.file.name);
    const safeExt = extMatch ? extMatch[0].toLowerCase() : "";
    const path = `${companyId}/${rider.id}/${docType}-${Date.now()}${safeExt}`;
    const { error: upErr } = await supabase.storage
      .from("rider-documents")
      .upload(path, row.file, { upsert: true });
    if (upErr) throw new Error(upErr.message);
    await uploadDocFn({
      data: {
        riderId: rider.id,
        docType,
        storagePath: path,
        fileName: row.file.name,
        expiryDate: needsExpiry ? row.expiry : null,
        cardNumber: null,
        label: customLabel,
        plateNumber: null,
        needsExpiry: isFixed ? null : needsExpiry,
      },
    });
  };

  const runUpload = async () => {
    if (!companyId) return toast.error(t("documents.toastUploadFailed"));
    if (!isFixed && !customLabel) return toast.error(t("documents.toastLabelRequired"));
    if (looksLikeOperatingCardLabel(customLabel)) return toast.error(t("bulkDocs.cardsHint"));
    if (readyRows.length === 0) return toast.error(t("bulkDocs.nothingReady"));
    setRunning(true);
    let ok = 0;
    let failed = 0;
    const queue = [...readyRows];
    const worker = async () => {
      for (let row = queue.shift(); row; row = queue.shift()) {
        updateRow(row.id, { status: "uploading", error: undefined });
        try {
          await uploadOne(row);
          updateRow(row.id, { status: "done" });
          ok++;
        } catch (err) {
          updateRow(row.id, {
            status: "error",
            error: errText(err, t("documents.toastUploadFailed")),
          });
          failed++;
        }
      }
    };
    await Promise.all([worker(), worker(), worker()]);
    setRunning(false);
    onUploaded();
    if (failed === 0) toast.success(`${t("bulkDocs.doneToast")} ${ok}`);
    else toast.error(`${t("bulkDocs.doneToast")} ${ok} — ${t("bulkDocs.failedToast")} ${failed}`);
  };

  return (
    <Dialog
      open={open}
      onOpenChange={(v) => {
        if (running) return;
        setOpen(v);
        if (!v) reset();
      }}
    >
      <DialogTrigger asChild>
        <Button size="sm" variant="outline">
          <FolderUp className="ms-1.5 h-4 w-4" />
          {t("bulkDocs.button")}
        </Button>
      </DialogTrigger>
      <DialogContent className="max-h-[90vh] max-w-5xl overflow-y-auto">
        <DialogHeader>
          <DialogTitle>{t("bulkDocs.title")}</DialogTitle>
          <DialogDescription>{t("bulkDocs.desc")}</DialogDescription>
        </DialogHeader>

        <div className="space-y-4">
          <div className="grid gap-3 sm:grid-cols-2">
            <div className="space-y-1">
              <Label className="text-xs">{t("bulkDocs.typeLabel")}</Label>
              <Select value={typeChoice} onValueChange={setTypeChoice} disabled={running}>
                <SelectTrigger>
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {BULK_FIXED_TYPES.map((dt) => (
                    <SelectItem key={dt} value={dt}>
                      {t(docTypeKey(dt))}
                    </SelectItem>
                  ))}
                  {customLabels.map(([label]) => (
                    <SelectItem key={label} value={`label:${label}`}>
                      {label}
                    </SelectItem>
                  ))}
                  <SelectItem value={NEW_CUSTOM}>{t("bulkDocs.newCustomOption")}</SelectItem>
                </SelectContent>
              </Select>
              <p className="text-[11px] text-muted-foreground">{t("bulkDocs.cardsHint")}</p>
            </div>
            {typeChoice === NEW_CUSTOM && (
              <div className="space-y-1">
                <Label className="text-xs">{t("documents.customLabelLabel")}</Label>
                <Input
                  value={newLabel}
                  onChange={(e) => setNewLabel(e.target.value)}
                  placeholder={t("documents.customLabelPlaceholder")}
                  disabled={running}
                />
                {looksLikeOperatingCardLabel(newLabel) && (
                  <p className="text-[11px] text-red-600">{t("bulkDocs.cardsHint")}</p>
                )}
                <label className="flex items-center gap-2 pt-1 text-xs">
                  <Checkbox
                    checked={newNeedsExpiry}
                    onCheckedChange={(v) => setNewNeedsExpiry(v === true)}
                    disabled={running}
                  />
                  {t("documents.customNeedsExpiryLabel")}
                </label>
              </div>
            )}
          </div>

          <div className="rounded-lg border border-dashed p-4 text-center">
            <input
              ref={fileRef}
              type="file"
              multiple
              accept={imageOnly ? ".jpg,.jpeg,.png" : ".jpg,.jpeg,.png,.pdf"}
              className="hidden"
              onChange={(e) => addFiles(e.target.files)}
            />
            <Button
              type="button"
              variant="secondary"
              onClick={() => fileRef.current?.click()}
              disabled={running}
            >
              <FolderUp className="ms-1.5 h-4 w-4" />
              {t("bulkDocs.pickFiles")}
            </Button>
            <p className="mt-2 text-xs text-muted-foreground">{t("bulkDocs.namingHint")}</p>
          </div>

          {rows.length > 0 && (
            <>
              {needsExpiry && (
                <div className="flex flex-wrap items-end gap-2">
                  <div className="space-y-1">
                    <Label className="text-xs">{t("bulkDocs.applyDateLabel")}</Label>
                    <DateInputDMY value={allDate} onChange={setAllDate} />
                  </div>
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    onClick={applyDateToAll}
                    disabled={running}
                  >
                    {t("bulkDocs.applyDateButton")}
                  </Button>
                </div>
              )}

              <div className="overflow-hidden rounded-xl border">
                <div className="max-h-[50vh] overflow-auto">
                  <Table wrapperClassName="overflow-visible">
                    <TableHeader className="sticky top-0 z-10 bg-muted [&_th]:h-9 [&_th]:text-xs">
                      <TableRow className="hover:bg-transparent">
                        <TableHead>{t("bulkDocs.colFile")}</TableHead>
                        <TableHead>{t("bulkDocs.colNumber")}</TableHead>
                        <TableHead>{t("bulkDocs.colRider")}</TableHead>
                        {needsExpiry && <TableHead>{t("documents.expiryDateLabel")}</TableHead>}
                        <TableHead>{t("bulkDocs.colStatus")}</TableHead>
                        <TableHead />
                      </TableRow>
                    </TableHeader>
                    <TableBody>
                      {rows.map((row) => {
                        const rider = riderByKey.get(digitKey(row.key));
                        const problem = row.status === "done" ? null : rowProblem(row);
                        const replaces = rider && existingDocFor(rider.id);
                        const locked = running || row.status === "done";
                        return (
                          <TableRow key={row.id}>
                            <TableCell className="max-w-48 truncate text-xs" title={row.file.name}>
                              {row.file.name}
                            </TableCell>
                            <TableCell>
                              <Input
                                value={row.key}
                                onChange={(e) => updateRow(row.id, { key: e.target.value })}
                                className="h-8 w-36 font-mono text-xs"
                                dir="ltr"
                                disabled={locked}
                              />
                            </TableCell>
                            <TableCell className="text-xs">
                              {rider ? (
                                <span className="font-medium">{rider.rider_name || "—"}</span>
                              ) : (
                                <span className="text-muted-foreground">—</span>
                              )}
                            </TableCell>
                            {needsExpiry && (
                              <TableCell>
                                {locked ? (
                                  <span className="text-xs">{row.expiry}</span>
                                ) : (
                                  <DateInputDMY
                                    key={`${row.id}-${dateVersion}`}
                                    value={row.expiry}
                                    onChange={(v) => updateRow(row.id, { expiry: v })}
                                  />
                                )}
                              </TableCell>
                            )}
                            <TableCell className="text-xs">
                              {row.status === "uploading" ? (
                                <Loader2 className="h-4 w-4 animate-spin text-muted-foreground" />
                              ) : row.status === "done" ? (
                                <span className="flex items-center gap-1 font-medium text-emerald-600">
                                  <CheckCircle2 className="h-3.5 w-3.5" />
                                  {t("bulkDocs.statusDone")}
                                </span>
                              ) : row.status === "error" ? (
                                <span className="flex items-center gap-1 text-red-600">
                                  <XCircle className="h-3.5 w-3.5 shrink-0" />
                                  {row.error}
                                </span>
                              ) : problem ? (
                                <span className="text-red-600">{problem}</span>
                              ) : replaces ? (
                                <span className="text-amber-600">{t("bulkDocs.willReplace")}</span>
                              ) : (
                                <span className="text-emerald-600">
                                  {t("bulkDocs.statusReady")}
                                </span>
                              )}
                            </TableCell>
                            <TableCell className="text-end">
                              {!locked && (
                                <Button
                                  type="button"
                                  size="icon"
                                  variant="ghost"
                                  className="h-7 w-7"
                                  onClick={() =>
                                    setRows((prev) => prev.filter((r) => r.id !== row.id))
                                  }
                                >
                                  <Trash2 className="h-3.5 w-3.5" />
                                </Button>
                              )}
                            </TableCell>
                          </TableRow>
                        );
                      })}
                    </TableBody>
                  </Table>
                </div>
              </div>

              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="text-xs text-muted-foreground">
                  {t("bulkDocs.summaryReady")} {readyRows.length} / {pendingRows.length}
                  {doneCount > 0 && ` — ${t("bulkDocs.statusDone")} ${doneCount}`}
                </div>
                <Button
                  type="button"
                  onClick={runUpload}
                  disabled={running || readyRows.length === 0}
                >
                  {running ? (
                    <Loader2 className="ms-1.5 h-4 w-4 animate-spin" />
                  ) : (
                    <FolderUp className="ms-1.5 h-4 w-4" />
                  )}
                  {t("bulkDocs.uploadButton")} ({readyRows.length})
                </Button>
              </div>
            </>
          )}
        </div>
      </DialogContent>
    </Dialog>
  );
}
