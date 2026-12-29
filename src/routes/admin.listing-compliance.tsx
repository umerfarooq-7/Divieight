import { useEffect, useState } from "react";
import { createFileRoute } from "@tanstack/react-router";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { approveListingReview, declineListingReview, listListingReviews } from "@/lib/listing-approval.functions";
import {
  getEscalationSettings,
  listStalledApprovalItems,
  runApprovalEscalationNow,
  updateEscalationSettings,
} from "@/lib/approval-escalation.functions";
import {
  DEFAULT_ESCALATION_SETTINGS,
  type EscalationSettings,
  type StalledApprovalItem,
} from "@/lib/approval-escalation";
import { VERSION_STATUS_LABELS, exitText, type ListingReviewRow } from "@/lib/listing-approval";
import { formatDate } from "@/lib/format-date";

export const Route = createFileRoute("/admin/listing-compliance")({
  head: () => ({
    meta: [
      { title: "Listing review — divieight Admin" },
      { name: "description", content: "Review every listing before it is published." },
      { name: "robots", content: "noindex" },
    ],
  }),
  component: ListingReviewQueue,
});

const money = (n: number | null) => (n == null ? "Not entered" : `$${Number(n).toLocaleString("en-US")}`);

function ListingReviewQueue() {
  const [rows, setRows] = useState<ListingReviewRow[]>([]);
  const [busy, setBusy] = useState(false);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  async function refresh() {
    setLoading(true);
    try {
      setRows(await listListingReviews());
      setError(null);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Could not load the queue.");
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    void refresh();
  }, []);

  async function run(work: () => Promise<string>) {
    setBusy(true);
    try {
      toast.success(await work());
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "Could not record that decision.");
    } finally {
      setBusy(false);
      await refresh();
    }
  }
  const approve = (r: ListingReviewRow) =>
    run(async () => {
      const res = await approveListingReview({ data: { versionId: r.id } });
      return res.published ? (r.kind === "change" ? "Approved. The change is live." : "Approved. The listing is live.") : (res.message ?? "Approved.");
    });
  const decline = (r: ListingReviewRow, reason: string) =>
    run(async () => {
      await declineListingReview({ data: { versionId: r.id, reason } });
      return "Declined. The seller and the Listing Agent were told why.";
    });

  const open = rows.filter((r) => r.status === "admin_review" || r.status === "approved");
  const closed = rows.filter((r) => !open.includes(r));

  return (
    <div className="space-y-8">
      <header>
        <h1 className="font-display text-2xl font-semibold text-foreground">Listing review</h1>
        <p className="mt-1 text-sm text-muted-foreground">
          Every listing, and every change to a live listing, waits here after its Listing Agent approves it. Nothing is published until you approve it.
        </p>
      </header>

      {error ? <p role="alert" className="text-sm text-destructive">{error}</p> : null}
      {loading && rows.length === 0 ? <p className="text-sm text-muted-foreground">Loading…</p> : null}
      {!loading && !error && open.length === 0 ? <p className="text-sm text-muted-foreground">No listing is waiting for review.</p> : null}

      {open.map((r) => (
        <ReviewCard key={r.id} row={r} busy={busy} onApprove={() => approve(r)} onDecline={(reason) => decline(r, reason)} />
      ))}

      <StalledApprovals />

      {closed.length > 0 && (
        <section>
          <h2 className="text-sm font-semibold text-foreground">Decided</h2>
          <ul className="mt-3 space-y-2">
            {closed.map((r) => (
              <li key={r.id} className="break-words rounded-lg border border-border p-3 text-sm">
                <span className="font-medium text-foreground">{r.address}</span>{" "}
                <span className="text-muted-foreground">
                  {r.kind === "change" ? "(change)" : ""} · {VERSION_STATUS_LABELS[r.status] ?? r.status} · {formatDate(r.decided_at)}
                  {r.decided_by ? ` · ${r.decided_by}` : ""}
                  {r.decline_reason ? ` · ${r.decline_reason}` : ""}
                </span>
              </li>
            ))}
          </ul>
        </section>
      )}
    </div>
  );
}

function ReviewCard({ row: r, busy, onApprove, onDecline }: { row: ListingReviewRow; busy: boolean; onApprove: () => void; onDecline: (reason: string) => void }) {
  const [reason, setReason] = useState("");
  const f = r.facts;
  const facts: [string, string][] = [
    ["Price", money(f.listing_price)],
    ["Exit type", exitText(f)],
    ["Property type", f.property_type ?? "Not entered"],
    ["Bedrooms", String(f.bedrooms ?? "Not entered")],
    ["Bathrooms", String(f.bathrooms ?? "Not entered")],
    ["Square footage", f.square_footage?.toLocaleString("en-US") ?? "Not entered"],
    ["Amenities", Array.isArray(f.amenities) && f.amenities.length ? f.amenities.join(", ") : "None"],
    ["Seller", r.seller_name ?? "—"],
  ];
  return (
    <article className="rounded-xl border border-border bg-card p-5">
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <h2 className="break-words font-medium text-foreground">
          {f.address}, {f.city}, {f.state} {f.zip}
        </h2>
        <span className="text-xs font-semibold text-accent">{r.kind === "change" ? "Change to a live listing" : "New listing"}</span>
      </div>
      <p className="mt-1 text-xs text-muted-foreground">
        Approved by {r.agent_name ?? "the Listing Agent"}
        {r.agent_role === "broker_of_record" ? "'s Broker of Record" : ""} on {r.agent_approved_at ? new Date(r.agent_approved_at).toLocaleString() : "—"} · Sent by the seller {new Date(r.submitted_at).toLocaleString()}
      </p>
      {r.agent_unavailable_note ? <p className="mt-1 text-xs text-muted-foreground">{r.agent_unavailable_note}</p> : null}

      {r.flagged_phrases.length > 0 ? (
        <div className="mt-4 rounded-lg border border-destructive/40 bg-destructive/5 p-3 text-sm">
          <p className="font-medium text-foreground">Phrases to check: {r.flagged_phrases.join(", ")}</p>
          <ul className="mt-1 list-disc space-y-1 pl-5 text-xs text-muted-foreground">
            {r.flagged_excerpts.map((h, i) => (
              <li key={i} className="break-words">
                {h.source ? `${h.source}: ` : ""}“{h.excerpt}”
              </li>
            ))}
          </ul>
        </div>
      ) : (
        <p className="mt-4 text-sm text-muted-foreground">The phrase scan found nothing.</p>
      )}

      <dl className="mt-4 grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
        {facts.map(([k, v]) => (
          <div key={k}>
            <dt className="text-xs text-muted-foreground">{k}</dt>
            <dd className="break-words text-sm text-foreground">{v}</dd>
          </div>
        ))}
      </dl>
      {r.live_facts && Number(r.live_facts.listing_price) !== Number(f.listing_price) ? (
        <p className="mt-3 text-sm text-foreground">Price on the live page now: {money(r.live_facts.listing_price)}</p>
      ) : null}

      <h3 className="mt-4 text-sm font-semibold text-foreground">Description</h3>
      <p className="mt-1 whitespace-pre-wrap break-words text-sm text-muted-foreground">{f.description?.trim() || "No description."}</p>
      {r.live_facts && (r.live_facts.description ?? "") !== (f.description ?? "") ? (
        <details className="mt-2 text-sm">
          <summary className="cursor-pointer text-accent">Description on the live page now</summary>
          <p className="mt-1 whitespace-pre-wrap break-words text-muted-foreground">{r.live_facts.description || "No description."}</p>
        </details>
      ) : null}
      {r.narratives.map((n, i) => (
        <div key={i}>
          <h3 className="mt-4 text-sm font-semibold text-foreground">Virtual tour narrative</h3>
          <p className="mt-1 whitespace-pre-wrap break-words text-sm text-muted-foreground">{n}</p>
        </div>
      ))}

      <h3 className="mt-4 text-sm font-semibold text-foreground">Photos ({r.photos.length})</h3>
      {r.photos.length === 0 ? <p className="mt-1 text-sm text-muted-foreground">No photos.</p> : null}
      <div className="mt-2 grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
        {r.photos.map((p, i) => (
          <figure key={i}>
            {p.url ? <img src={p.url} alt={p.caption ?? `Photo ${i + 1}`} loading="lazy" className="h-32 w-full rounded-md object-cover" /> : <p className="text-xs text-muted-foreground">Photo unavailable</p>}
            <figcaption className="mt-1 break-words text-xs text-muted-foreground">{p.caption || "No caption"}</figcaption>
          </figure>
        ))}
      </div>

      {r.agent_comment || r.agent_edits.length > 0 ? (
        <div className="mt-4 rounded-lg bg-muted/40 p-3 text-sm">
          <p className="font-medium text-foreground">From the Listing Agent</p>
          {r.agent_comment ? <p className="mt-1 whitespace-pre-wrap break-words text-muted-foreground">{r.agent_comment}</p> : null}
          {r.agent_edits.map((e, i) => (
            <p key={i} className="mt-2 break-words text-xs text-muted-foreground">
              {e.label} was reworded. The seller wrote: “{e.before}”
            </p>
          ))}
        </div>
      ) : null}

      {r.status === "approved" ? <p className="mt-4 text-sm text-foreground">Approved, but not published yet: the seller's eligibility wasn't clear.</p> : null}
      <Input className="mt-4" placeholder="Reason (needed to decline; the seller and the agent will read it)" value={reason} onChange={(e) => setReason(e.target.value)} />
      <div className="mt-3 flex flex-wrap gap-2">
        <Button size="sm" disabled={busy} onClick={onApprove}>
          {r.status === "approved" ? "Try to publish again" : "Approve and publish"}
        </Button>
        <Button size="sm" variant="destructive" disabled={busy || reason.trim().length < 5} onClick={() => onDecline(reason)}>
          Decline
        </Button>
      </div>
    </article>
  );
}

/**
 * Items waiting on a Listing Agent — reminders and the "stalled" flag only. Nothing here
 * changes a disposition; approve / modify / reject stay with the Listing Agent
 * (or their Broker of Record via the existing unavailable-agent provision).
 */
function StalledApprovals() {
  const [items, setItems] = useState<StalledApprovalItem[]>([]);
  const [settings, setSettings] = useState<EscalationSettings>(DEFAULT_ESCALATION_SETTINGS);
  const [busy, setBusy] = useState(false);

  async function refresh() {
    try {
      const [list, cfg] = await Promise.all([listStalledApprovalItems(), getEscalationSettings()]);
      setItems(list);
      setSettings(cfg);
    } catch {
      setItems([]);
    }
  }

  useEffect(() => {
    void refresh();
  }, []);

  async function saveSettings() {
    setBusy(true);
    try {
      setSettings(await updateEscalationSettings({ data: settings }));
      toast.success("Escalation intervals saved.");
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "Could not save intervals.");
    } finally {
      setBusy(false);
    }
  }

  async function runNow() {
    setBusy(true);
    try {
      const res = await runApprovalEscalationNow();
      toast.success(
        `Checked ${res.scanned} item(s): ${res.firstReminders} reminder(s), ${res.secondReminders} escalation(s), ${res.stalled} newly stalled.`,
      );
      await refresh();
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "Could not run the check.");
    } finally {
      setBusy(false);
    }
  }

  const field = (key: keyof EscalationSettings, label: string) => (
    <label className="block text-xs text-muted-foreground">
      {label}
      <Input
        className="mt-1"
        type="number"
        min={1}
        value={settings[key]}
        onChange={(e) => setSettings((s) => ({ ...s, [key]: Number(e.target.value) }))}
      />
    </label>
  );

  return (
    <section className="rounded-xl border border-border bg-card p-5">
      <h2 className="font-display text-lg font-semibold text-foreground">
        Listing approval — stalled items
      </h2>
      <p className="mt-1 text-sm text-muted-foreground">
        Content sitting in a Listing Agent's queue with no decision. Reminders go out
        automatically; past the final threshold the item is flagged here so you can contact the
        seller directly.
      </p>

      <div className="mt-4 grid gap-3 sm:grid-cols-3">
        {field("first_reminder_hours", "First reminder (hours)")}
        {field("second_reminder_hours", "Second reminder + Broker (hours)")}
        {field("stalled_hours", "Flag as stalled (hours)")}
      </div>
      <div className="mt-3 flex flex-wrap gap-2">
        <Button size="sm" disabled={busy} onClick={saveSettings}>
          Save intervals
        </Button>
        <Button size="sm" variant="secondary" disabled={busy} onClick={runNow}>
          Run escalation check now
        </Button>
      </div>

      {items.length === 0 ? (
        <p className="mt-5 text-sm text-muted-foreground">Nothing stalled right now.</p>
      ) : (
        <ul className="mt-5 space-y-3">
          {items.map((i) => (
            <li key={i.id} className="rounded-lg border border-destructive/40 bg-destructive/5 p-4">
              <div className="flex flex-wrap items-baseline justify-between gap-2">
                <p className="break-words font-medium text-foreground">{i.address}</p>
                <span className="text-xs font-semibold text-destructive">
                  Stalled · {i.hours_waiting}h waiting
                </span>
              </div>
              <p className="mt-1 text-xs text-muted-foreground">
                {i.label ?? i.item_type} · queued {new Date(i.queued_at).toLocaleString()} ·
                Listing Agent: {i.listing_agent_name ?? "—"}
                {i.broker_name ? ` (${i.broker_name})` : ""}
              </p>
              <p className="mt-1 text-xs text-muted-foreground">
                Reminders: {i.reminder_first_sent_at ? "1st sent" : "1st pending"} ·{" "}
                {i.reminder_second_sent_at ? "2nd sent (broker notified)" : "2nd pending"}
              </p>
              <p className="mt-2 break-words text-sm text-foreground">
                Seller: {i.seller_name ?? "—"} · {i.seller_email ?? "—"}
                {i.seller_phone ? ` · ${i.seller_phone}` : ""} · onboarding:{" "}
                {i.seller_onboarding_status ?? "—"}
              </p>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
