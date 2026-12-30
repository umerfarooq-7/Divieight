import { useEffect, useState } from "react";
import { createFileRoute, useNavigate } from "@tanstack/react-router";
import { toast } from "sonner";
import { ActingMemberGate } from "@/components/ActingMemberGate";
import { BuyerOnboardingStepper } from "@/components/BuyerOnboardingStepper";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { block2AuthorizationText } from "@/constants/authorizationsCopy";
import { useAuth } from "@/hooks/use-auth";
import { nextOnboardingStep } from "@/lib/account-members";
import { getMyAccountMembers } from "@/lib/account-members.functions";
import { acceptAuthorizationFn, getAuthorizationState } from "@/lib/member-steps.functions";

/** Block 2: each member authorizes divieight to form the property's company and to act as its manager. */
export const Route = createFileRoute("/buyer/onboarding/entity-formation")({
  head: () => ({ meta: [{ title: "Entity Formation — divieight" }, { name: "description", content: "Authorize the formation of the property's company." }, { name: "robots", content: "noindex" }] }),
  component: EntityFormationScreen,
});

function EntityFormationScreen() {
  return (
    <ActingMemberGate step="Step 6 · Entity Formation" journey>
      {({ member }) => <EntityFormationForMember key={member.id} actingMemberId={member.id} />}
    </ActingMemberGate>
  );
}

function EntityFormationForMember({ actingMemberId }: { actingMemberId: string }) {
  const navigate = useNavigate();
  const { user, loading } = useAuth();
  // undefined while it loads, then the date it was accepted or null.
  const [acceptedAt, setAcceptedAt] = useState<string | null | undefined>(undefined);
  const [failed, setFailed] = useState(false);
  const [ticked, setTicked] = useState(false);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    if (loading) return;
    if (!user) {
      navigate({ to: "/buyer/login", replace: true });
      return;
    }
    let cancelled = false;
    getAuthorizationState({ data: { actingMemberId } })
      .then((a) => !cancelled && setAcceptedAt(a.block2.acceptedAt))
      .catch(() => !cancelled && setFailed(true));
    return () => {
      cancelled = true;
    };
  }, [user, loading, navigate, actingMemberId]);

  /** On to whatever is still open for this person; the bank step when nothing is. */
  async function goNext() {
    const me = await getMyAccountMembers()
      .then((r) => r.members.find((m) => m.id === actingMemberId))
      .catch(() => undefined);
    navigate({ to: (me && nextOnboardingStep(me)?.path) || "/buyer/onboarding/liquidity" });
  }

  async function accept() {
    setSaving(true);
    try {
      await acceptAuthorizationFn({ data: { actingMemberId, block: "block2" } });
      await goNext();
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "The authorization wasn't recorded.");
      setSaving(false);
    }
  }

  return (
    <div className="mx-auto max-w-3xl px-4 py-10 sm:px-6 lg:px-8">
      <BuyerOnboardingStepper current={6} />
      <p className="mt-10 text-xs font-semibold uppercase tracking-[0.18em] text-accent">Step 6 · Entity Formation</p>
      <h1 className="mt-2 font-display text-3xl font-semibold tracking-tight text-foreground sm:text-4xl">Entity Formation</h1>
      <p className="mt-3 text-base text-muted-foreground">Each home is held by its own Delaware company. Each person authorizes divieight to form it and to manage it.</p>

      <section className="mt-8 rounded-xl border border-border bg-card p-6 shadow-sm">
        {failed ? (
          <p role="alert" className="text-base text-foreground">
            We couldn't load this step. Reload the page.
          </p>
        ) : acceptedAt === undefined ? (
          <p className="text-sm text-muted-foreground">Loading…</p>
        ) : (
          <>
            <label className="flex cursor-pointer items-start gap-3 rounded-lg border border-border bg-background p-4">
              <Checkbox checked={ticked || Boolean(acceptedAt)} disabled={saving || Boolean(acceptedAt)} onCheckedChange={(v) => setTicked(v === true)} className="mt-0.5" />
              <span className="text-sm text-foreground">{block2AuthorizationText}</span>
            </label>
            {acceptedAt ? <p className="mt-2 text-xs text-muted-foreground">You gave this authorization on {new Date(acceptedAt).toLocaleString()}.</p> : null}
            <Button className="mt-5" disabled={saving || (!acceptedAt && !ticked)} onClick={() => (acceptedAt ? void goNext() : void accept())}>
              {saving ? "Saving…" : acceptedAt ? "Continue" : "Authorize and continue"}
            </Button>
          </>
        )}
      </section>
    </div>
  );
}
