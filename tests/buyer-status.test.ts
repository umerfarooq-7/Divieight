/** The buyer's status is changed by the server only: the whole onboarding from registration to the Golden Ticket, and each step refused when it wasn't done. */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { CURRENT_HOLD_HARMLESS } from "@/lib/hold-harmless";
import { readFileSync, readdirSync } from "node:fs";
import { harness } from "./setup";
import { IDS, USERS, seedPod } from "./fixtures";
import { ensureBuyerAccount } from "@/lib/buyer";
import { signPra } from "./helpers/pra";
import { saveMemberIdentityFn } from "@/lib/account-members.functions";
import { submitLivenessSelfie } from "@/lib/liveness.functions";
import { acknowledgeEligibilityStandard } from "@/lib/eligibility-standard.functions";
import { submitEligibilityDeclaration } from "@/lib/eligibility-declaration.functions";
import { acceptAuthorizationFn, recordPlaidLinkFn, signMemberDocumentFn, submitW9Fn } from "@/lib/member-steps.functions";
import {
  finishVettingStepFn,
  issueGoldenTicketFn,
  listTicketsWithMissingSteps,
  openVerificationRequestFn,
  recordFailedLinkFn,
  saveBuyerGoalsFn,
  saveLifestyleFn,
  submitLiquidityDocumentsFn,
  submitVerificationDocumentsFn,
} from "@/lib/buyer-status.functions";

const db = () => harness.db;
const NEW = "user-new-buyer";
const NAME = "Nora New";
const yes = { q1: "yes", q2: "yes", q3: "yes", q4: "yes", q5: "yes", q6: "yes" };
const account = () => db().table("buyer_accounts").find((a) => a.auth_user_id === NEW)!;
const holder = () => db().table("account_members").find((m) => m.buyer_account_id === account().id)!;
const status = () => account().onboarding_status;

async function register() {
  seedPod(db());
  harness.userId = NEW;
  await ensureBuyerAccount({ userId: NEW, email: "nora@test.local", fullName: NAME });
  // What the database fills in on a new row.
  Object.assign(account(), { onboarding_status: "not_started", golden_ticket_issued: false, liquidity_verified: false, liquidity_status: "pending", enrollment_paid_at: null, tether_status: "pending" });
  Object.assign(holder(), { status: "active", vetting_status: "not_started" });
}
const identity = () => saveMemberIdentityFn({ data: { actingMemberId: holder().id, fullName: NAME, address: "1 Main St, Lusk, WY", dateOfBirth: "1980-02-03", idDocumentNumber: "D1", idDocumentPath: `${NEW}/id.jpg` } } as never);
const selfie = (file = "selfie.jpg") => submitLivenessSelfie({ data: { actingMemberId: holder().id, selfiePath: `${NEW}/${file}`, selfieFileName: file, contentType: "image/jpeg" } });
const survey = () => saveLifestyleFn({ data: { locations: [{ zip: "82225", area: "Lusk" }], amenities: ["Pool"] } });
const sign = (documentType: string) => documentType === "PRA" ? signPra({ actingMemberId: holder().id, typedName: NAME }) : signMemberDocumentFn({ data: { actingMemberId: holder().id, documentType, ...(documentType === "HOLD_HARMLESS" ? { documentVersion: CURRENT_HOLD_HARMLESS.version, documentHash: CURRENT_HOLD_HARMLESS.hash } : { documentVersion: "v1", documentHash: "h" }), typedName: NAME } });
const declare = () => submitEligibilityDeclaration({ data: { actingMemberId: holder().id, answers: yes, attestedPersonally: true, signedName: NAME, supersedesId: null } });
const paid = () => (account().enrollment_paid_at = "2026-12-01T00:00:00.000Z");

beforeEach(async () => {
  vi.stubEnv("W9_TIN_ENCRYPTION_KEY", Buffer.alloc(32, 7).toString("base64"));
  await register();
});
afterEach(() => vi.unstubAllEnvs());

describe("from registration to the Golden Ticket", () => {
  it("every step moves the account on, and the ticket is issued once, by the server", async () => {
    await identity();
    await saveBuyerGoalsFn({ data: { intent: "personal", budgetBucket: "200k_300k" } });
    expect(account()).toMatchObject({ intent: "personal", target_budget_bucket: "200k_300k", target_budget: 300_000 });
    await selfie();
    expect(status()).toBe("lifestyle_survey_pending");
    await survey();
    expect(account()).toMatchObject({ onboarding_status: "payment_pending", primary_target_market: "82225", non_negotiable_amenities: ["Pool"] });
    await acknowledgeEligibilityStandard({ data: { actingMemberId: holder().id } });
    await sign("PRA");
    expect(status()).toBe("vetting_pending");
    paid();
    await declare();
    expect(await finishVettingStepFn({ data: { actingMemberId: holder().id } })).toEqual({ advanced: true });
    expect(status()).toBe("liquidity_pending");
    await submitW9Fn({ data: { actingMemberId: holder().id, legalName: NAME, taxClassification: "individual", address: "1 Main St", tinKind: "ssn", tin: "123-45-6789", signedName: NAME } });
    const early = await issueGoldenTicketFn();
    expect(early.issued).toBe(false);
    expect(early.missing).toContain("Liquidity verification must be complete");
    expect(account().golden_ticket_issued).toBe(false);
    await acceptAuthorizationFn({ data: { actingMemberId: holder().id, block: "block1" } });
    expect(await recordPlaidLinkFn({ data: { actingMemberId: holder().id } })).toEqual({ passed: true });
    expect(status()).toBe("hold_harmless_pending");
    expect((await issueGoldenTicketFn()).missing).toEqual(["Every Account Member must sign the Hold Harmless"]);
    await sign("HOLD_HARMLESS");
    expect(status()).toBe("golden_ticket_pending");

    expect(await issueGoldenTicketFn()).toMatchObject({ issued: true, issuedNow: true, missing: [] });
    expect(account()).toMatchObject({ golden_ticket_issued: true, onboarding_status: "active" });
    expect(account().tether_status).not.toBe("pending"); // the Resident Agent selection ran
    expect(await issueGoldenTicketFn()).toMatchObject({ issued: true, issuedNow: false });
    expect(db().audits("buyer.golden_ticket_issued")).toHaveLength(1);
    expect(db().table("notifications").filter((n) => n.seller_id === NEW && n.type === "golden_ticket")).toHaveLength(1);
  });

  it("two tabs at once make one ticket", async () => {
    await identity();
    await saveBuyerGoalsFn({ data: { intent: "personal", budgetBucket: "200k_300k" } });
    await selfie();
    await survey();
    await acknowledgeEligibilityStandard({ data: { actingMemberId: holder().id } });
    await sign("PRA");
    paid();
    await declare();
    await submitW9Fn({ data: { actingMemberId: holder().id, legalName: NAME, taxClassification: "individual", address: "1 Main St", tinKind: "ssn", tin: "123-45-6789", signedName: NAME } });
    await acceptAuthorizationFn({ data: { actingMemberId: holder().id, block: "block1" } });
    await recordPlaidLinkFn({ data: { actingMemberId: holder().id } });
    await sign("HOLD_HARMLESS");
    const both = await Promise.all([issueGoldenTicketFn(), issueGoldenTicketFn()]);
    expect(both.every((r) => r.issued)).toBe(true);
    expect(both.filter((r) => r.issuedNow)).toHaveLength(1);
    expect(db().audits("buyer.golden_ticket_issued")).toHaveLength(1);
  });

  it("a login with no buyer account gets nothing", async () => {
    harness.userId = "nobody";
    expect(await issueGoldenTicketFn()).toMatchObject({ issued: false, missing: ["Buyer account not found"] });
  });
});

describe("a step that wasn't done can't be skipped", () => {
  it("the survey doesn't move an account on before the identity and the selfie", async () => {
    await expect(survey()).rejects.toThrow("identity and selfie steps first");
    await identity();
    await expect(survey()).rejects.toThrow("identity and selfie steps first");
    await selfie("liveness-inconclusive.jpg");
    await expect(survey()).rejects.toThrow("identity and selfie steps first");
    expect(status()).toBe("verification_pending");
    await selfie();
    await survey();
    expect(status()).toBe("payment_pending");
  });

  it("going back to the survey later saves it without undoing progress", async () => {
    Object.assign(account(), { onboarding_status: "active", golden_ticket_issued: true });
    paid();
    await survey();
    expect(account()).toMatchObject({ onboarding_status: "active", primary_target_market: "82225" });
  });

  it("vetting needs a cleared result and the fee, for this account's own member", async () => {
    await expect(finishVettingStepFn({ data: { actingMemberId: IDS.b1m1 } })).rejects.toThrow("isn't on your account");
    await expect(finishVettingStepFn({ data: { actingMemberId: holder().id } })).rejects.toThrow("Complete your declaration");
    await identity();
    await submitEligibilityDeclaration({ data: { actingMemberId: holder().id, answers: { ...yes, q3: "no" }, attestedPersonally: true, signedName: NAME, supersedesId: null } });
    await expect(finishVettingStepFn({ data: { actingMemberId: holder().id } })).rejects.toThrow("review isn't finished");
    holder().vetting_status = "cleared";
    await expect(finishVettingStepFn({ data: { actingMemberId: holder().id } })).rejects.toThrow("enrollment fee");
  });

  it("proof of funds: only after the fee, only your own files, never over a finished check", async () => {
    const send = (path: string) => submitLiquidityDocumentsFn({ data: { documents: [{ path, name: "a.pdf" }] } });
    await expect(send(`${NEW}/a.pdf`)).rejects.toThrow("enrollment fee");
    paid();
    await expect(send(`${USERS.b1}/a.pdf`)).rejects.toThrow("isn't one you uploaded");
    await expect(send(`${NEW}/../${USERS.b1}/a.pdf`)).rejects.toThrow("isn't one you uploaded");
    await send(`${NEW}/a.pdf`);
    expect((await send(`${NEW}/b.pdf`)).documents.map((d) => d.path)).toEqual([`${NEW}/a.pdf`, `${NEW}/b.pdf`]);
    expect(account()).toMatchObject({ liquidity_status: "manual_review_pending", onboarding_status: "not_started" });
    // A failed link afterwards doesn't take the documents out of review.
    expect(await recordFailedLinkFn()).toEqual({ liquidityStatus: "manual_review_pending" });
    Object.assign(account(), { liquidity_verified: true, liquidity_status: "verified" });
    await expect(send(`${NEW}/c.pdf`)).rejects.toThrow("already verified");
    expect(await recordFailedLinkFn()).toEqual({ liquidityStatus: "verified" });
  });

  it("the verification page changes nothing unless a question is open", async () => {
    Object.assign(account(), { onboarding_status: "liquidity_pending" });
    holder().vetting_status = "not_eligible";
    const open = () => openVerificationRequestFn({ data: { actingMemberId: holder().id } });
    const send = () => submitVerificationDocumentsFn({ data: { actingMemberId: holder().id, documents: [{ path: `${NEW}/p.pdf`, name: "p.pdf" }] } });
    expect(await open()).toEqual({ open: false });
    expect([status(), holder().vetting_status]).toEqual(["liquidity_pending", "not_eligible"]);
    await expect(send()).rejects.toThrow("no open verification request");
    db().seed("member_sanctions_screenings", [{ account_member_id: holder().id, buyer_account_id: account().id, status: "possible_match", created_at: "2026-12-01T00:00:00Z" }]);
    holder().vetting_status = "in_progress";
    expect(await open()).toEqual({ open: true });
    expect([status(), holder().vetting_status]).toEqual(["verification_pending", "verification_pending"]);
    expect((await send()).documents).toHaveLength(1);
  });
});

describe("tickets issued before this change", () => {
  it("the admin sees who holds one with steps missing, and nothing on the account changes", async () => {
    Object.assign(account(), { golden_ticket_issued: true, golden_ticket_issued_at: "2026-11-01T00:00:00Z", onboarding_status: "active" });
    const before = JSON.stringify([db().table("buyer_accounts"), db().table("account_members")]);
    await expect(listTicketsWithMissingSteps()).rejects.toThrow("Not authorized");
    harness.userId = USERS.admin;
    const found = (await listTicketsWithMissingSteps()).find((t) => t.accountId === account().id)!;
    expect(found.email).toBe("nora@test.local");
    expect(found.missing).toContain("Liquidity verification must be complete");
    expect(JSON.stringify([db().table("buyer_accounts"), db().table("account_members")])).toBe(before);
  });
});

describe("the browser code", () => {
  it("writes only the open columns of buyer_accounts, and never updates account_members", () => {
    const files = ["src/routes", "src/components", "src/hooks", "src/lib"].flatMap((d) => readdirSync(d, { recursive: true }).map((f) => `${d}/${String(f).replace(/\\/g, "/")}`)).filter((f) => /\.tsx?$/.test(f) && !/\.(server|functions)\.ts$/.test(f));
    const open = ["phone", "last_activity_at", "stall_warning_sent_at", "lifestyle_perks_consent", "lifestyle_perks_consent_at", "lifestyle_perks_prompt_dismissed_at"];
    const bad: string[] = [];
    for (const f of files) {
      const code = readFileSync(f, "utf8");
      if (!code.includes("@/integrations/supabase/client")) continue;
      for (const m of code.matchAll(/\bsupabase(?: as any\))?\s*\.from\("(buyer_accounts|account_members)"\)\s*\.update\(\{([\s\S]*?)\}\)/g)) {
        const cols = [...m[2]!.matchAll(/(\w+):/g)].map((c) => c[1]!).filter((c) => /_|phone/.test(c));
        if (m[1] === "account_members" || cols.some((c) => !open.includes(c))) bad.push(`${f}: ${m[1]} ${cols.join(", ")}`);
      }
    }
    expect(bad).toEqual([]);
  });
});
