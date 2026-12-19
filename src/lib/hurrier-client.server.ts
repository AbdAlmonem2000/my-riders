// The only file that talks to HungerStation Partner Center
// (partner-center-app-sa.usehurrier.com). Everything else (the page, the
// database, the permissions) goes through the functions below.
//
// How Partner Center signs in (taken from its web app):
//   POST /v1/login               {email, password} → {flow_id, channel} when
//                                 a code is emailed, else {expires_at}
//   POST /v1/login/otp/validate  {flow_id, code}   → {expires_at}
//   POST /v1/login/otp/trigger   {flow_id}         → sends a new code
//   POST /v1/auth/refresh        (cookies only)    → {expires_at}
// The session itself lives in cookies the API sets, which we keep and send
// back like a browser would.
//
// Data:
//   GET /v1/me                                                → partners[]
//   GET /v1/partners/{id}/rider-performance/monitoring/riders  (paged)
//   GET /v1/partners/{id}/rider-performance/monitoring/summary
//
// Every failure is a HurrierError whose code the server functions turn
// into the Arabic message the admin sees.

export type HurrierErrorCode =
  | "bad_credentials"
  | "bad_code"
  | "code_expired"
  | "session_expired"
  | "unreachable"
  | "not_configured";

export class HurrierError extends Error {
  constructor(
    public code: HurrierErrorCode,
    // What Partner Center said (its error code / HTTP status), shown next
    // to the Arabic message so a failure can be told apart.
    public detail?: string,
  ) {
    super(detail ? `${code}: ${detail}` : code);
  }
}

type Cookies = Record<string, string>;

export interface HurrierSession {
  cookies: Cookies;
  // ms since epoch; null when Partner Center didn't say.
  expiresAt: number | null;
  partnerIds?: number[];
  [k: string]: unknown;
}

export interface HurrierPending {
  flowId: string;
  cookies: Cookies;
  [k: string]: unknown;
}

// Partner Center's own rider statuses, kept as they are.
export const HURRIER_STATUSES = [
  "working",
  "ready",
  "late",
  "break",
  "starting",
  "ending",
  "available",
  "temp_not_working",
  "not_working",
] as const;

export interface HurrierLiveRider {
  externalId: string;
  name: string | null;
  // Partner Center's employee id = riders.id_number in our roster.
  idNumber: string | null;
  status: string;
  statusLabel: string | null;
  metrics: Record<string, number | string | null>;
}

export interface HurrierSummary {
  checked_in: number | null;
  checked_in_late: number | null;
  not_checked_in: number | null;
  on_break: number | null;
  orders_total: number | null;
  orders_completed: number | null;
  orders_canceled: number | null;
  utilization_rate: number | null;
  acceptance_rate: number | null;
}

const API = "https://partner-center-app-sa.usehurrier.com";
const WEB = "https://partnercenter-sa.usehurrier.com";
const PAGE_SIZE = 50;
const MAX_PAGES = 60;
// Refresh a bit before the session runs out.
const REFRESH_MARGIN_MS = 2 * 60_000;

// ---------------------------------------------------------------------------
// HTTP with a cookie jar

function readSetCookies(headers: Headers): string[] {
  const h = headers as Headers & { getSetCookie?: () => string[] };
  if (typeof h.getSetCookie === "function") return h.getSetCookie();
  const raw = headers.get("set-cookie");
  // Split on the commas between cookies, not the ones inside Expires=.
  return raw ? raw.split(/,(?=\s*[^;,=\s]+=)/) : [];
}

function mergeCookies(jar: Cookies, headers: Headers): Cookies {
  const out = { ...jar };
  for (const line of readSetCookies(headers)) {
    const [pair, ...attrs] = line.split(";");
    const eq = pair.indexOf("=");
    if (eq <= 0) continue;
    const name = pair.slice(0, eq).trim();
    const value = pair.slice(eq + 1).trim();
    const gone =
      value === "" ||
      attrs.some((a) => {
        const [k, v] = a.split("=").map((s) => s.trim().toLowerCase());
        if (k === "max-age") return Number(v) <= 0;
        if (k === "expires") return Date.parse(v ?? "") < Date.now();
        return false;
      });
    if (gone) delete out[name];
    else out[name] = value;
  }
  return out;
}

interface CallResult {
  status: number;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  data: any;
  cookies: Cookies;
}

async function call(
  path: string,
  opts: { method?: "GET" | "POST"; body?: unknown; cookies?: Cookies } = {},
): Promise<CallResult> {
  const jar = opts.cookies ?? {};
  const headers: Record<string, string> = {
    Accept: "application/json",
    "Accept-Language": "ar,en;q=0.8",
    Origin: WEB,
    Referer: `${WEB}/`,
    "User-Agent":
      "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36",
  };
  const cookieHeader = Object.entries(jar)
    .map(([k, v]) => `${k}=${v}`)
    .join("; ");
  if (cookieHeader) headers.Cookie = cookieHeader;
  // The web app also sends a readable access_token cookie as a bearer.
  if (jar.access_token) headers.Authorization = `Bearer ${jar.access_token}`;
  if (opts.body !== undefined) headers["Content-Type"] = "application/json";

  let res: Response;
  try {
    res = await fetch(`${API}${path}`, {
      method: opts.method ?? "GET",
      headers,
      body: opts.body !== undefined ? JSON.stringify(opts.body) : undefined,
      redirect: "manual",
    });
  } catch (err) {
    throw new HurrierError("unreachable", `${path}: ${(err as Error).message}`);
  }
  const text = await res.text();
  let data: unknown = null;
  try {
    data = text ? JSON.parse(text) : null;
  } catch {
    data = null;
  }
  // Blocked or down (a Cloudflare page, 5xx, rate limit): nothing to fix
  // on our side but to try again later.
  if (res.status >= 500 || res.status === 429 || (res.status >= 300 && res.status < 400)) {
    console.error(`[hurrier] ${path} → ${res.status}`);
    throw new HurrierError("unreachable", `${path} ${res.status}`);
  }
  if (res.status === 403 && data === null) {
    console.error(`[hurrier] ${path} → 403 (non-JSON, likely blocked)`);
    throw new HurrierError("unreachable", `${path} 403`);
  }
  return { status: res.status, data, cookies: mergeCookies(jar, res.headers) };
}

const errorCode = (data: unknown): string =>
  typeof (data as { code?: unknown } | null)?.code === "string"
    ? (data as { code: string }).code
    : "";

function parseExpiry(v: unknown): number | null {
  if (typeof v === "number" && Number.isFinite(v)) return v < 1e12 ? v * 1000 : v;
  if (typeof v === "string") {
    const n = Date.parse(v);
    return Number.isFinite(n) ? n : null;
  }
  return null;
}

// ---------------------------------------------------------------------------
// Sign-in

// Email + password. Partner Center then emails a verification code, so
// this normally returns `pending`; `session` only if no code was asked for.
export async function startLogin(
  email: string,
  password: string,
): Promise<{ pending: HurrierPending } | { session: HurrierSession }> {
  const r = await call("/v1/login", { method: "POST", body: { email, password } });
  if (r.status >= 400) {
    const c = errorCode(r.data);
    console.error(`[hurrier] login → ${r.status} ${c}`);
    if (c === "INVALID_CREDENTIALS") throw new HurrierError("bad_credentials", c);
    throw new HurrierError("unreachable", `${r.status}${c ? ` ${c}` : ""}`);
  }
  const flowId = r.data?.flow_id;
  if (typeof flowId === "string" && flowId) {
    return { pending: { flowId, cookies: r.cookies } };
  }
  return { session: { cookies: r.cookies, expiresAt: parseExpiry(r.data?.expires_at) } };
}

export async function verifyCode(
  _email: string,
  _password: string,
  pending: HurrierPending,
  code: string,
): Promise<HurrierSession> {
  const r = await call("/v1/login/otp/validate", {
    method: "POST",
    body: { flow_id: pending.flowId, code },
    cookies: pending.cookies,
  });
  if (r.status >= 400) {
    const c = errorCode(r.data);
    console.error(`[hurrier] otp/validate → ${r.status} ${c}`);
    if (/EXPIRED/i.test(c)) throw new HurrierError("code_expired", c);
    throw new HurrierError("bad_code", c);
  }
  return { cookies: r.cookies, expiresAt: parseExpiry(r.data?.expires_at) };
}

// A new code for the same login; if that login has expired on their side,
// start over with the same email + password (which also emails a code).
export async function resendCode(
  email: string,
  password: string,
  pending: HurrierPending,
): Promise<HurrierPending> {
  const r = await call("/v1/login/otp/trigger", {
    method: "POST",
    body: { flow_id: pending.flowId },
    cookies: pending.cookies,
  });
  if (r.status < 400) return { ...pending, cookies: r.cookies };
  console.error(`[hurrier] otp/trigger → ${r.status} ${errorCode(r.data)}`);
  const fresh = await startLogin(email, password);
  if ("pending" in fresh) return fresh.pending;
  throw new HurrierError("code_expired");
}

async function doRefresh(session: HurrierSession): Promise<HurrierSession> {
  const r = await call("/v1/auth/refresh", { method: "POST", cookies: session.cookies });
  if (r.status >= 400) {
    console.error(`[hurrier] auth/refresh → ${r.status} ${errorCode(r.data)}`);
    throw new HurrierError("session_expired", String(r.status));
  }
  return { ...session, cookies: r.cookies, expiresAt: parseExpiry(r.data?.expires_at) };
}

// Returns a usable session (refreshed if it is about to run out), or throws
// session_expired when only a new code will do. Returns the same object
// when nothing changed.
export async function refreshSession(session: HurrierSession): Promise<HurrierSession> {
  if (!session?.cookies) throw new HurrierError("session_expired", "no cookies");
  if (session.expiresAt && session.expiresAt - Date.now() > REFRESH_MARGIN_MS) return session;
  return doRefresh(session);
}

// ---------------------------------------------------------------------------
// Data

// GET with one retry after a refresh if the session was rejected.
async function getAuthed(
  path: string,
  state: { session: HurrierSession; refreshed: boolean },
): Promise<CallResult> {
  let r = await call(path, { cookies: state.session.cookies });
  if (r.status === 401 && !state.refreshed) {
    state.session = await doRefresh(state.session);
    state.refreshed = true;
    r = await call(path, { cookies: state.session.cookies });
  }
  if (r.status === 401) throw new HurrierError("session_expired", path);
  // Cookies may be rotated on any response.
  state.session = { ...state.session, cookies: r.cookies };
  if (r.status >= 400) {
    console.error(`[hurrier] ${path} → ${r.status} ${errorCode(r.data)}`);
    throw new HurrierError("unreachable", `${path} ${r.status}`);
  }
  return r;
}

const num = (v: unknown): number | null => (typeof v === "number" && Number.isFinite(v) ? v : null);
const str = (v: unknown): string | null => (typeof v === "string" && v.trim() ? v : null);

// eslint-disable-next-line @typescript-eslint/no-explicit-any
function mapRider(x: any): HurrierLiveRider | null {
  const info = x?.rider_info ?? {};
  const id = info.employee_id;
  if (id === undefined || id === null || id === "") return null;
  const status = str(x?.status) ?? "other";
  const meta = x?.status_metadata ?? null;
  return {
    externalId: String(id),
    name: str(info.name),
    idNumber: String(id),
    status,
    statusLabel: null,
    metrics: {
      utr: num(x?.performance?.utr),
      acceptance_rate: num(x?.performance?.acceptance_rate),
      wallet_balance: num(info.wallet_balance),
      vehicle: str(info.vehicle?.name),
      phone: str(info.phone_number),
      shift_started_at: str(x?.shift_info?.active_shift_started_at),
      shift_ended_at: str(x?.shift_info?.active_shift_ended_at),
      break_reason: str(meta?.reason),
      break_by: str(meta?.performed_by),
    },
  };
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
function mapSummary(s: any): HurrierSummary {
  return {
    checked_in: num(s?.workers?.checked_in),
    checked_in_late: num(s?.workers?.checked_in_late),
    not_checked_in: num(s?.workers?.not_checked_in),
    on_break: num(s?.workers?.workers_on_break),
    orders_total: num(s?.orders?.total),
    orders_completed: num(s?.orders?.completed),
    orders_canceled: num(s?.orders?.canceled),
    utilization_rate: num(s?.utilization_rate),
    acceptance_rate: num(s?.acceptance_rate),
  };
}

export async function fetchLiveRiders(session: HurrierSession): Promise<{
  riders: HurrierLiveRider[];
  summary: HurrierSummary | null;
  session: HurrierSession;
}> {
  const state = { session, refreshed: false };

  let partnerIds = session.partnerIds;
  if (!partnerIds || partnerIds.length === 0) {
    const me = await getAuthed("/v1/me", state);
    partnerIds = ((me.data?.partners ?? []) as { id?: unknown }[])
      .map((p) => Number(p.id))
      .filter((n) => Number.isFinite(n));
    if (partnerIds.length === 0) throw new HurrierError("unreachable", "no partners on account");
    state.session = { ...state.session, partnerIds };
  }

  const byId = new Map<string, HurrierLiveRider>();
  let summary: HurrierSummary | null = null;
  for (const pid of partnerIds) {
    for (let page = 0; page < MAX_PAGES; page++) {
      const q = new URLSearchParams({
        page: String(page),
        size: String(PAGE_SIZE),
        sort_by: "rider_name",
        sort_direction: "asc",
      });
      const r = await getAuthed(
        `/v1/partners/${pid}/rider-performance/monitoring/riders?${q}`,
        state,
      );
      for (const x of (r.data?.content ?? []) as unknown[]) {
        const rider = mapRider(x);
        if (rider) byId.set(rider.externalId, rider);
      }
      const total = Number(r.data?.total_pages ?? 0);
      if (r.data?.is_last === true || page + 1 >= total || !r.data?.content?.length) break;
    }
    if (!summary) {
      const s = await getAuthed(`/v1/partners/${pid}/rider-performance/monitoring/summary`, state);
      summary = mapSummary(s.data);
    }
  }
  return { riders: [...byId.values()], summary, session: state.session };
}
