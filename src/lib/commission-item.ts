/**
 * Itemized commission authorization — shared constants and pure helpers.
 *
 * A buyer-side commission provision inside an offer, counter-offer, revision or
 * final Real Estate Purchase Agreement is ALWAYS its own discrete authorization
 * item. Authorizing the instrument never authorizes the commission provision:
 * they are two separate affirmative acts, captured separately.
 *
 * Manager's Restraint: the provision is proposed by the Heavy Lifting Agent and
 * reviewed by each Member's tethered Resident Agent. divieight, LLC as Manager
 * only presents it for authorization and executes the authorized instrument —
 * it never originates, negotiates, prices, or advises upon it.
 */

/** The highest buyer-side commission an agent may propose (PRA 7.5 and 9.4, Listing Agreement 8.3). The database holds the same number: commission-cap.sql. */
export const MAX_BUYER_SIDE_COMMISSION_PERCENT = 3;
export const COMMISSION_CAP_MESSAGE = `The buyer-side commission can't be more than ${MAX_BUYER_SIDE_COMMISSION_PERCENT}%.`;

/** The rate as proposed: a number from 0 to the maximum. Anything else is refused, with the reason. */
export function checkCommissionRate(rate: unknown): number {
  if (typeof rate !== "number" || !Number.isFinite(rate) || rate < 0) throw new Error("Enter the buyer-side commission rate as a percentage, 0 or more.");
  if (rate > MAX_BUYER_SIDE_COMMISSION_PERCENT) throw new Error(COMMISSION_CAP_MESSAGE);
  return rate;
}

/** member_at_closing is no longer offered: it only labels rows from before the rule. */
export const COMMISSION_FUNDING_SOURCES = [
  {
    value: "proceeds_at_closing",
    label: "Paid from sale proceeds at closing",
    memberSentence:
      "It is paid from the seller's proceeds at closing.",
  },
  {
    value: "member_at_closing",
    label: "Earlier funding choice, no longer used",
    memberSentence:
      "This provision used an earlier funding choice that is no longer allowed. The Heavy Lifting Agent must propose it again.",
  },
] as const;

export type CommissionFundingSource = (typeof COMMISSION_FUNDING_SOURCES)[number]["value"];

export function fundingSourceLabel(value: CommissionFundingSource | string): string {
  return COMMISSION_FUNDING_SOURCES.find((f) => f.value === value)?.label ?? String(value);
}

export function fundingSourceSentence(value: CommissionFundingSource | string): string {
  return (
    COMMISSION_FUNDING_SOURCES.find((f) => f.value === value)?.memberSentence ??
    "This provision does not state how the amount is funded."
  );
}

/** PRA Sections 7.5 and 9.4. */
export const COMMISSION_PAID_BY_SELLER_TEXT =
  "The buyer-side commission is paid from the seller's proceeds at closing. You do not fund it, and it is not part of your Closing Funds Notice (Section 7.5 of your Priority Reservation Agreement).";

/** A provision nobody may authorize any more: above the maximum, or not paid from the seller's proceeds. The Heavy Lifting Agent proposes it again. */
export const needsNewProposal = (item: { status: string; rate_percent: number; funding_source: string }): boolean =>
  item.status !== "authorized" && (Number(item.rate_percent) > MAX_BUYER_SIDE_COMMISSION_PERCENT || item.funding_source !== "proceeds_at_closing");
export const PROPOSE_AGAIN_TEXT = `This commission provision can't be authorized as it stands. The maximum is ${MAX_BUYER_SIDE_COMMISSION_PERCENT}%, paid from the seller's proceeds. The Heavy Lifting Agent must propose it again.`;

export const COMMISSION_CONFIRMATION_TEXT =
  "I expressly authorize this buyer-side commission provision, as a separate act from my authorization of the instrument itself.";

export const COMMISSION_DECLINE_TEXT =
  "I decline this buyer-side commission provision. Declining is not a Default under Section 8 of the Priority Reservation Agreement; the matter returns to my Resident Agent and the Heavy Lifting Agent for resolution.";

export const COMMISSION_PROPOSER_NOTE =
  "This provision is proposed by the Heavy Lifting Agent and reviewed by your tethered Resident Agent. divieight, LLC as Manager presents it for your authorization and, once authorized, executes the resulting instrument. The Manager does not set, negotiate, or advise on these terms.";

export const COMMISSION_DECLINE_NOT_DEFAULT =
  "Declining this commission provision is explicitly NOT a Default under Section 8 of the Priority Reservation Agreement.";

export interface CommissionItemRow {
  id: string;
  request_id: string;
  proposed_by_agent_id: string | null;
  rate_percent: number;
  funding_source: CommissionFundingSource;
  provision_text: string;
  share_price_cents: number;
  per_share_amount_cents: number;
  instrument_hash: string;
  status: "proposed" | "authorized" | "declined";
  created_at: string;
  updated_at: string | null;
}

export interface CommissionResponseRow {
  id: string;
  item_id: string;
  account_member_id: string;
  decision: "confirmed" | "declined";
  signed_name: string;
  secondary_verification_method: string;
  responded_at: string;
}

/** One-eighth of the listing price, in cents — the frozen per-share basis. */
export function perShareBasisCents(listingPrice: number | null | undefined): number {
  return Math.round(((listingPrice ?? 0) * 100) / 8);
}

/** Dollar amount of the provision attributable to a single 1/8th share. */
export function perShareCommissionCents(listingPrice: number | null | undefined, ratePercent: number): number {
  return Math.round((perShareBasisCents(listingPrice) * ratePercent) / 100);
}

export function formatCents(cents: number): string {
  return (cents / 100).toLocaleString(undefined, {
    style: "currency",
    currency: "USD",
    maximumFractionDigits: 2,
  });
}

export function formatRate(rate: number): string {
  return `${Number(rate).toFixed(2).replace(/\.00$/, "")}%`;
}

/**
 * The exact plain-language text presented to a Preferred Member. It stands on
 * its own and references no other document.
 */
export function commissionStatement(item: {
  rate_percent: number;
  funding_source: CommissionFundingSource | string;
  per_share_amount_cents: number;
  provision_text: string;
}): string {
  return [
    `Buyer-side commission attributable to your 1/8th share: ${formatRate(item.rate_percent)} of your share price, which is ${formatCents(item.per_share_amount_cents)}.`,
    item.funding_source === "proceeds_at_closing" ? "" : fundingSourceSentence(item.funding_source),
    COMMISSION_PAID_BY_SELLER_TEXT,
    item.provision_text?.trim() ? `Provision as proposed: ${item.provision_text.trim()}` : "",
  ]
    .filter(Boolean)
    .join("\n\n");
}

/** Stable hash of the instrument version the provision belonged to. */
export function instrumentHash(input: {
  requestId: string;
  terms: Record<string, string>;
  ratePercent: number;
  fundingSource: string;
  provisionText: string;
}): string {
  const canonical = [
    input.requestId,
    Object.keys(input.terms ?? {})
      .sort()
      .map((k) => `${k}=${input.terms[k]}`)
      .join("|"),
    `rate=${input.ratePercent}`,
    `funding=${input.fundingSource}`,
    input.provisionText.trim(),
  ].join("~");
  let h = 5381;
  for (let i = 0; i < canonical.length; i++)
    h = ((h << 5) + h + canonical.charCodeAt(i)) & 0xffffffff;
  return `djb2_${(h >>> 0).toString(16)}_${canonical.length}`;
}

export interface CommissionItemState {
  outstanding: string[];
  confirmed: string[];
  declined: string[];
  complete: boolean;
  anyDeclined: boolean;
}

export function commissionItemState(
  responses: CommissionResponseRow[],
  memberIds: string[],
): CommissionItemState {
  const confirmed = responses.filter((r) => r.decision === "confirmed").map((r) => r.account_member_id);
  const declined = responses.filter((r) => r.decision === "declined").map((r) => r.account_member_id);
  const answered = new Set([...confirmed, ...declined]);
  const outstanding = memberIds.filter((id) => !answered.has(id));
  return {
    outstanding,
    confirmed,
    declined,
    complete: memberIds.length > 0 && outstanding.length === 0,
    anyDeclined: declined.length > 0,
  };
}
