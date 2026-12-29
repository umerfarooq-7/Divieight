/**
 * Choosing the Heavy Lifting Agent (PRA v16, 9.2: the Manager chooses, the agent accepts).
 *
 * The choice opens with the first reservation of a buyer who has a Resident Agent, and can change until all eight shares are taken (shares the seller
 * keeps count). At eight, an agent who has accepted is final, unless they can no longer act. The database holds the same rules (hla-early-selection.sql).
 * Every write is conditional on the row that was read, so of two people acting at the same moment one wins and the other is told.
 */
import { formatMarkets } from "@/lib/markets";
import { eoBlocksNewWork } from "@/lib/eo-expiry";
import { FINAL_CHOICE_TEXT, HLA_ACCEPTANCE_WINDOW_DAYS, type EligibleAgent, type UnavailableAgent } from "@/lib/hla";
import { podShares, type PodShares } from "@/lib/pod-shares.server";

type Db = { from: (t: string) => any };

/** Homes where a choice can still matter: not yet closed. */
const OPEN_STATUSES = ["forming", "system_lock", "closing_ready"];
const CHANGED_MEANWHILE = "Someone else just changed this. Reload the page to see the current choice.";
const chosen = (pod: any) => Boolean(pod?.heavy_lifting_agent_id) && (pod.hla_status === "pending_acceptance" || pod.hla_status === "accepted");

/** The pod with no agent chosen. The cycle number stays, so the history goes on from it. */
const OPEN_AGAIN = {
  hla_status: "awaiting_selection",
  heavy_lifting_agent_id: null,
  selection_method: null,
  selected_by: null,
  selected_at: null,
  selection_basis: null,
  acceptance_deadline_at: null,
  accepted_at: null,
};

async function homeLabel(db: Db, propertyId: string) {
  const { data: p } = await db.from("properties").select("address, city, state").eq("id", propertyId).maybeSingle();
  return p ? [p.address, p.city, p.state].filter(Boolean).join(", ") : "this home";
}

const tellAdmins = (db: Db, message: string) => db.from("notifications").insert({ seller_id: null, message, type: "hla_selection" });

/** How many buyers with an active reservation each Resident Agent has in this home. The agent is the buyer's agent on THIS property. */
export async function agentsInPod(db: Db, propertyId: string): Promise<Map<string, number>> {
  const { data: reservations } = await db.from("pod_reservations").select("buyer_account_id").eq("property_id", propertyId).eq("status", "reserved");
  const buyerIds = [...new Set(((reservations ?? []) as Array<{ buyer_account_id: string }>).map((r) => r.buyer_account_id))];
  const counts = new Map<string, number>();
  if (buyerIds.length === 0) return counts;
  const { data: rows } = await db.from("buyer_accounts").select("id, tethered_resident_agent_id").in("id", buyerIds);
  const { withPropertyAgents } = await import("@/lib/property-agent.server");
  for (const b of await withPropertyAgents(db, propertyId, (rows ?? []) as any[]))
    if (b.tethered_resident_agent_id) counts.set(b.tethered_resident_agent_id, (counts.get(b.tethered_resident_agent_id) ?? 0) + 1);
  return counts;
}

/** Why this agent can't act as Heavy Lifting Agent anywhere, or null. The same reasons are in hla_agent_can_act() in the database. */
export function agentStandingProblem(agent: any): string | null {
  if (!agent) return "the agent is no longer on the platform";
  if (eoBlocksNewWork(agent)) return "their insurance (E&O) has lapsed";
  if (agent.license_verified === false) return "their license is not verified";
  if (agent.relationship_status && agent.relationship_status !== "active") return "they are no longer active with a broker";
  return null;
}

/** Why the chosen agent can no longer act in this pod, or null. */
export async function chosenAgentProblem(db: Db, pod: any): Promise<string | null> {
  if (!pod.heavy_lifting_agent_id) return "the agent is no longer on the platform";
  const { data: agent } = await db
    .from("agents")
    .select("id, eo_lapsed, eo_expires_at, license_verified, relationship_status")
    .eq("id", pod.heavy_lifting_agent_id)
    .maybeSingle();
  return agentStandingProblem(agent) ?? ((await agentsInPod(db, pod.property_id)).has(pod.heavy_lifting_agent_id) ? null : "their last buyer has left this home");
}

export interface SelectionState {
  shares: PodShares;
  /** An agent is chosen, waiting or accepted. */
  chosen: boolean;
  /** Eight shares, accepted, and able to act: nobody can change it. */
  final: boolean;
  problem: string | null;
}

export async function selectionState(db: Db, pod: any): Promise<SelectionState> {
  const shares = await podShares(db, pod.property_id);
  const isChosen = chosen(pod) || pod.hla_status === "accepted";
  const problem = isChosen ? await chosenAgentProblem(db, pod) : null;
  return { shares, chosen: isChosen, problem, final: shares.full && pod.hla_status === "accepted" && !problem };
}

/**
 * Eligible pool: EXCLUSIVELY the Resident Agents of buyers holding an active reservation in this home now. Mirrored by a database trigger.
 *
 * Its size is the real number of distinct agents, never assumed to be eight: one agent may represent several buyers, and shares a seller keeps have none.
 * An agent of this pod who can't act is listed apart, with the reason.
 */
export async function eligiblePool(db: Db, propertyId: string): Promise<{ eligible: EligibleAgent[]; unavailable: UnavailableAgent[] }> {
  const counts = await agentsInPod(db, propertyId);
  if (counts.size === 0) return { eligible: [], unavailable: [] };

  const { data } = await db
    .from("agents")
    .select("id, full_name, license_state, markets, created_at, broker_id, eo_lapsed, eo_expires_at, license_verified, relationship_status")
    .in("id", [...counts.keys()]);
  const agents = (data ?? []) as any[];

  const brokerIds = agents.map((a) => a.broker_id).filter(Boolean);
  const brokerNames = new Map<string, string>();
  if (brokerIds.length) {
    const { data: brokers } = await db.from("brokers").select("id, brokerage_name").in("id", brokerIds);
    for (const b of brokers ?? []) brokerNames.set(b.id, b.brokerage_name);
  }

  // Informational only in Phase 1: never used in a scoring formula.
  const closed = new Map<string, number>();
  const { data: closedRows } = await db.from("pods").select("heavy_lifting_agent_id").eq("hla_status", "accepted").in("heavy_lifting_agent_id", [...counts.keys()]);
  for (const r of closedRows ?? []) if (r.heavy_lifting_agent_id) closed.set(r.heavy_lifting_agent_id, (closed.get(r.heavy_lifting_agent_id) ?? 0) + 1);

  const now = Date.now();
  return {
    eligible: agents
      .filter((a) => !agentStandingProblem(a))
      .map((a) => ({
        agentId: a.id,
        fullName: a.full_name,
        licenseState: a.license_state ?? "—",
        serviceArea: formatMarkets(a.markets),
        joinedAt: a.created_at,
        tenureDays: Math.max(0, Math.floor((now - new Date(a.created_at).getTime()) / 86_400_000)),
        closedTransactions: closed.get(a.id) ?? 0,
        brokerageName: a.broker_id ? (brokerNames.get(a.broker_id) ?? null) : null,
        buyersInPod: counts.get(a.id) ?? 0,
      })),
    unavailable: agents.flatMap((a) => {
      const why = agentStandingProblem(a);
      return why ? [{ agentId: a.id as string, fullName: a.full_name as string, why }] : [];
    }),
  };
}

/** The pod row, made as soon as one buyer with a Resident Agent holds a reservation. The Manager is told once. */
export async function ensurePod(db: Db, propertyId: string): Promise<any | null> {
  const read = async () => (await db.from("pods").select("*").eq("property_id", propertyId).maybeSingle()).data ?? null;
  const existing = await read();
  if (existing) return existing;
  const { data: p } = await db.from("properties").select("listing_status").eq("id", propertyId).maybeSingle();
  if (!p || !OPEN_STATUSES.includes(p.listing_status)) return null;
  if ((await agentsInPod(db, propertyId)).size === 0) return null;
  const { data: created } = await db.from("pods").insert({ property_id: propertyId, hla_status: "awaiting_selection" }).select("*").maybeSingle();
  // property_id is unique: if someone else made it a moment earlier, theirs is used and they told the Manager.
  if (!created) return read();
  const { filled } = await podShares(db, propertyId);
  await tellAdmins(db, `${await homeLabel(db, propertyId)} has a reservation (${filled} of 8 shares). You can choose its Heavy Lifting Agent now.`);
  return created;
}

/** Every home with a reservation has its pod, and no pod keeps an agent whose last buyer has left. */
export async function syncPods(db: Db) {
  const { data: rows } = await db.from("pod_reservations").select("property_id").eq("status", "reserved");
  const { data: pods } = await db.from("pods").select("property_id, hla_status, heavy_lifting_agent_id");
  const have = new Set(((pods ?? []) as Array<{ property_id: string }>).map((p) => p.property_id));
  for (const id of new Set(((rows ?? []) as Array<{ property_id: string }>).map((r) => r.property_id))) if (!have.has(id)) await ensurePod(db, id);
  let cleared = 0;
  for (const p of (pods ?? []) as any[]) if (chosen(p) && (await clearIfNoBuyerLeft(db, p.property_id))) cleared += 1;
  return { cleared };
}

/** After a share is reserved: the pod opens, and at eight the Manager hears when nobody has accepted yet. */
export async function afterShareReserved(db: Db, propertyId: string) {
  const pod = await ensurePod(db, propertyId);
  if (!pod || pod.hla_status === "accepted" || !(await podShares(db, propertyId)).full) return;
  await tellAdmins(
    db,
    `All eight shares of ${await homeLabel(db, propertyId)} are reserved, and ${pod.hla_status === "pending_acceptance" ? "the chosen Heavy Lifting Agent has not answered yet" : "no Heavy Lifting Agent is chosen yet"}.`,
  );
}

/** Closes one choice in the history. What was recorded about it stays; only its end is added. */
async function endCycle(db: Db, pod: any, how: "replaced" | "cleared" | "declined" | "timed_out", reason: string | null, now: string) {
  // An invitation nobody had answered gets its outcome here. An acceptance stays recorded as an acceptance.
  const outcome = pod.hla_status === "pending_acceptance" ? { outcome: how, outcome_at: now } : {};
  const save = (patch: Record<string, unknown>) => db.from("pod_hla_selections").update(patch).eq("pod_id", pod.id).eq("cycle", pod.selection_cycle);
  let { error } = await save({ ...outcome, ended_at: now, ended_how: how, ended_reason: reason });
  // Before hla-early-selection.sql is run the end columns don't exist: declining an invitation still works.
  if (error && /ended_/.test(error.message) && "outcome" in outcome) ({ error } = await save(outcome));
  if (error) throw new Error(error.message);
}

/** The earlier agent is no longer the Heavy Lifting Agent of this pod: their role goes back to passive, and they are told. */
async function release(db: Db, pod: any, message: string) {
  if (!pod.heavy_lifting_agent_id) return;
  const stillHere = (await agentsInPod(db, pod.property_id)).has(pod.heavy_lifting_agent_id);
  await db
    .from("pod_agent_roles")
    .update({ is_heavy_lifter: false, is_passive_resident_agent: stillHere, updated_at: new Date().toISOString() })
    .eq("pod_id", pod.id)
    .eq("agent_id", pod.heavy_lifting_agent_id);
  const { data: agent } = await db.from("agents").select("auth_user_id").eq("id", pod.heavy_lifting_agent_id).maybeSingle();
  if (agent?.auth_user_id)
    await db.from("notifications").insert({ seller_id: agent.auth_user_id, message: stillHere ? `${message} You still represent your buyers there.` : message, type: "hla_invitation" });
}

/** The chosen agent's last buyer left before the pod was full: the choice is cleared, and the Manager and the agent are told. */
export async function clearIfNoBuyerLeft(db: Db, propertyId: string, actorId: string | null = null): Promise<boolean> {
  const { data: pod } = await db.from("pods").select("*").eq("property_id", propertyId).maybeSingle();
  if (!chosen(pod)) return false;
  if ((await agentsInPod(db, propertyId)).has(pod.heavy_lifting_agent_id)) return false;
  // At eight shares the Manager decides, with a reason.
  if ((await podShares(db, propertyId)).full) return false;

  const now = new Date().toISOString();
  const { data: done, error } = await db
    .from("pods")
    .update(OPEN_AGAIN)
    .eq("id", pod.id)
    .eq("selection_cycle", pod.selection_cycle)
    .eq("hla_status", pod.hla_status)
    .eq("heavy_lifting_agent_id", pod.heavy_lifting_agent_id)
    .select("id");
  if (error) throw new Error(error.message);
  if (!done?.length) return false;

  await endCycle(db, pod, "cleared", "Their last buyer left this home.", now);
  const home = await homeLabel(db, propertyId);
  await release(db, pod, `You are no longer the Heavy Lifting Agent for ${home}, because none of your buyers holds a share there now.`);
  await tellAdmins(db, `The Heavy Lifting Agent for ${home} was cleared: their last buyer left. Choose another agent.`);
  await db.from("audit_log").insert({
    actor_id: actorId,
    actor_type: "system",
    action_type: "pod.heavy_lifter_cleared",
    entity_type: "pod",
    entity_id: pod.id,
    metadata: { pod_id: pod.id, property_id: propertyId, agent_id: pod.heavy_lifting_agent_id, selection_cycle: pod.selection_cycle, was: pod.hla_status, reason: "last_buyer_left" },
  });
  return true;
}

/** The Manager chooses, or changes the choice. */
export async function chooseHeavyLifter(db: Db, actorId: string, input: { podId: string; agentId: string; basis?: string | null }): Promise<{ error?: string; ok?: boolean }> {
  const { data: pod } = await db.from("pods").select("*").eq("id", input.podId).maybeSingle();
  if (!pod) return { error: "Pod not found." };
  const basis = input.basis?.trim() || null;
  const state = await selectionState(db, pod);
  if (state.final) return { error: `${FINAL_CHOICE_TEXT}. The Heavy Lifting Agent can't be changed.` };
  if (state.chosen && pod.heavy_lifting_agent_id === input.agentId) return { error: "This agent is already chosen." };
  if (state.chosen && !basis) return { error: "Write the reason for this change." };

  // The database trigger repeats this.
  const { eligible, unavailable } = await eligiblePool(db, pod.property_id);
  const cannot = unavailable.find((a) => a.agentId === input.agentId);
  if (cannot) return { error: `This agent can't be chosen: ${cannot.why}.` };
  if (!eligible.some((a) => a.agentId === input.agentId)) return { error: "That agent does not represent a buyer in this pod." };
  const { data: agent } = await db.from("agents").select("id, auth_user_id, full_name, broker_id").eq("id", input.agentId).maybeSingle();
  if (!agent) return { error: "Agent not found." };

  const now = new Date();
  const cycle = (pod.selection_cycle ?? 0) + 1;
  // Only if nothing changed since it was read: one of two people choosing at the same moment wins.
  const { data: won, error } = await db
    .from("pods")
    .update({
      heavy_lifting_agent_id: agent.id,
      selection_method: "manual",
      selected_by: actorId,
      selected_at: now.toISOString(),
      selection_basis: basis,
      hla_status: "pending_acceptance",
      acceptance_deadline_at: new Date(now.getTime() + HLA_ACCEPTANCE_WINDOW_DAYS * 86_400_000).toISOString(),
      accepted_at: null,
      declined_at: null,
      selection_cycle: cycle,
    })
    .eq("id", pod.id)
    .eq("selection_cycle", pod.selection_cycle ?? 0)
    .eq("hla_status", pod.hla_status)
    .select("id");
  if (error) {
    if (/HLA_FINAL/.test(error.message)) return { error: `${FINAL_CHOICE_TEXT}. The Heavy Lifting Agent can't be changed.` };
    return { error: error.message };
  }
  if (!won?.length) return { error: CHANGED_MEANWHILE };

  // A new cycle each time: the earlier ones stay as they were.
  const { error: logError } = await db.from("pod_hla_selections").insert({
    pod_id: pod.id,
    cycle,
    property_id: pod.property_id,
    agent_id: agent.id,
    broker_id: agent.broker_id ?? null,
    selection_method: "manual",
    selected_by: actorId,
    selection_basis: basis,
    selected_at: now.toISOString(),
    outcome: "pending_acceptance",
  });
  if (logError) throw new Error(logError.message);

  const home = await homeLabel(db, pod.property_id);
  if (state.chosen) {
    await endCycle(db, pod, "replaced", basis, now.toISOString());
    await release(db, pod, `The Manager chose another Heavy Lifting Agent for ${home}. Your ${pod.hla_status === "accepted" ? "role as Heavy Lifting Agent there has ended" : "invitation is closed"}.`);
  }
  await db.from("notifications").insert({
    seller_id: agent.auth_user_id,
    message: `You have been selected as Heavy Lifting Agent for ${home}. Accept or decline within ${HLA_ACCEPTANCE_WINDOW_DAYS} days.`,
    type: "hla_invitation",
  });
  await db.from("audit_log").insert({
    actor_id: actorId,
    actor_type: "admin",
    action_type: state.chosen ? "pod.heavy_lifter_replaced" : cycle > 1 ? "pod.heavy_lifter_reselected" : "pod.heavy_lifter_selected",
    entity_type: "pod",
    entity_id: pod.id,
    metadata: {
      pod_id: pod.id,
      property_id: pod.property_id,
      agent_id: agent.id,
      broker_of_record_id: agent.broker_id ?? null,
      phase: "manual",
      selection_cycle: cycle,
      selected_by: actorId,
      basis,
      selected_at: now.toISOString(),
      shares_filled: state.shares.filled,
      ...(state.chosen ? { replaced_agent_id: pod.heavy_lifting_agent_id, replaced_was: pod.hla_status, replaced_problem: state.problem } : {}),
    },
  });
  return { ok: true };
}

/** An invitation that ended without an acceptance: declined by the agent, or not answered in time. */
export async function reopenSelection(db: Db, pod: any, how: "declined" | "timed_out", now: string): Promise<boolean> {
  const { data: done, error } = await db
    .from("pods")
    .update({ ...OPEN_AGAIN, declined_at: now })
    .eq("id", pod.id)
    .eq("selection_cycle", pod.selection_cycle)
    .eq("hla_status", "pending_acceptance")
    .select("id");
  if (error) throw new Error(error.message);
  if (!done?.length) return false;
  await endCycle(db, pod, how, null, now);
  return true;
}

/** Offers, commission proposals and the closing need all eight shares and an agent who has accepted. Null when both are there. */
export async function fullPodBlocker(db: Db, propertyId: string): Promise<string | null> {
  const { filled, full } = await podShares(db, propertyId);
  const { data: pod } = await db.from("pods").select("heavy_lifting_agent_id, hla_status").eq("property_id", propertyId).maybeSingle();
  const accepted = pod?.hla_status === "accepted" && Boolean(pod.heavy_lifting_agent_id);
  if (full && accepted) return null;
  const waiting = [full ? null : `all eight shares to be reserved (${filled} of 8 now)`, accepted ? null : "a Heavy Lifting Agent who has accepted"].filter(Boolean);
  return `Not ready yet: waiting for ${waiting.join(" and ")}.`;
}
