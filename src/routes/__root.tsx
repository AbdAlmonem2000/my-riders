import { clearPersistentState } from "@/lib/use-persistent-state";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  Outlet,
  createRootRouteWithContext,
  useRouter,
  useRouterState,
  HeadContent,
  Scripts,
  Link,
} from "@tanstack/react-router";
import { useEffect, type ReactNode } from "react";
import { Toaster } from "@/components/ui/sonner";
import { SiteFooter } from "@/components/site-footer";
import { LanguageProvider, useLanguage } from "@/lib/i18n";
import { ThemeProvider } from "@/lib/theme";
import { PublicHeader } from "@/components/public-header";
import { NavigationProgress } from "@/components/navigation-progress";
import { PwaInstallButton } from "@/components/pwa-install-button";
import { clearAppBadge } from "@/lib/app-badge";
import { supabase } from "@/integrations/supabase/client";

import appCss from "../styles.css?url";

function NotFoundComponent() {
  const { t } = useLanguage();
  return (
    <div className="flex min-h-screen items-center justify-center bg-background px-4">
      <div className="animate-in fade-in zoom-in-95 max-w-md text-center duration-500">
        <h1 className="text-7xl font-bold text-foreground">404</h1>
        <h2 className="mt-4 text-xl font-semibold">{t("root.notFoundTitle")}</h2>
        <p className="mt-2 text-sm text-muted-foreground">{t("root.notFoundDesc")}</p>
        <div className="mt-6">
          <Link
            to="/"
            className="inline-flex items-center justify-center rounded-md bg-primary px-4 py-2 text-sm font-medium text-primary-foreground transition-all hover:scale-105 hover:bg-primary/90"
          >
            {t("root.backHome")}
          </Link>
        </div>
      </div>
    </div>
  );
}

// After a new version is deployed, a tab that was already open still asks
// for the old version's page files, which no longer exist. Reload once to
// pick up the new version instead of showing an error — at most once a
// minute, so a genuinely broken network can't cause a reload loop.
const STALE_RELOAD_KEY = "staleChunkReloadAt";
function isStaleChunkError(error: unknown): boolean {
  const message = error instanceof Error ? error.message : String(error ?? "");
  return /dynamically imported module|Importing a module script failed|error loading dynamically|Failed to fetch dynamically/i.test(
    message,
  );
}
function reloadForNewVersion(): boolean {
  try {
    const last = Number(sessionStorage.getItem(STALE_RELOAD_KEY) ?? 0);
    if (Date.now() - last < 60_000) return false;
    sessionStorage.setItem(STALE_RELOAD_KEY, String(Date.now()));
  } catch {
    // Storage unavailable — still reload once.
  }
  window.location.reload();
  return true;
}
if (typeof window !== "undefined") {
  window.addEventListener("vite:preloadError", (event) => {
    if (reloadForNewVersion()) event.preventDefault();
  });
}

function ErrorComponent({ error, reset }: { error: Error; reset: () => void }) {
  const router = useRouter();
  const { t } = useLanguage();
  useEffect(() => {
    if (isStaleChunkError(error) && reloadForNewVersion()) return;
    console.error("Unhandled page error", error);
  }, [error]);

  return (
    <div className="flex min-h-screen items-center justify-center bg-background px-4">
      <div className="animate-in fade-in zoom-in-95 max-w-md text-center duration-500">
        <h1 className="text-xl font-semibold">{t("root.errorTitle")}</h1>
        <p className="mt-2 text-sm text-muted-foreground">{error.message}</p>
        <div className="mt-6 flex flex-wrap justify-center gap-2">
          <button
            onClick={() => {
              router.invalidate();
              reset();
            }}
            className="inline-flex items-center justify-center rounded-md bg-primary px-4 py-2 text-sm font-medium text-primary-foreground transition-transform hover:scale-105 hover:bg-primary/90"
          >
            {t("root.retryButton")}
          </button>
          <a
            href="/"
            className="inline-flex items-center justify-center rounded-md border border-input bg-background px-4 py-2 text-sm font-medium transition-colors hover:bg-accent"
          >
            {t("root.homeButton")}
          </a>
        </div>
      </div>
    </div>
  );
}

export const Route = createRootRouteWithContext<{ queryClient: QueryClient }>()({
  head: () => ({
    meta: [
      { charSet: "utf-8" },
      { name: "viewport", content: "width=device-width, initial-scale=1" },
      { title: "نظام مندوبي" },
      { name: "description", content: "نظام إدارة واستعلام تقارير أداء ورواتب المناديب الشهرية." },
      { property: "og:title", content: "نظام مندوبي" },
      {
        property: "og:description",
        content: "نظام إدارة واستعلام تقارير أداء ورواتب المناديب الشهرية.",
      },
      { property: "og:type", content: "website" },
      { name: "twitter:card", content: "summary_large_image" },
      { name: "theme-color", content: "#1e2a4a" },
      { name: "mobile-web-app-capable", content: "yes" },
      { name: "apple-mobile-web-app-capable", content: "yes" },
      { name: "apple-mobile-web-app-status-bar-style", content: "black-translucent" },
      { name: "apple-mobile-web-app-title", content: "مندوبي" },
    ],
    links: [
      { rel: "stylesheet", href: appCss },
      { rel: "icon", href: "/favicon.png", type: "image/png" },
      { rel: "manifest", href: "/manifest.webmanifest" },
      { rel: "apple-touch-icon", href: "/logo.png" },
    ],
  }),
  shellComponent: RootShell,
  component: RootComponent,
  notFoundComponent: NotFoundComponent,
  errorComponent: ErrorComponent,
});

// Runs before hydration so the page never paints the wrong theme for a
// split second — reads the same source ThemeProvider's initial state does
// (localStorage, else the OS preference) and sets the class immediately.
const NO_FLASH_THEME_SCRIPT = `(function(){try{var t=localStorage.getItem("theme");if(t!=="light"&&t!=="dark"){t=matchMedia("(prefers-color-scheme: dark)").matches?"dark":"light";}if(t==="dark")document.documentElement.classList.add("dark");}catch(e){}})();`;

function RootShell({ children }: { children: ReactNode }) {
  return (
    <html lang="ar" dir="rtl">
      <head>
        <script dangerouslySetInnerHTML={{ __html: NO_FLASH_THEME_SCRIPT }} />
        <HeadContent />
      </head>
      <body>
        {children}
        <Scripts />
      </body>
    </html>
  );
}

function RootComponent() {
  const { queryClient } = Route.useRouteContext();
  // The signed-in areas and the rider page have their own header with an
  // account menu; every other page gets the shared public one.
  const hasOwnHeader = useRouterState({
    select: (s) => /^\/(admin|super-admin|rider)(\/|$)/.test(s.location.pathname),
  });

  useEffect(() => {
    if ("serviceWorker" in navigator) {
      navigator.serviceWorker.register("/sw.js").catch(() => {});
    }
  }, []);

  // Every cached query (["is-admin"] → companyId, riders, reports, ...) is
  // keyed without the user, so it must never outlive the account that
  // fetched it. Whenever the signed-in user changes — a session that expired
  // without pressing "sign out", or another tab signing into a different
  // company (supabase syncs the session across tabs) — drop the whole cache.
  // A tab that was showing another account's pages is reloaded outright so
  // no in-memory state of the old company survives.
  useEffect(() => {
    let currentUserId: string | null | undefined;
    void supabase.auth.getSession().then(({ data }) => {
      if (currentUserId === undefined) currentUserId = data.session?.user.id ?? null;
    });
    const { data: sub } = supabase.auth.onAuthStateChange((_event, session) => {
      const nextUserId = session?.user.id ?? null;
      if (currentUserId === undefined) {
        currentUserId = nextUserId;
        return;
      }
      if (nextUserId === currentUserId) return;
      const hadOtherUser = currentUserId !== null;
      currentUserId = nextUserId;
      void queryClient.cancelQueries();
      queryClient.clear();
      if (hadOtherUser) clearPersistentState();
      if (!hadOtherUser) return;
      const onPrivatePage = /^\/(admin|super-admin)(\/|$)/.test(window.location.pathname);
      if (nextUserId === null) {
        if (onPrivatePage) window.location.replace("/auth");
      } else if (onPrivatePage || window.location.pathname === "/auth") {
        window.location.reload();
      }
    });
    return () => sub.subscription.unsubscribe();
  }, [queryClient]);

  useEffect(() => {
    clearAppBadge();
    const onVisible = () => {
      if (document.visibilityState === "visible") clearAppBadge();
    };
    document.addEventListener("visibilitychange", onVisible);
    return () => document.removeEventListener("visibilitychange", onVisible);
  }, []);

  return (
    <QueryClientProvider client={queryClient}>
      <ThemeProvider>
        <LanguageProvider>
          {!hasOwnHeader && <PublicHeader />}
          <NavigationProgress />
          <Outlet />
          <SiteFooter />
          <PwaInstallButton />
          <Toaster richColors position="top-center" />
        </LanguageProvider>
      </ThemeProvider>
    </QueryClientProvider>
  );
}
