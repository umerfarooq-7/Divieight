import { useCallback, useEffect, useState } from "react";
import { createFileRoute, Link, useNavigate } from "@tanstack/react-router";
import { toast } from "sonner";
import { useAuth } from "@/hooks/use-auth";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { DocumentReader } from "@/components/DocumentReader";
import { OnboardingStepper } from "@/components/OnboardingStepper";
import { SignedListingAgreement } from "@/components/SignedListingAgreement";
import { AGENT_AGREEMENT_NOTE, ENCUMBRANCE_LABELS } from "@/lib/listing-agreement";
import { getListingAgreement, requestElectionChangeFn, saveListingDisclosures, signListingAgreementFn } from "@/lib/listing-agreement.functions";
import { getListingAgentTagState } from "@/lib/listing-approval.functions";
import { checkSellerW9ForProperty } from "@/lib/seller-w9.functions";

export const Route = createFileRoute("/onboarding/agreement")({
  // Optional ?property=<id> scopes the agreement to one existing listing.
  validateSearch: (search: Record<string, unknown>) => ({
    property: typeof search.property === "string" ? search.property : undefined,
  }),
  head: () => ({
    meta: [{ title: "Listing Agreement — divieight" }, { name: "description", content: "Read and sign the divieight Listing Agreement." }],
  }),
  component: AgreementScreen,
});

type State = Awaited<ReturnType<typeof getListingAgreement>>;
const message = (e: unknown, fallback: string) => (e instanceof Error ? e.message : fallback);

function AgreementScreen() {
  const navigate = useNavigate();
  const { user, loading } = useAuth();
  const { property: propertyParam } = Route.useSearch();
  const [state, setState] = useState<State | null>(null);
  const [error, setError] = useState<string | null>(null);
  // Set when this is a hybrid-exit home and the seller's W-9 is not on file yet: signing waits for it.
  const [w9Block, setW9Block] = useState<string | null>(null);
  const [result, setResult] = useState<string | null>(null);

  const load = useCallback(async () => {
    const s = await getListingAgreement({ data: { propertyId: propertyParam, day: new Date().toLocaleDateString("en-CA") } });
    setState(s);
    return s;
  }, [propertyParam]);

  useEffect(() => {
    if (loading) return;
    if (!user) {
      navigate({ to: "/login" });
      return;
    }
    (async () => {
      try {
        const s = await load();
        if (s.signed || s.property.live) return;
        // The server checks both again when the agreement is signed and when the listing is sent.
        const [w9, tag] = await Promise.all([
          checkSellerW9ForProperty({ data: { propertyId: s.property.id } }).catch(() => null),
          getListingAgentTagState({ data: { propertyId: s.property.id } }).catch(() => null),
        ]);
        setW9Block(w9 && !w9.ok ? w9.message : null);
        // A Listing Agent must be tagged or invited before the agreement step.
        if (tag && !tag.agentName && !tag.invitedEmail) navigate({ to: "/onboarding/listing-agent", search: { property: s.property.id } });
      } catch (e) {
        setError(message(e, "The agreement could not be loaded."));
      }
    })();
  }, [user, loading, load, navigate]);

  return (
    <div className="mx-auto max-w-4xl px-4 py-10 sm:px-6 lg:px-8">
      <OnboardingStepper current={7} />
      <div className="mt-10 text-center">
        <p className="text-xs font-semibold uppercase tracking-[0.18em] text-accent">Step 7 · Listing Agreement</p>
        <h1 className="mt-2 font-display text-3xl font-semibold tracking-tight text-foreground sm:text-4xl">Listing Agreement</h1>
        {state ? <p className="mt-3 text-base text-muted-foreground">{state.property.line}</p> : null}
        <p className="mt-2 text-sm text-muted-foreground">{AGENT_AGREEMENT_NOTE}</p>
      </div>

      {error ? (
        <p role="alert" className="mt-10 rounded-xl border border-border bg-card p-8 text-center text-sm text-foreground">{error}</p>
      ) : !state ? (
        <p className="mt-10 rounded-xl border border-border bg-card p-8 text-center text-sm text-muted-foreground">Loading…</p>
      ) : (
        <>
          {result ? (
            <div role="status" className="mt-8 rounded-xl border border-accent/40 bg-accent/10 p-6 text-center text-sm text-foreground">
              <p>{result}</p>
              <Link to="/dashboard" className="mt-2 inline-block font-medium text-primary underline">Go to your dashboard</Link>
            </div>
          ) : null}
          {state.signed ? (
            <div className="mt-8 space-y-6">
              <SignedListingAgreement signed={state.signed} changes={state.changes} />
              <ElectionForm state={state} onSaved={load} />
            </div>
          ) : state.property.live ? (
            <p className="mt-8 rounded-xl border border-border bg-card p-8 text-center text-sm text-muted-foreground">This listing is live. There is nothing to sign.</p>
          ) : (
            <SignForm
              state={state}
              w9Block={w9Block}
              reload={load}
              onSigned={async (text) => {
                setResult(text);
                await load().catch(() => undefined);
                window.scrollTo({ top: 0 });
              }}
            />
          )}
        </>
      )}
    </div>
  );
}

function Check({ checked, onChange, children }: { checked: boolean; onChange: (v: boolean) => void; children: React.ReactNode }) {
  return (
    <label className="flex cursor-pointer items-start gap-3 text-sm text-foreground">
      <input type="checkbox" checked={checked} onChange={(e) => onChange(e.target.checked)} className="mt-0.5 h-4 w-4 rounded border-input text-primary focus:ring-ring" />
      <span>{children}</span>
    </label>
  );
}

function SignForm({ state, w9Block, reload, onSigned }: { state: State; w9Block: string | null; reload: () => Promise<State>; onSigned: (message: string) => Promise<void> }) {
  const [readToEnd, setReadToEnd] = useState(false);
  const [owner, setOwner] = useState(false);
  const [authority, setAuthority] = useState(false);
  const [disclosed, setDisclosed] = useState(false);
  const [name, setName] = useState("");
  const [busy, setBusy] = useState(false);
  const { disclosures: d } = state;
  const ready = readToEnd && owner && disclosed && (d.coOwners.length === 0 || authority) && name.trim().length > 1 && !w9Block;

  async function sign() {
    setBusy(true);
    try {
      const res = await signListingAgreementFn({ data: { propertyId: state.property.id, day: state.day, hash: state.hash, typedName: name, confirmsOwner: owner, confirmsAuthority: authority, confirmsDisclosures: disclosed } });
      if (res.submitted) toast.success(res.message);
      await onSigned(res.message);
    } catch (e) {
      toast.error(message(e, "The agreement could not be signed. Please try again."));
    } finally {
      setBusy(false);
    }
  }

  return (
    <>
      <DisclosuresCard
        state={state}
        onSaved={async () => {
          // The owners' names are part of the text, so the changed text is read and confirmed again.
          await reload();
          setReadToEnd(false);
          setOwner(false);
          setAuthority(false);
          setDisclosed(false);
        }}
      />

      <p className="mt-8 text-sm text-muted-foreground">
        You can read this agreement on its own first, search it and download a draft on the{" "}
        <a href={`/onboarding/agreement-review?property=${state.property.id}`} className="font-medium text-primary underline">
          Pre-Signing Review
        </a>{" "}
        screen. This is the signing screen: below is the exact text you are signing. Read it to the end to sign.
      </p>
      <div className="mt-4">
        <DocumentReader
          key={state.hash}
          title="Listing Agreement"
          version={state.version}
          effectiveDate={state.effective}
          text={state.text}
          hash={state.hash}
          hashLabel="Document hash (the hash stored with your signature)"
          crossRefs={{ terms: true, pra: false }}
          onReachedEnd={(v) => v && setReadToEnd(true)}
          heightClass="h-[440px]"
        />
      </div>

      {w9Block ? (
        <div role="alert" className="mt-6 rounded-lg border border-destructive/40 bg-destructive/5 p-4 text-sm text-foreground">
          <p>{w9Block}</p>
          {/fee/i.test(w9Block) ? (
            <Link to="/onboarding/fee" search={{ property: state.property.id }} className="mt-2 inline-block font-medium text-primary underline">
              Pay the fee
            </Link>
          ) : (
            <Link to="/onboarding/w9" className="mt-2 inline-block font-medium text-primary underline">
              Complete your W-9
            </Link>
          )}
        </div>
      ) : null}

      <section className="mt-8 space-y-4 rounded-xl border border-border bg-card p-6">
        <h2 className="font-display text-lg font-semibold text-foreground">Sign</h2>
        <Check checked={owner} onChange={setOwner}>I am the owner of record of this property, or I am authorized to act for the owner. I have named every other owner.</Check>
        {d.coOwners.length > 0 ? (
          <Check checked={authority} onChange={setAuthority}>I have documented authority to act for {d.coOwners.join(", ")}.</Check>
        ) : null}
        <Check checked={disclosed} onChange={setDisclosed}>I have listed every lien, encumbrance, easement and covenant I know of.</Check>
        <div>
          <label htmlFor="signature" className="text-sm font-medium text-foreground">Full legal name</label>
          <Input id="signature" autoComplete="off" value={name} onChange={(e) => setName(e.target.value)} className="mt-1.5 font-serif italic" />
          <p className="mt-1 text-xs text-muted-foreground">Type {state.sellerName || "your full legal name"}, exactly as it is on your account.</p>
        </div>
        <Button onClick={sign} disabled={!ready || busy}>{busy ? "Signing…" : "Sign the Listing Agreement"}</Button>
        <p className="text-xs text-muted-foreground">Typing your name and pressing the button is your electronic signature. {readToEnd ? "" : "Read the agreement to the end first."}</p>
      </section>
    </>
  );
}

function DisclosuresCard({ state, onSaved }: { state: State; onSaved: () => Promise<unknown> }) {
  const d = state.disclosures;
  const [editing, setEditing] = useState(false);
  const [owners, setOwners] = useState("");
  const [types, setTypes] = useState<string[]>([]);
  const [details, setDetails] = useState("");
  const [busy, setBusy] = useState(false);

  async function save() {
    setBusy(true);
    try {
      await saveListingDisclosures({ data: { propertyId: state.property.id, coOwners: owners.split("\n"), types, details } });
      await onSaved();
      setEditing(false);
    } catch (e) {
      toast.error(message(e, "This could not be saved."));
    } finally {
      setBusy(false);
    }
  }

  return (
    <section className="mt-8 rounded-xl border border-border bg-card p-6">
      <div className="flex items-start justify-between gap-3">
        <h2 className="font-display text-lg font-semibold text-foreground">What you are listing</h2>
        {!editing ? (
          <Button size="sm" variant="outline" onClick={() => { setOwners(d.coOwners.join("\n")); setTypes(d.types); setDetails(d.details); setEditing(true); }}>
            Edit
          </Button>
        ) : null}
      </div>
      {editing ? (
        <div className="mt-4 space-y-4 text-sm">
          <div>
            <label htmlFor="co-owners" className="font-medium text-foreground">Other owners (one full legal name per line)</label>
            <Textarea id="co-owners" rows={3} value={owners} onChange={(e) => setOwners(e.target.value)} className="mt-1.5" />
          </div>
          <fieldset className="space-y-2">
            <legend className="font-medium text-foreground">Liens, easements and covenants you know of</legend>
            {Object.entries(ENCUMBRANCE_LABELS).map(([key, label]) => (
              <Check key={key} checked={types.includes(key)} onChange={(v) => setTypes((t) => (v ? [...t, key] : t.filter((x) => x !== key)))}>{label}</Check>
            ))}
          </fieldset>
          {types.length > 0 ? <Textarea aria-label="Details" rows={3} value={details} onChange={(e) => setDetails(e.target.value)} placeholder="Describe them." /> : null}
          <div className="flex gap-2">
            <Button size="sm" onClick={save} disabled={busy}>{busy ? "Saving…" : "Save"}</Button>
            <Button size="sm" variant="outline" onClick={() => setEditing(false)} disabled={busy}>Cancel</Button>
          </div>
        </div>
      ) : (
        <dl className="mt-4 grid gap-3 text-sm sm:grid-cols-2">
          <Item label="Your choice">{state.property.election}</Item>
          <Item label="Other owners">{d.coOwners.join(", ") || "None"}</Item>
          <Item label="Liens, easements and covenants">{d.types.length ? `${d.types.map((t) => ENCUMBRANCE_LABELS[t] ?? t).join(", ")}: ${d.details}` : "None that you know of"}</Item>
          <Item label="Documents you uploaded">{state.documents.join(", ") || "None (optional)"}</Item>
        </dl>
      )}
    </section>
  );
}

function Item({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div>
      <dt className="text-xs uppercase tracking-wide text-muted-foreground">{label}</dt>
      <dd className="break-words text-foreground">{children}</dd>
    </div>
  );
}

/** Section 6.4: the exit type and the kept shares can change until the first reservation, when the Listing Agent confirms. */
function ElectionForm({ state, onSaved }: { state: State; onSaved: () => Promise<unknown> }) {
  const [choice, setChoice] = useState("");
  const [busy, setBusy] = useState(false);
  const { property: p } = state;
  const options = [
    { value: "0", label: "Full Exit: sell all 8 shares" },
    { value: "1", label: "Hybrid Exit: keep 1 share" },
    { value: "2", label: "Hybrid Exit: keep 2 shares" },
  ].filter((o) => o.value !== String(p.exitType === "hybrid_exit" ? p.retainedShares : 0));

  async function send() {
    setBusy(true);
    try {
      await requestElectionChangeFn({ data: { propertyId: p.id, exitType: choice === "0" ? "full_exit" : "hybrid_exit", retainedShares: Number(choice) } });
      toast.success("Sent to your Listing Agent. Nothing changes until they confirm it.");
      setChoice("");
      await onSaved();
    } catch (e) {
      toast.error(message(e, "The request could not be sent."));
    } finally {
      setBusy(false);
    }
  }

  return (
    <section className="rounded-xl border border-border bg-card p-6 text-sm">
      <h2 className="font-display text-lg font-semibold text-foreground">Exit type and the shares you keep</h2>
      <p className="mt-1 text-foreground">Now: {p.election}</p>
      {state.termsFrozen ? (
        <p className="mt-2 text-muted-foreground">A buyer has reserved a share, so this can no longer be changed.</p>
      ) : !state.agentAccepted ? (
        <p className="mt-2 text-muted-foreground">You can ask for a change once your Listing Agent has accepted the engagement. They confirm it.</p>
      ) : (
        <>
          {(p.exitType === "hybrid_exit" ? p.retainedShares : 0) < 2 ? (
            <p className="mt-2 text-muted-foreground">
              A second share costs one Platform Enrollment Fee.{" "}
              <Link to="/onboarding/fee" search={{ property: p.id }} className="font-medium text-primary underline">
                Pay it here
              </Link>{" "}
              before you ask for two shares.
            </p>
          ) : null}
          <p className="mt-2 text-muted-foreground">You can change this until the first share is reserved. Your Listing Agent confirms the change. Your signed agreement stays as it is, and the change is shown next to it.</p>
          <div className="mt-4 flex flex-wrap gap-2">
            <select aria-label="New choice" value={choice} onChange={(e) => setChoice(e.target.value)} className="h-10 rounded-md border border-input bg-background px-3 text-sm">
              <option value="">Choose a change</option>
              {options.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
            </select>
            <Button onClick={send} disabled={!choice || busy}>{busy ? "Sending…" : "Ask for this change"}</Button>
          </div>
        </>
      )}
    </section>
  );
}
