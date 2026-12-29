/** Month 6, Prompt 9 and client change A7b, the app side: the Manager's flow around the database, recording payments made outside the platform, and the owner's view. */
import { describe, it, expect, beforeEach, vi } from "vitest";
import { existsSync, readFileSync } from "node:fs";
import { harness } from "./setup";
import { seedPod, USERS, IDS } from "./fixtures";
import * as dist from "@/lib/distributions.server";
import { DISTRIBUTION_STATUS_LABELS, distributionNoticeText, paymentRecordProblem, splitDistribution } from "@/lib/distributions";

const db = () => harness.db as any;
const A = IDS.property;
const FAR = new Date(Date.now() + 5000 * 3_600_000).toISOString();

type Pay = { id: string; distribution_id: string; property_id: string; holder_key: string; shares: number; amount_cents: number; status: string; sent_at: string | null; reversed_at: string | null };
let calls: Array<[string, Record<string, any>]> = [];

/** A tiny in-memory stand-in for the database functions, so the app's orchestration can be tested without Postgres. */
function wireRpc() {
  const d = db();
  const rec = (fn: string, a: Record<string, any>) => calls.push([fn, a]);
  d.rpcResults.distributable_cash = vi.fn(() => ({ cash_cents: 1_000_000, reserve_cents: 100_000, committed_cents: 0, distributable_cents: 900_000 }));
  d.rpcResults.create_distribution = vi.fn((a: any) => {
    rec("create_distribution", a);
    return "dist-new";
  });
  d.rpcResults.authorize_distribution = vi.fn((a: any) => {
    rec("authorize_distribution", a);
    return { status: "authorized" };
  });
  const state = (ev: any) => {
    const rows = (d.table("distribution_payments") as Pay[]).filter((r) => r.distribution_id === ev.id);
    const n = rows.filter((r) => r.status === "sent").length;
    return (ev.status = n === 0 ? "authorized" : n === rows.length ? "paid" : "partly_paid");
  };
  d.rpcResults.record_distribution_payments = vi.fn((a: any) => {
    rec("record_distribution_payments", a);
    const recorded = [];
    for (const k of a._holder_keys) {
      const p = (d.table("distribution_payments") as Pay[]).find((r) => r.distribution_id === a._id && r.holder_key === k)!;
      if (p.status === "sent") throw new Error("This payment is already recorded. Nothing was recorded twice.");
      p.status = "sent";
      const id = `rec-${d.table("distribution_payment_records").length + 1}`;
      d.table("distribution_payment_records").push({ id, payment_id: p.id, distribution_id: a._id, holder_key: k, amount_cents: p.amount_cents, paid_on: a._paid_on, method: a._method, reference: a._reference, note: a._note, recorded_at: new Date().toISOString(), reversed_at: null, reversal_reason: null });
      p.sent_at = `${a._paid_on}T00:00:00Z`;
      recorded.push({ record_id: id, holder_key: k, amount_cents: p.amount_cents });
    }
    return { status: state((d.table("distribution_events") as any[]).find((e) => e.id === a._id)), recorded };
  });
  d.rpcResults.reverse_distribution_payment = vi.fn((a: any) => {
    rec("reverse_distribution_payment", a);
    const r = (d.table("distribution_payment_records") as any[]).find((x) => x.id === a._record)!;
    r.reversed_at = new Date().toISOString();
    r.reversal_reason = a._reason;
    const p = (d.table("distribution_payments") as Pay[]).find((x) => x.id === r.payment_id)!;
    p.status = "pending";
    p.sent_at = null;
    return { status: state((d.table("distribution_events") as any[]).find((e) => e.id === r.distribution_id)), distribution_id: r.distribution_id, holder_key: r.holder_key, amount_cents: r.amount_cents };
  });
}

const payment = (id: string, holder: string, cents: number, status = "pending"): Pay => ({ id, distribution_id: "dist-1", property_id: A, holder_key: holder, shares: 1, amount_cents: cents, status, sent_at: null, reversed_at: null });
const notes = () => (db().table("notifications") as any[]).map((n) => ({ to: n.seller_id, type: n.type, message: n.message as string }));

beforeEach(() => {
  seedPod(db());
  calls = [];
  for (const [id, at] of [[IDS.b1, "2026-01-01T00:00:00Z"], [IDS.b2, "2026-02-01T00:00:00Z"]] as const) {
    const b = db().table("buyer_accounts").find((x: any) => x.id === id)!;
    b.priority_rank = null;
    b.priority_rank_timestamp = at;
  }
  db().seed("cap_table_entries", [
    { property_id: A, share_number: 1, holder_type: "buyer_account", buyer_account_id: IDS.b1, seller_id: null, acquisition_date: FAR, retention_lock_expires_at: FAR },
    { property_id: A, share_number: 2, holder_type: "buyer_account", buyer_account_id: IDS.b2, seller_id: null, acquisition_date: FAR, retention_lock_expires_at: FAR },
  ]);
  db().seed("cap_table_history", []);
  db().seed("distribution_events", [{ id: "dist-1", property_id: A, workflow: "payout", status: "authorized", total_cents: 100_001, total_amount: 1000.01, record_date: "2026-10-01", reason: "Q3 distribution", created_at: new Date().toISOString() }]);
  db().seed("distribution_payments", [payment("pay-1", IDS.b1, 50_001), payment("pay-2", IDS.b2, 50_000)]);
  db().seed("distribution_payment_records", []);
  wireRpc();
});

const PAID = { paidOn: "2026-12-01", method: "check", reference: "1001" };
const rec = (o: Partial<Parameters<typeof dist.recordDistributionPayments>[1]> = {}) => dist.recordDistributionPayments(db(), { userId: USERS.admin, distributionId: "dist-1", holderKeys: [IDS.b1, IDS.b2], ...PAID, ...o });

describe("initiating and previewing", () => {
  it("only the Manager previews or creates, and neither writes anything unless asked", async () => {
    const p = { propertyId: A, totalAmount: 1000.01, recordDate: "2026-10-01", reason: "Q3", method: "pro_rata" as const };
    await expect(dist.previewDistribution(db(), { userId: USERS.b1, ...p })).rejects.toThrow("Only the Manager");
    await expect(dist.createDistribution(db(), { userId: USERS.b1, ...p })).rejects.toThrow("Only the Manager");
    const r = await dist.previewDistribution(db(), { userId: USERS.admin, ...p });
    expect(db().rpcResults.create_distribution).not.toHaveBeenCalled();
    // 100001 cents over two equal holders: 50000 each, the leftover cent to rank 1.
    expect(r.lines.map((l) => [l.holderKey, l.amountCents])).toEqual([[IDS.b1, 50_001], [IDS.b2, 50_000]]);
    expect(r.holders.map((h) => h.holderKey)).toEqual([IDS.b1, IDS.b2]);
  });

  it("flags a total above the distributable cash, and asks nothing about anyone's bank", async () => {
    const base = { userId: USERS.admin, propertyId: A, recordDate: "2026-10-01", reason: "Q3", method: "pro_rata" as const };
    const r = await dist.previewDistribution(db(), { ...base, totalAmount: 1000 });
    expect(JSON.stringify(r)).not.toMatch(/last4|payout|held/i);
    expect(r.exceeds).toBe(false);
    expect(r.cash.distributableCents).toBe(900_000);
    expect((await dist.previewDistribution(db(), { ...base, totalAmount: 9000 })).exceeds).toBe(false); // exactly the distributable cash
    expect((await dist.previewDistribution(db(), { ...base, totalAmount: 9000.01 })).exceeds).toBe(true);
  });

  it("uses the holders on the RECORD DATE: a share that moved afterwards still counts for its old holder", async () => {
    // Share 2 went from buyer 2 to buyer 3 on 2026-10-15; the record date is 2026-10-01.
    db().table("cap_table_entries")[1].buyer_account_id = IDS.b3;
    db().seed("cap_table_history", [{ property_id: A, share_number: 2, from_holder_type: "buyer_account", from_buyer_account_id: IDS.b2, from_seller_id: null, changed_at: "2026-10-15T12:00:00Z" }]);
    const base = { userId: USERS.admin, propertyId: A, totalAmount: 1000, reason: "Q3", method: "pro_rata" as const };
    expect((await dist.previewDistribution(db(), { ...base, recordDate: "2026-10-01" })).lines.map((l) => l.holderKey)).toEqual([IDS.b1, IDS.b2]);
    expect((await dist.previewDistribution(db(), { ...base, recordDate: "2026-10-20" })).lines.map((l) => l.holderKey)).toEqual([IDS.b1, IDS.b3]);
  });

  it("creating passes the cents, the lines (rounded down, the leftover to rank 1) and an override with its section to the database", async () => {
    await dist.createDistribution(db(), { userId: USERS.admin, propertyId: A, totalAmount: 1000.01, recordDate: "2026-10-01", reason: " Q3 ", method: "pro_rata" });
    const a = calls.find(([f]) => f === "create_distribution")![1];
    expect(a).toMatchObject({ _total_cents: 100_001, _split_method: "pro_rata", _override: null, _actor: USERS.admin, _record_date: "2026-10-01" });
    expect(a._lines.map((l: any) => [l.holder_key, l.amount])).toEqual([[IDS.b1, 500.01], [IDS.b2, 500]]);
    calls = [];
    await dist.createDistribution(db(), { userId: USERS.admin, propertyId: A, totalAmount: 1000, recordDate: "2026-10-01", reason: "OA", method: "oa_override", percents: { [IDS.b1]: 70, [IDS.b2]: 30 }, oaSection: "OA 6.2" });
    const o = calls.find(([f]) => f === "create_distribution")![1];
    expect(o._override).toEqual({ percents: { [IDS.b1]: 70, [IDS.b2]: 30 }, oa_section: "OA 6.2" });
    expect(o._lines.map((l: any) => l.amount)).toEqual([700, 300]);
  });

  it("checks an override before the database is asked", async () => {
    const base = { userId: USERS.admin, propertyId: A, totalAmount: 1000, recordDate: "2026-10-01", reason: "OA", method: "oa_override" as const };
    await expect(dist.createDistribution(db(), { ...base, percents: { [IDS.b1]: 70, [IDS.b2]: 30 }, oaSection: " " })).rejects.toThrow("Name the Operating Agreement section");
    await expect(dist.createDistribution(db(), { ...base, percents: { [IDS.b1]: 70, [IDS.b2]: 20 }, oaSection: "OA 6.2" })).rejects.toThrow("exactly 100");
    await expect(dist.createDistribution(db(), { ...base, percents: { [IDS.b1]: 100 }, oaSection: "OA 6.2" })).rejects.toThrow("doesn't cover every current holder");
    await expect(dist.createDistribution(db(), { ...base, totalAmount: 10.005, percents: { [IDS.b1]: 70, [IDS.b2]: 30 }, oaSection: "OA 6.2" })).rejects.toThrow("two decimal");
    expect(db().rpcResults.create_distribution).not.toHaveBeenCalled();
  });

  it("the pure split is the Prompt 8 rule: down to the cent, leftover cents to rank 1", () => {
    const holders = [{ holderKey: "a", shares: 1, rank: 1 }, { holderKey: "b", shares: 1, rank: 2 }, { holderKey: "c", shares: 1, rank: 3 }];
    const lines = splitDistribution({ totalCents: 100, holders, method: "pro_rata" });
    expect(lines.map((l) => Math.round(l.amount * 100))).toEqual([34, 33, 33]);
  });
});

describe("authorizing with a typed signature", () => {
  it("the signature must be the Manager's own full name, checked on the server, before the database is asked", async () => {
    const p = { userId: USERS.admin, distributionId: "dist-1", managerName: "Mark Manager" };
    await expect(dist.authorizeDistribution(db(), { ...p, signedName: "Somebody Else" })).rejects.toThrow("full legal name");
    await expect(dist.authorizeDistribution(db(), { ...p, signedName: "  " })).rejects.toThrow("full legal name");
    await expect(dist.authorizeDistribution(db(), { ...p, signedName: "Mark Manager", managerName: null })).rejects.toThrow("full legal name");
    await expect(dist.authorizeDistribution(db(), { ...p, userId: USERS.b1, signedName: "Mark Manager" })).rejects.toThrow("Only the Manager");
    expect(db().rpcResults.authorize_distribution).not.toHaveBeenCalled();
  });

  it("authorizing tells each owner their own amount, from the record, once", async () => {
    db().seed("distribution_payments", [payment("pay-1", IDS.b1, 50_001), payment("pay-2", IDS.b2, 50_000)]);
    await dist.authorizeDistribution(db(), { userId: USERS.admin, distributionId: "dist-1", signedName: "mark manager", managerName: "Mark Manager" });
    expect(db().rpcResults.authorize_distribution).toHaveBeenCalledWith(expect.objectContaining({ _signed_name: "mark manager", _actor: USERS.admin }));
    const n = notes().filter((x) => x.type === "distribution_event");
    expect(n.map((x) => x.to).sort()).toEqual([USERS.b1, USERS.b2].sort());
    expect(n.find((x) => x.to === USERS.b1)!.message).toContain("$500.01");
    expect(n.find((x) => x.to === USERS.b2)!.message).toContain("$500.00");
    expect(n[0]!.message).toContain("$1,000.01");
    await dist.authorizeDistribution(db(), { userId: USERS.admin, distributionId: "dist-1", signedName: "Mark Manager", managerName: "Mark Manager" });
    expect(notes().filter((x) => x.type === "distribution_event")).toHaveLength(2); // the dedupe key: one notice per owner
  });

  it("a distribution that is no longer a draft can't be authorized again", async () => {
    db().rpcResults.authorize_distribution = () => ({ status: "not_draft", current: "executed" });
    await expect(dist.authorizeDistribution(db(), { userId: USERS.admin, distributionId: "dist-1", signedName: "Mark Manager", managerName: "Mark Manager" })).rejects.toThrow("executed");
  });

  it("the notice text is made from the record", () => {
    const text = distributionNoticeText({ totalCents: 100_001, recordDate: "2026-10-01", reason: "Q3", status: "authorized" }, { amountCents: 50_001, shares: 1 });
    expect(text).toContain("$1,000.01");
    expect(text).toContain("$500.01");
    expect(text).toContain("record date 2026-10-01");
    expect(text).toContain("Reason: Q3");
    expect(text).toContain("The Manager pays it from the LLC's bank account");
    expect(text).not.toMatch(/payout|ACH|divieight/);
  });
});

describe("recording what the Manager paid", () => {
  it("records each owner with the date, method and reference, moves the status, and tells the owner the date", async () => {
    expect(await rec({ holderKeys: [IDS.b1], note: " By post " })).toEqual({ status: "partly_paid", recorded: 1 });
    expect(calls.at(-1)).toEqual(["record_distribution_payments", expect.objectContaining({ _id: "dist-1", _holder_keys: [IDS.b1], _paid_on: "2026-12-01", _method: "check", _reference: "1001", _note: "By post", _actor: USERS.admin })]);
    const n = notes().filter((x) => x.message.includes("recorded as paid on 2026-12-01 by check"));
    expect(n.map((x) => x.to)).toEqual([USERS.b1]);
    expect(n[0]!.message).toContain("$500.01");
    expect(n[0]!.message).toContain("The Manager paid it from the LLC's bank account");
    expect(await rec({ holderKeys: [IDS.b2], method: "ach" })).toEqual({ status: "paid", recorded: 1 });
  });

  it("all owners at once, and a second click records nothing and tells no one twice", async () => {
    expect(await rec()).toEqual({ status: "paid", recorded: 2 });
    await expect(rec()).rejects.toThrow("already recorded");
    expect(db().table("distribution_payment_records")).toHaveLength(2);
    expect(notes()).toHaveLength(2);
  });

  it("only the Manager, a real date that isn't in the future, a known method, a reference, and someone to record", async () => {
    await expect(rec({ userId: USERS.b1 })).rejects.toThrow("Only the Manager");
    await expect(rec({ paidOn: "2999-01-01" })).rejects.toThrow("future");
    await expect(rec({ paidOn: "" })).rejects.toThrow("date it was paid");
    await expect(rec({ method: "cash" })).rejects.toThrow("check, ACH, wire or other");
    await expect(rec({ method: "toString" })).rejects.toThrow("check, ACH, wire or other");
    await expect(rec({ reference: "  " })).rejects.toThrow("reference");
    await expect(rec({ holderKeys: [] })).rejects.toThrow("who was paid");
    expect(calls).toHaveLength(0);
    expect(paymentRecordProblem({ ...PAID, today: "2026-12-01" })).toBeNull();
  });

  it("a wrong record is reversed with a reason, the owner is told, and the board keeps it", async () => {
    await rec();
    await expect(dist.reverseDistributionPayment(db(), { userId: USERS.b1, recordId: "rec-1", reason: "x" })).rejects.toThrow("Only the Manager");
    await expect(dist.reverseDistributionPayment(db(), { userId: USERS.admin, recordId: "rec-1", reason: " " })).rejects.toThrow("Say why");
    expect(await dist.reverseDistributionPayment(db(), { userId: USERS.admin, recordId: "rec-1", reason: "Wrong check" })).toEqual({ status: "partly_paid" });
    expect(notes().find((n) => n.to === USERS.b1 && n.message.includes("was reversed"))!.message).toContain("Reason: Wrong check");
    const board = await dist.distributionBoard(db(), USERS.admin, null);
    const pay = board.events[0]!.payments.find((p) => p.holderKey === IDS.b1)!;
    expect(pay).toMatchObject({ status: "pending", paidOn: null, record: null, reversed: [{ id: "rec-1", reference: "1001", reason: "Wrong check" }] });
    expect(board.events[0]!.payments.find((p) => p.holderKey === IDS.b2)).toMatchObject({ paidOn: "2026-12-01", record: { id: "rec-2", method: "check", reference: "1001" } });
  });
});

describe("what the owner sees", () => {
  it("their own payment on each distribution, never another member's amount", async () => {
    await rec({ holderKeys: [IDS.b1], note: "private note" });
    const r = await dist.ownerDistributions(db(), { userId: USERS.b1, propertyId: A });
    expect(r.allowed).toBe(true);
    if (!r.allowed) return;
    expect(r.distributions).toHaveLength(1);
    expect(r.distributions[0]).toMatchObject({ amountCents: 50_001, status: "sent", paidOn: "2026-12-01", recordDate: "2026-10-01", reason: "Q3 distribution" });
    expect(JSON.stringify(r)).not.toMatch(/private note|1001|last4|payout/);
    const other = await dist.ownerDistributions(db(), { userId: USERS.b2, propertyId: A });
    if (!other.allowed) throw new Error("expected allowed");
    expect(other.distributions[0]).toMatchObject({ amountCents: 50_000, status: "pending", paidOn: null });
    expect(await dist.ownerDistributions(db(), { userId: "u-nobody", propertyId: A })).toEqual({ allowed: false });
  });
});

describe("what does not block, and the wiring", () => {
  it("the Manager's side never looks at the Retention Lock or an overdue expense", () => {
    const code = readFileSync("src/lib/distributions.server.ts", "utf8")
      .split("\n")
      .filter((l) => !l.trim().startsWith("//") && !l.trim().startsWith("*") && !l.trim().startsWith("/*"))
      .join("\n");
    expect(code).not.toMatch(/retention_lock|overdue|expense_allocations|capital_call/i);
  });

  it("the screens carry the steps the Manager and the owner need", () => {
    const admin = readFileSync("src/routes/admin.distributions.tsx", "utf8");
    for (const label of ["Preview each owner's amount", "Sign and authorize", "Record payment", "Reverse record", "Date paid", "Reference", "Void and make a corrected one", "Save reserve"]) expect(admin, label).toContain(label);
    const owner = readFileSync("src/routes/owner.properties.$propertyId.distributions.tsx", "utf8");
    expect(owner).toContain("Paid on");
    for (const src of [admin, owner]) expect(src).not.toMatch(/routing|account number|payout method|simulated|Execute: pay/i);
    // The code that pretended to send money is gone.
    expect(existsSync("src/lib/disbursement-adapters")).toBe(false);
    expect(Object.keys(dist)).not.toEqual(expect.arrayContaining(["savePayoutMethod"]));
    expect(DISTRIBUTION_STATUS_LABELS).toMatchObject({ draft: "Draft", authorized: "Authorized", partly_paid: "Partly paid", paid: "Paid", voided: "Voided", executed: "Executed" });
    expect(readFileSync("src/components/owner/OwnerSidebar.tsx", "utf8")).toContain("/distributions");
  });
});
