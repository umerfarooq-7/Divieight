import { createFileRoute, useNavigate } from "@tanstack/react-router";
import { useEffect, useState, type FormEvent } from "react";
import { useMutation, useQuery } from "@tanstack/react-query";
import { useServerFn } from "@tanstack/react-start";
import { toast } from "sonner";
import { BrokerTaxFormFields, emptyTaxForm, taxFormPayload, taxFormProblem, taxFormTypeOf, type TaxFormValue } from "@/components/BrokerTaxFormFields";
import { useAuth } from "@/hooks/use-auth";
import { getBrokerProfile, saveTaxFormCopy, uploadTaxForm, type BrokerRow } from "@/lib/broker";
import { getBrokerTaxFormStatus, submitBrokerTaxFormFn } from "@/lib/tax-forms.functions";

export const Route = createFileRoute("/broker/tax-form")({
  head: () => ({
    meta: [
      { title: "Tax form — divieight Broker of Record" },
      { name: "description", content: "Submit your W-9 or W-8 so the title company can pay your brokerage's commission at closing." },
      { property: "og:title", content: "Tax form — divieight" },
      { property: "og:type", content: "website" },
      { name: "twitter:card", content: "summary" },
    ],
  }),
  component: BrokerTaxFormPage,
});

const STATE_TEXT: Record<string, string> = {
  valid: "Valid. The title company can pay your brokerage's commission at closing.",
  missing: "Tax form missing. A valid tax form is needed before the title company can pay your brokerage's commission.",
  expired: "Your tax form has expired. A valid tax form is needed before the title company can pay your brokerage's commission.",
  rejected: "Your tax form was rejected. Submit a corrected one.",
};

function BrokerTaxFormPage() {
  const navigate = useNavigate();
  const load = useServerFn(getBrokerTaxFormStatus);
  const submit = useServerFn(submitBrokerTaxFormFn);
  const q = useQuery({ queryKey: ["broker-tax-form"], queryFn: () => load(), retry: false });
  const { user } = useAuth();
  const [broker, setBroker] = useState<BrokerRow | null>(null);
  const [tax, setTax] = useState<TaxFormValue>(emptyTaxForm());
  const [file, setFile] = useState<File | null>(null);
  useEffect(() => {
    if (!user) return;
    void getBrokerProfile(user.id).then((row) => {
      if (!row) return;
      setBroker(row);
      setTax((t) => (t.legalName ? t : { ...t, legalName: row.brokerage_name ?? "" }));
    });
  }, [user]);
  const formType = taxFormTypeOf(tax);
  const m = useMutation({
    mutationFn: async () => {
      const problem = taxFormProblem(tax, file);
      if (problem) throw new Error(problem);
      if (!broker || !file) throw new Error("Your Broker of Record account is still loading. Try again in a moment.");
      const uploaded = await uploadTaxForm(broker.auth_user_id, file);
      if (uploaded.error || !uploaded.path) throw new Error(uploaded.error ?? "The file could not be uploaded.");
      const r = await submit({ data: taxFormPayload(tax) });
      // The signed copy is kept with the record. If only this fails, the form itself is already valid.
      await saveTaxFormCopy(broker.id, r.formType, uploaded.path);
      return r;
    },
    onSuccess: (r) => {
      // The number is cleared at once: only a sealed copy and the last four are kept.
      setTax((t) => ({ ...t, tin: "" }));
      toast.success(`${r.formType} saved${r.expiry ? ` (valid until ${r.expiry})` : ""}.`);
      void q.refetch();
      // Done here: on to the dashboard, where the Broker of Record sees what is left.
      navigate({ to: "/broker/dashboard" });
    },
    onError: (e: Error) => toast.error(e.message),
  });
  const onSubmit = (e: FormEvent) => {
    e.preventDefault();
    m.mutate();
  };
  return (
    <div className="mx-auto max-w-2xl space-y-6 px-4 py-8 text-foreground">
      <header className="space-y-2">
        <h1 className="font-display text-3xl font-semibold">Tax form</h1>
        <p className="text-sm text-muted-foreground">
          A valid tax form is needed before the title or escrow company can pay a brokerage's commission at closing: a W-9 for a US person or entity, a W-8BEN for a non-US individual, a W-8BEN-E for a non-US entity. Your tax ID is encrypted when you save it. divieight keeps only the last four characters in the clear.
        </p>
      </header>
      {q.data ? (
        <section className={`rounded-xl border p-4 text-sm ${q.data.allowed ? "border-border bg-card" : "border-destructive/40 bg-destructive/10"}`}>
          <p className="font-medium">{STATE_TEXT[q.data.state]}</p>
          {q.data.formType ? (
            <p className="mt-1 text-muted-foreground">
              {q.data.formType}
              {q.data.legalName ? ` · ${q.data.legalName}` : ""}
              {q.data.last4 ? ` · ID ending ${q.data.last4}` : ""}
              {q.data.expiry ? ` · expires ${q.data.expiry}` : ""}
            </p>
          ) : null}
        </section>
      ) : null}
      <form onSubmit={onSubmit} className="space-y-5 rounded-xl border border-border bg-card p-6" autoComplete="off">
        <BrokerTaxFormFields value={tax} onChange={setTax} file={file} onFile={setFile} />
        <button type="submit" disabled={m.isPending || !broker} className="inline-flex h-11 w-full items-center justify-center rounded-md bg-primary text-sm font-semibold text-primary-foreground disabled:opacity-60">
          {m.isPending ? "Saving…" : `Submit my ${formType}`}
        </button>
      </form>
    </div>
  );
}
