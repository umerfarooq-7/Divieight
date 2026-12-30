/**
 * The Platform Enrollment Fee for a second kept share (Listing Agreement 6.3): $2,570, once for each home, not refunded. If the listing ends without a closing it
 * stays good for the same home for twelve months from the payment. Which payment covers which home is decided in the database (second_share_fee and
 * claim_second_share_fee in two-share-limit.sql).
 */
type Db = { from: (t: string) => any; rpc: (fn: string, args: Record<string, unknown>) => PromiseLike<{ data: any; error: { message?: string; code?: string } | null }> };

export const SECOND_SHARE_FEE_CENTS = 257_000;
export const SECOND_SHARE_FEE_REQUIRED = "Keeping a second share needs the Platform Enrollment Fee. Pay it on the Listing Commitment page first.";
const MISSING_SCHEMA = "Database is missing the two-share limit: run two-share-limit.sql in Supabase.";
/** The listing is over and no share was sold. The same words as listing_ended_unsold() in the database. */
export const ENDED_UNSOLD = ["withdrawn", "expired", "ended", "cancelled"];

interface Home {
  id: string;
  address: string;
  city: string;
  status: string | null;
  exit_type: string | null;
  retained_shares: number | null;
}
interface Payment {
  id: string;
  property_id: string | null;
  created_at: string;
}

const keepsTwo = (h: { exit_type: string | null; retained_shares: number | null }) => h.exit_type === "hybrid_exit" && (h.retained_shares ?? 0) >= 2;

async function rpcFee(db: Db, fn: "second_share_fee" | "claim_second_share_fee", propertyId: string): Promise<string | null> {
  const { data, error } = await db.rpc(fn, { _property_id: propertyId });
  if (error) throw new Error(MISSING_SCHEMA);
  return (data as string | null) ?? null;
}

export interface FeeState {
  /** A fee has to be paid for this home, or for the listing the seller is starting. */
  due: boolean;
  paid: boolean;
  home: { id: string; line: string } | null;
  /** Fees still good for a home whose listing ended without a closing. */
  credits: Array<{ address: string; until: string }>;
}

/** For one home of the seller's, or, without one, for the listing they are starting. */
export async function secondShareFeeState(db: Db, p: { userId: string; propertyId: string | null; now?: Date }): Promise<FeeState> {
  const [{ data: seller }, { data: homeRows }, { data: payRows }] = await Promise.all([
    db.from("sellers").select("exit_type, retained_shares").eq("id", p.userId).maybeSingle(),
    db.from("properties").select("id, address, city, status, exit_type, retained_shares").eq("seller_id", p.userId),
    db.from("enrollment_payments").select("id, property_id, created_at").eq("seller_id", p.userId).eq("status", "paid"),
  ]);
  const homes = (homeRows ?? []) as Home[];
  const payments = (payRows ?? []) as Payment[];
  const line = (h: Home) => `${h.address}, ${h.city}`;

  if (p.propertyId) {
    const home = homes.find((h) => h.id === p.propertyId);
    if (!home) throw new Error("Property not found.");
    const paid = Boolean(await rpcFee(db, "second_share_fee", home.id));
    return { due: !paid, paid, home: { id: home.id, line: line(home) }, credits: [] };
  }
  const own = new Set(payments.map((f) => f.property_id).filter(Boolean));
  const waiting = homes.filter((h) => keepsTwo(h) && !own.has(h.id)).length;
  const paid = payments.filter((f) => !f.property_id).length > waiting;
  const now = (p.now ?? new Date()).getTime();
  const credits = payments.flatMap((f) => {
    const home = homes.find((h) => h.id === f.property_id);
    const until = new Date(f.created_at);
    until.setUTCFullYear(until.getUTCFullYear() + 1);
    return home && ENDED_UNSOLD.includes(home.status ?? "") && until.getTime() > now ? [{ address: line(home), until: until.toISOString() }] : [];
  });
  return { due: seller ? keepsTwo(seller) && !paid : false, paid, home: null, credits };
}

/** A home with two kept shares can't be signed or sent for approval before its fee is on file. The payment is tied to the home here. */
export async function assertSecondShareFee(db: Db, propertyId: string): Promise<void> {
  const { data: home } = await db.from("properties").select("id, exit_type, retained_shares, status").eq("id", propertyId).maybeSingle();
  if (!home || !keepsTwo(home) || home.status === "listed") return;
  if (!(await rpcFee(db, "claim_second_share_fee", propertyId))) throw new Error(SECOND_SHARE_FEE_REQUIRED);
}
