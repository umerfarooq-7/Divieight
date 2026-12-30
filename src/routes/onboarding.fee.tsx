import { useCallback, useEffect, useState } from "react";
import { createFileRoute, useNavigate } from "@tanstack/react-router";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { EnrollmentCheckout } from "@/components/EnrollmentCheckout";
import { OnboardingStepper, useIdentityDone } from "@/components/OnboardingStepper";
import { PaymentTestModeBanner } from "@/components/PaymentTestModeBanner";
import { useAuth } from "@/hooks/use-auth";
import { supabase } from "@/integrations/supabase/client";
import { logAudit } from "@/lib/audit";
import { ENROLLMENT_FEE_CENTS_PER_SHARE, enrollmentFeeCents, formatUsd, getStripeEnvironment } from "@/lib/stripe";
import { confirmEnrollmentPayment, getEnrollmentFeeState } from "@/utils/payments.functions";

export const Route = createFileRoute("/onboarding/fee")({
  // Optional ?property=<id>: the fee for one listing the seller already has.
  validateSearch: (search: Record<string, unknown>): { session_id?: string; property?: string } => ({
    session_id: typeof search.session_id === "string" ? search.session_id : undefined,
    property: typeof search.property === "string" ? search.property : undefined,
  }),
  head: () => ({
    meta: [
      { title: "Listing Commitment — divieight" },
      { name: "description", content: "The Platform Enrollment Fee for kept shares." },
    ],
  }),
  component: ListingCommitment,
});

type Fee = Awaited<ReturnType<typeof getEnrollmentFeeState>>;

function ListingCommitment() {
  const navigate = useNavigate();
  const { user, loading } = useAuth();
  const { session_id: sessionId, property } = Route.useSearch();
  const identityDone = useIdentityDone();
  const [fee, setFee] = useState<Fee | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [agreed, setAgreed] = useState(false);
  const [showCheckout, setShowCheckout] = useState(false);
  const perShare = formatUsd(ENROLLMENT_FEE_CENTS_PER_SHARE);

  const load = useCallback(async () => {
    try {
      setFee(await getEnrollmentFeeState({ data: { propertyId: property ?? null } }));
    } catch (e) {
      setError(e instanceof Error ? e.message : "The fee could not be loaded.");
    }
  }, [property]);

  useEffect(() => {
    if (loading) return;
    if (!user) {
      navigate({ to: "/login" });
      return;
    }
    let cancelled = false;
    (async () => {
      // Back from Stripe: the server asks Stripe and records the payment before the page says anything about it.
      if (sessionId) {
        const result = await confirmEnrollmentPayment({ data: { sessionId, environment: getStripeEnvironment() } });
        if (cancelled) return;
        if ("error" in result) toast.error(result.error);
        else if (!result.paid) toast.error("Payment was not completed.");
        else {
          toast.success("Enrollment fee received.");
          void logAudit({ actorId: user.id, actionType: "seller.enrollment_fee_paid", entityType: "payment", entityId: sessionId, metadata: {} });
        }
      }
      if (!cancelled) await load();
    })();
    return () => {
      cancelled = true;
    };
  }, [sessionId, user, loading, navigate, load]);

  async function goNext() {
    if (property) return navigate({ to: "/onboarding/agreement", search: { property } });
    const { data: seller } = user ? await supabase.from("sellers").select("exit_type").eq("id", user.id).maybeSingle() : { data: null };
    navigate({ to: !identityDone ? "/onboarding/identity" : seller?.exit_type === "hybrid_exit" ? "/onboarding/w9" : "/onboarding/property" });
  }

  return (
    <div>
      <PaymentTestModeBanner />
      <div className="mx-auto max-w-3xl px-4 py-10 sm:px-6 lg:px-8">
        <OnboardingStepper current={1} />
        <div className="mt-10 text-center">
          <h1 className="font-display text-3xl font-semibold tracking-tight text-foreground sm:text-4xl">Listing Commitment</h1>
          <p className="mt-3 text-base text-muted-foreground">The first share you keep is free. Each further share costs one Platform Enrollment Fee of {perShare}.</p>
          {fee?.home ? <p className="mt-2 text-sm text-foreground">{fee.home.line}</p> : null}
        </div>

        {error ? (
          <p role="alert" className="mt-10 rounded-xl border border-border bg-card p-6 text-center text-sm text-foreground">{error}</p>
        ) : !fee ? (
          <div className="mt-10 h-40 animate-pulse rounded-xl border border-border bg-muted/40" />
        ) : !fee.due ? (
          <div className="mt-10 rounded-xl border border-border bg-card p-6 text-center shadow-sm">
            <p className="text-sm text-foreground">{fee.paid ? `Your enrollment fee of ${formatUsd(enrollmentFeeCents(fee.kept))} is paid.` : "You have no fee to pay."}</p>
            <Button onClick={() => void goNext()} className="mt-4">Continue</Button>
          </div>
        ) : (
          <>
            {fee.credits.map((c) => (
              <div key={c.address} className="mt-8 rounded-xl border border-border bg-muted/40 p-5 text-sm text-foreground">
                <p>
                  You paid this fee for {c.address}, and that listing ended without a closing. If you are listing the same home again, the fee is still good until{" "}
                  {new Date(c.until).toLocaleDateString()} and you pay nothing.
                </p>
                <Button variant="outline" onClick={() => void goNext()} className="mt-3">I am listing the same home</Button>
              </div>
            ))}
            {showCheckout ? (
              <EnrollmentCheckout
                propertyId={property}
                returnUrl={`${window.location.origin}/onboarding/fee?${property ? `property=${encodeURIComponent(property)}&` : ""}session_id={CHECKOUT_SESSION_ID}`}
              />
            ) : (
              <div className="mt-8 rounded-xl border border-border bg-card p-6 shadow-sm">
                <p className="mb-3 text-sm text-foreground">
                  You keep {fee.kept} shares. To pay now: {fee.shares} × {perShare} = {formatUsd(fee.amountCents)}.
                </p>
                <p className="text-sm text-muted-foreground">
                  The fee is earned when you pay it and is not refunded. If your listing ends without a closing, it stays good for twelve months from the payment for the same home.
                </p>
                <label className="mt-4 flex items-start gap-3 text-sm text-foreground">
                  <input type="checkbox" checked={agreed} onChange={(e) => setAgreed(e.target.checked)} className="mt-0.5 h-4 w-4 rounded border-input" />
                  <span>I understand that this fee is not refunded.</span>
                </label>
                <Button disabled={!agreed} onClick={() => setShowCheckout(true)} className="mt-5 w-full">Pay {formatUsd(fee.amountCents)}</Button>
              </div>
            )}
          </>
        )}
      </div>
    </div>
  );
}
