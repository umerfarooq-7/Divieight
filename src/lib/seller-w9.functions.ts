import { createServerFn } from "@tanstack/react-start";
import { requireSupabaseAuth } from "@/integrations/supabase/auth-middleware";
import { asTinKind } from "@/lib/w9";

/** Callable surface for the W-9 of a seller who keeps shares. */

type Db = { from: (t: string) => any };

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

export const getSellerW9 = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .handler(async ({ context }) => (await import("@/lib/seller-w9.server")).sellerW9State(await adminDb(), { userId: context.userId }));

export const submitSellerW9Fn = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((input: { legalName: string; taxClassification: string; address: string; tinKind: string; tin: string; signedName: string }) => ({
    legalName: String(input?.legalName ?? "").slice(0, 200),
    taxClassification: String(input?.taxClassification ?? "").slice(0, 40),
    address: String(input?.address ?? "").slice(0, 500),
    tinKind: asTinKind(input?.tinKind),
    // Normalised and validated on the server; never echoed back.
    tin: String(input?.tin ?? "").slice(0, 20),
    signedName: String(input?.signedName ?? "").slice(0, 200),
  }))
  .handler(async ({ data, context }) => (await import("@/lib/seller-w9.server")).submitSellerW9(await adminDb(), { userId: context.userId, ...data, request: await request() }));

/** Whether this home can be signed and sent for approval as far as the W-9 goes: a hybrid-exit home needs the seller's W-9 on file. */
export const checkSellerW9ForProperty = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((input: { propertyId: string }) => ({ propertyId: String(input?.propertyId ?? "").slice(0, 64) }))
  .handler(async ({ data, context }): Promise<{ ok: boolean; message: string | null }> => {
    try {
      await (await import("@/lib/seller-w9.server")).assertSellerW9ForProperty(await adminDb(), { userId: context.userId, propertyId: data.propertyId });
      // Also the fee for a second kept share: the agreement can't be signed before both.
      await (await import("@/lib/enrollment-fee.server")).assertSecondShareFee((await adminDb()) as never, data.propertyId);
      return { ok: true, message: null };
    } catch (e) {
      return { ok: false, message: e instanceof Error ? e.message : "The W-9 could not be checked." };
    }
  });
