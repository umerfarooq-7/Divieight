import { useState } from "react";
import { toast } from "sonner";
import { BLOCK5 } from "@/constants/authorizationsCopy";
import { acceptAdviceNoticeFn } from "@/lib/co-buyer-members.functions";

/** Block 5, Independent Professional Advice, as a notice: always in the member's documents, and above the agreement when it is signed. */
export function Block5Notice() {
  return (
    <section className="rounded-xl border border-border bg-card p-6">
      <h2 className="text-xs font-semibold uppercase tracking-[0.18em] text-accent">Block 5 · Independent professional advice</h2>
      <p className="mt-3 text-sm leading-relaxed text-foreground/90">{BLOCK5.text}</p>
    </section>
  );
}

/** The same notice to accept, right before the Priority Reservation Agreement is shown. Each person accepts it for themselves. */
export function Block5AdviceNotice({ actingMemberId, onAccepted }: { actingMemberId: string; onAccepted: () => void }) {
  const [checked, setChecked] = useState(false);
  const [saving, setSaving] = useState(false);

  async function accept() {
    setSaving(true);
    try {
      await acceptAdviceNoticeFn({ data: { actingMemberId } });
      onAccepted();
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "The acknowledgment wasn't recorded.");
      setSaving(false);
    }
  }

  return (
    <div className="mt-8">
      <Block5Notice />
      <div className="mt-4 rounded-xl border border-border bg-card p-6">
        <label className="flex items-start gap-3 text-sm text-foreground">
          <input type="checkbox" checked={checked} onChange={(e) => setChecked(e.target.checked)} className="mt-0.5 h-4 w-4 shrink-0 rounded border-input" />
          <span>I have read this and I accept it for myself.</span>
        </label>
        <button
          type="button"
          onClick={accept}
          disabled={!checked || saving}
          className="mt-5 inline-flex h-11 items-center justify-center rounded-md bg-primary px-8 text-sm font-medium text-primary-foreground shadow-sm transition-colors hover:bg-primary/90 disabled:cursor-not-allowed disabled:opacity-60"
        >
          {saving ? "Saving…" : "Continue to the agreement"}
        </button>
      </div>
    </div>
  );
}
