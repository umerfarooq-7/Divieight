/**
 * Distributions (shared and pure): the split, the status words, the notice text, and the checks on a payment the Manager records.
 * The database (distributions.sql, record-distributions.sql) does the real work and re-checks every line. divieight never moves money: the
 * Manager pays owners from the LLC's own bank account and records each payment.
 */
import { expenseMoney, fromCents, percentsProblem, splitByPercents, splitProRata, toCents, type SplitHolder, type SplitLine } from "@/lib/expenses";

export type DistributionStatus = "draft" | "authorized" | "partly_paid" | "paid" | "voided" | "executed" | "failed" | "posted";
export type PaymentStatus = "pending" | "held" | "processing" | "sent" | "failed" | "cancelled";
export type SplitMethod = "pro_rata" | "oa_override";

export const DISTRIBUTION_STATUS_LABELS: Record<DistributionStatus, string> = {
  draft: "Draft",
  authorized: "Authorized",
  partly_paid: "Partly paid",
  paid: "Paid",
  voided: "Voided",
  // Only on distributions made before payments were recorded by hand.
  executed: "Executed",
  failed: "Failed: nothing was posted",
  posted: "Notice posted",
};

/** A payment as people see it. "held", "processing" and "failed" exist only on old distributions: none of those was paid. */
export const PAYMENT_STATUS_LABELS: Record<PaymentStatus, string> = {
  pending: "Not paid yet",
  held: "Not paid yet",
  processing: "Not paid yet",
  failed: "Not paid yet",
  sent: "Paid",
  cancelled: "Cancelled",
};
export const isUnpaid = (s: PaymentStatus) => s === "pending" || s === "held" || s === "processing" || s === "failed";

export type PaymentMethod = "check" | "ach" | "wire" | "other";
export const PAYMENT_METHOD_LABELS: Record<PaymentMethod, string> = { check: "Check", ach: "ACH", wire: "Wire", other: "Other" };

/** A problem with what the Manager typed about a payment, or null. The database checks it all again. */
export function paymentRecordProblem(p: { paidOn: string; method: string; reference: string; today: string }): string | null {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(p.paidOn)) return "Enter the date it was paid.";
  if (p.paidOn > p.today) return "The date paid can't be in the future.";
  if (!Object.hasOwn(PAYMENT_METHOD_LABELS, p.method)) return "The method is check, ACH, wire or other.";
  if (!p.reference.trim()) return "Enter the reference: the check number or the bank's reference.";
  return null;
}

/** ASSUMPTION (shown on the launch readiness page): until the Operating Agreement or the Manager sets one, every property keeps this much in Cash. */
export const DEFAULT_MINIMUM_RESERVE_CENTS = 100_000;
export const MINIMUM_RESERVE_ASSUMPTION = `ASSUMPTION: the minimum cash reserve a property keeps before it distributes is a placeholder (${expenseMoney(fromCents(DEFAULT_MINIMUM_RESERVE_CENTS))}). The Manager sets the real figure for each property.`;

export const DISTRIBUTION_RULES_TEXT =
  "Distributable cash is the Cash balance in the books, minus the property's minimum reserve, minus what authorized distributions still owe. A distribution above it is refused. The split uses the owners on the record date, rounded down to the cent with the leftover cents to rank 1. Neither the Retention Lock nor an overdue expense stops a distribution.";

export interface DistributionInput {
  totalCents: number;
  holders: SplitHolder[];
  method: SplitMethod;
  percents?: Record<string, number>;
}

/** The split of a distribution, in order of rank. Pro rata to shares, or the override's percentages; the cents rule is Prompt 8's. */
export function splitDistribution(input: DistributionInput): SplitLine[] {
  const total = fromCents(input.totalCents);
  if (input.method === "oa_override") return splitByPercents(total, input.holders, input.percents ?? {});
  return splitProRata(total, input.holders);
}

export { percentsProblem, toCents, fromCents };

/** A problem with a distribution's headline numbers, or null. */
export function distributionProblem(p: { totalCents: number; distributableCents: number; recordDate: string; today: string; reason: string }): string | null {
  if (!Number.isInteger(p.totalCents) || p.totalCents <= 0) return "The total must be above zero, with at most two decimal places.";
  if (!p.reason.trim()) return "Say why this distribution is being made.";
  if (!/^\d{4}-\d{2}-\d{2}$/.test(p.recordDate)) return "Enter a valid record date.";
  if (p.recordDate > p.today) return "The record date can't be in the future.";
  if (p.totalCents > Math.max(p.distributableCents, 0)) return `That is more than the distributable cash (${expenseMoney(fromCents(Math.max(p.distributableCents, 0)))}).`;
  return null;
}

/** The notice each owner gets, made from the distribution record (never typed by hand). */
export function distributionNoticeText(d: { totalCents: number; recordDate: string; reason: string | null; status: DistributionStatus }, line: { amountCents: number; shares: number }): string {
  const own = `Your amount is ${expenseMoney(fromCents(line.amountCents))} (${line.shares} ${line.shares === 1 ? "share" : "shares"}).`;
  const base = `A distribution of ${expenseMoney(fromCents(d.totalCents))} was authorized for record date ${d.recordDate}. ${own}`;
  const why = d.reason ? ` Reason: ${d.reason}.` : "";
  return `${base}${why} The Manager pays it from the LLC's bank account. The date it was paid shows under your distributions once it is recorded.`;
}

export const paidNoticeText = (amountCents: number, recordDate: string, paidOn: string, method: PaymentMethod) =>
  `Your distribution of ${expenseMoney(fromCents(amountCents))} (record date ${recordDate}) was recorded as paid on ${paidOn}${method === "other" ? "" : ` by ${method === "ach" ? "ACH" : method}`}. The Manager paid it from the LLC's bank account.`;

export const paymentReversedNoticeText = (amountCents: number, recordDate: string, reason: string) =>
  `The payment record for your distribution of ${expenseMoney(fromCents(amountCents))} (record date ${recordDate}) was reversed. Reason: ${reason}. It shows as not paid until a corrected record is made.`;
