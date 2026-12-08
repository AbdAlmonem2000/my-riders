import { useQuery, type QueryClient } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { Download, Eye, FileText, Loader2 } from "lucide-react";
import { supabase } from "@/integrations/supabase/client";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { StatusBadge } from "@/components/doc-status-badge";
import {
  DOC_TYPES,
  computeDocStatus,
  docTypeNeedsExpiry,
  isKnownDocType,
  type DocStatus,
} from "@/lib/document-status";
import { formatDate } from "@/lib/date-format";
import type { TranslationKey } from "@/lib/i18n";

type T = (key: TranslationKey) => string;

interface QuickRider {
  id: string;
  rider_name: string | null;
  iqama_number: string | null;
  id_number: string | null;
  area: string | null;
  extra: unknown;
}

interface QuickDoc {
  doc_type: string;
  label: string | null;
  file_name: string | null;
  storage_path: string | null;
  card_number: string | null;
  plate_number: string | null;
  expiry_date: string | null;
  needs_expiry: boolean;
  uploaded_at: string;
}

// The main operating card slot only — the extra one is owned by the
// Operating Cards page itself, same as the Documents page leaves it out.
const SLOTS = DOC_TYPES.filter((dt) => dt !== "operating_card_extra");

function quickViewKey(riderId: string) {
  return ["rider-quick-view", riderId];
}

// One rider + their documents, two small reads run together — nothing like
// the whole company's roster and document list a full page load fetches.
async function fetchQuickView(riderId: string) {
  const [riderRes, docsRes] = await Promise.all([
    supabase
      .from("riders")
      .select("id, rider_name, iqama_number, id_number, area, extra")
      .eq("id", riderId)
      .maybeSingle(),
    supabase
      .from("rider_documents")
      .select(
        "doc_type, label, file_name, storage_path, card_number, plate_number, expiry_date, needs_expiry, uploaded_at",
      )
      .eq("rider_id", riderId),
  ]);
  if (riderRes.error) throw riderRes.error;
  if (docsRes.error) throw docsRes.error;
  return {
    rider: riderRes.data as QuickRider | null,
    docs: (docsRes.data ?? []) as QuickDoc[],
  };
}

const STALE_MS = 60_000;

// Called on hover, so by the time the click lands the data is usually
// already there and the dialog opens filled in.
export function prefetchRiderQuickView(queryClient: QueryClient, riderId: string) {
  void queryClient.prefetchQuery({
    queryKey: quickViewKey(riderId),
    queryFn: () => fetchQuickView(riderId),
    staleTime: STALE_MS,
  });
}

function statusOf(doc: QuickDoc | undefined, docType: string): DocStatus {
  const needsExpiry = docTypeNeedsExpiry(docType, doc?.needs_expiry);
  return needsExpiry ? computeDocStatus(doc?.expiry_date ?? null).status : doc ? "ok" : "missing";
}

export function RiderQuickViewDialog({
  rider,
  onOpenChange,
  onView,
  onDownload,
  t,
}: {
  // What the clicked row already knows — shown right away while the rest loads.
  rider: {
    riderId: string;
    riderName: string;
    iqamaNumber: string | null;
    idNumber: string | null;
    area: string | null;
  } | null;
  onOpenChange: (open: boolean) => void;
  onView: (riderId: string, docType: string) => void;
  onDownload: (riderId: string, docType: string) => void;
  t: T;
}) {
  const riderId = rider?.riderId ?? "";
  const query = useQuery({
    queryKey: quickViewKey(riderId),
    queryFn: () => fetchQuickView(riderId),
    enabled: !!riderId,
    staleTime: STALE_MS,
  });

  const full = query.data?.rider;
  const docs = query.data?.docs ?? [];
  const byType = new Map(docs.map((d) => [d.doc_type, d]));
  const customDocs = docs
    .filter((d) => !isKnownDocType(d.doc_type))
    .sort((a, b) => (a.uploaded_at < b.uploaded_at ? 1 : -1));

  const extra =
    full?.extra && typeof full.extra === "object" && !Array.isArray(full.extra)
      ? Object.entries(full.extra as Record<string, unknown>).filter(
          ([, v]) => v !== null && v !== undefined && String(v).trim() !== "",
        )
      : [];
  const fields: [string, string, boolean][] = rider
    ? [
        [t("admin.riderNameLabel"), full?.rider_name || rider.riderName || "—", false],
        [t("admin.tableIqama"), full?.iqama_number || rider.iqamaNumber || "—", true],
        [t("admin.tableIdNumber"), full?.id_number || rider.idNumber || "—", true],
        [t("admin.riderAreaLabel"), full?.area || rider.area || "—", false],
        ...extra.map(([k, v]): [string, string, boolean] => [k, String(v), false]),
      ]
    : [];

  const docRow = (docType: string, title: string, doc: QuickDoc | undefined) => {
    const status = statusOf(doc, docType);
    const daysLeft = doc?.expiry_date ? computeDocStatus(doc.expiry_date).daysLeft : null;
    return (
      <div
        key={docType}
        className="flex flex-wrap items-center justify-between gap-2 rounded-lg border px-3 py-2"
      >
        <div className="min-w-0">
          <div className="flex items-center gap-1.5 text-sm font-medium">
            <FileText className="h-3.5 w-3.5 text-muted-foreground" />
            {title}
          </div>
          {doc && (
            <div className="mt-0.5 flex flex-wrap gap-x-3 text-[11px] text-muted-foreground">
              {doc.card_number && <span dir="ltr">{doc.card_number}</span>}
              {doc.plate_number && <span dir="ltr">{doc.plate_number}</span>}
              {doc.expiry_date && (
                <span>
                  {t("admin.expiryShort")}: {formatDate(doc.expiry_date)}
                </span>
              )}
            </div>
          )}
        </div>
        <div className="flex items-center gap-1">
          <StatusBadge status={status} daysLeft={daysLeft} t={t} />
          {doc?.storage_path && rider && (
            <>
              <Button
                type="button"
                size="icon"
                variant="ghost"
                className="h-7 w-7"
                title={t("documents.viewButton")}
                onClick={() => onView(rider.riderId, docType)}
              >
                <Eye className="h-3.5 w-3.5" />
              </Button>
              <Button
                type="button"
                size="icon"
                variant="ghost"
                className="h-7 w-7"
                title={t("documents.downloadButton")}
                onClick={() => onDownload(rider.riderId, docType)}
              >
                <Download className="h-3.5 w-3.5" />
              </Button>
            </>
          )}
        </div>
      </div>
    );
  };

  return (
    <Dialog open={!!rider} onOpenChange={onOpenChange}>
      <DialogContent className="max-h-[85vh] max-w-2xl overflow-y-auto">
        <DialogHeader>
          <DialogTitle>{rider?.riderName || "—"}</DialogTitle>
          <DialogDescription>{t("documents.riderDetailsTitle")}</DialogDescription>
        </DialogHeader>
        <div className="space-y-3">
          <div className="rounded-lg border p-3">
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

          {query.isLoading ? (
            <div className="flex justify-center py-6">
              <Loader2 className="h-5 w-5 animate-spin text-muted-foreground" />
            </div>
          ) : (
            <div className="space-y-2">
              {SLOTS.map((dt) =>
                docRow(dt, t(`documents.type.${dt}` as TranslationKey), byType.get(dt)),
              )}
              {customDocs.map((d) => docRow(d.doc_type, d.label || d.doc_type, d))}
            </div>
          )}

          {rider && (
            <Button asChild variant="outline" size="sm" className="w-full">
              <Link to="/admin/documents" search={{ rider: rider.riderId }}>
                <FileText className="ms-1.5 h-4 w-4" />
                {t("documents.manageButton")}
              </Link>
            </Button>
          )}
        </div>
      </DialogContent>
    </Dialog>
  );
}
