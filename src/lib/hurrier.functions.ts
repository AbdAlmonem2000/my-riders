import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { requireSupabaseAuth } from "@/integrations/supabase/auth-middleware";
import { zodInput } from "@/lib/zod-input";
import type { HurrierPending, HurrierSession } from "@/lib/hurrier-client.server";

// "مباشر" (Live) page: each company links its own HungerStation Partner
// Center account (email + password, then an emailed code) and the riders'
// live numbers are pulled into hurrier_live_riders, which every open page
// receives through Supabase Realtime.
//
// Pulls are driven by the people looking at the page: while it is open it
// asks for a pull every minute, and the server only actually pulls when the
// data is older than STALE_MS and no other pull is running — so one
// company's viewers never hit Partner Center more than once a minute.

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Db = any;

const STALE_MS = 60_000;
// A pull that died mid-way frees its lock after this long.
const SYNC_LOCK_MS = 90_000;
// The emailed code is only good for a while; the pending login is dropped
// after this so "resend" starts over instead of reusing a dead challenge.
const PENDING_TTL_MS = 15 * 60_000;

interface StoredSecrets {
  email: string;
  password: string;
  session?: HurrierSession;
  pending?: {
    email: string;
    password: string;
    state: HurrierPending;
    createdAt: number;
  };
}

const ERROR_TEXT: Record<string, string> = {
  bad_credentials: "بيانات الدخول غير صحيحة",
  bad_code: "الكود غير صحيح",
  code_expired: "انتهت صلاحية الكود",
  session_expired: "انتهت جلسة الربط — أعد إدخال الكود",
  unreachable: "تعذر الاتصال بالنظام المباشر",
  not_configured: "الربط المباشر غير مُهيّأ على الخادم",
};

async function hurrierMessage(err: unknown): Promise<string> {
  const { HurrierError } = await import("@/lib/hurrier-client.server");
  if (err instanceof HurrierError) {
    const text = ERROR_TEXT[err.code] ?? ERROR_TEXT.unreachable;
    return err.detail && err.code !== "session_expired" ? `${text} (${err.detail})` : text;
  }
  console.error("[hurrier] unexpected", err);
  return `${ERROR_TEXT.unreachable} (${(err as Error)?.message ?? "?"})`;
}

async function admin(): Promise<Db> {
  const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
  return supabaseAdmin as Db;
}

// The caller's company, checked active. `adminOnly` for linking/unlinking;
// otherwise any member who can see riders (staff see only their own riders,
// enforced by the table's policies, not here).
async function resolveLiveCompany(
  supabase: Db,
  userId: string,
  adminOnly: boolean,
): Promise<{ companyId: string; isAdmin: boolean }> {
  const [{ data: companyId }, { data: role }, { data: ridersAccess }] = await Promise.all([
    supabase.rpc("get_member_company", { _user_id: userId }),
    supabase.rpc("get_member_role", { _user_id: userId }),
    supabase.rpc("get_member_riders_access", { _user_id: userId }),
  ]);
  if (!companyId) throw new Error("هذا الحساب غير مرتبط بشركة");
  const { data: isActive } = await supabase.rpc("is_company_active", { _company_id: companyId });
  if (!isActive) {
    throw new Error("هذا الحساب موقوف مؤقتًا من قبل الإدارة، تواصل معهم لإعادة التفعيل");
  }
  const isAdmin = role === "admin";
  if (adminOnly && !isAdmin) throw new Error("غير مصرح: ربط المباشر للأدمن فقط");
  if (!isAdmin && ridersAccess !== "view" && ridersAccess !== "full") {
    throw new Error("غير مصرح");
  }
  return { companyId: companyId as string, isAdmin };
}

async function readSecrets(db: Db, companyId: string): Promise<StoredSecrets | null> {
  const { data, error } = await db
    .from("hurrier_connection_secrets")
    .select("payload")
    .eq("company_id", companyId)
    .maybeSingle();
  if (error) throw new Error(error.message);
  if (!data) return null;
  const { decryptJson } = await import("@/lib/hurrier-crypto.server");
  return decryptJson<StoredSecrets>(data.payload);
}

async function writeSecrets(db: Db, companyId: string, secrets: StoredSecrets) {
  const { encryptJson } = await import("@/lib/hurrier-crypto.server");
  const { error } = await db.from("hurrier_connection_secrets").upsert({
    company_id: companyId,
    payload: await encryptJson(secrets),
    updated_at: new Date().toISOString(),
  });
  if (error) throw new Error(error.message);
}

async function setStatus(
  db: Db,
  companyId: string,
  status: "connected" | "needs_reauth" | "error",
  lastError: string | null,
) {
  await db
    .from("hurrier_connections")
    .update({ status, last_error: lastError, updated_at: new Date().toISOString() })
    .eq("company_id", companyId);
}

// One pull: refresh the session if needed, fetch the riders, replace the
// company's rows. Holds the row lock (sync_started_at) for its duration.
async function runSync(db: Db, companyId: string, force: boolean): Promise<boolean> {
  const now = Date.now();
  const iso = (ms: number) => `"${new Date(ms).toISOString()}"`;
  const notRunning = `or(sync_started_at.is.null,sync_started_at.lt.${iso(now - SYNC_LOCK_MS)})`;
  const stale = `or(last_synced_at.is.null,last_synced_at.lt.${iso(now - STALE_MS)})`;
  const { data: locked, error: lockErr } = await db
    .from("hurrier_connections")
    .update({ sync_started_at: new Date(now).toISOString() })
    .eq("company_id", companyId)
    .in("status", ["connected", "error"])
    .or(force ? `and(${notRunning})` : `and(${notRunning},${stale})`)
    .select("company_id");
  if (lockErr) throw new Error(lockErr.message);
  if (!locked || locked.length === 0) return false;

  const client = await import("@/lib/hurrier-client.server");
  try {
    const secrets = await readSecrets(db, companyId);
    if (!secrets?.session) throw new client.HurrierError("session_expired");
    const fresh = await client.refreshSession(secrets.session);
    const { riders, summary, session } = await client.fetchLiveRiders(fresh);
    // Cookies may have been rotated during the pull; keep the latest.
    await writeSecrets(db, companyId, { ...secrets, session });

    // Match to our roster: Partner Center's employee id is riders.id_number.
    const { data: roster, error: rosterErr } = await db
      .from("riders")
      .select("id, id_number")
      .eq("company_id", companyId)
      .not("id_number", "is", null);
    if (rosterErr) throw new Error(rosterErr.message);
    const byIdNumber = new Map<string, string>();
    for (const r of roster ?? []) {
      const key = String(r.id_number ?? "").trim();
      if (key) byIdNumber.set(key, r.id);
    }

    const stamp = new Date().toISOString();
    const rows = riders.map((r) => ({
      company_id: companyId,
      external_id: r.externalId,
      rider_id:
        byIdNumber.get((r.idNumber ?? "").trim()) ?? byIdNumber.get(r.externalId.trim()) ?? null,
      rider_name: r.name,
      status: r.status,
      status_label: r.statusLabel,
      metrics: r.metrics,
      updated_at: stamp,
    }));
    for (let i = 0; i < rows.length; i += 500) {
      const { error } = await db.from("hurrier_live_riders").upsert(rows.slice(i, i + 500));
      if (error) throw new Error(error.message);
    }
    // Riders no longer reported are removed.
    const { error: delErr } = await db
      .from("hurrier_live_riders")
      .delete()
      .eq("company_id", companyId)
      .lt("updated_at", stamp);
    if (delErr) throw new Error(delErr.message);

    await db
      .from("hurrier_connections")
      .update({
        status: "connected",
        last_error: null,
        last_synced_at: stamp,
        sync_started_at: null,
        summary,
        updated_at: stamp,
      })
      .eq("company_id", companyId);
    return true;
  } catch (err) {
    const expired = err instanceof client.HurrierError && err.code === "session_expired";
    await setStatus(db, companyId, expired ? "needs_reauth" : "error", await hurrierMessage(err));
    await db
      .from("hurrier_connections")
      .update({ sync_started_at: null })
      .eq("company_id", companyId);
    throw new Error(await hurrierMessage(err));
  }
}

// ---------------------------------------------------------------------------

export const getHurrierConnection = createServerFn({ method: "GET" })
  .middleware([requireSupabaseAuth])
  .handler(async ({ context }) => {
    const { companyId } = await resolveLiveCompany(context.supabase, context.userId, true);
    const db = await admin();
    const { data, error } = await db
      .from("hurrier_connections")
      .select("email, status, last_error, last_synced_at, summary")
      .eq("company_id", companyId)
      .maybeSingle();
    if (error) throw new Error(error.message);
    const secrets = await readSecrets(db, companyId).catch(() => null);
    const pendingAlive =
      !!secrets?.pending && Date.now() - secrets.pending.createdAt < PENDING_TTL_MS;
    return {
      connection: data
        ? {
            email: data.email as string,
            status: data.status as "pending_code" | "connected" | "needs_reauth" | "error",
            lastError: (data.last_error as string | null) ?? null,
            lastSyncedAt: (data.last_synced_at as string | null) ?? null,
            summary: (data.summary as Record<string, number | null> | null) ?? null,
          }
        : null,
      // A login waiting for its code (e.g. the modal was closed mid-way).
      pendingEmail: pendingAlive ? secrets!.pending!.email : null,
    };
  });

// Step 1: email + password. Partner Center emails a code.
export const hurrierConnectStart = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator(
    zodInput(
      z.object({
        email: z.string().trim().email("البريد الإلكتروني غير صحيح").max(200),
        password: z.string().min(1, "اكتب كلمة المرور").max(200),
      }),
    ),
  )
  .handler(async ({ data, context }) => {
    const { companyId } = await resolveLiveCompany(context.supabase, context.userId, true);
    const db = await admin();
    const client = await import("@/lib/hurrier-client.server");
    let result;
    try {
      result = await client.startLogin(data.email, data.password);
    } catch (err) {
      throw new Error(await hurrierMessage(err));
    }
    const existing = await readSecrets(db, companyId).catch(() => null);
    if ("session" in result) {
      await finishConnect(db, companyId, context.userId, data.email, data.password, result.session);
      return { needsCode: false };
    }
    // The current link (if any) keeps working until the new one is confirmed.
    await writeSecrets(db, companyId, {
      email: existing?.email ?? data.email,
      password: existing?.password ?? data.password,
      session: existing?.session,
      pending: {
        email: data.email,
        password: data.password,
        state: result.pending,
        createdAt: Date.now(),
      },
    });
    return { needsCode: true };
  });

async function finishConnect(
  db: Db,
  companyId: string,
  userId: string,
  email: string,
  password: string,
  session: HurrierSession,
) {
  await writeSecrets(db, companyId, { email, password, session });
  const { data: before } = await db
    .from("hurrier_connections")
    .select("email")
    .eq("company_id", companyId)
    .maybeSingle();
  const stamp = new Date().toISOString();
  const { error } = await db.from("hurrier_connections").upsert({
    company_id: companyId,
    email,
    status: "connected",
    last_error: null,
    sync_started_at: null,
    connected_by: userId,
    updated_at: stamp,
  });
  if (error) throw new Error(error.message);
  // A different account: the old account's riders must not linger.
  if (before && before.email.toLowerCase() !== email.toLowerCase()) {
    await db.from("hurrier_live_riders").delete().eq("company_id", companyId);
    await db
      .from("hurrier_connections")
      .update({ last_synced_at: null })
      .eq("company_id", companyId);
  }
  // First pull right away; a failure here doesn't undo the link.
  await runSync(db, companyId, true).catch(() => undefined);
}

// Step 2: the emailed code.
export const hurrierConnectVerify = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator(zodInput(z.object({ code: z.string().trim().min(1, "اكتب الكود").max(20) })))
  .handler(async ({ data, context }) => {
    const { companyId } = await resolveLiveCompany(context.supabase, context.userId, true);
    const db = await admin();
    const secrets = await readSecrets(db, companyId);
    const pending = secrets?.pending;
    if (!pending || Date.now() - pending.createdAt > PENDING_TTL_MS) {
      throw new Error(ERROR_TEXT.code_expired);
    }
    const client = await import("@/lib/hurrier-client.server");
    let session;
    try {
      session = await client.verifyCode(pending.email, pending.password, pending.state, data.code);
    } catch (err) {
      throw new Error(await hurrierMessage(err));
    }
    await finishConnect(db, companyId, context.userId, pending.email, pending.password, session);
    return { ok: true };
  });

// "Resend code" — and the way back in after the session ended
// (needs_reauth): with no pending login it starts one with the saved login.
export const hurrierResendCode = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .handler(async ({ context }) => {
    const { companyId } = await resolveLiveCompany(context.supabase, context.userId, true);
    const db = await admin();
    const secrets = await readSecrets(db, companyId);
    if (!secrets) throw new Error("لا يوجد حساب مربوط — أدخل البريد الإلكتروني وكلمة المرور");
    const client = await import("@/lib/hurrier-client.server");
    const pending = secrets.pending;
    try {
      if (pending && Date.now() - pending.createdAt < PENDING_TTL_MS) {
        const state = await client.resendCode(pending.email, pending.password, pending.state);
        await writeSecrets(db, companyId, {
          ...secrets,
          pending: { ...pending, state, createdAt: Date.now() },
        });
        return { needsCode: true, email: pending.email };
      }
      const result = await client.startLogin(secrets.email, secrets.password);
      if ("session" in result) {
        await finishConnect(
          db,
          companyId,
          context.userId,
          secrets.email,
          secrets.password,
          result.session,
        );
        return { needsCode: false, email: secrets.email };
      }
      await writeSecrets(db, companyId, {
        ...secrets,
        pending: {
          email: secrets.email,
          password: secrets.password,
          state: result.pending,
          createdAt: Date.now(),
        },
      });
      return { needsCode: true, email: secrets.email };
    } catch (err) {
      throw new Error(await hurrierMessage(err));
    }
  });

// "تحديث الآن" (force, admins) and the page's once-a-minute tick (anyone
// who can open the page; only pulls when the data is stale).
export const hurrierSyncNow = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator(zodInput(z.object({ force: z.boolean().optional() })))
  .handler(async ({ data, context }) => {
    const { companyId, isAdmin } = await resolveLiveCompany(
      context.supabase,
      context.userId,
      false,
    );
    const db = await admin();
    const pulled = await runSync(db, companyId, !!data.force && isAdmin);
    return { pulled };
  });

export const hurrierDisconnect = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .handler(async ({ context }) => {
    const { companyId } = await resolveLiveCompany(context.supabase, context.userId, true);
    const db = await admin();
    // Rows first so open pages see them go; the link row last.
    await db.from("hurrier_live_riders").delete().eq("company_id", companyId);
    await db.from("hurrier_connection_secrets").delete().eq("company_id", companyId);
    const { error } = await db.from("hurrier_connections").delete().eq("company_id", companyId);
    if (error) throw new Error(error.message);
    return { ok: true };
  });
