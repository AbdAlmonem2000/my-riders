import { clearPersistentState } from "@/lib/use-persistent-state";
import {
  createFileRoute,
  Link,
  Navigate,
  Outlet,
  useNavigate,
  useRouterState,
} from "@tanstack/react-router";
import { useServerFn } from "@tanstack/react-start";
import { useLiveUpdates } from "@/lib/use-live-updates";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useMemo, useState } from "react";
import {
  Bell,
  Building2,
  CalendarClock,
  CalendarDays,
  Target,
  CalendarRange,
  ChevronDown,
  CreditCard,
  FileBarChart2,
  FileClock,
  FileSignature,
  FileSpreadsheet,
  FileText,
  FileWarning,
  History,
  Landmark,
  LayoutDashboard,
  Loader2,
  Lock,
  Megaphone,
  PanelLeftClose,
  Radio,
  User,
  UserCog,
  Users,
  AlertCircle,
  Wallet,
  Calculator,
  ClipboardList,
  MinusCircle,
} from "lucide-react";
import { supabase } from "@/integrations/supabase/client";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { DropdownMenuItem } from "@/components/ui/dropdown-menu";
import { NAV_LINK_ACTIVE_CLASS, NAV_LINK_CLASS } from "@/components/nav-link-styles";
import { MobileNavDrawer } from "@/components/mobile-nav-drawer";
import { UserMenu } from "@/components/user-menu";
import { checkIsAdmin } from "@/lib/reports.functions";
import {
  computeDocStatus,
  docTypeNeedsExpiry,
  isCustomDocType,
  isOperatingCardDocType,
} from "@/lib/document-status";
import { formatDateTime } from "@/lib/date-format";
import { listAnnouncements, markAnnouncementsRead } from "@/lib/announcements.functions";
import { useLanguage, type TranslationKey } from "@/lib/i18n";
import { fetchAllRows } from "@/lib/supabase-paginate";

const SIDEBAR_STORAGE_KEY = "admin-sidebar-open";

function readStoredSidebarOpen(): boolean {
  try {
    return localStorage.getItem(SIDEBAR_STORAGE_KEY) !== "0";
  } catch {
    return true;
  }
}

export const Route = createFileRoute("/_authenticated/admin")({
  component: AdminLayout,
});

interface AnnouncementItem {
  id: string;
  title: string;
  body: string;
  createdAt: string;
  isRead: boolean;
}

function NotificationBell({
  announcements,
  unreadCount,
  t,
  onOpen,
}: {
  announcements: AnnouncementItem[];
  unreadCount: number;
  t: (key: TranslationKey) => string;
  onOpen: () => void;
}) {
  return (
    <Popover
      onOpenChange={(open) => {
        if (open) onOpen();
      }}
    >
      <PopoverTrigger asChild>
        <Button variant="outline" size="sm" className="relative">
          <Bell className="h-4 w-4" />
          {unreadCount > 0 && (
            <span className="absolute -top-1 -end-1 flex h-4 w-4 items-center justify-center rounded-full bg-destructive text-[10px] font-semibold text-destructive-foreground">
              {unreadCount > 9 ? "9+" : unreadCount}
            </span>
          )}
        </Button>
      </PopoverTrigger>
      <PopoverContent className="w-80 p-0" align="end">
        <div className="border-b px-4 py-3 text-sm font-semibold">
          {t("admin.notificationsTitle")}
        </div>
        <div className="max-h-80 overflow-y-auto">
          {announcements.length === 0 && (
            <p className="px-4 py-6 text-center text-sm text-muted-foreground">
              {t("admin.notificationsEmpty")}
            </p>
          )}
          {announcements.map((a, i) => (
            <div
              key={a.id}
              className={`border-b px-4 py-3 last:border-b-0 ${!a.isRead ? "bg-primary/5" : ""}`}
              style={{ animationDelay: `${Math.min(i * 40, 300)}ms` }}
            >
              <div className="flex items-center justify-between gap-2">
                <span className="text-sm font-medium">{a.title}</span>
                {!a.isRead && <span className="h-2 w-2 shrink-0 rounded-full bg-primary" />}
              </div>
              <p className="mt-1 whitespace-pre-wrap text-sm text-muted-foreground">{a.body}</p>
              <p className="mt-1.5 text-[11px] text-muted-foreground">
                {formatDateTime(a.createdAt)}
              </p>
            </div>
          ))}
        </div>
      </PopoverContent>
    </Popover>
  );
}

interface ExpiryAlertItem {
  id: string;
  title: string;
  status: "expired" | "warning";
  daysLeft: number;
}

// A real, in-app alert (as opposed to the fixed 30-day badge already on
// every document row) driven by each user's own configurable lead time —
// see expiry_notify_days on companies/user_roles. There's no background job
// anywhere in this app, so this is computed live from what's already loaded
// whenever the bell is opened, the same "reaches you when you open it"
// model every other admin-facing alert here uses.
function ExpiryAlertsBell({
  alerts,
  notifyDays,
  t,
}: {
  alerts: ExpiryAlertItem[];
  notifyDays: number;
  t: (key: TranslationKey) => string;
}) {
  return (
    <Popover>
      <PopoverTrigger asChild>
        <Button
          variant="outline"
          size="sm"
          className="relative"
          title={t("admin.expiryAlertsTitle")}
        >
          <FileWarning className="h-4 w-4" />
          {alerts.length > 0 && (
            <span className="absolute -top-1 -end-1 flex h-4 min-w-4 items-center justify-center rounded-full bg-destructive px-1 text-[10px] font-semibold text-destructive-foreground">
              {alerts.length}
            </span>
          )}
        </Button>
      </PopoverTrigger>
      <PopoverContent className="w-104 max-w-[92vw] p-0" align="end">
        <div className="border-b px-4 py-3 text-sm font-semibold">
          {t("admin.expiryAlertsTitle")}
          <p className="mt-0.5 text-xs font-normal text-muted-foreground">
            {t("admin.expiryAlertsSubtitle")} ({notifyDays} {t("documents.daysLeftSuffix")})
          </p>
        </div>
        <div className="max-h-96 overflow-y-auto">
          {alerts.length === 0 && (
            <p className="px-4 py-6 text-center text-sm text-muted-foreground">
              {t("admin.expiryAlertsEmpty")}
            </p>
          )}
          {alerts.map((a) => (
            <div
              key={a.id}
              className="flex items-start justify-between gap-3 border-b px-4 py-3 last:border-b-0"
            >
              <span className="min-w-0 whitespace-normal wrap-break-word text-sm font-medium">
                {a.title}
              </span>
              <span
                className={`shrink-0 whitespace-nowrap rounded-full px-2 py-0.5 text-xs font-semibold ${
                  a.status === "expired"
                    ? "bg-destructive/10 text-destructive"
                    : "bg-amber-100 text-amber-700"
                }`}
              >
                {a.status === "expired"
                  ? t("documents.statusExpired")
                  : `${a.daysLeft} ${t("documents.daysLeftSuffix")}`}
              </span>
            </div>
          ))}
        </div>
        <div className="border-t p-1.5">
          <Link
            to="/admin/expiry-alerts"
            className="block rounded-md px-2 py-1.5 text-center text-xs font-medium text-primary hover:bg-accent"
          >
            {t("admin.expiryAlertsViewAll")}
          </Link>
        </div>
      </PopoverContent>
    </Popover>
  );
}

// A leaf is a direct link; a group is a header that expands to its own
// leaves (Overview and Reports each split into a daily/monthly pair) — the
// header itself never navigates anywhere on its own.
interface NavLeaf {
  to: string;
  key: TranslationKey;
  icon: React.ComponentType<{ className?: string }>;
  exact: boolean;
}
interface NavGroup {
  key: TranslationKey;
  icon: React.ComponentType<{ className?: string }>;
  children: NavLeaf[];
}
type NavEntry = NavLeaf | NavGroup;

const NAV_TABS: NavEntry[] = [
  {
    key: "admin.navOverview",
    icon: LayoutDashboard,
    children: [
      { to: "/admin", key: "admin.navOverviewDaily", icon: CalendarDays, exact: true },
      {
        to: "/admin/overview-monthly",
        key: "admin.navOverviewMonthly",
        icon: CalendarRange,
        exact: false,
      },
      {
        to: "/admin/overview-insights",
        key: "admin.navOverviewInsights",
        icon: Target,
        exact: false,
      },
    ],
  },
  { to: "/admin/live" as const, key: "admin.navLive" as const, icon: Radio, exact: false },
  { to: "/admin/riders" as const, key: "admin.navRiders" as const, icon: Users, exact: false },
  {
    key: "admin.navReports",
    icon: FileSpreadsheet,
    children: [
      {
        to: "/admin/reports",
        key: "admin.navReportsDaily",
        icon: FileClock,
        exact: false,
      },
      {
        to: "/admin/reports-monthly",
        key: "admin.navReportsMonthly",
        icon: FileBarChart2,
        exact: false,
      },
    ],
  },
  {
    key: "admin.navInvoices",
    icon: Calculator,
    children: [
      { to: "/admin/invoices", key: "admin.navAccountsInvoices", icon: FileText, exact: false },
      {
        to: "/admin/deductions",
        key: "admin.navAccountsDeductions",
        icon: MinusCircle,
        exact: true,
      },
      { to: "/admin/salaries", key: "admin.navAccountsSalaries", icon: Wallet, exact: false },
      {
        to: "/admin/deductions-report",
        key: "admin.navAccountsReport",
        icon: ClipboardList,
        exact: false,
      },
    ],
  },
  {
    to: "/admin/documents" as const,
    key: "admin.navDocuments" as const,
    icon: FileText,
    exact: false,
  },
  {
    to: "/admin/operating-cards" as const,
    key: "admin.navOperatingCards" as const,
    icon: CreditCard,
    exact: false,
  },
  {
    to: "/admin/expiry-alerts" as const,
    key: "admin.navExpiryAlerts" as const,
    // Distinct from the top-bar expiry bell (FileWarning), which now sits
    // right next to this same nav item's own badge.
    icon: CalendarClock,
    exact: false,
  },
  {
    to: "/admin/notifications" as const,
    key: "admin.navNotifications" as const,
    icon: Megaphone,
    exact: false,
  },
  {
    to: "/admin/letters" as const,
    key: "admin.navLetters" as const,
    icon: FileSignature,
    exact: false,
  },
  {
    to: "/admin/users" as const,
    key: "admin.navUsers" as const,
    icon: UserCog,
    exact: false,
  },
  {
    to: "/admin/activity" as const,
    key: "admin.navActivity" as const,
    icon: History,
    exact: false,
  },
  {
    to: "/admin/company-profile" as const,
    key: "admin.navCompanyProfile" as const,
    icon: Landmark,
    exact: false,
  },
  {
    to: "/admin/account" as const,
    key: "admin.navAccount" as const,
    icon: User,
    exact: false,
  },
];

// checkIsAdmin resolves these fields identically for both roles: for a
// real company admin they ARE the company's plan (set only by the super
// admin — see accounts.functions.ts and the super-admin companies page); for a staff account
// they're already the intersection of the company's plan and that staff
// member's own personal permission. So the same page-access map below gates
// both — an admin whose company plan doesn't include, say, Riders sees
// exactly what a staff account without riders_access would see.
//
// Users and Company Profile are different: staff never gets them regardless
// of plan (no personal permission exists for these), so their gates also
// require !isStaff — a company's plan can only ever turn them OFF for its
// own admin, never ON for staff. Notifications used to be in that group too,
// but now has its own personal staff permission (notifications_access),
// already intersected with the plan in checkIsAdmin, so it's gated the same
// way as overview/riders/reports/documents/letters above.
interface PagePermissions {
  isStaff: boolean;
  overviewAccess: boolean;
  overviewDailyAccess: boolean;
  ridersAccess: "none" | "view" | "full";
  reportsAccess: "none" | "view" | "full";
  reportsDailyAccess: boolean;
  invoicesAccess: "none" | "view" | "full";
  deductionsAccess: "none" | "view" | "full";
  salariesAccess: "none" | "view" | "full";
  deductionsReportAccess: boolean;
  documentsAccess: "none" | "view_only" | "full";
  lettersAccess: "none" | "view" | "full";
  notificationsAccess: boolean;
  operatingCardsAccess: boolean;
  expiryAlertsAccess: boolean;
  usersAccess: boolean;
  companyProfileAccess: boolean;
  activityLogAccess: boolean;
}
const PAGE_ACCESS: Record<string, (d: PagePermissions) => boolean> = {
  "/admin": (d) => d.overviewAccess && d.overviewDailyAccess,
  "/admin/overview-monthly": (d) => d.overviewAccess,
  "/admin/overview-insights": (d) => d.overviewAccess && d.overviewDailyAccess,
  "/admin/riders": (d) => d.ridersAccess !== "none",
  "/admin/live": (d) => d.ridersAccess !== "none",
  "/admin/reports": (d) => d.reportsAccess !== "none" && d.reportsDailyAccess,
  "/admin/reports-monthly": (d) => d.reportsAccess !== "none",
  "/admin/invoices": (d) => d.invoicesAccess !== "none",
  "/admin/deductions": (d) => d.deductionsAccess !== "none",
  "/admin/salaries": (d) => d.salariesAccess !== "none",
  "/admin/deductions-report": (d) => d.deductionsReportAccess,
  "/admin/documents": (d) => d.documentsAccess !== "none",
  "/admin/operating-cards": (d) => d.documentsAccess !== "none" && d.operatingCardsAccess,
  "/admin/expiry-alerts": (d) => d.documentsAccess !== "none" && d.expiryAlertsAccess,
  "/admin/letters": (d) => d.lettersAccess !== "none",
  "/admin/notifications": (d) => d.notificationsAccess,
  "/admin/users": (d) => !d.isStaff && d.usersAccess,
  // The main account already has the log on the Users page.
  "/admin/activity": (d) => d.isStaff && d.activityLogAccess,
  "/admin/company-profile": (d) => !d.isStaff && d.companyProfileAccess,
};

function AdminLayout() {
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const { user } = Route.useRouteContext();
  const { t, calendar } = useLanguage();
  const isAdminFn = useServerFn(checkIsAdmin);
  const listAnnouncementsFn = useServerFn(listAnnouncements);
  const markAnnouncementsReadFn = useServerFn(markAnnouncementsRead);
  const [sidebarOpen, setSidebarOpen] = useState(readStoredSidebarOpen);
  const pathname = useRouterState({ select: (s) => s.location.pathname });
  // Which nav groups (Overview, Reports) the admin has manually toggled
  // open — independent of whether the current page happens to be inside
  // one, since that's handled separately below (a group is also shown
  // open whenever its own page is the active one).
  const [openGroups, setOpenGroups] = useState<Set<TranslationKey>>(new Set());
  const toggleGroup = (key: TranslationKey) => {
    setOpenGroups((prev) => {
      const next = new Set(prev);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
  };

  const toggleSidebar = () => {
    setSidebarOpen((v) => {
      const next = !v;
      try {
        localStorage.setItem(SIDEBAR_STORAGE_KEY, next ? "1" : "0");
      } catch {
        /* private browsing — not persisted, still toggles for this visit */
      }
      return next;
    });
  };

  const adminCheck = useQuery({
    queryKey: ["is-admin"],
    queryFn: () => isAdminFn(),
  });

  const isStaff = !!adminCheck.data?.isStaff;
  // Any change saved anywhere shows on screen without a page reload.
  useLiveUpdates(!!adminCheck.data?.isAdmin);

  const announcementsQuery = useQuery({
    queryKey: ["announcements"],
    queryFn: () => listAnnouncementsFn(),
    enabled: !!adminCheck.data?.isAdmin && !isStaff,
    refetchInterval: 60_000,
  });

  // Powers the small "expired" badge on the Expiry Alerts nav item — counts
  // only documents already past their expiry date (not ones merely expiring
  // soon), so it doesn't need extra clicks to know something's actually
  // overdue. Also feeds the configurable-lead-time alert bell below (same
  // rows, a different threshold: the bell includes "expiring soon" too, on
  // each user's own lead time).
  const documentsAccess = adminCheck.data?.documentsAccess ?? "none";
  const expiryNotifyDays = adminCheck.data?.expiryNotifyDays ?? 30;
  // Only documents expiring within the alert window (or already expired)
  // matter here — the bell and the badge. This runs on every admin page, so
  // it asks the database for just those (with the rider's name joined in)
  // instead of every dated document plus the whole roster.
  const expiryCutoff = useMemo(() => {
    const d = new Date();
    d.setDate(d.getDate() + Math.max(0, expiryNotifyDays) + 1);
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
  }, [expiryNotifyDays]);
  const expiringDocsQuery = useQuery({
    queryKey: ["rider-documents-expiring", expiryCutoff],
    queryFn: () =>
      fetchAllRows<{
        id: string;
        rider_id: string;
        doc_type: string;
        expiry_date: string | null;
        label: string | null;
        card_number: string | null;
        riders: { rider_name: string | null } | null;
      }>(({ from, to }) =>
        supabase
          .from("rider_documents")
          .select("id, rider_id, doc_type, expiry_date, label, card_number, riders(rider_name)")
          .not("expiry_date", "is", null)
          .lte("expiry_date", expiryCutoff)
          .order("id", { ascending: true })
          .range(from, to),
      ),
    enabled: !!adminCheck.data?.isAdmin,
    refetchInterval: 5 * 60_000,
  });
  // One operating card is stored as one document row per rider sharing it —
  // a card shared by three riders would otherwise count (and alert) three
  // times. Grouping by (doc type, card number) makes it one alert per card,
  // the same grouping the Expiry Alerts page itself uses, so the badge, the
  // bell and the page all show the same real number.
  const expiringDocGroups = useMemo(() => {
    type ExpiringDoc = NonNullable<(typeof expiringDocsQuery)["data"]>[number];
    const groups = new Map<string, { first: ExpiringDoc; names: string[] }>();
    for (const d of expiringDocsQuery.data ?? []) {
      const card = d.card_number?.trim();
      const key = isOperatingCardDocType(d.doc_type) && card ? `${d.doc_type}::${card}` : d.id;
      const name = d.riders?.rider_name || "—";
      const g = groups.get(key);
      if (g) g.names.push(name);
      else groups.set(key, { first: d, names: [name] });
    }
    return [...groups.entries()].map(([key, g]) => ({ key, ...g }));
  }, [expiringDocsQuery.data]);

  const expiryAlerts = useMemo<ExpiryAlertItem[]>(() => {
    return expiringDocGroups
      .filter((g) => docTypeNeedsExpiry(g.first.doc_type))
      .map((g) => ({ ...g, daysLeft: computeDocStatus(g.first.expiry_date).daysLeft }))
      .filter(
        (g): g is typeof g & { daysLeft: number } =>
          g.daysLeft !== null && g.daysLeft <= expiryNotifyDays,
      )
      .sort((a, b) => a.daysLeft - b.daysLeft)
      .map((g) => {
        const d = g.first;
        const docLabel = isCustomDocType(d.doc_type)
          ? (d.label ?? "")
          : t(`documents.type.${d.doc_type}` as TranslationKey);
        const card = d.card_number?.trim();
        const title =
          isOperatingCardDocType(d.doc_type) && card
            ? `${docLabel} ${card} — ${g.names.join("، ")}`
            : `${g.names[0]} — ${docLabel}`;
        return {
          id: g.key,
          title,
          status: g.daysLeft <= 0 ? ("expired" as const) : ("warning" as const),
          daysLeft: g.daysLeft,
        };
      });
  }, [expiringDocGroups, expiryNotifyDays, t]);

  // Same idea, for the company's own official documents (commercial
  // register, tax certificate, ...) — badges the Company Profile nav item.
  const expiringCompanyDocsQuery = useQuery({
    queryKey: ["company-documents-expiring"],
    queryFn: async () => {
      const { data, error } = await supabase.from("company_documents").select("expiry_date");
      if (error) throw error;
      return data;
    },
    enabled: !!adminCheck.data?.isAdmin && !isStaff,
    refetchInterval: 5 * 60_000,
  });
  // The Live page's link state, for the pulsing dot on its nav item.
  const liveStatusQuery = useQuery({
    queryKey: ["hurrier-status"],
    queryFn: async () => {
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const { data, error } = await (supabase as any).rpc("get_hurrier_status");
      if (error) throw error;
      const row = (data as { status: string; last_synced_at: string | null }[] | null)?.[0];
      return row ?? null;
    },
    enabled: !!adminCheck.data?.isAdmin && adminCheck.data?.ridersAccess !== "none",
    refetchInterval: 2 * 60_000,
  });
  const liveConnected = liveStatusQuery.data?.status === "connected";

  const expiringCompanyDocsCount = useMemo(
    () =>
      (expiringCompanyDocsQuery.data ?? []).filter(
        (d) => d.expiry_date != null && computeDocStatus(d.expiry_date).status !== "ok",
      ).length,
    [expiringCompanyDocsQuery.data],
  );

  const signOut = async () => {
    await queryClient.cancelQueries();
    queryClient.clear();
    clearPersistentState();
    await supabase.auth.signOut();
    navigate({ to: "/auth", replace: true });
  };

  if (adminCheck.isLoading) {
    return (
      <div className="flex min-h-screen items-center justify-center">
        <Loader2 className="h-8 w-8 animate-spin text-muted-foreground" />
      </div>
    );
  }

  if (adminCheck.data?.isSuperAdmin) {
    return <Navigate to="/super-admin" replace />;
  }

  if (!adminCheck.data?.isAdmin || !adminCheck.data?.companyId) {
    return (
      <div className="flex min-h-screen items-center justify-center px-4">
        <Card className="animate-in fade-in slide-in-from-bottom-2 max-w-md duration-500">
          <CardContent className="pt-6 text-center">
            <AlertCircle className="mx-auto mb-3 h-10 w-10 text-destructive" />
            <h3 className="text-lg font-semibold">{t("admin.unauthorizedTitle")}</h3>
            <p className="mt-2 text-sm text-muted-foreground">{t("admin.unauthorizedDesc")}</p>
            <Button variant="outline" className="mt-4" onClick={signOut}>
              {t("admin.signOutButton")}
            </Button>
          </CardContent>
        </Card>
      </div>
    );
  }

  const leafAllowed = (leaf: NavLeaf) => {
    if (leaf.to === "/admin/account") return isStaff;
    const gate = PAGE_ACCESS[leaf.to];
    return gate ? gate(adminCheck.data!) : !isStaff;
  };

  // "My account" lives in the sidebar for staff (their one place to see
  // their own info/permissions and change their password) but not for real
  // admins, who already manage that through Company Profile. A group (e.g.
  // Reports) is kept only if at least one of its children survives the
  // filter, and only with those children.
  const visibleNavTabs: NavEntry[] = NAV_TABS.map((tab): NavEntry | null => {
    if ("children" in tab) {
      const children = tab.children.filter(leafAllowed);
      return children.length > 0 ? { ...tab, children } : null;
    }
    return leafAllowed(tab) ? tab : null;
  }).filter((tab): tab is NavEntry => tab !== null);

  const firstVisibleTo = visibleNavTabs.flatMap((tab) =>
    "children" in tab ? tab.children : [tab],
  )[0]?.to;

  // Both admins and staff only see the pages their (plan-intersected)
  // permissions grant — bounce them to the first one they have if they
  // land anywhere else.
  const currentPageAllowed =
    pathname === "/admin/account"
      ? isStaff
      : (PAGE_ACCESS[pathname]?.(adminCheck.data) ?? !isStaff);
  if (!currentPageAllowed) {
    if (firstVisibleTo) return <Navigate to={firstVisibleTo} replace />;
    return (
      <div className="flex min-h-screen items-center justify-center px-4">
        <Card className="animate-in fade-in slide-in-from-bottom-2 max-w-md duration-500">
          <CardContent className="pt-6 text-center">
            <AlertCircle className="mx-auto mb-3 h-10 w-10 text-destructive" />
            <h3 className="text-lg font-semibold">{t("admin.noPermissionsTitle")}</h3>
            <p className="mt-2 text-sm text-muted-foreground">{t("admin.noPermissionsDesc")}</p>
            <Button variant="outline" className="mt-4" onClick={signOut}>
              {t("admin.signOutButton")}
            </Button>
          </CardContent>
        </Card>
      </div>
    );
  }

  if (adminCheck.data.isSuspended) {
    return (
      <div className="flex min-h-screen items-center justify-center px-4">
        <Card className="animate-in fade-in slide-in-from-bottom-2 max-w-md duration-500">
          <CardContent className="pt-6 text-center">
            <Lock className="mx-auto mb-3 h-10 w-10 text-destructive" />
            <h3 className="text-lg font-semibold">{t("admin.suspendedTitle")}</h3>
            <p className="mt-2 text-sm text-muted-foreground">{t("admin.suspendedDesc")}</p>
            <Button variant="outline" className="mt-4" onClick={signOut}>
              {t("admin.signOutButton")}
            </Button>
          </CardContent>
        </Card>
      </div>
    );
  }

  const companyName = adminCheck.data.companyName;
  const companyLogoUrl = adminCheck.data.companyLogoUrl;
  const email = user.email ?? "";

  // `collapsed` is the desktop icon-only sidebar; the mobile drawer always
  // shows full labels.
  const renderNavLink = (tab: NavLeaf, collapsed: boolean) => {
    const badgeCount =
      tab.to === "/admin/expiry-alerts"
        ? expiryAlerts.length
        : tab.to === "/admin/company-profile"
          ? expiringCompanyDocsCount
          : 0;
    // The expiry-alerts badge shows the real count, matching the number the
    // page itself lists — only the company-profile one (a much smaller,
    // bounded set of documents) still caps at "9+".
    const badgeCapsAtNine = tab.to === "/admin/company-profile";
    const badgeTooltipKey =
      tab.to === "/admin/company-profile"
        ? ("companyProfile.expiringBadgeTooltip" as const)
        : ("documents.expiringBadgeTooltip" as const);
    return (
      <Link
        key={tab.to}
        to={tab.to}
        activeOptions={{ exact: tab.exact }}
        title={
          collapsed
            ? badgeCount > 0
              ? `${t(tab.key)} · ${t(badgeTooltipKey)} (${badgeCount})`
              : t(tab.key)
            : undefined
        }
        className={`${NAV_LINK_CLASS} ${collapsed ? "justify-center" : ""}`}
        activeProps={{ className: NAV_LINK_ACTIVE_CLASS }}
      >
        <span className="relative shrink-0">
          <tab.icon className="h-4 w-4" />
          {tab.to === "/admin/live" && liveConnected && (
            <span className="absolute -end-1 -top-1 flex h-2.5 w-2.5">
              <span className="absolute inline-flex h-full w-full animate-ping rounded-full bg-emerald-500 opacity-75 motion-reduce:animate-none" />
              <span className="relative inline-flex h-2.5 w-2.5 rounded-full border border-background bg-emerald-500" />
            </span>
          )}
          {badgeCount > 0 && (
            <span
              title={t(badgeTooltipKey)}
              className="absolute -end-1.5 -top-1.5 flex h-3.5 w-3.5 items-center justify-center rounded-full bg-destructive text-[9px] font-semibold text-destructive-foreground"
            >
              {badgeCapsAtNine && badgeCount > 9 ? "9+" : badgeCount}
            </span>
          )}
        </span>
        <span
          className={`overflow-hidden whitespace-nowrap transition-all duration-300 ${
            collapsed ? "max-w-0 opacity-0" : "max-w-40 opacity-100"
          }`}
        >
          {t(tab.key)}
        </span>
      </Link>
    );
  };

  // A group header toggles open/closed instead of navigating — it's shown
  // open either because the admin toggled it themselves, or because the
  // page they're currently on is one of its children (so landing on
  // /admin/reports-monthly directly still shows that item in context).
  const renderNavEntry = (entry: NavEntry, collapsed: boolean) => {
    if (!("children" in entry)) return renderNavLink(entry, collapsed);
    const isChildActive = entry.children.some((c) =>
      c.exact ? pathname === c.to : pathname.startsWith(c.to),
    );
    const isOpen = openGroups.has(entry.key) || isChildActive;
    return (
      <div key={entry.key}>
        <button
          type="button"
          onClick={() => toggleGroup(entry.key)}
          title={collapsed ? t(entry.key) : undefined}
          className={`${NAV_LINK_CLASS} w-full ${collapsed ? "justify-center" : "justify-between"}`}
        >
          <span className="flex min-w-0 items-center gap-2">
            <entry.icon className="h-4 w-4 shrink-0" />
            <span
              className={`overflow-hidden whitespace-nowrap transition-all duration-300 ${
                collapsed ? "max-w-0 opacity-0" : "max-w-40 opacity-100"
              }`}
            >
              {t(entry.key)}
            </span>
          </span>
          {!collapsed && (
            <ChevronDown
              className={`h-3.5 w-3.5 shrink-0 transition-transform duration-200 ${
                isOpen ? "rotate-180" : ""
              }`}
            />
          )}
        </button>
        {isOpen && (
          <div
            className={
              collapsed
                ? "flex flex-col items-center gap-1 pt-1"
                : "ms-3 flex flex-col gap-1 border-s ps-2 pt-1"
            }
          >
            {entry.children.map((child) => renderNavLink(child, collapsed))}
          </div>
        )}
      </div>
    );
  };

  return (
    <div className="relative min-h-screen bg-muted/30">
      {/* overflow-hidden lives on the blob layer itself, not here — putting it
          on this wrapper would make the sidebar's position:sticky treat this
          div as its scroll container instead of the page, breaking the
          "stays put while scrolling" behavior entirely. */}
      {/* Decorative drifting blobs — purely visual, so they're pulled out of
          the tab order and frozen for anyone who prefers reduced motion.
          Fixed so they stay put behind the sidebar/content while scrolling. */}
      <div aria-hidden className="pointer-events-none fixed inset-0 overflow-hidden">
        <div
          className="animate-blob absolute -left-24 -top-24 h-72 w-72 rounded-full bg-[oklch(0.6_0.118_184.704)]/15 blur-3xl motion-reduce:animate-none"
          style={{ animationDelay: "0s" }}
        />
        <div
          className="animate-blob absolute -right-16 top-1/3 h-80 w-80 rounded-full bg-[oklch(0.627_0.265_303.9)]/10 blur-3xl motion-reduce:animate-none"
          style={{ animationDelay: "-5s" }}
        />
        <div
          className="animate-blob absolute -bottom-24 left-1/3 h-64 w-64 rounded-full bg-primary/10 blur-3xl motion-reduce:animate-none"
          style={{ animationDelay: "-10s" }}
        />
      </div>

      <header className="relative border-b bg-background">
        <div className="mx-auto flex max-w-[1920px] items-center justify-between gap-2 px-3 py-3 sm:gap-3 sm:px-4 sm:py-4">
          <div className="flex min-w-0 items-center gap-2 sm:gap-3 md:gap-4">
            <MobileNavDrawer title={companyName ?? t("admin.headerTitle")}>
              {visibleNavTabs.map((tab) => renderNavEntry(tab, false))}
            </MobileNavDrawer>
            {companyLogoUrl ? (
              <img
                src={companyLogoUrl}
                alt={companyName ?? ""}
                className="h-12 w-12 shrink-0 rounded-xl border border-border bg-background object-contain p-1 sm:h-16 sm:w-16"
              />
            ) : (
              <div className="flex h-12 w-12 shrink-0 items-center justify-center rounded-xl bg-primary/10 text-primary sm:h-16 sm:w-16">
                <Building2 className="h-6 w-6 sm:h-8 sm:w-8" />
              </div>
            )}
            <h1 className="line-clamp-2 min-w-0 text-xs font-semibold leading-snug sm:text-sm md:text-base">
              {companyName ?? t("admin.headerTitle")}
            </h1>
          </div>
          <div className="flex shrink-0 items-center gap-1 sm:gap-2">
            {documentsAccess !== "none" && (
              <ExpiryAlertsBell alerts={expiryAlerts} notifyDays={expiryNotifyDays} t={t} />
            )}
            {!isStaff && (
              <NotificationBell
                announcements={announcementsQuery.data?.announcements ?? []}
                unreadCount={announcementsQuery.data?.unreadCount ?? 0}
                t={t}
                onOpen={() => {
                  const unreadIds = (announcementsQuery.data?.announcements ?? [])
                    .filter((a) => !a.isRead)
                    .map((a) => a.id);
                  if (unreadIds.length === 0) return;
                  markAnnouncementsReadFn({ data: { ids: unreadIds } }).then(() =>
                    queryClient.invalidateQueries({ queryKey: ["announcements"] }),
                  );
                }}
              />
            )}
            <UserMenu
              name={adminCheck.data?.displayName || email.split("@")[0] || email}
              subtitle={email}
              onSignOut={signOut}
            >
              <DropdownMenuItem asChild className="cursor-pointer gap-2">
                {isStaff ? (
                  <Link to="/admin/account">
                    <UserCog className="h-4 w-4" />
                    {t("admin.navAccount")}
                  </Link>
                ) : (
                  <Link to="/admin/company-profile">
                    <Landmark className="h-4 w-4" />
                    {t("admin.navCompanyProfile")}
                  </Link>
                )}
              </DropdownMenuItem>
            </UserMenu>
          </div>
        </div>
      </header>

      <div className="relative mx-auto max-w-[1920px] gap-4 p-3 md:flex md:items-start md:p-4">
        <aside
          className={`hidden shrink-0 overflow-hidden transition-[width] duration-300 ease-in-out md:sticky md:top-6 md:block ${
            sidebarOpen ? "md:w-56" : "md:w-14"
          }`}
        >
          <button
            type="button"
            onClick={toggleSidebar}
            title={sidebarOpen ? t("admin.hideSidebar") : t("admin.showSidebar")}
            className={`mb-2 flex w-full items-center gap-2 rounded-lg border px-3 py-2 text-sm font-medium text-muted-foreground transition-colors duration-300 hover:bg-accent hover:text-foreground ${
              sidebarOpen ? "justify-between" : "justify-center"
            }`}
          >
            <span
              className={`overflow-hidden whitespace-nowrap transition-all duration-300 ${
                sidebarOpen ? "max-w-32 opacity-100" : "max-w-0 opacity-0"
              }`}
            >
              {t("admin.hideSidebar")}
            </span>
            <PanelLeftClose
              className={`h-4 w-4 shrink-0 transition-transform duration-300 ease-in-out ${
                sidebarOpen ? "" : "rotate-180"
              }`}
            />
          </button>

          <nav className="flex flex-col gap-1 p-1">
            {visibleNavTabs.map((tab) => renderNavEntry(tab, !sidebarOpen))}
          </nav>
        </aside>

        {/* Keyed on the display calendar so every page's memoized date
            labels are rebuilt when it's switched from the account menu. */}
        <main key={calendar} className="min-w-0 flex-1 space-y-6">
          <Outlet />
        </main>
      </div>
    </div>
  );
}
