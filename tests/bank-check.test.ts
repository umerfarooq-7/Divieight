/** The 30-day bank check (PRA 2.1): when it is made again, what it compares, who hears about it, and that no amount is kept. The database side: bank-check-sql.test.ts. */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { harness } from "./setup";
import { IDS, USERS, seedPod } from "./fixtures";
import { setBankCheckProviderForTesting, type BankCheckAnswer, type BankCheckQuestion } from "@/lib/bank-check-provider";
import { BANK_CHECK_MESSAGES, isCurrent } from "@/lib/bank-check";
import { assertOfferBankCheck, backgroundBankCheck, bankCheckState, closingBankCheck, ensureBankCheck, retryClosingBankChecks, runBankCheck } from "@/lib/bank-check.server";
import { retryBankCheckFn, submitLiquidityDocumentsFn } from "@/lib/buyer-status.functions";

const db = () => harness.db as never;
const table = (t: string) => harness.db.table(t);
const daysAgo = (d: number) => new Date(Date.now() - d * 86_400_000).toISOString();
let asked: BankCheckQuestion[];
let answer: () => BankCheckAnswer;
const yes = (): BankCheckAnswer => ({ result: "yes", reference: "ref-1" });
const no = (): BankCheckAnswer => ({ result: "no", reference: "ref-2" });
const down = (): BankCheckAnswer => {
  throw new Error("balance 123456 could not be read");
};
const seedCheck = (days: number, over: Record<string, unknown> = {}) => harness.db.seed("bank_checks", [{ id: `c${table("bank_checks").length}`, buyer_account_id: IDS.b1, reason: "vetting", result: "yes", checked_at: daysAgo(days), ...over }]);
const join = { accountId: IDS.b1, reason: "join" as const, propertyId: IDS.property };
const messages = (user: string) => table("notifications").filter((n) => n.seller_id === user);

beforeEach(() => {
  seedPod(harness.db);
  Object.assign(table("buyer_accounts").find((b) => b.id === IDS.b1)!, { target_budget: 100_000, golden_ticket_issued: true, liquidity_status: "verified", enrollment_paid_at: daysAgo(60) });
  asked = [];
  answer = yes;
  setBankCheckProviderForTesting({ name: "test", check: async (q) => (asked.push(q), answer()) });
});

describe("when a check is made", () => {
  it("29 days: it still counts; 31 days: it is made again", async () => {
    seedCheck(29);
    expect(await ensureBankCheck(db(), join)).toBe("yes");
    expect(asked).toHaveLength(0);
    table("bank_checks")[0].checked_at = daysAgo(31);
    expect(await ensureBankCheck(db(), join)).toBe("yes");
    expect(asked).toHaveLength(1);
    expect(asked[0].needed).toBe(120_000);
    const now = new Date();
    expect([30, 30.01].map((d) => isCurrent(new Date(now.getTime() - d * 86_400_000).toISOString(), now))).toEqual([true, false]);
  });

  it("a buyer without a date is checked at the next step, and nothing says so before", async () => {
    expect(await ensureBankCheck(db(), join)).toBe("yes");
    expect(asked).toHaveLength(1);
    expect(messages(USERS.b1)).toHaveLength(0);
  });

  it("after a no it is asked again, not remembered", async () => {
    seedCheck(1, { result: "no" });
    expect(await ensureBankCheck(db(), join)).toBe("yes");
    expect(asked).toHaveLength(1);
  });

  it("an approved document review counts from its day", async () => {
    seedCheck(50);
    seedCheck(2, { reason: "manual_review" });
    expect(await ensureBankCheck(db(), join)).toBe("yes");
    expect(asked).toHaveLength(0);
  });
});

describe("offers", () => {
  const request = { id: "req-1", buyer_account_id: IDS.b1, property_id: IDS.property, action_type: "offer_tender", created_at: daysAgo(1) };

  it("always need their own check, also when the last one is from yesterday", async () => {
    seedCheck(1);
    await assertOfferBankCheck(db(), request);
    expect(asked).toHaveLength(1);
    // The same request is not checked twice when the second member confirms.
    await assertOfferBankCheck(db(), request);
    expect(asked).toHaveLength(1);
    await assertOfferBankCheck(db(), { ...request, id: "req-2" });
    expect(asked).toHaveLength(2);
  });

  it("a no, a lost connection and a provider that is down each stop the confirmation with their own words", async () => {
    answer = no;
    await expect(assertOfferBankCheck(db(), request)).rejects.toThrow(BANK_CHECK_MESSAGES.no);
    answer = () => ({ result: "reconnect" });
    await expect(assertOfferBankCheck(db(), request)).rejects.toThrow(BANK_CHECK_MESSAGES.reconnect);
    answer = down;
    await expect(assertOfferBankCheck(db(), request)).rejects.toThrow("We couldn't check right now");
    answer = yes;
    await assertOfferBankCheck(db(), request);
  });

  it("statements approved after the request count; a contingency waiver is not an offer", async () => {
    answer = no;
    seedCheck(0, { reason: "manual_review" });
    await assertOfferBankCheck(db(), request);
    await assertOfferBankCheck(db(), { ...request, id: "req-3", action_type: "contingency_waiver" });
    expect(asked).toHaveLength(0);
  });
});

describe("closing funds", () => {
  const notice = { obligationId: "ob-1", accountId: IDS.b1, propertyId: IDS.property, owed: 43_210 };
  beforeEach(() => harness.db.seed("closing_funds_obligations", [{ id: "ob-1", buyer_account_id: IDS.b1, property_id: IDS.property, amount: 43_210, status: "pending" }]));

  it("compares the amount still owed, not the budget, and does not change the 30-day check", async () => {
    seedCheck(3);
    answer = no;
    expect(await closingBankCheck(db(), notice)).toBe("no");
    expect(asked[0].needed).toBe(43_210);
    expect(await ensureBankCheck(db(), join)).toBe("yes");
    expect(asked).toHaveLength(1);
  });

  it("a provider that is down is asked again by the job, until there is an answer", async () => {
    answer = down;
    expect(await closingBankCheck(db(), notice)).toBe("unavailable");
    expect(messages(USERS.b1)).toHaveLength(0);
    answer = yes;
    expect(await retryClosingBankChecks(db())).toBe(1);
    expect(asked.at(-1)!.needed).toBe(43_210);
    expect(await retryClosingBankChecks(db())).toBe(0);
  });
});

describe("what is kept and who hears about it", () => {
  it("a provider that is down is no answer: nothing is saved, it was asked twice, and its words are not logged", async () => {
    answer = down;
    const log = vi.spyOn(console, "error").mockImplementation(() => undefined);
    expect(await runBankCheck(db(), join)).toBe("unavailable");
    expect(asked).toHaveLength(2);
    expect(table("bank_checks")).toHaveLength(0);
    expect(JSON.stringify(log.mock.calls)).not.toContain("123456");
    log.mockRestore();
  });

  it("only yes or no, the time, the reason and the reference are saved: no amount anywhere", async () => {
    await runBankCheck(db(), { ...join, owed: 98_765 });
    expect(Object.keys(table("bank_checks")[0]).filter((k) => !["id", "created_at", "updated_at"].includes(k)).sort()).toEqual(["buyer_account_id", "checked_at", "property_id", "provider", "provider_reference", "reason", "result", "subject_id"]);
    const kept = JSON.stringify([table("bank_checks"), table("audit_log"), table("notifications")]);
    expect(kept).not.toMatch(/98765|120000|balance|available/);
  });

  it("a no is told to this buyer alone", async () => {
    answer = no;
    await backgroundBankCheck(db(), { ...join, reason: "interest", what: "You showed interest in a home." });
    expect(messages(USERS.b1)).toHaveLength(1);
    expect(table("notifications").every((n) => n.seller_id === USERS.b1)).toBe(true);
    // Nothing others can read on the account has changed.
    expect(table("buyer_accounts").find((b) => b.id === IDS.b1)).toMatchObject({ liquidity_verified: true, liquidity_status: "verified", golden_ticket_issued: true });
  });

  it("the buyer can try again, or upload statements, once the check no longer counts", async () => {
    harness.userId = USERS.b1;
    seedCheck(1);
    const upload = () => submitLiquidityDocumentsFn({ data: { documents: [{ path: `${USERS.b1}/s.pdf`, name: "s.pdf" }] } });
    await expect(upload()).rejects.toThrow("already verified");
    seedCheck(0, { result: "no" });
    expect(await bankCheckState(db(), { id: IDS.b1, golden_ticket_issued: true })).toEqual({ needed: true, paused: true, currentUntil: null });
    await upload();
    expect(table("buyer_accounts").find((b) => b.id === IDS.b1)!.liquidity_status).toBe("manual_review_pending");
    expect(await retryBankCheckFn()).toEqual({ outcome: "yes" });
    expect((await bankCheckState(db(), { id: IDS.b1, golden_ticket_issued: true })).needed).toBe(false);
  });
});

describe("the simulated bank", () => {
  it("says yes for a linked account, asks to connect without a link, and no without a budget", async () => {
    setBankCheckProviderForTesting(null);
    expect(await runBankCheck(db(), join)).toBe("reconnect");
    harness.db.seed("account_liquidity_links", [{ id: "l1", buyer_account_id: IDS.b1, institution: "First Platypus Bank" }]);
    expect(await runBankCheck(db(), join)).toBe("yes");
    expect(await runBankCheck(db(), { ...join, owed: 1_000_000 })).toBe("no");
    table("buyer_accounts").find((b) => b.id === IDS.b1)!.target_budget = null;
    expect(await runBankCheck(db(), join)).toBe("no");
  });
});
