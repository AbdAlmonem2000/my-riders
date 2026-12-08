import { QueryClient } from "@tanstack/react-query";
import { createRouter } from "@tanstack/react-router";
import { routeTree } from "./routeTree.gen";

export const getRouter = () => {
  // No defaultOptions meant every query's staleTime was 0 — any remount or
  // even just switching back to the browser tab refetched every query on
  // the page from scratch (refetchOnWindowFocus's default is also true),
  // which is what made the app feel heavy/slow to come back to. A 30s
  // staleTime treats data as fresh for a short window (short enough that a
  // real change — a new upload, an edit — still shows up quickly on the
  // next normal navigation) instead of refetching reflexively, and turning
  // off refetchOnWindowFocus stops every open tab from re-fetching its
  // whole dashboard the moment it regains focus.
  const queryClient = new QueryClient({
    defaultOptions: {
      queries: {
        // Fresh for 2 minutes, and kept in memory for 30 after a page is
        // left — so going back to a page shows its data instantly instead
        // of a full reload (every save on this app already invalidates the
        // queries it changes, so edits still show up right away).
        staleTime: 2 * 60_000,
        gcTime: 30 * 60_000,
        refetchOnWindowFocus: false,
      },
    },
  });

  const router = createRouter({
    routeTree,
    context: { queryClient },
    scrollRestoration: true,
    // Hovering a link already starts loading that page's code, so the click
    // itself feels instant.
    defaultPreload: "intent",
    defaultPreloadStaleTime: 0,
  });

  return router;
};
