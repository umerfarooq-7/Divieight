import { createServerFn } from "@tanstack/react-start";
import { requireSupabaseAuth } from "@/integrations/supabase/auth-middleware";
import type { Disclosures } from "@/lib/listing-agreement";
import type { Db } from "@/lib/listing-review.server";

/** Callable surface for the Listing Agreement: reading it, signing it, and changing the exit type or kept shares afterwards. */

async function adminDb(): Promise<Db> {
  const { supabaseAdmin } = await import("@/integrations/supabase/admin.server");
  return supabaseAdmin as unknown as Db;
}

async function request() {
  try {
    const { getRequest, getRequestIP } = await import("@tanstack/react-start/server");
    return { ip: getRequestIP({ xForwardedFor: true }) ?? null, userAgent: getRequest().headers.get("user-agent") };
  } catch {
    return { ip: null, userAgent: null };
  }
}

const text = (v: unknown, max: number) => String(v ?? "").slice(0, max);
const list = (v: unknown) => (Array.isArray(v) ? v.map((x) => text(x, 200)) : []);

export const getListingAgreement = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((i: { propertyId?: string; day: string }) => ({ propertyId: i?.propertyId ? text(i.propertyId, 64) : null, day: text(i?.day, 10) }))
  .handler(async ({ data, context }) => (await import("@/lib/listing-agreement.server")).agreementState(await adminDb(), { userId: context.userId, ...data }));

export const saveListingDisclosures = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((i: { propertyId: string } & Disclosures) => ({ propertyId: text(i?.propertyId, 64), disclosures: { coOwners: list(i?.coOwners), types: list(i?.types), details: text(i?.details, 4000) } }))
  .handler(async ({ data, context }) => (await import("@/lib/listing-agreement.server")).saveDisclosures(await adminDb(), { userId: context.userId, ...data }));

export const signListingAgreementFn = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((i: { propertyId: string; day: string; hash: string; typedName: string; confirmsOwner: boolean; confirmsAuthority: boolean; confirmsDisclosures: boolean }) => ({
    propertyId: text(i?.propertyId, 64),
    day: text(i?.day, 10),
    hash: text(i?.hash, 200),
    typedName: text(i?.typedName, 200),
    confirmsOwner: i?.confirmsOwner === true,
    confirmsAuthority: i?.confirmsAuthority === true,
    confirmsDisclosures: i?.confirmsDisclosures === true,
  }))
  .handler(async ({ data, context }) => (await import("@/lib/listing-agreement.server")).signListingAgreement(await adminDb(), { userId: context.userId, ...data, request: await request() }));

export const requestElectionChangeFn = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((i: { propertyId: string; exitType: string; retainedShares: number }) => ({ propertyId: text(i?.propertyId, 64), exitType: text(i?.exitType, 20), retainedShares: Math.trunc(Number(i?.retainedShares) || 0) }))
  .handler(async ({ data, context }) => (await import("@/lib/listing-agreement.server")).requestElectionChange(await adminDb(), { userId: context.userId, ...data }));

export const decideElectionChangeFn = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((i: { changeId: string; confirm: boolean; reason?: string }) => ({ changeId: text(i?.changeId, 64), confirm: i?.confirm === true, reason: text(i?.reason, 1000) }))
  .handler(async ({ data, context }) => (await import("@/lib/listing-agreement.server")).decideElectionChange(await adminDb(), { userId: context.userId, ...data }));
