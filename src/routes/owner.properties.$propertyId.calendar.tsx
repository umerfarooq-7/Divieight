import { useEffect } from "react";
import { createFileRoute, Link, useNavigate } from "@tanstack/react-router";
import { useQuery } from "@tanstack/react-query";
import { useServerFn } from "@tanstack/react-start";
import { toast } from "sonner";
import { PublishedSchedule } from "@/components/PublishedSchedule";
import { UseScheduleSelection } from "@/components/UseScheduleSelection";
import { OwnerLoading, OwnerPageShell } from "@/components/owner/useOwnerProperty";
import { useAuth } from "@/hooks/use-auth";
import { formatDate } from "@/lib/format-date";
import { getOwnerCalendar } from "@/lib/use-calendar.functions";
import { cn } from "@/lib/utils";

export const Route = createFileRoute("/owner/properties/$propertyId/calendar")({
  head: () => ({
    meta: [
      { title: "Use Schedule — divieight" },
      { name: "description", content: "Rank your holidays and see your weeks at this home." },
      { property: "og:title", content: "Use Schedule — divieight" },
      { property: "og:type", content: "website" },
      { name: "twitter:card", content: "summary" },
    ],
  }),
  validateSearch: (search: Record<string, unknown>): { year?: number } => {
    const year = Number(search.year);
    return Number.isInteger(year) ? { year } : {};
  },
  component: OwnerCalendarPage,
});

function OwnerCalendarPage() {
  const { propertyId } = Route.useParams();
  const { year: requestedYear } = Route.useSearch();
  const { user, loading: authLoading } = useAuth();
  const navigate = useNavigate();
  const load = useServerFn(getOwnerCalendar);
  // Also decides who may open the page: everyone with a share of this home, before and after closing.
  const { data, isLoading, isError, refetch } = useQuery({
    queryKey: ["owner-calendar", propertyId, requestedYear ?? "current", user?.id],
    enabled: !!user,
    retry: false,
    queryFn: () => load({ data: { propertyId, year: requestedYear ?? null } }),
  });

  useEffect(() => {
    if (!authLoading && !user)
      navigate({ to: "/owner/login", search: { redirect: window.location.pathname } });
  }, [authLoading, user, navigate]);

  const denied = data?.allowed === false;
  useEffect(() => {
    if (!denied) return;
    toast.error("You don't have ownership in that property.");
    navigate({ to: "/owner" });
  }, [denied, navigate]);

  const year = data?.year ?? null;
  return (
    <OwnerPageShell>
      <Link
        to="/owner/properties/$propertyId"
        params={{ propertyId }}
        className="text-sm text-muted-foreground hover:text-foreground"
      >
        ← Owner dashboard
      </Link>
      <div className="mt-4">
        {isError ? (
          <p className="text-sm text-muted-foreground">
            We couldn't load the Use Schedule.{" "}
            <button
              type="button"
              onClick={() => void refetch()}
              className="font-medium text-primary hover:underline"
            >
              Try again
            </button>
          </p>
        ) : authLoading || !user || isLoading || !data || denied ? (
          <OwnerLoading />
        ) : (
          <>
            <UseScheduleSelection propertyId={propertyId} userId={user.id} />
            <PublishedSchedule propertyId={propertyId} userId={user.id} />
            {year ? (
              <section className="mt-10 border-t border-border pt-6">
                <h2 className="font-display text-lg font-semibold text-foreground">
                  Earlier calendar
                </h2>
                <p className="mt-1 text-sm text-muted-foreground">
                  The {year.year} weeks as they were picked. You have {year.myPicked}.
                </p>
                {data.years.length > 1 ? (
                  <nav aria-label="Calendar year" className="mt-3 flex flex-wrap gap-2">
                    {data.years.map((y) => (
                      <Link
                        key={y}
                        to="/owner/properties/$propertyId/calendar"
                        params={{ propertyId }}
                        search={{ year: y }}
                        className={cn(
                          "inline-flex min-h-9 items-center rounded-md border px-3 text-sm font-medium",
                          y === year.year
                            ? "border-primary bg-primary text-primary-foreground"
                            : "border-border bg-card text-foreground hover:bg-secondary",
                        )}
                      >
                        {y}
                      </Link>
                    ))}
                  </nav>
                ) : null}
                <ol className="mt-3 grid grid-cols-2 gap-2 sm:grid-cols-4 lg:grid-cols-6">
                  {data.weeks.map((w) => (
                    <li
                      key={w.weekNumber}
                      className={cn(
                        "rounded-lg border p-2 text-xs",
                        w.state === "mine"
                          ? "border-primary bg-primary text-primary-foreground"
                          : "border-border bg-card text-muted-foreground",
                      )}
                    >
                      <span className="block font-semibold">
                        Week {w.weekNumber}
                        {w.isHoliday ? " · Holiday" : ""}
                      </span>
                      <span className="block">{formatDate(w.startDate)}</span>
                      <span className="mt-1 block truncate">{w.holderName ?? "Open"}</span>
                    </li>
                  ))}
                </ol>
              </section>
            ) : null}
          </>
        )}
      </div>
    </OwnerPageShell>
  );
}
