import { useCallback, useEffect, useState } from "react";
import { createFileRoute, Link, useNavigate } from "@tanstack/react-router";
import { toast } from "sonner";
import { OnboardingStepper } from "@/components/OnboardingStepper";
import { EligibilityDeclaration, type DeclarationSubmit, type DeclarationSummary } from "@/components/EligibilityDeclaration";
import { Button } from "@/components/ui/button";
import { useAuth } from "@/hooks/use-auth";
import { eligibilityCheckScreen, fullExitSellerNotice, hybridSellerNotice } from "@/constants/eligibilityCheckCopy";
import { VETTING_REVIEW_MESSAGE } from "@/lib/seller-owner-terms";
import { getSellerEligibility, submitSellerEligibility } from "@/lib/seller-eligibility.functions";

export const Route = createFileRoute("/onboarding/eligibility")({
  head: () => ({
    meta: [
      { title: "The Eligibility Check — divieight" },
      { name: "description", content: "A seller who retains shares makes the same eligibility declaration every buyer makes." },
    ],
  }),
  component: SellerEligibilityScreen,
});

type State = Awaited<ReturnType<typeof getSellerEligibility>>;

function SellerEligibilityScreen() {
  const navigate = useNavigate();
  const { user, loading } = useAuth();
  const [state, setState] = useState<State | null>(null);

  const refresh = useCallback(async () => {
    try {
      setState(await getSellerEligibility());
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "Couldn't load the eligibility check.");
    }
  }, []);

  useEffect(() => {
    if (loading) return;
    if (!user) {
      navigate({ to: "/login", replace: true });
      return;
    }
    void refresh();
  }, [user, loading, navigate, refresh]);

  async function onSubmit(input: DeclarationSubmit) {
    await submitSellerEligibility({ data: { answers: input.answers, attestedPersonally: input.attestedPersonally, signedName: input.signedName, supersedesId: input.supersedesId } });
    toast.success("Declaration recorded.");
    await refresh();
  }

  return (
    <div className="mx-auto max-w-3xl px-4 py-10 sm:px-6 lg:px-8">
      <OnboardingStepper current={2} />
      <div className="mt-10">
        <p className="text-xs font-semibold uppercase tracking-[0.18em] text-accent">The Eligibility Check</p>
        <h1 className="mt-2 font-display text-3xl font-semibold tracking-tight text-foreground sm:text-4xl">{eligibilityCheckScreen.heading}</h1>
        <p className="mt-3 text-base text-muted-foreground">{eligibilityCheckScreen.body}</p>
      </div>

      {!state ? (
        <p className="mt-8 text-sm text-muted-foreground">Loading…</p>
      ) : !state.required ? (
        <section className="mt-8 rounded-xl border border-border bg-card p-6">
          <p className="text-sm text-foreground">{fullExitSellerNotice}</p>
          <Button asChild className="mt-4">
            <Link to="/onboarding/property">Continue</Link>
          </Button>
        </section>
      ) : (
        <>
          <p className="mt-4 text-sm text-muted-foreground">{hybridSellerNotice}</p>
          {!state.verifiedName ? (
            <section className="mt-8 rounded-xl border border-border bg-card p-6">
              <p className="text-sm text-foreground">Finish the identity step first. Your signature is checked against the name you gave there.</p>
              <Button asChild className="mt-4">
                <Link to="/onboarding/identity">Go to the identity step</Link>
              </Button>
            </section>
          ) : (
            <EligibilityDeclaration
              key={state.current?.id ?? "new"}
              memberName={state.verifiedName}
              verifiedName={state.verifiedName}
              standardVersion={state.standardVersion ?? undefined}
              current={(state.current as DeclarationSummary | null) ?? null}
              onSubmit={onSubmit}
            />
          )}
          {state.result === "held" || state.result === "not_eligible" ? (
            <p role="status" className="mt-6 rounded-xl border border-border bg-muted/40 p-5 text-sm text-foreground">{VETTING_REVIEW_MESSAGE}</p>
          ) : null}
          {state.current?.status === "complete" ? (
            <div className="mt-6 flex flex-wrap gap-3">
              <Button asChild>
                <Link to="/onboarding/w9">Continue</Link>
              </Button>
              <Button asChild variant="outline">
                <Link to="/onboarding/vetting">Your vetting steps</Link>
              </Button>
            </div>
          ) : null}
        </>
      )}
    </div>
  );
}
