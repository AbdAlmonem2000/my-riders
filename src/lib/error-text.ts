import { isNetworkErrorMessage } from "./retry-fetch";

// Surface *something* useful whatever shape the failure arrives in — a plain
// Error, a serverFn wrapper, a swallowed gateway 500, an abort/timeout.
export function errText(err: unknown, fallback: string): string {
  let msg: string | null = null;
  if (err instanceof Error && err.message) msg = err.message;
  else if (typeof err === "string" && err) msg = err;
  else if (err && typeof err === "object") {
    const m = (err as { message?: unknown }).message;
    if (typeof m === "string" && m) msg = m;
  }
  // A server crash comes back as a whole HTML error page — never dump that
  // markup into a toast; the caller's own message says what failed.
  if (!msg || /<\/?(html|head|body|!doctype)/i.test(msg)) return fallback;
  // "Failed to fetch" and the like (already retried) mean nothing to the
  // user — the caller's own message says what didn't save.
  if (isNetworkErrorMessage(msg)) return fallback;
  return msg;
}
