
export interface PodComposition {
  propertyId: string;
  totalShares: number;
  retainedShares: number;
  reservedShares: number;
  availableShares: number;
  hardLocked: boolean;
  listingStatus: string;
  /** Ordered slot map, 8 entries: seller-retained first, then reserved, then available. */
  slots: ("retained" | "reserved" | "available")[];
}

export interface ReservationEligibility {
  ok: boolean;
  reason:
    | "ok"
    | "no_buyer_account"
    | "not_liquidity_verified"
    | "no_golden_ticket"
    | "not_tethered"
    | "awaiting_platform_assignment"
    | "not_found"
    | "sold_out"
    | "already_reserved";
  liquidityStatus: string | null;
  targetBudget: number | null;
  existingShares: number;
  composition: PodComposition | null;
  /** Present with reason "awaiting_platform_assignment". */
  platformAssignment?: { requestId: string; status: string; agentName: string | null; chosenByBuyer?: boolean } | null;
}

export interface ReservationResult {
  ok: boolean;
  reason:
    | ReservationEligibility["reason"]
    | "error"
    // The buyer's agent holds this property's listing — choose another agent.
    | "dual_agency_conflict"
    | "invalid_replacement_agent"
    // The buyer has a rank or a share in another home: they agree to give it up first, or can't.
    | "needs_confirmation"
    | "locked_in_group"
    // The 30-day bank check: a no, or it needs a new connection. Only this buyer is told.
    | "bank_check";
  reservationId: string | null;
  composition: PodComposition | null;
  systemLocked: boolean;
  /** Present with reason "dual_agency_conflict". */
  conflict?: {
    code: "DUAL_AGENCY_CONFLICT";
    conflicting_agent_id: string;
    conflicting_agent_name: string | null;
    referring_agent_id_same: boolean;
  } | null;
  /** Present with reasons "needs_confirmation" and "locked_in_group". */
  otherHomes?: import("@/lib/priority-rank").OtherHome[];
  /** Explanation for invalid_replacement_agent / locked_in_group / error. */
  message?: string | null;
  /** Present when the reservation finalized with a per-property agent. */
  agentChange?: { newAgentId: string; newAgentName: string | null; referralPreserved: boolean } | null;
}

export interface MyReservation {
  id: string;
  property_id: string;
  shares_reserved: number;
  status: string;
  reserved_at: string;
  address: string;
  city: string;
  state: string;
  zip: string;
  listing_price: number | null;
  listing_status: string;
}

/** Said to the buyer who comes second for the last share. */
export const LAST_SHARE_TAKEN = "The last share was just taken.";

export const RESERVATION_BLOCK_COPY: Record<
  Exclude<ReservationEligibility["reason"], "ok"> | "bank_check",
  { title: string; body: string }
> = {
  no_buyer_account: {
    title: "Buyer account required",
    body: "Reservations are limited to enrolled divieight buyers. Create a buyer account to continue.",
  },
  not_liquidity_verified: {
    title: "Liquidity verification required",
    body: "Your funds haven't cleared the Liquidity Gate yet. Verified liquidity of at least 1.2× your target budget is required before you can hold a share.",
  },
  bank_check: {
    title: "Your bank check needs your attention",
    body: "",
  },
  no_golden_ticket: {
    title: "Finish your vetting first",
    body: "You can reserve a share once every step is done and your Golden Ticket is issued.",
  },
  not_tethered: {
    title: "Agent tethering required",
    body: "You can keep browsing every listing, but committing to a home waits until you're tethered to a Resident Agent. Name your agent or accept a platform assignment from your dashboard.",
  },
  awaiting_platform_assignment: {
    title: "Waiting for divieight to assign your agent",
    body: "You can keep browsing every listing. You'll be notified as soon as your agent is assigned, and can finish your reservation then.",
  },
  not_found: {
    title: "Listing unavailable",
    body: "This home isn't accepting reservations right now.",
  },
  sold_out: {
    title: "All eight shares are accounted for",
    body: "This pod is full and has moved into Hard-Lock. Browse other homes to secure a rank.",
  },
  already_reserved: {
    title: "You already hold a share here",
    body: "Your reservation on this property is active — see it under My Reservations on your dashboard.",
  },
};

/** Buyer-facing pod detail view. Other members stay de-identified. */
export interface BuyerPodDetails {
  propertyId: string;
  address: string;
  city: string;
  state: string;
  zip: string;
  listingPrice: number | null;
  propertyType: string | null;
  photoUrl: string | null;
  composition: PodComposition;
  myShares: number;
  myStatus: string;
  myReservedAt: string | null;
  /** When the buyer's own Priority Rank in this home started. */
  rankedAt: string | null;
  members: { label: string; shares: number; reservedAt: string | null; isMine: boolean }[];
  tetheredAgentName: string | null;
  heavyLiftingAgentName: string | null;
  hlaStatus: string | null;
  /** Broker Closing Hold state, visible to everyone involved in the pod. */
  closingHold: import("@/lib/closing-hold").ClosingHoldState;
}
