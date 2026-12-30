/**
 * A listing is published only after two approvals of exactly what will be shown: its Listing Agent's, then divieight's.
 *
 *   seller sends it -> the Listing Agent decides every item -> the phrase scan runs -> divieight approves -> tryPublish()
 *
 * The scan never publishes and never blocks: it tells the reviewer what to look at. A change to a live listing takes the same path, and the public page
 * keeps the approved version meanwhile. The content, the approvals and the rules live in listing-two-approvals.sql: the database refuses anything else.
 */
import { adminRecipients, deliver } from "@/lib/authorization.notify.server";
import { scanForTriggerPhrases, type TriggerPhraseHit } from "@/lib/compliance-phrases";
import { SIGN_FIRST } from "@/lib/listing-agreement";
import type { ListingChangeInput, ListingFacts, ListingMediaItem, ListingReviewRow } from "@/lib/listing-approval";

export type Db = { from: (t: string) => any; auth?: { admin?: { getUserById?: (id: string) => PromiseLike<{ data?: { user?: { email?: string | null } | null } | null }> } }; rpc: (fn: string, args: Record<string, unknown>) => PromiseLike<{ data: any; error: { code?: string; message?: string } | null }> };

const MISSING_SCHEMA = "Database is missing the two listing approvals: run listing-two-approvals.sql in Supabase.";
export const OPEN_VERSION = ["agent_review", "admin_review", "approved"];

async function call<T>(db: Db, fn: string, args: Record<string, unknown>): Promise<T> {
  const { data, error } = await db.rpc(fn, args);
  if (error) throw new Error(error.code === "PGRST202" || error.code === "42883" ? MISSING_SCHEMA : (error.message?.replace(/^[A-Z_]+: /, "") ?? "That didn't work. Please try again."));
  return data as T;
}

type Actor = "seller" | "agent" | "broker" | "admin";
export async function auditListing(db: Db, actorId: string, actorType: Actor, actionType: string, propertyId: string, metadata: Record<string, unknown> = {}) {
  await db.from("audit_log").insert({ actor_id: actorId, actor_type: actorType, action_type: actionType, entity_type: "property", entity_id: propertyId, metadata });
}
const tell = (db: Db, userId: string | null | undefined, message: string, type: string) =>
  userId ? db.from("notifications").insert({ seller_id: userId, message, type }) : Promise.resolve();

async function parties(db: Db, propertyId: string) {
  const { data: p } = await db.from("properties").select("id, address, seller_id, listing_agent_id, status, exit_type").eq("id", propertyId).maybeSingle();
  if (!p) throw new Error("Property not found.");
  const { data: agent } = p.listing_agent_id ? await db.from("agents").select("id, full_name, auth_user_id").eq("id", p.listing_agent_id).maybeSingle() : { data: null };
  return { property: p as { id: string; address: string; seller_id: string; listing_agent_id: string | null; status: string; exit_type: string | null }, agent: agent as { id: string; full_name: string; auth_user_id: string | null } | null };
}

/** The version waiting for a decision, if there is one. */
export async function openVersion(db: Db, propertyId: string) {
  const { data, error } = await db.from("listing_versions").select("*").eq("property_id", propertyId).in("status", OPEN_VERSION).maybeSingle();
  if (error) throw new Error(MISSING_SCHEMA);
  return data as any | null;
}

/** The seller sends a listing, or a change to a live one, to their Listing Agent. */
export async function submitListing(db: Db, params: { userId: string; propertyId: string; change?: ListingChangeInput | null }) {
  const { property, agent } = await parties(db, params.propertyId).catch(() => ({ property: null, agent: null }));
  if (!property || property.seller_id !== params.userId) throw new Error("Property not found.");
  // A seller who keeps shares becomes a member of the LLC: their W-9 must be on file before the home goes for approval.
  await (await import("@/lib/seller-w9.server")).assertSellerW9ForProperty(db as never, { userId: params.userId, propertyId: property.id });
  await (await import("@/lib/enrollment-fee.server")).assertKeptShareFees(db as never, property.id);
  if (property.status === "listed" && !params.change) throw new Error("This listing is live. Use Edit listing to send a change for approval.");

  const res = await call<{ version_id: string; kind: "new" | "change"; item_count: number }>(db, "submit_listing_version", {
    _property_id: property.id,
    _actor: params.userId,
    _facts: property.status === "listed" ? params.change!.facts : null,
    _media: property.status === "listed" ? params.change!.media : null,
  });
  await auditListing(db, params.userId, "seller", res.kind === "change" ? "listing.change_submitted_for_approval" : "listing.content_submitted_for_approval", property.id, { version_id: res.version_id, item_count: res.item_count });
  await tell(
    db,
    agent?.auth_user_id,
    res.kind === "change"
      ? `The seller sent a change to the live listing ${property.address}. ${res.item_count} item(s) need your approval.`
      : `${res.item_count} listing item(s) need your approval for ${property.address}.`,
    "listing_approval",
  );
  return { ok: true as const, kind: res.kind, itemCount: res.item_count };
}

/** Run the phrase scan on a version and put it in divieight's queue. It never publishes. */
export async function scanVersion(db: Db, versionId: string): Promise<string[]> {
  const { data: v } = await db.from("listing_versions").select("id, facts, media, status, scanned_at, flagged_phrases").eq("id", versionId).maybeSingle();
  if (!v) return [];
  if (v.scanned_at || v.status !== "admin_review") return (v.flagged_phrases ?? []) as string[];
  const facts = v.facts as ListingFacts;
  const hits: TriggerPhraseHit[] = [
    ...scanForTriggerPhrases(facts.description ?? "", "Listing description"),
    ...scanForTriggerPhrases(facts.property_type ?? "", "Property type"),
    ...(Array.isArray(facts.amenities) ? facts.amenities.flatMap((a) => scanForTriggerPhrases(String(a), "Amenities")) : []),
    ...(v.media as ListingMediaItem[]).flatMap((m, i) => [...scanForTriggerPhrases(m.caption ?? "", `Photo caption ${i + 1}`), ...scanForTriggerPhrases(m.narrative ?? "", "Virtual tour narrative")]),
  ];
  const phrases = Array.from(new Set(hits.map((h) => h.phrase)));
  const { error } = await db.from("listing_versions").update({ scanned_at: new Date().toISOString(), flagged_phrases: phrases, flagged_excerpts: hits }).eq("id", versionId).eq("status", "admin_review");
  if (error) throw new Error(error.message);
  return phrases;
}

export interface ItemDecision {
  itemId: string;
  disposition: "approved" | "approved_with_modification" | "rejected";
  revisedText?: string;
  reason?: string;
  comment?: string;
  unavailabilityNote?: string;
}

/** The Listing Agent, or their Broker of Record when they are unavailable, decides one item. */
export async function decideItem(db: Db, params: ItemDecision & { userId: string; agentId: string | null; brokerId: string | null }) {
  const { data: item } = await db.from("listing_content_items").select("*").eq("id", params.itemId).maybeSingle();
  if (!item) throw new Error("Content item not found.");
  const res = await call<{ status: string; version_id: string; property_id: string; kind: string; left: number }>(db, "decide_listing_item", {
    _item_id: params.itemId,
    _disposition: params.disposition,
    _revised: params.revisedText ?? null,
    _reason: params.reason ?? null,
    _comment: params.comment ?? null,
    _note: params.unavailabilityNote ?? null,
    _actor: params.userId,
    _agent_id: params.agentId,
    _broker_id: params.brokerId,
  });
  const actor: Actor = params.agentId ? "agent" : "broker";
  await auditListing(
    db,
    params.userId,
    actor,
    params.disposition === "rejected" ? "listing.content_rejected" : params.disposition === "approved_with_modification" ? "listing.content_approved_with_modification" : "listing.content_approved",
    res.property_id,
    {
      version_id: res.version_id,
      content_item_id: item.id,
      item_type: item.item_type,
      original_content: item.original_content,
      revision_text: params.revisedText?.trim() || null,
      reject_reason: params.reason?.trim() || null,
      agent_id: params.agentId,
      broker_id: params.agentId ? null : params.brokerId,
    },
  );
  const { property, agent } = await parties(db, res.property_id);
  if (res.status === "changes_requested") {
    await tell(db, property.seller_id, `Your Listing Agent asked for changes on ${property.address}: ${params.reason!.trim()}`, "listing_approval");
    return { ok: true, sentToReview: false };
  }
  if (res.status !== "admin_review") return { ok: true, sentToReview: false };

  await auditListing(db, params.userId, actor, "listing.agent_approved", res.property_id, { version_id: res.version_id, kind: res.kind });
  const flagged = await scanVersion(db, res.version_id);
  await auditListing(db, params.userId, actor, "listing.phrase_scan_done", res.property_id, { version_id: res.version_id, flagged_phrases: flagged });
  const what = res.kind === "change" ? `A change to ${property.address}` : property.address;
  await tell(db, property.seller_id, `${agent?.full_name ?? "Your Listing Agent"} approved ${what === property.address ? property.address : `your change to ${property.address}`}. It is now waiting for divieight's review.`, "listing_approval");
  for (const admin of await adminRecipients(db as never)) {
    await deliver(db as never, admin, {
      subject: "A listing is waiting for your review",
      message: `${what} was approved by its Listing Agent and is waiting for divieight's review.${flagged.length ? ` Phrases to check: ${flagged.join(", ")}.` : ""}`,
      link: "/admin/listing-compliance",
      type: "listing_review",
      propertyId: property.id,
    });
  }
  return { ok: true, sentToReview: true };
}

/**
 * The ONLY path that makes a listing, or a change to one, publicly visible. The database checks both approvals again and copies the approved version onto the
 * public page in one step.
 */
export async function tryPublish(db: Db, versionId: string, actorId: string): Promise<{ published: boolean; message: string | null }> {
  const { data: v } = await db.from("listing_versions").select("id, property_id, kind, status, agent_approved_at, admin_approved_at").eq("id", versionId).maybeSingle();
  if (!v || v.status !== "approved" || !v.agent_approved_at || !v.admin_approved_at) return { published: false, message: "This listing needs both approvals before it is published." };
  const { property, agent } = await parties(db, v.property_id);

  // A seller who keeps shares is vetted like a buyer before the listing is published. A change to a listing that is already live is not held up.
  const { sellerListingGate } = await import("@/lib/seller-vetting.server");
  const gate = property.status === "listed" ? { blocked: false, review: false, message: null, open: [] } : await sellerListingGate(db as never, property.seller_id, property);
  if (gate.blocked) {
    await auditListing(db, actorId, "admin", "listing.publish_blocked_seller_eligibility", property.id, { version_id: v.id, under_review: gate.review, open: gate.open });
    await tell(db, property.seller_id, gate.message ?? "", "compliance");
    return { published: false, message: `Approved, but not published: the seller's vetting isn't complete (${gate.open.join(", ")}). Publish it from this page once it is.` };
  }

  try {
    await call(db, "publish_listing_version", { _version_id: v.id });
  } catch (e) {
    // The approvals stay. The seller signs, and the listing is published from the same page.
    if (!(e instanceof Error) || !e.message.startsWith(SIGN_FIRST)) throw e;
    await auditListing(db, actorId, "admin", "listing.publish_blocked_agreement", property.id, { version_id: v.id });
    await tell(db, property.seller_id, `Please sign the Listing Agreement for ${property.address}. Open My Listings and choose Listing Agreement. Your listing is published after that.`, "listing");
    return { published: false, message: "Approved, but not published: the seller hasn't signed the Listing Agreement yet. Publish it from this page once they have." };
  }
  await auditListing(db, actorId, "admin", v.kind === "change" ? "listing.change_published" : "listing.published", property.id, { version_id: v.id, approvals: ["listing_agent", "divieight"] });
  const message = v.kind === "change" ? `The change to ${property.address} was approved and is now live.` : `${property.address} was approved by your Listing Agent and by divieight, and is now live on the marketplace.`;
  await tell(db, property.seller_id, message, "listing");
  await tell(db, agent?.auth_user_id, v.kind === "change" ? message : `${property.address} is now live on the marketplace.`, "listing");
  return { published: true, message: null };
}

/** divieight approves, then the listing is published. An approved listing that is still waiting on the seller's eligibility is tried again. */
export async function approveListing(db: Db, params: { adminId: string; versionId: string }) {
  const { data: v } = await db.from("listing_versions").select("id, property_id, status, flagged_phrases").eq("id", params.versionId).maybeSingle();
  if (!v) throw new Error("Listing not found.");
  if (v.status !== "approved") {
    // The scan runs when the agent approves; if that was interrupted, it runs now and the reviewer sees the result before approving.
    const before = await db.from("listing_versions").select("scanned_at").eq("id", v.id).maybeSingle();
    if (v.status === "admin_review" && !before.data?.scanned_at && (await scanVersion(db, v.id)).length > 0) throw new Error("The phrase scan has just found something to check. Refresh the page and look at it first.");
    await call(db, "approve_listing_version", { _version_id: v.id, _admin: params.adminId });
    await auditListing(db, params.adminId, "admin", "listing.admin_approved", v.property_id, { version_id: v.id, flagged_phrases: v.flagged_phrases ?? [] });
  }
  return tryPublish(db, v.id, params.adminId);
}

/** divieight declines: the seller and the Listing Agent are both told why, and the seller can edit and send it again. */
export async function declineListing(db: Db, params: { adminId: string; versionId: string; reason: string }) {
  const reason = params.reason.trim();
  if (reason.length < 5) throw new Error("Say why the listing is declined. The seller and the Listing Agent will read it.");
  const res = await call<{ property_id: string; kind: string }>(db, "return_listing_version", { _version_id: params.versionId, _actor: params.adminId, _reason: reason, _by: "admin" });
  await auditListing(db, params.adminId, "admin", "listing.admin_declined", res.property_id, { version_id: params.versionId, reason });
  const { property, agent } = await parties(db, res.property_id);
  const what = res.kind === "change" ? `the change to ${property.address}` : property.address;
  await tell(db, property.seller_id, `divieight declined ${what}: ${reason} You can edit it and send it again.${res.kind === "change" ? " Your live listing has not changed." : ""}`, "compliance");
  await tell(db, agent?.auth_user_id, `divieight declined ${what}: ${reason} The seller can edit it and send it again.`, "compliance");
  return { ok: true };
}

/** The engaged Listing Agent sends the whole listing back. For a live listing with a waiting change, only the change goes back. */
export async function returnListing(db: Db, params: { userId: string; agent: { id: string; full_name: string }; propertyId: string; reason: string }) {
  const reason = params.reason.trim();
  if (reason.length < 5) throw new Error("Give the seller a reason for the rejection.");
  const { data: property } = await db.from("properties").select("id, address, seller_id, status, listing_agent_id, listing_agent_engagement_status").eq("id", params.propertyId).maybeSingle();
  if (!property || property.listing_agent_id !== params.agent.id) throw new Error("Listing not found.");
  if (property.listing_agent_engagement_status !== "accepted") throw new Error("Accept the engagement before reviewing this property.");
  const version = await openVersion(db, property.id);
  if (version) {
    await call(db, "return_listing_version", { _version_id: version.id, _actor: params.userId, _reason: reason, _by: "agent" });
  } else {
    if (property.status === "listed") throw new Error("This listing is live and has no change waiting. Contact divieight to take it down.");
    const { error } = await db
      .from("properties")
      .update({ status: "draft", content_approval_status: "changes_requested", compliance_status: "not_started", listing_rejection_reason: reason, listing_rejected_at: new Date().toISOString(), listing_rejected_by_agent_id: params.agent.id })
      .eq("id", property.id);
    if (error) throw new Error(error.message);
  }
  await auditListing(db, params.userId, "agent", "listing.property_rejected_by_listing_agent", property.id, { agent_id: params.agent.id, version_id: version?.id ?? null, reason });
  await tell(db, property.seller_id, `${params.agent.full_name} sent back ${version?.kind === "change" ? `your change to ${property.address}` : property.address}: ${reason}. Edit it and send it again.`, "listing_agent");
  return { ok: true };
}

/** Photos of a version, ready to show. */
export async function signedMedia(media: ListingMediaItem[]) {
  const { resolvePropertyMediaUrls } = await import("@/lib/property-media.server");
  const byPath = await resolvePropertyMediaUrls(media.map((m) => m.url).filter((u): u is string => !!u));
  return media.map((m) => ({ ...m, signedUrl: m.url ? (byPath.get(m.url) ?? null) : null }));
}

/** Everything divieight has to decide, oldest first, then what was decided lately. */
export async function reviewQueue(db: Db): Promise<ListingReviewRow[]> {
  const { data, error } = await db.from("listing_versions").select("*").in("status", ["admin_review", "approved", "declined", "published"]).order("submitted_at", { ascending: false }).limit(200);
  if (error) throw new Error(MISSING_SCHEMA);
  const rows = ((data ?? []) as any[]).filter((v) => v.kind !== "earlier");
  if (rows.length === 0) return [];
  // A version whose scan was interrupted is scanned here, so the reviewer never sees it without the result.
  for (const v of rows) if (v.status === "admin_review" && !v.scanned_at) v.flagged_phrases = await scanVersion(db, v.id);

  const ids = Array.from(new Set(rows.map((v) => v.property_id)));
  const { data: props } = await db.from("properties").select("id, address, seller_id, listing_agent_id, listing_price, description, exit_type, retained_shares").in("id", ids);
  const propById = new Map(((props ?? []) as any[]).map((p) => [p.id, p]));
  const [{ data: sellers }, { data: agents }, { data: items }] = await Promise.all([
    db.from("sellers").select("id, full_name").in("id", ((props ?? []) as any[]).map((p) => p.seller_id)),
    db.from("agents").select("id, full_name").in("id", rows.map((v) => v.agent_id).filter(Boolean)),
    db.from("listing_content_items").select("version_id, item_type, label, original_content, revised_content, disposition, unavailability_note").in("version_id", rows.map((v) => v.id)),
  ]);
  const deciders = new Map<string, string | null>();
  for (const id of new Set(rows.map((v) => (v.admin_approved_by ?? v.declined_by) as string | null))) {
    if (id) deciders.set(id, (await Promise.resolve(db.auth?.admin?.getUserById?.(id)).catch(() => null))?.data?.user?.email ?? null);
  }
  const name = (list: unknown, id: string | null) => (((list ?? []) as any[]).find((x) => x.id === id)?.full_name as string | undefined) ?? null;

  const out: ListingReviewRow[] = [];
  for (const v of rows) {
    const p = propById.get(v.property_id);
    const open = v.status === "admin_review" || v.status === "approved";
    out.push({
      id: v.id,
      property_id: v.property_id,
      address: v.facts?.address ?? p?.address ?? "—",
      kind: v.kind,
      status: v.status,
      seller_name: name(sellers, p?.seller_id ?? null),
      facts: v.facts,
      live_facts: v.kind === "change" && open && p ? { listing_price: p.listing_price, description: p.description } : null,
      photos: open ? (await signedMedia(v.media)).filter((m) => m.media_type !== "virtual_tour").map((m) => ({ url: m.signedUrl, caption: m.caption })) : [],
      narratives: (v.media as ListingMediaItem[]).map((m) => m.narrative).filter((n): n is string => !!n),
      agent_name: name(agents, v.agent_id),
      agent_role: v.agent_approved_role,
      agent_approved_at: v.agent_approved_at,
      agent_comment: v.agent_comment,
      agent_edits: ((items ?? []) as any[]).filter((i) => i.version_id === v.id && i.disposition === "approved_with_modification").map((i) => ({ label: i.label ?? i.item_type, before: i.original_content, after: i.revised_content })),
      agent_unavailable_note: ((items ?? []) as any[]).find((i) => i.version_id === v.id && i.unavailability_note)?.unavailability_note ?? null,
      flagged_phrases: v.flagged_phrases ?? [],
      flagged_excerpts: v.flagged_excerpts ?? [],
      submitted_at: v.submitted_at,
      decided_at: v.admin_approved_at ?? v.declined_at,
      decided_by: deciders.get(v.admin_approved_by ?? v.declined_by) ?? null,
      decline_reason: v.decline_reason,
      published_at: v.published_at,
    });
  }
  const rank = (r: ListingReviewRow) => (r.status === "admin_review" ? 0 : r.status === "approved" ? 1 : 2);
  return out.sort((a, b) => rank(a) - rank(b) || (rank(a) < 2 ? a.submitted_at.localeCompare(b.submitted_at) : b.submitted_at.localeCompare(a.submitted_at)));
}
