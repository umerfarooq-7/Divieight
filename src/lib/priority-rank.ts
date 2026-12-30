/**
 * Priority Rank (shared, pure): each account has a rank in one home at a time. It starts when the buyer first shows interest in that home, not when
 * the fee is paid. The database gives and ends ranks (property-priority-rank.sql); nothing here sets a time.
 */

/** Another home the buyer would lose their rank, or their place in the group, in. */
export interface OtherHome {
  propertyId: string;
  label: string;
  /** Set when the buyer has a share reserved there. */
  reservationId: string | null;
  /** The group there is full, so it can't be left. */
  locked: boolean;
}

export const ONE_RANK_TEXT = "You can have a Priority Rank in one home at a time.";
export const NO_RETURN_TEXT = "A rank that ends never comes back. New interest in the same home gets a new, later time.";

export const lockedText = (home: OtherHome) => `You have a share in ${home.label}, and that group is full. You can't leave it, so you can't join another home until it closes.`;

/** What going on does to the buyer's other homes, one line each. */
export const consequences = (homes: OtherHome[]): string[] =>
  homes.map((h) => (h.reservationId ? `You leave the group for ${h.label}. Your reserved share there is released and your Priority Rank there ends.` : `Your Priority Rank in ${h.label} ends.`));

export interface RankRow {
  seq: number;
  buyer_account_id: string | null;
  seller_id: string | null;
  ranked_at: string;
  status: "active" | "released" | "transferred";
  created_at: string;
}

const when = (s: string) => Date.parse(s);

/** Earlier time first; in the same millisecond, the one written first; when an Owner sold one of two shares, both have the same place and the Owner comes first. */
export const compareRanks = (a: RankRow, b: RankRow): number => when(a.ranked_at) - when(b.ranked_at) || a.seq - b.seq || when(a.created_at) - when(b.created_at);

/** Each buyer's rank in a home: the active one, or for someone who has left, the last one they had. */
export function ranksByBuyer(rows: RankRow[]): Map<string, RankRow> {
  const out = new Map<string, RankRow>();
  for (const r of [...rows].sort((a, b) => when(a.created_at) - when(b.created_at))) {
    if (!r.buyer_account_id) continue;
    if (out.get(r.buyer_account_id)?.status !== "active" || r.status === "active") out.set(r.buyer_account_id, r);
  }
  return out;
}
