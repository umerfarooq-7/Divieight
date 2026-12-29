import { useState } from "react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import { DocumentReader } from "@/components/DocumentReader";
import { decideElectionChangeFn } from "@/lib/listing-agreement.functions";
import { LISTING_AGREEMENT_EFFECTIVE, LISTING_AGREEMENT_VERSION, type ElectionChange, type SignedAgreement } from "@/lib/listing-agreement";

const STATUS = { pending: "Waiting for the Listing Agent", confirmed: "Confirmed by the Listing Agent", declined: "Declined by the Listing Agent", withdrawn: "Replaced by a newer request" } as const;

/** The signed Listing Agreement as it was signed, with the changes made after it. The seller and the Listing Agent see the same. */
export function SignedListingAgreement({ signed, changes, canConfirm = false, onDecided }: { signed: SignedAgreement | null; changes: ElectionChange[]; canConfirm?: boolean; onDecided?: () => Promise<unknown> }) {
  const [open, setOpen] = useState(false);
  const [declining, setDeclining] = useState<string | null>(null);
  const [reason, setReason] = useState("");
  const [busy, setBusy] = useState(false);
  if (!signed) return <p className="text-sm text-muted-foreground">The seller has not signed the Listing Agreement yet.</p>;

  async function decide(changeId: string, confirm: boolean) {
    setBusy(true);
    try {
      await decideElectionChangeFn({ data: { changeId, confirm, reason } });
      toast.success(confirm ? "Confirmed. The listing now shows the new choice." : "Declined. The seller has been told why.");
      setDeclining(null);
      setReason("");
      await onDecided?.();
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "That didn't work. Please try again.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="rounded-lg border border-border bg-background p-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="min-w-0 text-sm">
          <p className="font-medium text-foreground">Listing Agreement</p>
          <p className="text-muted-foreground">
            {signed.version} · signed by {signed.signedName} on {new Date(signed.signedAt).toLocaleString()}
          </p>
        </div>
        {signed.text ? (
          <Button size="sm" variant="outline" onClick={() => setOpen((v) => !v)} aria-expanded={open}>
            {open ? "Close" : "Open the signed copy"}
          </Button>
        ) : (
          <p className="text-xs text-muted-foreground">No copy of the exact text is on file.</p>
        )}
      </div>
      {changes.length > 0 ? (
        <div className="mt-4 border-t border-border pt-3">
          <h3 className="text-sm font-semibold text-foreground">Changes after signing</h3>
          <ul className="mt-2 space-y-3 text-sm">
            {changes.map((c) => (
              <li key={c.id}>
                <p className="text-foreground">
                  {c.from} → {c.to}
                </p>
                <p className="text-muted-foreground">
                  {STATUS[c.status]}
                  {c.agentName ? ` (${c.agentName})` : ""} · {new Date(c.decidedAt ?? c.requestedAt).toLocaleDateString()}
                  {c.reason ? `. ${c.reason}` : ""}
                </p>
                {canConfirm && c.status === "pending" ? (
                  <div className="mt-2 space-y-2">
                    {declining === c.id ? <Textarea rows={2} value={reason} onChange={(e) => setReason(e.target.value)} placeholder="Tell the seller why." /> : null}
                    <div className="flex flex-wrap gap-2">
                      {declining === c.id ? (
                        <>
                          <Button size="sm" variant="destructive" disabled={busy} onClick={() => decide(c.id, false)}>Decline the change</Button>
                          <Button size="sm" variant="outline" disabled={busy} onClick={() => setDeclining(null)}>Cancel</Button>
                        </>
                      ) : (
                        <>
                          <Button size="sm" disabled={busy} onClick={() => decide(c.id, true)}>Confirm the change</Button>
                          <Button size="sm" variant="outline" disabled={busy} onClick={() => setDeclining(c.id)}>Decline</Button>
                        </>
                      )}
                    </div>
                  </div>
                ) : null}
              </li>
            ))}
          </ul>
        </div>
      ) : null}
      {open && signed.text ? (
        <div className="mt-4">
          <DocumentReader
            title="Listing Agreement"
            version={signed.version}
            effectiveDate={signed.version === LISTING_AGREEMENT_VERSION ? LISTING_AGREEMENT_EFFECTIVE : undefined}
            text={signed.text}
            hash={signed.hash}
            hashLabel="Document hash (the hash stored with the signature)"
            heightClass="h-[440px]"
            downloadNote="This is the text exactly as it was signed. It is never edited or replaced."
          />
        </div>
      ) : null}
    </div>
  );
}
