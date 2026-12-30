/** Who is told what about a listing's period, and what the hourly job does. The rules themselves: listing-lifecycle-sql.test.ts. */
import { beforeEach, describe, expect, it } from "vitest";
import { harness } from "./setup";
import { reminderDue, withdrawChoice } from "@/lib/listing-lifecycle";
import { runListingPeriods, tellNoticeVoid } from "@/lib/listing-lifecycle.server";
import { decideListingPeriod, reportMyOutsideSale, withdrawMyListing } from "@/lib/listing-lifecycle.functions";

const NOW = new Date("2026-06-01T12:00:00Z");
const inDays = (n: number) => new Date(NOW.getTime() + n * 86_400_000).toISOString();
let state: Record<string, unknown>;
let calls: Array<[string, Record<string, unknown>]>;
const messages = (user: string) => harness.db.table("notifications").filter((n) => n.seller_id === user).map((n) => String(n.message));
const end = (reason: string) => Object.assign(state, { live: false, ended_at: NOW.toISOString(), end_reason: reason, ended_buyers: ["b1", "b2"] });

beforeEach(() => {
  state = {
    property_id: "h", seller_id: "seller", agent_id: "a1", address: "9 Ranch Rd", city: "Lusk", status: "listed", live: true, published_at: inDays(-100), ends_at: inDays(80), admin_decides: false, terms_freeze_at: null,
    offer_presented: false, committed: 0, can_extend: true, notice_effective_at: null, notice_void_at: null, notice_void_told_at: null, ended_at: null, end_reason: null, ended_buyers: [], end_told_at: null,
  };
  calls = [];
  const db = harness.db;
  db.seed("agents", [{ id: "a1", auth_user_id: "agent" }]);
  db.seed("sellers", [{ id: "seller", email: "s@t.invalid" }]);
  db.seed("user_roles", [{ user_id: "admin", role: "admin" }]);
  db.seed("buyer_accounts", [{ id: "b1", auth_user_id: "buyer1" }, { id: "b2", auth_user_id: "buyer2" }]);
  const answers: Record<string, () => unknown> = {
    has_role: () => harness.userId === "admin",
    listing_period_state: () => ({ ...state }),
    listing_period_states: () => (state.live || (state.ended_at && !state.end_told_at) ? [{ ...state }] : []),
    end_listing_if_due: () => (end(state.notice_effective_at ? "withdrawn" : "period_ended"), { ended: true }),
    withdraw_listing: () => (state.terms_freeze_at ? ((state.notice_effective_at = inDays(14)), { ended: false, notice_effective_at: inDays(14) }) : (end("withdrawn"), { ended: true })),
    report_outside_sale: () => (end("sold_elsewhere"), { ended: true }),
    admin_decide_listing: () => (end("no_closing"), { ended: true }),
    mark_listing_end_told: () => void (state.end_told_at = NOW.toISOString()),
    mark_notice_void_told: () => !!(state.notice_void_told_at = NOW.toISOString()),
  };
  (db as any).rpc = async (fn: string, args: Record<string, unknown>) => {
    calls.push([fn, args]);
    return answers[fn] ? { data: answers[fn]!(), error: null } : { data: null, error: { message: `no ${fn}` } };
  };
});
const run = (now = NOW) => runListingPeriods(harness.db as never, now);

describe("the hourly job", () => {
  it("leaves a listing alone before its time", async () => {
    expect(await run()).toEqual({ ended: 0, reminded: 0, failed: 0 });
    expect(harness.db.table("notifications")).toHaveLength(0);
  });

  it("reminds the seller and the Listing Agent before the end, not the buyers", async () => {
    state.ends_at = inDays(29);
    expect((await run()).reminded).toBe(1);
    expect(messages("seller")[0]).toMatch(/ends on June 30, 2026.*extend/);
    expect(messages("agent")[0]).toMatch(/ends on June 30, 2026/);
    expect(messages("buyer1")).toEqual([]);
    expect([31, 30, 8, 7, 0].map((d) => reminderDue(inDays(d), NOW))).toEqual([null, 30, 30, 7, null]);
  });

  it("says nothing about extending after Terms Freeze", async () => {
    Object.assign(state, { ends_at: inDays(5), terms_freeze_at: inDays(-80) });
    await run();
    expect(messages("seller")[0]).not.toMatch(/extend/);
  });

  it.each([["period_ended", {}], ["withdrawn", { notice_effective_at: inDays(0) }]])("when it ends (%s), buyers hear only that it has ended", async (_why, over) => {
    Object.assign(state, { ends_at: inDays(0) }, over);
    expect((await run()).ended).toBe(1);
    for (const b of ["buyer1", "buyer2"]) {
      expect(messages(b)).toHaveLength(1);
      expect(messages(b)[0]).toMatch(/The listing for 9 Ranch Rd has ended/);
      expect(messages(b)[0]).not.toMatch(/withdr|period|expired|sold|seller|180|purchase/i);
    }
    expect(messages("seller")).toHaveLength(1);
    // Told: the next run says nothing.
    await run();
    expect(messages("buyer1")).toHaveLength(1);
  });

  it("tells everybody later when it stopped halfway", async () => {
    end("withdrawn");
    await run();
    expect(messages("buyer1")).toHaveLength(1);
    expect(state.end_told_at).toBeTruthy();
  });

  it("never ends an older listing itself: it tells the admin", async () => {
    Object.assign(state, { admin_decides: true, ends_at: inDays(-20) });
    expect((await run()).ended).toBe(0);
    expect(calls.some(([fn]) => fn === "end_listing_if_due")).toBe(false);
    expect(messages("admin")[0]).toMatch(/1 live listing/);
    expect(messages("seller")).toEqual([]);
  });

  it("reports a missing SQL file and does not stop the job it runs in", async () => {
    (harness.db as any).rpc = async () => ({ data: null, error: { code: "PGRST202", message: "x" } });
    expect((await run()).failed).toBe(1);
  });
});

describe("the seller", () => {
  it("what the withdraw button does depends on Terms Freeze and four shares", () => {
    const p = { termsFreezeAt: null, offerPresented: false, committed: 0, noticeEffectiveAt: null };
    expect(withdrawChoice(p)).toBe("now");
    expect(withdrawChoice({ ...p, termsFreezeAt: "x", committed: 3 })).toBe("notice");
    expect(withdrawChoice({ ...p, termsFreezeAt: "x", committed: 4 })).toBe("refused");
    expect(withdrawChoice({ ...p, termsFreezeAt: "x", committed: 3, noticeEffectiveAt: "x" })).toBe("running");
  });

  it("gives notice: the buyers are not told yet", async () => {
    harness.userId = "seller";
    state.terms_freeze_at = inDays(-5);
    expect(await withdrawMyListing({ data: { propertyId: "h" } })).toMatchObject({ ended: false });
    expect(messages("agent")[0]).toMatch(/gave notice/);
    expect(messages("buyer1")).toEqual([]);
  });

  it("the database is asked as the person who is signed in", async () => {
    harness.userId = "seller";
    await reportMyOutsideSale({ data: { propertyId: "h", contractOn: "2026-05-30" } });
    expect(calls.find(([fn]) => fn === "report_outside_sale")![1]).toEqual({ _property_id: "h", _actor: "seller", _contract_on: "2026-05-30" });
    expect(messages("buyer1")[0]).not.toMatch(/sale|sold/i);
    await expect(async () => reportMyOutsideSale({ data: { propertyId: "h", contractOn: "yesterday" } })).rejects.toThrow(/day you signed/);
  });

  it("is told once that a fourth share made the notice void", async () => {
    Object.assign(state, { notice_void_at: NOW.toISOString() });
    await tellNoticeVoid(harness.db as never, "h");
    await tellNoticeVoid(harness.db as never, "h");
    expect(messages("seller")).toHaveLength(1);
    expect(messages("seller")[0]).toMatch(/no effect/);
  });

  it("only an admin decides", async () => {
    harness.userId = "seller";
    await expect(decideListingPeriod({ data: { propertyId: "h", decision: "end" } })).rejects.toThrow(/Not authorized/);
    harness.userId = "admin";
    expect((await decideListingPeriod({ data: { propertyId: "h", decision: "no_closing" } })).message).toMatch(/ended/);
  });
});
