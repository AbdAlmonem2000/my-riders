// Builds a small JPEG thumbnail (as a data URL) of an uploaded document —
// the first page of a PDF, or a scaled-down copy of an image — so every
// document can show a preview. Browser-only; pdf.js is loaded on demand.

type PdfJs = typeof import("pdfjs-dist");

let pdfjsPromise: Promise<PdfJs> | null = null;

export function loadPdfJs(): Promise<PdfJs> {
  // Browser-only — the constant check keeps pdf.js out of the server bundle.
  if (import.meta.env.SSR) return Promise.reject(new Error("pdf thumbnails are browser-only"));
  pdfjsPromise ??= Promise.all([
    import("pdfjs-dist"),
    import("pdfjs-dist/build/pdf.worker.min.mjs?url"),
  ]).then(([lib, worker]) => {
    lib.GlobalWorkerOptions.workerSrc = worker.default;
    return lib;
  });
  return pdfjsPromise;
}

const THUMB_WIDTH = 480;

export const PDF_FILE = /\.pdf$/i;
export const IMAGE_FILE = /\.(jpe?g|png|webp|gif|bmp)$/i;

async function pdfThumbnail(url: string): Promise<string> {
  const pdfjs = await loadPdfJs();
  const task = pdfjs.getDocument({ url });
  try {
    const pdf = await task.promise;
    const page = await pdf.getPage(1);
    const base = page.getViewport({ scale: 1 });
    const viewport = page.getViewport({ scale: THUMB_WIDTH / base.width });
    const canvas = document.createElement("canvas");
    canvas.width = Math.ceil(viewport.width);
    canvas.height = Math.ceil(viewport.height);
    await page.render({ canvas, viewport }).promise;
    return canvas.toDataURL("image/jpeg", 0.8);
  } finally {
    await task.destroy();
  }
}

async function imageThumbnail(url: string): Promise<string> {
  const res = await fetch(url);
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  const bitmap = await createImageBitmap(await res.blob());
  try {
    const scale = Math.min(1, THUMB_WIDTH / bitmap.width);
    const canvas = document.createElement("canvas");
    canvas.width = Math.max(1, Math.round(bitmap.width * scale));
    canvas.height = Math.max(1, Math.round(bitmap.height * scale));
    const ctx = canvas.getContext("2d");
    if (!ctx) throw new Error("no canvas");
    ctx.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
    return canvas.toDataURL("image/jpeg", 0.8);
  } finally {
    bitmap.close();
  }
}

/** null when the file type has no preview (the caller shows an icon). */
export async function makeDocThumbnail(fileName: string, url: string): Promise<string | null> {
  if (PDF_FILE.test(fileName)) return pdfThumbnail(url);
  if (IMAGE_FILE.test(fileName)) return imageThumbnail(url);
  return null;
}

export function hasDocThumbnail(fileName: string): boolean {
  return PDF_FILE.test(fileName) || IMAGE_FILE.test(fileName);
}
