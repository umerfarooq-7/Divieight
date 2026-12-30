/** A seller who keeps shares goes through the buyers' own vetting, on a record that is never a buyer; and the fee for kept shares. */
import { randomBytes } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { harness } from "./setup";
import { seedPod, IDS } from "./fixtures";
import { requireActingMember } from "@/lib/account-members.server";
import { inviteCoBuyer } from "@/lib/co-buyer-members.server";
import { recordFailedLink, submitLiquidityDocuments } from "@/lib/buyer-status.server";
import { assertKeptShareFees, keptShareFeeState, KEPT_SHARE_FEE_REQUIRED } from "@/lib/enrollment-fee.server";
import { CURRENT_HOLD_HARMLESS } from "@/lib/hold-harmless";
import { submitLivenessSelfie } from "@/lib/liveness.functions";
import { acceptAuthorizationFn, recordPlaidLinkFn, signMemberDocumentFn } from "@/lib/member-steps.functions";
import { submitSellerEligibility } from "@/lib/seller-eligibility.functions";
import { OWNER_TERMS, VETTING_REVIEW_MESSAGE } from "@/lib/seller-owner-terms";
import { acceptOwnerTerms, sellerListingGate, submitVettingIdentity, vettingState } from "@/lib/seller-vetting.server";
import { submitSellerW9 } from "@/lib/seller-w9.server";

const db = () => harness.db;
const fake = () => db() as never;
const S = IDS.seller;
const request = { ip: "1.2.3.4", userAgent: "test" };
const yes = { q1: "yes", q2: "yes", q3: "yes", q4: "yes", q5: "yes", q6: "yes" };
const home = { id: "home-1", seller_id: S, address: "9 Ranch Rd", city: "Lusk", status: "draft", exit_type: "hybrid_exit", retained_shares: 2, listing_price: 800000, created_at: "2026-12-02T00:00:00Z" };

beforeEach(() => {
  vi.stubEnv("W9_TIN_ENCRYPTION_KEY", randomBytes(32).toString("base64"));
  seedPod(db());
  db().table("sellers").splice(0);
  db().table("properties").splice(0);
  db().seed("sellers", [{ id: S, email: "sam@test.local", full_name: "Sam Seller", address: "9 Ranch Rd", date_of_birth: "1970-01-01", exit_type: "hybrid_exit", retained_shares: 2, id_document_url: `${S}/license-1.jpg`, vetting_account_id: null }]);
  db().seed("properties", [{ ...home }]);
  harness.userId = S;
});
afterEach(() => vi.unstubAllEnvs());

const identity = () => submitVettingIdentity(fake(), { userId: S, idDocumentNumber: "D123", idDocumentPath: null, request });
const declare = (answers: Record<string, string> = yes, supersedesId: string | null = null) => submitSellerEligibility({ data: { answers, attestedPersonally: true, signedName: "Sam Seller", supersedesId } as never });
const memberId = async () => (await vettingState(fake(), S)).member!.id;
const selfie = async () => submitLivenessSelfie({ data: { actingMemberId: await memberId(), selfiePath: `${S}/selfie-1.jpg`, selfieFileName: "selfie.jpg", contentType: "image/jpeg" } });
const open = async () => (await vettingState(fake(), S)).steps.filter((s) => !s.done).map((s) => s.key);
const gate = () => sellerListingGate(fake(), S, home);

describe("the seller's vetting", () => {
  it("every step in turn, on the buyers' own code; the listing opens only after the last", async () => {
    expect(await open()).toEqual(["identity", "selfie", "eligibility", "w9", "bank_check", "hold_harmless", "owner_terms"]);
    // Declared before the ID step: nobody is asked twice, the declaration follows when the record is made.
    await declare();
    await identity();
    const account = db().table("buyer_accounts").find((a) => a.intent === "seller_vetting")!;
    expect(account.auth_user_id).not.toBe(S);
    expect(db().table("eligibility_declarations").filter((d) => d.buyer_account_id === account.id)).toHaveLength(1);
    expect(await open()).not.toContain("identity");
    expect(await open()).toContain("eligibility");

    expect((await selfie()).status).toBe("passed");
    expect(await open()).toEqual(["w9", "bank_check", "hold_harmless", "owner_terms"]);
    expect(db().table("member_sanctions_screenings").filter((r) => r.buyer_account_id === account.id)).toHaveLength(1);
    expect((await gate()).blocked).toBe(true);

    await submitSellerW9(fake(), { userId: S, legalName: "Sam Seller", taxClassification: "individual", address: "9 Ranch Rd", tinKind: "ssn", tin: "123-45-6789", signedName: "Sam Seller", request });
    const id = await memberId();
    const sign = () => signMemberDocumentFn({ data: { actingMemberId: id, documentType: "HOLD_HARMLESS", documentVersion: CURRENT_HOLD_HARMLESS.version, documentHash: CURRENT_HOLD_HARMLESS.hash, typedName: "Sam Seller" } as never });
    await expect(sign()).rejects.toThrow("bank check");
    await acceptAuthorizationFn({ data: { actingMemberId: id, block: "block1" } });
    expect(await recordPlaidLinkFn({ data: { actingMemberId: id } })).toEqual({ passed: true });
    // The check is made against the value of the two shares they keep.
    expect(db().table("buyer_accounts").find((a) => a.id === account.id)!.target_budget).toBe(200000);
    await sign();
    await expect(acceptOwnerTerms(fake(), { userId: S, topics: ["operating_agreement"], request })).rejects.toThrow("all four");
    await acceptOwnerTerms(fake(), { userId: S, topics: OWNER_TERMS.map((t) => t.topic), request });
    await acceptOwnerTerms(fake(), { userId: S, topics: OWNER_TERMS.map((t) => t.topic), request });
    const terms = db().table("seller_owner_acknowledgments");
    expect(terms).toHaveLength(4);
    for (const t of terms) expect(t).toMatchObject({ text_hash: expect.stringMatching(/^sha256_[0-9a-f]{64}$/), ip: "1.2.3.4" });

    expect(await vettingState(fake(), S)).toMatchObject({ complete: true, message: null });
    expect(await gate()).toMatchObject({ blocked: false });
    expect(db().table("buyer_accounts").filter((a) => a.intent === "seller_vetting")).toHaveLength(1);
  });

  it("a held seller and one who isn't eligible read the same neutral words", async () => {
    await identity();
    await selfie();
    const first = await declare({ ...yes, q3: "no" });
    const held = await gate();
    await declare({ ...yes, q1: "no" }, first.id);
    const notEligible = await gate();
    expect(held).toMatchObject({ blocked: true, review: true, message: VETTING_REVIEW_MESSAGE });
    expect(notEligible.message).toBe(held.message);
  });

  it("the bank check needs a price; a failed link and uploaded statements work without a buyer's fee", async () => {
    await identity();
    const id = await memberId();
    await acceptAuthorizationFn({ data: { actingMemberId: id, block: "block1" } });
    db().table("properties")[0]!.listing_price = null;
    await expect(recordPlaidLinkFn({ data: { actingMemberId: id } })).rejects.toThrow("price first");
    expect(await recordFailedLink(fake(), { userId: S })).toEqual({ liquidityStatus: "link_failed" });
    await expect(submitLiquidityDocuments(fake(), { userId: S, documents: [{ path: "someone-else/x.pdf", name: "x.pdf" }] })).rejects.toThrow();
    await submitLiquidityDocuments(fake(), { userId: S, documents: [{ path: `${S}/x.pdf`, name: "x.pdf" }] });
    expect(await vettingState(fake(), S)).toMatchObject({ bank: { liquidity_status: "manual_review_pending" }, message: VETTING_REVIEW_MESSAGE });
  });

  it("the record belongs to the seller alone: no other login reaches it and nobody is added to it", async () => {
    await identity();
    const id = await memberId();
    await expect(requireActingMember(fake(), "someone-else", id)).rejects.toThrow("No buyer account");
    await expect(inviteCoBuyer(fake(), { userId: S, name: "Two Person", email: "two@test.local" })).rejects.toThrow();
    await expect(submitVettingIdentity(fake(), { userId: S, idDocumentNumber: "D1", idDocumentPath: "someone-else/id.jpg", request })).rejects.toThrow("isn't one you uploaded");
  });

  it("a Full Exit seller has nothing to do", async () => {
    db().table("sellers")[0]!.exit_type = "full_exit";
    db().table("properties")[0]!.exit_type = "full_exit";
    expect((await vettingState(fake(), S)).required).toBe(false);
    await expect(identity()).rejects.toThrow("no vetting");
  });
});

describe("the fee for kept shares", () => {
  const pay = (o: Record<string, unknown> = {}) => db().seed("enrollment_payments", [{ id: `pay-${db().table("enrollment_payments").length}`, seller_id: S, property_id: null, status: "paid", amount_cents: 257000, created_at: "2026-12-01T00:00:00Z", ...o }]);
  const state = (now = "2026-12-20T00:00:00Z") => keptShareFeeState(fake(), { userId: S, propertyId: null, now: new Date(now) });

  it("is owed for two shares and not for one, and one payment covers one home", async () => {
    db().table("properties").splice(0);
    expect(await state()).toMatchObject({ due: true, paid: false });
    db().table("sellers")[0]!.retained_shares = 1;
    expect(await state()).toMatchObject({ due: false });
    db().table("sellers")[0]!.retained_shares = 2;
    pay();
    expect(await state()).toMatchObject({ due: false, paid: true });
    // The home it was paid for now exists, so the next one owes its own.
    db().seed("properties", [{ ...home }]);
    expect(await state()).toMatchObject({ due: true });
  });

  it("an older home that never had its fee doesn't take the payment for a new listing", async () => {
    Object.assign(db().table("properties")[0]!, { status: "listed", retained_shares: 6, created_at: "2026-11-01T00:00:00Z" });
    pay();
    expect(await state()).toMatchObject({ due: false, paid: true });
  });

  it("is $2,570 for each share after the first, and only the difference is owed when the number goes up", async () => {
    db().table("properties").splice(0);
    db().table("sellers")[0]!.retained_shares = 6;
    expect(await state()).toMatchObject({ due: true, shares: 5, amountCents: 1_285_000, kept: 6 });
    pay();
    expect(await state()).toMatchObject({ due: true, shares: 4, amountCents: 1_028_000 });
    pay({ amount_cents: 1_028_000 });
    expect(await state()).toMatchObject({ due: false, shares: 0, paid: true });
  });

  it("is still good for twelve months from the payment when the listing ended without a closing", async () => {
    pay({ property_id: "home-1" });
    expect((await state()).credits).toEqual([]);
    db().table("properties")[0]!.status = "expired";
    expect((await state()).credits).toEqual([{ address: "9 Ranch Rd, Lusk", until: "2027-12-01T00:00:00.000Z" }]);
    expect((await state("2027-12-02T00:00:00Z")).credits).toEqual([]);
  });

  it("a home with more than one kept share can't be signed or sent before it", async () => {
    db().rpcResults.claim_kept_share_fees = () => false;
    await expect(assertKeptShareFees(fake(), "home-1")).rejects.toThrow(KEPT_SHARE_FEE_REQUIRED);
    db().table("properties")[0]!.retained_shares = 1;
    await expect(assertKeptShareFees(fake(), "home-1")).resolves.toBeUndefined();
  });
});
