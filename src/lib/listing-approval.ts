/** Shared types + labels for the Listing Agent and the two approvals a listing needs before it is published. */

/** What a listing shows. A seller's change to a live listing is a new set of these, published only once approved. */
export interface ListingFacts {
  address: string;
  city: string;
  state: string;
  zip: string;
  property_type: string | null;
  usage_tag: string | null;
  bedrooms: number | null;
  bathrooms: number | null;
  square_footage: number | null;
  amenities: string[];
  listing_price: number | null;
  description: string | null;
  exit_type?: string | null;
  retained_shares?: number | null;
}

export interface ListingMediaItem {
  id: string | null;
  url: string | null;
  media_type: string;
  caption: string | null;
  narrative: string | null;
  display_order?: number;
}

/** Exit type and kept shares are not part of a change. */
export interface ListingChangeInput {
  facts: Omit<ListingFacts, "exit_type" | "retained_shares">;
  media: ListingMediaItem[];
}

/** One listing, or one change to a live listing, in divieight's review queue. */
export interface ListingReviewRow {
  id: string;
  property_id: string;
  address: string;
  kind: "new" | "change";
  status: "admin_review" | "approved" | "declined" | "published";
  seller_name: string | null;
  facts: ListingFacts;
  live_facts: { listing_price: number | null; description: string | null } | null;
  photos: { url: string | null; caption: string | null }[];
  narratives: string[];
  agent_name: string | null;
  agent_role: "listing_agent" | "broker_of_record" | null;
  agent_approved_at: string | null;
  agent_comment: string | null;
  agent_edits: { label: string; before: string; after: string }[];
  agent_unavailable_note: string | null;
  flagged_phrases: string[];
  flagged_excerpts: { phrase: string; excerpt: string; source?: string }[];
  submitted_at: string;
  decided_at: string | null;
  decided_by: string | null;
  decline_reason: string | null;
  published_at: string | null;
}

export function exitText(f: { exit_type?: string | null; retained_shares?: number | null }): string {
  return f.exit_type === "hybrid_exit" ? `Hybrid Exit: the seller keeps ${f.retained_shares ?? 0} of 8 shares` : "Full Exit: all 8 shares are for sale";
}

export type ContentItemType = "facts" | "photos" | "description" | "photo_caption" | "virtual_tour_narrative";

export type Disposition =
  | "pending"
  | "approved"
  | "approved_with_modification"
  | "rejected"
  | "replaced";

export const CONTENT_TYPE_LABELS: Record<ContentItemType, string> = {
  facts: "Property facts and price",
  photos: "Photos",
  description: "Listing description",
  photo_caption: "Photo caption",
  virtual_tour_narrative: "Virtual tour narrative",
};

export const DISPOSITION_LABELS: Record<Disposition, string> = {
  pending: "Awaiting review",
  approved: "Approved",
  approved_with_modification: "Approved with modification",
  rejected: "Rejected",
  replaced: "Replaced by a newer version",
};

export interface ContentItem {
  id: string;
  property_id: string;
  item_type: ContentItemType;
  label: string | null;
  original_content: string;
  revised_content: string | null;
  disposition: Disposition;
  reject_reason: string | null;
  agent_unavailable: boolean;
  decided_at: string | null;
  created_at: string;
  address?: string;
  version_id?: string | null;
  media_id?: string | null;
  /** A change to a listing that is already live. */
  isChange?: boolean;
  /** The pictures this item is about: all of them for "photos", one for a caption. */
  photos?: string[];
}

export interface ListingAgentProperty {
  id: string;
  address: string;
  city: string;
  state: string;
  zip: string;
  status: string;
  listing_status: string;
  listing_price: number | null;
  exit_type: string | null;
  retained_shares: number | null;
  content_approval_status: string;
  compliance_status: string;
  seller_name: string | null;
  reserved_shares: number;
  pending_items: number;
  pod_status: string | null;
  hla_status: string | null;
  closing_hold_active: boolean;
}

export const APPROVAL_STATUS_LABELS: Record<string, string> = {
  not_submitted: "Not sent yet",
  pending: "Waiting for the Listing Agent",
  changes_requested: "Changes requested",
  approved: "Approved",
};

export const COMPLIANCE_STATUS_LABELS: Record<string, string> = {
  not_started: "Not started",
  waiting_review: "Waiting for divieight review",
  // Values from before every listing was reviewed by a person.
  flagged: "Waiting for divieight review",
  human_review: "Waiting for divieight review",
  denied: "Declined",
  cleared: "Approved",
};

/** Where a version is, in the seller's and the agent's words. */
export const VERSION_STATUS_LABELS: Record<string, string> = {
  agent_review: "Waiting for the Listing Agent",
  changes_requested: "Changes requested by the Listing Agent",
  admin_review: "Waiting for divieight review",
  declined: "Declined by divieight",
  approved: "Approved, not published yet",
  published: "Published",
};
