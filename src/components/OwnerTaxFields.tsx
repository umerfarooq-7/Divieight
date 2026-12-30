import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { ENTITY_BUYERS_ENABLED, PEOPLE_ONLY_TEXT, TAX_CLASSIFICATIONS, TIN_KIND_NAMES, TIN_PLACEHOLDERS, ownerTinKinds, type TinKind } from "@/lib/w9";

/** The tax classification of an owner's W-9 (a buyer, or a seller who keeps shares): fixed to Individual while companies can't own shares. */
export function OwnerClassificationField({ value, onChange }: { value: string; onChange: (v: string) => void }) {
  if (!ENTITY_BUYERS_ENABLED)
    return (
      <div className="space-y-1.5">
        <p className="text-sm font-medium text-foreground">Federal tax classification</p>
        <p className="text-sm text-foreground">Individual</p>
        <p className="text-xs text-muted-foreground">{PEOPLE_ONLY_TEXT}</p>
      </div>
    );
  return (
    <div className="space-y-1.5">
      <Label htmlFor="w9-class">Federal tax classification</Label>
      <select id="w9-class" value={value} onChange={(e) => onChange(e.target.value)} className="h-10 w-full rounded-md border border-border bg-background px-3 text-sm">
        {TAX_CLASSIFICATIONS.map((c) => (
          <option key={c.value} value={c.value}>
            {c.label}
          </option>
        ))}
      </select>
    </div>
  );
}

export function OwnerTinField({ kind, onKind, tin, onTin }: { kind: TinKind; onKind: (k: TinKind) => void; tin: string; onTin: (v: string) => void }) {
  return (
    <fieldset className="space-y-1.5">
      <legend className="text-sm font-medium text-foreground">Taxpayer Identification Number</legend>
      <div className="flex flex-wrap gap-4 text-sm">
        {ownerTinKinds().map((k) => (
          <label key={k} className="flex items-center gap-2">
            <input type="radio" name="tin-kind" checked={kind === k} onChange={() => onKind(k)} />
            {TIN_KIND_NAMES[k]}
          </label>
        ))}
      </div>
      <Input aria-label="TIN" value={tin} onChange={(e) => onTin(e.target.value)} inputMode="numeric" autoComplete="off" placeholder={TIN_PLACEHOLDERS[kind]} />
    </fieldset>
  );
}
