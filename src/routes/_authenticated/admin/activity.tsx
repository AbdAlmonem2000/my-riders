import { createFileRoute } from "@tanstack/react-router";
import { ActivityLogCard } from "@/components/activity-log-card";
import { useLanguage } from "@/lib/i18n";

// The company's activity log (who added, edited or deleted what) for a
// staff member the admin granted it to — the main account has the same log
// on the Users page. Staff names come from the server with the log itself.
export const Route = createFileRoute("/_authenticated/admin/activity")({
  component: AdminActivity,
});

function AdminActivity() {
  const { t, lang } = useLanguage();
  return (
    <div className="animate-in fade-in slide-in-from-bottom-2 space-y-6 duration-500">
      <ActivityLogCard t={t} lang={lang} />
    </div>
  );
}
