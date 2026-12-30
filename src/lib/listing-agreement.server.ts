/**
 * Signing the Listing Agreement, and what may still change after it (listing-agreement-rev5.sql).
 *
 * The server builds the text, hashes it (SHA-256) and stores the text and the signature together. The database refuses to send a new listing for approval, or to
 * publish it, without a Revision 5 signature for that home. The signed copy never changes: a later change to the exit type or the kept shares is a record of its
 * own, confirmed by the Listing Agent (Section 6.4), shown next to the signed copy.
 */
import { legalNamesMatch } from "@/lib/eligibility-declaration";
import { sha256 } from "@/lib/entity-genesis-stage2.server";
import {
  buildListingAgreement,
  disclosuresProblem,
  electionText,
  LISTING_AGREEMENT_EFFECTIVE,
  LISTING_AGREEMENT_VERSION,
  propertyLine,
  validDay,
  type Disclosures,
  type ElectionChange,
  type SignedAgreement,
} from "@/lib/listing-agreement";
import type { Db } from "@/lib/listing-review.server";

export interface RequestContext {
  ip: string | null;
  userAgent: string | null;
}

const MISSING_SCHEMA = "Database is missing the Listing Agreement tables: run listing-agreement-rev5.sql in Supabase.";
export const AGREEMENT_NAME_MISMATCH = "The signature must be your full legal name, exactly as it is on your account.";
export const AGREEMENT_CHANGED = "The agreement changed since you opened this page. Reload the page and read it again before you sign.";
const TYPE = "listing_agreement";

type Property = {
  id: string; seller_id: string; address: string; city: string; state: string; zip: string; status: string; listing_status: string | null; exit_type: string | null; retained_shares: number | null;
  has_co_owners: boolean | null; co_owners: string[] | null; encumbrances: { types?: string[]; details?: string } | null; supporting_documents: Array<{ name: string }> | null;
  listing_agent_id: string | null; listing_agent_engagement_status: string | null; content_approval_status: string | null; hard_locked: boolean | null;
};
type Signature = { id: string; seller_id: string; property_id: string | null; document_version: string; document_hash: string | null; signed_name: string; created_at: string; details?: { property?: string } | null };

async function ownProperty(db: Db, userId: string, propertyId: string | null): Promise<Property> {
  let q = db.from("properties").select("*").eq("seller_id", userId);
  q = propertyId ? q.eq("id", propertyId) : q.order("created_at", { ascending: false }).limit(1);
  const { data } = await q.maybeSingle();
  if (!data) throw new Error("Property not found.");
  return data as Property;
}

const disclosuresOf = (p: Property): Disclosures => ({
  coOwners: p.has_co_owners ? (p.co_owners ?? []).map((n) => String(n).trim()).filter(Boolean) : [],
  types: p.encumbrances?.types ?? [],
  details: p.encumbrances?.details ?? "",
});

async function signatures(db: Db, propertyId: string): Promise<Signature[]> {
  const { data, error } = await db.from("signed_documents").select("*").eq("document_type", TYPE).eq("property_id", propertyId).order("created_at", { ascending: false });
  if (error) throw new Error(error.message);
  return (data ?? []) as Signature[];
}

/** The signature in force for this home: Revision 5 for the home as it is now, or for a live listing whichever version it was published with. */
function signatureFor(p: Property, all: Signature[]): Signature | null {
  return all.find((s) => s.document_version === LISTING_AGREEMENT_VERSION && s.details?.property === propertyLine(p)) ?? (p.status === "listed" ? (all[0] ?? null) : null);
}

async function electionChanges(db: Db, propertyId: string): Promise<ElectionChange[]> {
  const { data, error } = await db.from("listing_election_changes").select("*").eq("property_id", propertyId).order("requested_at", { ascending: true });
  if (error) return [];
  const rows = (data ?? []) as Array<Record<string, any>>;
  const ids = [...new Set(rows.map((r) => r.decided_agent_id).filter(Boolean))];
  const { data: agents } = ids.length ? await db.from("agents").select("id, full_name").in("id", ids) : { data: [] };
  const names = new Map(((agents ?? []) as Array<{ id: string; full_name: string }>).map((a) => [a.id, a.full_name]));
  return rows.map((r) => ({
    id: r.id,
    from: electionText(r.from_exit_type, r.from_retained_shares),
    to: electionText(r.to_exit_type, r.to_retained_shares),
    status: r.status,
    requestedAt: r.requested_at,
    decidedAt: r.decided_at ?? null,
    agentName: names.get(r.decided_agent_id) ?? null,
    reason: r.decline_reason ?? null,
  }));
}

/** The signed agreement of one home with the changes made after it. The caller has already checked who is asking. */
export async function signedAgreementOf(db: Db, p: Property | { id: string }): Promise<{ signed: SignedAgreement | null; changes: ElectionChange[] }> {
  const { data } = "seller_id" in p ? { data: p } : await db.from("properties").select("*").eq("id", p.id).maybeSingle();
  const property = data as Property;
  const row = signatureFor(property, await signatures(db, property.id));
  if (!row) return { signed: null, changes: [] };
  const { listingAgreementText } = await import("@/lib/document-access.server");
  return {
    signed: { id: row.id, version: row.document_version, signedName: row.signed_name, signedAt: row.created_at, hash: row.document_hash, text: await listingAgreementText(db, row) },
    changes: await electionChanges(db, property.id),
  };
}

const frozen = async (db: Db, p: Property) => {
  if (p.hard_locked) return true;
  const { data } = await db.from("pod_reservations").select("id").eq("property_id", p.id).limit(1);
  return ((data ?? []) as unknown[]).length > 0;
};

async function draft(db: Db, p: Property, day: string) {
  const { data: seller } = await db.from("sellers").select("full_name").eq("id", p.seller_id).maybeSingle();
  const sellerName = String(seller?.full_name ?? "").trim();
  const disclosures = disclosuresOf(p);
  const text = buildListingAgreement({ sellerName: sellerName || "(your name)", coOwners: disclosures.coOwners, day, propertyLine: propertyLine(p), exitType: p.exit_type, retainedShares: p.retained_shares });
  return { sellerName, disclosures, text, hash: sha256(text) };
}

/** Everything the review and signing screens show. */
export async function agreementState(db: Db, params: { userId: string; propertyId: string | null; day: string }) {
  const p = await ownProperty(db, params.userId, params.propertyId);
  const day = validDay(params.day);
  const { signed, changes } = await signedAgreementOf(db, p);
  return {
    property: { id: p.id, line: propertyLine(p), live: p.status === "listed", election: electionText(p.exit_type, p.retained_shares), exitType: p.exit_type, retainedShares: p.retained_shares ?? 0 },
    version: LISTING_AGREEMENT_VERSION,
    effective: LISTING_AGREEMENT_EFFECTIVE,
    day,
    ...(await draft(db, p, day)),
    documents: (p.supporting_documents ?? []).map((d) => String(d.name)),
    signed,
    changes,
    termsFrozen: await frozen(db, p),
    agentAccepted: Boolean(p.listing_agent_id) && p.listing_agent_engagement_status === "accepted",
  };
}

const clean = (d: Disclosures): Disclosures => ({
  coOwners: d.coOwners.map((n) => n.trim().slice(0, 200)).filter(Boolean).slice(0, 20),
  types: [...new Set(d.types)],
  details: d.types.length ? d.details.trim().slice(0, 4000) : "",
});

/** The co-owners and the liens, easements and covenants, corrected before signing. */
export async function saveDisclosures(db: Db, params: { userId: string; propertyId: string; disclosures: Disclosures }) {
  const p = await ownProperty(db, params.userId, params.propertyId);
  if (signatureFor(p, await signatures(db, p.id))) throw new Error("The Listing Agreement is already signed. Tell divieight if something has changed.");
  const d = clean(params.disclosures);
  const problem = disclosuresProblem(d);
  if (problem) throw new Error(problem);
  const { error } = await db.from("properties").update({ has_co_owners: d.coOwners.length > 0, co_owners: d.coOwners, encumbrances: { types: d.types, details: d.details } }).eq("id", p.id);
  if (error) throw new Error(error.message);
  return { ok: true as const };
}

export async function signListingAgreement(
  db: Db,
  params: { userId: string; propertyId: string; day: string; hash: string; typedName: string; confirmsOwner: boolean; confirmsAuthority: boolean; confirmsDisclosures: boolean; request: RequestContext },
): Promise<{ signedId: string; submitted: boolean; message: string }> {
  const p = await ownProperty(db, params.userId, params.propertyId);
  if (p.status === "listed") throw new Error("This listing is live. It keeps the agreement it was published with.");
  const before = signatureFor(p, await signatures(db, p.id));
  let id = before?.id ?? null;
  if (!id) {
    await (await import("@/lib/seller-w9.server")).assertSellerW9ForProperty(db as never, { userId: params.userId, propertyId: p.id });
    await (await import("@/lib/enrollment-fee.server")).assertSecondShareFee(db as never, p.id);
    const now = await draft(db, p, validDay(params.day));
    if (!now.sellerName) throw new Error("Complete your identity step first: the agreement needs your legal name.");
    if (!legalNamesMatch(params.typedName, now.sellerName)) throw new Error(AGREEMENT_NAME_MISMATCH);
    if (!params.confirmsOwner) throw new Error("Confirm that you own the property or are authorized to act for the owner.");
    if (now.disclosures.coOwners.length > 0 && !params.confirmsAuthority) throw new Error("Confirm that you have documented authority to act for the other owners.");
    if (p.has_co_owners && now.disclosures.coOwners.length === 0) throw new Error("Name every other owner of the property.");
    const problem = disclosuresProblem(now.disclosures);
    if (problem) throw new Error(problem);
    if (!params.confirmsDisclosures) throw new Error("Confirm that you have listed every lien, easement and covenant you know of.");
    // What is signed is the text the person had on the screen: the server's own text, hashed here, has to be the same.
    if (params.hash !== now.hash) throw new Error(AGREEMENT_CHANGED);

    const { keepListingAgreementText } = await import("@/lib/document-access.server");
    await keepListingAgreementText(db, { userId: params.userId, version: LISTING_AGREEMENT_VERSION, text: now.text });
    const details = {
      property: propertyLine(p),
      exit_type: p.exit_type ?? "full_exit",
      retained_shares: p.exit_type === "hybrid_exit" ? (p.retained_shares ?? 0) : 0,
      confirms_owner_or_authorized: true,
      confirms_authority_for_co_owners: now.disclosures.coOwners.length > 0,
      co_owners: now.disclosures.coOwners,
      encumbrances: { types: now.disclosures.types, details: now.disclosures.details },
      supporting_documents: (p.supporting_documents ?? []).map((d) => d.name),
    };
    const { data, error } = await db
      .from("signed_documents")
      .insert({
        seller_id: params.userId, property_id: p.id, document_type: TYPE, document_version: LISTING_AGREEMENT_VERSION, document_hash: now.hash,
        signed_name: params.typedName.trim(), ip_address: params.request.ip, user_agent: params.request.userAgent, details,
      })
      .select("id")
      .single();
    if (error?.code === "23505") id = signatureFor(p, await signatures(db, p.id))?.id ?? null;
    else if (error) throw new Error(/details|user_agent/.test(error.message ?? "") ? MISSING_SCHEMA : error.message);
    else {
      id = (data as { id: string }).id;
      await db.from("audit_log").insert({
        actor_id: params.userId, actor_type: "seller", action_type: "seller.listing_agreement_signed", entity_type: "property", entity_id: p.id,
        metadata: { document_id: id, document_version: LISTING_AGREEMENT_VERSION, document_hash: now.hash, signed_name: params.typedName.trim(), exit_type: details.exit_type, retained_shares: details.retained_shares, ip_address: params.request.ip, user_agent: params.request.userAgent },
      });
    }
    if (!id) throw new Error("The signature could not be saved. Please try again.");
  }

  await db.from("sellers").update({ onboarding_status: "active" }).eq("id", params.userId);
  await db.from("properties").update({ last_completed_step: "agreement" }).eq("id", p.id);

  // Then it goes to the Listing Agent. A listing that is already with them stays where it is.
  const { openVersion, submitListing } = await import("@/lib/listing-review.server");
  if (await openVersion(db, p.id)) return { signedId: id, submitted: true, message: "Signed. Your listing is already in review." };
  if (p.content_approval_status === "changes_requested") return { signedId: id, submitted: false, message: "Signed. Your listing was sent back for changes: edit it from your dashboard and send it again." };
  try {
    await submitListing(db, { userId: params.userId, propertyId: p.id });
    return { signedId: id, submitted: true, message: "Signed. Your listing is now with your Listing Agent for approval." };
  } catch (e) {
    return { signedId: id, submitted: false, message: `Signed, but the listing was not sent to your Listing Agent yet: ${e instanceof Error ? e.message : "please try again."}` };
  }
}

// ---------------------------------------------------------------------------------------------------------
// Exit type and kept shares after signing (Section 6.4)
// ---------------------------------------------------------------------------------------------------------
async function call<T>(db: Db, fn: string, args: Record<string, unknown>): Promise<T> {
  const { data, error } = await db.rpc(fn, args);
  if (error) throw new Error(error.code === "PGRST202" || error.code === "42883" ? MISSING_SCHEMA : (error.message ?? "That didn't work. Please try again."));
  return data as T;
}
const tell = (db: Db, userId: string | null | undefined, message: string) => (userId ? db.from("notifications").insert({ seller_id: userId, message, type: "listing_agent" }) : Promise.resolve());

export async function requestElectionChange(db: Db, params: { userId: string; propertyId: string; exitType: string; retainedShares: number }) {
  const p = await ownProperty(db, params.userId, params.propertyId);
  if (params.exitType === "hybrid_exit") {
    // A seller who keeps shares becomes a member of the LLC, so the same W-9 rule as for a new listing applies.
    const { sellerW9State, SELLER_W9_REQUIRED } = await import("@/lib/seller-w9.server");
    if (!(await sellerW9State(db as never, { userId: params.userId })).w9) throw new Error(SELLER_W9_REQUIRED);
  }
  const res = await call<{ id: string }>(db, "request_listing_election", { _property_id: p.id, _actor: params.userId, _exit_type: params.exitType, _retained: params.retainedShares });
  const from = electionText(p.exit_type, p.retained_shares);
  const to = electionText(params.exitType, params.retainedShares);
  await db.from("audit_log").insert({ actor_id: params.userId, actor_type: "seller", action_type: "listing.election_change_requested", entity_type: "property", entity_id: p.id, metadata: { change_id: res.id, from, to } });
  const { data: agent } = await db.from("agents").select("auth_user_id").eq("id", p.listing_agent_id).maybeSingle();
  await tell(db, agent?.auth_user_id, `The seller of ${p.address} asks to change from ${from} to ${to}. Confirm or decline it on the listing page.`);
  return { ok: true as const };
}

/** Only the Listing Agent who accepted this home confirms or declines. */
export async function decideElectionChange(db: Db, params: { userId: string; changeId: string; confirm: boolean; reason: string }) {
  const reason = params.reason.trim();
  if (!params.confirm && reason.length < 5) throw new Error("Give the seller a reason.");
  const res = await call<{ property_id: string; seller_id: string; address: string; from_exit_type: string; from_retained_shares: number; to_exit_type: string; to_retained_shares: number }>(db, "decide_listing_election", {
    _change_id: params.changeId, _actor: params.userId, _confirm: params.confirm, _reason: params.confirm ? null : reason,
  });
  const from = electionText(res.from_exit_type, res.from_retained_shares);
  const to = electionText(res.to_exit_type, res.to_retained_shares);
  await db.from("audit_log").insert({
    actor_id: params.userId, actor_type: "agent", action_type: params.confirm ? "listing.election_change_confirmed" : "listing.election_change_declined", entity_type: "property", entity_id: res.property_id,
    metadata: { change_id: params.changeId, from, to, reason: params.confirm ? null : reason },
  });
  await tell(db, res.seller_id, params.confirm ? `Your Listing Agent confirmed the change for ${res.address}: ${to}.` : `Your Listing Agent declined the change for ${res.address} to ${to}: ${reason}`);
  return { ok: true as const };
}
