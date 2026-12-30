import { createServerFn } from "@tanstack/react-start";
import { requireSupabaseAuth } from "@/integrations/supabase/auth-middleware";

/** Callable surface for the second person on a Buyer Account: their invitation, and the account their login belongs to. */

type Db = { from: (t: string) => any };

async function adminDb(): Promise<Db> {
  const { supabaseAdmin } = await import("@/integrations/supabase/admin.server");
  return supabaseAdmin as unknown as Db;
}

async function server() {
  return import("@/lib/co-buyer-members.server");
}

const text = (value: unknown, label: string, max: number) => {
  const t = String(value ?? "").trim();
  if (!t) throw new Error(`Enter ${label}`);
  return t.slice(0, max);
};

/** The account behind this login, for the shared pages. */
export const getMyAccountRowFn = createServerFn({ method: "GET" })
  .middleware([requireSupabaseAuth])
  .handler(async ({ context }) => {
    try {
      return await (await server()).accountRowForLogin(await adminDb(), { userId: context.userId });
    } catch {
      return null;
    }
  });

async function request() {
  try {
    const { getRequest, getRequestIP } = await import("@tanstack/react-start/server");
    return { ip: getRequestIP({ xForwardedFor: true }) ?? null, userAgent: getRequest().headers.get("user-agent") };
  } catch {
    return { ip: null, userAgent: null };
  }
}

export const getAdviceNoticeStateFn = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((input: { actingMemberId: string }) => ({ actingMemberId: text(input?.actingMemberId, "who is acting", 64) }))
  .handler(async ({ data, context }) => (await server()).adviceNoticeState(await adminDb(), { userId: context.userId, ...data }));

export const acceptAdviceNoticeFn = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((input: { actingMemberId: string }) => ({ actingMemberId: text(input?.actingMemberId, "who is acting", 64) }))
  .handler(async ({ data, context }) => {
    await (await server()).acceptAdviceNotice(await adminDb(), { userId: context.userId, ...data, request: await request() });
    return { ok: true };
  });

export const inviteCoBuyerFn = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((input: { name: string; email: string }) => ({ name: text(input?.name, "their full name", 100), email: text(input?.email, "their email", 254) }))
  .handler(async ({ data, context }) => (await server()).inviteCoBuyer(await adminDb(), { userId: context.userId, ...data }));

export const resendCoBuyerInviteFn = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .handler(async ({ context }) => (await server()).resendCoBuyerInvite(await adminDb(), { userId: context.userId }));

export const removeCoBuyerFn = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .handler(async ({ context }) => {
    await (await server()).removeCoBuyer(await adminDb(), { userId: context.userId });
    return { ok: true };
  });

/** Public: what an invitation link shows before sign-up. Nothing is returned for a link that isn't live. */
export const previewCoBuyerInviteFn = createServerFn({ method: "GET" })
  .inputValidator((input: { token: string }) => ({ token: text(input?.token, "an invitation", 200) }))
  .handler(async ({ data }) => (await server()).previewCoBuyerInvite(await adminDb(), data));

/** The signed-in person claims the invitation sent to their address. */
export const claimCoBuyerInviteFn = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((input: { token: string }) => ({ token: text(input?.token, "an invitation", 200) }))
  .handler(async ({ data, context }) => {
    const email = String((context.claims as { email?: string } | undefined)?.email ?? "");
    return (await server()).claimCoBuyerInvite(await adminDb(), { userId: context.userId, email, token: data.token });
  });

/** An older account whose two people share one login: invite the second person to create their own. */
export const inviteExistingMemberFn = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .handler(async ({ context }) => (await server()).inviteExistingMember(await adminDb(), { userId: context.userId }));
