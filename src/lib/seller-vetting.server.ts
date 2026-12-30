/**
 * Vetting of a seller who keeps shares: the same as every buyer's (Listing Agreement 13.1), before the listing is published.
 *
 * It runs on the buyers' own code and tables. The seller gets a vetting record there: a buyer_accounts row with intent 'seller_vetting' and one member. Its
 * auth_user_id is not a login, so nothing takes the seller for a buyer, and the database refuses it a reservation and a Golden Ticket (hybrid-seller-vetting.sql).
 */
import { randomUUID } from "node:crypto";
import { identityComplete } from "@/lib/account-members";
import { saveMemberIdentity, type RequestContext } from "@/lib/account-members.server";
import { currentResults, recomputeEligibility } from "@/lib/eligibility-engine.server";
import { sha256 } from "@/lib/entity-genesis-stage2.server";
import { bankCheckComplete } from "@/lib/liquidity";
import { latestLiveness, type LivenessRow } from "@/lib/liveness";
import { OWNER_TERMS, OWNER_TERMS_VERSION, VETTING_OPEN_MESSAGE, VETTING_REVIEW_MESSAGE, VETTING_STEPS, type OwnerTermsTopic, type VettingStepKey } from "@/lib/seller-owner-terms";

type Db = { from: (t: string) => any };

export const VETTING_INTENT = "seller_vetting";
const MISSING_SCHEMA = "Database is missing the seller vetting: run hybrid-seller-vetting.sql in Supabase.";
const FULL_EXIT = "You are selling every share, so you have no vetting to do.";

interface Seller {
  id: string;
  email: string;
  phone: string | null;
  full_name: string | null;
  address: string | null;
  date_of_birth: string | null;
  id_document_url: string | null;
  exit_type: string | null;
  vetting_account_id: string | null;
}
interface Member {
  id: string;
  full_name: string | null;
  address: string | null;
  date_of_birth: string | null;
  id_document_url: string | null;
}
interface Home {
  exit_type: string | null;
  retained_shares: number | null;
  listing_price: number | null;
  status: string | null;
}

async function sellerOf(db: Db, sellerId: string): Promise<Seller> {
  const { data } = await db.from("sellers").select("*").eq("id", sellerId).maybeSingle();
  if (!data) throw new Error("No seller account");
  return data as Seller;
}

async function homesOf(db: Db, sellerId: string): Promise<Home[]> {
  const { data } = await db.from("properties").select("id, exit_type, retained_shares, listing_price, status").eq("seller_id", sellerId);
  return (data ?? []) as Home[];
}

const keeps = (h: { exit_type: string | null }) => h.exit_type === "hybrid_exit";

async function vettingRecord(db: Db, s: Seller) {
  if (!s.vetting_account_id) return { account: null, member: null };
  const { data: account } = await db.from("buyer_accounts").select("*").eq("id", s.vetting_account_id).maybeSingle();
  const { data: members } = await db.from("account_members").select("*").eq("buyer_account_id", s.vetting_account_id).eq("status", "active").eq("role", "primary");
  return { account: account as Record<string, any> | null, member: ((members ?? []) as Member[])[0] ?? null };
}

/** The value of the shares the seller keeps, from their dearest home. It is the figure the bank check is made against, and it is never shown. */
function keptValue(homes: Home[]): number | null {
  const values = homes.filter((h) => keeps(h) && h.listing_price).map((h) => (Number(h.listing_price) / 8) * Math.max(1, h.retained_shares ?? 1));
  return values.length ? Math.max(...values) : null;
}

/** The seller's vetting record, made the first time it is needed. */
async function ensureRecord(db: Db, s: Seller) {
  const found = await vettingRecord(db, s);
  if (found.account && found.member) return { account: found.account, member: found.member };
  const { data: account, error } = await db
    .from("buyer_accounts")
    .insert({ auth_user_id: randomUUID(), email: s.email, phone: s.phone, intent: VETTING_INTENT, onboarding_status: "not_started" })
    .select("*")
    .single();
  if (error || !account) throw new Error(MISSING_SCHEMA);
  const { data: member, error: memberError } = await db.from("account_members").insert({ buyer_account_id: account.id, role: "primary", status: "active", full_name: s.full_name ?? "", email: s.email }).select("*").single();
  if (memberError || !member) throw new Error(MISSING_SCHEMA);
  const { data: linked, error: linkError } = await db.from("sellers").update({ vetting_account_id: account.id }).eq("id", s.id).is("vetting_account_id", null).select("id").maybeSingle();
  if (linkError) throw new Error(MISSING_SCHEMA);
  // Two tabs at once: the first record stays, and this empty one is never used.
  if (!linked) {
    const first = await vettingRecord(db, await sellerOf(db, s.id));
    if (!first.account || !first.member) throw new Error(MISSING_SCHEMA);
    return { account: first.account, member: first.member };
  }
  return { account: account as Record<string, any>, member: member as Member };
}

async function stepsDone(db: Db, s: Seller, account: Record<string, any> | null, member: Member | null): Promise<{ done: Record<VettingStepKey, boolean>; review: boolean }> {
  const [{ data: w9 }, { data: terms }] = await Promise.all([
    db.from("seller_w9").select("id").eq("seller_id", s.id).maybeSingle(),
    db.from("seller_owner_acknowledgments").select("topic").eq("seller_id", s.id),
  ]);
  const accepted = new Set(((terms ?? []) as Array<{ topic: string }>).map((t) => t.topic));
  const done: Record<VettingStepKey, boolean> = {
    identity: false,
    selfie: false,
    eligibility: false,
    w9: Boolean(w9),
    bank_check: false,
    hold_harmless: false,
    owner_terms: OWNER_TERMS.every((t) => accepted.has(t.topic)),
  };
  if (!account || !member) return { done, review: false };
  const same = (a: string | null, b: string | null) => (a ?? "").trim().toLowerCase() === (b ?? "").trim().toLowerCase();
  done.identity = identityComplete(member) && Boolean(member.id_document_url) && same(member.full_name, s.full_name);
  const [{ data: checks }, { data: signed }, results] = await Promise.all([
    db.from("member_liveness_checks").select("*").eq("account_member_id", member.id),
    db.from("signed_documents").select("id").eq("buyer_account_id", account.id).eq("document_type", "HOLD_HARMLESS").limit(1),
    currentResults(db, account.id),
  ]);
  const selfie = latestLiveness((checks ?? []) as LivenessRow[], member.id)?.status ?? null;
  const result = results[member.id]?.result ?? null;
  done.selfie = selfie === "passed";
  done.eligibility = result === "eligible";
  done.bank_check = bankCheckComplete(account);
  done.hold_harmless = ((signed ?? []) as unknown[]).length > 0;
  return { done, review: selfie === "failed" || selfie === "inconclusive" || result === "held" || result === "not_eligible" || account.liquidity_status === "manual_review_pending" };
}

/** Everything the seller's vetting page shows. A held seller and one who isn't eligible read the same words. */
export async function vettingState(db: Db, sellerId: string) {
  const s = await sellerOf(db, sellerId);
  const homes = await homesOf(db, sellerId);
  const required = keeps(s) || homes.some(keeps);
  const { account, member } = await vettingRecord(db, s);
  const { done, review } = await stepsDone(db, s, account, member);
  const steps = VETTING_STEPS.map((v) => ({ ...v, done: done[v.key] }));
  return {
    required,
    complete: steps.every((v) => v.done),
    steps,
    message: review ? VETTING_REVIEW_MESSAGE : null,
    identity: { fullName: s.full_name ?? "", address: s.address ?? "", dateOfBirth: s.date_of_birth ?? "", hasPhoto: Boolean(s.id_document_url) },
    member: member && done.identity ? { id: member.id, fullName: member.full_name ?? "" } : null,
    bank: account
      ? {
          id: String(account.id),
          liquidity_verified: Boolean(account.liquidity_verified),
          liquidity_status: String(account.liquidity_status ?? ""),
          liquidity_institution: (account.liquidity_institution as string | null) ?? null,
          liquidity_documents: ((account.liquidity_documents as Array<{ path: string; name: string; uploaded_at: string }> | null) ?? []),
        }
      : null,
    // The bank check is made against the value of the kept shares, so it waits for the listing price.
    priced: keptValue(homes) !== null,
  };
}

/** Step 1: the seller's own details and ID photo go through the buyers' ID check. */
export async function submitVettingIdentity(db: Db, p: { userId: string; idDocumentNumber: string; idDocumentPath: string | null; request: RequestContext }) {
  const s = await sellerOf(db, p.userId);
  if (!keeps(s) && !(await homesOf(db, p.userId)).some(keeps)) throw new Error(FULL_EXIT);
  if (!s.full_name?.trim() || !s.address?.trim() || !s.date_of_birth) throw new Error("Finish the identity step first.");
  const path = p.idDocumentPath ?? s.id_document_url;
  if (!path) throw new Error("Upload a photo of your ID.");
  if (!path.startsWith(`${p.userId}/`) || path.includes("..")) throw new Error("That file isn't one you uploaded.");
  if (!p.idDocumentNumber.trim()) throw new Error("Enter the number on your ID.");
  const { member } = await ensureRecord(db, s);
  await saveMemberIdentity(db, { userId: p.userId, actingMemberId: member.id, fullName: s.full_name.trim(), address: s.address.trim(), dateOfBirth: s.date_of_birth, idDocumentNumber: p.idDocumentNumber.trim(), idDocumentPath: path, request: p.request });
  if (path !== s.id_document_url) await db.from("sellers").update({ id_document_url: path }).eq("id", s.id);
  await carryDeclaration(db, p.userId);
  return { ok: true as const };
}

/**
 * The seller's declaration (seller_eligibility_declarations) goes to their vetting record as it was signed, so the buyers' engine works out the result and nobody is
 * asked the same six questions twice. Does nothing before the ID step, and nothing when the record already has this declaration.
 */
export async function carryDeclaration(db: Db, sellerId: string): Promise<void> {
  const s = await sellerOf(db, sellerId);
  const { account, member } = await vettingRecord(db, s);
  if (!account || !member?.id_document_url) return;
  const { data: mine } = await db.from("seller_eligibility_declarations").select("*").eq("seller_id", sellerId);
  const d = ((mine ?? []) as Array<Record<string, any>>).find((r) => r.status === "complete" || r.status === "incomplete");
  if (!d) return;
  const { data: rows } = await db.from("eligibility_declarations").select("id, status, declaration_hash, declared_at").eq("account_member_id", member.id);
  const now = ((rows ?? []) as Array<Record<string, any>>).find((r) => r.status === "complete" || r.status === "incomplete") ?? null;
  if (now && now.declaration_hash === d.declaration_hash && new Date(now.declared_at).getTime() === new Date(d.declared_at).getTime()) return;
  const { error } = await db.from("eligibility_declarations").insert({
    account_member_id: member.id,
    buyer_account_id: account.id,
    standard_version: d.standard_version,
    answers: d.answers,
    rendered_text_snapshot: d.rendered_text_snapshot,
    declaration_hash: d.declaration_hash,
    declared_at: d.declared_at,
    signed_name: d.signed_name,
    attested_personally: d.attested_personally,
    ip: d.ip,
    user_agent: d.user_agent,
    supersedes_id: now?.id ?? null,
    status: d.status,
  });
  if (error) throw new Error(error.message);
  if (now) await db.from("eligibility_declarations").update({ status: "superseded" }).eq("id", now.id).in("status", ["incomplete", "complete"]);
  await recomputeEligibility(db, { memberId: member.id, actorId: sellerId, trigger: now ? "declaration_corrected" : "declaration_made" });
}

/** Before a bank link: the figure the check is made against comes from the listing. */
export async function setBankFigure(db: Db, userId: string): Promise<string> {
  const { account } = await vettingRecord(db, await sellerOf(db, userId));
  if (!account) throw new Error("Finish your ID first.");
  const figure = keptValue(await homesOf(db, userId));
  if (figure === null) throw new Error("Add your listing with its price first. The bank check uses it.");
  await db.from("buyer_accounts").update({ target_budget: figure }).eq("id", account.id);
  return String(account.id);
}

export async function acceptOwnerTerms(db: Db, p: { userId: string; topics: string[]; request: RequestContext }) {
  const s = await sellerOf(db, p.userId);
  if (!keeps(s) && !(await homesOf(db, p.userId)).some(keeps)) throw new Error(FULL_EXIT);
  if (!OWNER_TERMS.every((t) => p.topics.includes(t.topic))) throw new Error("Read and accept all four points.");
  const { data, error } = await db.from("seller_owner_acknowledgments").select("topic").eq("seller_id", s.id);
  if (error) throw new Error(MISSING_SCHEMA);
  const before = new Set(((data ?? []) as Array<{ topic: OwnerTermsTopic }>).map((r) => r.topic));
  const open = OWNER_TERMS.filter((t) => !before.has(t.topic));
  if (open.length === 0) return { ok: true as const };
  const rows = open.map((t) => ({ seller_id: s.id, topic: t.topic, text_version: OWNER_TERMS_VERSION, text_hash: sha256(t.text), text_shown: t.text, accepted_at: new Date().toISOString(), ip: p.request.ip, user_agent: p.request.userAgent }));
  const { error: saveError } = await db.from("seller_owner_acknowledgments").insert(rows);
  if (saveError && saveError.code !== "23505") throw new Error(MISSING_SCHEMA);
  await db.from("audit_log").insert({
    actor_id: s.id,
    actor_type: "seller",
    action_type: "seller.owner_terms_accepted",
    entity_type: "seller",
    entity_id: s.id,
    metadata: { text_version: OWNER_TERMS_VERSION, topics: rows.map((r) => ({ topic: r.topic, text_hash: r.text_hash })), ip_address: p.request.ip, user_agent: p.request.userAgent },
  });
  return { ok: true as const };
}

/** Whether the seller's vetting stops this home from being published. A home whose seller sells every share is never stopped. */
export async function sellerListingGate(db: Db, sellerId: string, home: { exit_type?: string | null }): Promise<{ blocked: boolean; review: boolean; message: string | null; open: string[] }> {
  if (home.exit_type !== "hybrid_exit") return { blocked: false, review: false, message: null, open: [] };
  const v = await vettingState(db, sellerId);
  if (v.complete) return { blocked: false, review: false, message: null, open: [] };
  return { blocked: true, review: Boolean(v.message), message: v.message ?? VETTING_OPEN_MESSAGE, open: v.steps.filter((s) => !s.done).map((s) => s.label) };
}
