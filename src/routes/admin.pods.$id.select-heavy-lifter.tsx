import { createFileRoute, Link, useParams } from "@tanstack/react-router";
import { useQuery } from "@tanstack/react-query";
import { useServerFn } from "@tanstack/react-start";
import { useState } from "react";
import { toast } from "sonner";
import { getPodSelection, selectHeavyLifter } from "@/lib/hla.functions";
import { CYCLE_END_LABELS, FINAL_CHOICE_TEXT, HLA_STATUS_LABELS } from "@/lib/hla";
import { when } from "@/lib/admin";

/**
 * Phase 1 — Manager Selection. Only the pod's tethered Resident Agents are
 * offered; tenure and past closings are shown for judgement, not scored.
 * (Phase 2's automated weighting is documented in src/lib/hla.functions.ts.)
 */
export const Route = createFileRoute("/admin/pods/$id/select-heavy-lifter")({
  component: SelectHeavyLifter,
});

function SelectHeavyLifter() {
  const { id } = useParams({ from: "/admin/pods/$id/select-heavy-lifter" });
  const load = useServerFn(getPodSelection);
  const submit = useServerFn(selectHeavyLifter);
  const [chosen, setChosen] = useState<string | null>(null);
  const [basis, setBasis] = useState("");
  const [saving, setSaving] = useState(false);

  const { data: pod, isLoading, refetch } = useQuery({
    queryKey: ["admin-pod", id],
    queryFn: () => load({ data: { podId: id } }),
  });

  async function confirm() {
    if (!chosen) return;
    setSaving(true);
    const res = await submit({ data: { podId: id, agentId: chosen, basis } });
    setSaving(false);
    if (res.error) {
      toast.error(res.error);
      return;
    }
    toast.success("Heavy Lifting Agent selected — awaiting their acceptance.");
    setChosen(null);
    setBasis("");
    refetch();
  }

  if (isLoading) return <p className="text-sm text-muted-foreground">Loading pod…</p>;
  if (!pod) return <p className="text-sm text-muted-foreground">Pod not found.</p>;

  const hasChoice = pod.hlaStatus === "pending_acceptance" || pod.hlaStatus === "accepted";
  const options = pod.eligible.filter((a) => !(hasChoice && a.agentId === pod.heavyLifterId));

  return (
    <div className="max-w-3xl">
      <Link to="/admin/pods" className="text-xs text-muted-foreground hover:text-foreground">
        ← All pods
      </Link>
      <h1 className="mt-2 font-display text-2xl font-semibold text-foreground">
        Select a Heavy Lifting Agent
      </h1>
      <p className="mt-1 text-sm text-muted-foreground">
        {pod.address}, {pod.city}, {pod.state} {pod.zip} · {pod.sharesFilled} of 8 shares reserved ·{" "}
        {HLA_STATUS_LABELS[pod.hlaStatus]}
      </p>
      <p className="mt-3 rounded-lg border border-border bg-secondary/40 p-3 text-xs text-muted-foreground">
        You can choose only a Resident Agent of a buyer who holds a share here now, and change the
        choice until all eight shares are reserved. The agent then has 3 days to accept. Tenure and past closings below are informational only — no
        commercial relationship with the Platform plays any part in this decision.
      </p>

      {/* Decline / 3-day timeout returns the pod to the manager for a new cycle. */}
      {!hasChoice && pod.hlaStatus === "declined" ? (
        <div className="mt-6 rounded-xl border border-destructive/40 bg-destructive/5 p-4 text-sm text-foreground">
          The previous Heavy Lifting Agent declined or let the 3-day acceptance window lapse.
          Select an alternate Resident Agent below — this starts a new selection cycle, logged
          separately in the history.
        </div>
      ) : null}

      {hasChoice ? (
        <div className="mt-6 rounded-xl border border-border bg-card p-5 text-sm text-foreground">
          <p>
            {pod.heavyLifterName ?? "An agent who is no longer on the platform"} is the chosen Heavy Lifting Agent (
            {HLA_STATUS_LABELS[pod.hlaStatus]}
            {pod.hlaStatus === "pending_acceptance" && pod.acceptanceDeadlineAt ? ` · responds by ${when(pod.acceptanceDeadlineAt)}` : ""}).
          </p>
          {pod.agentProblem ? (
            <p role="alert" className="mt-2 font-medium">
              This agent can't act now: {pod.agentProblem}. You can choose another agent.
            </p>
          ) : null}
          {pod.final ? <p className="mt-3 font-medium">{FINAL_CHOICE_TEXT}</p> : null}
        </div>
      ) : null}

      {pod.unavailable.length > 0 && !pod.final ? (
        <ul className="mt-4 space-y-1 text-xs text-muted-foreground">
          {pod.unavailable.map((a) => (
            <li key={a.agentId}>
              {a.fullName} can't be chosen: {a.why}.
            </li>
          ))}
        </ul>
      ) : null}

      {pod.final ? null : options.length === 0 ? (
        <div className="mt-6 rounded-xl border border-dashed border-border p-8 text-center text-sm text-muted-foreground">
          {hasChoice ? "There is no other agent to change to yet." : "There is no agent to choose yet."}
        </div>
      ) : (
        <>
          {hasChoice ? (
            <h2 className="mt-8 font-display text-lg font-semibold text-foreground">Change the agent</h2>
          ) : null}
          <ul className="mt-6 space-y-3">
            {options.map((a) => (
              <li key={a.agentId}>
                <label
                  className={`flex cursor-pointer items-start gap-3 rounded-xl border p-4 transition-colors ${
                    chosen === a.agentId
                      ? "border-accent bg-accent/5"
                      : "border-border bg-card hover:bg-secondary/40"
                  }`}
                >
                  <input
                    type="radio"
                    name="hla"
                    className="mt-1"
                    checked={chosen === a.agentId}
                    onChange={() => setChosen(a.agentId)}
                  />
                  <div className="min-w-0">
                    <p className="text-sm font-medium text-foreground">{a.fullName}</p>
                    <p className="text-xs text-muted-foreground">
                      Licensed in {a.licenseState} · Markets: {a.serviceArea}
                      {a.brokerageName ? ` · ${a.brokerageName}` : ""}
                    </p>
                    <p className="mt-1 text-xs text-muted-foreground">
                      Platform tenure {a.tenureDays} days · {a.closedTransactions} past pod
                      assignment{a.closedTransactions === 1 ? "" : "s"} · tethered to{" "}
                      {a.buyersInPod} buyer{a.buyersInPod === 1 ? "" : "s"} in this pod
                    </p>
                  </div>
                </label>
              </li>
            ))}
          </ul>

          <label className="mt-5 block text-sm font-medium text-foreground">
            {hasChoice ? "Reason for the change (required, recorded)" : "Reason for this choice (optional, recorded)"}
            <textarea
              value={basis}
              onChange={(e) => setBasis(e.target.value)}
              rows={3}
              className="mt-1 w-full rounded-md border border-border bg-background p-3 text-sm"
              placeholder="e.g. Deepest local market experience and represents three buyers in this pod."
            />
          </label>

          <button
            type="button"
            disabled={!chosen || saving || (hasChoice && !basis.trim())}
            onClick={confirm}
            className="mt-4 inline-flex items-center rounded-md bg-accent px-5 py-2.5 text-sm font-medium text-accent-foreground transition-opacity hover:opacity-90 disabled:opacity-50"
          >
            {saving ? "Saving…" : hasChoice ? "Change agent" : "Confirm selection"}
          </button>
        </>
      )}

      <section className="mt-10">
        <h2 className="font-display text-lg font-semibold text-foreground">Selection history</h2>
        {pod.history.length === 0 ? (
          <p className="mt-2 text-sm text-muted-foreground">No selection cycles yet.</p>
        ) : (
          <ol className="mt-3 space-y-2">
            {pod.history.map((h) => (
              <li key={h.id} className="rounded-lg border border-border bg-card p-3 text-sm">
                <p className="font-medium text-foreground">
                  Cycle #{h.cycle} · {h.agentName}
                  {h.brokerageName ? ` (${h.brokerageName})` : ""}
                </p>
                <p className="text-xs text-muted-foreground">
                  Chosen {when(h.selectedAt)}
                  {h.outcome === "accepted" ? ` · accepted ${when(h.outcomeAt)}` : h.outcome === "pending_acceptance" ? " · waiting for an answer" : ""}
                  {h.endedHow || (h.outcome !== "accepted" && h.outcome !== "pending_acceptance")
                    ? ` · ${CYCLE_END_LABELS[h.endedHow ?? h.outcome] ?? h.outcome} ${when(h.endedAt ?? h.outcomeAt)}`
                    : ""}
                </p>
                {h.endedReason ? <p className="mt-1 text-xs text-muted-foreground">Why it ended: {h.endedReason}</p> : null}
                {h.selectionBasis ? (
                  <p className="mt-1 text-xs text-muted-foreground">Reason: {h.selectionBasis}</p>
                ) : null}
              </li>
            ))}
          </ol>
        )}
      </section>
    </div>
  );
}
