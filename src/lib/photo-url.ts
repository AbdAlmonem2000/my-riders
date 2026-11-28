// Photo links are pasted as-is from wherever the company keeps them. A
// Google Drive *share* link ("…/file/d/<id>/view", "…open?id=<id>") points at
// Drive's viewer page, not the image itself, so an <img> can't render it —
// it's rewritten to Drive's direct thumbnail endpoint. Every other link is
// returned unchanged.
export function displayablePhotoUrl(url: string): string {
  const trimmed = url.trim();
  if (!/drive\.google\.com/i.test(trimmed)) return trimmed;
  const byPath = /\/file\/d\/([\w-]+)/.exec(trimmed);
  const byQuery = /[?&]id=([\w-]+)/.exec(trimmed);
  const fileId = byPath?.[1] ?? byQuery?.[1];
  return fileId ? `https://drive.google.com/thumbnail?id=${fileId}&sz=w1000` : trimmed;
}
