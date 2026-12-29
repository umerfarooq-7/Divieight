import { createServerFn } from "@tanstack/react-start";
import { requireSupabaseAuth } from "@/integrations/supabase/auth-middleware";
import { parseMarkets } from "@/lib/markets";
import type { ContentItem, ListingAgentProperty, ListingChangeInput, ListingMediaItem, ListingReviewRow } from "@/lib/listing-approval";
import type { Db as ReviewDb, ItemDecision } from "@/lib/listing-review.server";

/**
 * Listing Agent engagement, the approval queue, and divieight's review.
 *
 * PUBLISH RULE: `properties.status` is what the public marketplace reads. It becomes 'listed' only inside tryPublish() (listing-review.server.ts), after the
 * Listing Agent approved every item AND a person at divieight approved the listing. The database refuses anything else (listing-two-approvals.sql).
 *
 * Compensation scope unchanged: Listing Agents are paid only through commission at closing via their Broker of Record. The Platform pays nothing.
 */

type Db = { from: (t: string) => any };

async function admin(): Promise<Db> {
  const { supabaseAdmin } = await import("@/integrations/supabase/admin.server");
  return supabaseAdmin as unknown as Db;
}

async function agentFor(db: Db, userId: string) {
  const { data } = await db
    .from("agents")
    .select("id, full_name, broker_id, auth_user_id")
    .eq("auth_user_id", userId)
    .maybeSingle();
  return data as
    | { id: string; full_name: string; broker_id: string | null }
    | null;
}

async function brokerFor(db: Db, userId: string) {
  const { data } = await db
    .from("brokers")
    .select("id, brokerage_name, auth_user_id")
    .eq("auth_user_id", userId)
    .maybeSingle();
  return data as { id: string; brokerage_name: string | null } | null;
}

async function isAdmin(supabase: any, userId: string) {
  const { data } = await supabase.rpc("has_role", { _user_id: userId, _role: "admin" });
  return Boolean(data);
}

async function audit(
  db: Db,
  row: {
    actorId: string;
    actorType: "seller" | "agent" | "buyer" | "broker";
    actionType: string;
    entityType: string;
    entityId?: string | null;
    metadata?: Record<string, unknown>;
  },
) {
  await db.from("audit_log").insert({
    actor_id: row.actorId,
    actor_type: row.actorType,
    action_type: row.actionType,
    entity_type: row.entityType,
    entity_id: row.entityId ?? null,
    metadata: row.metadata ?? {},
  });
}

async function notifyUser(db: Db, authUserId: string, message: string, type: string) {
  await db.from("notifications").insert({ seller_id: authUserId, message, type });
}

/* ------------------------------------------------------------------ */
/* 1. Listing Agent tagging (seller side)                              */
/* ------------------------------------------------------------------ */

export interface ListingAgentOption {
  id: string;
  full_name: string;
  email: string | null;
  markets: string[] | null;
  license_state: string | null;
}

export const searchListingAgents = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((data: { query: string }) => data)
  .handler(async ({ data }): Promise<ListingAgentOption[]> => {
    const db = await admin();
    const q = (data.query ?? "").trim().replace(/[(),]/g, " ").trim();
    let query = db
      .from("agents")
      .select("id, full_name, email, markets, license_state")
      .limit(10);
    if (q) {
      query = query.or(
        `full_name.ilike.%${q}%,email.ilike.%${q}%,license_number.ilike.%${q}%,license_state.ilike.%${q}%`,
      );
    }
    const { data: rows, error } = await query;
    if (error) throw new Error(error.message);
    return (rows ?? []) as ListingAgentOption[];
  });

async function assertSellerOwns(db: Db, propertyId: string, userId: string) {
  const { data } = await db
    .from("properties")
    .select("id, seller_id, address, state")
    .eq("id", propertyId)
    .maybeSingle();
  if (!data || data.seller_id !== userId) throw new Error("Property not found.");
  return data as { id: string; seller_id: string; address: string; state: string | null };
}

export const tagListingAgent = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((data: { propertyId: string; agentId: string }) => data)
  .handler(async ({ data, context }) => {
    const db = await admin();
    const property = await assertSellerOwns(db, data.propertyId, context.userId);

    const { data: agent } = await db
      .from("agents")
      .select("id, full_name, auth_user_id")
      .eq("id", data.agentId)
      .maybeSingle();
    // Listing Agent is a per-property relationship, not a stored role.
    if (!agent) throw new Error("That agent could not be found.");

    // Dual-agency: release (and re-tether) any buyer in this property's pod
    // already tethered to this agent BEFORE the tag is finalized.
    const { clearTethersForListingAgent } = await import("@/lib/dual-agency");
    await clearTethersForListingAgent(db, {
      propertyId: property.id,
      agentId: agent.id,
      actorId: context.userId,
    });

    await db
      .from("properties")
      .update({
        listing_agent_id: agent.id,
        listing_agent_engagement_status: "pending",
        listing_agent_engagement_at: new Date().toISOString(),
        listing_agent_decline_reason: null,
      })
      .eq("id", property.id);

    await audit(db, {
      actorId: context.userId,
      actorType: "seller",
      actionType: "seller.listing_agent_tagged",
      entityType: "property",
      entityId: property.id,
      metadata: { agent_id: agent.id, agent_name: agent.full_name },
    });
    if (agent.auth_user_id) {
      await notifyUser(
        db,
        agent.auth_user_id,
        `A seller asked you to act as Listing Agent for ${property.address} — accept or decline the engagement.`,
        "listing_agent",
      );
    }
    return { ok: true, agentName: agent.full_name as string };
  });

export const inviteListingAgent = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((data: { propertyId: string; email: string; fullName?: string }) => data)
  .handler(async ({ data, context }) => {
    const db = await admin();
    const property = await assertSellerOwns(db, data.propertyId, context.userId);
    const email = data.email.trim().toLowerCase();

    // If they're already on-platform as a Listing Agent, tag them directly.
    const { data: existingRows } = await db
      .from("agents")
      .select("id, full_name, auth_user_id")
      .ilike("email", email)
      .limit(1);
    const existing = ((existingRows ?? []) as any[])[0] ?? null;
    if (existing) {
      const { clearTethersForListingAgent: clearInvited } = await import("@/lib/dual-agency");
      await clearInvited(db, {
        propertyId: property.id,
        agentId: existing.id,
        actorId: context.userId,
      });
      await db
        .from("properties")
        .update({
          listing_agent_id: existing.id,
          listing_agent_engagement_status: "pending",
          listing_agent_engagement_at: new Date().toISOString(),
          listing_agent_decline_reason: null,
        })
        .eq("id", property.id);

      if (existing.auth_user_id) {
        await notifyUser(
          db,
          existing.auth_user_id,
          `A seller asked you to act as Listing Agent for ${property.address} — accept or decline the engagement.`,
          "listing_agent",
        );
      }
      await audit(db, {
        actorId: context.userId,
        actorType: "seller",
        actionType: "seller.listing_agent_tagged",
        entityType: "property",
        entityId: property.id,
        metadata: { agent_id: existing.id, via: "email_match" },
      });
      return { ok: true, invited: false, agentName: existing.full_name as string };
    }

    // Only one pending invitation per property — supersede any earlier one.
    await db
      .from("listing_agent_invitations")
      .update({ status: "superseded" })
      .eq("property_id", property.id)
      .eq("status", "pending");

    const { error: inviteError } = await db.from("listing_agent_invitations").insert({
      property_id: property.id,
      seller_id: context.userId,
      email,
      full_name: data.fullName?.trim() || null,
      status: "pending",
    });
    if (inviteError) throw new Error(inviteError.message);
    await audit(db, {
      actorId: context.userId,
      actorType: "seller",
      actionType: "seller.listing_agent_invited",
      entityType: "property",
      entityId: property.id,
      metadata: { email },
    });
    return { ok: true, invited: true, agentName: null };
  });

export interface ListingAgentTagState {
  agentId: string | null;
  agentName: string | null;
  invitedEmail: string | null;
  contentApprovalStatus: string;
  complianceStatus: string;
  status: string;
  rejectedItems: { id: string; label: string; reason: string | null }[];
  /** 'none' | 'pending' | 'accepted' | 'declined' */
  engagementStatus: string;
  /** Why the agent turned the engagement down (declined state only). */
  engagementDeclineReason: string | null;
  /** Set when an engaged Listing Agent rejected the whole property. */
  listingRejectionReason: string | null;
  listingRejectedAt: string | null;
  /** A change to a live listing that is waiting or was sent back. The live listing has not changed. */
  change: { status: string; reason: string | null } | null;
}

export const getListingAgentTagState = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((data: { propertyId: string }) => data)
  .handler(async ({ data, context }): Promise<ListingAgentTagState> => {
    const db = await admin();
    const { data: property } = await db
      .from("properties")
      .select(
        "id, seller_id, status, listing_agent_id, content_approval_status, compliance_status, listing_agent_engagement_status, listing_agent_decline_reason, listing_rejection_reason, listing_rejected_at",
      )
      .eq("id", data.propertyId)
      .maybeSingle();
    if (!property || property.seller_id !== context.userId) throw new Error("Property not found.");

    let agentName: string | null = null;
    if (property.listing_agent_id) {
      const { data: agent } = await db
        .from("agents")
        .select("full_name")
        .eq("id", property.listing_agent_id)
        .maybeSingle();
      agentName = agent?.full_name ?? null;
    }

    const { data: invite } = await db
      .from("listing_agent_invitations")
      .select("email, status")
      .eq("property_id", property.id)
      .eq("status", "pending")
      .maybeSingle();

    const { data: rejected } = await db
      .from("listing_content_items")
      .select("id, label, item_type, reject_reason")
      .eq("property_id", property.id)
      .eq("disposition", "rejected");

    const { data: version } = await db
      .from("listing_versions")
      .select("kind, status, decline_reason")
      .eq("property_id", property.id)
      .order("submitted_at", { ascending: false })
      .limit(1)
      .maybeSingle();

    return {
      agentId: property.listing_agent_id ?? null,
      agentName,
      invitedEmail: invite?.email ?? null,
      contentApprovalStatus: property.content_approval_status ?? "not_submitted",
      complianceStatus: property.compliance_status ?? "not_started",
      status: property.status,
      rejectedItems: ((rejected ?? []) as any[]).map((r) => ({
        id: r.id,
        label: r.label ?? r.item_type,
        reason: r.reject_reason ?? null,
      })),
      engagementStatus: property.listing_agent_engagement_status ?? "none",
      engagementDeclineReason: property.listing_agent_decline_reason ?? null,
      listingRejectionReason: property.listing_rejection_reason ?? null,
      listingRejectedAt: property.listing_rejected_at ?? null,
      change:
        version?.kind === "change" && !["published", "superseded", "replaced"].includes(version.status)
          ? { status: version.status, reason: version.decline_reason ?? null }
          : null,
    };
  });

/* ------------------------------------------------------------------ */
/* 1b. Listing Agent engagement: accept / decline / auto-assign         */
/* ------------------------------------------------------------------ */

export interface ListingEngagementInvitation {
  propertyId: string;
  address: string;
  city: string;
  state: string;
  zip: string;
  sellerName: string | null;
  listingPrice: number | null;
  invitedAt: string | null;
}

/** Engagements this Listing Agent has been asked to accept or decline. */
export const listMyListingEngagements = createServerFn({ method: "GET" })
  .middleware([requireSupabaseAuth])
  .handler(async ({ context }): Promise<ListingEngagementInvitation[]> => {
    const db = await admin();
    const agent = await agentFor(db, context.userId);
    if (!agent) return [];

    const { data: props } = await db
      .from("properties")
      .select("id, address, city, state, zip, seller_id, listing_price, listing_agent_engagement_at")
      .eq("listing_agent_id", agent.id)
      .eq("listing_agent_engagement_status", "pending")
      .order("listing_agent_engagement_at", { ascending: true });
    const rows = (props ?? []) as any[];
    if (rows.length === 0) return [];

    const { data: sellers } = await db
      .from("sellers")
      .select("id, full_name")
      .in("id", rows.map((r) => r.seller_id));
    const nameById = new Map(((sellers ?? []) as any[]).map((s) => [s.id, s.full_name]));

    return rows.map((r) => ({
      propertyId: r.id,
      address: r.address,
      city: r.city,
      state: r.state,
      zip: r.zip,
      sellerName: nameById.get(r.seller_id) ?? null,
      listingPrice: r.listing_price ?? null,
      invitedAt: r.listing_agent_engagement_at ?? null,
    }));
  });

/** Listing Agent accepts or declines the engagement itself (before any content review). */
export const respondToListingEngagement = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((data: { propertyId: string; accept: boolean; reason?: string }) => data)
  .handler(async ({ data, context }) => {
    const db = await admin();
    const agent = await agentFor(db, context.userId);
    if (!agent) throw new Error("Not authorized.");

    const { data: property } = await db
      .from("properties")
      .select("id, address, seller_id, listing_agent_id, listing_agent_engagement_status")
      .eq("id", data.propertyId)
      .maybeSingle();
    if (!property || property.listing_agent_id !== agent.id) throw new Error("Engagement not found.");
    if (property.listing_agent_engagement_status !== "pending") {
      throw new Error("This engagement has already been answered.");
    }

    if (data.accept) {
      await db
        .from("properties")
        .update({
          listing_agent_engagement_status: "accepted",
          listing_agent_engagement_at: new Date().toISOString(),
          listing_agent_decline_reason: null,
        })
        .eq("id", property.id);
      await db
        .from("listing_agent_invitations")
        .update({ status: "accepted" })
        .eq("property_id", property.id)
        .eq("status", "pending");
      await audit(db, {
        actorId: context.userId,
        actorType: "agent",
        actionType: "listing.agent_engagement_accepted",
        entityType: "property",
        entityId: property.id,
        metadata: { agent_id: agent.id },
      });
      await notifyUser(
        db,
        property.seller_id,
        `${agent.full_name} accepted the Listing Agent engagement for ${property.address}.`,
        "listing_agent",
      );
      return { ok: true, accepted: true };
    }

    const reason = (data.reason ?? "").trim() || "No reason given.";
    await db.from("listing_agent_declines").insert({
      property_id: property.id,
      agent_id: agent.id,
      reason,
    });
    await db
      .from("properties")
      .update({
        listing_agent_id: null,
        listing_agent_engagement_status: "declined",
        listing_agent_engagement_at: new Date().toISOString(),
        listing_agent_decline_reason: reason,
      })
      .eq("id", property.id);
    await audit(db, {
      actorId: context.userId,
      actorType: "agent",
      actionType: "listing.agent_engagement_declined",
      entityType: "property",
      entityId: property.id,
      metadata: { agent_id: agent.id, reason },
    });
    await notifyUser(
      db,
      property.seller_id,
      `${agent.full_name} declined the Listing Agent engagement for ${property.address}: ${reason}. Choose another Listing Agent, or let divieight assign one.`,
      "listing_agent",
    );
    return { ok: true, accepted: false };
  });

/**
 * Seller asks the platform to pick a Listing Agent: earliest-registered
 * licensed listing agent serving the property's state, skipping anyone who
 * already declined this property.
 */
export const autoAssignListingAgent = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((data: { propertyId: string }) => data)
  .handler(async ({ data, context }) => {
    const db = await admin();
    const property = await assertSellerOwns(db, data.propertyId, context.userId);

    const { data: declines } = await db
      .from("listing_agent_declines")
      .select("agent_id")
      .eq("property_id", property.id);
    const declined = new Set(((declines ?? []) as any[]).map((d) => d.agent_id));

    const { data: agents } = await db
      .from("agents")
      .select("id, full_name, auth_user_id, license_state, markets")
      .order("created_at", { ascending: true });

    const pool = ((agents ?? []) as any[]).filter((a) => !declined.has(a.id));
    const state = (property.state ?? "").toLowerCase();
    const match =
      pool.find(
        (a) =>
          (a.license_state ?? "").toLowerCase() === state ||
          parseMarkets(a.markets).some((m: string) => m.toLowerCase().includes(state)),
      ) ?? pool[0];

    if (!match) {
      return { ok: false as const, agentName: null, message: "No Listing Agent is available right now." };
    }

    const { clearTethersForListingAgent: clearAuto } = await import("@/lib/dual-agency");
    await clearAuto(db, {
      propertyId: property.id,
      agentId: match.id,
      actorId: context.userId,
    });

    await db
      .from("properties")
      .update({
        listing_agent_id: match.id,
        listing_agent_engagement_status: "pending",
        listing_agent_engagement_at: new Date().toISOString(),
        listing_agent_decline_reason: null,
      })
      .eq("id", property.id);

    await audit(db, {
      actorId: context.userId,
      actorType: "seller",
      actionType: "listing.agent_auto_assigned",
      entityType: "property",
      entityId: property.id,
      metadata: { agent_id: match.id, agent_name: match.full_name, assigned_by: "platform" },
    });
    if (match.auth_user_id) {
      await notifyUser(
        db,
        match.auth_user_id,
        `divieight assigned you as Listing Agent for ${property.address} — accept or decline the engagement.`,
        "listing_agent",
      );
    }
    return { ok: true as const, agentName: match.full_name as string, message: null };
  });

/**
 * An engaged Listing Agent rejects the property outright. The listing returns
 * to draft so the seller can edit the property details and resubmit.
 */
export const rejectListingProperty = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((data: { propertyId: string; reason: string }) => data)
  .handler(async ({ data, context }) => {
    const db = await admin();
    const agent = await agentFor(db, context.userId);
    if (!agent) throw new Error("Not authorized.");
    const { returnListing } = await import("@/lib/listing-review.server");
    return returnListing(db as ReviewDb, { userId: context.userId, agent, propertyId: data.propertyId, reason: data.reason });
  });

/* ------------------------------------------------------------------ */
/* 2. The seller sends a listing, or a change to a live one             */
/* ------------------------------------------------------------------ */

export const submitListingForApproval = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((data: { propertyId: string; change?: ListingChangeInput | null }) => data)
  .handler(async ({ data, context }) => {
    const { submitListing } = await import("@/lib/listing-review.server");
    return submitListing((await admin()) as ReviewDb, { userId: context.userId, propertyId: data.propertyId, change: data.change ?? null });
  });

/** What the seller's edit page needs: is the listing live, and what is waiting or was sent back. */
export const getListingReviewState = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((data: { propertyId: string }) => data)
  .handler(async ({ data, context }) => {
    const db = await admin();
    const property = await assertSellerOwns(db, data.propertyId, context.userId);
    const { data: v } = await db.from("listing_versions").select("kind, status, facts, media, decline_reason, submitted_at").eq("property_id", property.id).order("submitted_at", { ascending: false }).limit(1).maybeSingle();
    if (!v || v.kind !== "change" || v.status === "published" || v.status === "superseded" || v.status === "replaced") return { change: null };
    const { signedMedia } = await import("@/lib/listing-review.server");
    return { change: { status: v.status as string, reason: (v.decline_reason as string | null) ?? null, submittedAt: v.submitted_at as string, facts: v.facts as ListingChangeInput["facts"], media: await signedMedia(v.media as ListingMediaItem[]) } };
  });

/* ------------------------------------------------------------------ */
/* 3. Listing Agent dashboard                                           */
/* ------------------------------------------------------------------ */

/** Property ids this caller may act on: tagged agent, that agent's broker, or admin. */
async function authorizedScope(db: Db, supabase: any, userId: string) {
  const agent = await agentFor(db, userId);
  if (agent) return { kind: "agent" as const, agent, broker: null, agentIds: [agent.id] };
  const broker = await brokerFor(db, userId);
  if (broker) {
    const { data: agents } = await db.from("agents").select("id").eq("broker_id", broker.id);
    return {
      kind: "broker" as const,
      agent: null,
      broker,
      agentIds: ((agents ?? []) as any[]).map((a) => a.id),
    };
  }
  if (await isAdmin(supabase, userId)) {
    return { kind: "admin" as const, agent: null, broker: null, agentIds: null };
  }
  throw new Error("Not authorized.");
}

export const listMyListingProperties = createServerFn({ method: "GET" })
  .middleware([requireSupabaseAuth])
  .handler(async ({ context }): Promise<ListingAgentProperty[]> => {
    const db = await admin();
    const scope = await authorizedScope(db, context.supabase, context.userId);

    let query = db
      .from("properties")
      .select(
        "id, address, city, state, zip, status, listing_status, listing_price, exit_type, retained_shares, content_approval_status, compliance_status, seller_id, listing_agent_id",
      )
      .not("listing_agent_id", "is", null)
      // Only engagements the agent actually accepted appear in their portfolio.
      .eq("listing_agent_engagement_status", "accepted")
      .order("created_at", { ascending: false });
    if (scope.agentIds) query = query.in("listing_agent_id", scope.agentIds);
    const { data: props } = await query;
    const rows = (props ?? []) as any[];
    if (rows.length === 0) return [];

    const ids = rows.map((r) => r.id);
    const [{ data: sellers }, { data: reservations }, { data: pods }, { data: pending }] =
      await Promise.all([
        db
          .from("sellers")
          .select("id, full_name")
          .in("id", rows.map((r) => r.seller_id)),
        db.from("pod_reservations").select("property_id, shares_reserved, status").in("property_id", ids),
        db.from("pods").select("property_id, status, hla_status, closing_hold_active").in("property_id", ids),
        db
          .from("listing_content_items")
          .select("property_id, disposition")
          .in("property_id", ids)
          .eq("disposition", "pending"),
      ]);

    const sellerById = new Map(((sellers ?? []) as any[]).map((s) => [s.id, s]));
    const reserved = new Map<string, number>();
    ((reservations ?? []) as any[])
      .filter((r) => r.status === "reserved")
      .forEach((r) =>
        reserved.set(r.property_id, (reserved.get(r.property_id) ?? 0) + (r.shares_reserved ?? 0)),
      );
    const podByProp = new Map(((pods ?? []) as any[]).map((p) => [p.property_id, p]));
    const pendingCount = new Map<string, number>();
    ((pending ?? []) as any[]).forEach((p) =>
      pendingCount.set(p.property_id, (pendingCount.get(p.property_id) ?? 0) + 1),
    );

    return rows.map((r) => ({
      id: r.id,
      address: r.address,
      city: r.city,
      state: r.state,
      zip: r.zip,
      status: r.status,
      listing_status: r.listing_status ?? "forming",
      listing_price: r.listing_price,
      exit_type: r.exit_type ?? null,
      retained_shares: r.retained_shares ?? null,
      content_approval_status: r.content_approval_status ?? "not_submitted",
      compliance_status: r.compliance_status ?? "not_started",
      seller_name: sellerById.get(r.seller_id)?.full_name ?? null,
      reserved_shares: reserved.get(r.id) ?? 0,
      pending_items: pendingCount.get(r.id) ?? 0,
      pod_status: podByProp.get(r.id)?.status ?? null,
      hla_status: podByProp.get(r.id)?.hla_status ?? null,
      closing_hold_active: Boolean(podByProp.get(r.id)?.closing_hold_active),
    }));
  });

/* ------------------------------------------------------------------ */
/* 4. Gate 1 — approval queue                                           */
/* ------------------------------------------------------------------ */

export const listApprovalQueue = createServerFn({ method: "GET" })
  .middleware([requireSupabaseAuth])
  .handler(async ({ context }): Promise<{ items: ContentItem[]; actingAsBroker: boolean }> => {
    const db = await admin();
    const scope = await authorizedScope(db, context.supabase, context.userId);

    let propQuery = db
      .from("properties")
      .select("id, address, listing_agent_id")
      .not("listing_agent_id", "is", null)
      .eq("listing_agent_engagement_status", "accepted");
    if (scope.agentIds) propQuery = propQuery.in("listing_agent_id", scope.agentIds);
    const { data: props } = await propQuery;
    const rows = (props ?? []) as any[];
    if (rows.length === 0) return { items: [], actingAsBroker: scope.kind === "broker" };

    const addressById = new Map(rows.map((r) => [r.id, r.address]));
    const { data: items } = await db
      .from("listing_content_items")
      .select("*")
      .in("property_id", rows.map((r) => r.id))
      .eq("disposition", "pending")
      .order("created_at", { ascending: true });

    // The pictures come from the version being approved, not from the live page.
    const waiting = (items ?? []) as any[];
    const versionIds = Array.from(new Set(waiting.map((i) => i.version_id).filter(Boolean)));
    const { data: versions } = versionIds.length ? await db.from("listing_versions").select("id, kind, media").in("id", versionIds) : { data: [] };
    const { signedMedia } = await import("@/lib/listing-review.server");
    const byVersion = new Map<string, { kind: string; media: Awaited<ReturnType<typeof signedMedia>> }>();
    for (const v of (versions ?? []) as any[]) byVersion.set(v.id, { kind: v.kind, media: await signedMedia(v.media as ListingMediaItem[]) });

    return {
      items: waiting.map((i) => {
        const v = byVersion.get(i.version_id);
        const shown = i.item_type === "photos" ? (v?.media ?? []) : i.item_type === "photo_caption" ? (v?.media ?? []).filter((m) => m.id === i.media_id) : [];
        return { ...i, address: addressById.get(i.property_id) ?? "", isChange: v?.kind === "change", photos: shown.map((m) => m.signedUrl).filter((u): u is string => !!u) };
      }) as ContentItem[],
      actingAsBroker: scope.kind === "broker",
    };
  });

export const disposeContentItem = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((data: ItemDecision) => data)
  .handler(async ({ data, context }) => {
    const db = await admin();
    const scope = await authorizedScope(db, context.supabase, context.userId);
    // The first approval is the Listing Agent's (or their broker's). divieight gives the second one, and cannot stand in for the first.
    if (scope.kind === "admin") throw new Error("Only the Listing Agent or their Broker of Record can decide this.");
    const { decideItem } = await import("@/lib/listing-review.server");
    return decideItem(db as ReviewDb, { ...data, userId: context.userId, agentId: scope.agent?.id ?? null, brokerId: scope.broker?.id ?? null });
  });

/* ------------------------------------------------------------------ */
/* 5. divieight's review                                                */
/* ------------------------------------------------------------------ */

async function reviewer(context: { supabase: any; userId: string }) {
  if (!(await isAdmin(context.supabase, context.userId))) throw new Error("Not authorized.");
  return (await admin()) as ReviewDb;
}

export const listListingReviews = createServerFn({ method: "GET" })
  .middleware([requireSupabaseAuth])
  .handler(async ({ context }): Promise<ListingReviewRow[]> => {
    const db = await reviewer(context);
    return (await import("@/lib/listing-review.server")).reviewQueue(db);
  });

export const approveListingReview = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((data: { versionId: string }) => data)
  .handler(async ({ data, context }) => {
    const db = await reviewer(context);
    return (await import("@/lib/listing-review.server")).approveListing(db, { adminId: context.userId, versionId: data.versionId });
  });

export const declineListingReview = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((data: { versionId: string; reason: string }) => data)
  .handler(async ({ data, context }) => {
    const db = await reviewer(context);
    return (await import("@/lib/listing-review.server")).declineListing(db, { adminId: context.userId, versionId: data.versionId, reason: data.reason });
  });

/**
 * Listing Agent / Broker / Admin view of one tagged property: full detail,
 * photos and data-room documents. Read through the admin client and scoped
 * by `authorizedScope`, because RLS on `properties` is seller-owned and the
 * public marketplace page only serves listings already published.
 */
export const getListingAgentPropertyDetail = createServerFn({ method: "GET" })
  .inputValidator((data: { propertyId: string }) => data)
  .middleware([requireSupabaseAuth])
  .handler(async ({ data, context }) => {
    const db = await admin();
    const { supabaseAdmin } = await import("@/integrations/supabase/admin.server");
    const scope = await authorizedScope(db, context.supabase, context.userId);

    const { data: property } = await db
      .from("properties")
      .select(
        "id, address, city, state, zip, status, listing_status, listing_price, property_type, bedrooms, bathrooms, square_footage, description, exit_type, retained_shares, seller_id, listing_agent_id, content_approval_status, compliance_status, listing_agent_engagement_status",
      )
      .eq("id", data.propertyId)
      .maybeSingle();
    if (!property) throw new Error("Listing not found.");
    if (scope.agentIds && !scope.agentIds.includes(property.listing_agent_id)) {
      throw new Error("You are not the Listing Agent for this property.");
    }
    // Details stay hidden until the agent accepts the engagement.
    if (
      scope.kind === "agent" &&
      (property.listing_agent_engagement_status ?? "none") !== "accepted"
    ) {
      throw new Error("Accept the Listing Agent engagement to view this property.");
    }

    const [{ data: seller }, { data: media }, { data: docs }] = await Promise.all([
      db
        .from("sellers")
        .select("id, full_name")
        .eq("id", property.seller_id)
        .maybeSingle(),
      db
        .from("property_media")
        .select("url, caption, display_order, media_type")
        .eq("property_id", property.id)
        .eq("media_type", "photo")
        .order("display_order", { ascending: true }),
      db
        .from("property_documents")
        .select("id, document_name, document_type, file_url, uploaded_at")
        .eq("property_id", property.id)
        .order("uploaded_at", { ascending: false }),
    ]);

    // Something is waiting: the preview shows what will be published, not what is live now.
    const { openVersion } = await import("@/lib/listing-review.server");
    const waiting = await openVersion(db as ReviewDb, property.id).catch(() => null);
    const shown = waiting ? { ...property, ...waiting.facts } : property;
    const shownMedia = waiting ? (waiting.media as ListingMediaItem[]).filter((m) => m.media_type === "photo") : ((media ?? []) as any[]);

    const photoPaths = shownMedia.map((m) => m.url).filter((u): u is string => !!u);
    let photos: { url: string; caption: string | null }[] = [];
    if (photoPaths.length > 0) {
      const { data: signed } = await supabaseAdmin.storage
        .from("property-media")
        .createSignedUrls(photoPaths, 60 * 60);
      const byPath = new Map<string, string>();
      ((signed ?? []) as any[]).forEach((s) => {
        if (s.path && s.signedUrl) byPath.set(s.path, s.signedUrl);
      });
      photos = shownMedia
        .map((m) => ({ url: byPath.get(m.url ?? "") ?? "", caption: m.caption ?? null }))
        .filter((p) => !!p.url);
    }

    const documents: { id: string; name: string; type: string | null; url: string | null; uploadedAt: string | null }[] =
      [];
    for (const d of (docs ?? []) as any[]) {
      const { data: signed } = await supabaseAdmin.storage
        .from("property-documents")
        .createSignedUrl(d.file_url, 600);
      documents.push({
        id: d.id,
        name: d.document_name,
        type: d.document_type ?? null,
        url: signed?.signedUrl ?? null,
        uploadedAt: d.uploaded_at ?? null,
      });
    }

    const { signedAgreementOf } = await import("@/lib/listing-agreement.server");
    const agreement = await signedAgreementOf(db as ReviewDb, { id: property.id });

    return {
      agreement: { ...agreement, canConfirm: scope.kind === "agent" },
      property: {
        id: property.id,
        address: shown.address,
        city: shown.city,
        state: shown.state,
        zip: shown.zip,
        status: property.status,
        waiting: waiting ? { kind: waiting.kind as string, status: waiting.status as string } : null,
        listing_status: property.listing_status ?? "forming",
        listing_price: shown.listing_price,
        property_type: shown.property_type,
        bedrooms: shown.bedrooms,
        bathrooms: shown.bathrooms,
        square_footage: shown.square_footage,
        description: shown.description,
        content_approval_status: property.content_approval_status ?? "not_submitted",
        compliance_status: property.compliance_status ?? "not_started",
      },
      seller: seller
        ? {
            full_name: seller.full_name ?? null,
            exit_type: shown.exit_type ?? null,
            retained_shares: shown.retained_shares ?? null,
          }
        : null,
      photos,
      documents,
    };
  });
