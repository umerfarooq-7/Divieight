/** The 30-day bank check (PRA section 2.1; Terms, Block 1): what the buyer is told. Nobody else is told anything. */
export const BANK_CHECK_DAYS = 30;
export type BankCheckReason = "vetting" | "interest" | "join" | "authorization" | "closing_funds" | "manual_review" | "retry";
/** "unavailable" is not a no: nothing is saved, and it is tried again. */
export type BankCheckOutcome = "yes" | "no" | "reconnect" | "unavailable";

export const BANK_CHECK_PAGE = "/buyer/onboarding/liquidity";
export const BANK_CHECK_MESSAGES: Record<Exclude<BankCheckOutcome, "yes">, string> = {
  no: "Your bank check didn't pass this time, so this step is paused. You can try again, or upload recent statements. Only you can see this.",
  reconnect: "We need a new bank check for this step. Connect your bank again, or upload recent statements. Only you can see this.",
  unavailable: "We couldn't check right now. Please try again in a few minutes.",
};

/** A check counts for 30 days, the 30th included. */
export const isCurrent = (checkedAt: string | null | undefined, now = new Date()): boolean => !!checkedAt && now.getTime() - new Date(checkedAt).getTime() <= BANK_CHECK_DAYS * 86_400_000;
