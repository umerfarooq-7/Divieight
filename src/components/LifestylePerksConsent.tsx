import { useEffect, useState } from "react";
import { Sparkles } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { BLOCK3 } from "@/constants/authorizationsCopy";
import { supabase } from "@/integrations/supabase/client";
import { setPerksChoiceFn } from "@/lib/member-steps.functions";

/**
 * Block 3, Member Perks: one choice for the account, on the Golden Ticket screen and the dashboard. It is optional and never ticked in advance.
 * Saying no leaves a small line, so the choice can be made or taken back at any time.
 */
export function LifestylePerksConsent({ buyerAccountId }: { buyerAccountId: string }) {
  const [state, setState] = useState<{ consentAt: string | null; consent: boolean; answered: boolean } | null>(null);
  const [open, setOpen] = useState(false);
  const [ticked, setTicked] = useState(false);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    let cancelled = false;
    void supabase
      .from("buyer_accounts")
      .select("lifestyle_perks_consent, lifestyle_perks_consent_at, lifestyle_perks_prompt_dismissed_at")
      .eq("id", buyerAccountId)
      .maybeSingle()
      .then(({ data }) => {
        if (cancelled || !data) return;
        setState({ consent: data.lifestyle_perks_consent, consentAt: data.lifestyle_perks_consent_at, answered: Boolean(data.lifestyle_perks_prompt_dismissed_at) });
      });
    return () => {
      cancelled = true;
    };
  }, [buyerAccountId]);

  if (!state) return null;

  async function save(consent: boolean) {
    setSaving(true);
    try {
      const r = await setPerksChoiceFn({ data: { consent } });
      setState({ ...r, answered: true });
      setOpen(false);
      setTicked(false);
      toast.success(consent ? "Member Perks are on." : "Saved. Nothing is shared.");
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "Your choice wasn't saved.");
    } finally {
      setSaving(false);
    }
  }

  const asking = !state.consent && (open || !state.answered);
  return (
    <section className="rounded-xl border border-border bg-card p-5 text-left">
      <div className="flex items-start gap-3">
        <Sparkles className="mt-0.5 h-5 w-5 shrink-0 text-accent" aria-hidden />
        <div className="min-w-0 flex-1">
          <h2 className="font-display text-base font-semibold text-foreground">Member Perks</h2>
          {asking ? (
            <>
              <p className="mt-1 text-sm text-muted-foreground">Optional. Your account works the same either way.</p>
              <label className="mt-4 flex cursor-pointer items-start gap-3 rounded-lg border border-border bg-background p-4">
                <Checkbox checked={ticked} onCheckedChange={(v) => setTicked(v === true)} disabled={saving} className="mt-0.5" />
                <span className="text-sm leading-relaxed text-foreground">{BLOCK3.text}</span>
              </label>
              <div className="mt-4 flex flex-wrap gap-2">
                <Button disabled={!ticked || saving} onClick={() => save(true)}>
                  {saving ? "Saving…" : "Turn on Member Perks"}
                </Button>
                <Button variant="outline" disabled={saving} onClick={() => save(false)}>
                  No thanks
                </Button>
              </div>
            </>
          ) : (
            <div className="mt-1 flex flex-wrap items-center justify-between gap-3">
              <p className="text-sm text-muted-foreground">
                {state.consent ? `On${state.consentAt ? ` since ${new Date(state.consentAt).toLocaleDateString()}` : ""}. You can withdraw at any time.` : "Off. Nothing is shared."}
              </p>
              <Button size="sm" variant="outline" disabled={saving} onClick={() => (state.consent ? save(false) : setOpen(true))}>
                {state.consent ? "Withdraw consent" : "Change"}
              </Button>
            </div>
          )}
        </div>
      </div>
    </section>
  );
}
