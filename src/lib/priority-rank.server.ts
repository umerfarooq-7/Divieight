/** Priority Rank on the server: what a buyer would give up, and showing interest in a home. The rules and the time are the database's (property-priority-rank.sql). */
import { lockedText, type OtherHome } from "@/lib/priority-rank";

type Db = { from: (t: string) => any; rpc?: (fn: string, args: Record<string, unknown>) => PromiseLike<{ data: any; error: { message: string } | null }> };

const OPEN = ["forming", "system_lock", "closing_ready"];

/** Homes, other than this one, where the buyer has a rank or a reserved share and the group hasn't closed yet. */
export async function otherHomes(db: Db, accountId: string, propertyId: string): Promise<OtherHome[]> {
  const { data: ranks } = await db.from("property_priority_ranks").select("property_id").eq("buyer_account_id", accountId).eq("status", "active");
  const { data: held } = await db.from("pod_reservations").select("id, property_id").eq("buyer_account_id", accountId).eq("status", "reserved");
  const reservation = new Map(((held ?? []) as Array<{ id: string; property_id: string }>).map((r) => [r.property_id, r.id]));
  const ids = [...new Set([...reservation.keys(), ...((ranks ?? []) as Array<{ property_id: string }>).map((r) => r.property_id)])].filter((id) => id !== propertyId);
  if (!ids.length) return [];
  const { data: homes } = await db.from("properties").select("id, address, city, state, listing_status").in("id", ids);
  return ((homes ?? []) as Array<{ id: string; address: string; city: string; state: string; listing_status: string | null }>)
    .filter((p) => OPEN.includes(p.listing_status ?? "forming"))
    .map((p) => {
      const reservationId = reservation.get(p.id) ?? null;
      return {
        propertyId: p.id,
        label: [p.address, p.city, p.state].filter(Boolean).join(", "),
        reservationId,
        locked: reservationId !== null && (p.listing_status ?? "forming") !== "forming",
      };
    });
}

/** Stops until the buyer has seen, and agreed to, every home they would give up. A full group can't be given up. */
export function leaveProblem(others: OtherHome[], confirmedHomes: string[]): { reason: "locked_in_group" | "needs_confirmation"; message: string | null } | null {
  const locked = others.find((h) => h.locked);
  if (locked) return { reason: "locked_in_group", message: lockedText(locked) };
  if (others.some((h) => !confirmedHomes.includes(h.propertyId))) return { reason: "needs_confirmation", message: null };
  return null;
}

export const reservationsToLeave = (others: OtherHome[]): string[] => others.flatMap((h) => (h.reservationId ? [h.reservationId] : []));

/** The buyer's own rank time in a home, or null. Never anyone else's. */
export async function ownRankTime(db: Db, accountId: string, propertyId: string): Promise<string | null> {
  const { data } = await db.from("property_priority_ranks").select("ranked_at").eq("buyer_account_id", accountId).eq("property_id", propertyId).eq("status", "active").maybeSingle();
  return (data?.ranked_at as string | undefined) ?? null;
}

export interface InterestResult {
  ok: boolean;
  reason: "ok" | "already" | "no_buyer_account" | "not_enrolled" | "not_open" | "needs_confirmation" | "locked_in_group" | "error";
  message: string | null;
  rankedAt: string | null;
  others: OtherHome[];
}

const MESSAGES: Partial<Record<InterestResult["reason"], string>> = {
  no_buyer_account: "Create a buyer account first.",
  not_enrolled: "Pay the Platform Enrollment Fee first. Your enrollment lasts 12 months from the payment.",
  not_open: "This home isn't open for new buyers right now.",
  error: "We couldn't save your interest. Please try again.",
};

export async function indicateInterest(db: Db, params: { userId: string; accountId: string | null; propertyId: string; confirmedHomes: string[] }): Promise<InterestResult> {
  const result = (reason: InterestResult["reason"], o: Partial<InterestResult> = {}): InterestResult => ({ ok: false, reason, message: MESSAGES[reason] ?? null, rankedAt: null, others: [], ...o });
  if (!params.accountId) return result("no_buyer_account");
  const own = await ownRankTime(db, params.accountId, params.propertyId);
  if (own) return result("already", { ok: true, rankedAt: own });
  const others = await otherHomes(db, params.accountId, params.propertyId);
  const problem = leaveProblem(others, params.confirmedHomes);
  if (problem) return result(problem.reason, { message: problem.message, others });

  const { data, error } = await db.rpc!("indicate_interest", { _property: params.propertyId, _account: params.accountId, _leave: reservationsToLeave(others) });
  if (error || !data) {
    if (error) console.error("indicate_interest failed", error);
    return result("error");
  }
  if (!data.ok) return result(data.reason);
  await db.from("audit_log").insert({
    actor_id: params.userId, actor_type: "buyer", action_type: "buyer.interest_indicated", entity_type: "property", entity_id: params.propertyId,
    metadata: { buyer_account_id: params.accountId, gave_up: others.map((h) => h.propertyId) },
  });
  await afterGroupsLeft(db, params.userId, data.left);
  // An older bank check is made again. The interest and its rank stay whatever the answer is: a share is reserved only with a current check.
  const { data: vetted } = await db.from("buyer_accounts").select("golden_ticket_issued").eq("id", params.accountId).maybeSingle();
  if (vetted?.golden_ticket_issued) {
    const { backgroundBankCheck } = await import("@/lib/bank-check.server");
    await backgroundBankCheck(db, { accountId: params.accountId, propertyId: params.propertyId, reason: "interest", what: "You showed interest in a home. You need a current bank check before you can reserve a share." });
  }
  return result(data.reason, { ok: true, rankedAt: data.ranked_at });
}

/** The same steps as after a withdrawal, for each group the database just took the buyer out of. */
export async function afterGroupsLeft(db: Db, userId: string, left: unknown) {
  const { afterGroupLeft } = await import("@/lib/leave-group.server");
  for (const l of (Array.isArray(left) ? left : []) as Array<{ reservation_id: string; property_id: string; shares: number }>)
    await afterGroupLeft(db, { userId, reservationId: l.reservation_id, propertyId: l.property_id, shares: l.shares, cause: "joined_another_home" });
}

/** The home the buyer has a rank in now, for their dashboard. */
export async function currentRank(db: Db, accountId: string): Promise<{ propertyId: string; label: string; rankedAt: string } | null> {
  const [home] = await otherHomes(db, accountId, "");
  if (!home) return null;
  const rankedAt = await ownRankTime(db, accountId, home.propertyId);
  return rankedAt ? { propertyId: home.propertyId, label: home.label, rankedAt } : null;
}

/** Ends the ranks of accounts whose 12 months are over, and tells them. Held accounts are left alone. */
export async function endRanksAfterTerm(db: Db, params: { now: string; heldAccountIds: string[] }): Promise<number> {
  const { data, error } = await db.rpc!("end_ranks_after_term", { _now: params.now, _skip: params.heldAccountIds });
  if (error) {
    console.error("end_ranks_after_term failed", error);
    return 0;
  }
  const ended = (data ?? []) as Array<{ buyer_account_id: string; property_id: string }>;
  for (const e of ended) {
    const { data: account } = await db.from("buyer_accounts").select("auth_user_id").eq("id", e.buyer_account_id).maybeSingle();
    const { data: home } = await db.from("properties").select("address, city, state").eq("id", e.property_id).maybeSingle();
    if (!account) continue;
    const { accountPeople } = await import("@/lib/property-members.server");
    const people = await accountPeople(db as never, account.auth_user_id);
    const logins = people.length ? people.map((p) => p.authUserId) : [account.auth_user_id];
    const message = `Your 12-month enrollment has ended, so your Priority Rank in ${home ? [home.address, home.city, home.state].filter(Boolean).join(", ") : "your home"} has ended too.`;
    await db.from("notifications").insert(logins.map((seller_id) => ({ seller_id, message, type: "priority_rank_ended" })));
  }
  return ended.length;
}
