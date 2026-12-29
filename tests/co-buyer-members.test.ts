import { beforeEach, describe, expect, it, vi } from "vitest";
import { FakeDb } from "./fake-db";
import { signsInSeparately } from "@/lib/account-members";
import { accountRollup, type MemberSteps } from "@/lib/account-rollup";
import { checkInviteInput, CO_BUYER_MESSAGES } from "@/lib/co-buyer-members";

vi.mock("@/lib/authorization.notify.server", async (importOriginal) => ({ ...(await importOriginal<typeof import("@/lib/authorization.notify.server")>()), sendEmail: vi.fn(async () => true) }));
vi.mock("@/lib/mailer.server", async (importOriginal) => ({ ...(await importOriginal<typeof import("@/lib/mailer.server")>()), sendMail: vi.fn(async () => true) }));

const { inviteCoBuyer, claimCoBuyerInvite, removeCoBuyer, inviteExistingMember, coBuyerSelf } = await import("@/lib/co-buyer-members.server");
const { accountFor } = await import("@/lib/account-members.server");
const { membersForProperty, buyerAccountByLogin } = await import("@/lib/property-members.server");

const HOLDER = "u-holder";
const COBUYER = "u-co";
let db: FakeDb;
let accountId: string;
let primaryId: string;

function seed() {
  db = new FakeDb();
  accountId = "acct-1";
  db.table("buyer_accounts").push({ id: accountId, auth_user_id: HOLDER, email: "holder@example.com", onboarding_status: "not_started" });
  primaryId = "m-primary";
  db.table("account_members").push({ id: primaryId, buyer_account_id: accountId, role: "primary", status: "active", full_name: "Holly Holder", email: "holder@example.com" });
}

/** The token is only in the email; read it back from what was sent (the hash is stored). */
async function inviteAndToken(name = "Casey Co", email = "casey@example.com") {
  const { sendEmail } = await import("@/lib/authorization.notify.server");
  (sendEmail as any).mockClear();
  await inviteCoBuyer(db as never, { userId: HOLDER, name, email });
  const link = (sendEmail as any).mock.calls[0][3] as string;
  return decodeURIComponent(new URL(link, "https://x.test").searchParams.get("token")!);
}

beforeEach(seed);

describe("inviting a co-buyer", () => {
  it("adds a limited member with an invitation, and keeps only a hash of the token", async () => {
    const token = await inviteAndToken();
    const m = db.table("account_members").find((x) => x.email === "casey@example.com")!;
    expect(m.role).toBe("member");
    expect(m.invite_token_hash).toBeTruthy();
    expect(m.invite_token_hash).not.toBe(token);
    expect(signsInSeparately(m)).toBe(true);
  });

  it("allows one co-buyer only, and not the holder's own email", async () => {
    await inviteAndToken();
    await expect(inviteCoBuyer(db as never, { userId: HOLDER, name: "Other Person", email: "other@example.com" })).rejects.toThrow(CO_BUYER_MESSAGES.haveOne);
    seed();
    await expect(inviteCoBuyer(db as never, { userId: HOLDER, name: "Holly Again", email: "HOLDER@example.com" })).rejects.toThrow(CO_BUYER_MESSAGES.self);
  });

  it("refuses an email that already has a buyer account", async () => {
    db.table("buyer_accounts").push({ id: "acct-2", auth_user_id: "u-x", email: "taken@example.com" });
    await expect(inviteCoBuyer(db as never, { userId: HOLDER, name: "Taken Person", email: "taken@example.com" })).rejects.toThrow(CO_BUYER_MESSAGES.hasAccount);
  });

  it("checks the name and email", () => {
    expect(() => checkInviteInput({ name: "A", email: "a@b.co" })).toThrow();
    expect(() => checkInviteInput({ name: "Alex Doe", email: "nope" })).toThrow();
    expect(checkInviteInput({ name: " Alex Doe ", email: " ALEX@B.CO " })).toEqual({ name: "Alex Doe", email: "alex@b.co" });
  });
});

describe("claiming the invitation", () => {
  it("links the login, clears the token, and the invitation can't be used twice", async () => {
    const token = await inviteAndToken();
    await claimCoBuyerInvite(db as never, { userId: COBUYER, email: "Casey@Example.com", token });
    const m = db.table("account_members").find((x) => x.email === "casey@example.com")!;
    expect(m.auth_user_id).toBe(COBUYER);
    expect(m.invite_token_hash).toBeNull();
    expect(signsInSeparately(m)).toBe(true);
    await expect(claimCoBuyerInvite(db as never, { userId: "u-other", email: "casey@example.com", token })).rejects.toThrow(CO_BUYER_MESSAGES.notFound);
  });

  it("is refused for a different email, or for someone who already has a buyer account", async () => {
    const token = await inviteAndToken();
    await expect(claimCoBuyerInvite(db as never, { userId: COBUYER, email: "mallory@example.com", token })).rejects.toThrow(CO_BUYER_MESSAGES.wrongEmail);
    db.table("buyer_accounts").push({ id: "acct-9", auth_user_id: COBUYER, email: "casey@example.com" });
    await expect(claimCoBuyerInvite(db as never, { userId: COBUYER, email: "casey@example.com", token })).rejects.toThrow(CO_BUYER_MESSAGES.hasAccount);
  });
});

describe("the co-buyer's login", () => {
  async function joined() {
    const token = await inviteAndToken();
    await claimCoBuyerInvite(db as never, { userId: COBUYER, email: "casey@example.com", token });
  }

  it("reaches the holder's account as a member, and cannot invite or remove anyone", async () => {
    await joined();
    const a = await accountFor(db as never, COBUYER);
    expect(a.id).toBe(accountId);
    expect(a.viaMemberId).toBeTruthy();
    await expect(inviteCoBuyer(db as never, { userId: COBUYER, name: "Third Person", email: "third@example.com" })).rejects.toThrow();
    await expect(removeCoBuyer(db as never, { userId: COBUYER })).rejects.toThrow(CO_BUYER_MESSAGES.onlyHolder);
  });

  it("server lookups by login find the account for the holder and the co-buyer alike", async () => {
    await joined();
    expect((await buyerAccountByLogin<{ id: string }>(db as never, HOLDER, "id"))?.id).toBe(accountId);
    expect((await buyerAccountByLogin<{ id: string }>(db as never, COBUYER, "id"))?.id).toBe(accountId);
    expect(await buyerAccountByLogin(db as never, "nobody", "id")).toBeNull();
  });

  it("their portal shows their own steps and the holder's name", async () => {
    await joined();
    const self = await coBuyerSelf(db as never, { userId: COBUYER });
    expect(self?.holderName).toBe("Holly Holder");
    expect(self?.shares).toEqual([]);
    expect(await coBuyerSelf(db as never, { userId: HOLDER })).toBeNull();
  });
});

async function join() {
  const token = await inviteAndToken();
  await claimCoBuyerInvite(db as never, { userId: COBUYER, email: "casey@example.com", token });
  return db.table("account_members").find((m) => m.email === "casey@example.com")!.id as string;
}

describe("a share belongs to the whole account", () => {
  const PROPERTY = "prop-1";
  function reservation() {
    db.table("pod_reservations").push({ id: "res-1", property_id: PROPERTY, buyer_account_id: accountId, status: "reserved" });
    db.table("properties").push({ id: PROPERTY, address: "1 Main St", city: "Austin", state: "TX" });
  }

  it("both people are on every property the account reserves, with nothing to choose", async () => {
    await join();
    reservation();
    for (const p of [PROPERTY, "prop-2", null]) expect((await membersForProperty(db as never, accountId, p)).map((m) => m.full_name).sort()).toEqual(["Casey Co", "Holly Holder"]);
    expect((await coBuyerSelf(db as never, { userId: COBUYER }))?.shares.map((s) => s.address)).toEqual(["1 Main St, Austin, TX"]);
  });

  it("someone who never joined is not counted, and someone who isn't on a locked cap table isn't added to it", async () => {
    await inviteAndToken();
    expect((await membersForProperty(db as never, accountId, PROPERTY)).map((m) => m.full_name)).toEqual(["Holly Holder"]);
    seed();
    await join();
    db.table("entity_genesis").push({ property_id: PROPERTY, cap_table_locked_at: new Date().toISOString() });
    db.table("cap_table_entries").push({ property_id: PROPERTY, buyer_account_id: accountId, share_number: 1, account_member_names: ["Holly Holder"] });
    expect((await membersForProperty(db as never, accountId, PROPERTY)).map((m) => m.full_name)).toEqual(["Holly Holder"]);
  });

  it("after the Golden Ticket nobody joined can be removed; someone who never joined can", async () => {
    await join();
    db.table("buyer_accounts")[0].golden_ticket_issued = true;
    await expect(removeCoBuyer(db as never, { userId: HOLDER })).rejects.toThrow("Golden Ticket");
    seed();
    await inviteAndToken();
    db.table("buyer_accounts")[0].golden_ticket_issued = true;
    await removeCoBuyer(db as never, { userId: HOLDER });
    expect(db.table("account_members").find((m) => m.role === "member")!.status).toBe("removed");
  });
});

describe("both people count for the account's status", () => {
  const steps = (over: Partial<MemberSteps>): MemberSteps =>
    ({ memberId: "x", name: "x", role: "primary", idScan: true, liveness: true, standardRead: true, declaration: true, block1: true, block2: true, holdHarmless: true, w9: true, pra: true, result: "eligible", ...over }) as MemberSteps;

  it("one who has not finished holds it", () => {
    expect(accountRollup([steps({}), steps({ memberId: "c", role: "member", idScan: false, result: null as never })]).status).not.toBe("ready");
    expect(accountRollup([steps({}), steps({ memberId: "c", role: "member" })]).status).toBe("ready");
  });

  it("one who is held holds it", () => {
    expect(accountRollup([steps({}), steps({ memberId: "c", role: "member", result: "held" })]).status).toBe("held");
  });
});

describe("an older account where two people share one login", () => {
  beforeEach(() => {
    db.table("account_members").push({ id: "m-old", buyer_account_id: accountId, role: "member", status: "active", full_name: "Olly Old", email: "olly@example.com", id_document_number: "D1", date_of_birth: "1980-01-01" });
  });

  it("keeps working: both count, and the shared login acts for either", async () => {
    const { assertMayActAs } = await import("@/lib/property-members.server");
    const { myAccountMembers } = await import("@/lib/account-members.server");
    expect((await membersForProperty(db as never, accountId, "p")).map((m) => m.id).sort()).toEqual(["m-old", "m-primary"]);
    await expect(assertMayActAs(db as never, HOLDER, "m-old")).resolves.toBeUndefined();
    expect((await myAccountMembers(db as never, HOLDER)).members).toHaveLength(2);
  });

  it("the second one can get their own login; what they completed stays, and the shared login works until they join", async () => {
    const { assertMayActAs } = await import("@/lib/property-members.server");
    const { sendEmail } = await import("@/lib/authorization.notify.server");
    // Even after the Golden Ticket: nobody is added or changed.
    db.table("buyer_accounts")[0].golden_ticket_issued = true;
    (sendEmail as any).mockClear();
    await inviteExistingMember(db as never, { userId: HOLDER });
    await expect(assertMayActAs(db as never, HOLDER, "m-old")).resolves.toBeUndefined();
    const token = decodeURIComponent(new URL((sendEmail as any).mock.calls[0][3], "https://x.test").searchParams.get("token")!);
    await claimCoBuyerInvite(db as never, { userId: COBUYER, email: "olly@example.com", token });
    expect(db.table("account_members").find((m) => m.id === "m-old")).toMatchObject({ auth_user_id: COBUYER, id_document_number: "D1", shared_login_until_joined: false });
    await expect(assertMayActAs(db as never, HOLDER, "m-old")).rejects.toThrow("only sign for yourself");
    await expect(assertMayActAs(db as never, COBUYER, "m-old")).resolves.toBeUndefined();
  });
});

describe("the admin list of second payments", () => {
  it("lists a second person's own payment and one payment for two people, and changes nothing", async () => {
    const { secondPersonPayments } = await import("@/lib/buyer-status.server");
    const memberId = await join();
    db.table("buyer_enrollment_payments").push(
      { id: "p1", buyer_account_id: accountId, amount_cents: 257000, status: "paid", created_at: "2026-10-01T00:00:00Z" },
      { id: "p2", buyer_account_id: accountId, account_member_id: memberId, amount_cents: 257000, status: "paid", created_at: "2026-10-02T00:00:00Z" },
      { id: "p3", buyer_account_id: accountId, amount_cents: 514000, status: "paid", created_at: "2026-10-03T00:00:00Z" },
    );
    const before = JSON.stringify(db.table("buyer_enrollment_payments"));
    const list = await secondPersonPayments(db as never);
    expect(list.map((p) => [p.id, p.person, p.amountCents])).toEqual([["p3", "Both people, in one payment", 514000], ["p2", "Casey Co", 257000]]);
    expect(list[0].accountEmail).toBe("holder@example.com");
    expect(JSON.stringify(db.table("buyer_enrollment_payments"))).toBe(before);
  });
});

describe("the co-buyer's own steps, end to end", () => {
  it("saves identity with a photo and a W-9 from their own login, and their page shows both done", async () => {
    process.env.W9_TIN_ENCRYPTION_KEY = Buffer.alloc(32, 7).toString("base64");
    const { saveMemberIdentity } = await import("@/lib/account-members.server");
    const { submitW9 } = await import("@/lib/w9.server");
    const token = await inviteAndToken();
    await claimCoBuyerInvite(db as never, { userId: COBUYER, email: "casey@example.com", token });
    const memberId = db.table("account_members").find((m) => m.email === "casey@example.com")!.id;
    const request = { ip: "1.1.1.1", userAgent: "test" } as never;

    let self = await coBuyerSelf(db as never, { userId: COBUYER });
    expect(self?.identityDone).toBe(false);

    await saveMemberIdentity(db as never, { userId: COBUYER, actingMemberId: memberId, fullName: "Casey Co", address: "9 Oak St", dateOfBirth: "1990-02-03", idDocumentNumber: "D1234567", idDocumentPath: `${COBUYER}/buyer-license-1.jpg`, request } as never);
    self = await coBuyerSelf(db as never, { userId: COBUYER });
    expect(self?.identityDone).toBe(true);
    expect(self?.w9Done).toBe(false);

    await submitW9(db as never, { userId: COBUYER, actingMemberId: memberId, legalName: "Casey Co", taxClassification: "individual", address: "9 Oak St", tinKind: "ssn", tin: "123-45-6789", signedName: "Casey Co", request } as never);
    self = await coBuyerSelf(db as never, { userId: COBUYER });
    expect(self?.w9Done).toBe(true);
  });
});

describe("whose signature a login may give", () => {
  it("a co-buyer signs only as themselves, and the holder never signs as the co-buyer", async () => {
    const { assertMayActAs } = await import("@/lib/property-members.server");
    const token = await inviteAndToken();
    await claimCoBuyerInvite(db as never, { userId: COBUYER, email: "casey@example.com", token });
    const coId = db.table("account_members").find((m) => m.email === "casey@example.com")!.id;
    await expect(assertMayActAs(db as never, HOLDER, primaryId)).resolves.toBeUndefined();
    await expect(assertMayActAs(db as never, COBUYER, coId)).resolves.toBeUndefined();
    await expect(assertMayActAs(db as never, COBUYER, primaryId)).rejects.toThrow("only sign for yourself");
    await expect(assertMayActAs(db as never, HOLDER, coId)).rejects.toThrow("only sign for yourself");
  });
});

describe("each login sees its own steps", () => {
  async function joinedWithShare() {
    const token = await inviteAndToken();
    await claimCoBuyerInvite(db as never, { userId: COBUYER, email: "casey@example.com", token });
    return db.table("account_members").find((m) => m.email === "casey@example.com")!.id as string;
  }

  it("each sees their own steps, and the other person only as done or not done", async () => {
    const { myAccountMembers } = await import("@/lib/account-members.server");
    await joinedWithShare();
    const holderView = await myAccountMembers(db as never, HOLDER);
    expect(holderView.members.map((m) => m.fullName)).toEqual(["Holly Holder"]);
    expect(holderView.other).toMatchObject({ fullName: "Casey Co", eligibility: "pending", phone: null });
    const mine = await myAccountMembers(db as never, COBUYER);
    expect(mine.members.map((m) => m.fullName)).toEqual(["Casey Co"]);
    expect(mine.isHolder).toBe(false);
    expect(mine.canAdd).toBe(false);
    expect(mine.other).toMatchObject({ fullName: "Holly Holder", eligibility: "pending", email: null, phone: null });
    // Their own checklist is the full one, for them.
    expect(mine.members[0].checklist.map((c) => c.key)).toContain("hold_harmless");
  });

  it("the agreement and the consents wait for both people", async () => {
    const { waitingOnSignature, waitingOnBlock, block2MissingFor } = await import("@/lib/member-steps.server");
    await joinedWithShare();
    const both = ["Casey Co", "Holly Holder"];
    expect((await waitingOnSignature(db as never, accountId, "PRA")).sort()).toEqual(both);
    expect((await waitingOnBlock(db as never, accountId, "block1")).sort()).toEqual(both);
    expect((await block2MissingFor(db as never, [accountId], "p1")).sort()).toEqual(both);
  });

  it("the independent-advice notice is recorded for the co-buyer alone, and read back by the server", async () => {
    const memberId = await joinedWithShare();
    const { acceptAdviceNotice, adviceNoticeState, accountRowForLogin } = await import("@/lib/co-buyer-members.server");
    expect((await adviceNoticeState(db as never, { userId: COBUYER, actingMemberId: memberId })).accepted).toBe(false);
    await acceptAdviceNotice(db as never, { userId: COBUYER, actingMemberId: memberId, documentHash: "h", documentVersion: "v1", ip: null });
    await acceptAdviceNotice(db as never, { userId: COBUYER, actingMemberId: memberId, documentHash: "h", documentVersion: "v1", ip: null });
    expect(db.table("signed_documents").filter((d) => d.document_type === "block_5_independent_advice")).toHaveLength(1);
    expect((await adviceNoticeState(db as never, { userId: COBUYER, actingMemberId: memberId })).accepted).toBe(true);
    // The holder's login can't record it for the co-buyer.
    await expect(acceptAdviceNotice(db as never, { userId: HOLDER, actingMemberId: memberId, documentHash: "h", documentVersion: "v1", ip: null })).rejects.toThrow();
    const row = await accountRowForLogin(db as never, { userId: COBUYER });
    expect(row?.coBuyer).toBe(true);
    expect(row?.id).toBe(accountId);
    expect((await accountRowForLogin(db as never, { userId: HOLDER }))?.coBuyer).toBe(false);
  });
});

describe("both people are told the same things", () => {
  const PROPERTY = "prop-1";
  async function joinedOnShare() {
    const token = await inviteAndToken();
    await claimCoBuyerInvite(db as never, { userId: COBUYER, email: "casey@example.com", token });
    db.table("pod_reservations").push({ id: "res-1", property_id: PROPERTY, buyer_account_id: accountId, status: "reserved" });
    db.table("properties").push({ id: PROPERTY, address: "1 Main St", city: "Austin", state: "TX" });
    return db.table("account_members").find((m) => m.email === "casey@example.com")!.id as string;
  }

  it("a notice to the account reaches both, each in their own bell and at their own address, once", async () => {
    const { deliver } = await import("@/lib/authorization.notify.server");
    const { sendMail } = await import("@/lib/mailer.server");
    const coId = await joinedOnShare();
    (sendMail as any).mockClear();
    await deliver(db as never, { authUserId: HOLDER, email: "holder@example.com" }, { subject: "New Document Alert", message: "A new document", link: "/buyer/due-diligence", type: "diligence", propertyId: PROPERTY, dedupeKey: "k1" });
    const bell = db.table("notifications").filter((n) => n.message === "A new document");
    expect(bell.map((n) => n.seller_id).sort()).toEqual([COBUYER, HOLDER].sort());
    expect((sendMail as any).mock.calls.map((c: any[]) => c[0].to).sort()).toEqual(["casey@example.com", "holder@example.com"]);
    // Sent again: nobody is told twice.
    await deliver(db as never, { authUserId: HOLDER, email: "holder@example.com" }, { subject: "New Document Alert", message: "A new document", link: "/x", type: "diligence", propertyId: PROPERTY, dedupeKey: "k1" });
    expect(db.table("notifications").filter((n) => n.message === "A new document")).toHaveLength(2);
    expect(coId).toBeTruthy();
  });

  it("a notice meant for one person goes to that person only", async () => {
    const { deliver } = await import("@/lib/authorization.notify.server");
    await joinedOnShare();
    await deliver(db as never, { authUserId: HOLDER, email: null, onlyThem: true }, { subject: "Other", message: "Only for Holly", link: null, type: "diligence", propertyId: PROPERTY, dedupeKey: "k2" });
    expect(db.table("notifications").filter((n) => n.message === "Only for Holly").map((n) => n.seller_id)).toEqual([HOLDER]);
  });

  it("the portal lists the documents and the Operating Agreement waiting on the co-buyer, by share", async () => {
    const { coBuyerActions } = await import("@/lib/co-buyer-members.server");
    const coId = await joinedOnShare();
    db.table("due_diligence_inventory").push({ id: "doc-1", property_id: PROPERTY, document_title: "Title commitment", required: true, superseded_by: null, content_hash: "h1", placed_at: new Date().toISOString() });
    let list = await coBuyerActions(db as never, { userId: COBUYER });
    expect(list.map((a) => a.kind)).toEqual(["due_diligence"]);
    expect(list[0].propertyLabel).toBe("1 Main St, Austin");
    // Once they have acknowledged, it is no longer theirs to do.
    db.table("due_diligence_acknowledgments").push({ id: "a1", document_id: "doc-1", property_id: PROPERTY, buyer_account_id: accountId, actor_role: "account_member", account_member_id: coId, content_hash: "h1" });
    db.table("entity_genesis").push({ id: "eg1", property_id: PROPERTY, final_oa_status: "awaiting_signatures", final_oa_hash: "oa1" });
    list = await coBuyerActions(db as never, { userId: COBUYER });
    expect(list.map((a) => a.kind)).toEqual(["operating_agreement"]);
    expect(await coBuyerActions(db as never, { userId: HOLDER })).toEqual([]);
  });
});
