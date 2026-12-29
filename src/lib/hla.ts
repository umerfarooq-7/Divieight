/** Shared Heavy Lifting Agent types (client-safe). */

export type HlaStatus = "awaiting_selection" | "pending_acceptance" | "accepted" | "declined";

export const HLA_STATUS_LABELS: Record<HlaStatus, string> = {
  awaiting_selection: "Awaiting selection",
  pending_acceptance: "Pending agent acceptance",
  accepted: "Accepted",
  declined: "Declined",
};

/** 3 calendar days for the selected agent to accept or decline. */
export const HLA_ACCEPTANCE_WINDOW_DAYS = 3;

/** Shown in place of the change button once the choice is final. */
export const FINAL_CHOICE_TEXT = "Final: all eight shares are reserved";

/** How a choice ended, in the history. */
export const CYCLE_END_LABELS: Record<string, string> = {
  replaced: "Replaced by the Manager",
  cleared: "Cleared",
  declined: "Declined by the agent",
  timed_out: "No answer within 3 days",
};

/** An agent of this pod who can't be chosen now, and why. */
export interface UnavailableAgent {
  agentId: string;
  fullName: string;
  why: string;
}

export interface EligibleAgent {
  agentId: string;
  fullName: string;
  licenseState: string;
  serviceArea: string;
  /** Platform tenure — informational only, never a formula input in Phase 1. */
  joinedAt: string;
  tenureDays: number;
  closedTransactions: number;
  brokerageName: string | null;
  buyersInPod: number;
}

export interface PodSummary {
  podId: string;
  propertyId: string;
  address: string;
  city: string;
  state: string;
  zip: string;
  listingStatus: string;
  hlaStatus: HlaStatus;
  heavyLifterId: string | null;
  heavyLifterName: string | null;
  selectedAt: string | null;
  acceptanceDeadlineAt: string | null;
  acceptedAt: string | null;
  eligibleCount: number;
  cycle: number;
  /** Of eight: reserved by buyers plus kept by the seller. */
  sharesFilled: number;
  /** All eight shares are taken and the accepted agent can act: the choice can't change. */
  final: boolean;
  /** Why the chosen agent can no longer act, e.g. "their insurance (E&O) has lapsed". */
  agentProblem: string | null;
}

export interface PodSelectionDetail extends PodSummary {
  eligible: EligibleAgent[];
  unavailable: UnavailableAgent[];
  history: SelectionCycle[];
}

export interface SelectionCycle {
  id: string;
  cycle: number;
  agentName: string;
  brokerageName: string | null;
  selectionMethod: string;
  selectionBasis: string | null;
  selectedAt: string;
  outcome: string;
  outcomeAt: string | null;
  endedHow: string | null;
  endedAt: string | null;
  endedReason: string | null;
}

export interface HlaInvitation {
  podId: string;
  propertyId: string;
  address: string;
  city: string;
  state: string;
  zip: string;
  status: HlaStatus;
  acceptanceDeadlineAt: string | null;
  selectionBasis: string | null;
  buyersInPod: number;
}

export interface BriefcaseBuyer {
  buyerAccountId: string;
  /** Deliberately de-identified: no email, phone, or document data. */
  displayLabel: string;
  sharesReserved: number;
  reservedAt: string;
  tetheredAgentName: string | null;
  isMine: boolean;
}

export interface BriefcaseMessage {
  id: string;
  authorLabel: string;
  body: string;
  createdAt: string;
}

export interface Briefcase {
  podId: string;
  address: string;
  city: string;
  state: string;
  zip: string;
  /** Broker Closing Hold state for this pod (see src/lib/closing-hold.ts). */
  closingHold: import("@/lib/closing-hold").ClosingHoldState;
  buyers: BriefcaseBuyer[];
  passiveAgents: { agentId: string; fullName: string }[];
  messages: BriefcaseMessage[];
}
