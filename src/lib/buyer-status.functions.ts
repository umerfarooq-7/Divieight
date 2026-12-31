import { createServerFn } from "@tanstack/react-start";
import { requireSupabaseAuth } from "@/integrations/supabase/auth-middleware";

/** Callable surface for the buyer's onboarding status and the Golden Ticket. The rules are in buyer-status.server.ts and golden-ticket.server.ts. */

type Db = { from: (t: string) => any };

async function adminDb(): Promise<Db> {
  const { supabaseAdmin } = await import("@/integrations/supabase/admin.server");
  return supabaseAdmin as unknown as Db;
}
const status = () => import("@/lib/buyer-status.server");

const text = (v: unknown, label: string, max: number) => {
  const t = String(v ?? "").trim();
  if (!t) throw new Error(`Missing ${label}`);
  return t.slice(0, max);
};
const documentsOf = (v: unknown) =>
  (Array.isArray(v) ? v : []).slice(0, 50).map((d) => ({ path: text(d?.path, "file", 500), name: text(d?.name, "file name", 300) }));

export const issueGoldenTicketFn = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .handler(async ({ context }) => {
    const { issueGoldenTicketIfEligible, ticketOutcomeForLogin } = await import("@/lib/golden-ticket.server");
    const db = await adminDb();
    return ticketOutcomeForLogin(db, context.userId, await issueGoldenTicketIfEligible(db, { userId: context.userId }));
  });

export const saveBuyerGoalsFn = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((input: { intent: string; budgetBucket: string }) => ({ intent: text(input?.intent, "your buying goal", 60), budgetBucket: text(input?.budgetBucket, "your budget range", 40) }))
  .handler(async ({ data, context }) => (await status()).saveBuyerGoals(await adminDb(), { userId: context.userId, ...data }));

export const saveLifestyleFn = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((input: { locations: Array<{ zip: string; area: string }>; amenities: string[] }) => ({
    locations: (Array.isArray(input?.locations) ? input.locations : []).slice(0, 50).map((l) => ({ zip: String(l?.zip ?? "").trim().slice(0, 10), area: String(l?.area ?? "").trim().slice(0, 200) })),
    amenities: (Array.isArray(input?.amenities) ? input.amenities : []).slice(0, 100).map((a) => String(a).slice(0, 100)),
  }))
  .handler(async ({ data, context }) => (await status()).saveLifestyle(await adminDb(), { userId: context.userId, ...data }));

export const finishVettingStepFn = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((input: { actingMemberId: string }) => ({ actingMemberId: text(input?.actingMemberId, "member", 64) }))
  .handler(async ({ data, context }) => (await status()).finishVettingStep(await adminDb(), { userId: context.userId, ...data }));

export const recordFailedLinkFn = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .handler(async ({ context }) => (await status()).recordFailedLink(await adminDb(), { userId: context.userId }));

export const getMyBankCheck = createServerFn({ method: "GET" })
  .middleware([requireSupabaseAuth])
  .handler(async ({ context }) => (await status()).myBankCheck(await adminDb(), { userId: context.userId }));

export const retryBankCheckFn = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .handler(async ({ context }) => (await status()).retryBankCheck(await adminDb(), { userId: context.userId }));

export const submitLiquidityDocumentsFn = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((input: { documents: Array<{ path: string; name: string }> }) => ({ documents: documentsOf(input?.documents) }))
  .handler(async ({ data, context }) => (await status()).submitLiquidityDocuments(await adminDb(), { userId: context.userId, ...data }));

export const openVerificationRequestFn = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((input: { actingMemberId: string }) => ({ actingMemberId: text(input?.actingMemberId, "member", 64) }))
  .handler(async ({ data, context }) => (await status()).openVerificationRequest(await adminDb(), { userId: context.userId, ...data }));

export const submitVerificationDocumentsFn = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((input: { actingMemberId: string; documents: Array<{ path: string; name: string }> }) => ({ actingMemberId: text(input?.actingMemberId, "member", 64), documents: documentsOf(input?.documents) }))
  .handler(async ({ data, context }) => (await status()).submitVerificationDocuments(await adminDb(), { userId: context.userId, ...data }));

export const markDirectBuyerFn = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .handler(async ({ context }) => (await status()).markDirectBuyer(await adminDb(), { userId: context.userId }));

/** Admin: accounts holding a Golden Ticket with a step that isn't complete. */
export const listTicketsWithMissingSteps = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .handler(async ({ context }) => {
    const { data: isAdmin } = await (context.supabase as any).rpc("has_role", { _user_id: context.userId, _role: "admin" });
    if (!isAdmin) throw new Error("Not authorized");
    return (await import("@/lib/golden-ticket.server")).ticketsWithMissingSteps(await adminDb());
  });

/** Admin: every payment that covered a second person, from when each person paid their own fee. */
export const listSecondPersonPayments = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .handler(async ({ context }) => {
    const { data: isAdmin } = await (context.supabase as any).rpc("has_role", { _user_id: context.userId, _role: "admin" });
    if (!isAdmin) throw new Error("Not authorized");
    return (await status()).secondPersonPayments(await adminDb());
  });
