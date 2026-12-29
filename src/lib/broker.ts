import { supabase } from "@/integrations/supabase/client";
import { uploadProblem } from "@/lib/upload-rules";
import type { CredentialEntity } from "@/lib/credentialing";

/**
 * Broker of Record profiles, tax form copies and agent invitations.
 *
 * Money-flow scope: a broker only receives real-estate commission paid at
 * closing by the title/escrow company from sale proceeds. The Platform never
 * pays brokers and holds no bank details of theirs — no bounty, marketing or referral fee exists in this system.
 */

const db = supabase as unknown as { from: (table: string) => any };

export const TAX_FORM_TYPES = ["W-9", "W-8BEN", "W-8BEN-E"] as const;
export type TaxFormType = (typeof TAX_FORM_TYPES)[number];

export const TAX_FORM_DESCRIPTIONS: Record<TaxFormType, string> = {
  "W-9": "US person or US-registered brokerage.",
  "W-8BEN": "Non-US individual broker.",
  "W-8BEN-E": "Non-US entity / foreign brokerage.",
};

export interface BrokerRow extends CredentialEntity {
  brokerage_name: string;
  contact_name: string | null;
  email: string | null;
  phone: string | null;
  w9_or_w8_url: string | null;
  w9_or_w8_type: TaxFormType | null;
  w9_or_w8_uploaded_at: string | null;
  tax_form_verified: boolean | null;
  tax_form_verified_at: string | null;
  invited_by_agent_id: string | null;
  created_at: string;
}

/**
 * Every column the app reads. Listed one by one because the database lets nobody read the old bank columns
 * (remove-broker-bank-details.sql): asking for "*" would be refused.
 */
export const BROKER_COLUMNS =
  "id, auth_user_id, brokerage_name, contact_name, email, phone, license_number, license_state, license_verified, license_verified_at, arello_pending_since, onboarding_status, eo_insurance_url, eo_broker_affirmed, eo_expires_at, nar_cert_signed_at, nar_cert_expires_at, nar_cert_lapsed, w9_or_w8_url, w9_or_w8_type, w9_or_w8_uploaded_at, tax_form_verified, tax_form_verified_at, invited_by_agent_id, created_at";

export async function getBrokerProfile(userId: string): Promise<BrokerRow | null> {
  const { data, error } = await db
    .from("brokers")
    .select(BROKER_COLUMNS)
    .eq("auth_user_id", userId)
    .maybeSingle();
  if (error) return null;
  return (data as BrokerRow) ?? null;
}

/** A single brokerage by id (used to show an agent their Broker of Record). */
export async function getBrokerById(brokerId: string): Promise<BrokerRow | null> {
  const { data, error } = await db
    .from("brokers")
    .select(BROKER_COLUMNS)
    .eq("id", brokerId)
    .maybeSingle();
  if (error) return null;
  return (data as BrokerRow) ?? null;
}


/** Brokers available for an agent to link to, filtered by a search term. */
export async function searchBrokers(term: string): Promise<BrokerRow[]> {
  let query = db
    .from("brokers")
    .select(BROKER_COLUMNS)
    .order("brokerage_name", { ascending: true })
    .limit(20);
  if (term.trim()) query = query.ilike("brokerage_name", `%${term.trim()}%`);
  const { data, error } = await query;
  if (error) return [];
  return (data as BrokerRow[]) ?? [];
}

export interface CreateBrokerInput {
  userId: string;
  brokerageName: string;
  contactName: string;
  email: string;
  phone?: string | null;
  licenseNumber: string;
  licenseState: string;
  invitedByAgentId?: string | null;
}

export async function createBrokerProfile(input: CreateBrokerInput): Promise<{
  broker?: BrokerRow;
  error?: string;
}> {
  const existing = await getBrokerProfile(input.userId);
  if (existing) return { broker: existing };

  const { data, error } = await db
    .from("brokers")
    .insert({
      auth_user_id: input.userId,
      brokerage_name: input.brokerageName,
      contact_name: input.contactName,
      email: input.email,
      phone: input.phone ?? null,
      license_number: input.licenseNumber,
      license_state: input.licenseState,
      onboarding_status: "arello_pending",
      invited_by_agent_id: input.invitedByAgentId ?? null,
    })
    .select(BROKER_COLUMNS)
    .maybeSingle();

  if (error) return { error: error.message };
  return { broker: (data as BrokerRow) ?? undefined };
}

export function brokerRedirect(onboardingStatus: string): string {
  switch (onboardingStatus) {
    case "not_started":
    case "arello_pending":
      return "/broker/onboarding/license-check";
    case "arello_pending_retry":
    case "insurance_pending":
      return "/broker/onboarding/insurance";
    case "compliance_pending":
    case "fincen_pending":
      return "/broker/onboarding/compliance";
    case "tax_form_pending":
    case "banking_pending": // the same step's name before bank details were removed
      return "/broker/onboarding/tax-form";
    default:
      return "/broker/dashboard";
  }
}

const STATUS_LABELS: Record<string, string> = {
  not_started: "Not started",
  arello_pending: "License check pending",
  arello_pending_retry: "License check pending",
  insurance_pending: "Insurance pending",
  compliance_pending: "Acknowledgments pending",
  fincen_pending: "Acknowledgments pending",
  tax_form_pending: "Tax form pending",
  banking_pending: "Tax form pending",
  active: "Active",
};
/** An onboarding status in words. */
export const brokerStatusLabel = (status: string | null | undefined): string => (status ? (STATUS_LABELS[status] ?? status.replace(/_/g, " ")) : "—");

/* ------------------------------------------------------------------ */
/* Tax form copies                                                     */
/* ------------------------------------------------------------------ */

export const BROKER_DOCS_BUCKET = "agent-documents";

export async function uploadTaxForm(
  authUserId: string,
  file: File,
): Promise<{ path?: string; error?: string }> {
  const problem = uploadProblem(file, "compliance");
  if (problem) return { error: problem };
  const ext = file.name.split(".").pop()?.toLowerCase() ?? "pdf";
  const path = `${authUserId}/tax-form-${Date.now()}.${ext}`;
  const { error } = await supabase.storage
    .from(BROKER_DOCS_BUCKET)
    .upload(path, file, { upsert: true, contentType: file.type || undefined });
  if (error) return { error: error.message };
  return { path };
}

/** Keeps the broker's own signed form (the uploaded copy) with their record. The payment gate reads the validated form, not this. */
export async function saveTaxFormCopy(brokerId: string, formType: TaxFormType, path: string): Promise<{ error?: string }> {
  const { error } = await db.from("brokers").update({ w9_or_w8_type: formType, w9_or_w8_url: path, w9_or_w8_uploaded_at: new Date().toISOString() }).eq("id", brokerId);
  return error ? { error: error.message } : {};
}

/**
 * Finish onboarding: activate the broker and link the inviting agent, so the
 * agent's Broker of Record is set for commission routing at closing.
 */
export async function completeBrokerOnboarding(
  broker: BrokerRow,
): Promise<{ error?: string }> {
  const { error } = await db
    .from("brokers")
    .update({ onboarding_status: "active" })
    .eq("id", broker.id);
  if (error) return { error: error.message };

  if (broker.invited_by_agent_id) {
    await db
      .from("agents")
      .update({ broker_id: broker.id })
      .eq("id", broker.invited_by_agent_id);
  }

  await db
    .from("broker_invitations")
    .update({
      status: "accepted",
      accepted_broker_id: broker.id,
      accepted_at: new Date().toISOString(),
    })
    .eq("invited_email", broker.email ?? "")
    .eq("status", "pending");

  return {};
}

/* ------------------------------------------------------------------ */
/* Invitations                                                         */
/* ------------------------------------------------------------------ */

export interface BrokerInvitationRow {
  id: string;
  invited_email: string;
  invited_brokerage_name: string | null;
  invited_contact_name: string | null;
  invited_by_agent_id: string | null;
  status: "pending" | "accepted" | "expired" | "cancelled";
  created_at: string;
}

export async function createBrokerInvitation(input: {
  agentId: string;
  email: string;
  brokerageName: string;
  contactName?: string;
}): Promise<{ invitation?: BrokerInvitationRow; error?: string }> {
  const { data, error } = await db
    .from("broker_invitations")
    .insert({
      invited_email: input.email.trim().toLowerCase(),
      invited_brokerage_name: input.brokerageName,
      invited_contact_name: input.contactName ?? null,
      invited_by_agent_id: input.agentId,
      status: "pending",
    })
    .select("*")
    .maybeSingle();
  if (error) return { error: error.message };
  return { invitation: (data as BrokerInvitationRow) ?? undefined };
}

export async function getInvitation(id: string): Promise<BrokerInvitationRow | null> {
  const { data, error } = await db
    .from("broker_invitations")
    .select("*")
    .eq("id", id)
    .maybeSingle();
  if (error) return null;
  return (data as BrokerInvitationRow) ?? null;
}

export async function listAgentInvitations(agentId: string): Promise<BrokerInvitationRow[]> {
  const { data, error } = await db
    .from("broker_invitations")
    .select("*")
    .eq("invited_by_agent_id", agentId)
    .order("created_at", { ascending: false });
  if (error) return [];
  return (data as BrokerInvitationRow[]) ?? [];
}

/** Link an agent to an already-onboarded broker. */
export async function linkAgentToBroker(
  agentId: string,
  brokerId: string,
): Promise<{ error?: string }> {
  const { error } = await db
    .from("agents")
    .update({
      broker_id: brokerId,
      onboarding_status: "active",
      relationship_status: "active",
      relationship_verified_at: new Date().toISOString(),
      transactions_held: false,
    })
    .eq("id", agentId);
  if (error) return { error: error.message };
  return {};
}

export function invitationLink(invitationId: string): string {
  const origin = typeof window !== "undefined" ? window.location.origin : "";
  return `${origin}/broker/register?invite=${invitationId}`;
}
