import { createFileRoute } from "@tanstack/react-router";
import { runSweep } from "@/lib/job-runner.server";

/**
 * Scheduled every 15 minutes (use-schedule-cron.sql): opens and closes the Use Schedule's selection windows, reminds Owners without a list, and makes the
 * drafts. Publishing is always done by a person. Caller must present the shared secret; running it twice changes and sends nothing twice.
 */
export const Route = createFileRoute("/api/public/use-schedule-sweep")({
  server: {
    handlers: {
      POST: async ({ request }) =>
        runSweep(request, "use-schedule-sweep", async (db) => {
          const { runUseScheduleSweep } = await import("@/lib/use-schedule-run.server");
          return runUseScheduleSweep(db as never);
        }),
    },
  },
});
