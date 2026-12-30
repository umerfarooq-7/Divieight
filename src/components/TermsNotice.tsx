import { useQuery } from "@tanstack/react-query";
import { getPublicTerms } from "@/lib/tc.functions";

/** The Terms link on the registration screens. It opens in a new tab so a half-filled form is not lost. */
export function TermsNotice() {
  const { data } = useQuery({ queryKey: ["terms-in-force"], queryFn: () => getPublicTerms({ data: { version: null } }), retry: false, staleTime: 300_000 });
  const inForce = data?.shown;
  return (
    <p className="text-center text-sm text-muted-foreground">
      By creating an account you agree to the{" "}
      <a href="/terms" target="_blank" rel="noopener noreferrer" className="font-medium text-primary underline underline-offset-2">
        Terms and Conditions
      </a>
      {inForce ? ` (version ${inForce.version}, effective ${inForce.effective_date})` : ""}. You can read them without signing in.
    </p>
  );
}
