import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { day } from "@/lib/listing-lifecycle";
import { decideListingPeriod, listPeriodsForAdmin } from "@/lib/listing-lifecycle.functions";

type Decision = "end" | "keep" | "no_closing";
const CONFIRM: Record<Decision, string> = {
  end: "The listing ends and every reserved share is released. This can't be undone.",
  keep: "The listing gets 180 days from today.",
  no_closing: "Only when the purchase agreement has ended without a closing. The listing ends and every reserved share is released. This can't be undone.",
};

/** Older listings whose time was over before the 180-day rule, and homes with an offer in case the purchase agreement ends. Nothing here ends by itself. */
export function ListingPeriodDecisions() {
  const qc = useQueryClient();
  const { data = [] } = useQuery({ queryKey: ["admin-listing-periods"], retry: false, queryFn: () => listPeriodsForAdmin() });
  const [asking, setAsking] = useState<{ id: string; decision: Decision } | null>(null);
  const decide = useMutation({
    mutationFn: (d: { propertyId: string; decision: Decision }) => decideListingPeriod({ data: d }),
    onSuccess: async (r) => {
      toast.success(r.message);
      setAsking(null);
      await qc.invalidateQueries({ queryKey: ["admin-listing-periods"] });
    },
    onError: (e) => toast.error(e instanceof Error ? e.message : "That didn't work. Please try again."),
  });
  if (!data.length) return null;
  const groups = [
    { title: "Listings older than 180 days", note: "They were published before the 180-day rule. They stay live until you decide.", rows: data.filter((p) => p.adminDecides && !p.offerPresented), choices: [["keep", "Give 180 days"], ["end", "End listing"]] as const },
    { title: "Homes with an offer", note: "The listing stays open until the sale closes. End it here if the purchase agreement ends without a closing.", rows: data.filter((p) => p.offerPresented), choices: [["no_closing", "Purchase agreement ended"]] as const },
  ].filter((g) => g.rows.length);
  return (
    <div className="mt-6 space-y-4">
      {groups.map((g) => (
        <section key={g.title} className="rounded-xl border border-border bg-card p-5 text-sm shadow-sm">
          <h2 className="font-display text-lg font-semibold text-foreground">{g.title}</h2>
          <p className="mt-1 text-muted-foreground">{g.note}</p>
          <ul className="mt-3 divide-y divide-border">
            {g.rows.map((p) => (
              <li key={p.propertyId} className="py-3">
                <div className="flex flex-wrap items-center justify-between gap-3">
                  <div>
                    <p className="font-medium text-foreground">{p.address}, {p.city}</p>
                    <p className="text-xs text-muted-foreground">Published {day(p.publishedAt)}. {p.committed} of 8 shares committed.</p>
                  </div>
                  <div className="flex flex-wrap gap-2">
                    {g.choices.map(([decision, label]) => (
                      <button key={decision} type="button" onClick={() => setAsking({ id: p.propertyId, decision })} className="min-h-9 rounded-md border border-border px-3 font-medium text-foreground hover:bg-secondary">
                        {label}
                      </button>
                    ))}
                  </div>
                </div>
                {asking?.id === p.propertyId ? (
                  <div className="mt-2 flex flex-wrap items-center gap-2">
                    <p className="text-muted-foreground">{CONFIRM[asking.decision]}</p>
                    <button type="button" disabled={decide.isPending} onClick={() => decide.mutate({ propertyId: p.propertyId, decision: asking.decision })} className="min-h-9 rounded-md bg-primary px-3 font-medium text-primary-foreground disabled:opacity-60">
                      Confirm
                    </button>
                    <button type="button" onClick={() => setAsking(null)} className="min-h-9 rounded-md border border-border px-3 text-foreground">
                      Cancel
                    </button>
                  </div>
                ) : null}
              </li>
            ))}
          </ul>
        </section>
      ))}
    </div>
  );
}
