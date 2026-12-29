import { useQuery } from "@tanstack/react-query";
import { useServerFn } from "@tanstack/react-start";
import { listTicketsWithMissingSteps } from "@/lib/buyer-status.functions";
import { when } from "@/lib/admin";

/** Accounts that hold a Golden Ticket although a required step isn't complete. For divieight to look at; nothing on them is changed. */
export function IncompleteTickets() {
  const load = useServerFn(listTicketsWithMissingSteps);
  const { data: tickets = [], isError } = useQuery({ queryKey: ["admin-incomplete-tickets"], retry: false, queryFn: () => load({}) });

  if (isError) {
    return (
      <p role="alert" className="mt-6 text-sm text-destructive">
        The check for Golden Tickets with missing steps didn't load. Refresh the page to try again.
      </p>
    );
  }
  if (tickets.length === 0) return null;
  return (
    <div role="alert" className="mt-6 rounded-xl border border-destructive/40 bg-destructive/5 p-5 text-sm">
      <p className="font-medium text-foreground">These accounts have a Golden Ticket but a required step isn't complete</p>
      <p className="mt-1 text-muted-foreground">Checked against today's requirements. Nothing was changed on them.</p>
      <ul className="mt-3 space-y-3 text-foreground">
        {tickets.map((t) => (
          <li key={t.accountId}>
            <span className="font-medium">{t.email}</span>
            <span className="text-muted-foreground"> · issued {when(t.issuedAt)}</span>
            <ul className="mt-1 list-disc pl-5 text-muted-foreground">
              {t.missing.map((m) => (
                <li key={m}>{m}</li>
              ))}
            </ul>
          </li>
        ))}
      </ul>
    </div>
  );
}
