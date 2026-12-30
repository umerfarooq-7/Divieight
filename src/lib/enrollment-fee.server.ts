/**
 * The Platform Enrollment Fee for kept shares: the first is free, each further one costs $2,570, once for each home, not refunded. If the listing ends without a
 * closing the fee stays good for the same home for twelve months from the payment (Listing Agreement 6.3). Which payment covers which home is decided in the
 * database (kept_share_fees_due and claim_kept_share_fees in hybrid-seller-vetting.sql).
 */
type Db = { from: (t: string) => any; rpc: (fn: string, args: Record<string, unknown>) => PromiseLike<{ data: any; error: { message?: string; code?: string } | null }> };

export const SHARE_FEE_CENTS = 257_000;
export const KEPT_SHARE_FEE_REQUIRED = "Keeping more than one share needs the Platform Enrollment Fee. Pay it on the Listing Commitment page first.";
const MISSING_SCHEMA = "Database is missing the kept-share fees: run hybrid-seller-vetting.sql in Supabase.";
/** The listing is over and no share was sold. The same words as listing_ended_unsold() in the database. */
export const ENDED_UNSOLD = ["withdrawn", "expired", "ended", "cancelled"];

interface Home {
  id: string;
  address: string;
  city: string;
  status: string | null;
  exit_type: string | null;
  retained_shares: number | null;
  created_at: string;
}
interface Payment {
  id: string;
  property_id: string | null;
  amount_cents: number;
  created_at: string;
}

const kept = (h: { exit_type: string | null; retained_shares: number | null }) => (h.exit_type === "hybrid_exit" ? (h.retained_shares ?? 0) : 0);
const feesFor = (h: { exit_type: string | null; retained_shares: number | null }) => Math.max(0, kept(h) - 1);
const feesPaid = (payments: Payment[]) => payments.reduce((t, p) => t + Math.floor(p.amount_cents / SHARE_FEE_CENTS), 0);

export interface FeeState {
  /** A fee has to be paid for this home, or for the listing the seller is starting. */
  due: boolean;
  /** How many share fees are still to pay, and what they come to. */
  shares: number;
  amountCents: number;
  /** The shares the fee is for, the free one included. */
  kept: number;
  paid: boolean;
  home: { id: string; line: string } | null;
  /** Fees still good for a home whose listing ended without a closing. */
  credits: Array<{ address: string; until: string }>;
}

/** For one home of the seller's, or, without one, for the listing they are starting. */
export async function keptShareFeeState(db: Db, p: { userId: string; propertyId: string | null; now?: Date }): Promise<FeeState> {
  const [{ data: seller }, { data: homeRows }, { data: payRows }] = await Promise.all([
    db.from("sellers").select("exit_type, retained_shares").eq("id", p.userId).maybeSingle(),
    db.from("properties").select("id, address, city, status, exit_type, retained_shares, created_at").eq("seller_id", p.userId),
    db.from("enrollment_payments").select("id, property_id, amount_cents, created_at").eq("seller_id", p.userId).eq("status", "paid"),
  ]);
  const homes = (homeRows ?? []) as Home[];
  const payments = (payRows ?? []) as Payment[];
  const line = (h: Home) => `${h.address}, ${h.city}`;

  if (p.propertyId) {
    const home = homes.find((h) => h.id === p.propertyId);
    if (!home) throw new Error("Property not found.");
    // A seller who keeps one share comes here to pay for a second before they ask for the change.
    const target = Math.max(2, kept(home));
    const { data, error } = await db.rpc("kept_share_fees_due", { _property_id: home.id, _kept: target });
    if (error) throw new Error(MISSING_SCHEMA);
    const shares = Number(data ?? 0);
    return { due: shares > 0, shares, amountCents: shares * SHARE_FEE_CENTS, kept: target, paid: shares === 0, home: { id: home.id, line: line(home) }, credits: [] };
  }
  // A payment that names no home is kept for the homes added after it that still need it, the oldest first (the same rule as kept_share_payments in the database).
  const loose = payments.filter((f) => !f.property_id).sort((a, b) => new Date(b.created_at).getTime() - new Date(a.created_at).getTime());
  const total = feesPaid(loose);
  const free = feesPaid(
    loose.filter((f, i) => {
      const after = homes.filter((h) => new Date(h.created_at).getTime() >= new Date(f.created_at).getTime());
      const needed = after.reduce((t, h) => t + Math.max(0, feesFor(h) - feesPaid(payments.filter((x) => x.property_id === h.id))), 0);
      return feesPaid(loose.slice(0, i + 1)) <= total - needed;
    }),
  );
  const needed = seller ? feesFor(seller) : 0;
  const shares = Math.max(0, needed - free);
  const now = (p.now ?? new Date()).getTime();
  const credits = payments.flatMap((f) => {
    const home = homes.find((h) => h.id === f.property_id);
    const until = new Date(f.created_at);
    until.setUTCFullYear(until.getUTCFullYear() + 1);
    return home && ENDED_UNSOLD.includes(home.status ?? "") && until.getTime() > now ? [{ address: line(home), until: until.toISOString() }] : [];
  });
  return { due: shares > 0, shares, amountCents: shares * SHARE_FEE_CENTS, kept: seller ? kept(seller) : 0, paid: needed > 0 && shares === 0, home: null, credits };
}

/** A home with more than one kept share can't be signed or sent for approval before its fees are on file. The payments are tied to the home here. */
export async function assertKeptShareFees(db: Db, propertyId: string): Promise<void> {
  const { data: home } = await db.from("properties").select("id, exit_type, retained_shares, status").eq("id", propertyId).maybeSingle();
  if (!home || feesFor(home) === 0 || home.status === "listed") return;
  const { data, error } = await db.rpc("claim_kept_share_fees", { _property_id: propertyId });
  if (error) throw new Error(MISSING_SCHEMA);
  if (data !== true) throw new Error(KEPT_SHARE_FEE_REQUIRED);
}
