import { useEffect, useState } from "react";
import { createFileRoute, Link, useNavigate } from "@tanstack/react-router";
import { useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { ActingMemberGate } from "@/components/ActingMemberGate";
import { BuyerOnboardingStepper } from "@/components/BuyerOnboardingStepper";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { useAuth } from "@/hooks/use-auth";
import { nextOnboardingStep, type AccountMemberView } from "@/lib/account-members";
import { loadAccountForPage } from "@/lib/buyer";
import { CURRENT_HOLD_HARMLESS, HOLD_HARMLESS_VERSIONS } from "@/lib/hold-harmless";
import { bankCheckComplete } from "@/lib/liquidity";
import { getSignatureState, signMemberDocumentFn } from "@/lib/member-steps.functions";

const DESCRIPTION = "The last step before the Golden Ticket: each Account Member signs their own Hold Harmless.";

export const Route = createFileRoute("/buyer/onboarding/hold-harmless")({
  head: () => ({
    meta: [
      { title: "Hold Harmless — divieight" },
      { name: "description", content: DESCRIPTION },
      { property: "og:title", content: "Hold Harmless — divieight" },
      { property: "og:description", content: DESCRIPTION },
      { property: "og:type", content: "website" },
      { name: "twitter:card", content: "summary" },
    ],
  }),
  component: HoldHarmlessPage,
});

/** Signed by each member, after the account's bank check. The server refuses the signature before that. */
function HoldHarmlessPage() {
  return (
    <ActingMemberGate step="Step 8 · Hold Harmless" journey>
      {({ member }) => <HoldHarmlessForMember key={member.id} member={member} />}
    </ActingMemberGate>
  );
}

function HoldHarmlessForMember({ member }: { member: AccountMemberView }) {
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const { user } = useAuth();
  const [view, setView] = useState<"loading" | "review" | "open">("loading");
  const [signed, setSigned] = useState(false);
  // Someone who signed an earlier version sees the text they signed, not the newer one.
  const [shown, setShown] = useState(CURRENT_HOLD_HARMLESS);
  const [waitingOn, setWaitingOn] = useState<string[]>([]);
  const [checked, setChecked] = useState(false);
  const [modalOpen, setModalOpen] = useState(false);
  const [signedName, setSignedName] = useState("");
  const [submitting, setSubmitting] = useState(false);

  const openStep = nextOnboardingStep(member)?.path ?? "/buyer/onboarding/liquidity";
  // What is still open besides this page; the Golden Ticket page shows anything the other person has left.
  const nextStep = nextOnboardingStep({ checklist: member.checklist.filter((c) => c.key !== "hold_harmless") })?.path ?? "/buyer/golden-ticket";

  useEffect(() => {
    if (!user) return;
    let cancelled = false;
    (async () => {
      const account = await loadAccountForPage(user.id);
      const state = await getSignatureState({ data: { actingMemberId: member.id, documentType: "HOLD_HARMLESS" } }).catch(() => null);
      if (cancelled) return;
      setSigned(Boolean(state?.signed));
      setShown((state?.signed ? HOLD_HARMLESS_VERSIONS.find((v) => v.version === state.signedVersion) : null) ?? CURRENT_HOLD_HARMLESS);
      setWaitingOn(state?.waitingOn ?? []);
      if (account && bankCheckComplete(account)) setView("open");
      else if (account?.liquidity_status === "manual_review_pending") setView("review");
      else navigate({ to: openStep, replace: true });
    })();
    return () => {
      cancelled = true;
    };
  }, [user, navigate, member.id, openStep]);

  async function handleSign() {
    const typed = signedName.trim();
    if (typed.length < 2) {
      toast.error("Please type your full legal name.");
      return;
    }
    setSubmitting(true);
    try {
      // Checked on the server against this member's own name; recorded against this member only.
      const r = await signMemberDocumentFn({ data: { actingMemberId: member.id, documentType: "HOLD_HARMLESS", documentVersion: shown.version, documentHash: shown.hash, typedName: typed } });
      setSigned(true);
      setWaitingOn(r.waitingOn);
      setModalOpen(false);
      toast.success("Hold Harmless signed.");
      // Two people on one login: the page now asks for the other one.
      await queryClient.invalidateQueries({ queryKey: ["my-account-members"] });
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "The Hold Harmless wasn't signed.");
    } finally {
      setSubmitting(false);
    }
  }

  if (view === "loading") return <p className="px-4 py-16 text-center text-sm text-muted-foreground">Loading the Hold Harmless…</p>;

  return (
    <div className="mx-auto max-w-3xl px-4 py-10 sm:px-6 lg:px-8">
      <BuyerOnboardingStepper current={8} />

      <div className="mt-10">
        <p className="text-xs font-semibold uppercase tracking-[0.18em] text-accent">Step 8 · Hold Harmless</p>
        <h1 className="mt-2 font-display text-3xl font-semibold tracking-tight text-foreground sm:text-4xl">Hold Harmless</h1>
        <p className="mt-3 text-base text-muted-foreground">The last step before your Golden Ticket. Each person on the account signs their own.</p>
      </div>

      {view === "review" ? (
        <section className="mt-6 rounded-xl border border-border bg-muted/30 p-5">
          <p className="font-display text-base font-semibold text-foreground">We're reviewing your documents</p>
          <p className="mt-1 text-sm text-muted-foreground">The Hold Harmless opens once your bank documents are approved.</p>
          <div className="mt-4 flex flex-wrap gap-3">
            <Button asChild variant="outline">
              <Link to="/buyer/onboarding/liquidity">See my documents</Link>
            </Button>
            <Button asChild variant="outline">
              <Link to="/buyer/dashboard">Go to dashboard</Link>
            </Button>
          </div>
        </section>
      ) : (
        <section className="mt-6 rounded-xl border border-border bg-card p-6 shadow-sm">
          <p className="whitespace-pre-line text-sm leading-relaxed text-muted-foreground">{shown.text}</p>
          {signed ? (
            <div className="mt-5">
              <p role="status" className="text-sm font-medium text-foreground">
                Signed.{waitingOn.length ? ` Still to sign: ${waitingOn.join(" and ")}.` : ""}
              </p>
              <div className="mt-4 flex flex-wrap gap-3">
                <Button onClick={() => navigate({ to: nextStep })}>Continue</Button>
                <Button asChild variant="outline">
                  <Link to="/buyer/documents">See my signed copy</Link>
                </Button>
              </div>
            </div>
          ) : (
            <>
              <label className="mt-5 flex cursor-pointer items-start gap-3 rounded-lg border border-border bg-background p-4">
                <Checkbox checked={checked} onCheckedChange={(v) => setChecked(v === true)} className="mt-0.5" />
                <span className="text-sm text-foreground">I have read and agree to the Hold Harmless.</span>
              </label>
              <Button className="mt-5" onClick={() => setModalOpen(true)} disabled={!checked}>
                Sign the Hold Harmless
              </Button>
            </>
          )}
        </section>
      )}

      <Dialog open={modalOpen} onOpenChange={setModalOpen}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Sign the Hold Harmless</DialogTitle>
            <DialogDescription>
              Type {member.fullName ? `${member.fullName}'s` : "your"} full legal name. We record the name, the time, your IP address and your device.
            </DialogDescription>
          </DialogHeader>
          <div className="space-y-2">
            <Label htmlFor="hh-name">Full legal name</Label>
            <Input id="hh-name" value={signedName} onChange={(e) => setSignedName(e.target.value)} placeholder="Jane A. Doe" autoComplete="off" />
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setModalOpen(false)}>
              Cancel
            </Button>
            <Button onClick={() => void handleSign()} disabled={submitting}>
              {submitting ? "Signing…" : "Sign"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}
