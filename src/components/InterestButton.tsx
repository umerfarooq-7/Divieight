import { useState } from "react";
import { useNavigate } from "@tanstack/react-router";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useServerFn } from "@tanstack/react-start";
import { toast } from "sonner";
import { AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from "@/components/ui/alert-dialog";
import { getMyInterest, indicateInterestFn } from "@/lib/priority-rank.functions";
import { NO_RETURN_TEXT, ONE_RANK_TEXT, consequences, lockedText, type OtherHome } from "@/lib/priority-rank";

/** What the buyer gives up elsewhere, before it happens. Used here and on the reserve page. */
export function OtherHomesDialog({ open, onOpenChange, title, intro, others, confirmLabel, onConfirm }: { open: boolean; onOpenChange: (v: boolean) => void; title: string; intro: string; others: OtherHome[]; confirmLabel: string; onConfirm: () => void }) {
  return (
    <AlertDialog open={open} onOpenChange={onOpenChange}>
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>{title}</AlertDialogTitle>
          <AlertDialogDescription>
            {intro} {ONE_RANK_TEXT}
          </AlertDialogDescription>
        </AlertDialogHeader>
        {others.length ? (
          <ul className="list-disc space-y-1 pl-5 text-sm text-foreground">
            {consequences(others).map((line) => (
              <li key={line}>{line}</li>
            ))}
          </ul>
        ) : null}
        <p className="text-sm text-muted-foreground">{others.length ? NO_RETURN_TEXT : `If you show interest in another home later, your rank here ends. ${NO_RETURN_TEXT}`}</p>
        <AlertDialogFooter>
          <AlertDialogCancel>Go back</AlertDialogCancel>
          <AlertDialogAction onClick={onConfirm}>{confirmLabel}</AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}

/** "I'm interested in this home": starts the buyer's Priority Rank here. */
export function InterestButton({ propertyId, signedIn }: { propertyId: string; signedIn: boolean }) {
  const navigate = useNavigate();
  const qc = useQueryClient();
  const load = useServerFn(getMyInterest);
  const send = useServerFn(indicateInterestFn);
  const key = ["my-interest", propertyId];
  const { data } = useQuery({ queryKey: key, queryFn: () => load({ data: { propertyId } }), enabled: signedIn, retry: false });
  const [others, setOthers] = useState<OtherHome[] | null>(null);
  const [busy, setBusy] = useState(false);

  if (data?.rankedAt)
    return (
      <p className="mt-6 rounded-md border border-accent/40 bg-accent/5 p-3 text-sm text-foreground">
        Your Priority Rank in this home started on {new Date(data.rankedAt).toLocaleString()}.
      </p>
    );

  async function confirm() {
    const homes = others ?? [];
    setOthers(null);
    setBusy(true);
    try {
      const r = await send({ data: { propertyId, confirmedHomes: homes.map((h) => h.propertyId) } });
      // Something changed since the page opened: show it before anything happens.
      if (r.reason === "needs_confirmation") return setOthers(r.others);
      if (!r.ok) return void toast.error(r.message ?? "We couldn't save your interest. Please try again.");
      toast.success("Your Priority Rank in this home has started.");
      for (const k of ["my-interest", "my-current-rank", "my-reservations", "pod-composition", "marketplace-properties"]) void qc.invalidateQueries({ queryKey: [k] });
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "We couldn't save your interest. Please try again.");
    } finally {
      setBusy(false);
    }
  }

  function ask() {
    if (!signedIn || data === null)
      return void toast("Sign in as a buyer first", { action: { label: "Sign in", onClick: () => navigate({ to: "/buyer/login" }) } });
    const locked = data?.others.find((h) => h.locked);
    if (locked) return void toast.error(lockedText(locked));
    setOthers(data?.others ?? []);
  }

  return (
    <>
      <button
        type="button"
        disabled={busy || (signedIn && data === undefined)}
        onClick={ask}
        className="mt-6 flex w-full items-center justify-center rounded-full border border-ink px-4 py-3 text-sm font-semibold text-foreground transition-colors hover:bg-muted disabled:opacity-60"
      >
        {busy ? "Saving…" : "I'm interested in this home"}
      </button>
      <OtherHomesDialog
        open={others !== null}
        onOpenChange={(v) => !v && setOthers(null)}
        title="Start your Priority Rank in this home?"
        intro="Your rank starts at the moment you confirm. It is your place in the order for choosing weeks. It does not reserve a share."
        others={others ?? []}
        confirmLabel="Yes, I'm interested"
        onConfirm={() => void confirm()}
      />
    </>
  );
}
