/** Account Members: the two-member limit, status labels and each member's checklist. */

export const MAX_ACTIVE_MEMBERS = 2;
/** The acting-member choice clears after this long without activity. */
export const ACTING_MEMBER_IDLE_MS = 15 * 60 * 1000;

export type MemberEligibility = "eligible" | "held" | "not_eligible" | "pending";

export const ELIGIBILITY_LABELS: Record<MemberEligibility, string> = {
  eligible: "Eligible",
  held: "Held",
  not_eligible: "Not eligible",
  pending: "Pending",
};

/**
 * A member's eligibility from their vetting and, when given, their latest liveness result
 * (null = no attempt yet). A failed liveness makes that member — and only that member — not eligible.
 */
export function eligibilityOf(vettingStatus: string | null | undefined, livenessStatus?: string | null): MemberEligibility {
  if (livenessStatus !== undefined) {
    if (livenessStatus === "failed" || vettingStatus === "failed") return "not_eligible";
    const vetting = eligibilityOf(vettingStatus);
    if (livenessStatus === "inconclusive" || vetting === "held") return "held";
    return vetting === "eligible" && livenessStatus === "passed" ? "eligible" : "pending";
  }
  if (vettingStatus === "cleared") return "eligible";
  if (vettingStatus === "failed" || vettingStatus === "not_eligible") return "not_eligible";
  if (vettingStatus === "held") return "held";
  if (vettingStatus === "flagged_needs_review" || vettingStatus === "verification_pending" || vettingStatus === "held_for_review") return "held";
  return "pending";
}

export const normalizeEmail = (email: string) => email.trim().toLowerCase();

export const isValidEmail = (email: string) => /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email.trim());

/** Identity is in when the member's name, date of birth and address are on file. */
export const identityComplete = (m: { full_name: string | null; date_of_birth: string | null; address: string | null }) =>
  Boolean(m.full_name?.trim() && m.date_of_birth && m.address?.trim());

/** Same person: the same identity document number (spacing, dashes and case aside). */
export function samePerson(
  a: { full_name: string | null; date_of_birth: string | null; id_document_number: string | null },
  b: { full_name: string | null; date_of_birth: string | null; id_document_number: string | null },
): boolean {
  const norm = (v: string | null) => (v ?? "").replace(/[\s-]+/g, "").toUpperCase();
  // One identity document belongs to one person: the same ID number twice is the same person, whatever else was typed.
  return Boolean(norm(a.id_document_number)) && norm(a.id_document_number) === norm(b.id_document_number);
}

export const SAME_EMAIL_MESSAGE = "Each member needs their own email address.";
export const SAME_PERSON_MESSAGE = "These details match the other member on this account. Each member must be a different person.";
export const LOCKED_MESSAGE = "Account members can't be changed after the Golden Ticket is issued. Contact divieight support.";
export const LIMIT_MESSAGE = "A Buyer Account can have at most two members.";
export const POD_MESSAGE = "This person already belongs to another Buyer Account in the same pod.";

export interface ChecklistItem {
  key: string;
  label: string;
  done: boolean;
}

/**
 * The second person has a login of their own, or has been invited to create one. They do their own steps and sign for themselves; the account holder never acts
 * for them. The one exception is a member of an older account where two people share one login: until they accept their invitation, the shared login keeps working.
 */
export const signsInSeparately = (m: { role?: string | null; auth_user_id?: string | null; invite_token_hash?: string | null; shared_login_until_joined?: boolean | null }): boolean =>
  m.role === "member" && Boolean(m.auth_user_id || (m.invite_token_hash && !m.shared_login_until_joined));

export interface AccountMemberView {
  id: string;
  role: "primary" | "member";
  /** They have joined with a login of their own. */
  hasLogin?: boolean;
  /** An invitation to create their own login is open. */
  invited?: boolean;
  fullName: string;
  email: string | null;
  phone: string | null;
  eligibility: MemberEligibility;
  checklist: ChecklistItem[];
}

/**
 * One member at a time. With two members on one login, the account holder completes the steps up to the bank check first, then the second member does
 * the same from the top. The bank check is done once for the account, and only then does each of them sign the Hold Harmless, the account holder first.
 */
const BEFORE_BANK_CHECK = ["identity", "liveness", "standard", "pra", "declaration", "w9", "block2", "block1"] as const;
export const JOURNEY_KEYS = [...BEFORE_BANK_CHECK, "bank_check", "hold_harmless"] as const;

const allDone = (m: Pick<AccountMemberView, "checklist">, keys: readonly string[]): boolean => keys.every((k) => m.checklist.some((c) => c.key === k && c.done));

export const journeyDone = (m: Pick<AccountMemberView, "checklist">): boolean => allDone(m, JOURNEY_KEYS);

/** Everyone has done the steps before the bank check: what is left is the bank check and the Hold Harmless signatures. */
export const lastStepsOpen = (members: Array<Pick<AccountMemberView, "checklist">>): boolean => members.every((m) => allDone(m, BEFORE_BANK_CHECK));

/** The route that holds a checklist item, so a member can be sent to their first step that is still open. */
const JOURNEY_PATHS: Record<(typeof JOURNEY_KEYS)[number], "/buyer/onboarding/identity" | "/buyer/onboarding/liveness" | "/buyer/onboarding/eligibility" | "/buyer/onboarding/payment" | "/buyer/onboarding/vetting" | "/buyer/onboarding/w9" | "/buyer/onboarding/entity-formation" | "/buyer/onboarding/liquidity" | "/buyer/onboarding/hold-harmless"> = {
  identity: "/buyer/onboarding/identity",
  liveness: "/buyer/onboarding/liveness",
  standard: "/buyer/onboarding/eligibility",
  pra: "/buyer/onboarding/payment",
  declaration: "/buyer/onboarding/vetting",
  w9: "/buyer/onboarding/w9",
  block2: "/buyer/onboarding/entity-formation",
  block1: "/buyer/onboarding/liquidity",
  bank_check: "/buyer/onboarding/liquidity",
  hold_harmless: "/buyer/onboarding/hold-harmless",
};

/** The member whose turn it is: the first (account holder first) with a step before the bank check open, then the first with anything left. Null with one member, or when everyone is done. */
export function journeyMember<T extends Pick<AccountMemberView, "role" | "checklist">>(members: T[]): T | null {
  if (members.length < 2) return null;
  const ordered = [...members].sort((a, b) => Number(b.role === "primary") - Number(a.role === "primary"));
  return ordered.find((m) => !allDone(m, BEFORE_BANK_CHECK)) ?? ordered.find((m) => !journeyDone(m)) ?? null;
}

/** Where a member's first open step lives (identity for a member who has not started). Null when they are done. */
export function nextJourneyPath(m: Pick<AccountMemberView, "checklist">): (typeof JOURNEY_PATHS)[keyof typeof JOURNEY_PATHS] | null {
  const open = JOURNEY_KEYS.find((k) => !m.checklist.some((c) => c.key === k && c.done));
  return open ? JOURNEY_PATHS[open] : null;
}

/**
 * What is still open for one buyer, in the order the onboarding goes, with the page that completes it. The dashboard says it at the top
 * and its button goes straight there. Null when everything is done.
 */
const ONBOARDING_TODO: Array<{ key: string; label: string; path: "/buyer/onboarding/identity" | "/buyer/onboarding/liveness" | "/buyer/onboarding/eligibility" | "/buyer/onboarding/payment" | "/buyer/onboarding/vetting" | "/buyer/onboarding/w9" | "/buyer/onboarding/entity-formation" | "/buyer/onboarding/liquidity" | "/buyer/onboarding/hold-harmless" }> = [
  { key: "identity", label: "Identity", path: "/buyer/onboarding/identity" },
  { key: "liveness", label: "Liveness check", path: "/buyer/onboarding/liveness" },
  { key: "standard", label: "Eligibility Standard", path: "/buyer/onboarding/eligibility" },
  { key: "independent_advice", label: "Independent advice notice", path: "/buyer/onboarding/payment" },
  { key: "pra", label: "Priority Reservation Agreement", path: "/buyer/onboarding/payment" },
  { key: "declaration", label: "Eligibility declaration", path: "/buyer/onboarding/vetting" },
  { key: "w9", label: "W-9", path: "/buyer/onboarding/w9" },
  { key: "block2", label: "Entity formation authorization", path: "/buyer/onboarding/entity-formation" },
  { key: "block1", label: "Account linking consent", path: "/buyer/onboarding/liquidity" },
  { key: "bank_check", label: "Bank check", path: "/buyer/onboarding/liquidity" },
  { key: "hold_harmless", label: "Hold Harmless", path: "/buyer/onboarding/hold-harmless" },
];

export function nextOnboardingStep(m: Pick<AccountMemberView, "checklist">): (typeof ONBOARDING_TODO)[number] | null {
  return ONBOARDING_TODO.find((t) => m.checklist.some((c) => c.key === t.key && !c.done)) ?? null;
}

/** Who to show in the picker: the name, or what they are if no name is on file yet. */
export const memberDisplayName = (m: { fullName: string; role: string }) =>
  m.fullName.trim() || (m.role === "primary" ? "Account holder" : "Second member");
