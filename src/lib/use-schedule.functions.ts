import { createServerFn } from "@tanstack/react-start";
import { requireSupabaseAuth } from "@/integrations/supabase/auth-middleware";

/** Callable surface for the Use Schedule (Exhibit C). */

async function adminDb() {
  const { supabaseAdmin } = await import("@/integrations/supabase/admin.server");
  return supabaseAdmin as never;
}

const server = () => import("@/lib/use-schedule.server");

async function requireAdmin(context: { supabase: any; userId: string }) {
  const { data } = await context.supabase.rpc("has_role", {
    _user_id: context.userId,
    _role: "admin",
  });
  if (!data) throw new Error("Not authorized");
}

const required = (value: unknown, label: string) => {
  const text = String(value ?? "").trim();
  if (!text) throw new Error(`Missing ${label}`);
  return text;
};
const moment = (value: unknown, label: string) => {
  const at = new Date(required(value, label));
  if (Number.isNaN(at.getTime())) throw new Error(`Enter a valid ${label}`);
  return at.toISOString();
};
const monthDay = (value: unknown, label: string) => {
  const text = required(value, label);
  if (!/^\d{2}-\d{2}$/.test(text)) throw new Error(`Enter the ${label} as a month and a day`);
  return text;
};
/** Undefined: not given, so not changed. Empty: cleared. */
const optional = (value: unknown) =>
  value === undefined ? undefined : String(value ?? "").trim() || null;

export const getUseScheduleAdmin = createServerFn({ method: "GET" })
  .middleware([requireSupabaseAuth])
  .inputValidator((input: { propertyId: string }) => ({
    propertyId: required(input?.propertyId, "property"),
  }))
  .handler(async ({ data, context }) => {
    await requireAdmin(context);
    return (await server()).adminUseSchedule(await adminDb(), data.propertyId);
  });

export const saveUseScheduleSettings = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator(
    (input: {
      propertyId: string;
      springDate?: string;
      fallDate?: string;
      timeZone?: string;
      propertyManagerName?: string | null;
      propertyManagerEmail?: string | null;
      administratorCompensationCents?: number | null;
    }) => {
      const email = optional(input?.propertyManagerEmail);
      if (email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email))
        throw new Error("Enter a valid email address for the property manager");
      const cents = input?.administratorCompensationCents;
      if (cents != null && (!Number.isInteger(cents) || cents < 0))
        throw new Error("Enter the Administrator Compensation as an amount of zero or more");
      return {
        propertyId: required(input?.propertyId, "property"),
        settings: {
          springDate:
            input.springDate === undefined
              ? undefined
              : monthDay(input.springDate, "spring off-season date"),
          fallDate:
            input.fallDate === undefined
              ? undefined
              : monthDay(input.fallDate, "fall off-season date"),
          timeZone:
            input.timeZone === undefined ? undefined : required(input.timeZone, "time zone"),
          propertyManagerName: optional(input.propertyManagerName),
          propertyManagerEmail: email,
          administratorCompensationCents: cents,
        },
      };
    },
  )
  .handler(async ({ data, context }) => {
    await requireAdmin(context);
    return (await server()).saveSettings(
      await adminDb(),
      context.userId,
      data.propertyId,
      data.settings,
    );
  });

export const setFirstUseWindow = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator(
    (input: {
      propertyId: string;
      opensAt: string;
      closesAt: string;
      plannedClosingDate?: string | null;
    }) => {
      const planned = optional(input?.plannedClosingDate) ?? null;
      if (planned && !/^\d{4}-\d{2}-\d{2}$/.test(planned))
        throw new Error("Enter a valid planned closing date");
      return {
        propertyId: required(input?.propertyId, "property"),
        opensAt: moment(input?.opensAt, "opening time"),
        closesAt: moment(input?.closesAt, "closing time"),
        plannedClosingDate: planned,
      };
    },
  )
  .handler(async ({ data: { propertyId, ...window }, context }) => {
    await requireAdmin(context);
    return (await server()).setYearOneWindow(await adminDb(), context.userId, propertyId, window);
  });

export const getMyHolidayLists = createServerFn({ method: "GET" })
  .middleware([requireSupabaseAuth])
  .inputValidator((input: { propertyId: string }) => ({
    propertyId: required(input?.propertyId, "property"),
  }))
  .handler(async ({ data, context }) =>
    (await server()).myUseSchedule(await adminDb(), context.userId, data.propertyId),
  );

export const saveMyHolidayList = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((input: { yearId: string; placeNumber: number; ranking: string[] }) => {
    const placeNumber = Number(input?.placeNumber);
    if (!Number.isInteger(placeNumber) || placeNumber < 1 || placeNumber > 8)
      throw new Error("Choose one of your places");
    if (!Array.isArray(input.ranking)) throw new Error("List at least one holiday");
    return {
      yearId: required(input.yearId, "year"),
      placeNumber,
      ranking: input.ranking.map(String),
    };
  })
  .handler(async ({ data, context }) =>
    (await server()).saveMyList(await adminDb(), context.userId, data),
  );
