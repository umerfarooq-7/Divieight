import { cn } from "@/lib/utils";
import { US_STATES, toStateCode } from "@/lib/us-states";

/**
 * A state, chosen from a list. Looks like Field. The value is the two-letter code; a value saved before this was a dropdown
 * ("Florida") is shown as its state, and one that isn't a state at all stays visible so nothing is lost silently.
 */
export function StateSelect({
  label,
  value,
  onChange,
  error,
  name,
  id,
  required,
  className,
}: {
  label: string;
  value: string;
  onChange: (code: string) => void;
  error?: string;
  name?: string;
  id?: string;
  required?: boolean;
  className?: string;
}) {
  const selectId = id ?? name ?? "state";
  const code = toStateCode(value);
  const unknown = value.trim() && !code ? value.trim() : null;
  return (
    <div className="space-y-1.5">
      <label htmlFor={selectId} className="text-sm font-medium text-foreground">
        {label}
      </label>
      <select
        id={selectId}
        name={name}
        required={required}
        value={code ?? unknown ?? ""}
        onChange={(e) => onChange(e.target.value)}
        className={cn(
          "flex h-11 w-full rounded-md border border-input bg-background px-3 py-2 text-sm shadow-sm transition-colors focus:outline-none focus:ring-2 focus:ring-ring focus:ring-offset-2 focus:ring-offset-background",
          !code && !unknown && "text-muted-foreground",
          error && "border-destructive focus:ring-destructive",
          className,
        )}
      >
        <option value="">Select a state</option>
        {unknown ? <option value={unknown}>{unknown}</option> : null}
        {US_STATES.map((s) => (
          <option key={s.code} value={s.code}>
            {s.name} ({s.code})
          </option>
        ))}
      </select>
      {error ? <p className="text-xs text-destructive">{error}</p> : null}
    </div>
  );
}
