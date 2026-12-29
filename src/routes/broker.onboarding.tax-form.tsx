import { createFileRoute, useNavigate } from "@tanstack/react-router";
import { useEffect, useState, type FormEvent } from "react";
import { CheckCircle2, FileText, Loader2 } from "lucide-react";
import { useServerFn } from "@tanstack/react-start";
import { toast } from "sonner";
import { useAuth } from "@/hooks/use-auth";
import { CredentialStepper } from "@/components/credentialing/CredentialStepper";
import { logAudit } from "@/lib/audit";
import { BrokerTaxFormFields, emptyTaxForm, taxFormPayload, taxFormProblem, taxFormTypeOf, type TaxFormValue } from "@/components/BrokerTaxFormFields";
import { getBrokerTaxFormStatus, submitBrokerTaxFormFn } from "@/lib/tax-forms.functions";
import {
  completeBrokerOnboarding,
  getBrokerProfile,
  saveTaxFormCopy,
  uploadTaxForm,
  type BrokerRow,
} from "@/lib/broker";

export const Route = createFileRoute("/broker/onboarding/tax-form")({
  head: () => ({
    meta: [
      { title: "Tax form — divieight Broker of Record" },
      {
        name: "description",
        content:
          "Step 4 of divieight broker credentialing: your brokerage's W-9 or W-8 tax form.",
      },
      { property: "og:title", content: "Tax form — divieight" },
      {
        property: "og:description",
        content: "Provide the tax form that applies to your brokerage.",
      },
      { property: "og:type", content: "website" },
      { name: "twitter:card", content: "summary" },
    ],
  }),
  component: BrokerTaxFormStep,
});

function BrokerTaxFormStep() {
  const { user } = useAuth();
  const navigate = useNavigate();
  const [broker, setBroker] = useState<BrokerRow | null>(null);
  const loadTax = useServerFn(getBrokerTaxFormStatus);
  const submitTax = useServerFn(submitBrokerTaxFormFn);
  const [tax, setTax] = useState<TaxFormValue>(emptyTaxForm());
  // Set when a valid tax form is already on file (the broker came back to this step): it is not asked for twice.
  const [taxOnFile, setTaxOnFile] = useState<{ formType: string | null; last4: string | null } | null>(null);
  const [file, setFile] = useState<File | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!user) return;
    let cancelled = false;
    getBrokerProfile(user.id).then((row) => {
      if (cancelled || !row) return;
      setBroker(row);
      setTax((t) => (t.legalName ? t : { ...t, legalName: row.brokerage_name ?? "" }));
    });
    loadTax()
      .then((s) => {
        if (!cancelled && s.allowed) setTaxOnFile({ formType: s.formType, last4: s.last4 });
      })
      .catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, [user, loadTax]);

  async function onSubmit(e: FormEvent) {
    e.preventDefault();
    if (!broker) return;
    setError(null);

    if (!taxOnFile) {
      const problem = taxFormProblem(tax, file);
      if (problem) {
        setError(problem);
        return;
      }
    }

    setSubmitting(true);
    if (!taxOnFile && file) {
      const uploaded = await uploadTaxForm(broker.auth_user_id, file);
      if (uploaded.error || !uploaded.path) {
        setSubmitting(false);
        setError(uploaded.error ?? "The file could not be uploaded.");
        return;
      }
      // The form itself: checked on the server, the tax ID sealed. This is what clears the brokerage for commission at closing, so nothing is asked again on the dashboard.
      try {
        const r = await submitTax({ data: taxFormPayload(tax) });
        setTax((t) => ({ ...t, tin: "" }));
        setTaxOnFile({ formType: r.formType, last4: r.last4 });
        // The signed copy is kept with the record. If only this fails, the form itself is already valid.
        await saveTaxFormCopy(broker.id, r.formType, uploaded.path);
      } catch (err) {
        setSubmitting(false);
        setError(err instanceof Error ? err.message : "The tax form could not be saved.");
        return;
      }
    }

    const done = await completeBrokerOnboarding(broker);
    setSubmitting(false);
    if (done.error) {
      setError(done.error);
      return;
    }

    await logAudit({
      actorId: broker.auth_user_id,
      actorType: "broker",
      actionType: "broker.onboarding_completed",
      entityType: "broker",
      entityId: broker.id,
      metadata: { linked_agent_id: broker.invited_by_agent_id },
    });

    toast.success("Broker onboarding complete.");
    navigate({ to: "/broker/dashboard" });
  }

  return (
    <div className="space-y-8">
      <CredentialStepper entityType="broker" current={4} />

      <header className="space-y-2">
        <h1 className="font-display text-3xl font-semibold text-foreground">
          Tax form
        </h1>
        <p className="text-sm text-muted-foreground">
          Commission is paid to the brokerage at closing by the title/escrow company from sale
          proceeds. divieight never pays brokers directly.
        </p>
      </header>

      <form onSubmit={onSubmit} className="space-y-6">
        <section className="rounded-xl border border-border bg-card p-6">
          <div className="mb-4 flex items-center gap-3">
            <FileText className="h-5 w-5 text-accent" />
            <h2 className="font-display text-lg font-semibold text-foreground">Tax form</h2>
          </div>
          {taxOnFile ? (
            <p className="flex items-start gap-2 text-sm text-foreground">
              <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0 text-primary" />
              <span>
                Your {taxOnFile.formType ?? "tax form"} is on file{taxOnFile.last4 ? ` (tax ID ending ${taxOnFile.last4})` : ""}. Nothing more is needed here.
              </span>
            </p>
          ) : (
            <>
              <p className="mb-4 text-sm text-muted-foreground">
                A valid tax form is needed before the title company can pay your brokerage's commission. You complete it once, here.
              </p>
              <BrokerTaxFormFields value={tax} onChange={setTax} file={file} onFile={setFile} />
            </>
          )}
        </section>

        {error ? (
          <p className="rounded-lg border border-destructive/40 bg-destructive/10 p-3 text-sm text-destructive">
            {error}
          </p>
        ) : null}

        <button
          type="submit"
          disabled={submitting || !broker}
          className="inline-flex items-center gap-2 rounded-lg bg-primary px-5 py-2.5 text-sm font-semibold text-primary-foreground disabled:opacity-60"
        >
          {submitting ? <Loader2 className="h-4 w-4 animate-spin" /> : null}
          Complete broker onboarding
        </button>
      </form>
    </div>
  );
}
