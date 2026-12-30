import { useEffect } from "react";
import { createFileRoute, Link, useNavigate } from "@tanstack/react-router";
import { useQuery } from "@tanstack/react-query";
import { useServerFn } from "@tanstack/react-start";
import { toast } from "sonner";
import { OwnerLoading, OwnerPageShell } from "@/components/owner/useOwnerProperty";
import { useAuth } from "@/hooks/use-auth";
import { formatDate } from "@/lib/format-date";
import { getFormerSellerWeeks } from "@/lib/resale.functions";

export const Route = createFileRoute("/owner/former/$propertyId")({
  head: () => ({
    meta: [
      { title: "Your weeks before the sale — divieight" },
      { name: "description", content: "The weeks you had at this home before you sold your shares." },
      { property: "og:title", content: "Your weeks before the sale — divieight" },
      { property: "og:type", content: "website" },
      { name: "twitter:card", content: "summary" },
      { name: "robots", content: "noindex" },
    ],
  }),
  component: FormerSellerPage,
});

/**
 * For someone who sold every share in this property: only the weeks that began before the sale, read-only.
 * Nothing else of the owner area opens for them.
 */
function FormerSellerPage() {
  const { propertyId } = Route.useParams();
  const { user, loading: authLoading } = useAuth();
  const navigate = useNavigate();
  const load = useServerFn(getFormerSellerWeeks);
  const { data, isLoading, isError } = useQuery({
    queryKey: ["former-seller-weeks", propertyId, user?.id],
    enabled: !!user,
    retry: false,
    queryFn: () => load({ data: { propertyId } }),
  });

  useEffect(() => {
    if (!authLoading && !user) navigate({ to: "/owner/login", search: { redirect: window.location.pathname } });
  }, [authLoading, user, navigate]);

  const denied = data?.allowed === false;
  useEffect(() => {
    if (!denied) return;
    toast.error("There's nothing to show here.");
    navigate({ to: "/owner" });
  }, [denied, navigate]);

  const weeks = data?.weeks ?? [];
  const running = weeks.filter((w) => w.running);
  const past = weeks.filter((w) => !w.running);
  return (
    <OwnerPageShell>
      <h1 className="font-display text-2xl font-semibold text-foreground sm:text-3xl">Your weeks before the sale</h1>
      <p className="mt-1 max-w-3xl text-sm text-muted-foreground">
        You sold your shares{data?.propertyLabel ? ` in ${data.propertyLabel}` : ""}. A week that had begun stays yours until it ends. All later weeks went to the new Owner.
      </p>
      <div className="mt-6 space-y-6">
        {isError ? (
          <p className="text-sm text-muted-foreground">We couldn't load your weeks.</p>
        ) : authLoading || isLoading || !data || denied ? (
          <OwnerLoading />
        ) : weeks.length === 0 ? (
          <p className="rounded-xl border border-dashed border-border p-8 text-center text-sm text-muted-foreground">You had no weeks here before the sale.</p>
        ) : (
          <>
            <WeekList title="Now" weeks={running} />
            <WeekList title="Past" weeks={past} />
          </>
        )}
      </div>
      <p className="mt-8 text-xs text-muted-foreground">
        <Link to="/owner" className="hover:text-foreground">
          Back
        </Link>
      </p>
    </OwnerPageShell>
  );
}

function WeekList({ title, weeks }: { title: string; weeks: Array<{ startDate: string; endDate: string; isHoliday: boolean }> }) {
  if (weeks.length === 0) return null;
  return (
    <section>
      <h2 className="font-display text-lg font-semibold text-foreground">{title}</h2>
      <ul className="mt-3 space-y-2">
        {weeks.map((w) => (
          <li key={w.startDate} className="rounded-xl border border-border bg-card p-4 text-sm text-foreground">
            {formatDate(w.startDate)} to {formatDate(w.endDate)}
            {w.isHoliday ? <span className="ml-2 rounded-full bg-muted px-2 py-0.5 text-xs text-muted-foreground">Holiday week</span> : null}
          </li>
        ))}
      </ul>
    </section>
  );
}
