import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type ReactNode,
  type RefObject,
} from "react";
import {
  Download,
  ExternalLink,
  FileText,
  Loader2,
  Maximize,
  RotateCw,
  ZoomIn,
  ZoomOut,
} from "lucide-react";
import type { PDFDocumentProxy, RenderTask } from "pdfjs-dist";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "@/components/ui/dialog";
import { IMAGE_FILE, PDF_FILE, loadPdfJs } from "@/lib/doc-thumbnail";
import { errText } from "@/lib/error-text";
import { useLanguage } from "@/lib/i18n";

// Shows a rider's document inside the app instead of a new browser tab:
// images with zoom / rotate, PDFs page by page with pdf.js (the browser's own
// PDF viewer doesn't work inside a page on most phones). The file is
// downloaded once; "download" and "open in a new tab" reuse that copy.

export type ViewerTarget = {
  // Fetches a short-lived link to the file (the server's preview URL).
  load: () => Promise<{ url: string; fileName?: string | null }>;
  title?: string;
};

type Loaded = { objectUrl: string; fileName: string; kind: "pdf" | "image" | "other"; data: Blob };

const ZOOMS = [0.5, 0.75, 1, 1.25, 1.5, 2, 2.5, 3];

function kindOf(fileName: string, type: string): Loaded["kind"] {
  if (PDF_FILE.test(fileName) || type === "application/pdf") return "pdf";
  if (IMAGE_FILE.test(fileName) || /^image\/(jpeg|png|webp|gif|bmp)$/.test(type)) return "image";
  return "other";
}

// A page opens the viewer with openViewer(...) and renders {viewer} once.
export function useDocumentViewer() {
  const [target, setTarget] = useState<ViewerTarget | null>(null);
  const viewer = <DocumentViewer target={target} onClose={() => setTarget(null)} />;
  return { openViewer: setTarget, viewer };
}

function DocumentViewer({ target, onClose }: { target: ViewerTarget | null; onClose: () => void }) {
  const { t } = useLanguage();
  const [loaded, setLoaded] = useState<Loaded | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [attempt, setAttempt] = useState(0);
  const [zoom, setZoom] = useState(1);
  const [rotation, setRotation] = useState(0);

  useEffect(() => {
    if (!target) return;
    let cancelled = false;
    let objectUrl: string | null = null;
    setLoaded(null);
    setError(null);
    setZoom(1);
    setRotation(0);
    (async () => {
      try {
        const { url, fileName } = await target.load();
        const res = await fetch(url);
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        const data = await res.blob();
        if (cancelled) return;
        const name = fileName || target.title || "document";
        objectUrl = URL.createObjectURL(data);
        setLoaded({ objectUrl, fileName: name, kind: kindOf(name, data.type), data });
      } catch (err) {
        if (!cancelled) setError(errText(err, t("viewer.failed")));
      }
    })();
    return () => {
      cancelled = true;
      // A tab opened from here may still be reading it for a moment.
      if (objectUrl) {
        const u = objectUrl;
        setTimeout(() => URL.revokeObjectURL(u), 60_000);
      }
    };
  }, [target, attempt, t]);

  const zoomBy = (dir: 1 | -1) =>
    setZoom((z) => {
      const i = ZOOMS.findIndex((x) => x >= z - 1e-6);
      const next = ZOOMS[Math.min(ZOOMS.length - 1, Math.max(0, (i < 0 ? 2 : i) + dir))];
      return next;
    });

  const onKeyDown = (e: React.KeyboardEvent) => {
    if (e.key === "+" || e.key === "=") {
      e.preventDefault();
      zoomBy(1);
    } else if (e.key === "-") {
      e.preventDefault();
      zoomBy(-1);
    } else if (e.key === "0") {
      e.preventDefault();
      setZoom(1);
    }
  };

  const title = loaded?.fileName ?? target?.title ?? "";
  const canZoom = loaded && loaded.kind !== "other";

  return (
    <Dialog open={!!target} onOpenChange={(o) => !o && onClose()}>
      <DialogContent
        className="flex h-[100dvh] max-w-none flex-col gap-0 p-0 sm:h-[92vh] sm:w-[94vw] sm:max-w-6xl"
        onKeyDown={onKeyDown}
      >
        <div className="flex flex-wrap items-center gap-2 border-b py-2 pl-3 pr-12">
          <div className="min-w-0 flex-1">
            <DialogTitle className="truncate text-sm font-medium" dir="auto">
              {title || t("viewer.loading")}
            </DialogTitle>
            <DialogDescription className="sr-only">{t("viewer.desc")}</DialogDescription>
          </div>
          {canZoom && (
            <div className="flex items-center gap-1" dir="ltr">
              <ToolButton label={t("viewer.zoomOut")} onClick={() => zoomBy(-1)}>
                <ZoomOut className="h-4 w-4" />
              </ToolButton>
              <button
                type="button"
                className="w-12 rounded px-1 text-center text-xs tabular-nums text-muted-foreground hover:bg-muted"
                title={t("viewer.fit")}
                onClick={() => setZoom(1)}
              >
                {Math.round(zoom * 100)}%
              </button>
              <ToolButton label={t("viewer.zoomIn")} onClick={() => zoomBy(1)}>
                <ZoomIn className="h-4 w-4" />
              </ToolButton>
              <ToolButton label={t("viewer.fit")} onClick={() => setZoom(1)}>
                <Maximize className="h-4 w-4" />
              </ToolButton>
              {loaded?.kind === "image" && (
                <ToolButton
                  label={t("viewer.rotate")}
                  onClick={() => setRotation((r) => (r + 90) % 360)}
                >
                  <RotateCw className="h-4 w-4" />
                </ToolButton>
              )}
            </div>
          )}
          {loaded && (
            <div className="flex items-center gap-1">
              <ToolButton
                label={t("viewer.openNewTab")}
                onClick={() => window.open(loaded.objectUrl, "_blank", "noopener")}
              >
                <ExternalLink className="h-4 w-4" />
              </ToolButton>
              <ToolButton label={t("viewer.download")} asLink={loaded} />
            </div>
          )}
        </div>

        <div className="relative min-h-0 flex-1 bg-muted/40">
          {error ? (
            <div className="flex h-full flex-col items-center justify-center gap-3 p-6 text-center text-sm">
              <p className="text-destructive">{error}</p>
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={() => setAttempt((a) => a + 1)}
              >
                {t("viewer.retry")}
              </Button>
            </div>
          ) : !loaded ? (
            <div className="flex h-full flex-col items-center justify-center gap-2 text-sm text-muted-foreground">
              <Loader2 className="h-6 w-6 animate-spin" />
              {t("viewer.loading")}
            </div>
          ) : loaded.kind === "pdf" ? (
            <PdfView data={loaded.data} zoom={zoom} onError={setError} />
          ) : loaded.kind === "image" ? (
            <ImageView
              src={loaded.objectUrl}
              zoom={zoom}
              rotation={rotation}
              onToggleZoom={() => setZoom((z) => (z > 1 ? 1 : 2))}
              onError={() => setError(t("viewer.failed"))}
            />
          ) : (
            <div className="flex h-full flex-col items-center justify-center gap-3 p-6 text-center text-sm">
              <FileText className="h-12 w-12 text-muted-foreground/60" />
              <p>{t("viewer.noPreview")}</p>
              <ToolButton label={t("viewer.download")} asLink={loaded} wide />
            </div>
          )}
        </div>
      </DialogContent>
    </Dialog>
  );
}

function ToolButton({
  label,
  onClick,
  children,
  asLink,
  wide,
}: {
  label: string;
  onClick?: () => void;
  children?: ReactNode;
  asLink?: Loaded;
  wide?: boolean;
}) {
  if (asLink) {
    return (
      <Button
        asChild
        type="button"
        variant={wide ? "default" : "ghost"}
        size={wide ? "sm" : "icon"}
        title={label}
      >
        <a href={asLink.objectUrl} download={asLink.fileName} className={wide ? "" : "h-8 w-8"}>
          <Download className="h-4 w-4" />
          {wide ? (
            <span className="ms-1.5">{label}</span>
          ) : (
            <span className="sr-only">{label}</span>
          )}
        </a>
      </Button>
    );
  }
  return (
    <Button
      type="button"
      variant="ghost"
      size="icon"
      className="h-8 w-8"
      title={label}
      onClick={onClick}
    >
      {children}
      <span className="sr-only">{label}</span>
    </Button>
  );
}

// Width and height of an element, kept up to date.
function useBoxSize<T extends HTMLElement>() {
  const ref = useRef<T>(null);
  const [size, setSize] = useState({ width: 0, height: 0 });
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const ro = new ResizeObserver(([entry]) => {
      const { width, height } = entry.contentRect;
      setSize((s) =>
        Math.abs(s.width - width) < 1 && Math.abs(s.height - height) < 1 ? s : { width, height },
      );
    });
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  return [ref, size] as const;
}

// Zooming keeps the spot in the middle of the screen where it was (and a
// document first opens centred left-to-right, not at one edge).
function useKeepCenter(ref: RefObject<HTMLDivElement | null>, zoom: number) {
  const center = useRef({ x: 0.5, y: 0 });
  const onScroll = () => {
    const el = ref.current;
    if (!el || el.scrollWidth === 0) return;
    center.current = {
      x: (el.scrollLeft + el.clientWidth / 2) / el.scrollWidth,
      y: (el.scrollTop + el.clientHeight / 2) / el.scrollHeight,
    };
  };
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    el.scrollLeft = center.current.x * el.scrollWidth - el.clientWidth / 2;
    el.scrollTop = center.current.y * el.scrollHeight - el.clientHeight / 2;
  }, [ref, zoom]);
  return onScroll;
}

function ImageView({
  src,
  zoom,
  rotation,
  onToggleZoom,
  onError,
}: {
  src: string;
  zoom: number;
  rotation: number;
  onToggleZoom: () => void;
  onError: () => void;
}) {
  const [boxRef, box] = useBoxSize<HTMLDivElement>();
  const onScroll = useKeepCenter(boxRef, zoom);
  const [natural, setNatural] = useState<{ w: number; h: number } | null>(null);
  const PAD = 16;

  // Fit the (rotated) picture inside the area, then apply the zoom.
  let frame: { w: number; h: number; imgW: number; imgH: number } | null = null;
  if (natural && box.width > 0) {
    const sideways = rotation % 180 !== 0;
    const rw = sideways ? natural.h : natural.w;
    const rh = sideways ? natural.w : natural.h;
    const fit = Math.min((box.width - PAD * 2) / rw, (box.height - PAD * 2) / rh, 2);
    const scale = fit * zoom;
    frame = { w: rw * scale, h: rh * scale, imgW: natural.w * scale, imgH: natural.h * scale };
  }

  return (
    <div ref={boxRef} dir="ltr" onScroll={onScroll} className="absolute inset-0 overflow-auto">
      <div
        className="flex min-h-full min-w-full items-center justify-center"
        style={{ padding: PAD, width: frame ? frame.w + PAD * 2 : undefined }}
      >
        <div
          className="relative shrink-0"
          style={frame ? { width: frame.w, height: frame.h } : { width: 1, height: 1 }}
        >
          <img
            src={src}
            alt=""
            draggable={false}
            onLoad={(e) =>
              setNatural({ w: e.currentTarget.naturalWidth, h: e.currentTarget.naturalHeight })
            }
            onError={onError}
            onDoubleClick={onToggleZoom}
            className="absolute left-1/2 top-1/2 max-w-none select-none bg-white shadow-md"
            style={{
              width: frame?.imgW,
              height: frame?.imgH,
              transform: `translate(-50%, -50%) rotate(${rotation}deg)`,
              visibility: frame ? "visible" : "hidden",
              cursor: zoom > 1 ? "zoom-out" : "zoom-in",
            }}
          />
        </div>
      </div>
    </div>
  );
}

// Every page gets a placeholder of the right size at once, so scrolling is
// stable; a page is only drawn when it comes near the screen, so a long PDF
// opens as fast as a short one.
function PdfView({
  data,
  zoom,
  onError,
}: {
  data: Blob;
  zoom: number;
  onError: (message: string) => void;
}) {
  const { t } = useLanguage();
  const [boxRef, box] = useBoxSize<HTMLDivElement>();
  const onScroll = useKeepCenter(boxRef, zoom);
  const [pdf, setPdf] = useState<PDFDocumentProxy | null>(null);
  const [ratios, setRatios] = useState<number[]>([]); // height / width per page

  useEffect(() => {
    let cancelled = false;
    let task: { destroy: () => Promise<void> } | null = null;
    (async () => {
      try {
        const pdfjs = await loadPdfJs();
        const bytes = new Uint8Array(await data.arrayBuffer());
        if (cancelled) return;
        const loading = pdfjs.getDocument({ data: bytes });
        task = loading;
        const doc = await loading.promise;
        if (cancelled) return;
        const first = (await doc.getPage(1)).getViewport({ scale: 1 });
        const r = first.height / first.width;
        setRatios(Array.from({ length: doc.numPages }, () => r));
        setPdf(doc);
      } catch (err) {
        if (!cancelled) onError(errText(err, t("viewer.failed")));
      }
    })();
    return () => {
      cancelled = true;
      void task?.destroy();
    };
  }, [data, onError, t]);

  const setRatio = useCallback((index: number, ratio: number) => {
    setRatios((prev) => {
      if (Math.abs((prev[index] ?? 0) - ratio) < 1e-3) return prev;
      const next = [...prev];
      next[index] = ratio;
      return next;
    });
  }, []);

  const fitWidth = Math.max(0, Math.min(box.width - 32, 1000));
  const pageWidth = Math.round(fitWidth * zoom);

  return (
    <div ref={boxRef} dir="ltr" onScroll={onScroll} className="absolute inset-0 overflow-auto">
      {!pdf || pageWidth === 0 ? (
        <div className="flex h-full items-center justify-center">
          <Loader2 className="h-6 w-6 animate-spin text-muted-foreground" />
        </div>
      ) : (
        <div className="flex flex-col items-center gap-3 p-4" style={{ minWidth: pageWidth + 32 }}>
          {ratios.map((ratio, i) => (
            <PdfPage
              key={i}
              pdf={pdf}
              index={i}
              width={pageWidth}
              ratio={ratio}
              root={boxRef.current}
              onRatio={setRatio}
              label={t("viewer.page")
                .replace("{n}", String(i + 1))
                .replace("{total}", String(ratios.length))}
            />
          ))}
        </div>
      )}
    </div>
  );
}

function PdfPage({
  pdf,
  index,
  width,
  ratio,
  root,
  onRatio,
  label,
}: {
  pdf: PDFDocumentProxy;
  index: number;
  width: number;
  ratio: number;
  root: HTMLElement | null;
  onRatio: (index: number, ratio: number) => void;
  label: string;
}) {
  const holderRef = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const [near, setNear] = useState(false);
  const [drawn, setDrawn] = useState(false);

  useEffect(() => {
    const el = holderRef.current;
    if (!el) return;
    const io = new IntersectionObserver(([entry]) => setNear(entry.isIntersecting), {
      root,
      rootMargin: "800px 0px",
    });
    io.observe(el);
    return () => io.disconnect();
  }, [root]);

  // Drawn at the shown size (sharp on high-density screens, capped so a big
  // zoom doesn't make huge canvases), and again when the zoom settles.
  useEffect(() => {
    if (!near) return;
    let task: RenderTask | null = null;
    let cancelled = false;
    const timer = setTimeout(async () => {
      try {
        const page = await pdf.getPage(index + 1);
        if (cancelled) return;
        const base = page.getViewport({ scale: 1 });
        onRatio(index, base.height / base.width);
        const dpr = Math.min(window.devicePixelRatio || 1, 2);
        const scale = Math.min((width * dpr) / base.width, 4096 / base.width);
        const viewport = page.getViewport({ scale });
        const canvas = canvasRef.current;
        if (!canvas) return;
        const off = document.createElement("canvas");
        off.width = Math.ceil(viewport.width);
        off.height = Math.ceil(viewport.height);
        task = page.render({ canvas: off, viewport });
        await task.promise;
        if (cancelled) return;
        // Swapped in only when finished, so zooming never flashes a blank page.
        canvas.width = off.width;
        canvas.height = off.height;
        canvas.getContext("2d")?.drawImage(off, 0, 0);
        setDrawn(true);
      } catch {
        // Cancelled by a newer zoom, or the viewer closed.
      }
    }, 120);
    return () => {
      cancelled = true;
      clearTimeout(timer);
      task?.cancel();
    };
  }, [near, pdf, index, width, onRatio]);

  return (
    <div
      ref={holderRef}
      className="relative shrink-0 bg-white shadow-md"
      style={{ width, height: Math.round(width * ratio) }}
      aria-label={label}
    >
      <canvas ref={canvasRef} className="block h-full w-full" />
      {!drawn && (
        <div className="absolute inset-0 flex items-center justify-center">
          <Loader2 className="h-5 w-5 animate-spin text-muted-foreground" />
        </div>
      )}
    </div>
  );
}
