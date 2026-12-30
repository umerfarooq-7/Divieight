/** Operating Agreement 6.h: no Owner holds more than two shares of a home, however they were obtained. The database checks it too (hybrid-seller-vetting.sql). */
export const MAX_SHARES_PER_OWNER = 2;
export const HOLDING_LIMIT_MESSAGE = "You already have two shares of this home, counting any purchase waiting to close. Two is the most one owner can hold.";
export const HOLDING_LIMIT_ADMIN_MESSAGE = "This buyer already has two shares of this home, counting any purchase waiting to close. Two is the most one owner can hold.";

type Db = { from: (t: string) => any };

/** What an owner has in a home: the shares they hold and their purchases waiting to close. */
export async function sharesHeld(db: Db, propertyId: string, holderKey: string): Promise<number> {
  const [{ data: rows }, { data: listings }] = await Promise.all([
    db.from("cap_table_entries").select("holder_type, buyer_account_id, seller_id").eq("property_id", propertyId),
    db.from("resale_listings").select("id").eq("property_id", propertyId),
  ]);
  const held = ((rows ?? []) as Array<{ holder_type: string; buyer_account_id: string | null; seller_id: string | null }>).filter(
    (r) => (r.holder_type === "retained_seller" ? `seller:${r.seller_id}` : r.buyer_account_id) === holderKey,
  ).length;
  const ids = ((listings ?? []) as Array<{ id: string }>).map((l) => l.id);
  if (ids.length === 0) return held;
  const { data: buying } = await db.from("resale_transactions").select("id").in("listing_id", ids).eq("buyer_holder_key", holderKey).eq("status", "pending_closing");
  return held + ((buying ?? []) as unknown[]).length;
}

export const atHoldingLimit = async (db: Db, propertyId: string, holderKey: string) => (await sharesHeld(db, propertyId, holderKey)) >= MAX_SHARES_PER_OWNER;
