import { createServerFn } from "@tanstack/react-start";
import { requireSupabaseAuth } from "@/integrations/supabase/auth-middleware";

/** The earlier calendar, only to read. */

async function adminDb() {
  const { supabaseAdmin } = await import("@/integrations/supabase/admin.server");
  return supabaseAdmin as never;
}

async function server() {
  return import("@/lib/use-calendar.server");
}

async function requireAdmin(context: { supabase: any; userId: string }) {
  const { data } = await context.supabase.rpc("has_role", { _user_id: context.userId, _role: "admin" });
  if (!data) throw new Error("Not authorized");
}

const required = (value: unknown, label: string) => {
  const text = String(value ?? "").trim();
  if (!text) throw new Error(`Missing ${label}`);
  return text;
};
const wholeNumber = (value: unknown, label: string) => {
  const n = Number(value);
  if (!Number.isInteger(n)) throw new Error(`${label} must be a whole number`);
  return n;
};

export const getOwnerCalendar = createServerFn({ method: "GET" })
  .middleware([requireSupabaseAuth])
  .inputValidator((input: { propertyId: string; year?: number | null }) => ({
    propertyId: required(input?.propertyId, "property"),
    year: input?.year != null ? wholeNumber(input.year, "Year") : null,
  }))
  .handler(async ({ data, context }) => (await server()).ownerCalendar(await adminDb(), context.userId, data.propertyId, data.year));

export const getAdminCalendar = createServerFn({ method: "GET" })
  .middleware([requireSupabaseAuth])
  .inputValidator((input: { propertyId: string }) => ({ propertyId: required(input?.propertyId, "property") }))
  .handler(async ({ data, context }) => {
    await requireAdmin(context);
    return (await server()).adminCalendar(await adminDb(), data.propertyId);
  });
