/** Priority Rank through the server: the fee gives none, interest does, another home is given up only after the buyer agrees, and the order of holders. */
import { describe, expect, it, vi } from "vitest";
import { harness } from "./setup";
import { IDS, USERS, seedPod } from "./fixtures";

vi.mock("@/lib/pod.server", async () => {
  const { harness: h } = await import("./setup");
  return {
    fetchPodComposition: async (propertyId: string) => {
      const p = h.db.table("properties").find((x) => x.id === propertyId);
      const reserved = h.db.table("pod_reservations").filter((r) => r.property_id === propertyId && r.status === "reserved").length;
      return p ? { propertyId, totalShares: 8, retainedShares: 0, reservedShares: reserved, availableShares: 8 - reserved, hardLocked: !!p.hard_locked, listingStatus: p.listing_status, slots: [] } : null;
    },
  };
});

import { getMyCurrentRank, getMyInterest, indicateInterestFn } from "@/lib/priority-rank.functions";
import { createReservation, getMyPodDetails } from "@/lib/reservations.functions";
import { consequences, compareRanks, ranksByBuyer, type RankRow } from "@/lib/priority-rank";
import { endRanksAfterTerm } from "@/lib/priority-rank.server";
import { rankHolderRows } from "@/lib/ranked-holders.server";

const db = () => harness.db;
const A = "home-a";
const X = "home-x";
const active = () => db().table("property_priority_ranks").filter((r) => r.buyer_account_id === IDS.b1 && r.status === "active").map((r) => r.property_id);
const live = () => db().table("pod_reservations").filter((r) => r.buyer_account_id === IDS.b1 && r.status === "reserved").map((r) => r.property_id);
const release = (property: string, reason: string) =>
  db().table("property_priority_ranks").filter((r) => r.property_id === property && r.buyer_account_id === IDS.b1 && r.status === "active").forEach((r) => Object.assign(r, { status: "released", release_reason: reason }));
const rank = (property_id: string, buyer_account_id: string, ranked_at: string, over: Record<string, unknown> = {}) =>
  db().seed("property_priority_ranks", [{ property_id, buyer_account_id, seller_id: null, ranked_at, seq: db().table("property_priority_ranks").length + 1, status: "active", created_at: ranked_at, ...over }]);

/** The database functions, mirrored (tested for real in priority-rank-sql.test.ts). */
function mirror() {
  const leave = (ids: string[]) =>
    db().table("pod_reservations").filter((r) => ids.includes(r.id)).map((r) => {
      r.status = "withdrawn";
      release(r.property_id, "left_group");
      return { reservation_id: r.id, property_id: r.property_id, shares: 1 };
    });
  db().rpcResults.indicate_interest = (a: any) => {
    const left = leave(a._leave);
    for (const p of active()) release(p, "interest_in_another_home");
    rank(a._property, a._account, "2026-12-30T10:00:00.123Z");
    return { ok: true, reason: "ok", ranked_at: "2026-12-30T10:00:00.123Z", left };
  };
  db().rpcResults.reserve_share_and_leave = (a: any) => {
    const left = leave(a.p_leave);
    return { ...(db().rpcResults.reserve_share as any)(a), left };
  };
}

function seed(over: Record<string, unknown> = {}) {
  seedPod(db());
  db().table("properties").find((p) => p.id === IDS.property)!.listing_status = "active";
  const home = (id: string, address: string) => ({ id, address, city: "Cody", state: "WY", zip: "82414", seller_id: IDS.seller, listing_status: "forming", status: "listed", exit_type: "full_exit" });
  db().seed("properties", [{ ...home(A, "1 First St"), ...over }, home(X, "2 Second St")]);
  Object.assign(db().table("buyer_accounts").find((b) => b.id === IDS.b1)!, { tether_status: "tethered", golden_ticket_issued: true, enrollment_paid_at: "2026-12-01T00:00:00Z" });
  mirror();
  harness.userId = USERS.b1;
}
const interest = (propertyId: string, confirmedHomes: string[] = []) => indicateInterestFn({ data: { propertyId, confirmedHomes } });

describe("showing interest", () => {
  it("the fee gives no rank; the first interest does, and asking again keeps the time", async () => {
    seed();
    expect(await getMyInterest({ data: { propertyId: A } })).toEqual({ rankedAt: null, others: [] });
    expect(await getMyCurrentRank({})).toBeNull();
    expect(await interest(A)).toMatchObject({ ok: true, rankedAt: "2026-12-30T10:00:00.123Z" });
    expect(await interest(A)).toMatchObject({ ok: true, reason: "already", rankedAt: "2026-12-30T10:00:00.123Z" });
    expect(await getMyCurrentRank({})).toMatchObject({ propertyId: A, label: "1 First St, Cody, WY" });
    expect(db().audits("buyer.interest_indicated")).toHaveLength(1);
  });

  it("a second home needs a yes to what is given up, for the homes the buyer was shown", async () => {
    seed();
    await interest(A);
    const asked = await interest(X);
    expect(asked).toMatchObject({ ok: false, reason: "needs_confirmation", others: [{ propertyId: A, reservationId: null, locked: false }] });
    expect(consequences(asked.others)).toEqual(["Your Priority Rank in 1 First St, Cody, WY ends."]);
    expect(await interest(X, ["some-other-home"])).toMatchObject({ reason: "needs_confirmation" });
    expect(active()).toEqual([A]);
    expect(await interest(X, [A])).toMatchObject({ ok: true });
    expect(active()).toEqual([X]);
  });

  it("a share there counts as leaving that group, with the same steps as a withdrawal", async () => {
    seed();
    await createReservation({ data: { propertyId: A } });
    const asked = await interest(X);
    expect(consequences(asked.others)[0]).toContain("You leave the group for 1 First St, Cody, WY.");
    expect(live()).toContain(A);
    expect(await interest(X, [A])).toMatchObject({ ok: true });
    expect(live()).not.toContain(A);
    expect(db().audits("buyer.reservation_withdrawn")[0]!.metadata).toMatchObject({ cause: "joined_another_home" });
    expect(db().audits("substitution.pipeline_opened")).toHaveLength(1);
  });

  it("a full group can't be given up", async () => {
    seed({ listing_status: "system_lock" });
    db().seed("pod_reservations", [{ id: "mine", property_id: A, buyer_account_id: IDS.b1, shares_reserved: 1, status: "reserved" }]);
    const r = await interest(X, [A]);
    expect(r).toMatchObject({ ok: false, reason: "locked_in_group" });
    expect(r.message).toContain("can't leave");
    expect(await createReservation({ data: { propertyId: X, confirmedHomes: [A] } })).toMatchObject({ ok: false, reason: "locked_in_group" });
    expect(live()).toContain(A);
  });
});

describe("reserving", () => {
  it("asks first when the buyer has a place in another home, then moves them", async () => {
    seed();
    await createReservation({ data: { propertyId: A } });
    expect(await createReservation({ data: { propertyId: X } })).toMatchObject({ ok: false, reason: "needs_confirmation", otherHomes: [{ propertyId: A }] });
    expect(live()).not.toContain(X);
    expect(await createReservation({ data: { propertyId: X, confirmedHomes: [A] } })).toMatchObject({ ok: true });
    expect(live()).toContain(X);
    expect(live()).not.toContain(A);
  });

  it("the pod page shows the buyer's own times only", async () => {
    seed();
    await createReservation({ data: { propertyId: A } });
    db().seed("pod_reservations", [{ property_id: A, buyer_account_id: IDS.b2, shares_reserved: 1, status: "reserved", reserved_at: "2026-12-29T00:00:00Z" }]);
    Object.assign(db().table("pod_reservations").find((r) => r.property_id === A && r.buyer_account_id === IDS.b1)!, { reserved_at: "2026-12-28T00:00:00Z" });
    rank(A, IDS.b1, "2026-12-28T00:00:00.000Z");
    rank(A, IDS.b2, "2026-12-29T00:00:00.000Z");
    const pod = (await getMyPodDetails({ data: { propertyId: A } })) as any;
    expect(pod.rankedAt).toBe("2026-12-28T00:00:00.000Z");
    expect(pod.members.map((m: any) => m.reservedAt)).toEqual(["2026-12-28T00:00:00Z", null]);
    expect(JSON.stringify(pod)).not.toContain("2026-12-29");
  });
});

describe("the order of holders", () => {
  const holder = (buyer_account_id: string) => ({ holder_type: "buyer_account", buyer_account_id, seller_id: null, account_member_names: [buyer_account_id] });
  const order = async () => (await rankHolderRows(db() as never, A, [IDS.b1, IDS.b2, IDS.b3].map(holder))).map((h) => h.holderKey);

  it("is the rank in this home, not the date the fee was paid", async () => {
    seed();
    const paid = (id: string, at: string) => (db().table("buyer_accounts").find((b) => b.id === id)!.enrollment_paid_at = at);
    paid(IDS.b1, "2026-01-01T00:00:00Z");
    paid(IDS.b2, "2026-02-01T00:00:00Z");
    paid(IDS.b3, "2026-03-01T00:00:00Z");
    rank(X, IDS.b1, "2026-01-01T00:00:00Z"); // another home doesn't count
    rank(A, IDS.b3, "2026-12-01T10:00:00.100Z");
    rank(A, IDS.b2, "2026-12-01T10:00:00.101Z");
    expect(await order()).toEqual([IDS.b3, IDS.b2, IDS.b1]);
    rank(A, IDS.b1, "2026-12-01T10:00:00.101Z"); // the same millisecond: written later
    expect(await order()).toEqual([IDS.b3, IDS.b2, IDS.b1]);
  });

  it("someone who left is placed by the last rank they had, for a past date", () => {
    const r = (seq: number, status: RankRow["status"], ranked_at: string): RankRow => ({ seq, buyer_account_id: "b", seller_id: null, ranked_at, status, created_at: ranked_at });
    expect(ranksByBuyer([r(1, "released", "2026-01-01T00:00:00Z"), r(2, "transferred", "2026-02-01T00:00:00Z")]).get("b")!.seq).toBe(2);
    expect(ranksByBuyer([r(2, "active", "2026-01-01T00:00:00Z"), r(3, "released", "2026-02-01T00:00:00Z")]).get("b")!.seq).toBe(2);
    expect(compareRanks(r(1, "active", "2026-01-01T00:00:00.002Z"), r(2, "active", "2026-01-01T00:00:00.001Z"))).toBeGreaterThan(0);
  });
});

describe("after 12 months", () => {
  it("the buyer is told their rank ended, and held accounts are passed on to be left alone", async () => {
    seed();
    let args: any;
    db().rpcResults.end_ranks_after_term = (a: any) => ((args = a), [{ buyer_account_id: IDS.b1, property_id: A }]);
    expect(await endRanksAfterTerm(db() as never, { now: "2027-12-02T00:00:00Z", heldAccountIds: [IDS.b2] })).toBe(1);
    expect(args._skip).toEqual([IDS.b2]);
    expect(db().notificationsFor(USERS.b1).at(-1)!.message).toContain("Your Priority Rank in 1 First St, Cody, WY has ended too".replace("Your", "your"));
  });
});
