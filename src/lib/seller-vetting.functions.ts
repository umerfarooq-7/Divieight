import { createServerFn } from "@tanstack/react-start";
import { requireSupabaseAuth } from "@/integrations/supabase/auth-middleware";

/** Callable surface for the vetting of a seller who keeps shares. */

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

export const getSellerVetting = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .handler(async ({ context }) => (await import("@/lib/seller-vetting.server")).vettingState(await adminDb(), context.userId));

export const submitVettingIdentityFn = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((input: { idDocumentNumber: string; idDocumentPath: string | null }) => ({
    idDocumentNumber: String(input?.idDocumentNumber ?? "").slice(0, 60),
    idDocumentPath: input?.idDocumentPath ? String(input.idDocumentPath).slice(0, 500) : null,
  }))
  .handler(async ({ data, context }) => (await import("@/lib/seller-vetting.server")).submitVettingIdentity(await adminDb(), { userId: context.userId, ...data, request: await request() }));

export const acceptOwnerTermsFn = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((input: { topics: string[] }) => ({ topics: (Array.isArray(input?.topics) ? input.topics : []).map(String).slice(0, 10) }))
  .handler(async ({ data, context }) => (await import("@/lib/seller-vetting.server")).acceptOwnerTerms(await adminDb(), { userId: context.userId, ...data, request: await request() }));
