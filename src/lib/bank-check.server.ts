/** Running and reading the 30-day bank check. Saved: yes or no, the time, the reason and the provider's reference. Never an amount, also not in a log. */
import { BANK_CHECK_MESSAGES, BANK_CHECK_PAGE, isCurrent, type BankCheckOutcome, type BankCheckReason } from "@/lib/bank-check";
import { bankCheckProvider, type BankCheckAnswer, type BankCheckQuestion } from "@/lib/bank-check-provider";
import { LIQUIDITY_MULTIPLIER } from "@/lib/liquidity";

type Db = { from: (t: string) => any };
const MISSING_SCHEMA = "Database is missing the bank checks: run financial-recheck.sql in Supabase.";
/** The requests that authorize an offer. */
export const OFFER_ACTIONS = ["offer_tender", "offer_revision", "counter_offer_acceptance", "final_repa_acceptance"];
const TIMEOUT_MS = 8_000;

/** Asks the provider, once more when it doesn't answer. Null: it is down. */
async function ask(q: BankCheckQuestion): Promise<BankCheckAnswer | null> {
  const provider = bankCheckProvider();
  for (let attempt = 0; attempt < 2; attempt++) {
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      return await Promise.race([provider.check(q), new Promise<never>((_, no) => (timer = setTimeout(() => no(new Error("timeout")), TIMEOUT_MS)))]);
    } catch {
      // What the provider said is not logged: it could hold an amount.
      console.error(`bank check: ${provider.name} did not answer (attempt ${attempt + 1})`);
    } finally {
      clearTimeout(timer);
    }
  }
  return null;
}

export interface BankCheckParams {
  accountId: string;
  reason: BankCheckReason;
  propertyId?: string | null;
  subjectId?: string | null;
  /** The closing check: the amount still owed. Otherwise 1.2 times the account's budget, as in vetting. */
  owed?: number;
  /** A bank link that is being made now and is not saved yet. */
  newLink?: { id: string; institution: string };
}

export async function runBankCheck(db: Db, p: BankCheckParams): Promise<BankCheckOutcome> {
  const { data: account } = await db.from("buyer_accounts").select("id, target_budget").eq("id", p.accountId).maybeSingle();
  if (!account) throw new Error("Buyer account not found");
  const { data: links } = await db.from("account_liquidity_links").select("id, institution").eq("buyer_account_id", p.accountId);
  const budget = account.target_budget == null ? null : Number(account.target_budget);
  const answer = await ask({ links: [...((links ?? []) as BankCheckQuestion["links"]), ...(p.newLink ? [p.newLink] : [])], needed: p.owed ?? (budget && budget > 0 ? budget * LIQUIDITY_MULTIPLIER : null), budget });
  if (!answer) return "unavailable";
  if (answer.result === "reconnect") return "reconnect";
  const provider = bankCheckProvider().name;
  const { error } = await db.from("bank_checks").insert({
    buyer_account_id: p.accountId, property_id: p.propertyId ?? null, reason: p.reason, subject_id: p.subjectId ?? null, result: answer.result, provider, provider_reference: answer.reference, checked_at: new Date().toISOString(),
  });
  if (error) throw new Error(MISSING_SCHEMA);
  await db.from("audit_log").insert({
    actor_id: null, actor_type: "system", action_type: "buyer.bank_check", entity_type: "buyer_account", entity_id: p.accountId,
    metadata: { reason: p.reason, result: answer.result, provider, provider_reference: answer.reference, property_id: p.propertyId ?? null, subject_id: p.subjectId ?? null },
  });
  return answer.result;
}

type Row = { result: "yes" | "no"; reason: BankCheckReason; checked_at: string };
/** The account's last check, the closing check aside (it compares another amount). */
export async function lastBankCheck(db: Db, accountId: string): Promise<Row | null> {
  const { data, error } = await db.from("bank_checks").select("result, reason, checked_at").eq("buyer_account_id", accountId).in("reason", ["vetting", "interest", "join", "authorization", "manual_review", "retry"]).order("checked_at", { ascending: false }).limit(1);
  if (error) throw new Error(MISSING_SCHEMA);
  return ((data ?? [])[0] as Row | undefined) ?? null;
}

/** Interest and joining: a new check only when the last one is older than 30 days, or was a no. */
export async function ensureBankCheck(db: Db, p: BankCheckParams): Promise<BankCheckOutcome> {
  const last = await lastBankCheck(db, p.accountId);
  return last?.result === "yes" && isCurrent(last.checked_at) ? "yes" : runBankCheck(db, p);
}

/** Before a member confirms an offer: the check made for this request, or a new one. Statements approved since the request count. */
export async function assertOfferBankCheck(db: Db, r: { id: string; buyer_account_id: string; property_id: string; action_type: string; created_at?: string | null }): Promise<void> {
  if (!OFFER_ACTIONS.includes(r.action_type)) return;
  const { data, error } = await db.from("bank_checks").select("result, checked_at").eq("subject_id", r.id).eq("reason", "authorization").order("checked_at", { ascending: false }).limit(1);
  if (error) throw new Error(MISSING_SCHEMA);
  const own = (data ?? [])[0] as Row | undefined;
  if (own?.result === "yes" && isCurrent(own.checked_at)) return;
  const last = await lastBankCheck(db, r.buyer_account_id);
  if (last?.reason === "manual_review" && last.result === "yes" && isCurrent(last.checked_at) && r.created_at && last.checked_at >= r.created_at) return;
  const outcome = await runBankCheck(db, { accountId: r.buyer_account_id, reason: "authorization", propertyId: r.property_id, subjectId: r.id });
  if (outcome !== "yes") throw new Error(BANK_CHECK_MESSAGES[outcome]);
}

/** A check in the background: the buyer hears about it only when there is something to do, and nobody else does. */
export async function backgroundBankCheck(db: Db, p: BankCheckParams & { what: string }): Promise<BankCheckOutcome> {
  let outcome: BankCheckOutcome;
  try {
    outcome = p.reason === "interest" ? await ensureBankCheck(db, p) : await runBankCheck(db, p);
  } catch (e) {
    console.error("bank check", e instanceof Error ? e.message : "failed");
    return "unavailable";
  }
  if (outcome !== "no" && outcome !== "reconnect") return outcome;
  const { data: account } = await db.from("buyer_accounts").select("auth_user_id, email").eq("id", p.accountId).maybeSingle();
  const { deliver } = await import("@/lib/authorization.notify.server");
  await deliver(
    db as never,
    { authUserId: account?.auth_user_id ?? null, email: account?.email ?? null },
    {
      subject: "Your bank check needs your attention",
      message: `${p.what} ${outcome === "no" ? "Your bank check didn't pass this time." : "We need a new bank check."} ${outcome === "no" ? "You can try again, or upload recent statements." : "Connect your bank again, or upload recent statements."} Only you can see this.`,
      link: BANK_CHECK_PAGE,
      type: "bank_check",
      propertyId: p.propertyId ?? null,
    },
  ).catch(() => null);
  return outcome;
}

/** The Closing Funds Notice went out: is the amount still owed there? A provider that is down is asked again by the closing funds job. */
export async function closingBankCheck(db: Db, o: { obligationId: string; accountId: string; propertyId: string; owed: number }): Promise<BankCheckOutcome> {
  const outcome = await backgroundBankCheck(db, { accountId: o.accountId, propertyId: o.propertyId, subjectId: o.obligationId, reason: "closing_funds", owed: o.owed, what: "Your Closing Funds Notice was sent." });
  await db.from("closing_funds_obligations").update({ bank_check_due: outcome === "unavailable" }).eq("id", o.obligationId);
  return outcome;
}

export async function retryClosingBankChecks(db: Db, limit = 50): Promise<number> {
  const { data } = await db.from("closing_funds_obligations").select("id, buyer_account_id, property_id, amount, status").eq("bank_check_due", true).in("status", ["pending", "late"]).limit(limit);
  for (const o of (data ?? []) as Array<{ id: string; buyer_account_id: string; property_id: string; amount: number }>)
    await closingBankCheck(db, { obligationId: o.id, accountId: o.buyer_account_id, propertyId: o.property_id, owed: Number(o.amount) });
  return (data ?? []).length;
}

export interface BankCheckState {
  /** The vetting is done and the last check no longer counts: the buyer can renew it on the bank page. */
  needed: boolean;
  /** The last answer was a no. */
  paused: boolean;
  currentUntil: string | null;
}
export async function bankCheckState(db: Db, account: { id: string; golden_ticket_issued?: boolean | null }): Promise<BankCheckState> {
  const last = await lastBankCheck(db, account.id);
  const ok = last?.result === "yes" && isCurrent(last.checked_at);
  return { needed: !!account.golden_ticket_issued && !ok, paused: !!account.golden_ticket_issued && last?.result === "no", currentUntil: ok ? new Date(new Date(last!.checked_at).getTime() + 30 * 86_400_000).toISOString() : null };
}
