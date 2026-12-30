import { useState } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { END_REASON, HALF_COMMITTED, NO_DIRECT_SALE, day, withdrawChoice, type ListingPeriod } from "@/lib/listing-lifecycle";
import { cancelMyWithdrawalNotice, extendMyListing, reportMyOutsideSale, withdrawMyListing } from "@/lib/listing-lifecycle.functions";

const BUTTON = "inline-flex min-h-9 items-center rounded-md border border-border bg-background px-3 text-sm font-medium text-foreground transition-colors hover:bg-secondary disabled:opacity-60";
const DANGER = "inline-flex min-h-9 items-center rounded-md bg-destructive px-3 text-sm font-medium text-destructive-foreground hover:opacity-90 disabled:opacity-60";

/** The seller's side of a live or ended listing: until when it runs, and how to extend or end it. */
export function ListingPeriodPanel({ period: p, onEnded }: { period: ListingPeriod; onEnded: () => void }) {
  const qc = useQueryClient();
  const [open, setOpen] = useState<"withdraw" | "sale" | null>(null);
  const [contractOn, setContractOn] = useState("");
  const run = useMutation({
    mutationFn: (fn: () => Promise<{ message: string; ended?: boolean }>) => fn(),
    onSuccess: async (r) => {
      toast.success(r.message);
      setOpen(null);
      await qc.invalidateQueries({ queryKey: ["listing-periods"] });
      if (r.ended) onEnded();
    },
    onError: (e) => toast.error(e instanceof Error ? e.message : "That didn't work. Please try again."),
  });
  const data = { propertyId: p.propertyId };

  if (p.ended)
    return (
      <div className="mt-4 rounded-lg border border-border bg-muted/40 p-4 text-sm">
        <p className="font-medium text-foreground">This listing ended on {day(p.ended.at)}</p>
        <p className="mt-1 text-muted-foreground">{END_REASON[p.ended.reason]} To list the home again, start a new listing.</p>
      </div>
    );
  if (!p.live) return null;

  const choice = withdrawChoice(p);
  return (
    <div className="mt-4 rounded-lg border border-border p-4 text-sm">
      <p className="font-medium text-foreground">
        {p.adminDecides ? "The listing period is over. divieight will contact you." : p.endsAt ? `Your listing runs until ${day(p.endsAt)}` : "An offer has been presented, so your listing stays open."}
      </p>
      {p.termsFreezeAt ? (
        <p className="mt-1 text-muted-foreground">Terms Freeze: a buyer has reserved a share, so your price, exit type and kept shares are fixed. {p.committed} of 8 shares are committed.</p>
      ) : null}
      {choice === "running" ? (
        <p className="mt-1 text-foreground">
          You gave notice. The listing ends on {day(p.noticeEffectiveAt!)}, unless {HALF_COMMITTED} shares are committed before then.
        </p>
      ) : p.noticeVoid ? (
        <p className="mt-1 text-foreground">Your withdrawal notice has no effect, because {HALF_COMMITTED} shares were committed. The listing continues.</p>
      ) : null}

      <div className="mt-3 flex flex-wrap gap-2">
        {p.canExtend ? (
          <button type="button" className={BUTTON} disabled={run.isPending} onClick={() => run.mutate(() => extendMyListing({ data }))}>
            Extend by 180 days
          </button>
        ) : null}
        {choice === "running" ? (
          <button type="button" className={BUTTON} disabled={run.isPending} onClick={() => run.mutate(() => cancelMyWithdrawalNotice({ data }))}>
            Take back my notice
          </button>
        ) : choice !== "refused" ? (
          <button type="button" className={BUTTON} aria-expanded={open === "withdraw"} onClick={() => setOpen(open === "withdraw" ? null : "withdraw")}>
            Withdraw listing
          </button>
        ) : null}
        {!p.offerPresented ? (
          <button type="button" className={BUTTON} aria-expanded={open === "sale"} onClick={() => setOpen(open === "sale" ? null : "sale")}>
            I sold it elsewhere
          </button>
        ) : null}
      </div>
      {choice === "refused" && !p.offerPresented ? <p className="mt-2 text-xs text-muted-foreground">{HALF_COMMITTED} or more shares are committed, so this listing can no longer be withdrawn.</p> : null}

      {open === "withdraw" ? (
        <div className="mt-3 border-t border-border pt-3">
          <p className="text-foreground">
            {choice === "now"
              ? "Your listing ends at once and is no longer shown. It can't be reopened."
              : `Your listing ends 14 days from now. If ${HALF_COMMITTED} shares are committed before then, the notice has no effect and the listing continues.`}
          </p>
          {choice === "notice" ? <p className="mt-1 text-muted-foreground">{NO_DIRECT_SALE}</p> : null}
          <button type="button" className={`${DANGER} mt-3`} disabled={run.isPending} onClick={() => run.mutate(() => withdrawMyListing({ data }))}>
            {choice === "now" ? "Withdraw now" : "Give notice"}
          </button>
        </div>
      ) : null}
      {open === "sale" ? (
        <form
          className="mt-3 border-t border-border pt-3"
          onSubmit={(e) => {
            e.preventDefault();
            run.mutate(async () => ({ ...(await reportMyOutsideSale({ data: { ...data, contractOn } })), ended: true }));
          }}
        >
          <p className="text-foreground">If you signed a contract to sell this home, or a part of it, outside divieight, your listing ends now. It can't be reopened.</p>
          <label className="mt-2 block text-foreground">
            Day you signed the contract
            <input type="date" required value={contractOn} onChange={(e) => setContractOn(e.target.value)} className="mt-1 block h-10 rounded-md border border-input bg-background px-3" />
          </label>
          <button type="submit" className={`${DANGER} mt-3`} disabled={run.isPending}>
            End my listing
          </button>
        </form>
      ) : null}
    </div>
  );
}
