import { createFileRoute } from "@tanstack/react-router";
import { runSweep } from "@/lib/job-runner.server";
import { runApprovalEscalationSweep } from "@/lib/approval-escalation.functions";

/**
 * Two jobs: the listing periods (listing-lifecycle.server.ts: reminders, and listings whose time or notice is over), then the
 * Gate 1 approval-queue escalation sweep (reminders at the first/second
 * thresholds, "stalled" flag at the third). Bounded to 200 items per run and
 * idempotent — each stage stamps the row it acted on.
 *
 * TODO(cron): schedule an hourly POST here (pg_cron + pg_net) with the
 * project's publishable key in the `apikey` header. Manual POSTs work today.
 */
export const Route = createFileRoute("/api/public/listing-approval-escalation")({
  server: {
    handlers: {
      POST: async ({ request }) =>
        runSweep(request, "listing-approval-escalation", async () => {
          const { supabaseAdmin } = await import("@/integrations/supabase/admin.server");
          const { runListingPeriods } = await import("@/lib/listing-lifecycle.server");
          const periods = await runListingPeriods(supabaseAdmin as never);
          const result = await runApprovalEscalationSweep(
            supabaseAdmin as unknown as { from: (t: string) => any },
          );
          return { ...result, periods };
        }),
    },
  },
});
