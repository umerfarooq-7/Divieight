import { createHash, randomBytes } from "node:crypto";
import { ACCOUNT_PAGE_COLUMNS, type AccountForPage } from "@/lib/account-page";
import { LOCKED_MESSAGE, normalizeEmail, signsInSeparately } from "@/lib/account-members";
import { accountFor, activeMembers, checkEmail, membersLocked, refuseLocked } from "@/lib/account-members.server";
import { checkInviteInput, CO_BUYER_MESSAGES, inviteLink } from "@/lib/co-buyer-members";

/**
 * Co-buyers as limited sub-accounts (server side). The main buyer invites; the co-buyer signs up with their own login and becomes an Account Member of
 * that buyer's account. co-buyer-members.sql holds the same limits in the database.
 */

type Db = { from: (t: string) => any };

interface MemberRow {
  id: string;
  buyer_account_id: string;
  role: "primary" | "member";
  status: "active" | "removed";
  full_name: string | null;
  email: string | null;
  auth_user_id: string | null;
  invite_token_hash: string | null;
  invited_at: string | null;
  joined_at: string | null;
  shared_login_until_joined?: boolean | null;
}

const hashToken = (t: string) => createHash("sha256").update(t).digest("hex");
const newToken = () => randomBytes(32).toString("base64url");
const RESEND_AFTER_MS = 60_000;
const COLS = "*";

async function audit(db: Db, userId: string, accountId: string, action: string, metadata: Record<string, unknown>) {
  await db.from("audit_log").insert({ actor_id: userId, actor_type: "buyer", action_type: action, entity_type: "buyer_account", entity_id: accountId, metadata });
}

/** The bell, and the email when a mail transport is set up. Never throws: a failed notice must not undo the change. */
async function tell(db: Db, authUserId: string | null, email: string | null, subject: string, message: string, link: string | null, label: string): Promise<boolean> {
  if (authUserId) {
    try {
      await db.from("notifications").insert({ seller_id: authUserId, message, type: "co_buyer" });
    } catch {
      /* the email below may still reach them */
    }
  }
  if (!email) return false;
  try {
    const { sendEmail } = await import("@/lib/authorization.notify.server");
    return await sendEmail(email, subject, message, link, label);
  } catch {
    return false;
  }
}

async function accountHolder(db: Db, accountId: string): Promise<{ authUserId: string; email: string; name: string }> {
  const { data: acct } = await db.from("buyer_accounts").select("auth_user_id, email").eq("id", accountId).maybeSingle();
  const { data: primary } = await db.from("account_members").select("full_name").eq("buyer_account_id", accountId).eq("role", "primary").eq("status", "active").maybeSingle();
  const a = acct as { auth_user_id: string; email: string } | null;
  return { authUserId: a?.auth_user_id ?? "", email: a?.email ?? "", name: ((primary as { full_name?: string } | null)?.full_name ?? "").trim() || (a?.email.split("@")[0] ?? "A buyer") };
}

/** The account's co-buyer, whether invited or signed up. */
export async function coBuyerOf(db: Db, accountId: string): Promise<MemberRow | null> {
  const { data } = await db.from("account_members").select(COLS).eq("buyer_account_id", accountId).eq("role", "member").eq("status", "active");
  return (((data ?? []) as MemberRow[]).find((m) => m.auth_user_id || m.invite_token_hash) ?? null) as MemberRow | null;
}

/** Whoever is on the account besides the account holder, with or without a login. */
async function secondPerson(db: Db, accountId: string): Promise<MemberRow | null> {
  const { data } = await db.from("account_members").select(COLS).eq("buyer_account_id", accountId).eq("role", "member").eq("status", "active");
  return ((data ?? []) as MemberRow[])[0] ?? null;
}

/**
 * An older account where two people share one login: the second person is invited to create their own. Everything they completed stays on their member row, and
 * the shared login keeps working for them until they join. Allowed after the Golden Ticket too, because nobody is added or changed.
 */
export async function inviteExistingMember(db: Db, params: { userId: string }): Promise<{ emailed: boolean }> {
  const account = await accountFor(db, params.userId);
  if (account.viaMemberId) throw new Error(CO_BUYER_MESSAGES.onlyHolder);
  const member = await secondPerson(db, account.id);
  if (!member || member.auth_user_id || member.invite_token_hash || !member.email) throw new Error(CO_BUYER_MESSAGES.notFound);
  const email = normalizeEmail(member.email);
  const { data: existing } = await db.from("buyer_accounts").select("id").eq("email", email).maybeSingle();
  if (existing) throw new Error(CO_BUYER_MESSAGES.hasAccount);
  const token = newToken();
  const { error } = await db.from("account_members").update({ invite_token_hash: hashToken(token), invited_at: new Date().toISOString(), shared_login_until_joined: true }).eq("id", member.id);
  if (error) throw new Error("The invitation couldn't be saved. Run one-account-one-fee.sql in Supabase, then try again.");
  const holder = await accountHolder(db, account.id);
  const emailed = await sendInvite(db, { to: email, toName: member.full_name ?? "", holderName: holder.name, token });
  await audit(db, params.userId, account.id, "buyer.co_buyer_invited", { member_id: member.id, invitee_email: email, emailed, existing_member: true });
  return { emailed };
}

async function sendInvite(db: Db, p: { to: string; toName: string; holderName: string; token: string }): Promise<boolean> {
  const subject = `${p.holderName} invited you to buy together on divieight`;
  const body = `${p.holderName} invited you to join their Buyer Account on divieight, so you can buy together. It is one account for both of you: one enrollment fee covers it and you are not charged. Create your own login with this email address. Each of you is verified separately, and both of you sign.`;
  const { sendEmail } = await import("@/lib/authorization.notify.server");
  try {
    return await sendEmail(p.to, subject, body, inviteLink(p.token), "Create your login");
  } catch {
    return false;
  }
}

/** The account holder invites a co-buyer by name and email. */
export async function inviteCoBuyer(db: Db, params: { userId: string; name: string; email: string; request?: { ip: string | null; userAgent: string | null } }): Promise<{ memberId: string; emailed: boolean }> {
  const { name, email } = checkInviteInput(params);
  const account = await accountFor(db, params.userId);
  if (account.viaMemberId) throw new Error(CO_BUYER_MESSAGES.onlyHolder);
  if (email === normalizeEmail(account.email)) throw new Error(CO_BUYER_MESSAGES.self);
  const members = await activeMembers(db, account.id);
  if (await membersLocked(db, account)) {
    // A refused change is recorded: who tried, and that it was blocked.
    await refuseLocked(db, { userId: params.userId, actingMemberId: members.find((m) => m.role === "primary")?.id ?? "", accountId: account.id, request: params.request ?? { ip: null, userAgent: null }, attempted: "add" });
  }
  if (members.some((m) => m.role === "member")) throw new Error(CO_BUYER_MESSAGES.haveOne);
  // Not an address already on this account, nor someone who is in the same pod through another account.
  await checkEmail(db, account, members, email, null);
  // They sign in with a login of their own, so the address can't already be a buyer's.
  const { data: existing } = await db.from("buyer_accounts").select("id").eq("email", email).maybeSingle();
  if (existing) throw new Error(CO_BUYER_MESSAGES.hasAccount);

  const token = newToken();
  const now = new Date().toISOString();
  const { data, error } = await db
    .from("account_members")
    .insert({ buyer_account_id: account.id, role: "member", status: "active", full_name: name, email, invite_token_hash: hashToken(token), invited_at: now, added_at: now })
    .select("id")
    .maybeSingle();
  if (error || !data) {
    if (/at most two/i.test(error?.message ?? "")) throw new Error(CO_BUYER_MESSAGES.haveOne);
    throw new Error("The invitation couldn't be saved. Run co-buyer-members.sql in Supabase, then try again.");
  }
  const holder = await accountHolder(db, account.id);
  const emailed = await sendInvite(db, { to: email, toName: name, holderName: holder.name, token });
  await audit(db, params.userId, account.id, "buyer.co_buyer_invited", { member_id: data.id, invitee_email: email, emailed });
  return { memberId: data.id as string, emailed };
}

/** A fresh invitation link (the old one stops working). */
export async function resendCoBuyerInvite(db: Db, params: { userId: string }): Promise<{ emailed: boolean }> {
  const account = await accountFor(db, params.userId);
  if (account.viaMemberId) throw new Error(CO_BUYER_MESSAGES.onlyHolder);
  const member = await coBuyerOf(db, account.id);
  if (!member || member.auth_user_id || !member.email) throw new Error(CO_BUYER_MESSAGES.notFound);
  if (member.invited_at && Date.now() - new Date(member.invited_at).getTime() < RESEND_AFTER_MS) throw new Error(CO_BUYER_MESSAGES.tooSoon);
  const token = newToken();
  await db.from("account_members").update({ invite_token_hash: hashToken(token), invited_at: new Date().toISOString() }).eq("id", member.id);
  const holder = await accountHolder(db, account.id);
  const emailed = await sendInvite(db, { to: member.email, toName: member.full_name ?? "", holderName: holder.name, token });
  await audit(db, params.userId, account.id, "buyer.co_buyer_invite_resent", { member_id: member.id, emailed });
  return { emailed };
}

/** What an invitation link shows before anyone has signed up: who is asking, and the address it was sent to. */
export async function previewCoBuyerInvite(db: Db, params: { token: string }): Promise<{ holderName: string; name: string; email: string } | null> {
  if (!params.token || params.token.length < 20) return null;
  const { data } = await db.from("account_members").select(COLS).eq("invite_token_hash", hashToken(params.token)).eq("status", "active").maybeSingle();
  const m = data as MemberRow | null;
  if (!m || m.auth_user_id || !m.email) return null;
  return { holderName: (await accountHolder(db, m.buyer_account_id)).name, name: m.full_name ?? "", email: m.email };
}

/**
 * The invited person has signed up (or signed in): the invitation becomes their login. Their signed-in address must be the one it was sent to,
 * and they must not already be a buyer of their own.
 */
export async function claimCoBuyerInvite(db: Db, params: { userId: string; email: string; token: string }): Promise<{ holderName: string }> {
  const { data } = await db.from("account_members").select(COLS).eq("invite_token_hash", hashToken(params.token)).eq("status", "active").maybeSingle();
  const m = data as MemberRow | null;
  if (!m || m.auth_user_id) throw new Error(CO_BUYER_MESSAGES.notFound);
  if (!m.email || normalizeEmail(m.email) !== normalizeEmail(params.email)) throw new Error(CO_BUYER_MESSAGES.wrongEmail);
  const { data: own } = await db.from("buyer_accounts").select("id").eq("auth_user_id", params.userId).maybeSingle();
  if (own) throw new Error(CO_BUYER_MESSAGES.hasAccount);

  const { data: updated, error } = await db
    .from("account_members")
    .update({ auth_user_id: params.userId, joined_at: new Date().toISOString(), invite_token_hash: null, ...(m.shared_login_until_joined ? { shared_login_until_joined: false } : {}) })
    .eq("id", m.id)
    .is("auth_user_id", null)
    .select("id")
    .maybeSingle();
  if (error || !updated) throw new Error(CO_BUYER_MESSAGES.notFound);
  const holder = await accountHolder(db, m.buyer_account_id);
  await audit(db, params.userId, m.buyer_account_id, "buyer.co_buyer_joined", { member_id: m.id });
  await tell(db, holder.authUserId, holder.email, `${m.full_name ?? "Your co-buyer"} joined`, `${m.full_name ?? "Your co-buyer"} created their login. They now complete their own steps. Your Golden Ticket is issued once both of you have finished.`, "/buyer/dashboard", "Open your dashboard");
  return { holderName: holder.name };
}

/**
 * The account holder takes the second person off the account, until the Golden Ticket. One exception, for accounts from before both people counted: someone who
 * was invited and never joined can still be taken off after the ticket, because they hold and signed nothing.
 */
export async function removeCoBuyer(db: Db, params: { userId: string }): Promise<void> {
  const account = await accountFor(db, params.userId);
  if (account.viaMemberId) throw new Error(CO_BUYER_MESSAGES.onlyHolder);
  const member = await coBuyerOf(db, account.id);
  if (!member) throw new Error(CO_BUYER_MESSAGES.notFound);
  if ((member.auth_user_id || !signsInSeparately(member)) && (await membersLocked(db, account))) throw new Error(LOCKED_MESSAGE);
  await db.from("account_members").update({ status: "removed", removed_at: new Date().toISOString(), invite_token_hash: null }).eq("id", member.id);
  await audit(db, params.userId, account.id, "buyer.co_buyer_removed", { member_id: member.id });
  if (member.auth_user_id) await tell(db, member.auth_user_id, member.email, "You were removed as a co-buyer", "You were removed as a co-buyer. You no longer have access to that account.", null, "OK");
}

/** The shares this account holds: they belong to everyone on it. */
async function sharesOfAccount(db: Db, accountId: string): Promise<Array<{ reservationId: string; propertyId: string; address: string }>> {
  const { data } = await db.from("pod_reservations").select("id, property_id").eq("buyer_account_id", accountId).eq("status", "reserved");
  const out: Array<{ reservationId: string; propertyId: string; address: string }> = [];
  for (const r of (data ?? []) as Array<{ id: string; property_id: string }>) {
    const { data: p } = await db.from("properties").select("address, city, state").eq("id", r.property_id).maybeSingle();
    const prop = p as { address?: string; city?: string; state?: string } | null;
    out.push({ reservationId: r.id, propertyId: r.property_id, address: [prop?.address, prop?.city, prop?.state].filter(Boolean).join(", ") });
  }
  return out;
}

/** The signed-in co-buyer's own portal (null when this login is not a co-buyer). */
export async function coBuyerSelf(db: Db, params: { userId: string }): Promise<import("@/lib/co-buyer-members").CoBuyerSelf | null> {
  const { data } = await db.from("account_members").select("*").eq("auth_user_id", params.userId).eq("status", "active").maybeSingle();
  const m = data as MemberRow | null;
  if (!m) return null;
  const { loadMemberSteps } = await import("@/lib/account-rollup");
  const steps = (await loadMemberSteps(db, m.buyer_account_id)).find((s) => s.memberId === m.id);
  const holder = await accountHolder(db, m.buyer_account_id);
  const shares = await sharesOfAccount(db, m.buyer_account_id);
  return {
    memberId: m.id,
    name: m.full_name ?? "",
    email: m.email,
    holderName: holder.name,
    identityDone: Boolean(steps?.idScan),
    w9Done: Boolean(steps?.w9),
    shares,
  };
}

/** The few account fields the shared onboarding screens need for a co-buyer's login (never the rest of the holder's account). */
export async function accountRowForLogin(db: Db, params: { userId: string }): Promise<AccountForPage | null> {
  const account = await accountFor(db, params.userId);
  const { data } = await db.from("buyer_accounts").select(ACCOUNT_PAGE_COLUMNS).eq("id", account.id).maybeSingle();
  if (!data) return null;
  return { ...(data as Omit<AccountForPage, "coBuyer">), coBuyer: Boolean(account.viaMemberId) };
}

/** The co-buyer's own Independent Professional Advice acknowledgment (Block 5), recorded on the server for them alone. */
export async function acceptAdviceNotice(db: Db, params: { userId: string; actingMemberId: string; documentHash: string; documentVersion: string; ip: string | null }): Promise<void> {
  const { requireActingMember } = await import("@/lib/account-members.server");
  const { account, member } = await requireActingMember(db, params.userId, params.actingMemberId);
  const { data: existing } = await db.from("signed_documents").select("id").eq("buyer_account_id", account.id).eq("account_member_id", member.id).eq("document_type", "block_5_independent_advice").limit(1);
  if (((existing ?? []) as unknown[]).length > 0) return;
  const { error } = await db.from("signed_documents").insert({
    buyer_account_id: account.id,
    account_member_id: member.id,
    document_type: "block_5_independent_advice",
    document_version: params.documentVersion,
    signed_name: (member.full_name ?? "Account Member").trim(),
    document_hash: params.documentHash,
    ip_address: params.ip,
  });
  if (error) throw new Error(error.message);
  await audit(db, params.userId, account.id, "buyer.pra_signed", { block: "block_5_independent_advice", document_hash: params.documentHash, account_member_id: member.id, ip_address: params.ip });
}

/** Whether this member has acknowledged the Independent Professional Advice notice (the member's own record). */
export async function adviceNoticeState(db: Db, params: { userId: string; actingMemberId: string }): Promise<{ accepted: boolean }> {
  const { requireActingMember } = await import("@/lib/account-members.server");
  const { account, member } = await requireActingMember(db, params.userId, params.actingMemberId);
  const { data } = await db.from("signed_documents").select("account_member_id").eq("buyer_account_id", account.id).eq("document_type", "block_5_independent_advice");
  // Acknowledgments from before members were named on them belong to the account holder.
  return { accepted: ((data ?? []) as Array<{ account_member_id: string | null }>).some((d) => d.account_member_id === member.id || (!d.account_member_id && member.role === "primary")) };
}

export interface CoBuyerAction {
  kind: "due_diligence" | "authorization" | "operating_agreement";
  propertyId: string;
  propertyLabel: string;
  title: string;
  detail: string | null;
  requestId: string | null;
}

/** What is waiting on this co-buyer personally, per share: documents to acknowledge, authorizations to answer, the Operating Agreement to sign. */
export async function coBuyerActions(db: Db, params: { userId: string }): Promise<CoBuyerAction[]> {
  const { data: m } = await db.from("account_members").select("*").eq("auth_user_id", params.userId).eq("status", "active").maybeSingle();
  const me = m as MemberRow | null;
  if (!me) return [];
  const shares = await sharesOfAccount(db, me.buyer_account_id);
  const propertyIds = [...new Set(shares.map((s) => s.propertyId))];
  if (propertyIds.length === 0) return [];
  const { acknowledgmentGate } = await import("@/lib/ack-gate.server");
  const { authorizationsAwaitingBuyer } = await import("@/lib/authorization.functions");
  const { AUTHORIZATION_ACTION_LABELS } = await import("@/lib/authorization");
  const accountId = me.buyer_account_id;
  const awaiting = await authorizationsAwaitingBuyer(db as never, accountId).catch(() => []);
  const out: CoBuyerAction[] = [];
  for (const pid of propertyIds) {
    const { data: p } = await db.from("properties").select("address, city").eq("id", pid).maybeSingle();
    const prop = p as { address?: string; city?: string } | null;
    const label = [prop?.address, prop?.city].filter(Boolean).join(", ") || "Your home";

    // Documents this person still has to acknowledge.
    const gate = await acknowledgmentGate(db, pid, accountId);
    const docs = new Set(gate.missing.filter((x) => x.who === "member" && (x as { memberId?: string }).memberId === me.id).map((x) => x.documentId));
    if (docs.size > 0) {
      out.push({ kind: "due_diligence", propertyId: pid, propertyLabel: label, title: `Review and acknowledge ${docs.size} due-diligence document${docs.size === 1 ? "" : "s"}`, detail: "Required before authorization requests can go ahead.", requestId: null });
    } else {
      // Authorizations this person hasn't answered yet.
      for (const a of (awaiting as Array<{ id: string; property_id: string; action_type: string; stage: string }>).filter((x) => x.property_id === pid)) {
        const table = a.stage === "commission_members" ? "authorization_commission_responses" : "authorization_responses";
        let answered = false;
        if (table === "authorization_responses") {
          const { data: r } = await db.from(table).select("id").eq("request_id", a.id).eq("account_member_id", me.id).limit(1);
          answered = ((r ?? []) as unknown[]).length > 0;
        } else {
          const { data: item } = await db.from("authorization_commission_items").select("id").eq("request_id", a.id).maybeSingle();
          if (item) {
            const { data: r } = await db.from(table).select("id").eq("item_id", (item as { id: string }).id).eq("account_member_id", me.id).limit(1);
            answered = ((r ?? []) as unknown[]).length > 0;
          }
        }
        if (!answered) out.push({ kind: "authorization", propertyId: pid, propertyLabel: label, title: a.stage === "commission_members" ? "Authorize the commission provision" : `Authorize: ${(AUTHORIZATION_ACTION_LABELS as Record<string, string>)[a.action_type] ?? a.action_type}`, detail: null, requestId: a.id });
      }
    }

    // The final Operating Agreement, once it is open for signature.
    const { data: g } = await db.from("entity_genesis").select("id, final_oa_status, final_oa_hash").eq("property_id", pid).maybeSingle();
    const gg = g as { id: string; final_oa_status: string | null; final_oa_hash: string | null } | null;
    if (gg?.final_oa_status === "awaiting_signatures" && gg.final_oa_hash) {
      const { data: sigs } = await db.from("operating_agreement_signatures").select("id").eq("entity_genesis_id", gg.id).eq("document_hash", gg.final_oa_hash).eq("account_member_id", me.id).limit(1);
      if (((sigs ?? []) as unknown[]).length === 0) out.push({ kind: "operating_agreement", propertyId: pid, propertyLabel: label, title: "Sign the final Operating Agreement", detail: null, requestId: null });
    }
  }
  return out;
}
