import { useEffect } from "react";
import { createFileRoute, Link, useNavigate } from "@tanstack/react-router";
import { useQuery } from "@tanstack/react-query";
import { useServerFn } from "@tanstack/react-start";
import { toast } from "sonner";
import { OwnerLoading, OwnerPageShell } from "@/components/owner/useOwnerProperty";
import { useAuth } from "@/hooks/use-auth";
import { formatCents } from "@/lib/bank-feed-display";
import { DISTRIBUTION_STATUS_LABELS, PAYMENT_STATUS_LABELS } from "@/lib/distributions";
import { formatDate } from "@/lib/format-date";
import { getOwnerDistributions } from "@/lib/distributions.functions";

export const Route = createFileRoute("/owner/properties/$propertyId/distributions")({
  head: () => ({
    meta: [
      { title: "Distributions — divieight" },
      { name: "description", content: "Your distributions from this home's LLC." },
      { property: "og:title", content: "Distributions — divieight" },
      { property: "og:type", content: "website" },
      { name: "twitter:card", content: "summary" },
    ],
  }),
  component: OwnerDistributionsPage,
});

function OwnerDistributionsPage() {
  const { propertyId } = Route.useParams();
  const { user, loading: authLoading } = useAuth();
  const navigate = useNavigate();
  const load = useServerFn(getOwnerDistributions);
  const { data, isLoading, isError, refetch } = useQuery({ queryKey: ["owner-distributions", propertyId, user?.id], enabled: !!user, retry: false, queryFn: () => load({ data: { propertyId } }) });

  useEffect(() => {
    if (!authLoading && !user) navigate({ to: "/owner/login", search: { redirect: window.location.pathname } });
  }, [authLoading, user, navigate]);
  const denied = data?.allowed === false;
  useEffect(() => {
    if (!denied) return;
    toast.error("You don't have ownership in that property.");
    navigate({ to: "/owner" });
  }, [denied, navigate]);

  return (
    <OwnerPageShell>
      <Link to="/owner/properties/$propertyId" params={{ propertyId }} className="text-sm text-muted-foreground hover:text-foreground">
        ← Owner dashboard
      </Link>
      <h1 className="mt-4 font-display text-2xl font-semibold text-foreground sm:text-3xl">Distributions</h1>
      <p className="mt-1 max-w-3xl text-sm text-muted-foreground">
        What the LLC has distributed to you, by the owners on each record date. The Manager pays each distribution from the LLC's bank account; divieight records it and never sends money. Your amounts are also in your capital account.
      </p>
      <div className="mt-6 space-y-4">
        {isLoading || authLoading ? <OwnerLoading /> : null}
        {isError ? (
          <p className="text-sm text-destructive">
            Couldn't load your distributions.{" "}
            <button type="button" className="underline" onClick={() => refetch()}>
              Try again
            </button>
          </p>
        ) : null}
        {data?.allowed && data.distributions.length === 0 ? <p className="rounded-xl border border-border bg-card p-4 text-sm text-muted-foreground">No distributions yet.</p> : null}
        {data?.allowed
          ? data.distributions.map((d) => (
              <section key={`${d.distributionId}`} className="rounded-xl border border-border bg-card p-5">
                <div className="flex flex-wrap items-start justify-between gap-2">
                  <p className="font-medium text-foreground">Record date {formatDate(d.recordDate)}</p>
                  <p className={`font-semibold text-foreground ${d.distributionStatus === "voided" ? "line-through" : ""}`}>{formatCents(d.amountCents)}</p>
                </div>
                <p className="mt-1 text-xs text-muted-foreground">
                  {DISTRIBUTION_STATUS_LABELS[d.distributionStatus]} · {d.paidOn ? `Paid on ${formatDate(d.paidOn)}` : PAYMENT_STATUS_LABELS[d.status]}
                  {d.reversed ? " · Reversed in the books" : ""}
                </p>
                {d.reason ? <p className="mt-2 text-sm text-foreground">{d.reason}</p> : null}
                {d.distributionStatus === "voided" && d.voidReason ? <p className="mt-2 rounded-lg bg-muted px-3 py-2 text-sm">Voided: {d.voidReason}</p> : null}
                <p className="mt-1 text-xs text-muted-foreground">
                  {d.shares} {d.shares === 1 ? "share" : "shares"} held on the record date
                </p>
              </section>
            ))
          : null}
      </div>
    </OwnerPageShell>
  );
}
