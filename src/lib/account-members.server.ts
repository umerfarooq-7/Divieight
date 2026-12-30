/**
 * Account Members (server side). Up to two people on one Buyer Account, each with a login of their own (older accounts may still share one).
 * Every member-level write names an active member of the caller's own account, and is
 * audited with who was acting, the IP and the user agent. account-members.sql holds
 * the same limits in the database.
 */

import {
  ELIGIBILITY_LABELS,
  eligibilityOf,
  identityComplete,
  isValidEmail,
  LIMIT_MESSAGE,
  LOCKED_MESSAGE,
  MAX_ACTIVE_MEMBERS,
  normalizeEmail,
  POD_MESSAGE,
  SAME_EMAIL_MESSAGE,
  SAME_PERSON_MESSAGE,
  samePerson,
  signsInSeparately,
  type AccountMemberView,
  type MemberEligibility,
} from "@/lib/account-members";
import { bankCheckComplete } from "@/lib/liquidity";
import { accountRollup, loadMemberSteps, missingSteps, type AccountStatus } from "@/lib/account-rollup";

type Db = { from: (t: string) => any };

export interface RequestContext {
  ip: string | null;
  userAgent: string | null;
}

interface MemberRow {
  id: string;
  buyer_account_id: string;
  role: "primary" | "member";
  status: "active" | "removed";
  full_name: string | null;
  email: string | null;
  phone: string | null;
  address: string | null;
  date_of_birth: string | null;
  id_document_number: string | null;
  id_document_url?: string | null;
  auth_user_id?: string | null;
  invite_token_hash?: string | null;
  shared_login_until_joined?: boolean | null;
  vetting_status: string | null;
  fcra_consent_at: string | null;
  background_check_result: string | null;
}

interface AccountRow {
  id: string;
  email: string;
  golden_ticket_issued: boolean;
  /** Stamped when the enrollment fee is paid. */
  enrollment_paid_at?: string | null;
  liquidity_verified?: boolean | null;
  liquidity_status?: string | null;
  /** Set when this is the second person's own login: the only member they can act as is this one. */
  viaMemberId?: string | null;
  /** A seller's vetting record (seller-vetting.server.ts), never a buyer's account: nobody can be added to it. */
  sellerVetting?: true;
}

/**
 * The account a login belongs to: the account holder's own, or, for the second person's own login, the same account with the one member they are.
 * Everything member-level goes through this, so each login only ever reaches its own steps.
 */
export async function accountFor(db: Db, userId: string): Promise<AccountRow> {
  const { data } = await db.from("buyer_accounts").select("id, email, golden_ticket_issued, enrollment_paid_at, liquidity_verified, liquidity_status").eq("auth_user_id", userId).maybeSingle();
  if (data) return data as AccountRow;
  const { data: member } = await db.from("account_members").select("id, buyer_account_id").eq("auth_user_id", userId).eq("status", "active").maybeSingle();
  if (!member) {
    const vetting = await sellerVettingAccount(db, userId);
    if (!vetting) throw new Error("No buyer account");
    return vetting;
  }
  const { data: account } = await db.from("buyer_accounts").select("id, email, golden_ticket_issued, enrollment_paid_at, liquidity_verified, liquidity_status").eq("id", (member as { buyer_account_id: string }).buyer_account_id).maybeSingle();
  if (!account) throw new Error("No buyer account");
  return { ...(account as AccountRow), viaMemberId: (member as { id: string }).id };
}

/** The vetting record of a seller who keeps shares. They go through the buyers' own steps on it (hybrid-seller-vetting.sql). */
async function sellerVettingAccount(db: Db, userId: string): Promise<AccountRow | null> {
  const { data: seller } = await db.from("sellers").select("vetting_account_id").eq("id", userId).maybeSingle();
  const id = (seller as { vetting_account_id?: string | null } | null)?.vetting_account_id;
  if (!id) return null;
  const { data } = await db.from("buyer_accounts").select("id, email, golden_ticket_issued, enrollment_paid_at, liquidity_verified, liquidity_status").eq("id", id).eq("intent", "seller_vetting").maybeSingle();
  return data ? { ...(data as AccountRow), sellerVetting: true } : null;
}

export async function activeMembers(db: Db, accountId: string): Promise<MemberRow[]> {
  const { data } = await db.from("account_members").select("*").eq("buyer_account_id", accountId).eq("status", "active").order("created_at", { ascending: true });
  return ((data ?? []) as MemberRow[]).sort((a, b) => Number(b.role === "primary") - Number(a.role === "primary"));
}

/** Golden Ticket issued, or the account sits on a locked cap table. */
export async function membersLocked(db: Db, account: AccountRow): Promise<boolean> {
  if (account.golden_ticket_issued || account.sellerVetting) return true;
  const { data: cap } = await db.from("cap_table_entries").select("property_id").eq("buyer_account_id", account.id);
  const properties = [...new Set(((cap ?? []) as Array<{ property_id: string }>).map((c) => c.property_id))];
  if (properties.length === 0) return false;
  const { data: locked } = await db.from("entity_genesis").select("property_id, cap_table_locked_at").in("property_id", properties);
  return ((locked ?? []) as Array<{ cap_table_locked_at: string | null }>).some((g) => g.cap_table_locked_at);
}

/**
 * The server rule: the member must belong to this login's account and be active.
 * Anything else is refused, with the same message whether it exists or not.
 */
export async function requireActingMember(db: Db, userId: string, memberId: string, opts: { primary?: boolean } = {}) {
  const account = await accountFor(db, userId);
  const { data } = await db.from("account_members").select("*").eq("id", memberId).maybeSingle();
  const member = data as MemberRow | null;
  if (!member || member.buyer_account_id !== account.id || member.status !== "active") throw new Error("That member isn't on your account.");
  // Each login acts only as itself. The account holder can't act for someone who has (or is being sent) a login of their own: that person signs in and does it.
  if (account.viaMemberId && member.id !== account.viaMemberId) throw new Error("That member isn't on your account.");
  if (!account.viaMemberId && signsInSeparately(member)) throw new Error("That person signs in with their own login.");
  if (opts.primary && member.role !== "primary") throw new Error("Only the account holder can change who is on the account.");
  return { account, member };
}

async function audit(db: Db, params: { userId: string; action: string; accountId: string; actingMemberId: string | null; request: RequestContext; extra?: Record<string, unknown> }) {
  await db.from("audit_log").insert({
    actor_id: params.userId,
    actor_type: "buyer",
    action_type: params.action,
    entity_type: "buyer_account",
    entity_id: params.accountId,
    metadata: { acted_by_member_id: params.actingMemberId, ip_address: params.request.ip, user_agent: params.request.userAgent, at: new Date().toISOString(), ...params.extra },
  });
}

/** "I am <Full Name>": recorded every time someone takes over the keyboard. */
export async function recordActingMember(db: Db, params: { userId: string; memberId: string; step: string; request: RequestContext }) {
  const { account, member } = await requireActingMember(db, params.userId, params.memberId);
  await audit(db, { userId: params.userId, action: "buyer.member_acting", accountId: account.id, actingMemberId: member.id, request: params.request, extra: { step: params.step } });
}

// ---------------------------------------------------------------------------
// The account's members, with each one's checklist
// ---------------------------------------------------------------------------

export async function myAccountMembers(db: Db, userId: string): Promise<{ accountId: string; locked: boolean; canAdd: boolean; isHolder: boolean; members: AccountMemberView[]; accountStatus: AccountStatus; other: AccountMemberView | null }> {
  const account = await accountFor(db, userId);
  const allMembers = await activeMembers(db, account.id);
  // The people this login completes steps for. The other person, when they have a login of their own, comes back separately and only as done or not done.
  const members = account.viaMemberId ? allMembers.filter((m) => m.id === account.viaMemberId) : allMembers.filter((m) => !signsInSeparately(m));
  const { data: docs } = await db.from("signed_documents").select("document_type, account_member_id, signed_name").eq("buyer_account_id", account.id);
  const signed = (docs ?? []) as Array<{ document_type: string; account_member_id: string | null; signed_name: string | null }>;
  // Block 4: each member's own Eligibility Declaration (complete). Missing table → nothing declared yet.
  const { data: declRows } = await db.from("eligibility_declarations").select("account_member_id").eq("buyer_account_id", account.id).eq("status", "complete");
  const declared = new Set(((declRows ?? []) as Array<{ account_member_id: string }>).map((r) => r.account_member_id));
  const { livenessByMember } = await import("@/lib/liveness.server");
  const liveness = await livenessByMember(db, account.id);
  // The engine's result is the member's status; without one, a member is never shown as eligible.
  const { currentResults } = await import("@/lib/eligibility-engine.server");
  const results = await currentResults(db, account.id).catch(() => ({}) as Record<string, null>);
  const statusOf = (m: MemberRow): MemberEligibility => {
    const r = results[m.id]?.result;
    if (r) return r;
    const fallback = eligibilityOf(m.vetting_status, liveness[m.id] ?? null);
    return fallback === "eligible" ? "pending" : fallback;
  };
  // Signatures from before members were named on them belong to the account holder.
  const signedBy = (type: string, m: MemberRow) =>
    signed.some((d) => d.document_type === type && (d.account_member_id === m.id || (!d.account_member_id && (m.role === "primary" || (d.signed_name ?? "").trim().toLowerCase() === (m.full_name ?? "").trim().toLowerCase()))));
  const locked = await membersLocked(db, account);
  // Every member-level step, from the same roll-up the Golden Ticket uses.
  const steps = await loadMemberSteps(db, account.id);
  const stepsOf = (id: string) => steps.find((s) => s.memberId === id);
  const view = (m: MemberRow): AccountMemberView => ({
      id: m.id,
      role: m.role,
      fullName: m.full_name ?? "",
      email: m.email,
      phone: m.phone,
      hasLogin: Boolean(m.auth_user_id),
      invited: Boolean(m.invite_token_hash) && !m.auth_user_id,
      eligibility: statusOf(m),
      checklist: [
        { key: "identity", label: "Identity", done: identityComplete(m) },
        { key: "liveness", label: "Liveness check", done: liveness[m.id] === "passed" },
        { key: "standard", label: "Read the Eligibility Standard", done: Boolean(stepsOf(m.id)?.standardRead) },
        { key: "independent_advice", label: "Independent advice notice", done: signedBy("block_5_independent_advice", m) },
        { key: "pra", label: "Priority Reservation Agreement", done: Boolean(stepsOf(m.id)?.pra) },
        { key: "declaration", label: "Eligibility declaration", done: declared.has(m.id) },
        { key: "w9", label: "W-9", done: Boolean(stepsOf(m.id)?.w9) },
        { key: "block2", label: "Entity formation authorization", done: Boolean(stepsOf(m.id)?.block2) },
        { key: "block1", label: "Account linking consent", done: Boolean(stepsOf(m.id)?.block1) },
        // Done once for the account, so it reads the same for both people.
        { key: "bank_check", label: "Bank check (once for the account)", done: bankCheckComplete(account) },
        { key: "hold_harmless", label: "Hold Harmless", done: signedBy("HOLD_HARMLESS", m) },
      ],
  });
  // Never the other person's result or contact details beyond what the account holder typed: only how far they are.
  const otherRow = allMembers.find((m) => !members.includes(m)) ?? null;
  const other = otherRow ? { ...view(otherRow), eligibility: "pending" as const, phone: null, email: account.viaMemberId ? null : otherRow.email } : null;
  // The other person being held is theirs to know.
  const { status } = accountRollup(steps);
  return {
    accountId: account.id,
    isHolder: !account.viaMemberId,
    locked,
    accountStatus: otherRow && status === "held" && !members.some((m) => stepsOf(m.id)?.result === "held") ? "pending" : status,
    canAdd: !locked && !account.viaMemberId && allMembers.length < MAX_ACTIVE_MEMBERS,
    members: members.map(view),
    other,
  };
}

// ---------------------------------------------------------------------------
// Adding, editing and removing the second member (the account holder, before the lock)
// ---------------------------------------------------------------------------

/** The same person in another account that shares a pod with this one. */
async function inAnotherAccountOfPod(db: Db, accountId: string, email: string): Promise<boolean> {
  const { data: mine } = await db.from("pod_reservations").select("property_id").eq("buyer_account_id", accountId).eq("status", "reserved");
  const properties = [...new Set(((mine ?? []) as Array<{ property_id: string }>).map((r) => r.property_id))];
  if (properties.length === 0) return false;
  const { data: others } = await db.from("pod_reservations").select("buyer_account_id").in("property_id", properties).eq("status", "reserved");
  const accounts = [...new Set(((others ?? []) as Array<{ buyer_account_id: string }>).map((r) => r.buyer_account_id))].filter((a) => a !== accountId);
  if (accounts.length === 0) return false;
  const { data: people } = await db.from("account_members").select("email").in("buyer_account_id", accounts).eq("status", "active");
  return ((people ?? []) as Array<{ email: string | null }>).some((p) => p.email && normalizeEmail(p.email) === email);
}

export async function checkEmail(db: Db, account: AccountRow, members: MemberRow[], email: string, exceptId: string | null) {
  const clean = normalizeEmail(email);
  if (!isValidEmail(clean)) throw new Error("Enter a valid email address.");
  if (clean === normalizeEmail(account.email) || members.some((m) => m.id !== exceptId && m.email && normalizeEmail(m.email) === clean)) throw new Error(SAME_EMAIL_MESSAGE);
  if (await inAnotherAccountOfPod(db, account.id, clean)) throw new Error(POD_MESSAGE);
  return clean;
}

const friendly = (error: { code?: string; message?: string }) => {
  const m = error.message ?? "";
  if (/at most two/i.test(m)) return LIMIT_MESSAGE;
  if (/own email|one_email/i.test(m)) return SAME_EMAIL_MESSAGE;
  if (/different person/i.test(m)) return SAME_PERSON_MESSAGE;
  if (/same pod/i.test(m)) return POD_MESSAGE;
  if (/Golden Ticket/i.test(m)) return LOCKED_MESSAGE;
  if (/status|column/i.test(m)) return "Database is missing the member columns — run account-members.sql in Supabase.";
  return m || "That didn't save. Please try again.";
};

/** A refused change to the members is itself recorded: who tried, what, and that it was blocked. */
export async function refuseLocked(db: Db, params: { userId: string; actingMemberId: string; accountId: string; request: RequestContext; attempted: string; memberId?: string | null }): Promise<never> {
  await audit(db, { userId: params.userId, action: "buyer.member_change_blocked", accountId: params.accountId, actingMemberId: params.actingMemberId, request: params.request, extra: { attempted: params.attempted, member_id: params.memberId ?? null, reason: "locked" } });
  throw new Error(LOCKED_MESSAGE);
}

export async function updateSecondMember(db: Db, params: { userId: string; actingMemberId: string; memberId: string; fullName: string; email: string; phone: string | null; request: RequestContext }) {
  const { account, member: acting } = await requireActingMember(db, params.userId, params.actingMemberId, { primary: true });
  if (await membersLocked(db, account)) return refuseLocked(db, { userId: params.userId, actingMemberId: acting.id, accountId: account.id, request: params.request, attempted: "update", memberId: params.memberId });
  const members = await activeMembers(db, account.id);
  const target = members.find((m) => m.id === params.memberId && m.role === "member");
  if (!target) throw new Error("That member isn't on your account.");
  const email = await checkEmail(db, account, members, params.email, target.id);
  const { error } = await db.from("account_members").update({ full_name: params.fullName, email, phone: params.phone }).eq("id", target.id).eq("status", "active");
  if (error) throw new Error(friendly(error));
  await audit(db, { userId: params.userId, action: "buyer.member_updated", accountId: account.id, actingMemberId: acting.id, request: params.request, extra: { member_id: target.id } });
}

/** How long between two reminders to the same member. */
export const REMINDER_INTERVAL_MS = 24 * 3_600_000;

/**
 * The account holder nudges the second member to finish their steps. The member has no login, so the email goes to
 * their own address and tells them to ask the account holder to switch to them. Once a day per member at most.
 */
export async function remindSecondMember(db: Db, params: { userId: string; actingMemberId: string; memberId: string; request: RequestContext }) {
  const { account, member: acting } = await requireActingMember(db, params.userId, params.actingMemberId, { primary: true });
  if (await membersLocked(db, account)) return refuseLocked(db, { userId: params.userId, actingMemberId: acting.id, accountId: account.id, request: params.request, attempted: "remind", memberId: params.memberId });
  const members = await activeMembers(db, account.id);
  const target = members.find((m) => m.id === params.memberId && m.role === "member");
  if (!target || !target.email) throw new Error("That member isn't on your account.");
  const steps = await loadMemberSteps(db, account.id);
  const mine = steps.find((s) => s.memberId === target.id);
  if (mine && mine.result === "eligible" && missingSteps(mine).length === 0) throw new Error("This member has finished every step.");
  const { data: earlier } = await db.from("audit_log").select("metadata").eq("action_type", "buyer.member_reminded").eq("entity_id", account.id);
  const recent = ((earlier ?? []) as Array<{ metadata: { member_id?: string; at?: string } }>).some((r) => r.metadata?.member_id === target.id && r.metadata?.at && Date.now() - Date.parse(r.metadata.at) < REMINDER_INTERVAL_MS);
  if (recent) throw new Error("A reminder was already sent in the last 24 hours.");
  const left = mine ? missingSteps(mine).map((s) => s.label) : [];
  const { sendEmail } = await import("@/lib/authorization.notify.server");
  const body = `${(acting.full_name ?? "The account holder").trim()} added you to a divieight account and is waiting for you to finish your steps${left.length ? ` (${left.join(", ")})` : ""}. Ask them to sign in and choose "I am ${(target.full_name ?? "you").trim()}" to continue as yourself.`;
  const emailed = await sendEmail(target.email, "Your divieight steps are waiting", body, null, "Open divieight");
  await audit(db, { userId: params.userId, action: "buyer.member_reminded", accountId: account.id, actingMemberId: acting.id, request: params.request, extra: { member_id: target.id, emailed } });
  return { emailed };
}

/** The person who left may have been the only one still to sign the Hold Harmless. */
async function afterMemberRemoved(db: Db, accountId: string) {
  await (await import("@/lib/member-steps.server")).moveOnWhenAllSigned(db, accountId);
}

/** Soft remove: the row and everything it signed stay. */
export async function removeSecondMember(db: Db, params: { userId: string; actingMemberId: string; memberId: string; request: RequestContext }) {
  const { account, member: acting } = await requireActingMember(db, params.userId, params.actingMemberId, { primary: true });
  if (await membersLocked(db, account)) return refuseLocked(db, { userId: params.userId, actingMemberId: acting.id, accountId: account.id, request: params.request, attempted: "remove", memberId: params.memberId });
  const members = await activeMembers(db, account.id);
  const target = members.find((m) => m.id === params.memberId && m.role === "member");
  if (!target) throw new Error("That member isn't on your account.");
  const { data, error } = await db
    .from("account_members")
    .update({ status: "removed", removed_at: new Date().toISOString() })
    .eq("id", target.id)
    .eq("status", "active")
    .select("id")
    .maybeSingle();
  if (error) throw new Error(friendly(error));
  if (!data) throw new Error("This member was just changed. Reload and try again.");
  await afterMemberRemoved(db, account.id);
  // The removed member has no login, so email is how they hear. Their records stay; the account holder's screen still
  // says the fee stays the same.
  let emailed = false;
  if (target.email) {
    const { sendEmail } = await import("@/lib/authorization.notify.server");
    emailed = await sendEmail(
      target.email,
      "You were removed from a divieight account",
      `${(acting.full_name ?? "The account holder").trim()} removed you from their divieight Buyer Account, so you are no longer a member of it. What you already signed or submitted while you were a member stays on record. If you think this is a mistake, contact divieight support.`,
      null,
      "Open divieight",
    ).catch(() => false);
  }
  await audit(db, { userId: params.userId, action: "buyer.member_removed", accountId: account.id, actingMemberId: acting.id, request: params.request, extra: { member_id: target.id, removed_member_emailed: emailed } });
}

// ---------------------------------------------------------------------------
// Identity (Step 2), per member
// ---------------------------------------------------------------------------

/** Has the new ID photo scanned, and saves what the provider answered. Only a pass lets the identity be saved. */
async function scanMemberId(db: Db, p: { userId: string; accountId: string; memberId: string; path: string; request: RequestContext }) {
  const { scanIdDocument } = await import("@/lib/identity-provider");
  const r = await scanIdDocument({ storagePath: p.path });
  const { error } = await db.from("member_id_scans").insert({ account_member_id: p.memberId, buyer_account_id: p.accountId, provider: r.provider, provider_reference: r.reference, status: r.status, reason_code: r.reason_code, checked_at: r.checkedAt });
  if (error) throw new Error("Database is missing the ID scan table: run identity-provider.sql in Supabase.");
  await audit(db, { userId: p.userId, action: "buyer.id_scanned", accountId: p.accountId, actingMemberId: p.memberId, request: p.request, extra: { member_id: p.memberId, status: r.status, reason_code: r.reason_code, provider: r.provider, provider_reference: r.reference } });
  if (r.status === "error") throw new Error("We couldn't check your ID just now. Please try again in a few minutes.");
  if (r.status !== "passed") throw new Error("We couldn't accept that ID photo. Upload a clear photo of a valid government-issued ID.");
}

export async function saveMemberIdentity(
  db: Db,
  params: { userId: string; actingMemberId: string; fullName: string; address: string; dateOfBirth: string; idDocumentNumber: string; idDocumentPath: string | null; request: RequestContext },
): Promise<{ pending: string[] }> {
  const { account, member } = await requireActingMember(db, params.userId, params.actingMemberId);
  if (member.role === "member" && !signsInSeparately(member) && (await membersLocked(db, account))) throw new Error(LOCKED_MESSAGE);
  const members = await activeMembers(db, account.id);
  const next = { full_name: params.fullName, date_of_birth: params.dateOfBirth, id_document_number: params.idDocumentNumber };
  if (members.some((m) => m.id !== member.id && samePerson(next, m))) throw new Error(SAME_PERSON_MESSAGE);

  if (params.idDocumentPath) await scanMemberId(db, { userId: params.userId, accountId: account.id, memberId: member.id, path: params.idDocumentPath, request: params.request });

  const { error } = await db
    .from("account_members")
    .update({
      full_name: params.fullName,
      address: params.address,
      date_of_birth: params.dateOfBirth,
      id_document_number: params.idDocumentNumber,
      vetting_status: "identity_submitted",
      ...(params.idDocumentPath ? { id_document_url: params.idDocumentPath } : {}),
    })
    .eq("id", member.id)
    .eq("status", "active");
  if (error) throw new Error(friendly(error));
  await audit(db, { userId: params.userId, action: "buyer.identity_submitted", accountId: account.id, actingMemberId: member.id, request: params.request, extra: { member_id: member.id, has_document: Boolean(params.idDocumentPath) } });

  const after = await activeMembers(db, account.id);
  return { pending: after.filter((m) => !identityComplete(m)).map((m) => m.full_name?.trim() || (m.role === "primary" ? "Account holder" : "Second member")) };
}

// ---------------------------------------------------------------------------
// Admin: after the lock, changes go through divieight
// ---------------------------------------------------------------------------

export async function adminChangeMember(
  db: Db,
  params: { adminId: string; memberId: string; fullName?: string; email?: string; phone?: string | null; remove?: boolean; reason: string; request: RequestContext },
) {
  const { data } = await db.from("account_members").select("*").eq("id", params.memberId).maybeSingle();
  const member = data as MemberRow | null;
  if (!member) throw new Error("Member not found");
  if (member.status !== "active") throw new Error("This member was already removed.");
  if (params.remove && member.role === "primary") throw new Error("The account holder can't be removed.");
  const patch: Record<string, unknown> = {};
  if (params.remove) Object.assign(patch, { status: "removed", removed_at: new Date().toISOString() });
  if (params.fullName !== undefined) patch["full_name"] = params.fullName;
  if (params.phone !== undefined) patch["phone"] = params.phone;
  if (params.email !== undefined) {
    const { data: account } = await db.from("buyer_accounts").select("id, email, golden_ticket_issued").eq("id", member.buyer_account_id).maybeSingle();
    const others = (await activeMembers(db, member.buyer_account_id)).filter((m) => m.id !== member.id);
    const clean = normalizeEmail(params.email);
    if (!isValidEmail(clean)) throw new Error("Enter a valid email address.");
    if ((member.role !== "primary" && clean === normalizeEmail((account as AccountRow).email)) || others.some((m) => m.email && normalizeEmail(m.email) === clean)) throw new Error(SAME_EMAIL_MESSAGE);
    patch["email"] = clean;
  }
  const { error } = await db.from("account_members").update(patch).eq("id", member.id).eq("status", "active");
  if (error) throw new Error(friendly(error));
  if (params.remove) await afterMemberRemoved(db, member.buyer_account_id);
  await db.from("audit_log").insert({
    actor_id: params.adminId,
    actor_type: "admin",
    action_type: params.remove ? "admin.member_removed" : "admin.member_updated",
    entity_type: "buyer_account",
    entity_id: member.buyer_account_id,
    metadata: { member_id: member.id, reason: params.reason, fields: Object.keys(patch), ip_address: params.request.ip, user_agent: params.request.userAgent },
  });
}

export { ELIGIBILITY_LABELS };
