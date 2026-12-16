import { useEffect, useState } from "react";
import { createFileRoute, Link } from "@tanstack/react-router";
import { useQuery } from "@tanstack/react-query";
import { useServerFn } from "@tanstack/react-start";
import { ExternalLink, FileText, Hourglass, Landmark } from "lucide-react";
import { MemberDocuments } from "@/components/MemberDocuments";
import { useAuth } from "@/hooks/use-auth";
import { supabase } from "@/integrations/supabase/client";
import { getBuyerAccount } from "@/lib/buyer";
import { listMyPropertyRecords } from "@/lib/ownership.functions";
import { OWNER_SECTIONS } from "@/lib/owner-sections";
import {
  OwnerLoading,
  OwnerPageShell,
  OwnershipPendingNotice,
  useOwnerProperty,
} from "@/components/owner/useOwnerProperty";

/** The owner's Documents section; any other section name still shows the placeholder. */
export const Route = createFileRoute("/owner/properties/$propertyId/$section")({
  head: () => ({
    meta: [
      { title: "Owner documents — divieight" },
      { name: "description", content: "The property's records and the documents you have signed." },
      { property: "og:title", content: "Owner documents — divieight" },
      { property: "og:type", content: "website" },
      { name: "twitter:card", content: "summary" },
    ],
  }),
  component: ComingSoon,
});

function ComingSoon() {
  const { propertyId, section } = Route.useParams();
  const { data, isLoading } = useOwnerProperty(propertyId);
  const label = OWNER_SECTIONS.find((s) => s.slug === section)?.label ?? "This section";

  return (
    <OwnerPageShell>
      {isLoading || !data || data.access === "none" ? (
        <OwnerLoading />
      ) : data.access === "inactive" ? (
        <OwnershipPendingNotice label={data.property.label} />
      ) : section === "documents" ? (
        <OwnerDocuments propertyId={propertyId} label={data.property.label} />
      ) : (
        <div className="rounded-xl border border-border bg-card p-8 text-center shadow-sm">
          <Hourglass className="mx-auto h-6 w-6 text-accent" aria-hidden />
          <h1 className="mt-3 font-display text-xl font-semibold text-foreground">{label} is coming soon</h1>
          <p className="mt-2 text-sm text-muted-foreground">We're still building this part of your owner dashboard.</p>
          <Link
            to="/owner/properties/$propertyId"
            params={{ propertyId }}
            className="mt-5 inline-block text-sm font-medium text-primary hover:underline"
          >
            Back to the owner dashboard
          </Link>
        </div>
      )}
    </OwnerPageShell>
  );
}

/**
 * Documents for one owned home: the property's Records Vault (the LLC's and the closing's records, kept for as long as the owner holds a share), then
 * every document this person has executed, as a buyer and, for a seller who kept shares, as a seller. Nothing here is new data: it is what the
 * buyer's and seller's own document pages already show, brought to where an owner looks for it.
 */
function OwnerDocuments({ propertyId, label }: { propertyId: string; label: string }) {
  const { user } = useAuth();
  const loadRecords = useServerFn(listMyPropertyRecords);
  const records = useQuery({ queryKey: ["my-property-records"], queryFn: () => loadRecords(), retry: false });
  const prop = records.data?.properties.find((p) => p.propertyId === propertyId) ?? null;
  // Which kinds of account this login has: a buyer's, a seller's, or both. A co-buyer's login has neither row of its own and signs as a buyer.
  const [roles, setRoles] = useState<{ buyer: boolean; seller: boolean } | null>(null);
  useEffect(() => {
    if (!user) return;
    let cancelled = false;
    (async () => {
      const [buyer, seller] = await Promise.all([
        getBuyerAccount(user.id).catch(() => null),
        supabase.from("sellers").select("id").eq("id", user.id).maybeSingle().then((r) => r.data, () => null),
      ]);
      if (!cancelled) setRoles({ buyer: Boolean(buyer) || !seller, seller: Boolean(seller) });
    })();
    return () => {
      cancelled = true;
    };
  }, [user]);

  return (
    <div>
      <p className="text-xs font-semibold uppercase tracking-[0.18em] text-accent">Owner</p>
      <h1 className="mt-1 font-display text-2xl font-semibold text-foreground sm:text-3xl">Documents</h1>
      <p className="mt-1 text-sm text-muted-foreground">{label}</p>

      <section className="mt-8">
        <p className="flex items-center gap-1.5 text-xs font-semibold uppercase tracking-[0.18em] text-accent">
          <Landmark className="h-3.5 w-3.5" aria-hidden /> Property Records Vault
        </p>
        <p className="mt-1 text-sm text-muted-foreground">
          {prop ? `${prop.llcName ?? "Property LLC"} · you hold ${prop.shares} of 8 shares. ` : ""}
          These records stay here for as long as you own your share.
        </p>
        <div className="mt-3 overflow-hidden rounded-xl border border-border bg-card">
          {records.isLoading ? (
            <p className="px-6 py-8 text-center text-sm text-muted-foreground">Loading…</p>
          ) : records.isError ? (
            <p className="px-6 py-8 text-center text-sm text-destructive">The records could not be loaded. Try again in a moment.</p>
          ) : !prop || prop.documents.length === 0 ? (
            <p className="px-6 py-8 text-center text-sm text-muted-foreground">No records stored yet.</p>
          ) : (
            prop.documents.map((d) => (
              <div key={d.id} className="flex items-start justify-between gap-3 border-b border-border/60 px-5 py-4 last:border-0">
                <div className="flex min-w-0 items-start gap-3">
                  <span className="mt-0.5 flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-primary/10 text-primary">
                    <FileText className="h-4 w-4" aria-hidden />
                  </span>
                  <div className="min-w-0">
                    <p className="text-sm font-medium text-foreground">{d.label}</p>
                    <p className="text-xs text-muted-foreground">
                      {d.title ? `${d.title} · ` : ""}stored {new Date(d.storedAt).toLocaleDateString()}
                    </p>
                  </div>
                </div>
                {d.url ? (
                  <a href={d.url} target="_blank" rel="noopener noreferrer" className="inline-flex shrink-0 items-center gap-1 text-xs font-medium text-primary">
                    Open <ExternalLink className="h-3 w-3" aria-hidden />
                  </a>
                ) : null}
              </div>
            ))
          )}
        </div>
      </section>

      {roles?.buyer ? (
        <section className="mt-10">
          <h2 className="font-display text-lg font-semibold text-foreground">Documents you signed{roles.seller ? " as a buyer" : ""}</h2>
          <p className="mt-1 text-sm text-muted-foreground">Exactly as you signed them, with the version, who signed, the hash and the Audit Vault reference. These cover your whole account, not only this home.</p>
          <div className="mt-3">
            <MemberDocuments role="buyer" />
          </div>
        </section>
      ) : null}
      {roles?.seller ? (
        <section className="mt-10">
          <h2 className="font-display text-lg font-semibold text-foreground">Documents you signed{roles.buyer ? " as a seller" : ""}</h2>
          <p className="mt-1 text-sm text-muted-foreground">Exactly as you signed them. These cover your whole account, not only this home.</p>
          <div className="mt-3">
            <MemberDocuments role="seller" />
          </div>
        </section>
      ) : null}

      <Link to="/owner/properties/$propertyId" params={{ propertyId }} className="mt-8 inline-block text-sm font-medium text-primary hover:underline">
        Back to the owner dashboard
      </Link>
    </div>
  );
}
