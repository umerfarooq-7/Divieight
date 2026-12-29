import { useEffect, useState } from "react";
import { createFileRoute } from "@tanstack/react-router";
import { useAuth } from "@/hooks/use-auth";
import { PreSigningReview } from "@/components/PreSigningReview";
import { getListingAgreement } from "@/lib/listing-agreement.functions";
import { LISTING_AGREEMENT_EFFECTIVE, LISTING_AGREEMENT_VERSION } from "@/lib/listing-agreement";

/** Pre-Signing Review of the Listing Agreement: its own screen, before the signing screen. */
export const Route = createFileRoute("/onboarding/agreement-review")({
  validateSearch: (search: Record<string, unknown>) => ({ property: typeof search.property === "string" ? search.property : undefined }),
  head: () => ({ meta: [{ title: "Pre-Signing Review — Listing Agreement" }, { name: "robots", content: "noindex" }] }),
  component: ListingReview,
});

function ListingReview() {
  const { user } = useAuth();
  const { property } = Route.useSearch();
  const [state, setState] = useState<Awaited<ReturnType<typeof getListingAgreement>> | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    if (!user) return;
    // The server builds the text, so this is the same text and hash as on the signing screen.
    getListingAgreement({ data: { propertyId: property, day: new Date().toLocaleDateString("en-CA") } })
      .then(setState)
      .catch((e) => setError(e instanceof Error ? e.message : "The agreement could not be loaded."));
  }, [user, property]);
  const id = state?.property.id;
  return (
    <PreSigningReview
      title="Listing Agreement"
      version={LISTING_AGREEMENT_VERSION}
      effectiveDate={LISTING_AGREEMENT_EFFECTIVE}
      text={state?.text ?? null}
      hash={state?.hash ?? null}
      signHref={`/onboarding/agreement${id ? `?property=${id}` : ""}`}
      signDisabledNote={error ?? "Loading…"}
    />
  );
}
