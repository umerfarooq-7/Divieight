import { useEffect, useRef, useState } from "react";
import { Link, useNavigate } from "@tanstack/react-router";
import { toast } from "sonner";
import { BuyerOnboardingStepper } from "@/components/BuyerOnboardingStepper";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { supabase } from "@/integrations/supabase/client";
import { loadAccountForPage } from "@/lib/buyer";
import { useAuth } from "@/hooks/use-auth";
import { logAudit } from "@/lib/audit";
import { budgetBucketLabel } from "@/lib/budget-buckets";
import { LIQUIDITY_MULTIPLIER, PLAID_SANDBOX, bankCheckComplete } from "@/lib/liquidity";
import type { SellerBank } from "@/components/HoldHarmlessForMember";
import { JourneyHandoverCard } from "@/components/JourneyHandoverCard";
import { block1ConsentText, PLAID_POLICY } from "@/constants/authorizationsCopy";
import { acceptAuthorizationFn, getAuthorizationState, recordPlaidLinkFn } from "@/lib/member-steps.functions";
import { BANK_CHECK_MESSAGES } from "@/lib/bank-check";
import { getMyBankCheck, recordFailedLinkFn, retryBankCheckFn, submitLiquidityDocumentsFn } from "@/lib/buyer-status.functions";

const MAX_BYTES = 10 * 1024 * 1024;

interface DocEntry {
  path: string;
  name: string;
  uploaded_at: string;
}

interface BuyerRow {
  id: string;
  target_budget: number | null;
  target_budget_bucket: string | null;
  plaid_consent_at: string | null;
  liquidity_verified: boolean;
  liquidity_status: string;
  liquidity_institution: string | null;
  liquidity_documents: unknown;
  enrollment_paid_at: string | null;
}


const [beforePolicy, afterPolicy] = block1ConsentText.split(PLAID_POLICY.label);

type AuthState = Awaited<ReturnType<typeof getAuthorizationState>>;

/** The bank check. A seller who keeps shares does the same check on their vetting page, on their own record and without the buyer's fee. */
export function LiquidityForMember({ actingMemberId, holdHarmlessSigned, onSwitch, seller }: { actingMemberId: string; holdHarmlessSigned: boolean; onSwitch: () => void; seller?: { bank: SellerBank; onDone: () => void } }) {
  const navigate = useNavigate();
  const [auth, setAuth] = useState<AuthState | null>(null);
  const { user, loading } = useAuth();
  const fileRef = useRef<HTMLInputElement>(null);

  const [buyer, setBuyer] = useState<BuyerRow | null>(null);
  const [ready, setReady] = useState(false);

  const [consent, setConsent] = useState(false);
  const [savingConsent, setSavingConsent] = useState(false);

  const [linkOpen, setLinkOpen] = useState(false);
  const [username, setUsername] = useState("");
  const [password, setPassword] = useState("");
  const [linking, setLinking] = useState(false);
  // Binary only: whether a link attempt has produced a result this session.
  // Balances are never held in state, stored, or rendered.
  const [linkResolved, setLinkResolved] = useState(false);
  const [linkFailed, setLinkFailed] = useState(false);
  const [showFallback, setShowFallback] = useState(false);

  /** Vetting is done, but the check is older than 30 days or didn't pass: this page renews it. */
  const [renew, setRenew] = useState<{ paused: boolean } | null>(null);
  const [retrying, setRetrying] = useState(false);

  const [docs, setDocs] = useState<DocEntry[]>([]);
  const [uploading, setUploading] = useState(false);

  // Only the first load: a step finished here refreshes the page around it.
  const sellerBank = useRef(seller?.bank ?? null);
  useEffect(() => {
    if (loading) return;
    if (!user) {
      navigate({ to: sellerBank.current ? "/login" : "/buyer/login", replace: true });
      return;
    }
    let cancelled = false;
    (async () => {
      const own = sellerBank.current;
      const b = own ? { ...own, target_budget: null, target_budget_bucket: null, plaid_consent_at: null, enrollment_paid_at: "not needed", coBuyer: false } : await loadAccountForPage(user.id);
      // Files already uploaded are listed for the account holder, who uploads them.
      const { data: uploaded } = own ? { data: { liquidity_documents: own.liquidity_documents } } : b && !b.coBuyer ? await supabase.from("buyer_accounts").select("liquidity_documents").eq("id", b.id).maybeSingle() : { data: null };
      if (cancelled) return;
      if (!b) {
        navigate({ to: "/buyer/onboarding/identity", replace: true });
        return;
      }
      // Gate: liquidity only unlocks after the enrollment payment cleared.
      // The second person gives their own consents here at any time; the bank check itself still waits for the account.
      if (!b.enrollment_paid_at && !b.coBuyer) {
        navigate({ to: "/buyer/onboarding/payment", replace: true });
        return;
      }
      setBuyer(b as unknown as BuyerRow);
      if (!own) {
        const check = await getMyBankCheck().catch(() => null);
        if (cancelled) return;
        if (check?.needed) setRenew({ paused: check.paused });
      }
      try {
        const a = await getAuthorizationState({ data: { actingMemberId } });
        if (cancelled) return;
        setAuth(a);
        setConsent(Boolean(a.block1.acceptedAt));
      } catch (e) {
        toast.error(e instanceof Error ? e.message : "Couldn't load your consents.");
      }
      setDocs(((uploaded?.liquidity_documents as unknown as DocEntry[]) ?? []).slice());
      if (b.liquidity_status === "manual_review_pending") setShowFallback(true);
      setReady(true);
    })();
    return () => {
      cancelled = true;
    };
  }, [user, loading, navigate, actingMemberId]);

  // Internal Liquidity Gate basis only — never rendered as a figure.
  const budget = buyer?.target_budget ?? 0;
  const budgetLabel = buyer ? budgetBucketLabel(buyer.target_budget_bucket, buyer.target_budget) : "";
  

  async function saveConsent(next: boolean) {
    if (!next || !buyer || auth?.block1.acceptedAt) return;
    setConsent(true);
    setSavingConsent(true);
    try {
      const r = await acceptAuthorizationFn({ data: { actingMemberId, block: "block1" } });
      setAuth((a) => (a ? { ...a, block1: { acceptedAt: r.acceptedAt, waitingOn: r.waitingOn } } : a));
      if (r.waitingOn.length) toast.message(`Recorded. Next: ${r.waitingOn.join(" and ")} gives their own consent.`);
    } catch (e) {
      setConsent(false);
      toast.error(e instanceof Error ? e.message : "Consent wasn't recorded.");
    } finally {
      setSavingConsent(false);
    }
  }

  // Every active member must consent (Block 1) before the account's Plaid link is allowed.
  const everyoneConsented = Boolean(auth && auth.block1.acceptedAt && auth.block1.waitingOn.length === 0);

  // TODO: replace this simulated Link handshake with the real Plaid Link SDK
  // (link_token created server-side, public_token exchanged for an access_token,
  // then /accounts/balance/get). Production Plaid client_id/secret must live in
  // backend secrets — never in the client bundle.
  async function runPlaidLink() {
    if (!buyer || !user) return;
    setLinking(true);
    await new Promise((r) => setTimeout(r, 1800));

    const ok =
      username.trim() === PLAID_SANDBOX.username && password.trim() === PLAID_SANDBOX.password;
    if (!ok) {
      setLinking(false);
      setLinkFailed(true);
      setLinkOpen(false);
      setShowFallback(true);
      await recordFailedLinkFn().catch(() => null);
      await logAudit({
        actorId: user.id,
        actionType: "buyer.liquidity_link_failed",
        entityType: "buyer_account",
        entityId: buyer.id,
        metadata: { institution: PLAID_SANDBOX.institution },
      });
      toast.error("We couldn't connect that account.");
      return;
    }

    // The server records the link and checks the account's combined assets across every link.
    let passed = false;
    let error: { message: string } | null = null;
    try {
      ({ passed } = await recordPlaidLinkFn({ data: { actingMemberId } }));
    } catch (e) {
      error = { message: e instanceof Error ? e.message : "The link wasn't recorded." };
    }

    setLinking(false);
    setLinkOpen(false);
    if (error) {
      toast.error(error.message);
      return;
    }
    setLinkResolved(true);
    setBuyer({
      ...buyer,
      liquidity_verified: passed,
      liquidity_status: passed ? "verified" : "insufficient",
      liquidity_institution: PLAID_SANDBOX.institution,
    });
    if (!passed) setShowFallback(true);
    if (renew) setRenew(passed ? null : { paused: true });
    seller?.onDone();
    toast[passed ? "success" : "error"](
      passed ? "Liquidity verified." : "Connected accounts don't meet the liquidity threshold.",
    );
  }

  async function retry() {
    setRetrying(true);
    try {
      const { outcome } = await retryBankCheckFn();
      if (outcome === "yes") {
        setRenew(null);
        toast.success("Your bank check is current. You can go on with your step.");
      } else {
        if (outcome === "no") setRenew({ paused: true });
        if (outcome !== "unavailable") setShowFallback(true);
        toast.error(BANK_CHECK_MESSAGES[outcome]);
      }
    } catch (e) {
      toast.error(e instanceof Error ? e.message : BANK_CHECK_MESSAGES.unavailable);
    } finally {
      setRetrying(false);
    }
  }

  async function handleFiles(files: FileList | null) {
    if (!files?.length || !user || !buyer) return;
    setUploading(true);
    const added: DocEntry[] = [];
    for (const file of Array.from(files)) {
      if (file.size > MAX_BYTES) {
        toast.error(`${file.name} is larger than 10MB.`);
        continue;
      }
      const path = `${user.id}/liquidity-${Date.now()}-${file.name.replace(/[^\w.-]/g, "_")}`;
      const { error } = await supabase.storage
        .from("verification-documents")
        .upload(path, file, { upsert: true, contentType: file.type });
      if (error) {
        toast.error(error.message);
        continue;
      }
      added.push({ path, name: file.name, uploaded_at: new Date().toISOString() });
    }

    if (added.length) {
      // NOTE: manual proof-of-funds requires Broker of Record review. The broker
      // review UI ships with the Month 3 Agent/Broker Module — for now the
      // submission simply parks the account in manual_review_pending.
      const saved = await submitLiquidityDocumentsFn({ data: { documents: added.map((d) => ({ path: d.path, name: d.name })) } }).catch((e: unknown) => {
        toast.error(e instanceof Error ? e.message : "Your documents weren't submitted.");
        return null;
      });
      if (saved) {
        setDocs(saved.documents);
        setBuyer({ ...buyer, liquidity_status: "manual_review_pending" });
        await logAudit({
          actorId: user.id,
          actionType: "buyer.liquidity_documents_submitted",
          entityType: "buyer_account",
          entityId: buyer.id,
          metadata: { files: added.map((d) => d.name) },
        });
        toast.success("Submitted for Broker of Record review.");
        seller?.onDone();
      }
    }
    setUploading(false);
    if (fileRef.current) fileRef.current.value = "";
  }

  if (loading || !ready || !buyer) {
    return (
      <div className="mx-auto max-w-4xl px-4 py-16 text-center text-sm text-muted-foreground sm:px-6 lg:px-8">
        Loading your liquidity status…
      </div>
    );
  }

  const verified = bankCheckComplete(buyer) && !renew;
  const manualPending = buyer.liquidity_status === "manual_review_pending";

  return (
    <div className={seller ? undefined : "mx-auto max-w-3xl px-4 py-10 sm:px-6 lg:px-8"}>
      {seller ? null : <BuyerOnboardingStepper current={7} />}

      <div className={seller ? "hidden" : "mt-10"}>
        <p className="text-xs font-semibold uppercase tracking-[0.18em] text-accent">
          Step 7 · Liquidity
        </p>
        <h1 className="mt-2 font-display text-3xl font-semibold tracking-tight text-foreground sm:text-4xl">
          Liquidity verification
        </h1>
        <p className="mt-3 text-base text-muted-foreground">
          Before your Golden Ticket is issued we confirm you hold at least{" "}
          {LIQUIDITY_MULTIPLIER}× your target budget
          {budgetLabel ? ` range (${budgetLabel})` : ""}. The check runs internally — we never
          display a calculated figure.
        </p>
      </div>

      {/* Two members go one at a time: when this member has finished everything, hand over to the other. */}
      {seller ? null : <JourneyHandoverCard actingMemberId={actingMemberId} refreshKey={auth?.block1.acceptedAt ?? ""} />}

      {auth && !auth.block2.acceptedAt && !seller ? (
        <p className="mt-6 rounded-xl border border-border bg-card p-5 text-sm text-foreground">
          Your entity formation authorization is still open.{" "}
          <Link to="/buyer/onboarding/entity-formation" className="font-medium text-primary underline">
            Open it
          </Link>
        </p>
      ) : null}

      {renew ? (
        <section className="mt-6 rounded-xl border border-accent/40 bg-accent/5 p-6">
          <h2 className="font-display text-lg font-semibold text-foreground">{renew.paused ? "Your last bank check didn't pass" : "Your bank check is older than 30 days"}</h2>
          <p className="mt-1 text-sm text-muted-foreground">
            You need a current check to reserve a share or authorize an offer. Check again, connect your bank again, or upload recent statements. Only you can see this.
          </p>
          <Button className="mt-4" onClick={() => void retry()} disabled={retrying}>
            {retrying ? "Checking…" : "Check again"}
          </Button>
        </section>
      ) : null}

      {/* Block 1 — Plaid consent, right above the bank connection */}
      <section className="mt-8 rounded-xl border border-border bg-card p-6 shadow-sm">
        <h2 className="font-display text-lg font-semibold text-foreground">
          Financial account linking consent
        </h2>
        <label className="mt-4 flex cursor-pointer items-start gap-3 rounded-lg border border-border bg-background p-4">
          <Checkbox
            checked={consent}
            onCheckedChange={(v) => saveConsent(v === true)}
            disabled={savingConsent || Boolean(auth?.block1.acceptedAt)}
            className="mt-0.5"
          />
          <span className="text-sm text-foreground">
            {beforePolicy}
            <a href={PLAID_POLICY.url} target="_blank" rel="noopener noreferrer" onClick={(e) => e.stopPropagation()} className="font-medium text-primary underline">
              {PLAID_POLICY.label}
            </a>
            {afterPolicy}
          </span>
        </label>
        {auth?.block1.acceptedAt ? (
          <p className="mt-2 text-xs text-muted-foreground">Your consent was recorded {new Date(auth.block1.acceptedAt).toLocaleString()}.</p>
        ) : null}
        {auth && auth.block1.waitingOn.length ? (
          <div className="mt-3 flex flex-wrap items-center gap-3 text-xs text-muted-foreground">
            <span>Each member gives their own consent. Waiting on: {auth.block1.waitingOn.join(" and ")}.</span>
            {auth.block1.acceptedAt ? (
              <Button size="sm" variant="outline" onClick={onSwitch}>
                Switch person
              </Button>
            ) : null}
          </div>
        ) : null}
      </section>

      {/* Plaid Link */}
      {!verified && !buyer.enrollment_paid_at ? (
        <p className="mt-6 rounded-xl border border-border bg-card p-6 text-sm text-muted-foreground shadow-sm">
          The bank check is done once for the account. It opens when the account holder has finished setting up the account.
        </p>
      ) : null}
      {!verified && buyer.enrollment_paid_at ? (
        <section className="mt-6 rounded-xl border border-border bg-card p-6 shadow-sm">
          <h2 className="font-display text-lg font-semibold text-foreground">
            Connect your bank
          </h2>
          <p className="mt-1 text-sm text-muted-foreground">
            Sandbox mode — use institution <strong>{PLAID_SANDBOX.institution}</strong> with{" "}
            <code className="rounded bg-muted px-1">{PLAID_SANDBOX.username}</code> /{" "}
            <code className="rounded bg-muted px-1">{PLAID_SANDBOX.password}</code>.
          </p>
          <div className="mt-5 flex flex-wrap gap-3">
            <Button onClick={() => setLinkOpen(true)} disabled={!everyoneConsented}>
              {verified ? "Link another account" : "Link account with Plaid"}
            </Button>
            <Button variant="outline" onClick={() => setShowFallback(true)}>
              Bank not found?
            </Button>
          </div>
          {linkFailed ? (
            <p className="mt-3 text-sm text-destructive">
              Link attempt failed. Use the manual upload below instead.
            </p>
          ) : null}
        </section>
      ) : null}

      {linkResolved || verified ? (
        <div
          className={
            verified
              ? "mt-6 rounded-xl border border-primary/40 bg-primary/5 p-5"
              : "mt-6 rounded-xl border border-destructive/40 bg-destructive/5 p-5"
          }
        >
          <p className="font-display text-base font-semibold text-foreground">
            {verified ? "Liquidity verified" : "Insufficient verified liquidity"}
          </p>
          <p className="mt-1 text-sm text-muted-foreground">
            {verified
              ? `${buyer.liquidity_verified ? `Verified via ${buyer.liquidity_institution ?? "your linked institution"}.` : "We reviewed and approved your documents."} We record only that the requirement was met — never an amount.`
              : `The accounts you linked at ${buyer.liquidity_institution ?? "your institution"} did not meet the requirement. No amount is recorded.`}
          </p>
        </div>
      ) : null}

      {/* Fallback — manual proof of funds */}
      {showFallback && !verified ? (
        <section className="mt-6 rounded-xl border border-border bg-card p-6 shadow-sm">
          <h2 className="font-display text-lg font-semibold text-foreground">
            Upload your last 3 months of bank statements or a Proof of Funds letter
          </h2>
          <p className="mt-1 text-sm text-muted-foreground">
            PDF, JPG, or PNG. Max 10MB per file. Stored privately. Manual submissions are
            reviewed by our Broker of Record{seller ? "." : " before your Golden Ticket is issued."}
          </p>
          <input
            ref={fileRef}
            type="file"
            multiple
            accept=".pdf,image/*"
            className="mt-4 block w-full text-sm text-muted-foreground file:mr-4 file:rounded-md file:border-0 file:bg-primary file:px-4 file:py-2 file:text-sm file:font-medium file:text-primary-foreground"
            onChange={(e) => handleFiles(e.target.files)}
            disabled={uploading}
          />
          {uploading ? <p className="mt-3 text-sm text-muted-foreground">Uploading…</p> : null}
          {docs.length > 0 ? (
            <ul className="mt-5 space-y-2">
              {docs.map((d) => (
                <li
                  key={d.path}
                  className="flex items-center justify-between gap-3 rounded-lg border border-border bg-background px-4 py-2 text-sm"
                >
                  <span className="truncate text-foreground">{d.name}</span>
                  <span className="shrink-0 text-xs text-muted-foreground">
                    {new Date(d.uploaded_at).toLocaleDateString()}
                  </span>
                </li>
              ))}
            </ul>
          ) : null}
        </section>
      ) : null}

      {/* Gate status */}
      <section className={seller && !manualPending ? "hidden" : "mt-6 rounded-xl border border-border bg-muted/30 p-5"}>
        {renew && !manualPending ? (
          <p className="text-sm text-muted-foreground">Your Golden Ticket and your Priority Rank stay as they are.</p>
        ) : verified ? (
          <>
            <p className="text-sm text-foreground">
              {holdHarmlessSigned ? "Your bank check is complete and your Hold Harmless is signed." : "Your bank check is complete. The last step is your Hold Harmless."}
            </p>
            <Button asChild className="mt-4">
              {holdHarmlessSigned ? <Link to="/buyer/golden-ticket">Continue to my Golden Ticket</Link> : <Link to="/buyer/onboarding/hold-harmless">Continue to the Hold Harmless</Link>}
            </Button>
          </>
        ) : manualPending ? (
          <>
            <p className="font-display text-base font-semibold text-foreground">
              We're reviewing your documents
            </p>
            <p className="mt-1 text-sm text-muted-foreground">
              Your documents are with our Broker of Record. {renew ? "We count your bank check from the day they are approved." : "The Hold Harmless, the last step, opens once they are approved."} You can sign back in any time to add more documents.
            </p>
            <Button asChild variant="outline" className="mt-4">
              <Link to={seller ? "/dashboard" : "/buyer/dashboard"}>Go to dashboard</Link>
            </Button>
          </>
        ) : (
          <p className="text-sm text-muted-foreground">
            The Hold Harmless, the last step before your Golden Ticket, opens once your bank check
            is complete.
          </p>
        )}
      </section>

      <Dialog open={linkOpen} onOpenChange={(o) => (linking ? null : setLinkOpen(o))}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>{PLAID_SANDBOX.institution}</DialogTitle>
            <DialogDescription>
              Plaid sandbox sign-in. Credentials are tokenized and never stored by divieight.
            </DialogDescription>
          </DialogHeader>
          <div className="space-y-3">
            <div className="space-y-2">
              <Label htmlFor="plaid-user">Username</Label>
              <Input
                id="plaid-user"
                value={username}
                onChange={(e) => setUsername(e.target.value)}
                placeholder={PLAID_SANDBOX.username}
                autoComplete="off"
              />
            </div>
            <div className="space-y-2">
              <Label htmlFor="plaid-pass">Password</Label>
              <Input
                id="plaid-pass"
                type="password"
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                placeholder={PLAID_SANDBOX.password}
                autoComplete="off"
              />
            </div>
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setLinkOpen(false)} disabled={linking}>
              Cancel
            </Button>
            <Button onClick={runPlaidLink} disabled={linking}>
              {linking ? "Connecting…" : "Connect"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}
