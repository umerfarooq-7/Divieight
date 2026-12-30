/**
 * The holders of a home in rank order, for capital, expenses, record dates and resale. The Use Schedule has its own order (yearOneOrder in use-schedule.server.ts),
 * where a seller who keeps shares stands at their own rank.
 */
import { compareRanks, ranksByBuyer, type RankRow } from "@/lib/priority-rank";

type Db = { from: (t: string) => any };

/** A retained seller stands after up to eight buyers. */
export const RETAINED_SELLER_RANK = 9;

export interface RankedHolder {
  holderKey: string;
  name: string;
  shares: number;
  rank: number;
  isRetainedSeller: boolean;
}

/** Everyone who holds shares now: buyers by their Priority Rank in this home, then the retained seller. */
export async function rankedHolders(db: Db, propertyId: string): Promise<RankedHolder[]> {
  const { data } = await db
    .from("cap_table_entries")
    .select("holder_type, buyer_account_id, seller_id, account_member_names")
    .eq("property_id", propertyId);
  return rankHolderRows(db, propertyId, (data ?? []) as HolderRow[]);
}

export type HolderRow = { holder_type: string; buyer_account_id: string | null; seller_id: string | null; account_member_names: string[] | null };

/** The same ranking, for any set of per-share holder rows (today's cap table, or one rebuilt for a past date). */
export async function rankHolderRows(db: Db, propertyId: string, rows: HolderRow[]): Promise<RankedHolder[]> {
  const buyers = new Map<string, { shares: number; name: string }>();
  const sellers = new Map<string, number>();
  for (const r of rows) {
    if (r.holder_type === "retained_seller" && r.seller_id) sellers.set(r.seller_id, (sellers.get(r.seller_id) ?? 0) + 1);
    else if (r.buyer_account_id) {
      const b = buyers.get(r.buyer_account_id) ?? { shares: 0, name: (r.account_member_names ?? []).filter(Boolean).join(" & ") };
      b.shares += 1;
      buyers.set(r.buyer_account_id, b);
    }
  }

  const { data: accounts } = buyers.size
    ? await db.from("buyer_accounts").select("id, priority_rank, enrollment_paid_at").in("id", [...buyers.keys()])
    : { data: [] };
  const { data: rankRows } = buyers.size
    ? await db.from("property_priority_ranks").select("seq, buyer_account_id, seller_id, ranked_at, status, created_at").eq("property_id", propertyId)
    : { data: [] };
  const ranks = ranksByBuyer((rankRows ?? []) as RankRow[]);
  const sorted = ((accounts ?? []) as Array<{ id: string; priority_rank: number | null; enrollment_paid_at: string | null }>).sort((a, b) => {
    const [ra, rb] = [ranks.get(a.id), ranks.get(b.id)];
    if (ra && rb) return compareRanks(ra, rb);
    if (ra || rb) return ra ? -1 : 1;
    // Nobody here has a rank in this home (its rank ended with the enrollment): the older of the two enrollments first.
    const rank = (a.priority_rank ?? Infinity) - (b.priority_rank ?? Infinity);
    if (rank && Number.isFinite(rank)) return rank;
    if (a.priority_rank != null && b.priority_rank == null) return -1;
    if (a.priority_rank == null && b.priority_rank != null) return 1;
    const time = (s: string | null) => (s ? new Date(s).getTime() : Infinity);
    const diff = time(a.enrollment_paid_at) - time(b.enrollment_paid_at);
    return (Number.isNaN(diff) ? 0 : diff) || a.id.localeCompare(b.id);
  });

  const out: RankedHolder[] = sorted.map((a, i) => ({
    holderKey: a.id,
    name: buyers.get(a.id)!.name || "Co-owner",
    shares: buyers.get(a.id)!.shares,
    rank: i + 1,
    isRetainedSeller: false,
  }));
  let sellerSlot = 0;
  for (const [sellerId, shares] of sellers) {
    const { data: s } = await db.from("sellers").select("full_name").eq("id", sellerId).maybeSingle();
    out.push({
      holderKey: `seller:${sellerId}`,
      name: (s?.full_name as string | null) || "Seller",
      shares,
      rank: RETAINED_SELLER_RANK + sellerSlot,
      isRetainedSeller: true,
    });
    sellerSlot += 1;
  }
  return out;
}
