/** The account's own fields that a page may show to either person on it. */
export interface AccountForPage {
  id: string;
  email: string;
  phone: string | null;
  onboarding_status: string;
  intent: string | null;
  primary_target_market: string | null;
  target_budget: number | null;
  target_budget_bucket: string | null;
  target_zip_codes: Array<{ zip?: string; area?: string }> | null;
  non_negotiable_amenities: string[] | null;
  priority_rank: number | null;
  enrollment_paid_at: string | null;
  golden_ticket_issued: boolean;
  golden_ticket_issued_at: string | null;
  plaid_consent_at: string | null;
  liquidity_verified: boolean | null;
  liquidity_status: string | null;
  liquidity_institution: string | null;
  /** The signed-in person is the second one on the account, not its holder. */
  coBuyer: boolean;
}

export const ACCOUNT_PAGE_COLUMNS =
  "id, email, phone, onboarding_status, intent, primary_target_market, target_budget, target_budget_bucket, target_zip_codes, non_negotiable_amenities, enrollment_paid_at, golden_ticket_issued, golden_ticket_issued_at, plaid_consent_at, liquidity_verified, liquidity_status, liquidity_institution";
