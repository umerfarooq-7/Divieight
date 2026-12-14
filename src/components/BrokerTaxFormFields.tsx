import { Download, Upload } from "lucide-react";
import { Field } from "@/components/Field";
import { TAX_FORM_LABELS, requiredFormType, tinProblem, type EntityKind, type TaxFormType } from "@/lib/tax-forms";

/**
 * The Broker of Record's tax form, in one place: which form applies (W-9, W-8BEN or W-8BEN-E), the blank IRS form to download, the details
 * divieight validates and keeps (the tax ID is sealed on the server), and the broker's own completed, signed form to upload. Used in the last
 * onboarding step and on the tax-form page, so a broker fills it in once.
 */
export interface TaxFormValue {
  us: boolean;
  kind: EntityKind;
  legalName: string;
  address: string;
  country: string;
  tinKind: "ssn" | "ein" | "itin";
  tin: string;
  noTin: boolean;
  signedName: string;
  certified: boolean;
}

export const emptyTaxForm = (legalName = ""): TaxFormValue => ({
  us: true,
  kind: "entity",
  legalName,
  address: "",
  country: "US",
  tinKind: "ein",
  tin: "",
  noTin: false,
  signedName: "",
  certified: false,
});

/** The blank forms, on the IRS's own site. */
export const IRS_BLANK_FORMS: Record<TaxFormType, string> = {
  "W-9": "https://www.irs.gov/pub/irs-pdf/fw9.pdf",
  "W-8BEN": "https://www.irs.gov/pub/irs-pdf/fw8ben.pdf",
  "W-8BEN-E": "https://www.irs.gov/pub/irs-pdf/fw8bene.pdf",
};

export const taxFormTypeOf = (v: TaxFormValue): TaxFormType => requiredFormType(v.us, v.kind);

/** What is still wrong before the form can be sent, or null. Never carries the tax ID. */
export function taxFormProblem(v: TaxFormValue, file: File | null): string | null {
  const form = taxFormTypeOf(v);
  if (!v.legalName.trim()) return "Enter the legal name as it is on your tax records.";
  if (!v.address.trim()) return "Enter the mailing address.";
  if (!v.us && !/^[A-Za-z]{2}$/.test(v.country.trim())) return "Enter the country as a two-letter code (for example GB).";
  if (v.us) {
    if (!v.tin.trim()) return "Enter the tax ID.";
    const p = tinProblem(v.tinKind, v.tin);
    if (p) return p;
  } else if (v.tin.trim()) {
    const p = tinProblem("foreign_tin", v.tin);
    if (p) return p;
  } else if (!v.noTin) {
    return "Enter your foreign tax ID, or say your country issues none.";
  }
  if (!v.signedName.trim()) return "Sign with your full name.";
  if (!v.certified) return "Tick the certification to continue.";
  if (!file) return `Upload your completed and signed ${form}.`;
  return null;
}

/** The shape the server function takes. */
export const taxFormPayload = (v: TaxFormValue) => ({
  isUsPerson: v.us,
  entityKind: v.kind,
  legalName: v.legalName,
  address: v.address,
  country: v.us ? "US" : v.country.trim().toUpperCase(),
  tinKind: v.us ? v.tinKind : v.tin.trim() ? ("foreign_tin" as const) : null,
  tin: v.tin || null,
  noForeignTin: !v.us && v.noTin,
  signedName: v.signedName,
  certified: v.certified,
});

const CHOICES: Array<{ form: TaxFormType; us: boolean; kind: EntityKind; note: string }> = [
  { form: "W-9", us: true, kind: "entity", note: "A US person or a US-registered brokerage." },
  { form: "W-8BEN", us: false, kind: "individual", note: "A non-US individual." },
  { form: "W-8BEN-E", us: false, kind: "entity", note: "A non-US entity." },
];

export function BrokerTaxFormFields({ value, onChange, file, onFile }: { value: TaxFormValue; onChange: (v: TaxFormValue) => void; file: File | null; onFile: (f: File | null) => void }) {
  const set = (patch: Partial<TaxFormValue>) => onChange({ ...value, ...patch });
  const form = taxFormTypeOf(value);
  const tinMsg = value.tin ? tinProblem(value.us ? value.tinKind : "foreign_tin", value.tin) : null;
  return (
    <div className="space-y-5">
      <fieldset className="space-y-3">
        <legend className="text-sm font-medium text-foreground">1. Which form applies to the brokerage?</legend>
        {CHOICES.map((c) => (
          <label key={c.form} className="flex cursor-pointer items-start gap-3 rounded-lg border border-border p-4 text-sm">
            <input
              type="radio"
              name="taxFormChoice"
              className="mt-1 h-4 w-4 accent-[var(--color-accent)]"
              checked={form === c.form}
              onChange={() => set({ us: c.us, kind: c.kind, country: c.us ? "US" : value.us ? "" : value.country, tin: c.us === value.us ? value.tin : "", noTin: false })}
            />
            <span>
              <span className="block font-medium text-foreground">{c.form}</span>
              <span className="block text-muted-foreground">{c.note}</span>
            </span>
          </label>
        ))}
      </fieldset>

      <div className="rounded-lg border border-border bg-muted/40 p-4 text-sm">
        <p className="font-medium text-foreground">2. Download the blank {form}</p>
        <p className="mt-1 text-muted-foreground">Fill it in and sign it, then enter the same details below and upload it at the end.</p>
        <a
          href={IRS_BLANK_FORMS[form]}
          target="_blank"
          rel="noopener noreferrer"
          className="mt-3 inline-flex items-center gap-2 rounded-md border border-border bg-card px-3 py-2 text-sm font-medium text-foreground hover:bg-muted"
        >
          <Download className="h-4 w-4 text-accent" />
          Download blank {form} (irs.gov)
        </a>
      </div>

      <p className="text-sm font-medium text-foreground">3. Enter the details from your {TAX_FORM_LABELS[form]}</p>
      <Field label="Legal name (as on your tax records)" name="legalName" value={value.legalName} onChange={(e) => set({ legalName: e.target.value })} required />
      <Field label="Mailing address" name="taxAddress" value={value.address} onChange={(e) => set({ address: e.target.value })} required />
      {!value.us ? <Field label="Country (two letters, for example GB)" name="country" value={value.country} maxLength={2} onChange={(e) => set({ country: e.target.value.toUpperCase() })} required /> : null}
      {value.us ? (
        <div className="space-y-2">
          <label className="block text-sm font-medium text-foreground">
            Tax ID type
            <select className="mt-1 w-full rounded-lg border border-border bg-background px-3 py-2 text-sm" value={value.tinKind} onChange={(e) => set({ tinKind: e.target.value as TaxFormValue["tinKind"] })}>
              <option value="ein">EIN</option>
              <option value="ssn">SSN</option>
              <option value="itin">ITIN</option>
            </select>
          </label>
          <Field label="Tax ID" name="tin" inputMode="numeric" autoComplete="off" value={value.tin} onChange={(e) => set({ tin: e.target.value })} error={tinMsg ?? undefined} required />
        </div>
      ) : (
        <div className="space-y-2">
          <Field label="Foreign tax ID" name="tin" autoComplete="off" value={value.tin} onChange={(e) => set({ tin: e.target.value })} error={tinMsg ?? undefined} disabled={value.noTin} />
          <label className="text-sm text-foreground">
            <input type="checkbox" checked={value.noTin} onChange={(e) => set({ noTin: e.target.checked, tin: e.target.checked ? "" : value.tin })} /> My country issues no tax ID
          </label>
          <p className="text-xs text-muted-foreground">A W-8 is valid until the end of the third calendar year after you sign it. You will be asked for a new one then.</p>
        </div>
      )}
      <p className="text-xs text-muted-foreground">Your tax ID is encrypted when you save it. divieight keeps only the last four characters in the clear.</p>
      <Field label="Signature: type your full name" name="signedName" autoComplete="off" value={value.signedName} onChange={(e) => set({ signedName: e.target.value })} required />
      <label className="flex items-start gap-2 text-sm text-foreground">
        <input type="checkbox" className="mt-1" checked={value.certified} onChange={(e) => set({ certified: e.target.checked })} />
        <span>I certify, under penalties of perjury, that the information above is correct.</span>
      </label>

      <div>
        <p className="text-sm font-medium text-foreground">4. Upload your completed and signed {form}</p>
        <label className="mt-2 flex cursor-pointer items-center gap-3 rounded-lg border border-dashed border-border p-4 text-sm text-muted-foreground">
          <Upload className="h-4 w-4 text-accent" />
          <span className="[overflow-wrap:anywhere]">{file ? file.name : `Choose your ${form} (PDF or image)`}</span>
          <input type="file" accept=".pdf,.png,.jpg,.jpeg,.webp" className="sr-only" onChange={(e) => onFile(e.target.files?.[0] ?? null)} />
        </label>
      </div>
    </div>
  );
}
