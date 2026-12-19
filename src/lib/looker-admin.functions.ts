import { zodInput } from "@/lib/zod-input";
import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { requireSupabaseAuth } from "@/integrations/supabase/auth-middleware";

// Super admin "Looker pulls" page: each company gets its own staff account
// for the pulling PC (reports access only, a random password nobody types,
// hidden from the company's users page). The tool signs in with it instead
// of the company's own password, so a company changing its password never
// breaks the pulls.

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Db = any;

async function assertSuperAdmin(supabase: Db, userId: string) {
  const { data } = await supabase.rpc("is_super_admin", { _user_id: userId });
  if (!data) throw new Error("غير مصرح: هذه الصفحة للسوبر أدمن فقط");
}

// Bot emails never receive mail; the domain only has to look like an email.
export const LOOKER_BOT_EMAIL_DOMAIN = "bot.my-rider.app";

function randomPassword() {
  const bytes = new Uint8Array(24);
  crypto.getRandomValues(bytes);
  return Array.from(bytes, (b) => b.toString(36).padStart(2, "0")).join("");
}

function randomSuffix() {
  const bytes = new Uint8Array(3);
  crypto.getRandomValues(bytes);
  return Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
}

// Creates the company's pull account, or gives the existing one a new
// password, and hands the login to the PC (it picks it up within seconds and
// wipes the password from the table).
export const provisionLookerBot = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator(zodInput(z.object({ companyId: z.string().uuid() })))
  .handler(async ({ data, context }) => {
    await assertSuperAdmin(context.supabase, context.userId);
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
    const admin = supabaseAdmin as Db;

    const { data: row, error: rowErr } = await admin
      .from("looker_sync_companies")
      .select("company_id, bot_user_id")
      .eq("company_id", data.companyId)
      .maybeSingle();
    if (rowErr) throw new Error(rowErr.message);
    if (!row) throw new Error("هذه الشركة غير مضافة في صفحة السحب");

    const password = randomPassword();
    let botId: string | null = row.bot_user_id ?? null;
    let email: string | null = null;

    if (botId) {
      const { data: updated, error } = await admin.auth.admin.updateUserById(botId, { password });
      if (error || !updated?.user)
        botId = null; // deleted by hand: make a new one
      else email = updated.user.email ?? null;
    }

    if (!botId) {
      email = `looker-${data.companyId.slice(0, 8)}-${randomSuffix()}@${LOOKER_BOT_EMAIL_DOMAIN}`;
      const { data: created, error } = await admin.auth.admin.createUser({
        email,
        password,
        email_confirm: true,
      });
      if (error || !created?.user) throw new Error(error?.message ?? "فشل إنشاء حساب السحب");
      botId = created.user.id as string;
    }

    // The account's membership: reports only, nothing else.
    const { data: role } = await admin
      .from("user_roles")
      .select("user_id")
      .eq("user_id", botId)
      .maybeSingle();
    if (!role) {
      const { error } = await admin.from("user_roles").insert({
        user_id: botId,
        role: "user",
        company_id: data.companyId,
        display_name: "سحب Looker",
        reports_access: "full",
      });
      if (error) {
        if (!row.bot_user_id) await admin.auth.admin.deleteUser(botId);
        throw new Error(error.message);
      }
    }

    const { error: saveErr } = await admin
      .from("looker_sync_companies")
      .update({
        bot_user_id: botId,
        mandoobi_email: email,
        mandoobi_password: password,
        creds_saved: false,
        login_message: null,
      })
      .eq("company_id", data.companyId);
    if (saveErr) throw new Error(saveErr.message);
    return { ok: true, email };
  });

// Removing a company from the page also deletes its pull account.
export const removeLookerCompany = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator(zodInput(z.object({ companyId: z.string().uuid() })))
  .handler(async ({ data, context }) => {
    await assertSuperAdmin(context.supabase, context.userId);
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
    const admin = supabaseAdmin as Db;

    const { data: row } = await admin
      .from("looker_sync_companies")
      .select("bot_user_id")
      .eq("company_id", data.companyId)
      .maybeSingle();

    const { error } = await admin
      .from("looker_sync_companies")
      .delete()
      .eq("company_id", data.companyId);
    if (error) throw new Error(error.message);

    if (row?.bot_user_id) {
      await admin.from("user_roles").delete().eq("user_id", row.bot_user_id);
      await admin.auth.admin.deleteUser(row.bot_user_id);
    }
    return { ok: true };
  });
