/**
 * Member-level onboarding steps (server side): Block 1 (Plaid consent) and Block 2 (entity formation) per
 * member, the account-level Plaid link with combined assets, and the per-member typed-name
 * signatures for the PRA and the Hold Harmless. Every write names the acting member and touches
 * only that member's own records.
 */
import { BLOCK1_VERSIONS, BLOCK2_VERSIONS, BLOCK3, BLOCK5_DOCUMENT_TYPE, type ConsentVersion } from "@/constants/authorizationsCopy";
import { requireActingMember, type RequestContext } from "@/lib/account-members.server";
import { legalNamesMatch } from "@/lib/eligibility-declaration";
import { sha256 } from "@/lib/entity-genesis-stage2.server";
import { recordAuthorityUse, resolveAuthority } from "@/lib/member-authority.server";
import { rejectAuthorityAttempt } from "@/lib/member-authority";
import { CURRENT_HOLD_HARMLESS, HOLD_HARMLESS_CHANGED_MESSAGE } from "@/lib/hold-harmless";
import { PRA_CHANGED } from "@/lib/pra";
import { praToSign } from "@/lib/pra.server";
import { BANK_CHECK_FIRST_MESSAGE, PLAID_SANDBOX, bankCheckComplete, meetsLiquidityThreshold, sandboxBalanceFor, totalAvailableBalance, type PlaidAccountBalance } from "@/lib/liquidity";

type Db = { from: (t: string) => any };

const MISSING_SCHEMA = "Database is missing the member step tables — run member-steps.sql in Supabase.";
export const SIGNATURE_MISMATCH = "The signature must be this member's full legal name, exactly as it is on their account.";

const nameOf = (m: { full_name: string | null; role: string }) => m.full_name?.trim() || (m.role === "primary" ? "the account holder" : "the second member");

/** Everyone active on the account: each person consents and signs for themselves. */
async function activeMembers(db: Db, accountId: string) {
  const { data } = await db.from("account_members").select("*").eq("buyer_account_id", accountId).eq("status", "active");
  return (data ?? []) as Array<{ id: string; full_name: string | null; role: string }>;
}

async function audit(db: Db, userId: string, action: string, accountId: string, metadata: Record<string, unknown>) {
  await db.from("audit_log").insert({ actor_id: userId, actor_type: "buyer", action_type: action, entity_type: "buyer_account", entity_id: accountId, metadata });
}

// ---------------------------------------------------------------------------
// Blocks 1 and 2: each member accepts the version in force once. An acceptance of an earlier version keeps counting.
// ---------------------------------------------------------------------------

const BLOCKS = {
  block1: { table: "member_plaid_consents", versions: BLOCK1_VERSIONS, action: "buyer.plaid_consent_given" },
  block2: { table: "member_block2_authorizations", versions: BLOCK2_VERSIONS, action: "buyer.block2_accepted" },
} as const;
const known = (all: ConsentVersion[]) => all.map((v) => v.version);
export type AuthorizationBlock = keyof typeof BLOCKS;

export async function acceptAuthorization(db: Db, params: { userId: string; actingMemberId: string; block: AuthorizationBlock; request: RequestContext }) {
  const spec = BLOCKS[params.block];
  if (!spec) throw new Error("Unknown authorization");
  const { account, member } = await requireActingMember(db, params.userId, params.actingMemberId);
  const { data: existing, error: readError } = await db.from(spec.table).select("id, accepted_at").eq("account_member_id", member.id).in("text_version", known(spec.versions)).limit(1);
  if (readError) throw new Error(MISSING_SCHEMA);
  const before = ((existing ?? []) as Array<{ accepted_at: string }>)[0];
  if (before) return { acceptedAt: before.accepted_at, waitingOn: await waitingOnBlock(db, account.id, params.block) };
  const acceptedAt = new Date().toISOString();
  const now = spec.versions.at(-1)!;
  const hash = sha256(now.text);
  const { error } = await db.from(spec.table).insert({
    account_member_id: member.id,
    buyer_account_id: account.id,
    text_version: now.version,
    text_hash: hash,
    accepted_at: acceptedAt,
    ip: params.request.ip,
    user_agent: params.request.userAgent,
  });
  if (error && error.code !== "23505") throw new Error(MISSING_SCHEMA);
  // Kept for the account-level code that reads it: set once every active member has consented.
  const waitingOn = await waitingOnBlock(db, account.id, params.block);
  if (params.block === "block1" && waitingOn.length === 0) await db.from("buyer_accounts").update({ plaid_consent_at: acceptedAt }).eq("id", account.id).is("plaid_consent_at", null);
  await audit(db, params.userId, spec.action, account.id, { account_member_id: member.id, acted_by_member_id: member.id, text_version: now.version, text_hash: hash, ip_address: params.request.ip, user_agent: params.request.userAgent });
  return { acceptedAt, waitingOn };
}

/** Names of active members who haven't accepted this block yet. */
export async function waitingOnBlock(db: Db, accountId: string, block: AuthorizationBlock): Promise<string[]> {
  return waitingAmong(db, accountId, block, await activeMembers(db, accountId));
}

async function waitingAmong(db: Db, accountId: string, block: AuthorizationBlock, members: Array<{ id: string; full_name: string | null; role: string }>): Promise<string[]> {
  const spec = BLOCKS[block];
  const { data } = await db.from(spec.table).select("account_member_id").eq("buyer_account_id", accountId).in("text_version", known(spec.versions));
  const done = new Set(((data ?? []) as Array<{ account_member_id: string }>).map((r) => r.account_member_id));
  return members.filter((m) => !done.has(m.id)).map(nameOf);
}

export async function authorizationState(db: Db, params: { userId: string; actingMemberId: string }) {
  const { account, member } = await requireActingMember(db, params.userId, params.actingMemberId);
  const out: Record<AuthorizationBlock, { acceptedAt: string | null; waitingOn: string[] }> = { block1: { acceptedAt: null, waitingOn: [] }, block2: { acceptedAt: null, waitingOn: [] } };
  for (const block of Object.keys(BLOCKS) as AuthorizationBlock[]) {
    const { data } = await db.from(BLOCKS[block].table).select("accepted_at").eq("account_member_id", member.id).in("text_version", known(BLOCKS[block].versions)).limit(1);
    out[block] = { acceptedAt: ((data ?? []) as Array<{ accepted_at: string }>)[0]?.accepted_at ?? null, waitingOn: await waitingOnBlock(db, account.id, block) };
  }
  return out;
}

/** Entity Genesis Stage 2 gate: every active member of every buyer account given has accepted Block 2. */
export async function block2MissingFor(db: Db, accountIds: string[], propertyId: string | null = null): Promise<string[]> {
  const { membersForProperty } = await import("@/lib/property-members.server");
  const missing: string[] = [];
  for (const id of accountIds) {
    missing.push(...(await waitingAmong(db, id, "block2", await membersForProperty<{ id: string; full_name: string | null; role: string }>(db, id, propertyId))));
  }
  return missing;
}

// ---------------------------------------------------------------------------
// Block 3: Member Perks. One choice for the account, optional, open to change at any time
// ---------------------------------------------------------------------------

export async function setPerksChoice(db: Db, params: { userId: string; consent: boolean; request: RequestContext }) {
  const { data } = await db.from("buyer_accounts").select("id, lifestyle_perks_consent, lifestyle_perks_consent_at").eq("auth_user_id", params.userId).maybeSingle();
  const acct = data as { id: string; lifestyle_perks_consent: boolean; lifestyle_perks_consent_at: string | null } | null;
  if (!acct) throw new Error("Only the account holder can change this.");
  if (params.consent && acct.lifestyle_perks_consent) return { consent: true, consentAt: acct.lifestyle_perks_consent_at };
  const now = new Date().toISOString();
  const consentAt = params.consent ? now : null;
  const { error } = await db.from("buyer_accounts").update({ lifestyle_perks_consent: params.consent, lifestyle_perks_consent_at: consentAt, lifestyle_perks_prompt_dismissed_at: now }).eq("id", acct.id);
  if (error) throw new Error("Your choice wasn't saved. Please try again.");
  await audit(db, params.userId, params.consent ? "buyer.perks_consent_given" : acct.lifestyle_perks_consent ? "buyer.perks_consent_withdrawn" : "buyer.perks_consent_declined", acct.id, {
    text_version: BLOCK3.version,
    text_hash: sha256(BLOCK3.text),
    consent: params.consent,
    ip_address: params.request.ip,
    user_agent: params.request.userAgent,
  });
  return { consent: params.consent, consentAt };
}

// ---------------------------------------------------------------------------
// The Plaid link: account-level, either member, assets combined
// ---------------------------------------------------------------------------

/** The account's combined available assets across every linked account, whoever linked it. */
export function combinedAvailable(links: Array<{ balances: PlaidAccountBalance[] }>): number {
  return links.reduce((sum, l) => sum + totalAvailableBalance(l.balances), 0);
}

/** Whether the account's combined assets across every link meet the liquidity threshold for its budget. */
export function combinedLiquidityPasses(links: Array<{ balances: PlaidAccountBalance[] }>, budget: number | null): boolean {
  return meetsLiquidityThreshold(links.flatMap((l) => l.balances ?? []), budget);
}

/**
 * Records one Plaid link for the account (simulated sandbox balances) and re-runs the liquidity
 * check on the combined total. Allowed only once every active member has given Block 1 consent.
 * Balances are kept server-side only; nobody but this check ever sees a figure.
 */
export async function recordPlaidLink(db: Db, params: { userId: string; actingMemberId: string; request: RequestContext }) {
  const { account, member } = await requireActingMember(db, params.userId, params.actingMemberId);
  const waiting = await waitingOnBlock(db, account.id, "block1");
  if (waiting.length) throw new Error(`Every member must consent to account linking first. Waiting on: ${waiting.join(" and ")}.`);
  // A seller who keeps shares: the check is made against the value of those shares.
  if (account.sellerVetting) await (await import("@/lib/seller-vetting.server")).setBankFigure(db, params.userId);
  const { data: acct } = await db.from("buyer_accounts").select("id, target_budget, golden_ticket_issued").eq("id", account.id).maybeSingle();
  const budget = (acct as { target_budget: number | null } | null)?.target_budget ?? null;
  const balances = sandboxBalanceFor(budget);
  const { error } = await db.from("account_liquidity_links").insert({ buyer_account_id: account.id, linked_by_member_id: member.id, institution: PLAID_SANDBOX.institution, balances, linked_at: new Date().toISOString() });
  if (error) throw new Error(MISSING_SCHEMA);
  const { data: links } = await db.from("account_liquidity_links").select("balances").eq("buyer_account_id", account.id);
  const passed = combinedLiquidityPasses((links ?? []) as Array<{ balances: PlaidAccountBalance[] }>, budget);
  const now = new Date().toISOString();
  await db
    .from("buyer_accounts")
    .update({
      liquidity_verified: passed,
      liquidity_verified_at: passed ? now : null,
      liquidity_status: passed ? "verified" : "insufficient",
      liquidity_institution: PLAID_SANDBOX.institution,
      last_activity_at: now,
      stall_warning_sent_at: null,
      // An account that already has its Golden Ticket is never sent back.
      ...((acct as { golden_ticket_issued?: boolean } | null)?.golden_ticket_issued ? {} : { onboarding_status: passed ? await statusAfterBankCheck(db, account.id) : "liquidity_pending" }),
    })
    .eq("id", account.id);
  // Binary outcome only: no balance, total or threshold figure in the audit trail.
  await audit(db, params.userId, passed ? "buyer.liquidity_verified" : "buyer.liquidity_insufficient", account.id, { institution: PLAID_SANDBOX.institution, result: passed ? "verified" : "insufficient", linked_by_member_id: member.id, links: ((links ?? []) as unknown[]).length, simulated: true });
  return { passed };
}

// ---------------------------------------------------------------------------
// Per-member signatures: the PRA and the Hold Harmless
// ---------------------------------------------------------------------------

export type MemberDocument = "PRA" | "HOLD_HARMLESS";

/**
 * Whether one member may sign a document on another's behalf. Always false until the
 * member_authority_grants table is added by the authority prompt (M4).
 */
export async function canSignOnBehalf(db: Db, accountId: string, grantorMemberId: string, granteeMemberId: string, document: "pra" | "hold_harmless"): Promise<boolean> {
  // Only the PRA can be signed for someone else, and only under a live documented-authority grant.
  if (document !== "pra") return false;
  try {
    await resolveAuthority(db, { accountId, actingMemberId: granteeMemberId, onBehalfOfMemberId: grantorMemberId, scope: "pra" });
    return true;
  } catch {
    return false;
  }
}

export async function signMemberDocument(
  db: Db,
  params: { userId: string; actingMemberId: string; documentType: MemberDocument; documentVersion: string; documentHash: string; typedName: string; onBehalfOfMemberId?: string | null; day?: string | null; request: RequestContext },
): Promise<{ id: string; waitingOn: string[] }> {
  if (params.documentType !== "PRA" && params.documentType !== "HOLD_HARMLESS") throw new Error("Unknown document");
  // The Hold Harmless is always the member's own. Authority can never cover it.
  if (params.documentType === "HOLD_HARMLESS") rejectAuthorityAttempt(params, "hold_harmless");
  const { account, member } = await requireActingMember(db, params.userId, params.actingMemberId);
  const typed = params.typedName.trim();
  // The typed name is the ACTING member's own, checked here against account_members.full_name.
  if (!legalNamesMatch(typed, member.full_name ?? "")) throw new Error(SIGNATURE_MISMATCH);
  // Signing the PRA for another member: only under a live documented-authority grant.
  const use = params.onBehalfOfMemberId ? await resolveAuthority(db, { accountId: account.id, actingMemberId: member.id, onBehalfOfMemberId: params.onBehalfOfMemberId, scope: "pra" }) : null;
  const signerId = use ? use.onBehalfOfMemberId : member.id;
  const { data: existing } = await db.from("signed_documents").select("id").eq("buyer_account_id", account.id).eq("document_type", params.documentType).eq("account_member_id", signerId).limit(1);
  let id = ((existing ?? []) as Array<{ id: string }>)[0]?.id ?? null;
  // Signed before members were named on signatures: that one is the account holder's, and it stays valid.
  if (!id && params.documentType === "HOLD_HARMLESS" && (await holdHarmlessSigners(db, account.id)).has(member.id)) {
    const { data: older } = await db.from("signed_documents").select("id").eq("buyer_account_id", account.id).eq("document_type", "HOLD_HARMLESS").is("account_member_id", null).limit(1);
    id = ((older ?? []) as Array<{ id: string }>)[0]?.id ?? null;
  }
  // The Hold Harmless comes after the bank check, whichever page or call asks for it.
  if (!id && params.documentType === "HOLD_HARMLESS") {
    const { data: acct } = await db.from("buyer_accounts").select("golden_ticket_issued, liquidity_verified, liquidity_status").eq("id", account.id).maybeSingle();
    if (!bankCheckComplete(acct ?? {})) throw new Error(BANK_CHECK_FIRST_MESSAGE);
    // What is recorded is the text in force now. A page left open since an earlier version has to be reloaded and read again.
    if (params.documentVersion !== CURRENT_HOLD_HARMLESS.version || params.documentHash !== CURRENT_HOLD_HARMLESS.hash) throw new Error(HOLD_HARMLESS_CHANGED_MESSAGE);
  }
  // The PRA is the text the server builds now, in force and dated today. It is kept before the signature is written. Someone who already signed is not asked again.
  if (!id && params.documentType === "PRA") {
    const doc = await praToSign(db, { userId: params.userId, actingMemberId: member.id, onBehalfOfMemberId: use?.onBehalfOfMemberId ?? null, day: params.day ?? null });
    if (params.documentVersion !== doc.version || params.documentHash !== doc.hash) throw new Error(PRA_CHANGED);
    if (!(await adviceAccepted(db, account.id, signerId))) throw new Error("The Independent Professional Advice notice (Block 5) comes first. Each person accepts it for themselves.");
    await (await import("@/lib/document-access.server")).keepPraText(db, { userId: params.userId, document: doc });
  }
  if (!id) {
    const { data, error } = await db
      .from("signed_documents")
      .insert({
        buyer_account_id: account.id,
        account_member_id: signerId,
        acted_by_member_id: member.id,
        on_behalf_of_member_id: use?.onBehalfOfMemberId ?? null,
        authority_grant_id: use?.authorityGrantId ?? null,
        document_type: params.documentType,
        document_version: params.documentVersion,
        signed_name: typed,
        document_hash: params.documentHash,
        ip_address: params.request.ip,
        user_agent: params.request.userAgent,
      })
      .select("id")
      .single();
    if (error) throw new Error(error.message);
    id = (data as { id: string }).id;
    await audit(db, params.userId, params.documentType === "PRA" ? "buyer.pra_signed" : "buyer.hold_harmless_signed", account.id, {
      document_hash: params.documentHash,
      document_version: params.documentVersion,
      account_member_id: signerId,
      acted_by_member_id: member.id,
      on_behalf_of_member_id: use?.onBehalfOfMemberId ?? null,
      authority_grant_id: use?.authorityGrantId ?? null,
      ip_address: params.request.ip,
      user_agent: params.request.userAgent,
    });
    if (use) await recordAuthorityUse(db, { userId: params.userId, accountId: account.id, use, scope: "pra", what: "signed the Priority Reservation Agreement", record: { table: "signed_documents", id }, request: params.request });
  }
  const waitingOn = await waitingOnSignature(db, account.id, params.documentType);
  if (params.documentType === "PRA" && waitingOn.length === 0) {
    // The PRA is executed once every member has signed: the account moves on to vetting.
    await db.from("buyer_accounts").update({ onboarding_status: "vetting_pending", last_activity_at: new Date().toISOString(), stall_warning_sent_at: null }).eq("id", account.id).eq("onboarding_status", "payment_pending");
  }
  if (params.documentType === "HOLD_HARMLESS") await moveOnWhenAllSigned(db, account.id);
  return { id: id!, waitingOn };
}

/** Whether this member accepted the Independent Professional Advice notice, in any version. One from before members were named on it is the account holder's. */
export async function adviceAccepted(db: Db, accountId: string, memberId: string): Promise<boolean> {
  const holder = (await activeMembers(db, accountId)).find((m) => m.role === "primary")?.id;
  const { data } = await db.from("signed_documents").select("account_member_id").eq("buyer_account_id", accountId).eq("document_type", BLOCK5_DOCUMENT_TYPE);
  return ((data ?? []) as Array<{ account_member_id: string | null }>).some((d) => (d.account_member_id ?? holder) === memberId);
}

/** The active members who have signed the Hold Harmless. A signature from before members were named on them belongs to the account holder. */
async function holdHarmlessSigners(db: Db, accountId: string): Promise<Set<string>> {
  const holder = (await activeMembers(db, accountId)).find((m) => m.role === "primary")?.id;
  const { data } = await db.from("signed_documents").select("account_member_id").eq("buyer_account_id", accountId).eq("document_type", "HOLD_HARMLESS");
  return new Set(((data ?? []) as Array<{ account_member_id: string | null }>).map((r) => r.account_member_id ?? holder ?? ""));
}

/** Where an account goes once its bank check passes: to the Hold Harmless, or straight to the Golden Ticket when everyone had signed it already. */
export async function statusAfterBankCheck(db: Db, accountId: string): Promise<"hold_harmless_pending" | "golden_ticket_pending"> {
  return (await waitingOnSignature(db, accountId, "HOLD_HARMLESS")).length ? "hold_harmless_pending" : "golden_ticket_pending";
}

/** Moves the account to the Golden Ticket step once the bank check is done and every active member has signed. Changes nothing otherwise. */
export async function moveOnWhenAllSigned(db: Db, accountId: string): Promise<void> {
  const { data } = await db.from("buyer_accounts").select("onboarding_status, golden_ticket_issued, liquidity_verified, liquidity_status").eq("id", accountId).maybeSingle();
  if (!data || data.golden_ticket_issued || !bankCheckComplete(data) || !["liquidity_pending", "hold_harmless_pending"].includes(data.onboarding_status)) return;
  const next = await statusAfterBankCheck(db, accountId);
  if (next !== data.onboarding_status) await db.from("buyer_accounts").update({ onboarding_status: next, last_activity_at: new Date().toISOString(), stall_warning_sent_at: null }).eq("id", accountId).eq("onboarding_status", data.onboarding_status);
}

export async function waitingOnSignature(db: Db, accountId: string, documentType: MemberDocument): Promise<string[]> {
  const members = await activeMembers(db, accountId);
  if (documentType === "HOLD_HARMLESS") {
    const signers = await holdHarmlessSigners(db, accountId);
    return members.filter((m) => !signers.has(m.id)).map(nameOf);
  }
  const { data } = await db.from("signed_documents").select("account_member_id").eq("buyer_account_id", accountId).eq("document_type", documentType);
  const signed = new Set(((data ?? []) as Array<{ account_member_id: string | null }>).map((r) => r.account_member_id));
  return members.filter((m) => !signed.has(m.id)).map(nameOf);
}

export async function signatureState(db: Db, params: { userId: string; actingMemberId: string; documentType: MemberDocument }) {
  const { account, member } = await requireActingMember(db, params.userId, params.actingMemberId);
  const { data } = await db.from("signed_documents").select("id, document_version").eq("buyer_account_id", account.id).eq("document_type", params.documentType).eq("account_member_id", member.id).limit(1);
  let row = ((data ?? []) as Array<{ document_version: string | null }>)[0] ?? null;
  if (!row && params.documentType === "HOLD_HARMLESS" && (await holdHarmlessSigners(db, account.id)).has(member.id)) {
    const { data: older } = await db.from("signed_documents").select("id, document_version").eq("buyer_account_id", account.id).eq("document_type", "HOLD_HARMLESS").is("account_member_id", null).limit(1);
    row = ((older ?? []) as Array<{ document_version: string | null }>)[0] ?? { document_version: null };
  }
  return { signed: row != null, signedVersion: row?.document_version ?? null, memberName: member.full_name ?? "", waitingOn: await waitingOnSignature(db, account.id, params.documentType) };
}
