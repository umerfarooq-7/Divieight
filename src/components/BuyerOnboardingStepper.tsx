import { Link } from "@tanstack/react-router";
import { cn } from "@/lib/utils";
import { useSecondLogin } from "@/hooks/use-second-login";

const STEPS = ["Identity", "Lifestyle", "Payment", "Vetting", "W-9", "Entity", "Liquidity", "Hold Harmless"] as const;
/** The second person on an account signs the agreement on the same page, and never pays. */
const SECOND_PERSON_STEPS = ["Identity", "Lifestyle", "Agreement", "Vetting", "W-9", "Entity", "Liquidity", "Hold Harmless"] as const;

/** 1 is Identity, the first step; each page passes its own number. */
export type BuyerOnboardingStep = 1 | 2 | 3 | 4 | 5 | 6 | 7 | 8;

export function BuyerOnboardingStepper({ current }: { current: BuyerOnboardingStep }) {
  const { second, lifestyleDone } = useSecondLogin();
  const steps = second ? SECOND_PERSON_STEPS : STEPS;
  return (
    <>
    <ol className="mx-auto flex w-full max-w-3xl items-center gap-1.5 sm:gap-2">
      {steps.map((label, i) => {
        const step = (i + 1) as BuyerOnboardingStep;
        const isActive = step === current;
        const isDone = second && step === 2 ? lifestyleDone : step < current;
        return (
          <li key={label} title={label} className="flex flex-1 items-center gap-1.5 sm:gap-2">
            <div className="flex min-w-0 items-center gap-2">
              <span
                className={cn(
                  "flex h-7 w-7 shrink-0 items-center justify-center rounded-full border text-[11px] font-semibold transition-colors sm:h-8 sm:w-8 sm:text-xs",
                  isActive && "border-accent bg-accent text-accent-foreground",
                  isDone && "border-primary bg-primary text-primary-foreground",
                  !isActive && !isDone && "border-border bg-background text-muted-foreground",
                )}
              >
                {i + 1}
              </span>
              <span
                className={cn(
                  // Eight names do not fit side by side: the current step shows its name, the others keep theirs for screen readers.
                  isActive ? "hidden truncate text-xs font-medium uppercase tracking-wider text-foreground sm:inline" : "sr-only",
                )}
              >
                {label}
              </span>
            </div>
            {i < steps.length - 1 ? (
              <span className={cn("h-px flex-1", isDone ? "bg-primary" : "bg-border")} />
            ) : null}
          </li>
        );
      })}
    </ol>
    <p className="mx-auto mt-2 w-full max-w-3xl text-right text-xs">
      <Link to="/buyer/eligibility-standard" className="font-medium text-muted-foreground hover:text-foreground hover:underline">
        Participant Eligibility Standard
      </Link>
    </p>
    </>
  );
}
