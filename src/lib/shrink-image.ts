// Shrinks a large phone photo (JPG/PNG over 1 MB) before it's uploaded: at
// most 2400px on its long side, saved as JPEG — still sharp enough to read a
// card or a form, and usually a fraction of the size, so it uploads much
// faster. PDFs, small images, and anything that fails to shrink are uploaded
// exactly as they are.
const MAX_SIDE = 2400;
const MIN_BYTES = 1024 * 1024;

export async function shrinkImageForUpload(file: File): Promise<File> {
  if (!/^image\/(jpeg|png)$/.test(file.type) || file.size < MIN_BYTES) return file;
  try {
    const bitmap = await createImageBitmap(file);
    const scale = Math.min(1, MAX_SIDE / Math.max(bitmap.width, bitmap.height));
    const w = Math.round(bitmap.width * scale);
    const h = Math.round(bitmap.height * scale);
    const canvas = document.createElement("canvas");
    canvas.width = w;
    canvas.height = h;
    const ctx = canvas.getContext("2d");
    if (!ctx) return file;
    // White under any transparent PNG areas (JPEG has no transparency).
    ctx.fillStyle = "#fff";
    ctx.fillRect(0, 0, w, h);
    ctx.drawImage(bitmap, 0, 0, w, h);
    bitmap.close();
    const blob = await new Promise<Blob | null>((resolve) =>
      canvas.toBlob(resolve, "image/jpeg", 0.85),
    );
    if (!blob || blob.size >= file.size) return file;
    const name = file.name.replace(/\.[a-zA-Z0-9]+$/, "") + ".jpg";
    return new File([blob], name, { type: "image/jpeg" });
  } catch {
    return file;
  }
}
