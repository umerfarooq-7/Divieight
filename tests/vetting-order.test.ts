/** The bank check comes before the Hold Harmless, and every active member signs their own. */
import { beforeEach, describe, expect, it } from "vitest";
import { CURRENT_HOLD_HARMLESS } from "@/lib/hold-harmless";
import { harness } from "./setup";
import { IDS, USERS, seedPod } from "./fixtures";
import { buyerRedirect } from "@/lib/buyer";
import { agentVisibleStage } from "@/lib/agent-visibility";
import { getMyAccountMembers, removeAccountMember } from "@/lib/account-members.functions";
import { acceptAuthorizationFn, getSignatureState, recordPlaidLinkFn, signMemberDocumentFn } from "@/lib/member-steps.functions";
import { submitLiquidityDocumentsFn } from "@/lib/buyer-status.functions";

const db = () => harness.db;
const A = IDS.b1;
const [M1, M2] = [IDS.b1m1, IDS.b1m2];
const account = () => db().table("buyer_accounts").find((a) => a.id === A)!;
const sign = (id: string, typedName: string) => signMemberDocumentFn({ data: { actingMemberId: id, documentType: "HOLD_HARMLESS", documentVersion: CURRENT_HOLD_HARMLESS.version, documentHash: CURRENT_HOLD_HARMLESS.hash, typedName } });
const signatures = () => db().table("signed_documents").filter((d) => d.document_type === "HOLD_HARMLESS");
const consent = async () => {
  for (const m of [M1, M2]) await acceptAuthorizationFn({ data: { actingMemberId: m, block: "block1" } });
};
const link = () => recordPlaidLinkFn({ data: { actingMemberId: M1 } });

beforeEach(() => {
  seedPod(db());
  harness.userId = USERS.b1;
  Object.assign(account(), { target_budget: 300_000, liquidity_verified: false, liquidity_status: "pending", golden_ticket_issued: false, onboarding_status: "liquidity_pending", priority_rank_timestamp: "2026-12-01T00:00:00Z" });
});

describe("the Hold Harmless waits for the bank check", () => {
  it.each(["pending", "link_failed", "insufficient", "manual_review_pending"])("a direct call is refused while the bank check is %s", async (liquidity_status) => {
    account().liquidity_status = liquidity_status;
    await expect(sign(M1, "Alice One")).rejects.toThrow("opens once your account's bank check is complete");
    expect(signatures()).toEqual([]);
    expect(account().onboarding_status).toBe("liquidity_pending");
  });

  it("both people must sign before the account reaches the Golden Ticket step", async () => {
    await consent();
    await link();
    expect(account().onboarding_status).toBe("hold_harmless_pending");
    expect((await sign(M1, "Alice One")).waitingOn).toEqual(["Bob One"]);
    expect(account().onboarding_status).toBe("hold_harmless_pending");
    expect((await sign(M2, "Bob One")).waitingOn).toEqual([]);
    expect(account().onboarding_status).toBe("golden_ticket_pending");
  });

  it("documents approved by hand open it too", async () => {
    account().liquidity_status = "manually_approved";
    await sign(M1, "Alice One");
    expect(account().onboarding_status).toBe("hold_harmless_pending");
    await sign(M2, "Bob One");
    expect(account().onboarding_status).toBe("golden_ticket_pending");
  });

  it("removing the only person still to sign moves the account on", async () => {
    account().liquidity_status = "manually_approved";
    db().table("account_members").find((m) => m.id === M1)!.role = "primary";
    db().table("account_members").find((m) => m.id === M2)!.role = "member";
    await sign(M1, "Alice One");
    expect(account().onboarding_status).toBe("hold_harmless_pending");
    await removeAccountMember({ data: { actingMemberId: M1, memberId: M2 } });
    expect(account().onboarding_status).toBe("golden_ticket_pending");
  });

  it("the checklist shows the bank check, then the Hold Harmless, last", async () => {
    const keys = (await getMyAccountMembers()).members[0]!.checklist.map((c) => c.key);
    expect(keys).toEqual(["identity", "liveness", "standard", "independent_advice", "pra", "declaration", "w9", "block1", "block2", "bank_check", "hold_harmless"]);
  });
});

describe("accounts from before the new order", () => {
  it("a Hold Harmless signed before the bank check stays valid: straight to the Golden Ticket after the check", async () => {
    // The older one names no member: it is the account holder's.
    db().seed("signed_documents", [
      { id: "old-1", buyer_account_id: A, account_member_id: null, document_type: "HOLD_HARMLESS", signed_name: "Alice One" },
      { id: "old-2", buyer_account_id: A, account_member_id: M2, document_type: "HOLD_HARMLESS", signed_name: "Bob One" },
    ]);
    expect(await getSignatureState({ data: { actingMemberId: M1, documentType: "HOLD_HARMLESS" } })).toMatchObject({ signed: true, waitingOn: [] });
    expect((await sign(M1, "Alice One")).id).toBe("old-1");
    expect(signatures()).toHaveLength(2);
    await consent();
    await link();
    expect(account().onboarding_status).toBe("golden_ticket_pending");
  });

  it("an account with its Golden Ticket is never sent back", async () => {
    Object.assign(account(), { golden_ticket_issued: true, onboarding_status: "active" });
    await consent();
    await link();
    expect(account().onboarding_status).toBe("active");
  });

  it("new documents while waiting to sign go back to the bank check, only when it isn't complete", async () => {
    account().onboarding_status = "hold_harmless_pending";
    await submitLiquidityDocumentsFn({ data: { documents: [{ path: `${USERS.b1}/a.pdf`, name: "a.pdf" }] } });
    expect(account().onboarding_status).toBe("liquidity_pending");
  });

  it.each([
    ["not_started", "/buyer/onboarding/members"],
    ["lifestyle_survey_pending", "/buyer/onboarding/lifestyle"],
    ["payment_pending", "/buyer/onboarding/eligibility"],
    ["vetting_pending", "/buyer/onboarding/vetting"],
    ["liquidity_pending", "/buyer/onboarding/liquidity"],
    ["hold_harmless_pending", "/buyer/onboarding/hold-harmless"],
    ["golden_ticket_pending", "/buyer/golden-ticket"],
    ["verification_pending", "/buyer/verification"],
    ["adverse_action", "/buyer/adverse-action"],
    ["active", "/buyer/dashboard"],
  ])("%s opens %s", (from, to) => expect(buyerRedirect(from)).toBe(to));

  it("the agent sees the new stage as it is, and a held account still as pending", () => {
    expect(agentVisibleStage("hold_harmless_pending", false, false)).toBe("hold_harmless_pending");
    expect(agentVisibleStage("hold_harmless_pending", true, false)).toBe("vetting_pending");
  });
});
