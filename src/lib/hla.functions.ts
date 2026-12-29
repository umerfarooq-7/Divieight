import { createServerFn } from "@tanstack/react-start";
import { requireSupabaseAuth } from "@/integrations/supabase/auth-middleware";
import {
  type Briefcase,
  type HlaInvitation,
  type PodSelectionDetail,
  type PodSummary,
  type SelectionCycle,
} from "@/lib/hla";

/**
 * Heavy Lifting Agent (HLA) selection workflow — Rev 44, two-phase.
 *
 * WHEN: from the first reservation of a buyer who has a Resident Agent, and it can change until all eight shares are taken. After that an agent who
 * has accepted is final. The rules are in src/lib/hla-selection.server.ts, and the database holds them too (hla-early-selection.sql).
 *
 * PHASE 2 (future): after the Launch Period — the earlier of the first 25 pods
 * reaching all eight shares, or 12 months from the first pod to do so —
 * replace/extend the manual pick with an automated weighted calculation using
 * platform tenure and transaction productivity. Weighting parameters are
 * versioned and the version used at each selection is recorded
 * (pod_hla_selections.weighting_version). Pods assigned during Phase 1 are NOT
 * retroactively reassigned when Phase 2 ships. Phase 2 must also support a
 * Manager override with a required recorded basis, logged distinctly as an
 * override rather than an ordinary selection.
 *
 * Independence: nothing about subscription tier, payment to the Platform, or
 * any commercial relationship with the Platform may influence selection. No
 * such field exists in this module by design.
 */

type Db = { from: (t: string) => any };

async function admin(): Promise<Db> {
  const { supabaseAdmin } = await import("@/integrations/supabase/admin.server");
  return supabaseAdmin as unknown as Db;
}

async function requireAdmin(supabase: any, userId: string) {
  const { data } = await supabase.rpc("has_role", { _user_id: userId, _role: "admin" });
  return Boolean(data);
}

async function agentFor(db: Db, userId: string) {
  const { data } = await db
    .from("agents")
    .select("id, auth_user_id, full_name, broker_id")
    .eq("auth_user_id", userId)
    .maybeSingle();
  return data ?? null;
}

async function podSummary(db: Db, pod: any, property: any): Promise<PodSummary> {
  let heavyLifterName: string | null = null;
  if (pod.heavy_lifting_agent_id) {
    const { data: a } = await db
      .from("agents")
      .select("full_name")
      .eq("id", pod.heavy_lifting_agent_id)
      .maybeSingle();
    heavyLifterName = a?.full_name ?? null;
  }
  const { eligiblePool, selectionState } = await import("@/lib/hla-selection.server");
  const { eligible } = await eligiblePool(db, pod.property_id);
  const state = await selectionState(db, pod);
  return {
    podId: pod.id,
    propertyId: pod.property_id,
    address: property?.address ?? "—",
    city: property?.city ?? "",
    state: property?.state ?? "",
    zip: property?.zip ?? "",
    listingStatus: property?.listing_status ?? "",
    hlaStatus: pod.hla_status,
    heavyLifterId: pod.heavy_lifting_agent_id ?? null,
    heavyLifterName,
    selectedAt: pod.selected_at ?? null,
    acceptedAt: pod.accepted_at ?? null,
    acceptanceDeadlineAt: pod.acceptance_deadline_at ?? null,
    eligibleCount: eligible.length,
    cycle: pod.selection_cycle ?? 0,
    sharesFilled: state.shares.filled,
    final: state.final,
    agentProblem: state.problem,
  };
}

/* ------------------------------------------------------------------ */
/* Admin (Manager) side                                                */
/* ------------------------------------------------------------------ */

export const listPods = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .handler(async ({ context }): Promise<PodSummary[]> => {
    if (!(await requireAdmin(context.supabase, context.userId))) return [];
    const db = await admin();
    const { syncPods } = await import("@/lib/hla-selection.server");
    await syncPods(db);
    const { data: pods } = await db.from("pods").select("*").order("created_at", { ascending: false });
    const ids = (pods ?? []).map((p: any) => p.property_id);
    const props = new Map<string, any>();
    if (ids.length) {
      const { data: rows } = await db
        .from("properties")
        .select("id, address, city, state, zip, listing_status")
        .in("id", ids);
      for (const r of rows ?? []) props.set(r.id, r);
    }
    return Promise.all((pods ?? []).map((p: any) => podSummary(db, p, props.get(p.property_id))));
  });

/** Homes with more than eight shares taken (from before reservation-guard.sql). The list should be empty. */
export const listOversoldHomes = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .handler(async ({ context }): Promise<Array<{ propertyId: string; label: string; taken: number }>> => {
    if (!(await requireAdmin(context.supabase, context.userId))) return [];
    const db = await admin();
    const { data: rows } = await db.from("pod_reservations").select("property_id, shares_reserved").eq("status", "reserved");
    const reserved = new Map<string, number>();
    for (const r of rows ?? []) reserved.set(r.property_id, (reserved.get(r.property_id) ?? 0) + (r.shares_reserved ?? 0));
    if (reserved.size === 0) return [];
    const { data: homes } = await db.from("properties").select("id, address, city, state, exit_type, retained_shares").in("id", [...reserved.keys()]);
    return (homes ?? [])
      .map((p: any) => ({
        propertyId: p.id as string,
        label: [p.address, p.city, p.state].filter(Boolean).join(", "),
        taken: (reserved.get(p.id) ?? 0) + (p.exit_type === "hybrid_exit" ? (p.retained_shares ?? 0) : 0),
      }))
      .filter((h: { taken: number }) => h.taken > 8);
  });

export const getPodSelection = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((input: { podId: string }) => input)
  .handler(async ({ data, context }): Promise<PodSelectionDetail | null> => {
    if (!(await requireAdmin(context.supabase, context.userId))) return null;
    const db = await admin();
    const { data: pod } = await db.from("pods").select("*").eq("id", data.podId).maybeSingle();
    if (!pod) return null;
    const { data: property } = await db
      .from("properties")
      .select("id, address, city, state, zip, listing_status")
      .eq("id", pod.property_id)
      .maybeSingle();

    const summary = await podSummary(db, pod, property);
    const { eligiblePool } = await import("@/lib/hla-selection.server");
    const { eligible, unavailable } = await eligiblePool(db, pod.property_id);

    const { data: cycles } = await db
      .from("pod_hla_selections")
      .select("*")
      .eq("pod_id", pod.id)
      .order("cycle", { ascending: false });

    const agentIds = [...new Set((cycles ?? []).map((c: any) => c.agent_id))];
    const names = new Map<string, string>();
    if (agentIds.length) {
      const { data: rows } = await db.from("agents").select("id, full_name").in("id", agentIds);
      for (const r of rows ?? []) names.set(r.id, r.full_name);
    }
    const brokerIds = [...new Set((cycles ?? []).map((c: any) => c.broker_id).filter(Boolean))];
    const brokerNames = new Map<string, string>();
    if (brokerIds.length) {
      const { data: rows } = await db.from("brokers").select("id, brokerage_name").in("id", brokerIds);
      for (const r of rows ?? []) brokerNames.set(r.id, r.brokerage_name);
    }

    const history: SelectionCycle[] = (cycles ?? []).map((c: any) => ({
      id: c.id,
      cycle: c.cycle,
      agentName: names.get(c.agent_id) ?? "Agent",
      brokerageName: c.broker_id ? (brokerNames.get(c.broker_id) ?? null) : null,
      selectionMethod: c.selection_method,
      selectionBasis: c.selection_basis ?? null,
      selectedAt: c.selected_at,
      outcome: c.outcome,
      outcomeAt: c.outcome_at ?? null,
      endedHow: c.ended_how ?? null,
      endedAt: c.ended_at ?? null,
      endedReason: c.ended_reason ?? null,
    }));

    return { ...summary, eligible, unavailable, history };
  });

export const selectHeavyLifter = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((input: { podId: string; agentId: string; basis?: string }) => input)
  .handler(async ({ data, context }): Promise<{ error?: string; ok?: boolean }> => {
    if (!(await requireAdmin(context.supabase, context.userId))) {
      return { error: "Admin access required." };
    }
    const { chooseHeavyLifter } = await import("@/lib/hla-selection.server");
    return chooseHeavyLifter(await admin(), context.userId, data);
  });

/* ------------------------------------------------------------------ */
/* Agent side — formal acceptance                                      */
/* ------------------------------------------------------------------ */

export const getHlaInvitation = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((input: { podId: string }) => input)
  .handler(async ({ data, context }): Promise<HlaInvitation | null> => {
    const db = await admin();
    const agent = await agentFor(db, context.userId);
    if (!agent) return null;
    const { data: pod } = await db.from("pods").select("*").eq("id", data.podId).maybeSingle();
    if (!pod || pod.heavy_lifting_agent_id !== agent.id) return null;
    const { data: property } = await db
      .from("properties")
      .select("address, city, state, zip")
      .eq("id", pod.property_id)
      .maybeSingle();
    const { count } = await db
      .from("pod_reservations")
      .select("id", { count: "exact", head: true })
      .eq("property_id", pod.property_id)
      .eq("status", "reserved");
    return {
      podId: pod.id,
      propertyId: pod.property_id,
      address: property?.address ?? "—",
      city: property?.city ?? "",
      state: property?.state ?? "",
      zip: property?.zip ?? "",
      status: pod.hla_status,
      acceptanceDeadlineAt: pod.acceptance_deadline_at ?? null,
      selectionBasis: pod.selection_basis ?? null,
      buyersInPod: count ?? 0,
    };
  });

/** Pods where this agent has been selected as HLA and must respond. */
export const listMyHlaInvitations = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .handler(async ({ context }): Promise<HlaInvitation[]> => {
    const db = await admin();
    const agent = await agentFor(db, context.userId);
    if (!agent) return [];
    const { data: pods } = await db
      .from("pods")
      .select("*")
      .eq("heavy_lifting_agent_id", agent.id)
      .eq("hla_status", "pending_acceptance");
    const out: HlaInvitation[] = [];
    for (const pod of (pods ?? []) as any[]) {
      const { data: property } = await db
        .from("properties")
        .select("address, city, state, zip")
        .eq("id", pod.property_id)
        .maybeSingle();
      const { count } = await db
        .from("pod_reservations")
        .select("id", { count: "exact", head: true })
        .eq("property_id", pod.property_id)
        .eq("status", "reserved");
      out.push({
        podId: pod.id,
        propertyId: pod.property_id,
        address: property?.address ?? "—",
        city: property?.city ?? "",
        state: property?.state ?? "",
        zip: property?.zip ?? "",
        status: pod.hla_status,
        acceptanceDeadlineAt: pod.acceptance_deadline_at ?? null,
        selectionBasis: pod.selection_basis ?? null,
        buyersInPod: count ?? 0,
      });
    }
    return out;
  });

export const respondToHlaInvitation = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((input: { podId: string; choice: "accept" | "decline"; note?: string }) => input)
  .handler(async ({ data, context }): Promise<{ error?: string; ok?: boolean }> => {
    const db = await admin();
    const agent = await agentFor(db, context.userId);
    if (!agent) return { error: "Agent profile not found." };
    const { data: pod } = await db.from("pods").select("*").eq("id", data.podId).maybeSingle();
    if (!pod || pod.heavy_lifting_agent_id !== agent.id) {
      return { error: "This invitation is not addressed to you." };
    }
    if (pod.hla_status !== "pending_acceptance") {
      return { error: "This invitation is no longer open." };
    }

    const now = new Date().toISOString();
    const accepted = data.choice === "accept";

    const { chosenAgentProblem, reopenSelection } = await import("@/lib/hla-selection.server");
    if (accepted) {
      const problem = await chosenAgentProblem(db, pod);
      if (problem) return { error: `You can't accept this now: ${problem.replace(/^their/, "your").replace(/^they are/, "you are")}.` };
      // Only the invitation that is still open: the Manager may have chosen someone else a moment earlier.
      const { data: done, error } = await db
        .from("pods")
        .update({ hla_status: "accepted", accepted_at: now })
        .eq("id", pod.id)
        .eq("heavy_lifting_agent_id", agent.id)
        .eq("selection_cycle", pod.selection_cycle)
        .eq("hla_status", "pending_acceptance")
        .select("id");
      if (error) return { error: error.message };
      if (!done?.length) return { error: "This invitation is no longer open." };
      await db.from("pod_hla_selections").update({ outcome: "accepted", outcome_at: now }).eq("pod_id", pod.id).eq("cycle", pod.selection_cycle);
      await markPodRoles(db, pod);
    } else {
      // Open again for another agent of this pod.
      if (!(await reopenSelection(db, pod, "declined", now))) return { error: "This invitation is no longer open." };
      await db.from("notifications").insert({
        seller_id: null,
        message: "A Heavy Lifting Agent declined — select an alternate from the pod's eligible pool.",
        type: "hla_selection",
      });
    }

    await db.from("audit_log").insert({
      actor_id: context.userId,
      actor_type: "agent",
      action_type: accepted ? "pod.heavy_lifter_accepted" : "pod.heavy_lifter_declined",
      entity_type: "pod",
      entity_id: pod.id,
      metadata: {
        pod_id: pod.id,
        property_id: pod.property_id,
        agent_id: agent.id,
        broker_of_record_id: agent.broker_id ?? null,
        phase: pod.selection_method ?? "manual",
        selection_cycle: pod.selection_cycle,
        responded_at: now,
        note: data.note?.trim() || null,
      },
    });

    return { ok: true };
  });

/** Tag the remaining tethered Resident Agents as passive FOR THIS POD only. */
async function markPodRoles(db: Db, pod: any) {
  const { agentsInPod } = await import("@/lib/hla-selection.server");
  for (const agentId of (await agentsInPod(db, pod.property_id)).keys()) {
    const isHl = agentId === pod.heavy_lifting_agent_id;
    const { data: existing } = await db
      .from("pod_agent_roles")
      .select("id")
      .eq("pod_id", pod.id)
      .eq("agent_id", agentId)
      .maybeSingle();
    const row = {
      is_heavy_lifter: isHl,
      is_passive_resident_agent: !isHl,
      updated_at: new Date().toISOString(),
    };
    if (existing?.id) {
      await db.from("pod_agent_roles").update(row).eq("id", existing.id);
    } else {
      await db.from("pod_agent_roles").insert({ pod_id: pod.id, agent_id: agentId, ...row });
    }
  }
}

/* ------------------------------------------------------------------ */
/* Master Briefcase (unlocked only after acceptance)                   */
/* ------------------------------------------------------------------ */

export const getBriefcase = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((input: { podId: string }) => input)
  .handler(async ({ data, context }): Promise<Briefcase | { error: string }> => {
    const db = await admin();
    const agent = await agentFor(db, context.userId);
    const isManager = await requireAdmin(context.supabase, context.userId);
    if (!agent && !isManager) return { error: "Agent profile not found." };
    const { data: pod } = await db.from("pods").select("*").eq("id", data.podId).maybeSingle();
    if (!pod) return { error: "Pod not found." };
    if (!isManager && (pod.hla_status !== "accepted" || pod.heavy_lifting_agent_id !== agent!.id)) {
      return { error: "The Master Briefcase is open only to the pod's current Heavy Lifting Agent, after they accept." };
    }

    const { data: property } = await db
      .from("properties")
      .select("address, city, state, zip")
      .eq("id", pod.property_id)
      .maybeSingle();

    const { data: reservations } = await db
      .from("pod_reservations")
      .select("buyer_account_id, shares_reserved, reserved_at")
      .eq("property_id", pod.property_id)
      .eq("status", "reserved")
      .order("reserved_at", { ascending: true });

    const buyerIds = (reservations ?? []).map((r: any) => r.buyer_account_id);
    const buyerRows = new Map<string, any>();
    if (buyerIds.length) {
      // Minimal projection: no email, phone, financials or documents.
      const { data: rows } = await db
        .from("buyer_accounts")
        .select("id, primary_name, tethered_resident_agent_id")
        .in("id", buyerIds);
      const { withPropertyAgents } = await import("@/lib/property-agent.server");
      for (const r of await withPropertyAgents(db, pod.property_id, (rows ?? []) as any[])) buyerRows.set(r.id, r);
    }
    const agentIds = [...new Set([...buyerRows.values()].map((b) => b.tethered_resident_agent_id).filter(Boolean))];
    const agentNames = new Map<string, string>();
    if (agentIds.length) {
      const { data: rows } = await db.from("agents").select("id, full_name").in("id", agentIds);
      for (const r of rows ?? []) agentNames.set(r.id, r.full_name);
    }

    const buyers = (reservations ?? []).map((r: any, i: number) => {
      const b = buyerRows.get(r.buyer_account_id);
      const mine = !!agent && b?.tethered_resident_agent_id === agent.id;
      const name: string = b?.primary_name ?? "";
      const initials = name
        ? name
            .split(/\s+/)
            .map((p: string) => p[0]?.toUpperCase())
            .join(".")
        : "—";
      return {
        buyerAccountId: r.buyer_account_id,
        // Other agents' buyers stay de-identified to initials only.
        displayLabel: mine ? name || `Share ${i + 1}` : `Share ${i + 1} · ${initials}`,
        sharesReserved: r.shares_reserved ?? 1,
        reservedAt: r.reserved_at,
        tetheredAgentName: b?.tethered_resident_agent_id
          ? (agentNames.get(b.tethered_resident_agent_id) ?? null)
          : null,
        isMine: mine,
      };
    });

    const { data: roles } = await db
      .from("pod_agent_roles")
      .select("agent_id, is_passive_resident_agent")
      .eq("pod_id", pod.id)
      .eq("is_passive_resident_agent", true);
    const passiveAgents = (roles ?? []).map((r: any) => ({
      agentId: r.agent_id,
      fullName: agentNames.get(r.agent_id) ?? "Resident Agent",
    }));

    const { data: messages } = await db
      .from("pod_messages")
      .select("id, author_label, body, created_at")
      .eq("pod_id", pod.id)
      .order("created_at", { ascending: true });

    // Broker Closing Hold state — surfaced to the Heavy Lifting Agent and the
    // Manager. MONTH 4: the closing engine must block while this is active.
    let holdBrokerName: string | null = null;
    if (pod.closing_hold_placed_by) {
      const { data: b } = await db
        .from("brokers")
        .select("brokerage_name")
        .eq("id", pod.closing_hold_placed_by)
        .maybeSingle();
      holdBrokerName = b?.brokerage_name ?? null;
    }

    return {
      podId: pod.id,
      address: property?.address ?? "—",
      city: property?.city ?? "",
      state: property?.state ?? "",
      zip: property?.zip ?? "",
      closingHold: {
        active: Boolean(pod.closing_hold_active),
        reason: pod.closing_hold_reason ?? null,
        placedAt: pod.closing_hold_placed_at ?? null,
        placedByBrokerName: holdBrokerName,
        liftedAt: pod.closing_hold_lifted_at ?? null,
      },
      buyers,
      passiveAgents,
      messages: (messages ?? []).map((m: any) => ({
        id: m.id,
        authorLabel: m.author_label,
        body: m.body,
        createdAt: m.created_at,
      })),
    };
  });

export const postBriefcaseMessage = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((input: { podId: string; body: string }) => input)
  .handler(async ({ data, context }): Promise<{ error?: string; ok?: boolean }> => {
    const body = data.body.trim();
    if (!body) return { error: "Write a message first." };
    const db = await admin();
    const agent = await agentFor(db, context.userId);
    const isManager = await requireAdmin(context.supabase, context.userId);
    if (!agent && !isManager) return { error: "Agent profile not found." };
    if (!isManager) {
      // The same rule as reading it: only the agent who has accepted now, so a replaced agent can't write here.
      const { data: pod } = await db.from("pods").select("heavy_lifting_agent_id, hla_status").eq("id", data.podId).maybeSingle();
      if (pod?.hla_status !== "accepted" || pod.heavy_lifting_agent_id !== agent!.id) return { error: "Only the pod's Heavy Lifting Agent can write here." };
    }

    await db.from("pod_messages").insert({
      pod_id: data.podId,
      author_user_id: context.userId,
      author_label: isManager ? "divieight, LLC (Manager)" : agent!.full_name,
      body,
    });
    return { ok: true };
  });

/* ------------------------------------------------------------------ */
/* 3-calendar-day acceptance window sweep (manually triggerable)       */
/* ------------------------------------------------------------------ */

export async function runHlaAcceptanceSweep(db: Db): Promise<{ timedOut: number; cleared: number }> {
  const { reopenSelection, syncPods } = await import("@/lib/hla-selection.server");
  // Also opens the pods of homes with a first reservation, and clears a choice whose last buyer left, if the moment itself was missed.
  const { cleared } = await syncPods(db);
  const nowIso = new Date().toISOString();
  const { data: pods } = await db
    .from("pods")
    .select("*")
    .eq("hla_status", "pending_acceptance")
    .not("acceptance_deadline_at", "is", null)
    .lt("acceptance_deadline_at", nowIso);

  let timedOut = 0;
  for (const pod of pods ?? []) {
    const agentId = pod.heavy_lifting_agent_id;
    const { data: agent } = agentId
      ? await db.from("agents").select("id, broker_id").eq("id", agentId).maybeSingle()
      : { data: null };

    if (!(await reopenSelection(db, pod, "timed_out", nowIso))) continue;

    await db.from("notifications").insert({
      seller_id: null,
      message:
        "A Heavy Lifting Agent did not respond within 3 days — select an alternate from the pod's eligible pool.",
      type: "hla_selection",
    });

    await db.from("audit_log").insert({
      actor_id: pod.selected_by ?? pod.id,
      actor_type: "agent",
      action_type: "pod.heavy_lifter_timed_out",
      entity_type: "pod",
      entity_id: pod.id,
      metadata: {
        pod_id: pod.id,
        property_id: pod.property_id,
        agent_id: agentId,
        broker_of_record_id: agent?.broker_id ?? null,
        phase: pod.selection_method ?? "manual",
        selection_cycle: pod.selection_cycle,
        deadline_at: pod.acceptance_deadline_at,
        timed_out_at: nowIso,
      },
    });
    timedOut += 1;
  }
  return { timedOut, cleared };
}
