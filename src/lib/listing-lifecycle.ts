/**
 * The life of a published listing (Listing Agreement Revision 5, sections 2 and 8 to 11). The rules are in listing-lifecycle.sql; this is what the screens say.
 *
 * Terms Freeze = the first share is reserved (properties.hard_locked in the database).
 * Hard-Lock    = all eight shares are committed (properties.listing_status = 'system_lock' in the database).
 */
export interface ListingPeriod {
  propertyId: string;
  address: string;
  city: string;
  live: boolean;
  publishedAt: string;
  /** Null while an offer is on the table: the listing doesn't end by itself then. */
  endsAt: string | null;
  termsFreezeAt: string | null;
  offerPresented: boolean;
  committed: number;
  canExtend: boolean;
  /** Set while a withdrawal notice is running. */
  noticeEffectiveAt: string | null;
  noticeVoid: boolean;
  /** An older listing whose time was over before these rules started. */
  adminDecides: boolean;
  ended: { at: string; reason: EndReason } | null;
}
/** Words of properties.status for a listing that is over. */
export const isListingOver = (status: string | null | undefined) => ["withdrawn", "expired", "ended", "cancelled"].includes(status ?? "");

export type EndReason = "withdrawn" | "period_ended" | "sold_elsewhere" | "no_closing";

/** After Terms Freeze a seller can withdraw while fewer than this many shares are committed. */
export const HALF_COMMITTED = 4;
export const REMIND_DAYS = [7, 30];

export const END_REASON: Record<EndReason, string> = {
  withdrawn: "You withdrew this listing.",
  period_ended: "The listing period is over.",
  sold_elsewhere: "You reported a sale outside the platform.",
  no_closing: "The purchase agreement ended without a closing.",
};

/** The one thing a buyer is told. Never why. */
export const BUYER_LISTING_ENDED = (address: string) => `The listing for ${address} has ended. Your place there is released, and you can choose another home.`;

export const NO_DIRECT_SALE = "For 12 months after you withdraw, you may not sell the home, or a part of it, outside divieight to a buyer you met through divieight (section 10.2 of your Listing Agreement).";

export type WithdrawChoice = "now" | "notice" | "running" | "refused";
export function withdrawChoice(p: Pick<ListingPeriod, "termsFreezeAt" | "offerPresented" | "committed" | "noticeEffectiveAt">): WithdrawChoice {
  if (p.noticeEffectiveAt) return "running";
  if (!p.termsFreezeAt) return "now";
  return p.offerPresented || p.committed >= HALF_COMMITTED ? "refused" : "notice";
}

/** Which reminder is due: 7 or 30 days before the end, or none. */
export function reminderDue(endsAt: string | null, now: Date): number | null {
  if (!endsAt) return null;
  const left = (new Date(endsAt).getTime() - now.getTime()) / 86_400_000;
  return left <= 0 ? null : (REMIND_DAYS.find((d) => left <= d) ?? null);
}

export const day = (iso: string) => new Date(iso).toLocaleDateString("en-US", { month: "long", day: "numeric", year: "numeric" });
