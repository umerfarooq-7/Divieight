/**
 * Distributions (server side): the Manager initiates, previews, authorizes with a typed signature, pays each owner from the LLC's own bank
 * account outside divieight, and records each payment here. Owners see their own history. The database (distributions.sql,
 * record-distributions.sql) enforces every rule. Retention Lock and overdue expenses are never consulted here: neither blocks a distribution.
 */
import { deliver } from "@/lib/authorization.notify.server";
import {
  DEFAULT_MINIMUM_RESERVE_CENTS,
  distributionNoticeText,
  paidNoticeText,
  paymentRecordProblem,
  paymentReversedNoticeText,
  splitDistribution,
  type DistributionStatus,
  type PaymentMethod,
  type PaymentStatus,
  type SplitMethod,
} from "@/lib/distributions";
import { assertTypedSignature } from "@/lib/signature-check";
import { fromCents, isValidMoney, percentsProblem, toCents } from "@/lib/expenses";
import { holderLabeller, holderRecipient } from "@/lib/expenses.server";
import { holdersAsOf } from "@/lib/record-date-holders.server";
import { holderFor } from "@/lib/votes.server";

type Db = { from: (t: string) => any; rpc: (fn: string, args: Record<string, unknown>) => any };
export interface RequestContext {
  ip: string | null;
  userAgent: string | null;
}
const MISSING = "Database is missing distributions: run distributions.sql, then record-distributions.sql, in Supabase.";
const meta = (r?: RequestContext) => ({ ip_address: r?.ip ?? null, user_agent: r?.userAgent ?? null });

async function requireManager(db: Db, userId: string) {
  const { data } = await db.rpc("has_role", { _user_id: userId, _role: "admin" });
  if (data !== true) throw new Error("Only the Manager can do that.");
}

async function call<T = Record<string, any>>(db: Db, fn: string, args: Record<string, unknown>): Promise<T> {
  const { data, error } = await db.rpc(fn, args);
  if (error) {
    const m = String(error.message ?? "");
    if (/does not exist|schema cache|Could not find/i.test(m) && /distribution|payout|payment/i.test(m)) throw new Error(MISSING);
    throw new Error(m || "The books refused that.");
  }
  return data as T;
}

const link = (propertyId: string) => `/owner/properties/${propertyId}/distributions`;

// ---------------------------------------------------------------------------------------------------------
// Preview and create
// ---------------------------------------------------------------------------------------------------------
export interface CashPosition {
  cashCents: number;
  reserveCents: number;
  committedCents: number;
  distributableCents: number;
}
const toCash = (r: Record<string, any>): CashPosition => ({ cashCents: Number(r.cash_cents), reserveCents: Number(r.reserve_cents), committedCents: Number(r.committed_cents), distributableCents: Number(r.distributable_cents) });

export async function cashPosition(db: Db, propertyId: string): Promise<CashPosition> {
  return toCash(await call(db, "distributable_cash", { _property: propertyId, _exclude: null }));
}

export interface DistributionParams {
  userId: string;
  propertyId: string;
  totalAmount: number;
  recordDate: string;
  reason: string;
  method: SplitMethod;
  /** An Operating Agreement override: percentages by holder key and the section. */
  percents?: Record<string, number>;
  oaSection?: string | null;
}

async function buildLines(db: Db, p: DistributionParams) {
  if (!isValidMoney(p.totalAmount)) throw new Error("The total must be above zero, with at most two decimal places.");
  if (p.method === "oa_override") {
    if (!(p.oaSection ?? "").trim()) throw new Error("Name the Operating Agreement section the override comes from.");
    const problem = percentsProblem(p.percents ?? {});
    if (problem) throw new Error(problem);
  }
  // The holders ON THE RECORD DATE, rebuilt from cap_table_history, not today's cap table.
  const holders = (await holdersAsOf(db, p.propertyId, p.recordDate)).map((h) => ({ holderKey: h.holderKey, shares: h.shares, rank: h.rank }));
  if (holders.length === 0) throw new Error("Nobody held shares in this property on that record date.");
  return splitDistribution({ totalCents: toCents(p.totalAmount), holders, method: p.method, percents: p.percents });
}

/** The preview the Manager signs off on: each owner's amount and the cash it draws on. Writes nothing. */
export async function previewDistribution(db: Db, p: DistributionParams) {
  await requireManager(db, p.userId);
  const cash = await cashPosition(db, p.propertyId);
  const totalCents = toCents(p.totalAmount);
  let lines: Awaited<ReturnType<typeof buildLines>> = [];
  let problem: string | null = null;
  try {
    lines = await buildLines(db, p);
  } catch (e) {
    problem = (e as Error).message;
  }
  const exceeds = Number.isFinite(totalCents) && totalCents > Math.max(cash.distributableCents, 0);
  const labelOf = await holderLabeller(db);
  // Who held the shares on the record date: what an Operating Agreement override has to name.
  const holders = [];
  if (/^\d{4}-\d{2}-\d{2}$/.test(p.recordDate)) {
    for (const h of await holdersAsOf(db, p.propertyId, p.recordDate)) holders.push({ holderKey: h.holderKey, label: await labelOf(h.holderKey), shares: h.shares });
  }
  const out = [];
  for (const l of lines) out.push({ holderKey: l.holder_key, label: await labelOf(l.holder_key), shares: l.share_count, amountCents: toCents(l.amount) });
  return { cash, totalCents, exceeds, problem, holders, lines: out };
}

/** Initiate: a draft, after the database has checked the cash and every line. */
export async function createDistribution(db: Db, p: DistributionParams & { request?: RequestContext; replacesId?: string | null }): Promise<{ id: string }> {
  await requireManager(db, p.userId);
  const lines = await buildLines(db, p);
  const id = await call<string>(db, "create_distribution", {
    _property: p.propertyId,
    _total_cents: toCents(p.totalAmount),
    _record_date: p.recordDate,
    _reason: p.reason,
    _split_method: p.method,
    _override: p.method === "oa_override" ? { percents: p.percents, oa_section: (p.oaSection ?? "").trim() } : null,
    _lines: lines,
    _actor: p.userId,
    _meta: meta(p.request),
    _replaces: p.replacesId ?? null,
  });
  return { id };
}

// ---------------------------------------------------------------------------------------------------------
// Authorize, record what was paid
// ---------------------------------------------------------------------------------------------------------
interface EventRow {
  id: string;
  property_id: string;
  status: DistributionStatus;
  total_cents: number | null;
  total_amount: number;
  record_date: string;
  reason: string | null;
}
interface PaymentRow {
  id: string;
  distribution_id: string;
  property_id: string;
  holder_key: string;
  shares: number;
  amount_cents: number;
  status: PaymentStatus;
  sent_at: string | null;
  reversed_at: string | null;
}
interface RecordRow {
  id: string;
  payment_id: string;
  paid_on: string;
  method: PaymentMethod;
  reference: string;
  note: string | null;
  recorded_at: string;
  reversed_at: string | null;
  reversal_reason: string | null;
}

async function eventRow(db: Db, id: string): Promise<EventRow> {
  const { data } = await db.from("distribution_events").select("*").eq("id", id).maybeSingle();
  if (!data) throw new Error("Distribution not found.");
  return data as EventRow;
}
const totalOf = (e: EventRow) => Number(e.total_cents ?? Math.round(Number(e.total_amount) * 100));

/**
 * Authorize with the Manager's typed signature (their own full legal name, checked here on the server). The Month 5 notice each
 * owner gets is made from this record, not typed by hand.
 */
export async function authorizeDistribution(db: Db, p: { userId: string; distributionId: string; signedName: string; managerName: string | null; request?: RequestContext }) {
  await requireManager(db, p.userId);
  assertTypedSignature({ typed: p.signedName, fullName: p.managerName });
  const r = await call<{ status: string; current?: string }>(db, "authorize_distribution", { _id: p.distributionId, _signed_name: p.signedName.trim(), _actor: p.userId, _meta: meta(p.request) });
  if (r.status !== "authorized") throw new Error(`This distribution is ${r.current ?? "not a draft"} and can't be authorized.`);
  const e = await eventRow(db, p.distributionId);
  const { data: payments } = await db.from("distribution_payments").select("*").eq("distribution_id", e.id);
  for (const pay of (payments ?? []) as PaymentRow[]) {
    const recipient = await holderRecipient(db, pay.holder_key);
    if (!recipient) continue;
    await deliver(db as never, recipient, {
      subject: "A distribution was authorized",
      message: distributionNoticeText({ totalCents: totalOf(e), recordDate: e.record_date, reason: e.reason, status: e.status }, { amountCents: Number(pay.amount_cents), shares: pay.shares }),
      link: link(e.property_id),
      type: "distribution_event",
      propertyId: e.property_id,
      dedupeKey: `distribution:${e.id}`,
    });
  }
  return { status: "authorized" as const };
}

/**
 * Record payments the Manager already made from the LLC's bank account: one owner or several, all or nothing. The database posts one books
 * entry per payment and refuses a second record for the same owner, so a double click records it once.
 */
export async function recordDistributionPayments(
  db: Db,
  p: { userId: string; distributionId: string; holderKeys: string[]; paidOn: string; method: string; reference: string; note?: string | null; request?: RequestContext },
): Promise<{ status: DistributionStatus; recorded: number }> {
  await requireManager(db, p.userId);
  const problem = paymentRecordProblem({ ...p, today: new Date().toISOString().slice(0, 10) });
  if (problem) throw new Error(problem);
  if (p.holderKeys.length === 0) throw new Error("Choose who was paid.");
  const e = await eventRow(db, p.distributionId);
  const r = await call<{ status: DistributionStatus; recorded: Array<{ record_id: string; holder_key: string; amount_cents: number }> }>(db, "record_distribution_payments", {
    _id: p.distributionId,
    _holder_keys: p.holderKeys,
    _paid_on: p.paidOn,
    _method: p.method,
    _reference: p.reference.trim(),
    _note: p.note?.trim() || null,
    _actor: p.userId,
    _meta: meta(p.request),
  });
  for (const x of r.recorded) {
    const recipient = await holderRecipient(db, x.holder_key);
    if (!recipient) continue;
    await deliver(db as never, recipient, {
      subject: "Your distribution was recorded as paid",
      message: paidNoticeText(Number(x.amount_cents), e.record_date, p.paidOn, p.method as PaymentMethod),
      link: link(e.property_id),
      type: "distribution_event",
      propertyId: e.property_id,
      dedupeKey: `distribution_paid:${x.record_id}`,
    });
  }
  return { status: r.status, recorded: r.recorded.length };
}

/** A wrong record is reversed with a reason, never edited. The books entry is reversed with it, and the payment can be recorded again. */
export async function reverseDistributionPayment(db: Db, p: { userId: string; recordId: string; reason: string; request?: RequestContext }): Promise<{ status: DistributionStatus }> {
  await requireManager(db, p.userId);
  const reason = p.reason.trim();
  if (!reason) throw new Error("Say why this record is being reversed.");
  const r = await call<{ status: DistributionStatus; distribution_id: string; holder_key: string; amount_cents: number }>(db, "reverse_distribution_payment", { _record: p.recordId, _reason: reason, _actor: p.userId, _meta: meta(p.request) });
  const e = await eventRow(db, r.distribution_id);
  const recipient = await holderRecipient(db, r.holder_key);
  if (recipient) {
    await deliver(db as never, recipient, {
      subject: "A distribution payment record was reversed",
      message: paymentReversedNoticeText(Number(r.amount_cents), e.record_date, reason),
      link: link(e.property_id),
      type: "distribution_event",
      propertyId: e.property_id,
      dedupeKey: `distribution_payment_reversed:${p.recordId}`,
    });
  }
  return { status: r.status };
}

// ---------------------------------------------------------------------------------------------------------
// Void and re-post: every version kept
// ---------------------------------------------------------------------------------------------------------
export async function voidPayoutDistribution(db: Db, p: { userId: string; distributionId: string; reason: string; request?: RequestContext }) {
  await requireManager(db, p.userId);
  const e = await eventRow(db, p.distributionId);
  const r = await call<{ status: string; entries_reversed?: number }>(db, "void_distribution", { _id: p.distributionId, _reason: p.reason, _actor: p.userId, _meta: meta(p.request) });
  if (r.status === "voided") {
    const { data: payments } = await db.from("distribution_payments").select("holder_key").eq("distribution_id", e.id);
    for (const pay of (payments ?? []) as Array<{ holder_key: string }>) {
      const recipient = await holderRecipient(db, pay.holder_key);
      if (recipient) {
        await deliver(db as never, recipient, {
          subject: "A distribution was voided",
          message: `The distribution of ${fromCents(totalOf(e)).toFixed(2)} USD for record date ${e.record_date} was voided. Reason: ${p.reason.trim()}. Any amount that was recorded for you has been reversed in the books, and a corrected distribution may follow.`,
          link: link(e.property_id),
          type: "distribution_event",
          propertyId: e.property_id,
          dedupeKey: `distribution_voided:${e.id}`,
        });
      }
    }
  }
  return r;
}

/** Void it, then make the corrected one (linked to it). The corrected one is a fresh draft: it needs its own authorization. */
export async function repostPayoutDistribution(db: Db, p: DistributionParams & { distributionId: string; voidReason: string; request?: RequestContext }): Promise<{ id: string }> {
  await requireManager(db, p.userId);
  const old = await eventRow(db, p.distributionId);
  if (old.property_id !== p.propertyId) throw new Error("The corrected distribution must be for the same property.");
  await buildLines(db, p); // the corrected split can be made before anything is voided
  await voidPayoutDistribution(db, { userId: p.userId, distributionId: p.distributionId, reason: p.voidReason, request: p.request });
  return createDistribution(db, { ...p, replacesId: p.distributionId });
}

// ---------------------------------------------------------------------------------------------------------
// The Manager's board
// ---------------------------------------------------------------------------------------------------------
export async function setMinimumReserve(db: Db, p: { userId: string; propertyId: string; reserveAmount: number; request?: RequestContext }) {
  await requireManager(db, p.userId);
  if (!Number.isFinite(p.reserveAmount) || p.reserveAmount < 0 || Math.abs(p.reserveAmount * 100 - Math.round(p.reserveAmount * 100)) > 1e-6) throw new Error("The minimum reserve is zero or more, with at most two decimal places.");
  await call(db, "set_minimum_reserve", { _property: p.propertyId, _cents: toCents(p.reserveAmount), _actor: p.userId, _meta: meta(p.request) });
}

/** The date it was paid: from the record, or for an old distribution the day it was marked sent. */
const paidOnOf = (p: PaymentRow, r?: { paid_on: string }): string | null => r?.paid_on ?? (p.status === "sent" && p.sent_at ? p.sent_at.slice(0, 10) : null);

export async function distributionBoard(db: Db, userId: string, propertyId: string | null) {
  await requireManager(db, userId);
  const { data: cap } = await db.from("cap_table_entries").select("property_id");
  const ids = [...new Set(((cap ?? []) as Array<{ property_id: string }>).map((c) => c.property_id))];
  const { data: props } = ids.length ? await db.from("properties").select("id, address, city, state").in("id", ids) : { data: [] };
  const properties = ((props ?? []) as Array<{ id: string; address: string | null; city: string | null; state: string | null }>)
    .map((p) => ({ id: p.id, label: [p.address, p.city, p.state].filter(Boolean).join(", ") || "Property" }))
    .sort((a, b) => a.label.localeCompare(b.label));
  const labels = new Map(properties.map((p) => [p.id, p.label]));
  let query = db.from("distribution_events").select("*").order("created_at", { ascending: false });
  if (propertyId) query = query.eq("property_id", propertyId);
  const { data: rows, error } = await query;
  if (error) throw new Error(MISSING);
  const labelOf = await holderLabeller(db);
  const events = [];
  for (const r of (rows ?? []) as Array<Record<string, any>>) {
    const { data: pays } = r.workflow === "payout" ? await db.from("distribution_payments").select("*").eq("distribution_id", r.id) : { data: [] };
    const { data: recs } = r.workflow === "payout" ? await db.from("distribution_payment_records").select("*").eq("distribution_id", r.id) : { data: [] };
    const records = ((recs ?? []) as RecordRow[]).sort((a, b) => a.recorded_at.localeCompare(b.recorded_at));
    const payments = [];
    for (const p of ((pays ?? []) as PaymentRow[]).sort((a, b) => a.holder_key.localeCompare(b.holder_key))) {
      const mine = records.filter((x) => x.payment_id === p.id);
      const now = mine.find((x) => !x.reversed_at);
      payments.push({
        id: p.id,
        holderKey: p.holder_key,
        label: await labelOf(p.holder_key),
        shares: p.shares,
        amountCents: Number(p.amount_cents),
        status: p.status,
        paidOn: paidOnOf(p, now),
        record: now ? { id: now.id, method: now.method, reference: now.reference, note: now.note } : null,
        reversed: mine.filter((x) => x.reversed_at).map((x) => ({ id: x.id, paidOn: x.paid_on, method: x.method, reference: x.reference, reason: x.reversal_reason ?? "" })),
      });
    }
    events.push({
      id: r.id as string,
      propertyId: r.property_id as string,
      propertyLabel: labels.get(r.property_id) ?? "Property",
      workflow: (r.workflow ?? "notice") as "notice" | "payout",
      status: (r.status ?? "posted") as DistributionStatus,
      totalCents: r.total_cents != null ? Number(r.total_cents) : Math.round(Number(r.total_amount) * 100),
      recordDate: r.record_date as string,
      reason: (r.reason ?? r.note ?? null) as string | null,
      splitMethod: (r.split_method ?? null) as SplitMethod | null,
      oaSection: (r.override_oa_section ?? null) as string | null,
      createdAt: r.created_at as string,
      authorizedAt: (r.authorized_at ?? null) as string | null,
      executedAt: (r.executed_at ?? null) as string | null,
      voidReason: (r.void_reason ?? null) as string | null,
      replacesId: (r.replaces_id ?? null) as string | null,
      replacedById: (r.replaced_by_id ?? null) as string | null,
      payments,
    });
  }
  let cash: CashPosition | null = null;
  if (propertyId) cash = await cashPosition(db, propertyId).catch(() => null);
  return { properties, events, cash, defaultReserveCents: DEFAULT_MINIMUM_RESERVE_CENTS };
}

// ---------------------------------------------------------------------------------------------------------
// The owner's side
// ---------------------------------------------------------------------------------------------------------
/** An owner's own distributions on a property. Never another member's amount, and no bank detail of anyone's. */
export async function ownerDistributions(db: Db, p: { userId: string; propertyId: string }) {
  const holder = await holderFor(db as never, p.userId, p.propertyId);
  if (!holder) return { allowed: false as const };
  const { data: pays } = await db.from("distribution_payments").select("*").eq("property_id", p.propertyId).eq("holder_key", holder.holderKey);
  const out = [];
  for (const pay of (pays ?? []) as PaymentRow[]) {
    const { data: d } = await db.from("distribution_events").select("record_date, reason, status, created_at, authorized_at, void_reason").eq("id", pay.distribution_id).maybeSingle();
    if (!d) continue;
    out.push({
      distributionId: pay.distribution_id,
      recordDate: d.record_date as string,
      reason: (d.reason ?? null) as string | null,
      distributionStatus: d.status as DistributionStatus,
      authorizedAt: (d.authorized_at ?? d.created_at) as string,
      amountCents: Number(pay.amount_cents),
      shares: pay.shares,
      status: pay.status,
      paidOn: paidOnOf(pay),
      reversed: !!pay.reversed_at,
      voidReason: (d.void_reason ?? null) as string | null,
    });
  }
  out.sort((a, b) => (a.authorizedAt < b.authorizedAt ? 1 : -1));
  return { allowed: true as const, holderKey: holder.holderKey, distributions: out };
}
