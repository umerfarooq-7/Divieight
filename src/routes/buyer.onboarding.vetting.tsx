import { useCallback, useEffect, useState } from "react";
import { createFileRoute, useNavigate } from "@tanstack/react-router";
import { toast } from "sonner";
import { BuyerOnboardingStepper } from "@/components/BuyerOnboardingStepper";
import { Button } from "@/components/ui/button";
import { supabase } from "@/integrations/supabase/client";
import { finishVettingStepFn } from "@/lib/buyer-status.functions";
import { touchBuyerActivity } from "@/lib/enrollment-maintenance";
import { useAuth } from "@/hooks/use-auth";
import { logAudit } from "@/lib/audit";
import { ActingMemberGate, actingAuditMeta } from "@/components/ActingMemberGate";
import { EligibilityDeclaration, type DeclarationSubmit, type DeclarationSummary } from "@/components/EligibilityDeclaration";
import { getDeclarationState, submitEligibilityDeclaration } from "@/lib/eligibility-declaration.functions";
import { HELD_BUYER_TEXT, RESULT_LABELS, RESULT_TONES } from "@/lib/eligibility-engine";
import { loadAccountForPage } from "@/lib/buyer";
import { eligibilityCheckScreen, verificationRequestCopy } from "@/constants/eligibilityCheckCopy";

export const Route = createFileRoute("/buyer/onboarding/vetting")({
  head: () => ({
    meta: [
      { title: "The Eligibility Check — divieight" },
      {
        name: "description",
        content:
          "The Eligibility Check: each Account Member makes their Eligibility Declaration and Authorization.",
      },
      { property: "og:title", content: "The Eligibility Check — divieight" },
      {
        property: "og:description",
        content: "The Eligibility Check: the Eligibility Declaration and Authorization, made by each Account Member.",
      },
      { property: "og:type", content: "website" },
      { name: "twitter:card", content: "summary" },
    ],
  }),
  // ?change=1: the ten-day change notice (Q6) — reopens this member's declaration as a new version.
  validateSearch: (s: Record<string, unknown>): { change?: 1 } => (s.change === 1 || s.change === "1" ? { change: 1 } : {}),
  component: VettingScreen,
});


interface BuyerRow {
  id: string;
  onboarding_status: string;
  priority_rank_timestamp: string | null;
}

interface MemberRow {
  id: string;
  full_name: string;
  vetting_status: string;
}

interface DeclarationView {
  standardVersion?: string;
  current: DeclarationSummary | null;
  verifiedName: string | null;
  vettingStatus: string | null;
}

function VettingScreen() {
  return (
    <ActingMemberGate step="Step 4 · Vetting" journey>
      {({ member, switchPerson }) => <VettingForMember key={member.id} actingMemberId={member.id} onSwitch={switchPerson} />}
    </ActingMemberGate>
  );
}

function VettingForMember({ actingMemberId, onSwitch }: { actingMemberId: string; onSwitch: () => void }) {
  const navigate = useNavigate();
  const { user, loading } = useAuth();

  const [buyer, setBuyer] = useState<BuyerRow | null>(null);
  // The second person's own login: the account is the holder's, so its progress is never touched from here.
  const [coBuyerLogin, setCoBuyerLogin] = useState(false);
  const [member, setMember] = useState<MemberRow | null>(null);
  const [ready, setReady] = useState(false);

  const [declaration, setDeclaration] = useState<DeclarationView | null>(null);
  const [held, setHeld] = useState(false);

  const [submitting, setSubmitting] = useState(false);

  const loadDeclaration = useCallback(async (memberId: string): Promise<DeclarationView | null> => {
    try {
      const st = await getDeclarationState({ data: { actingMemberId: memberId } });
      return { current: st.current as DeclarationSummary | null, verifiedName: st.verifiedName, vettingStatus: st.vettingStatus, standardVersion: st.standardVersion };
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "Could not load your declaration.");
      return null;
    }
  }, []);

  useEffect(() => {
    if (loading) return;
    if (!user) {
      navigate({ to: "/buyer/login", replace: true });
      return;
    }
    let cancelled = false;
    (async () => {
      const b = await loadAccountForPage(user.id);
      if (cancelled) return;
      if (!b) {
        navigate({ to: "/buyer/onboarding/identity", replace: true });
        return;
      }
      setCoBuyerLogin(b.coBuyer);
      // Route guard: vetting only unlocks once the enrollment payment cleared (the second person never pays, so nothing is asked of them here).
      if (!b.coBuyer && !b.priority_rank_timestamp) {
        navigate({ to: "/buyer/onboarding/payment", replace: true });
        return;
      }
      const { data: m } = await supabase
        .from("account_members")
        .select("id, full_name, vetting_status")
        .eq("buyer_account_id", b.id)
        .eq("id", actingMemberId)
        .eq("status", "active")
        .maybeSingle();
      const state = m ? await loadDeclaration(m.id) : null;
      if (cancelled) return;
      setBuyer(b as BuyerRow);
      setMember((m as MemberRow) ?? null);
      setDeclaration(state);
      setReady(true);
    })();
    return () => {
      cancelled = true;
    };
  }, [user, loading, navigate, actingMemberId, loadDeclaration]);

  const declared = declaration?.current?.status === "complete";
  const reportingChange = Route.useSearch().change === 1 && declared;

  async function submitDeclaration(input: DeclarationSubmit) {
    if (!member) return;
    const result = await submitEligibilityDeclaration({ data: { actingMemberId: member.id, ...input } });
    if (result.status === "complete") toast.success("Declaration recorded.");
    if (buyer && !coBuyerLogin) {
      await touchBuyerActivity(buyer.id);
    }
    setDeclaration(await loadDeclaration(member.id));
  }

  async function continueFromDeclaration() {
    if (!buyer) return;
    // This member moves on as soon as their own declaration is in (read by the server, for this member only). The Hold Harmless comes after the bank check.
    setSubmitting(true);
    const decl = await loadDeclaration(actingMemberId);
    setSubmitting(false);
    if (!decl) return;
    if (decl.current?.status !== "complete") {
      toast.error("Complete your declaration first.");
      return;
    }
    // A "No" to any statement is held for divieight's review; this member waits here until then.
    const status = decl.vettingStatus ?? member?.vetting_status;
    if (status !== "cleared") {
      setHeld(true);
      return;
    }
    // Cleared buyers now pass through the Plaid liquidity gate before the Golden Ticket can be issued. The second person's own login leaves the account's progress alone.
    if (!coBuyerLogin) {
      // The server checks this member's declaration and result again before it moves the account on.
      try {
        await finishVettingStepFn({ data: { actingMemberId } });
      } catch (e) {
        toast.error(e instanceof Error ? e.message : "We couldn't save this step. Please try again.");
        return;
      }
    }
    // The W-9 is the next step; the liquidity check comes after it.
    navigate({ to: "/buyer/onboarding/w9" });
  }

  if (loading || !ready) {
    return (
      <div className="mx-auto max-w-4xl px-4 py-16 text-center text-sm text-muted-foreground sm:px-6 lg:px-8">
        Loading your vetting status…
      </div>
    );
  }

  return (
    <div className="mx-auto max-w-3xl px-4 py-10 sm:px-6 lg:px-8">
      <BuyerOnboardingStepper current={4} />

      <div className="mt-10">
        <p className="text-xs font-semibold uppercase tracking-[0.18em] text-accent">{eligibilityCheckScreen.eyebrow}</p>
        <h1 className="mt-2 font-display text-3xl font-semibold tracking-tight text-foreground sm:text-4xl">
          {eligibilityCheckScreen.heading}
        </h1>
        <p className="mt-3 text-base text-muted-foreground">{eligibilityCheckScreen.body}</p>
      </div>

      {member ? (
        <EligibilityDeclaration
          key={declaration?.current?.id ?? "new"}
          memberName={member.full_name}
          verifiedName={declaration?.verifiedName ?? null}
          current={declaration?.current ?? null}
          reportChange={reportingChange}
          standardVersion={declaration?.standardVersion}
          onSubmit={submitDeclaration}
        />
      ) : null}

      {declared && declaration?.vettingStatus === "held" ? (
        <div className={`mt-6 rounded-xl border p-5 ${RESULT_TONES.held}`}>
          <p className="font-display text-base font-semibold">{RESULT_LABELS.held}</p>
          <p className="mt-1 text-sm">{HELD_BUYER_TEXT}</p>
        </div>
      ) : null}
      {declared && declaration?.vettingStatus === "not_eligible" ? (
        <div className={`mt-6 rounded-xl border p-5 ${RESULT_TONES.not_eligible}`}>
          <p className="font-display text-base font-semibold">{RESULT_LABELS.not_eligible}</p>
          <p className="mt-1 text-sm">
            Under the Participant Eligibility Standard, this member can't take part. If an answer was recorded wrongly, you can correct it and resubmit.
          </p>
        </div>
      ) : null}

      {held && declaration?.vettingStatus !== "held" && declaration?.vettingStatus !== "not_eligible" ? (
        <div className="mt-6 rounded-xl border border-accent/50 bg-accent/10 p-5">
          <p className="font-display text-base font-semibold text-foreground">{verificationRequestCopy.generalHeading}</p>
          <p className="mt-1 text-sm text-muted-foreground">
            Your declaration is saved. You can come back at any time to continue.
          </p>
        </div>
      ) : null}

      {declared ? (
        <Button className="mt-6" onClick={() => void continueFromDeclaration()} disabled={submitting}>
          Continue
        </Button>
      ) : null}
    </div>
  );
}
