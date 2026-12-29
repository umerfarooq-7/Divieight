import { useEffect, useState } from "react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import { Input } from "@/components/ui/input";
import {
  disposeContentItem,
  listApprovalQueue,
} from "@/lib/listing-approval.functions";
import { CONTENT_TYPE_LABELS, type ContentItem } from "@/lib/listing-approval";

/** Facts, price and photos are approved or sent back; only text can be reworded. */
const canReword = (i: ContentItem) => i.item_type === "description" || (Boolean(i.media_id) && (i.item_type === "photo_caption" || i.item_type === "virtual_tour_narrative"));

/**
 * The Listing Agent's approval queue: the facts and price, the photos, and every piece of text.
 * Used by the tagged Listing Agent, or by that agent's Broker of Record when
 * the agent is unavailable (the fallback is recorded in the audit log).
 */
export function ListingContentApprovalQueue({ propertyId }: { propertyId?: string }) {
  const [items, setItems] = useState<ContentItem[]>([]);
  const [actingAsBroker, setActingAsBroker] = useState(false);
  const [loading, setLoading] = useState(true);
  const [draft, setDraft] = useState<Record<string, string>>({});
  const [reason, setReason] = useState<Record<string, string>>({});
  const [comment, setComment] = useState<Record<string, string>>({});
  const [note, setNote] = useState("");
  const [busy, setBusy] = useState(false);

  async function refresh() {
    setLoading(true);
    try {
      const res = await listApprovalQueue();
      setItems(propertyId ? res.items.filter((i) => i.property_id === propertyId) : res.items);
      setActingAsBroker(res.actingAsBroker);
    } catch {
      setItems([]);
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    void refresh();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [propertyId]);

  async function act(
    item: ContentItem,
    disposition: "approved" | "approved_with_modification" | "rejected",
  ) {
    setBusy(true);
    try {
      const res = await disposeContentItem({
        data: {
          itemId: item.id,
          disposition,
          revisedText: draft[item.id],
          reason: reason[item.id],
          comment: comment[item.id],
          unavailabilityNote: actingAsBroker ? note : undefined,
        },
      });
      toast.success(
        res.sentToReview
          ? "Everything is approved. It is now waiting for divieight's review."
          : disposition === "rejected"
            ? "Sent back to the seller with your reason."
            : "Decision recorded.",
      );
      await refresh();
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "Could not record that decision.");
    } finally {
      setBusy(false);
    }
  }

  if (loading) return <p className="text-sm text-muted-foreground">Loading approval queue…</p>;
  if (items.length === 0)
    return <p className="text-sm text-muted-foreground">Nothing awaiting approval.</p>;

  return (
    <div className="space-y-4">
      {actingAsBroker && (
        <div className="rounded-lg border border-accent/40 bg-accent/10 p-4">
          <p className="text-sm text-foreground">
            You are approving in place of an unavailable Listing Agent. Your decision and
            the note below are recorded in the audit log.
          </p>
          <Input
            className="mt-2"
            value={note}
            onChange={(e) => setNote(e.target.value)}
            placeholder="Note on the agent's unavailability"
          />
        </div>
      )}

      {items.map((item) => (
        <div key={item.id} className="rounded-xl border border-border bg-card p-5">
          <div className="flex flex-wrap items-baseline justify-between gap-2">
            <p className="text-sm font-semibold text-foreground">
              {item.label ?? CONTENT_TYPE_LABELS[item.item_type]}
            </p>
            <p className="text-xs text-muted-foreground">
              {item.address}
              {item.isChange ? " · Change to a live listing" : ""}
            </p>
          </div>
          <p className="mt-3 whitespace-pre-wrap break-words rounded-lg bg-muted/40 p-3 text-sm text-foreground">
            {item.original_content}
          </p>

          {item.photos && item.photos.length > 0 ? (
            <div className="mt-3 grid gap-2 sm:grid-cols-3">
              {item.photos.map((url, i) => (
                <img key={i} src={url} alt={`Listing photo ${i + 1}`} loading="lazy" className="h-28 w-full rounded-md object-cover" />
              ))}
            </div>
          ) : null}

          {canReword(item) ? (
            <Textarea
              className="mt-3"
              rows={3}
              placeholder="Optional: edit the text to approve with modification"
              value={draft[item.id] ?? ""}
              onChange={(e) => setDraft((d) => ({ ...d, [item.id]: e.target.value }))}
            />
          ) : null}
          <Input
            className="mt-2"
            placeholder="Optional: a comment for divieight's reviewer"
            value={comment[item.id] ?? ""}
            onChange={(e) => setComment((c) => ({ ...c, [item.id]: e.target.value }))}
          />
          <Input
            className="mt-2"
            placeholder="Reason (required to reject)"
            value={reason[item.id] ?? ""}
            onChange={(e) => setReason((r) => ({ ...r, [item.id]: e.target.value }))}
          />

          <div className="mt-3 flex flex-wrap gap-2">
            <Button size="sm" disabled={busy} onClick={() => act(item, "approved")}>
              Approve
            </Button>
            {canReword(item) ? (
              <Button
                size="sm"
                variant="secondary"
                disabled={busy || !draft[item.id]?.trim()}
                onClick={() => act(item, "approved_with_modification")}
              >
                Approve with modification
              </Button>
            ) : null}
            <Button
              size="sm"
              variant="destructive"
              disabled={busy || !reason[item.id]?.trim()}
              onClick={() => act(item, "rejected")}
            >
              Reject
            </Button>
          </div>
        </div>
      ))}
    </div>
  );
}
