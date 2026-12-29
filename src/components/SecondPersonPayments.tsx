import { useQuery } from "@tanstack/react-query";
import { useServerFn } from "@tanstack/react-start";
import { listSecondPersonPayments } from "@/lib/buyer-status.functions";
import { formatUsd } from "@/lib/stripe";
import { when } from "@/lib/admin";

/** Fees paid for a second person, from before the fee became one per account. For divieight to look at: nothing is refunded here. */
export function SecondPersonPayments() {
  const load = useServerFn(listSecondPersonPayments);
  const { data: payments = [], isError } = useQuery({ queryKey: ["admin-second-person-payments"], retry: false, queryFn: () => load({}) });

  if (isError) {
    return (
      <p role="alert" className="mt-6 text-sm text-destructive">
        The list of second payments didn't load. Refresh the page to try again.
      </p>
    );
  }
  if (payments.length === 0) return null;
  return (
    <section className="mt-6 rounded-xl border border-border bg-card p-5 text-sm">
      <h2 className="font-medium text-foreground">Fees paid for a second person</h2>
      <p className="mt-1 text-muted-foreground">The fee is now one per account. These were paid when each person paid their own. Nothing was refunded.</p>
      <div className="mt-3 overflow-x-auto">
        <table className="w-full min-w-[32rem] text-left">
          <thead className="text-xs uppercase text-muted-foreground">
            <tr>
              <th className="py-2 pr-4 font-medium">Account</th>
              <th className="py-2 pr-4 font-medium">Person</th>
              <th className="py-2 pr-4 font-medium">Amount</th>
              <th className="py-2 font-medium">Paid</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-border text-foreground">
            {payments.map((p) => (
              <tr key={p.id}>
                <td className="py-2 pr-4">{p.accountEmail}</td>
                <td className="py-2 pr-4">{p.person}</td>
                <td className="py-2 pr-4">{formatUsd(p.amountCents)}</td>
                <td className="py-2">{when(p.paidAt)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </section>
  );
}
