import { createStart, createMiddleware } from "@tanstack/react-start";

import { renderErrorPage } from "./lib/error-page";
import { attachSupabaseAuth } from "@/integrations/supabase/auth-attacher";
import { retryingFetch } from "./lib/retry-fetch";

// Server-function calls from the browser retry on a dropped connection
// instead of failing with "Failed to fetch" mid-edit.
const retryNetworkMiddleware = createMiddleware({ type: "function" }).client(({ next }) =>
  next({ fetch: retryingFetch }),
);

const errorMiddleware = createMiddleware().server(async ({ next }) => {
  try {
    return await next();
  } catch (error) {
    if (error != null && typeof error === "object" && "statusCode" in error) {
      throw error;
    }
    console.error(error);
    return new Response(renderErrorPage(), {
      status: 500,
      headers: { "content-type": "text/html; charset=utf-8" },
    });
  }
});

export const startInstance = createStart(() => ({
  functionMiddleware: [attachSupabaseAuth, retryNetworkMiddleware],
  requestMiddleware: [errorMiddleware],
}));
