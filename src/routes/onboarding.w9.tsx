import { useEffect, useState } from "react";
import { createFileRoute, Link, useNavigate } from "@tanstack/react-router";
import { useServerFn } from "@tanstack/react-start";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { useAuth } from "@/hooks/use-auth";
import { getSellerW9, submitSellerW9Fn } from "@/lib/seller-w9.functions";
import { TAX_CLASSIFICATIONS, maskedTin, type TinKind } from "@/lib/w9";
import type { SellerW9View } from "@/lib/seller-w9.server";

export const Route = createFileRoute("/onboarding/w9")({
  head: () => ({
    meta: [
      { title: "W-9 — divieight" },
      { name: "description", content: "A seller who keeps shares completes a W-9, the same as each buyer." },
    ],
  }),
  component: SellerW9Screen,
});

/** The W-9 for a seller who keeps shares (hybrid exit). The same form each buyer completes; a full-exit seller is not asked for one. */
function SellerW9Screen() {
  const navigate = useNavigate();
  const { user, loading } = useAuth();
  const load = useServerFn(getSellerW9);
  const submit = useServerFn(submitSellerW9Fn);

  const [state, setState] = useState<{ required: boolean; w9: SellerW9View | null; sellerName: string; address: string } | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [legalName, setLegalName] = useState("");
  const [classification, setClassification] = useState("individual");
  const [address, setAddress] = useState("");
  const [tinKind, setTinKind] = useState<TinKind>("ssn");
  const [tin, setTin] = useState("");
  const [signedName, setSignedName] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (loading) return;
    if (!user) {
      navigate({ to: "/login", replace: true });
      return;
    }
    void load()
      .then((s) => {
        setState(s);
        setLegalName(s.sellerName);
        setAddress(s.address);
      })
      .catch((e: Error) => setLoadError(e.message));
  }, [user, loading, navigate, load]);

  const goOn = () => navigate({ to: "/onboarding/property" });

  async function onSubmit() {
    setError(null);
    setBusy(true);
    try {
      const r = await submit({ data: { legalName, taxClassification: classification, address, tinKind, tin, signedName } });
      // The full TIN is cleared from the page as soon as it is saved; only the last four come back.
      setTin("");
      setState((s) => (s ? { ...s, w9: r.w9 } : s));
      toast.success("W-9 saved.");
      goOn();
    } catch (e) {
      setError(e instanceof Error ? e.message : "The W-9 couldn't be saved.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="mx-auto max-w-2xl px-4 py-10 sm:px-6">
      <Link to="/dashboard" className="text-sm text-muted-foreground hover:text-foreground">
        ← Back to dashboard
      </Link>
      <p className="mt-8 text-xs font-semibold uppercase tracking-[0.18em] text-accent">W-9</p>
      <h1 className="mt-2 font-display text-3xl font-semibold tracking-tight text-foreground">Request for Taxpayer Identification Number</h1>
      <p className="mt-3 text-sm text-muted-foreground">
        Because you are keeping shares in this home, you will be a member of its LLC alongside the buyers, and the LLC's accountant needs your tax ID to
        prepare your yearly tax form. Your TIN is encrypted; after you enter it, only its last four digits are ever shown.
      </p>

      {loadError ? (
        <p role="alert" className="mt-8 rounded-lg border border-destructive/40 bg-destructive/5 p-3 text-sm text-foreground">
          {loadError}
        </p>
      ) : !state ? (
        <p className="mt-8 text-sm text-muted-foreground">Loading…</p>
      ) : state.w9 ? (
        <section className="mt-8 rounded-xl border border-border bg-card p-6">
          <p className="font-medium text-foreground">W-9 on file for {state.w9.legal_name}</p>
          <dl className="mt-3 grid gap-1 text-sm text-muted-foreground">
            <div>Tax classification: {TAX_CLASSIFICATIONS.find((c) => c.value === state.w9!.tax_classification)?.label}</div>
            <div>
              {state.w9.tin_kind === "ein" ? "EIN" : "SSN"}: {maskedTin(state.w9.tin_last4, state.w9.tin_kind)}
            </div>
            <div>
              Signed “{state.w9.signed_name}” on {new Date(state.w9.signed_at).toLocaleString()}
            </div>
          </dl>
          <div className="mt-5 flex flex-wrap gap-3">
            <Button onClick={goOn}>Continue</Button>
            <Button asChild variant="outline">
              <Link to="/dashboard">Back to dashboard</Link>
            </Button>
          </div>
        </section>
      ) : !state.required ? (
        <section className="mt-8 rounded-xl border border-border bg-card p-6">
          <p className="text-sm text-muted-foreground">You are selling every share of your home, so no W-9 is needed from you here.</p>
          <div className="mt-5">
            <Button onClick={goOn}>Continue</Button>
          </div>
        </section>
      ) : !state.sellerName.trim() ? (
        <section className="mt-8 rounded-xl border border-border bg-card p-6">
          <p className="text-sm text-muted-foreground">Complete the identity step first: the W-9 is signed with the legal name on your account.</p>
          <div className="mt-5">
            <Button asChild>
              <Link to="/onboarding/identity">Go to the identity step</Link>
            </Button>
          </div>
        </section>
      ) : (
        <section className="mt-8 space-y-4 rounded-xl border border-border bg-card p-6">
          <div className="space-y-1.5">
            <Label htmlFor="w9-name">Name (as shown on your income tax return)</Label>
            <Input id="w9-name" value={legalName} onChange={(e) => setLegalName(e.target.value)} />
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="w9-class">Federal tax classification</Label>
            <select id="w9-class" value={classification} onChange={(e) => setClassification(e.target.value)} className="h-10 w-full rounded-md border border-border bg-background px-3 text-sm">
              {TAX_CLASSIFICATIONS.map((c) => (
                <option key={c.value} value={c.value}>
                  {c.label}
                </option>
              ))}
            </select>
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="w9-address">Address</Label>
            <Input id="w9-address" value={address} onChange={(e) => setAddress(e.target.value)} placeholder="Street, city, state, ZIP" />
          </div>
          <fieldset className="space-y-1.5">
            <legend className="text-sm font-medium text-foreground">Taxpayer Identification Number</legend>
            <div className="flex gap-4 text-sm">
              {(["ssn", "ein"] as const).map((k) => (
                <label key={k} className="flex items-center gap-2">
                  <input type="radio" name="tin-kind" checked={tinKind === k} onChange={() => setTinKind(k)} />
                  {k === "ssn" ? "Social Security number" : "Employer Identification Number"}
                </label>
              ))}
            </div>
            <Input aria-label="TIN" value={tin} onChange={(e) => setTin(e.target.value)} inputMode="numeric" autoComplete="off" placeholder={tinKind === "ssn" ? "123-45-6789" : "12-3456789"} />
          </fieldset>
          <p className="rounded-lg border border-border bg-muted/40 p-3 text-xs text-muted-foreground">
            Under penalties of perjury, I certify that the number shown on this form is my correct taxpayer identification number, and that I am a U.S. citizen or other U.S. person.
          </p>
          <div className="space-y-1.5">
            <Label htmlFor="w9-sign">Type your full legal name as your signature</Label>
            <Input id="w9-sign" value={signedName} onChange={(e) => setSignedName(e.target.value)} autoComplete="off" placeholder={state.sellerName} />
          </div>
          {error ? (
            <p role="alert" className="rounded-lg border border-destructive/40 bg-destructive/5 p-3 text-sm text-foreground">
              {error}
            </p>
          ) : null}
          <Button onClick={() => void onSubmit()} disabled={busy || !tin || !signedName.trim() || !legalName.trim() || !address.trim()}>
            {busy ? "Saving…" : "Sign and save W-9"}
          </Button>
        </section>
      )}
    </div>
  );
}
