import { useEffect, useState } from "react";
import { createFileRoute, useNavigate } from "@tanstack/react-router";
import { toast } from "sonner";
import { useAuth } from "@/hooks/use-auth";
import { ActingMemberGate } from "@/components/ActingMemberGate";
import { loadAccountForPage } from "@/lib/buyer";
import { BuyerOnboardingStepper } from "@/components/BuyerOnboardingStepper";
import { Block5AdviceNotice } from "@/components/Block5AdviceNotice";
import { DocumentReader } from "@/components/DocumentReader";
import { getAdviceNoticeStateFn } from "@/lib/co-buyer-members.functions";
import { acknowledgePraReview, getPraReviewState } from "@/lib/document-access.functions";

/** Pre-Payment: after the Eligibility Decision page, before the fee. Payment stays closed until this member has read the PRA to the bottom and acknowledged it. */
export const Route = createFileRoute("/buyer/onboarding/pra-review")({
  head: () => ({
    meta: [
      { title: "Pre-Payment Review — Priority Reservation Agreement" },
      { name: "description", content: "Read the Priority Reservation Agreement before you pay the enrollment fee." },
      { name: "robots", content: "noindex" },
    ],
  }),
  component: PraReviewScreen,
});

function PraReviewScreen() {
  return (
    <ActingMemberGate step="Step 3 · Pre-Payment Review" journey>
      {({ member, members, switchPerson }) => <ReviewForMember key={member.id} actingMemberId={member.id} onSwitch={switchPerson} multi={members.length > 1} />}
    </ActingMemberGate>
  );
}

function ReviewForMember({ actingMemberId, onSwitch, multi }: { actingMemberId: string; onSwitch: () => void; multi: boolean }) {
  const navigate = useNavigate();
  const { user, loading } = useAuth();
  const [pra, setPra] = useState<Awaited<ReturnType<typeof getPraReviewState>>["document"] | null>(null);
  const [adviceAccepted, setAdviceAccepted] = useState(false);
  const [failed, setFailed] = useState(false);
  const [acknowledgedAt, setAcknowledgedAt] = useState<string | null>(null);
  const [ready, setReady] = useState(false);
  const [reachedEnd, setReachedEnd] = useState(false);
  const [ticked, setTicked] = useState(false);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    if (loading) return;
    if (!user) {
      navigate({ to: "/buyer/login" });
      return;
    }
    let cancelled = false;
    (async () => {
      const account = await loadAccountForPage(user.id);
      if (cancelled) return;
      if (!account) {
        navigate({ to: "/buyer/register" });
        return;
      }
      try {
        const [s, advice] = await Promise.all([getPraReviewState({ data: { actingMemberId } }), getAdviceNoticeStateFn({ data: { actingMemberId } })]);
        if (cancelled) return;
        setAcknowledgedAt(s.acknowledgedAt);
        setPra(s.document);
        setAdviceAccepted(advice.accepted);
        setReady(true);
      } catch {
        if (!cancelled) setFailed(true);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [user, loading, navigate, actingMemberId]);

  async function acknowledge() {
    if (!pra) return;
    setSaving(true);
    try {
      await acknowledgePraReview({ data: { actingMemberId, documentVersion: pra.version, documentHash: pra.hash, reachedEnd } });
      toast.success("Acknowledged. You can now continue to payment.");
      navigate({ to: "/buyer/onboarding/payment" });
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "Could not record the acknowledgment.");
      setSaving(false);
    }
  }

  return (
    <div className="mx-auto max-w-4xl px-4 py-10 sm:px-6 lg:px-8">
      <BuyerOnboardingStepper current={3} />
      <div className="mt-8">
        <p className="text-xs font-semibold uppercase tracking-[0.18em] text-accent">Step 3 · Pre-Payment Review</p>
        <h1 className="mt-1 font-display text-3xl font-semibold tracking-tight text-foreground">Read the Priority Reservation Agreement</h1>
        <p className="mt-2 text-base text-muted-foreground">
          Before you pay the enrollment fee, read the agreement you will sign afterward. You can search it, jump to any section, enlarge the text and download it. Payment opens once you have read it to the
          bottom and acknowledged it.
        </p>
      </div>

      {failed ? (
        <p role="alert" className="mt-8 rounded-xl border border-border bg-card p-6 text-base text-foreground">
          We couldn't load the agreement. Reload the page.
        </p>
      ) : ready && !adviceAccepted ? (
        <Block5AdviceNotice actingMemberId={actingMemberId} onAccepted={() => setAdviceAccepted(true)} />
      ) : !ready || !pra ? (
        <div className="mt-8 h-64 animate-pulse rounded-xl border border-border bg-muted/40" />
      ) : (
        <>
          <div className="mt-6">
            <DocumentReader
              title="Priority Reservation Agreement"
              version={pra.version}
              effectiveDate={pra.effective}
              text={pra.text}
              hash={pra.hash}
              crossRefs={{ terms: true, pra: true }}
              onReachedEnd={(v) => v && setReachedEnd(true)}
              heightClass="h-[60vh] min-h-[300px]"
              downloadNote="This is a draft for your review. You sign on the next screen, after payment."
            />
          </div>

          <div className="mt-6 rounded-xl border border-border bg-card p-5 shadow-sm">
            {acknowledgedAt ? (
              <p className="text-base text-foreground" role="status">
                ✓ You acknowledged this agreement on {new Date(acknowledgedAt).toLocaleString()}.
              </p>
            ) : (
              <label className="flex items-start gap-3 text-base text-foreground">
                <input
                  type="checkbox"
                  checked={ticked}
                  disabled={!reachedEnd}
                  onChange={(e) => setTicked(e.target.checked)}
                  className="mt-1 h-5 w-5 rounded border-input disabled:opacity-50"
                />
                <span>I have read the whole Priority Reservation Agreement, I understand it, and I am ready to pay the enrollment fee and sign it.</span>
              </label>
            )}
            {!reachedEnd && !acknowledgedAt ? <p className="mt-2 text-sm text-muted-foreground">Scroll to the bottom of the agreement to enable the acknowledgment.</p> : null}
            <div className="mt-4 flex flex-wrap gap-3">
              {multi ? (
                <button type="button" onClick={onSwitch} className="inline-flex h-11 items-center justify-center rounded-md border border-border px-5 text-sm font-medium text-foreground hover:bg-muted">
                  Switch person
                </button>
              ) : null}
              {acknowledgedAt ? (
                <button type="button" onClick={() => navigate({ to: "/buyer/onboarding/payment" })} className="inline-flex h-11 items-center justify-center rounded-md bg-primary px-6 text-sm font-medium text-primary-foreground hover:bg-primary/90">
                  Continue to payment
                </button>
              ) : (
                <button
                  type="button"
                  disabled={!reachedEnd || !ticked || saving}
                  onClick={acknowledge}
                  className="inline-flex h-11 items-center justify-center rounded-md bg-primary px-6 text-sm font-medium text-primary-foreground hover:bg-primary/90 disabled:cursor-not-allowed disabled:opacity-60"
                >
                  {saving ? "Saving…" : "Acknowledge and continue to payment"}
                </button>
              )}
            </div>
          </div>
        </>
      )}
    </div>
  );
}
