/**
 * Issues the Golden Ticket. Server only: it finds the account from the signed-in login and reads every step itself, so nothing the browser says counts.
 * The rule for who gets one is evaluateGoldenTicket (golden-ticket.ts).
 */
import { loadMemberSteps, missingSteps, type MemberSteps } from "@/lib/account-rollup";
import { evaluateGoldenTicket, type GoldenTicketStatus } from "@/lib/golden-ticket";

import { accountPeople, actableMemberIds, buyerAccountByLogin } from "@/lib/property-members.server";

type Db = { from: (t: string) => any };

export type GoldenTicketOutcome = GoldenTicketStatus & { issuedNow: boolean; issuedAt: string | null; members: MemberSteps[] };

/** Safe to call repeatedly: once a ticket is issued this only reports it. */
export async function issueGoldenTicketIfEligible(db: Db, params: { userId: string }): Promise<GoldenTicketOutcome> {
  const account = await buyerAccountByLogin<{ id: string; golden_ticket_issued: boolean; golden_ticket_issued_at: string | null; liquidity_verified: boolean; liquidity_status: string }>(db, params.userId, "id, golden_ticket_issued, golden_ticket_issued_at, liquidity_verified, liquidity_status");
  if (!account) return { issued: false, eligible: false, missing: ["Buyer account not found"], issuedNow: false, issuedAt: null, members: [] };

  const members = await loadMemberSteps(db, account.id);
  const status = evaluateGoldenTicket({
    goldenTicketIssued: account.golden_ticket_issued,
    liquidityVerified: account.liquidity_verified,
    liquidityStatus: account.liquidity_status,
    members,
  });
  if (account.golden_ticket_issued) return { ...status, issued: true, issuedNow: false, issuedAt: account.golden_ticket_issued_at, members };
  if (!status.eligible) return { ...status, issuedNow: false, issuedAt: null, members };

  const now = new Date().toISOString();
  // Only the call that actually turns it on records it: two tabs open at once still make one ticket and one notice.
  const { data: issued, error } = await db
    .from("buyer_accounts")
    .update({ golden_ticket_issued: true, golden_ticket_issued_at: now, onboarding_status: "active" })
    .eq("id", account.id)
    .eq("golden_ticket_issued", false)
    .select("id");
  if (error) throw new Error("Your Golden Ticket couldn't be issued just now. Please try again.");
  if (((issued ?? []) as unknown[]).length === 0) {
    const { data: again } = await db.from("buyer_accounts").select("golden_ticket_issued, golden_ticket_issued_at").eq("id", account.id).maybeSingle();
    return { ...status, issued: Boolean(again?.golden_ticket_issued), issuedNow: false, issuedAt: again?.golden_ticket_issued_at ?? null, members };
  }

  await db.from("audit_log").insert({
    actor_id: params.userId,
    actor_type: "buyer",
    action_type: "buyer.golden_ticket_issued",
    entity_type: "buyer_account",
    entity_id: account.id,
    metadata: { issued_at: now },
  });
  for (const person of await accountPeople(db, params.userId)) {
    const { error: noticeError } = await db.from("notifications").insert({
      seller_id: person.authUserId,
      message: "Your Golden Ticket is issued — you're a Vetted Buyer with full marketplace access.",
      type: "golden_ticket",
    });
    if (noticeError) console.error("[golden-ticket] notification failed", noticeError);
  }

  // Resident Agent Selection Logic runs immediately after issuance.
  try {
    const { runTethering } = await import("@/lib/tethering.functions");
    await runTethering(db, account.id, params.userId);
  } catch (e) {
    console.error("[golden-ticket] resident agent tethering failed", e);
  }
  return { ...status, issued: true, issuedNow: true, issuedAt: now, members };
}

/**
 * The outcome as one login may see it. A person with their own login is told whether the other person has finished, never that person's result or which step
 * is open or held.
 */
export async function ticketOutcomeForLogin(db: Db, userId: string, outcome: GoldenTicketOutcome): Promise<GoldenTicketOutcome & { others: Array<{ name: string; done: boolean }> }> {
  const account = await buyerAccountByLogin<{ id: string }>(db, userId, "id");
  if (!account) return { ...outcome, others: [] };
  const mine = new Set(await actableMemberIds(db, userId, account.id, outcome.members.map((m) => m.memberId)));
  const members = outcome.members.filter((m) => mine.has(m.memberId));
  const others = outcome.members.filter((m) => !mine.has(m.memberId)).map((m) => ({ name: m.name, done: m.result === "eligible" && missingSteps(m).length === 0 }));
  if (others.length === 0) return { ...outcome, others };
  if (outcome.issued) return { ...outcome, members, others, missing: [] };
  // What is open for me and for the account, then one line for the other person.
  const { data } = await db.from("buyer_accounts").select("liquidity_verified, liquidity_status").eq("id", account.id).maybeSingle();
  const a = (data ?? {}) as { liquidity_verified?: boolean; liquidity_status?: string };
  const own = evaluateGoldenTicket({ goldenTicketIssued: false, liquidityVerified: Boolean(a.liquidity_verified), liquidityStatus: a.liquidity_status ?? "", members });
  return { ...outcome, members, others, missing: [...own.missing, ...others.filter((o) => !o.done).map((o) => `Waiting for ${o.name || "the other person on your account"} to finish`)] };
}

export interface IncompleteTicket {
  accountId: string;
  email: string;
  issuedAt: string | null;
  missing: string[];
}

/** Admin only: accounts that hold a Golden Ticket although a step isn't complete today. A list to look at: nothing is changed. */
export async function ticketsWithMissingSteps(db: Db): Promise<IncompleteTicket[]> {
  const { data, error } = await db
    .from("buyer_accounts")
    .select("id, email, golden_ticket_issued, golden_ticket_issued_at, liquidity_verified, liquidity_status")
    .eq("golden_ticket_issued", true);
  if (error) throw new Error(error.message);
  const out: IncompleteTicket[] = [];
  const rows = (data ?? []) as Array<{ id: string; email: string; golden_ticket_issued_at: string | null; liquidity_verified: boolean; liquidity_status: string }>;
  for (let i = 0; i < rows.length; i += 10) {
    const checked = await Promise.all(
      rows.slice(i, i + 10).map(async (a) => {
        const members = await loadMemberSteps(db, a.id);
        const { missing } = evaluateGoldenTicket({ goldenTicketIssued: true, liquidityVerified: a.liquidity_verified, liquidityStatus: a.liquidity_status, members });
        return { accountId: a.id, email: a.email || members[0]?.name || a.id, issuedAt: a.golden_ticket_issued_at, missing };
      }),
    );
    out.push(...checked.filter((c) => c.missing.length > 0));
  }
  return out;
}
