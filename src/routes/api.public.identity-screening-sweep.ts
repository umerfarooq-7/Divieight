import { createFileRoute } from "@tanstack/react-router";
import { runSweep } from "@/lib/job-runner.server";

/**
 * Hourly sweep: where the identity provider didn't answer, the member's screening is asked for again. The member has no result until it does.
 *
 * Caller must present the shared secret; the endpoint is idempotent.
 */
export const Route = createFileRoute("/api/public/identity-screening-sweep")({
  server: {
    handlers: {
      POST: async ({ request }) =>
        runSweep(request, "identity-screening-sweep", async () => {
          const { supabaseAdmin } = await import("@/integrations/supabase/admin.server");
          const { retryPendingScreenings } = await import("@/lib/eligibility-engine.server");
          return retryPendingScreenings(supabaseAdmin as never);
        }),
    },
  },
});
