import { useCallback, useEffect, useRef, useState } from "react";
import { createFileRoute, Link, useNavigate } from "@tanstack/react-router";
import { toast } from "sonner";
import { HoldHarmlessForMember } from "@/components/HoldHarmlessForMember";
import { LiquidityForMember } from "@/components/LiquidityForMember";
import { LivenessForMember } from "@/components/LivenessForMember";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { useAuth } from "@/hooks/use-auth";
import { supabase } from "@/integrations/supabase/client";
import { OWNER_TERMS, type VettingStepKey } from "@/lib/seller-owner-terms";
import { acceptOwnerTermsFn, getSellerVetting, submitVettingIdentityFn } from "@/lib/seller-vetting.functions";
import { cn } from "@/lib/utils";

export const Route = createFileRoute("/onboarding/vetting")({
  head: () => ({
    meta: [{ title: "Your vetting — divieight" }, { name: "description", content: "A seller who keeps shares completes the same vetting as every buyer." }],
  }),
  component: SellerVettingPage,
});

type State = Awaited<ReturnType<typeof getSellerVetting>>;
const message = (e: unknown, fallback: string) => (e instanceof Error ? e.message : fallback);

/** A seller who keeps shares: the buyers' own steps, on the seller's vetting record. */
function SellerVettingPage() {
  const navigate = useNavigate();
  const { user, loading } = useAuth();
  const [state, setState] = useState<State | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [picked, setPicked] = useState<VettingStepKey | null>(null);

  const load = useCallback(async () => {
    try {
      setState(await getSellerVetting());
    } catch (e) {
      setError(message(e, "Your vetting could not be loaded."));
    }
  }, []);
  const onDone = useCallback(() => {
    setPicked(null);
    void load();
  }, [load]);

  useEffect(() => {
    if (loading) return;
    if (!user) navigate({ to: "/login", replace: true });
    else void load();
  }, [user, loading, navigate, load]);

  const step = picked ?? state?.steps.find((s) => !s.done)?.key ?? null;

  return (
    <div className="mx-auto max-w-3xl px-4 py-10 sm:px-6 lg:px-8">
      <Link to="/dashboard" className="text-sm text-muted-foreground hover:text-foreground">
        ← Back to dashboard
      </Link>
      <h1 className="mt-6 font-display text-3xl font-semibold tracking-tight text-foreground sm:text-4xl">Your vetting</h1>
      <p className="mt-3 text-base text-muted-foreground">
        You are keeping shares, so you will be an owner. You complete the same vetting as every buyer. Your listing is published after it is complete.
      </p>

      {error ? (
        <p role="alert" className="mt-8 rounded-xl border border-border bg-card p-6 text-sm text-foreground">{error}</p>
      ) : !state ? (
        <p className="mt-8 text-sm text-muted-foreground">Loading…</p>
      ) : !state.required ? (
        <p className="mt-8 rounded-xl border border-border bg-card p-6 text-sm text-foreground">You are selling every share, so you have no vetting to do.</p>
      ) : (
        <>
          {state.message ? <p role="status" className="mt-6 rounded-xl border border-border bg-muted/40 p-5 text-sm text-foreground">{state.message}</p> : null}
          <ol className="mt-6 divide-y divide-border rounded-xl border border-border bg-card">
            {state.steps.map((s) => (
              <li key={s.key} className={cn("flex items-center justify-between gap-3 px-5 py-3 text-sm", s.key === step && "bg-muted/40")}>
                <span className="text-foreground">{s.label}</span>
                {s.done ? (
                  <span className="text-muted-foreground">Done</span>
                ) : s.key === step ? (
                  <span className="font-medium text-foreground">Open below</span>
                ) : (
                  <button type="button" onClick={() => setPicked(s.key)} className="font-medium text-primary underline">
                    Open
                  </button>
                )}
              </li>
            ))}
          </ol>
          {step ? (
            <section className="mt-8">
              <Step key={step} step={step} state={state} onDone={onDone} />
            </section>
          ) : (
            <p role="status" className="mt-8 rounded-xl border border-primary/40 bg-primary/5 p-5 text-sm text-foreground">Your vetting is complete.</p>
          )}
        </>
      )}
    </div>
  );
}

function Step({ step, state, onDone }: { step: VettingStepKey; state: State; onDone: () => void }) {
  // The components below load again when this object changes, so it stays the same between renders.
  const seller = useRef({ onDone }).current;
  if (step === "identity") return <IdentityStep state={state} onDone={onDone} />;
  if (step === "owner_terms") return <OwnerTermsStep onDone={onDone} />;
  if (step === "eligibility" || step === "w9")
    return (
      <Card title={step === "w9" ? "W-9" : "Eligibility declaration"}>
        <p className="mt-2 text-sm text-muted-foreground">
          {step === "w9" ? "The company that owns the home needs your tax ID, as a person." : "Answer six questions and sign. If you have already signed, the result follows after your ID and selfie."}
        </p>
        <Button asChild className="mt-4">
          <Link to={step === "w9" ? "/onboarding/w9" : "/onboarding/eligibility"}>Open</Link>
        </Button>
      </Card>
    );
  if (!state.member || !state.bank) return <Card title="Your ID comes first"><p className="mt-2 text-sm text-muted-foreground">Finish the ID step, then this one opens.</p></Card>;
  if (step === "selfie") return <LivenessForMember actingMemberId={state.member.id} memberName={state.member.fullName} isPrimary onSwitch={onDone} seller={seller} />;
  if (step === "hold_harmless") return <HoldHarmlessForMember member={{ ...state.member, checklist: [] }} seller={{ bank: state.bank, onDone }} />;
  if (!state.priced)
    return (
      <Card title="Bank check">
        <p className="mt-2 text-sm text-muted-foreground">Add your listing with its price first. The bank check uses it.</p>
        <Button asChild className="mt-4">
          <Link to="/dashboard">Go to my listings</Link>
        </Button>
      </Card>
    );
  return <LiquidityForMember actingMemberId={state.member.id} holdHarmlessSigned={false} onSwitch={onDone} seller={{ bank: state.bank, onDone }} />;
}

function Card({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <div className="rounded-xl border border-border bg-card p-6">
      <h2 className="font-display text-lg font-semibold text-foreground">{title}</h2>
      {children}
    </div>
  );
}

function IdentityStep({ state, onDone }: { state: State; onDone: () => void }) {
  const { user } = useAuth();
  const { identity } = state;
  const [number, setNumber] = useState("");
  const [file, setFile] = useState<File | null>(null);
  const [busy, setBusy] = useState(false);
  const ready = identity.fullName.trim() && identity.address.trim() && identity.dateOfBirth;

  async function save() {
    if (!user) return;
    setBusy(true);
    try {
      let path: string | null = null;
      if (file) {
        if (file.size > 10 * 1024 * 1024) throw new Error("The photo must be 10MB or smaller.");
        path = `${user.id}/license-${Date.now()}.${file.name.split(".").pop()?.toLowerCase() || "jpg"}`;
        const { error } = await supabase.storage.from("identity-documents").upload(path, file, { upsert: false, contentType: file.type });
        if (error) throw new Error(error.message);
      }
      await submitVettingIdentityFn({ data: { idDocumentNumber: number, idDocumentPath: path } });
      toast.success("Your ID is saved.");
      onDone();
    } catch (e) {
      toast.error(message(e, "Your ID could not be saved."));
    } finally {
      setBusy(false);
    }
  }

  return (
    <Card title="Your ID">
      {!ready ? (
        <>
          <p className="mt-2 text-sm text-muted-foreground">Add your name, address and date of birth first.</p>
          <Button asChild className="mt-4">
            <Link to="/onboarding/identity">Go to the identity step</Link>
          </Button>
        </>
      ) : (
        <div className="mt-4 space-y-4 text-sm">
          <dl className="grid gap-3 sm:grid-cols-2">
            <div><dt className="text-muted-foreground">Full legal name</dt><dd className="text-foreground">{identity.fullName}</dd></div>
            <div><dt className="text-muted-foreground">Date of birth</dt><dd className="text-foreground">{identity.dateOfBirth}</dd></div>
            <div className="sm:col-span-2"><dt className="text-muted-foreground">Address</dt><dd className="break-words text-foreground">{identity.address}</dd></div>
          </dl>
          <p className="text-muted-foreground">
            These must match your ID. After this step they can't be changed here.{" "}
            <Link to="/onboarding/identity" className="font-medium text-primary underline">Correct them first</Link>
          </p>
          <div className="space-y-1.5">
            <Label htmlFor="id-number">Number on your ID</Label>
            <Input id="id-number" value={number} onChange={(e) => setNumber(e.target.value)} autoComplete="off" />
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="id-photo">Photo of your ID</Label>
            <input id="id-photo" type="file" accept="image/*" onChange={(e) => setFile(e.target.files?.[0] ?? null)} className="block w-full text-sm text-muted-foreground" />
            {identity.hasPhoto ? <p className="text-xs text-muted-foreground">You already uploaded one. Choose a file only to replace it.</p> : null}
          </div>
          <Button onClick={save} disabled={busy || !number.trim() || (!file && !identity.hasPhoto)}>{busy ? "Checking…" : "Save and continue"}</Button>
        </div>
      )}
    </Card>
  );
}

function OwnerTermsStep({ onDone }: { onDone: () => void }) {
  const [checked, setChecked] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);

  async function accept() {
    setBusy(true);
    try {
      await acceptOwnerTermsFn({ data: { topics: checked } });
      toast.success("Recorded.");
      onDone();
    } catch (e) {
      toast.error(message(e, "This could not be saved."));
    } finally {
      setBusy(false);
    }
  }

  return (
    <Card title="Owner terms">
      <p className="mt-2 text-sm text-muted-foreground">These apply to the shares you keep. Read each one and tick it.</p>
      <div className="mt-4 space-y-3">
        {OWNER_TERMS.map((t) => (
          <label key={t.topic} className="flex cursor-pointer items-start gap-3 rounded-lg border border-border bg-background p-4 text-sm">
            <Checkbox checked={checked.includes(t.topic)} onCheckedChange={(v) => setChecked((c) => (v === true ? [...c, t.topic] : c.filter((x) => x !== t.topic)))} className="mt-0.5" />
            <span>
              <span className="font-medium text-foreground">{t.title}</span>
              <span className="mt-1 block text-muted-foreground">{t.text}</span>
            </span>
          </label>
        ))}
      </div>
      <Button className="mt-5" onClick={accept} disabled={busy || checked.length < OWNER_TERMS.length}>{busy ? "Saving…" : "I accept all four"}</Button>
    </Card>
  );
}
