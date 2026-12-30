import { createServerFn } from "@tanstack/react-start";
import { requireSupabaseAuth } from "@/integrations/supabase/auth-middleware";
import type { OtherHome } from "@/lib/priority-rank";
import type { InterestResult } from "@/lib/priority-rank.server";

/** Callable surface for Priority Rank. The account is always the signed-in buyer's own, and only their own time is returned. */

type Db = Parameters<(typeof import("@/lib/priority-rank.server"))["otherHomes"]>[0];

async function setup(userId: string) {
  const { supabaseAdmin } = await import("@/integrations/supabase/admin.server");
  const { buyerAccountByLogin } = await import("@/lib/property-members.server");
  const account = await buyerAccountByLogin<{ id: string }>(supabaseAdmin as never, userId, "id");
  return { db: supabaseAdmin as unknown as Db, accountId: account?.id ?? null };
}

export const getMyInterest = createServerFn({ method: "GET" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d: { propertyId: string }) => ({ propertyId: String(d.propertyId) }))
  .handler(async ({ data, context }): Promise<{ rankedAt: string | null; others: OtherHome[] } | null> => {
    const { db, accountId } = await setup(context.userId);
    if (!accountId) return null;
    const { otherHomes, ownRankTime } = await import("@/lib/priority-rank.server");
    return { rankedAt: await ownRankTime(db, accountId, data.propertyId), others: await otherHomes(db, accountId, data.propertyId) };
  });

export const indicateInterestFn = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d: { propertyId: string; confirmedHomes?: string[] }) => ({
    propertyId: String(d.propertyId),
    confirmedHomes: Array.isArray(d.confirmedHomes) ? d.confirmedHomes.map(String).slice(0, 20) : [],
  }))
  .handler(async ({ data, context }): Promise<InterestResult> => {
    const { db, accountId } = await setup(context.userId);
    return (await import("@/lib/priority-rank.server")).indicateInterest(db, { userId: context.userId, accountId, ...data });
  });

export const getMyCurrentRank = createServerFn({ method: "GET" })
  .middleware([requireSupabaseAuth])
  .handler(async ({ context }) => {
    const { db, accountId } = await setup(context.userId);
    return accountId ? (await import("@/lib/priority-rank.server")).currentRank(db, accountId) : null;
  });
