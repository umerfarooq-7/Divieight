import { createFileRoute, Link } from "@tanstack/react-router";
import { useQuery } from "@tanstack/react-query";
import { useServerFn } from "@tanstack/react-start";
import { Boxes } from "lucide-react";
import { listOversoldHomes, listPods } from "@/lib/hla.functions";
import { FINAL_CHOICE_TEXT, HLA_STATUS_LABELS } from "@/lib/hla";
import { when, StatusToneClass } from "@/lib/admin";

export const Route = createFileRoute("/admin/pods/")({
  component: AdminPods,
});

function AdminPods() {
  const load = useServerFn(listPods);
  const { data: pods = [], isLoading } = useQuery({
    queryKey: ["admin-pods"],
    queryFn: () => load({}),
  });
  const loadOversold = useServerFn(listOversoldHomes);
  const { data: oversold = [] } = useQuery({ queryKey: ["admin-oversold-homes"], queryFn: () => loadOversold({}) });

  return (
    <div>
      <header className="mb-6">
        <h1 className="font-display text-2xl font-semibold text-foreground">
          Pods &amp; Heavy Lifting Agents
        </h1>
        <p className="mt-1 text-sm text-muted-foreground">
          A home appears here as soon as a buyer with a Resident Agent reserves a share. You can
          choose the Heavy Lifting Agent then, and change the choice until all eight shares are
          reserved. After that it is final.
        </p>
      </header>

      {oversold.length > 0 ? (
        <div role="alert" className="mb-6 rounded-xl border border-destructive/40 bg-destructive/5 p-5 text-sm">
          <p className="font-medium text-foreground">These homes have more than eight shares taken</p>
          <p className="mt-1 text-muted-foreground">Nothing was changed. No new share can be reserved in them.</p>
          <ul className="mt-3 list-disc pl-5 text-foreground">
            {oversold.map((h) => (
              <li key={h.propertyId}>
                {h.label}: {h.taken} of 8 shares
              </li>
            ))}
          </ul>
        </div>
      ) : null}

      {isLoading ? (
        <p className="text-sm text-muted-foreground">Loading pods…</p>
      ) : pods.length === 0 ? (
        <div className="rounded-xl border border-dashed border-border p-10 text-center text-sm text-muted-foreground">
          No home has a reservation yet.
        </div>
      ) : (
        <div className="space-y-4">
          {pods.map((p) => (
            <section
              key={p.podId}
              className="rounded-xl border border-border bg-card p-5 shadow-sm"
            >
              <div className="flex flex-wrap items-start justify-between gap-3">
                <div className="min-w-0">
                  <p className="flex items-center gap-2 text-xs font-semibold uppercase tracking-[0.16em] text-accent">
                    <Boxes className="h-4 w-4" /> Pod
                  </p>
                  <h2 className="font-display text-lg font-semibold text-foreground">
                    {p.address}
                  </h2>
                  <p className="text-sm text-muted-foreground">
                    {p.city}, {p.state} {p.zip}
                  </p>
                </div>
                <div className="text-right text-xs text-muted-foreground">
                  <span
                    className={`inline-block rounded-full px-2.5 py-1 text-[11px] font-medium ${StatusToneClass(
                      p.hlaStatus === "accepted" ? "active" : "pending",
                    )}`}
                  >
                    {HLA_STATUS_LABELS[p.hlaStatus]}
                  </span>
                  <p className="mt-2 font-medium text-foreground">{p.sharesFilled} of 8 shares reserved</p>
                  <p>
                    {p.eligibleCount} agent{p.eligibleCount === 1 ? "" : "s"} to choose from
                  </p>
                  {p.heavyLifterName ? <p>Heavy Lifter: {p.heavyLifterName}</p> : null}
                  {p.acceptanceDeadlineAt ? (
                    <p>Responds by {when(p.acceptanceDeadlineAt)}</p>
                  ) : null}
                  {p.cycle > 0 ? <p>Selection cycle #{p.cycle}</p> : null}
                </div>
              </div>

              {p.agentProblem ? (
                <p role="alert" className="mt-4 rounded-lg border border-destructive/40 bg-destructive/5 p-3 text-sm text-foreground">
                  The chosen agent can't act: {p.agentProblem}. Choose another agent.
                </p>
              ) : null}

              {p.hlaStatus === "accepted" ? (
                <div className="mt-4 flex flex-wrap items-center gap-3">
                  <p className="text-sm text-muted-foreground">
                    Heavy Lifting Agent accepted {when(p.acceptedAt ?? p.selectedAt)}.
                    {p.final ? ` ${FINAL_CHOICE_TEXT}.` : ""}
                  </p>
                  <Link
                    to="/admin/pods/$id/briefcase"
                    params={{ id: p.podId }}
                    className="inline-flex items-center rounded-md border border-border px-4 py-2 text-sm font-medium text-foreground transition-colors hover:bg-secondary"
                  >
                    Open Master Briefcase
                  </Link>
                  <Link
                    to="/admin/pods/$id/select-heavy-lifter"
                    params={{ id: p.podId }}
                    className="inline-flex items-center rounded-md border border-border px-4 py-2 text-sm font-medium text-foreground transition-colors hover:bg-secondary"
                  >
                    {p.final ? "Selection history" : "Change agent"}
                  </Link>
                </div>
              ) : (
                <Link
                  to="/admin/pods/$id/select-heavy-lifter"
                  params={{ id: p.podId }}
                  className="mt-4 inline-flex items-center rounded-md bg-accent px-4 py-2 text-sm font-medium text-accent-foreground transition-opacity hover:opacity-90"
                >
                  {p.hlaStatus === "awaiting_selection"
                    ? "Choose the Heavy Lifting Agent"
                    : "Review or change"}
                </Link>
              )}
            </section>
          ))}
        </div>
      )}
    </div>
  );
}
