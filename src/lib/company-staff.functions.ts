import { zodInput } from "@/lib/zod-input";
import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { requireSupabaseAuth } from "@/integrations/supabase/auth-middleware";

// Only a real company admin (not a staff account, not an unrelated user) may
// manage that company's staff — resolved the same way every other
// admin-only action in the app is (get_user_company, never get_member_company).
async function assertCompanyAdmin(
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  supabase: any,
  userId: string,
): Promise<string> {
  const { data: companyId } = await supabase.rpc("get_user_company", { _user_id: userId });
  if (!companyId) throw new Error("غير مصرح: هذه الصفحة لمدير الشركة فقط");
  return companyId as string;
}

// The company's Looker pull account (see looker-admin.functions.ts), or null.
// eslint-disable-next-line @typescript-eslint/no-explicit-any
async function lookerBotId(supabase: any, companyId: string): Promise<string | null> {
  const { data, error } = await supabase.rpc("looker_bot_user_id", { _company_id: companyId });
  return error ? null : ((data as string | null) ?? null);
}

const AllowedAreasSchema = z
  .array(z.string().trim().min(1))
  .nullable()
  .transform((v) => (v && v.length > 0 ? v : null));
const AllowedRidersSchema = z
  .array(z.string().uuid())
  .nullable()
  .transform((v) => (v && v.length > 0 ? v : null));
const DocumentsAccessSchema = z.enum(["none", "view_only", "full"]);
const TieredAccessSchema = z.enum(["none", "view", "full"]);

const PermissionsSchema = z.object({
  allowedAreas: AllowedAreasSchema,
  // Same shape as allowedAreas (NULL = no restriction) but keyed on exact
  // riders instead of the area text field — ANDed with allowedAreas in the
  // RLS policies, so a staff member scoped by both only sees the
  // intersection.
  allowedRiders: AllowedRidersSchema,
  overviewAccess: z.boolean(),
  ridersAccess: TieredAccessSchema,
  // Only meaningful when ridersAccess is 'full' — enforced in
  // riders.functions.ts's resolveRidersCompany, not here, so saving it
  // while ridersAccess isn't 'full' is harmless (it just has no effect
  // until the admin also grants full riders access).
  ridersCreateAccess: z.boolean(),
  ridersDeleteAccess: z.boolean(),
  ridersBlockAccess: z.boolean(),
  reportsAccess: TieredAccessSchema,
  // Its own standalone permission, never tied to reportsAccess — payroll
  // data is sensitive enough to grant separately from report viewing.
  invoicesAccess: TieredAccessSchema,
  // The other pages under الحسابات, each granted separately.
  deductionsAccess: TieredAccessSchema,
  salariesAccess: TieredAccessSchema,
  deductionsReportAccess: z.boolean(),
  documentsAccess: DocumentsAccessSchema,
  lettersAccess: TieredAccessSchema,
  notificationsAccess: z.boolean(),
  // Only meaningful when documentsAccess isn't 'none' — same reasoning as
  // ridersDeleteAccess/ridersBlockAccess above.
  operatingCardsAccess: z.boolean(),
  // Only meaningful when operatingCardsAccess is true.
  operatingCardsUploadAccess: z.boolean(),
  operatingCardsExportAccess: z.boolean(),
  operatingCardsDeleteAccess: z.boolean(),
  // Only meaningful when documentsAccess isn't 'none' — same reasoning as
  // operatingCardsAccess above.
  expiryAlertsAccess: z.boolean(),
  // Only meaningful when overviewAccess is true — lets this staff member
  // change the dashboard's shared column filters (see
  // dashboard-filters.functions.ts) for everyone in the company, not just
  // view whatever the admin already picked.
  dashboardFiltersEditAccess: z.boolean(),
  // Lets this staff member read the company's activity log (who added,
  // edited or deleted what) — the same log the main account sees.
  activityLogAccess: z.boolean().default(false),
});

export interface LastActivity {
  entity: string;
  action: "insert" | "update" | "delete";
  rowCount: number;
  labels: string[];
  at: string;
}

export const listCompanyStaff = createServerFn({ method: "GET" })
  .middleware([requireSupabaseAuth])
  .handler(async ({ context }) => {
    const companyId = await assertCompanyAdmin(context.supabase, context.userId);
    const [{ data, error }, botId, { data: recent }] = await Promise.all([
      context.supabase.rpc("company_admin_list_staff", { _company_id: companyId }),
      lookerBotId(context.supabase, companyId),
      // The latest lines of the activity log, for each staff member's
      // "last activity" on the Users page.
      context.supabase
        .from("company_activity_log")
        .select("user_id, entity, action, row_count, labels, updated_at")
        .eq("company_id", companyId)
        .order("updated_at", { ascending: false })
        .limit(2000),
    ]);
    if (error) throw new Error(error.message);
    const lastActivityByUser = new Map<string, LastActivity>();
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    for (const a of (recent ?? []) as any[]) {
      if (lastActivityByUser.has(a.user_id)) continue;
      lastActivityByUser.set(a.user_id, {
        entity: a.entity as string,
        action: a.action as "insert" | "update" | "delete",
        rowCount: Number(a.row_count) || 0,
        labels: (a.labels as string[] | null) ?? [],
        at: a.updated_at as string,
      });
    }
    // The Looker pull account is managed from the super admin page only.
    return (
      (data ?? [])
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        .filter((r: any) => r.user_id !== botId)
        .map(
          // eslint-disable-next-line @typescript-eslint/no-explicit-any
          (r: any) => ({
            id: r.user_id as string,
            email: r.email as string | null,
            displayName: r.display_name as string | null,
            lastSignInAt: r.last_sign_in_at as string | null,
            allowedAreas: (r.allowed_areas as string[] | null) ?? null,
            allowedRiders: (r.allowed_riders as string[] | null) ?? null,
            overviewAccess: !!r.overview_access,
            ridersAccess: r.riders_access as "none" | "view" | "full",
            ridersCreateAccess: !!r.riders_create_access,
            ridersDeleteAccess: !!r.riders_delete_access,
            ridersBlockAccess: !!r.riders_block_access,
            reportsAccess: r.reports_access as "none" | "view" | "full",
            invoicesAccess: r.invoices_access as "none" | "view" | "full",
            deductionsAccess: (r.deductions_access ?? "none") as "none" | "view" | "full",
            salariesAccess: (r.salaries_access ?? "none") as "none" | "view" | "full",
            deductionsReportAccess: !!r.deductions_report_access,
            documentsAccess: r.documents_access as "none" | "view_only" | "full",
            lettersAccess: r.letters_access as "none" | "view" | "full",
            notificationsAccess: !!r.notifications_access,
            operatingCardsAccess: !!r.operating_cards_access,
            operatingCardsUploadAccess: !!r.operating_cards_upload_access,
            operatingCardsExportAccess: !!r.operating_cards_export_access,
            operatingCardsDeleteAccess: !!r.operating_cards_delete_access,
            expiryAlertsAccess: !!r.expiry_alerts_access,
            dashboardFiltersEditAccess: !!r.dashboard_filters_edit_access,
            activityLogAccess: !!r.activity_log_access,
            lastActivity: lastActivityByUser.get(r.user_id as string) ?? null,
            createdAt: r.created_at as string,
          }),
        )
    );
  });

// Admin-provisioned signup, same reasoning as accounts.functions.ts's
// createAccount: the service-role Admin API skips the confirmation email
// (and its rate limit) since the company admin creating this account already
// vouches for the email.
async function signupStaffViaAuth(email: string, password: string) {
  const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
  const { data, error } = await supabaseAdmin.auth.admin.createUser({
    email,
    password,
    email_confirm: true,
  });
  if (error || !data.user) {
    throw new Error(error?.message ?? "فشل إنشاء الحساب");
  }
  return { id: data.user.id, email: data.user.email ?? email };
}

export const createCompanyStaff = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator(
    zodInput(
      z
        .object({
          email: z.string().email(),
          password: z.string().min(6),
          displayName: z.string().trim().min(1).max(120),
        })
        .merge(PermissionsSchema),
    ),
  )
  .handler(async ({ data, context }) => {
    const companyId = await assertCompanyAdmin(context.supabase, context.userId);

    const user = await signupStaffViaAuth(data.email, data.password);

    const { error: roleErr } = await context.supabase.from("user_roles").insert({
      user_id: user.id,
      role: "user",
      company_id: companyId,
      display_name: data.displayName,
      allowed_areas: data.allowedAreas,
      allowed_riders: data.allowedRiders,
      overview_access: data.overviewAccess,
      riders_access: data.ridersAccess,
      riders_create_access: data.ridersCreateAccess,
      riders_delete_access: data.ridersDeleteAccess,
      riders_block_access: data.ridersBlockAccess,
      reports_access: data.reportsAccess,
      invoices_access: data.invoicesAccess,
      deductions_access: data.deductionsAccess,
      salaries_access: data.salariesAccess,
      deductions_report_access: data.deductionsReportAccess,
      documents_access: data.documentsAccess,
      letters_access: data.lettersAccess,
      notifications_access: data.notificationsAccess,
      operating_cards_access: data.operatingCardsAccess,
      operating_cards_upload_access: data.operatingCardsUploadAccess,
      operating_cards_export_access: data.operatingCardsExportAccess,
      operating_cards_delete_access: data.operatingCardsDeleteAccess,
      expiry_alerts_access: data.expiryAlertsAccess,
      dashboard_filters_edit_access: data.dashboardFiltersEditAccess,
      activity_log_access: data.activityLogAccess,
    });
    if (roleErr) {
      const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
      await supabaseAdmin.auth.admin.deleteUser(user.id);
      throw new Error(roleErr.message);
    }

    return { id: user.id, email: user.email };
  });

export const updateCompanyStaffPermissions = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator(zodInput(z.object({ userId: z.string().uuid() }).merge(PermissionsSchema)))
  .handler(async ({ data, context }) => {
    const companyId = await assertCompanyAdmin(context.supabase, context.userId);
    const { data: updated, error } = await context.supabase
      .from("user_roles")
      .update({
        allowed_areas: data.allowedAreas,
        allowed_riders: data.allowedRiders,
        overview_access: data.overviewAccess,
        riders_access: data.ridersAccess,
        riders_create_access: data.ridersCreateAccess,
        riders_delete_access: data.ridersDeleteAccess,
        riders_block_access: data.ridersBlockAccess,
        reports_access: data.reportsAccess,
        invoices_access: data.invoicesAccess,
        deductions_access: data.deductionsAccess,
        salaries_access: data.salariesAccess,
        deductions_report_access: data.deductionsReportAccess,
        documents_access: data.documentsAccess,
        letters_access: data.lettersAccess,
        notifications_access: data.notificationsAccess,
        operating_cards_access: data.operatingCardsAccess,
        operating_cards_upload_access: data.operatingCardsUploadAccess,
        operating_cards_export_access: data.operatingCardsExportAccess,
        operating_cards_delete_access: data.operatingCardsDeleteAccess,
        expiry_alerts_access: data.expiryAlertsAccess,
        dashboard_filters_edit_access: data.dashboardFiltersEditAccess,
        activity_log_access: data.activityLogAccess,
      })
      .eq("user_id", data.userId)
      .eq("role", "user")
      .eq("company_id", companyId)
      .select("id");
    if (error) throw new Error(error.message);
    if (!updated || updated.length === 0) throw new Error("لم يتم تحديث صلاحيات المستخدم");
    return { ok: true };
  });

export const updateCompanyStaffName = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator(
    zodInput(
      z.object({ userId: z.string().uuid(), displayName: z.string().trim().min(1).max(120) }),
    ),
  )
  .handler(async ({ data, context }) => {
    const companyId = await assertCompanyAdmin(context.supabase, context.userId);
    const { data: updated, error } = await context.supabase
      .from("user_roles")
      .update({ display_name: data.displayName })
      .eq("user_id", data.userId)
      .eq("role", "user")
      .eq("company_id", companyId)
      .select("id");
    if (error) throw new Error(error.message);
    if (!updated || updated.length === 0) throw new Error("لم يتم تحديث اسم المستخدم");
    return { ok: true };
  });

export const updateCompanyStaffEmail = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator(zodInput(z.object({ userId: z.string().uuid(), email: z.string().email() })))
  .handler(async ({ data, context }) => {
    await assertCompanyAdmin(context.supabase, context.userId);
    const { error } = await context.supabase.rpc("company_admin_update_staff_email", {
      _user_id: data.userId,
      _email: data.email,
    });
    if (error) throw new Error(error.message);
    return { ok: true };
  });

export const updateCompanyStaffPassword = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator(zodInput(z.object({ userId: z.string().uuid(), password: z.string().min(6) })))
  .handler(async ({ data, context }) => {
    await assertCompanyAdmin(context.supabase, context.userId);
    const { error } = await context.supabase.rpc("company_admin_update_staff_password", {
      _user_id: data.userId,
      _password: data.password,
    });
    if (error) throw new Error(error.message);
    return { ok: true };
  });

export const deleteCompanyStaff = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator(zodInput(z.object({ userId: z.string().uuid() })))
  .handler(async ({ data, context }) => {
    await assertCompanyAdmin(context.supabase, context.userId);
    const { error } = await context.supabase.rpc("company_admin_delete_staff", {
      _user_id: data.userId,
    });
    if (error) throw new Error(error.message);
    return { ok: true };
  });

// The company's activity log (see company_activity_log): who — the main
// account or which staff member — added, edited or deleted what. The
// company's main admin account reads it directly; a staff member granted
// activityLogAccess reads it through the server (the table's RLS stays
// admin-only), together with the names of everyone in it.
export const listCompanyActivity = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator(
    zodInput(
      z.object({
        userId: z.string().uuid().nullable(),
        limit: z.number().int().min(1).max(1000),
      }),
    ),
  )
  .handler(async ({ data, context }) => {
    const { data: adminCompany } = await context.supabase.rpc("get_user_company", {
      _user_id: context.userId,
    });
    if (!adminCompany) return listActivityForStaff(context.supabase, context.userId, data);
    const companyId = adminCompany as string;
    let q = context.supabase
      .from("company_activity_log")
      .select("id, user_id, entity, action, row_count, labels, fields, created_at, updated_at")
      .eq("company_id", companyId)
      .order("updated_at", { ascending: false })
      .limit(data.limit);
    if (data.userId) q = q.eq("user_id", data.userId);
    const [{ data: rows, error }, botUserId] = await Promise.all([
      q,
      lookerBotId(context.supabase, companyId),
    ]);
    // Before the migration runs the table doesn't exist yet.
    if (error)
      return {
        adminUserId: context.userId,
        botUserId,
        ready: false,
        names: {} as Record<string, string>,
        items: [],
      };
    return {
      adminUserId: context.userId,
      botUserId,
      ready: true,
      names: {} as Record<string, string>,
      items: (rows ?? []).map(
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        (r: any) => ({
          id: String(r.id),
          userId: r.user_id as string,
          entity: r.entity as string,
          action: r.action as "insert" | "update" | "delete",
          rowCount: Number(r.row_count) || 0,
          labels: (r.labels as string[] | null) ?? [],
          fields: (r.fields as string[] | null) ?? [],
          createdAt: r.created_at as string,
          updatedAt: r.updated_at as string,
        }),
      ),
    };
  });

// eslint-disable-next-line @typescript-eslint/no-explicit-any
function mapActivityRow(r: any) {
  return {
    id: String(r.id),
    userId: r.user_id as string,
    entity: r.entity as string,
    action: r.action as "insert" | "update" | "delete",
    rowCount: Number(r.row_count) || 0,
    labels: (r.labels as string[] | null) ?? [],
    fields: (r.fields as string[] | null) ?? [],
    createdAt: r.created_at as string,
    updatedAt: r.updated_at as string,
  };
}

async function listActivityForStaff(
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  supabase: any,
  userId: string,
  data: { userId: string | null; limit: number },
) {
  const [{ data: companyId }, { data: access }] = await Promise.all([
    supabase.rpc("get_member_company", { _user_id: userId }),
    supabase.rpc("get_member_activity_log_access", { _user_id: userId }),
  ]);
  if (!companyId || !access) throw new Error("غير مصرح: لا تملك صلاحية عرض سجل النشاط");
  const { supabaseAdmin: typedAdmin } = await import("@/integrations/supabase/client.server");
  // company_activity_log / looker_sync_companies aren't in the generated types.
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const supabaseAdmin = typedAdmin as any;
  let q = supabaseAdmin
    .from("company_activity_log")
    .select("id, user_id, entity, action, row_count, labels, fields, created_at, updated_at")
    .eq("company_id", companyId as string)
    .order("updated_at", { ascending: false })
    .limit(data.limit);
  if (data.userId) q = q.eq("user_id", data.userId);
  const [{ data: rows, error }, { data: roles }, { data: bot }] = await Promise.all([
    q,
    supabaseAdmin
      .from("user_roles")
      .select("user_id, role, display_name")
      .eq("company_id", companyId as string),
    supabaseAdmin
      .from("looker_sync_companies")
      .select("bot_user_id")
      .eq("company_id", companyId as string)
      .maybeSingle(),
  ]);
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const roleRows = (roles ?? []) as any[];
  const adminUserId =
    (roleRows.find((r) => r.role === "admin")?.user_id as string | undefined) ?? null;
  const botUserId = ((bot as { bot_user_id?: string | null } | null)?.bot_user_id ?? null) as
    string | null;
  // Staff names; a staff member without a display name falls back to their
  // email (read with the service role — staff can't list auth users).
  const names: Record<string, string> = {};
  await Promise.all(
    roleRows
      .filter((r) => r.role === "user" && r.user_id !== botUserId)
      .map(async (r) => {
        if (r.display_name) {
          names[r.user_id] = r.display_name;
          return;
        }
        const { data: u } = await supabaseAdmin.auth.admin.getUserById(r.user_id);
        if (u?.user?.email) names[r.user_id] = u.user.email;
      }),
  );
  if (error)
    return {
      adminUserId,
      botUserId,
      ready: false,
      names,
      items: [] as ReturnType<typeof mapActivityRow>[],
    };
  return {
    adminUserId,
    botUserId,
    ready: true,
    names,
    items: ((rows ?? []) as unknown[]).map(mapActivityRow),
  };
}
