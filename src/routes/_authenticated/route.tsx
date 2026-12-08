import { createFileRoute, Outlet, redirect } from "@tanstack/react-router";
import { supabase } from "@/integrations/supabase/client";

export const Route = createFileRoute("/_authenticated")({
  ssr: false,
  // Runs on EVERY page change. getUser() asked Supabase's auth server each
  // time (a full network round-trip before the next page could even start);
  // getSession() reads the locally stored session (refreshing it only when
  // it has expired). This is just the redirect-to-login guard — every
  // actual read/write is still checked server-side against the token.
  beforeLoad: async () => {
    const { data, error } = await supabase.auth.getSession();
    const user = data.session?.user;
    if (error || !user) throw redirect({ to: "/auth" });
    return { user };
  },
  component: () => <Outlet />,
});
