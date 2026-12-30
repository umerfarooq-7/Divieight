/** Reserving and withdrawing through the server, on top of reserve_share() (reservation-guard.sql). */
import { describe, expect, it, vi } from "vitest";
import { harness } from "./setup";
import { IDS, USERS, seedPod } from "./fixtures";

vi.mock("@/lib/pod.server", async () => {
  const { harness: h } = await import("./setup");
  return {
    fetchPodComposition: async (propertyId: string) => {
      const p = h.db.table("properties").find((x) => x.id === propertyId);
      if (!p) return null;
      const reserved = h.db.table("pod_reservations").filter((r) => r.property_id === propertyId && r.status === "reserved").length;
      // `stale`: what a request that read the page a moment earlier still sees.
      return { propertyId, totalShares: 8, retainedShares: 0, reservedShares: reserved, availableShares: p.stale ? 1 : 8 - reserved, hardLocked: !!p.hard_locked, listingStatus: p.listing_status, slots: [] };
    },
  };
});

import { checkReservationEligibility, createReservation, withdrawReservation } from "@/lib/reservations.functions";
import { listOversoldHomes } from "@/lib/hla.functions";

const db = () => harness.db;
const H = "home-1";
const buyer = () => db().table("buyer_accounts").find((b) => b.id === IDS.b1)!;
const active = () => db().table("pod_reservations").filter((r) => r.property_id === H && r.status === "reserved");
function seed(others: number, over: Record<string, unknown> = {}) {
  seedPod(db());
  // The home this buyer already has a share in has closed: until it does, they can join one group at a time (priority-rank.test.ts).
  db().table("properties").find((p) => p.id === IDS.property)!.listing_status = "active";
  db().seed("properties", [{ id: H, address: "1 Last St", city: "Cody", state: "WY", zip: "82414", seller_id: IDS.seller, listing_status: "forming", exit_type: "full_exit", ...over }]);
  db().seed("pod_reservations", Array.from({ length: others }, (_, i) => ({ id: `o${i}`, property_id: H, buyer_account_id: `other-${i}`, shares_reserved: 1, status: "reserved" })));
  Object.assign(buyer(), { tether_status: "tethered", golden_ticket_issued: true });
  harness.userId = USERS.b1;
}
const reserve = () => createReservation({ data: { propertyId: H } });

describe("reserving a share", () => {
  it("reserves, freezes the terms and records both", async () => {
    seed(0);
    expect(await reserve()).toMatchObject({ ok: true, systemLocked: false });
    expect(db().table("properties").find((p) => p.id === H)).toMatchObject({ hard_locked: true, listing_status: "forming" });
    expect(db().audits("pod.hard_locked")).toHaveLength(1);
    expect(db().audits("buyer.share_reserved")).toHaveLength(1);
  });

  it("the last share locks the pod", async () => {
    seed(7);
    expect(await reserve()).toMatchObject({ ok: true, systemLocked: true });
    expect(db().audits("pod.system_locked")).toHaveLength(1);
  });

  it("a buyer who comes second for the last share is told so, also when their page still showed it free", async () => {
    for (const stale of [false, true]) {
      db().tables.clear();
      seed(8, { stale });
      expect(await reserve()).toMatchObject({ ok: false, reason: "sold_out", message: "The last share was just taken." });
      expect(active()).toHaveLength(8);
    }
  });

  it("pressing twice makes one reservation", async () => {
    seed(0);
    await reserve();
    expect(await reserve()).toMatchObject({ ok: false, reason: "already_reserved" });
    expect(active()).toHaveLength(1);
  });

  it("needs a Golden Ticket, on the page and on the server", async () => {
    seed(0);
    buyer().golden_ticket_issued = false;
    expect(await checkReservationEligibility({ data: { propertyId: H } })).toMatchObject({ ok: false, reason: "no_golden_ticket" });
    expect(await reserve()).toMatchObject({ ok: false, reason: "no_golden_ticket" });
    expect(active()).toHaveLength(0);
  });

  it("a buyer withdraws their own reservation through the server, once", async () => {
    seed(0);
    const { reservationId } = await reserve();
    const leave = () => withdrawReservation({ data: { reservationId: reservationId! } });
    harness.userId = USERS.b2;
    expect(await leave()).toMatchObject({ ok: false, reason: "not_found" });
    harness.userId = USERS.b1;
    expect(await leave()).toMatchObject({ ok: true });
    expect(await leave()).toMatchObject({ ok: false, reason: "not_active" });
    expect(active()).toHaveLength(0);
  });
});

describe("homes over eight shares", () => {
  it("are listed for an admin only", async () => {
    seed(7, { exit_type: "hybrid_exit", retained_shares: 2 });
    expect(await listOversoldHomes({})).toEqual([]);
    harness.userId = USERS.admin;
    expect(await listOversoldHomes({})).toEqual([{ propertyId: H, label: "1 Last St, Cody, WY", taken: 9 }]);
  });
});
