// What the tool on the company's PC writes to looker_sync_requests.progress
// while a pull runs (see looker-sync/sync.mjs).
export interface SyncProgress {
  total: number;
  dates: string[];
  done: string[];
  failed: { date: string; error: string }[];
  current: string | null;
  step: number;
  steps: number;
  startedAt: string;
  dayStartedAt: string | null;
  updatedAt?: string;
}

export function isProgress(p: unknown): p is SyncProgress {
  const x = p as SyncProgress | null;
  return !!x && typeof x.total === "number" && Array.isArray(x.dates) && Array.isArray(x.done);
}

// Days of the pull that didn't finish (failed or never reached), in order.
export function missingDays(p: SyncProgress) {
  const done = new Set(p.done);
  return [...p.dates].filter((d) => !done.has(d)).sort();
}

// "09/12" — the pulls are always within one or two months.
export function shortDay(iso: string) {
  return `${iso.slice(8, 10)}/${iso.slice(5, 7)}`;
}
