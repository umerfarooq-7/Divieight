import { Link } from "@tanstack/react-router";
import { useQuery } from "@tanstack/react-query";
import { useServerFn } from "@tanstack/react-start";
import { getUseScheduleOverview } from "@/lib/use-schedule.functions";
import type { OverviewItem } from "@/lib/use-schedule-admin.server";

const KINDS: Record<OverviewItem["kind"], string> = {
  overdue: "Overdue",
  review: "Waiting for you",
  blocked: "Blocked",
  open: "Window open",
};

/** The homes whose Use Schedule needs the Administrator, on the main admin page. */
export function UseScheduleOverview() {
  const load = useServerFn(getUseScheduleOverview);
  const { data, isError } = useQuery({
    queryKey: ["use-schedule-overview"],
    retry: false,
    queryFn: () => load(),
  });
  if (!data && !isError) return null;
  return (
    <section className="mt-8 rounded-xl border border-border bg-card p-5 shadow-sm">
      <h2 className="text-sm font-semibold text-foreground">Use Schedule</h2>
      {isError ? (
        <p className="mt-2 text-sm text-muted-foreground">
          The Use Schedule list couldn't be loaded.
        </p>
      ) : !data!.length ? (
        <p className="mt-2 text-sm text-muted-foreground">Nothing needs your attention.</p>
      ) : (
        <ul className="mt-2 divide-y divide-border">
          {data!.map((i) => (
            <li key={`${i.propertyId}${i.kind}${i.text}`} className="py-2 text-sm">
              <span
                className={
                  i.kind === "overdue" || i.kind === "blocked"
                    ? "font-semibold text-destructive"
                    : "font-semibold text-foreground"
                }
              >
                {KINDS[i.kind]}
              </span>{" "}
              <Link
                to="/admin/properties/$id/calendar"
                params={{ id: i.propertyId }}
                className="font-medium text-primary hover:underline"
              >
                {i.label}
              </Link>
              <span className="block text-muted-foreground">{i.text}</span>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
