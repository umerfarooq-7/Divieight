/** The Golden Ticket rule and the enrollment period. Issuing the ticket is server only: golden-ticket.server.ts. */
import { accountOwn, type MemberSteps, type RequiredStep } from "@/lib/account-rollup";

/** Enrollment period covered by the Digital Key. */
export const ENROLLMENT_DAYS = 365;

export interface GoldenTicketStatus {
  issued: boolean;
  eligible: boolean;
  /** Human-readable list of what is still outstanding. */
  missing: string[];
}

export interface GoldenTicketInputs {
  goldenTicketIssued: boolean;
  liquidityVerified: boolean;
  liquidityStatus: string;
  /** Every active Account Member's steps (account-rollup.ts). */
  members: MemberSteps[];
}

/** Each condition is checked for every active member; the ticket belongs to the account. */
const PER_MEMBER: Array<{ step: RequiredStep; message: string }> = [
  { step: "idScan", message: "Every Account Member must complete their ID scan" },
  { step: "liveness", message: "Every Account Member must pass the liveness check" },
  { step: "standardRead", message: "Every Account Member must read the Participant Eligibility Standard" },
  { step: "declaration", message: "Every Account Member must make their Eligibility Declaration" },
  { step: "block1", message: "Every Account Member must consent to account linking (Block 1)" },
  { step: "pra", message: "Priority Reservation Agreement must be signed by every Account Member" },
  { step: "holdHarmless", message: "Every Account Member must sign the Hold Harmless" },
  { step: "w9", message: "Every Account Member must complete their W-9" },
];

/**
 * Pure eligibility rule so it stays testable. For every active Account Member: an eligible result
 * from the engine (a held member blocks the account), and every required member step done. Plus,
 * for the account: liquidity auto-verified OR manually approved by a Broker of Record.
 */
export function evaluateGoldenTicket(input: GoldenTicketInputs): GoldenTicketStatus {
  const missing: string[] = [];
  // A co-buyer's own steps are theirs: the account's Golden Ticket is about the account holder (and a second member who is acted for by them).
  const own = accountOwn(input.members);
  const results = own.map((m) => m.result);

  if (own.length === 0) {
    missing.push("Add at least one Account Member");
  } else if (results.some((r) => r === "held")) {
    // A held member keeps the whole account from the Golden Ticket until the charge is resolved.
    missing.push("An Account Member's application is held until the disclosed charge is resolved");
  } else if (results.some((r) => r !== "eligible")) {
    missing.push("All Account Members must be eligible under the Participant Eligibility Standard");
  }
  for (const c of PER_MEMBER) if (own.some((m) => !m[c.step])) missing.push(c.message);

  const liquidityOk =
    input.liquidityVerified || input.liquidityStatus === "manually_approved";
  if (!liquidityOk) missing.push("Liquidity verification must be complete");

  return { issued: input.goldenTicketIssued, eligible: missing.length === 0, missing };
}

/** Days left in the 12-month enrollment period. */
export function enrollmentDaysRemaining(startIso: string | null): number | null {
  if (!startIso) return null;
  const start = new Date(startIso).getTime();
  if (Number.isNaN(start)) return null;
  const end = start + ENROLLMENT_DAYS * 24 * 60 * 60 * 1000;
  return Math.max(0, Math.ceil((end - Date.now()) / (24 * 60 * 60 * 1000)));
}

export function enrollmentEndDate(startIso: string | null): Date | null {
  if (!startIso) return null;
  const start = new Date(startIso).getTime();
  if (Number.isNaN(start)) return null;
  return new Date(start + ENROLLMENT_DAYS * 24 * 60 * 60 * 1000);
}
