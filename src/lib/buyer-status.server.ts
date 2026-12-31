/**
 * Changes to a buyer's onboarding status that the onboarding pages used to write from the browser. Each one finds the account from the signed-in login and
 * checks that the step was really done. A status only ever moves forward here: going back to an earlier page never undoes a later step.
 */
import { bankCheckComplete } from "@/lib/liquidity";
import { statusAfterBankCheck } from "@/lib/member-steps.server";
import { accountFor, requireActingMember } from "@/lib/account-members.server";
import { identityComplete, signsInSeparately } from "@/lib/account-members";
import { loadMemberSteps } from "@/lib/account-rollup";
import { bucketById, liquidityBasisFor } from "@/lib/budget-buckets";
import { latestLiveness } from "@/lib/liveness";
import { buyerAccountByLogin } from "@/lib/property-members.server";

type Db = { from: (t: string) => any };

export interface UploadedDocument {
  path: string;
  name: string;
  uploaded_at: string;
}

interface Account {
  id: string;
  onboarding_status: string;
  enrollment_paid_at: string | null;
  golden_ticket_issued: boolean;
  liquidity_verified: boolean;
  liquidity_status: string;
  liquidity_documents: unknown;
  referring_agent_id?: string | null;
  referral_source?: string | null;
}

const MAX_DOCUMENTS = 50;
const REVIEW_STATUSES = ["verification_pending", "flagged_needs_review", "held_for_review"];

/** The account this login is on. The goals, survey, bank check and documents belong to the account: either person may do them. */
async function ownAccount(db: Db, userId: string): Promise<Account> {
  const account = await buyerAccountByLogin<Account>(db, userId, "*");
  if (!account) throw new Error("No buyer account");
  return account;
}

async function change(db: Db, accountId: string, patch: Record<string, unknown>) {
  const { error } = await db
    .from("buyer_accounts")
    .update({ ...patch, last_activity_at: new Date().toISOString(), stall_warning_sent_at: null })
    .eq("id", accountId);
  if (error) throw new Error("That wasn't saved. Please try again.");
}

const list = (value: unknown): UploadedDocument[] => (Array.isArray(value) ? (value as UploadedDocument[]) : []);

/** Files must be ones this login uploaded, in its own folder. Files already listed are kept; the date is the server's. */
function addDocuments(existing: unknown, added: Array<{ path: string; name: string }>, userId: string): UploadedDocument[] {
  if (added.length === 0) throw new Error("Choose a file first.");
  if (added.some((d) => !d.path.startsWith(`${userId}/`) || d.path.includes(".."))) throw new Error("That file isn't one you uploaded.");
  const before = list(existing);
  const known = new Set(before.map((d) => d.path));
  const now = new Date().toISOString();
  const next = [...before, ...added.filter((d) => !known.has(d.path)).map((d) => ({ path: d.path, name: d.name, uploaded_at: now }))];
  if (next.length > MAX_DOCUMENTS) throw new Error(`You can upload up to ${MAX_DOCUMENTS} files here.`);
  return next;
}

/** Step 2, the account holder's part: what they are buying for and their budget. The figure behind the budget is worked out here, never sent. */
export async function saveBuyerGoals(db: Db, params: { userId: string; intent: string; budgetBucket: string }) {
  const account = await ownAccount(db, params.userId);
  const bucket = bucketById(params.budgetBucket);
  if (!bucket) throw new Error("Select your target budget range.");
  await change(db, account.id, { intent: params.intent, target_budget_bucket: bucket.id, target_budget: liquidityBasisFor(bucket) });
  return { ok: true };
}

/** Step 3: the persona survey. The account goes on to the enrollment steps once the account holder's identity and selfie are in. */
export async function saveLifestyle(db: Db, params: { userId: string; locations: Array<{ zip: string; area: string }>; amenities: string[] }) {
  const account = await ownAccount(db, params.userId);
  if (params.locations.length === 0) throw new Error("Add at least one target zip code.");
  if (params.locations.some((l) => !/^\d{5}$/.test(l.zip))) throw new Error("Zip codes must be 5 digits.");

  let next: string | null = null;
  if (account.onboarding_status === "lifestyle_survey_pending") next = "payment_pending";
  else if (["not_started", "verification_pending"].includes(account.onboarding_status) && !account.enrollment_paid_at) {
    const { data: members } = await db.from("account_members").select("*").eq("buyer_account_id", account.id).eq("status", "active").eq("role", "primary");
    const holder = ((members ?? []) as Array<Parameters<typeof identityComplete>[0] & { id: string; id_document_url: string | null }>)[0];
    const { data: checks } = holder ? await db.from("member_liveness_checks").select("account_member_id, status, created_at").eq("account_member_id", holder.id) : { data: [] };
    const passed = holder && latestLiveness((checks ?? []) as Array<{ account_member_id: string; status: string; created_at: string }>, holder.id)?.status === "passed";
    if (!holder || !identityComplete(holder) || !holder.id_document_url || !passed) throw new Error("Finish your identity and selfie steps first.");
    next = "payment_pending";
  }
  await change(db, account.id, {
    target_zip_codes: params.locations,
    non_negotiable_amenities: params.amenities,
    // The first zip entered is the buyer's primary market, used to match a Resident Agent.
    primary_target_market: params.locations[0]!.zip,
    ...(next ? { onboarding_status: next } : {}),
  });
  return { accountId: account.id };
}

/** Step 4 is done for this member: their declaration is complete and they are eligible. The Hold Harmless comes after the bank check. */
export async function finishVettingStep(db: Db, params: { userId: string; actingMemberId: string }) {
  const { member } = await requireActingMember(db, params.userId, params.actingMemberId);
  // The account's own progress follows the account holder. The second person's steps are counted for the Golden Ticket.
  if (signsInSeparately(member)) return { advanced: false };
  const account = await ownAccount(db, params.userId);
  const steps = (await loadMemberSteps(db, account.id)).find((s) => s.memberId === member.id);
  if (!steps?.declaration) throw new Error("Complete your declaration first.");
  if (member.vetting_status !== "cleared") throw new Error("Your eligibility review isn't finished yet.");
  if (!account.enrollment_paid_at) throw new Error("Pay the enrollment fee first.");
  const from = account.onboarding_status;
  // payment_pending stays on an account until every member has signed the PRA; this member may go on once their own is signed.
  const advanced = ["vetting_pending", "verification_pending"].includes(from) || (from === "payment_pending" && steps.pra);
  // The bank check may already be done, for example after a review sent the account back to this step.
  await change(db, account.id, advanced ? { onboarding_status: bankCheckComplete(account) ? await statusAfterBankCheck(db, account.id) : "liquidity_pending" } : {});
  return { advanced };
}

/** The bank check is also done by a seller who keeps shares, on their vetting record. */
async function bankAccount(db: Db, userId: string): Promise<{ account: Account; feeNeeded: boolean }> {
  const own = await buyerAccountByLogin<Account>(db, userId, "*");
  if (own) return { account: own, feeNeeded: true };
  const { data } = await db.from("buyer_accounts").select("*").eq("id", (await accountFor(db, userId)).id).maybeSingle();
  if (!data) throw new Error("No buyer account");
  return { account: data as Account, feeNeeded: false };
}

/** The bank link didn't connect. Never replaces a finished check or documents already waiting for review. */
export async function recordFailedLink(db: Db, params: { userId: string }) {
  const { account } = await bankAccount(db, params.userId);
  if (bankCheckComplete(account) || account.liquidity_status === "manual_review_pending") return { liquidityStatus: account.liquidity_status };
  await change(db, account.id, { liquidity_status: "link_failed" });
  return { liquidityStatus: "link_failed" };
}

/** For the buyer's own bank page and dashboard. */
export async function myBankCheck(db: Db, params: { userId: string }) {
  const { account } = await bankAccount(db, params.userId);
  const { bankCheckState } = await import("@/lib/bank-check.server");
  return bankCheckState(db as never, account);
}

/** "Try again" on the bank page: the existing connection is asked once more. */
export async function retryBankCheck(db: Db, params: { userId: string }) {
  const { account } = await bankAccount(db, params.userId);
  if (!account.golden_ticket_issued) throw new Error("Finish your vetting first.");
  const { bankCheckState, runBankCheck } = await import("@/lib/bank-check.server");
  if (!(await bankCheckState(db as never, account)).needed) return { outcome: "yes" as const };
  return { outcome: await runBankCheck(db as never, { accountId: account.id, reason: "retry" }) };
}

/** Proof-of-funds documents, for divieight to review. */
export async function submitLiquidityDocuments(db: Db, params: { userId: string; documents: Array<{ path: string; name: string }> }) {
  const { account, feeNeeded } = await bankAccount(db, params.userId);
  if (feeNeeded && !account.enrollment_paid_at) throw new Error("Pay the enrollment fee first.");
  // A finished check that is no longer current, or that didn't pass, can be renewed with documents.
  const renewing = bankCheckComplete(account);
  const { bankCheckState } = await import("@/lib/bank-check.server");
  if (renewing && !(await bankCheckState(db as never, account)).needed) throw new Error("Your liquidity is already verified.");
  const documents = addDocuments(account.liquidity_documents, params.documents, params.userId);
  await change(db, account.id, {
    liquidity_documents: documents,
    liquidity_status: "manual_review_pending",
    ...(!renewing && ["golden_ticket_pending", "hold_harmless_pending"].includes(account.onboarding_status) ? { onboarding_status: "liquidity_pending" } : {}),
  });
  return { documents };
}

/** Whether divieight has a question open about this member: an unclear selfie, a possible sanctions match, or a review status. */
async function reviewOpen(db: Db, member: { id: string; vetting_status: string | null }): Promise<{ open: boolean; byCheck: boolean }> {
  const latest = async (table: string) => {
    const { data } = await db.from(table).select("account_member_id, status, created_at").eq("account_member_id", member.id);
    return latestLiveness((data ?? []) as Array<{ account_member_id: string; status: string; created_at: string }>, member.id)?.status ?? null;
  };
  const [liveness, sanctions] = await Promise.all([latest("member_liveness_checks"), latest("member_sanctions_screenings")]);
  const byCheck = liveness === "inconclusive" || sanctions === "possible_match";
  return { open: byCheck || REVIEW_STATUSES.includes(member.vetting_status ?? ""), byCheck };
}

/** The Verification Request page was opened. Only a member with a question open is marked; for anyone else, opening the page changes nothing. */
export async function openVerificationRequest(db: Db, params: { userId: string; actingMemberId: string }) {
  const { member } = await requireActingMember(db, params.userId, params.actingMemberId);
  const { open, byCheck } = await reviewOpen(db, member);
  if (byCheck) {
    if (!REVIEW_STATUSES.includes(member.vetting_status ?? "")) await db.from("account_members").update({ vetting_status: "verification_pending" }).eq("id", member.id);
    if (!signsInSeparately(member)) {
      const account = await ownAccount(db, params.userId);
      const keep = account.golden_ticket_issued || ["archived", "adverse_action", "active"].includes(account.onboarding_status);
      await change(db, account.id, keep ? {} : { onboarding_status: "verification_pending" });
    }
  }
  return { open };
}

export async function submitVerificationDocuments(db: Db, params: { userId: string; actingMemberId: string; documents: Array<{ path: string; name: string }> }) {
  const { member } = await requireActingMember(db, params.userId, params.actingMemberId);
  const { open } = await reviewOpen(db, member);
  if (!open) throw new Error("There is no open verification request for this person.");
  const documents = addDocuments((member as { verification_documents?: unknown }).verification_documents, params.documents, params.userId);
  const { error } = await db
    .from("account_members")
    .update({ verification_documents: documents, ...(REVIEW_STATUSES.includes(member.vetting_status ?? "") ? {} : { vetting_status: "verification_pending" }) })
    .eq("id", member.id);
  if (error) throw new Error("Those files weren't saved. Please try again.");
  return { documents };
}

/** No agent's link brought this buyer: the account is marked direct. Never touches a referring agent that is already set. */
export async function markDirectBuyer(db: Db, params: { userId: string }) {
  const account = await ownAccount(db, params.userId);
  if (account.referring_agent_id || account.referral_source === "direct_confirmed") return { marked: false };
  await db.from("buyer_accounts").update({ referral_source: "direct_confirmed" }).eq("id", account.id).is("referring_agent_id", null);
  return { marked: true };
}

/** One person's fee, in cents, from when each person on an account paid their own. */
const OLD_FEE_PER_PERSON_CENTS = 257_000;

export interface SecondPersonPayment {
  id: string;
  accountEmail: string;
  person: string;
  amountCents: number;
  paidAt: string | null;
}

/**
 * Payments that covered a second person: their own separate payment, or one payment for more than one person. The fee is now one per account, so divieight can
 * see who paid before that. A list only: nothing is refunded or changed.
 */
export async function secondPersonPayments(db: Db): Promise<SecondPersonPayment[]> {
  const { data, error } = await db.from("buyer_enrollment_payments").select("*").eq("status", "paid");
  if (error) throw new Error("The payments couldn't be read.");
  const rows = ((data ?? []) as Array<{ id: string; buyer_account_id: string; account_member_id?: string | null; amount_cents: number | null; created_at?: string | null; paid_at?: string | null }>).filter(
    (p) => p.account_member_id || (p.amount_cents ?? 0) > OLD_FEE_PER_PERSON_CENTS,
  );
  if (rows.length === 0) return [];
  const accountIds = [...new Set(rows.map((p) => p.buyer_account_id))];
  const [{ data: accounts }, { data: members }] = await Promise.all([
    db.from("buyer_accounts").select("id, email").in("id", accountIds),
    db.from("account_members").select("id, buyer_account_id, full_name, role").in("buyer_account_id", accountIds),
  ]);
  const people = (members ?? []) as Array<{ id: string; buyer_account_id: string; full_name: string | null; role: string }>;
  return rows
    .map((p) => {
      const person = p.account_member_id ? people.find((m) => m.id === p.account_member_id) : null;
      return {
        id: p.id,
        accountEmail: ((accounts ?? []) as Array<{ id: string; email: string }>).find((a) => a.id === p.buyer_account_id)?.email ?? "",
        person: p.account_member_id ? person?.full_name || "Second person" : "Both people, in one payment",
        amountCents: p.amount_cents ?? 0,
        paidAt: p.paid_at ?? p.created_at ?? null,
      };
    })
    .sort((a, b) => String(b.paidAt ?? "").localeCompare(String(a.paidAt ?? "")));
}
