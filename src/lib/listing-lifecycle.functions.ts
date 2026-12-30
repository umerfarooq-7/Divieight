import { createServerFn } from "@tanstack/react-start";
import { requireSupabaseAuth } from "@/integrations/supabase/auth-middleware";

/** Callable surface for a listing's period: the seller's own listings, and what divieight decides. The database checks who asks. */
async function adminDb() {
  const { supabaseAdmin } = await import("@/integrations/supabase/admin.server");
  return supabaseAdmin as never;
}
const server = () => import("@/lib/listing-lifecycle.server");
const home = (i: { propertyId: string }) => ({ propertyId: String(i?.propertyId ?? "").slice(0, 64) });

async function assertAdmin(context: { supabase: unknown; userId: string }) {
  const { data } = await (context.supabase as { rpc: (fn: string, a: Record<string, unknown>) => PromiseLike<{ data: unknown }> }).rpc("has_role", { _user_id: context.userId, _role: "admin" });
  if (!data) throw new Error("Not authorized.");
}

export const getMyListingPeriods = createServerFn({ method: "GET" })
  .middleware([requireSupabaseAuth])
  .handler(async ({ context }) => (await server()).sellerPeriods(await adminDb(), context.userId));

export const extendMyListing = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator(home)
  .handler(async ({ data, context }) => (await server()).extendListing(await adminDb(), { userId: context.userId, ...data }));

export const withdrawMyListing = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator(home)
  .handler(async ({ data, context }) => (await server()).withdrawListing(await adminDb(), { userId: context.userId, ...data }));

export const cancelMyWithdrawalNotice = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator(home)
  .handler(async ({ data, context }) => (await server()).cancelNotice(await adminDb(), { userId: context.userId, ...data }));

export const reportMyOutsideSale = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((i: { propertyId: string; contractOn: string }) => {
    const contractOn = String(i?.contractOn ?? "");
    if (!/^\d{4}-\d{2}-\d{2}$/.test(contractOn)) throw new Error("Enter the day you signed the contract.");
    return { ...home(i), contractOn };
  })
  .handler(async ({ data, context }) => (await server()).reportOutsideSale(await adminDb(), { userId: context.userId, ...data }));

export const listPeriodsForAdmin = createServerFn({ method: "GET" })
  .middleware([requireSupabaseAuth])
  .handler(async ({ context }) => {
    await assertAdmin(context);
    return (await server()).adminPeriods(await adminDb());
  });

export const decideListingPeriod = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((i: { propertyId: string; decision: "end" | "keep" | "no_closing" }) => {
    if (!["end", "keep", "no_closing"].includes(i?.decision)) throw new Error("Unknown decision.");
    return { ...home(i), decision: i.decision };
  })
  .handler(async ({ data, context }) => {
    await assertAdmin(context);
    return (await server()).adminDecide(await adminDb(), { adminId: context.userId, ...data });
  });
