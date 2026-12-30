/** Extending, withdrawing and ending a listing, and who is told. The database decides (listing-lifecycle.sql); buyers never hear a reason. */
import { adminRecipients, deliver } from "@/lib/authorization.notify.server";
import { BUYER_LISTING_ENDED, END_REASON, day, reminderDue, type EndReason, type ListingPeriod } from "@/lib/listing-lifecycle";

type Db = { from: (t: string) => any; rpc: (fn: string, args: Record<string, unknown>) => PromiseLike<{ data: any; error: { code?: string; message?: string } | null }> };
interface State {
  property_id: string; seller_id: string; agent_id: string | null; address: string; city: string; status: string; live: boolean; published_at: string; ends_at: string | null; admin_decides: boolean;
  terms_freeze_at: string | null; offer_presented: boolean; committed: number; can_extend: boolean; notice_effective_at: string | null; notice_void_at: string | null; notice_void_told_at: string | null;
  ended_at: string | null; end_reason: EndReason | null; ended_buyers: string[]; end_told_at: string | null;
}
const MISSING_SCHEMA = "Database is missing the listing period: run listing-lifecycle.sql in Supabase.";

async function call<T>(db: Db, fn: string, args: Record<string, unknown>): Promise<T> {
  const { data, error } = await db.rpc(fn, args);
  if (error) throw new Error(error.code === "PGRST202" || error.code === "42883" ? MISSING_SCHEMA : (error.message?.replace(/^[A-Z_]+: /, "") ?? "That didn't work. Please try again."));
  return data as T;
}
const state = (db: Db, propertyId: string) => call<State | null>(db, "listing_period_state", { _property_id: propertyId });

const view = (s: State): ListingPeriod => ({
  propertyId: s.property_id,
  address: s.address,
  city: s.city,
  live: s.live,
  publishedAt: s.published_at,
  endsAt: s.ends_at,
  termsFreezeAt: s.terms_freeze_at,
  offerPresented: s.offer_presented,
  committed: s.committed,
  canExtend: s.live && s.can_extend,
  noticeEffectiveAt: s.notice_effective_at,
  noticeVoid: !!s.notice_void_at,
  adminDecides: s.admin_decides,
  ended: s.ended_at && s.end_reason ? { at: s.ended_at, reason: s.end_reason } : null,
});

export const sellerPeriods = async (db: Db, userId: string): Promise<ListingPeriod[]> => (await call<State[]>(db, "listing_period_states", { _seller: userId })).map(view);

const agentLogin = async (db: Db, agentId: string | null) => (agentId ? (((await db.from("agents").select("auth_user_id").eq("id", agentId).maybeSingle()).data?.auth_user_id as string | null) ?? null) : null);

/** The seller and their Listing Agent. The seller's address is on their own row. */
async function tellSide(db: Db, s: State, m: { subject: string; seller: string; agent: string; key: string }) {
  const { data: seller } = await db.from("sellers").select("email").eq("id", s.seller_id).maybeSingle();
  const agent = await agentLogin(db, s.agent_id);
  const base = { subject: m.subject, type: "listing_period", propertyId: s.property_id, dedupeKey: `${m.key}:${s.property_id}` };
  await deliver(db as never, { authUserId: s.seller_id, email: seller?.email ?? null }, { ...base, message: m.seller, link: "/dashboard" });
  if (agent) await deliver(db as never, { authUserId: agent, email: null }, { ...base, message: m.agent, link: "/agent/listings" });
}

/** After the database has ended a listing: buyers, seller, agent, then the records that follow the group. Safe to repeat until it is marked as done. */
export async function tellListingEnded(db: Db, propertyId: string): Promise<void> {
  const s = await state(db, propertyId);
  if (!s?.ended_at || s.end_told_at) return;
  const key = `listing-ended:${s.ended_at}`;
  const { data: accounts } = s.ended_buyers.length ? await db.from("buyer_accounts").select("id, auth_user_id, email").in("id", s.ended_buyers) : { data: [] };
  for (const a of (accounts ?? []) as Array<{ auth_user_id: string | null; email: string | null }>)
    await deliver(
      db as never,
      { authUserId: a.auth_user_id, email: a.email },
      { subject: "A listing has ended", message: BUYER_LISTING_ENDED(s.address), link: "/properties", type: "listing_ended", propertyId, dedupeKey: `${key}:${propertyId}` },
    );
  const why = END_REASON[s.end_reason!];
  await tellSide(db, s, {
    subject: `The listing for ${s.address} has ended`,
    seller: `${why} ${s.address} is no longer shown, and every reserved share is released. To list the home again, start a new listing.`,
    agent: `The listing for ${s.address} has ended: ${s.end_reason === "withdrawn" ? "the seller withdrew it" : s.end_reason === "sold_elsewhere" ? "the seller reported a sale outside the platform" : why.replace(/^The/, "the").replace(/\.$/, "")}. It is no longer shown.`,
    key,
  });
  try {
    const { syncCapTable } = await import("@/lib/entity-genesis.server");
    await syncCapTable(db as never, { propertyId, actorId: s.seller_id, reason: "listing_ended" });
    const { clearIfNoBuyerLeft } = await import("@/lib/hla-selection.server");
    await clearIfNoBuyerLeft(db as never, propertyId);
  } catch (e) {
    // The listing has ended whatever happens here.
    console.error("after a listing ended", e);
  }
  await call(db, "mark_listing_end_told", { _property_id: propertyId });
}

/** The listing has ended already: a notice that fails now is sent by the hourly job. */
const tellSafely = (db: Db, propertyId: string) => tellListingEnded(db, propertyId).catch((e) => console.error("listing ended, not everybody told yet", e));

export async function withdrawListing(db: Db, p: { userId: string; propertyId: string }) {
  const res = await call<{ ended: boolean; notice_effective_at?: string }>(db, "withdraw_listing", { _property_id: p.propertyId, _actor: p.userId });
  if (res.ended) {
    await tellSafely(db, p.propertyId);
    return { ended: true as const, message: "Your listing is withdrawn." };
  }
  const on = day(res.notice_effective_at!);
  const s = await state(db, p.propertyId);
  if (s)
    await tellSide(db, s, {
      subject: `Withdrawal notice for ${s.address}`,
      seller: `We received your notice. The listing for ${s.address} ends on ${on}, unless four shares are committed before then.`,
      agent: `The seller of ${s.address} gave notice to withdraw the listing. It ends on ${on}, unless four shares are committed before then.`,
      key: `listing-notice:${res.notice_effective_at}`,
    }).catch((e) => console.error("withdrawal notice", e));
  return { ended: false as const, message: `Your notice is recorded. The listing ends on ${on}, unless four shares are committed before then.` };
}

export async function cancelNotice(db: Db, p: { userId: string; propertyId: string }) {
  await call(db, "cancel_withdrawal_notice", { _property_id: p.propertyId, _actor: p.userId });
  return { message: "Your notice is taken back. The listing continues." };
}

export async function extendListing(db: Db, p: { userId: string; propertyId: string }) {
  return { message: `Your listing now runs until ${day(await call<string>(db, "extend_listing", { _property_id: p.propertyId, _actor: p.userId }))}.` };
}

export async function reportOutsideSale(db: Db, p: { userId: string; propertyId: string; contractOn: string }) {
  await call(db, "report_outside_sale", { _property_id: p.propertyId, _actor: p.userId, _contract_on: p.contractOn });
  await tellSafely(db, p.propertyId);
  return { message: "Thank you. Your listing has ended." };
}

/** What waits for divieight: listings from before these rules whose time is over, and homes with an offer, in case the purchase agreement ends without a closing. */
export async function adminPeriods(db: Db): Promise<ListingPeriod[]> {
  return (await call<State[]>(db, "listing_period_states", { _seller: null })).filter((s) => s.live && (s.admin_decides || s.offer_presented)).map(view);
}

export async function adminDecide(db: Db, p: { adminId: string; propertyId: string; decision: "end" | "keep" | "no_closing" }) {
  const res = await call<{ ended: boolean }>(db, "admin_decide_listing", { _property_id: p.propertyId, _admin: p.adminId, _decision: p.decision });
  if (res.ended) await tellSafely(db, p.propertyId);
  return { message: res.ended ? "The listing has ended." : "The listing has 180 more days." };
}

/** The fourth share made a withdrawal notice void: told once, now or by the hourly job. */
export async function tellNoticeVoid(db: Db, propertyId: string): Promise<void> {
  const s = await state(db, propertyId);
  if (!s?.notice_void_at || s.notice_void_told_at) return;
  await tellSide(db, s, {
    subject: `The listing for ${s.address} continues`,
    seller: `Four shares of ${s.address} are committed now, so your withdrawal notice has no effect and the listing continues (section 10.2 of your Listing Agreement).`,
    agent: `Four shares of ${s.address} are committed now, so the seller's withdrawal notice has no effect and the listing continues.`,
    key: `listing-notice-void:${s.notice_void_at}`,
  });
  await call(db, "mark_notice_void_told", { _property_id: propertyId });
}

/** Every hour. One listing that fails never stops the others. */
export async function runListingPeriods(db: Db, now = new Date()) {
  const out = { ended: 0, reminded: 0, failed: 0 };
  let states: State[];
  try {
    states = await call<State[]>(db, "listing_period_states", { _seller: null, _now: now.toISOString() });
  } catch (e) {
    console.error("listing periods", e);
    return { ...out, failed: 1 };
  }
  const over = (at: string | null) => !!at && new Date(at).getTime() <= now.getTime();
  for (const s of states)
    try {
      if (s.ended_at) {
        await tellListingEnded(db, s.property_id);
        continue;
      }
      if (s.notice_void_at && !s.notice_void_told_at) await tellNoticeVoid(db, s.property_id);
      if (over(s.notice_effective_at) || (!s.admin_decides && over(s.ends_at))) {
        const res = await call<{ ended: boolean }>(db, "end_listing_if_due", { _property_id: s.property_id, _now: now.toISOString() });
        if (res.ended) {
          out.ended += 1;
          await tellListingEnded(db, s.property_id);
        }
        continue;
      }
      const days = s.admin_decides || s.notice_effective_at ? null : reminderDue(s.ends_at, now);
      if (days === null) continue;
      const on = day(s.ends_at!);
      await tellSide(db, s, {
        subject: `The listing for ${s.address} ends on ${on}`,
        seller: `Your listing for ${s.address} ends on ${on}.${s.terms_freeze_at ? "" : " You can extend it on your dashboard."}`,
        agent: `The listing for ${s.address} ends on ${on}.${s.terms_freeze_at ? "" : " The seller can extend it."}`,
        key: `listing-ends:${s.ends_at!.slice(0, 10)}:${days}`,
      });
      out.reminded += 1;
    } catch (e) {
      out.failed += 1;
      console.error("listing period", s.property_id, e);
    }
  const waiting = states.filter((s) => s.live && s.admin_decides);
  if (waiting.length)
    for (const admin of await adminRecipients(db as never))
      await deliver(db as never, admin, {
        subject: "Older listings need your decision",
        message: `${waiting.length} live listing(s) are older than 180 days. They stay live until you decide.`,
        link: "/admin/properties",
        type: "listing_period",
        dedupeKey: `listing-overdue:${waiting.map((s) => s.property_id).sort().join(",").slice(0, 300)}`,
      });
  return out;
}
