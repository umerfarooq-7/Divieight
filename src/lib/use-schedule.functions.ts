import { createServerFn } from "@tanstack/react-start";
import { requireSupabaseAuth } from "@/integrations/supabase/auth-middleware";

/** Callable surface for the Use Schedule (Exhibit C). */

async function adminDb() {
  const { supabaseAdmin } = await import("@/integrations/supabase/admin.server");
  return supabaseAdmin as never;
}

const server = () => import("@/lib/use-schedule.server");
const adminServer = () => import("@/lib/use-schedule-admin.server");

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
const whole = (value: unknown, label: string) => {
  const n = Number(value);
  if (!Number.isInteger(n) || n < 1) throw new Error(`Missing ${label}`);
  return n;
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
    return (await adminServer()).adminPage(await adminDb(), data.propertyId);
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

export const setUseWindow = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator(
    (input: {
      propertyId: string;
      number: number;
      opensAt: string;
      closesAt: string;
      plannedClosingDate?: string | null;
    }) => {
      const planned = optional(input?.plannedClosingDate) ?? null;
      if (planned && !/^\d{4}-\d{2}-\d{2}$/.test(planned))
        throw new Error("Enter a valid planned closing date");
      return {
        propertyId: required(input?.propertyId, "property"),
        number: whole(input?.number, "use year"),
        opensAt: moment(input?.opensAt, "opening time"),
        closesAt: moment(input?.closesAt, "closing time"),
        plannedClosingDate: planned,
      };
    },
  )
  .handler(async ({ data: { propertyId, ...window }, context }) => {
    await requireAdmin(context);
    return (await adminServer()).setWindow(await adminDb(), context.userId, propertyId, window);
  });

export const getUseYearReview = createServerFn({ method: "GET" })
  .middleware([requireSupabaseAuth])
  .inputValidator((input: { yearId: string }) => ({ yearId: required(input?.yearId, "year") }))
  .handler(async ({ data, context }) => {
    await requireAdmin(context);
    return (await adminServer()).reviewYear(await adminDb(), data.yearId);
  });

export const exchangeDraftUseWeeks = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator(
    (input: { yearId: string; version: number; weekA: number; weekB: number; reason: string }) => ({
      yearId: required(input?.yearId, "year"),
      version: whole(input?.version, "draft"),
      weekA: whole(input?.weekA, "first week"),
      weekB: whole(input?.weekB, "second week"),
      reason: required(input?.reason, "reason"),
    }),
  )
  .handler(async ({ data, context }) => {
    await requireAdmin(context);
    return (await adminServer()).exchangeDraftWeeks(await adminDb(), context.userId, data);
  });

export const publishUseYear = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((input: { yearId: string; version: number; problemReason?: string | null }) => ({
    yearId: required(input?.yearId, "year"),
    version: whole(input?.version, "draft"),
    problemReason: optional(input?.problemReason) ?? null,
  }))
  .handler(async ({ data, context }) => {
    await requireAdmin(context);
    return (await adminServer()).publishYear(await adminDb(), context.userId, data);
  });

export const getUseScheduleOverview = createServerFn({ method: "GET" })
  .middleware([requireSupabaseAuth])
  .handler(async ({ context }) => {
    await requireAdmin(context);
    return (await adminServer()).overview(await adminDb());
  });

/** Sends the published schedule to the Local Property Manager again, or for the first time when one was entered later. */
export const sendScheduleToManager = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((input: { yearId: string }) => ({ yearId: required(input?.yearId, "year") }))
  .handler(async ({ data, context }) => {
    await requireAdmin(context);
    const { sendManagerSchedule } = await import("@/lib/use-schedule-manager.server");
    return { result: await sendManagerSchedule(await adminDb(), data.yearId, new Date(), true) };
  });

const exchangeServer = () => import("@/lib/use-schedule-exchange.server");

/** An Owner asks another Owner for a week, or gives one away. Nothing changes until both agree and the Administrator records it. */
export const askWeekExchange = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator(
    (input: {
      propertyId: string;
      weekId: string;
      otherWeekId?: string | null;
      toPlace?: number | null;
      note?: string | null;
    }) => {
      const note = optional(input?.note) ?? null;
      if (note && note.length > 500) throw new Error("Keep the note under 500 characters");
      return {
        propertyId: required(input?.propertyId, "property"),
        weekId: required(input?.weekId, "week"),
        otherWeekId: optional(input?.otherWeekId) ?? null,
        toPlace: input?.toPlace ? whole(input.toPlace, "Owner") : null,
        note,
      };
    },
  )
  .handler(async ({ data, context }) =>
    (await exchangeServer()).askExchange(await adminDb(), context.userId, data),
  );

export const answerWeekExchange = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((input: { id: string; answer: "agreed" | "declined" | "withdrawn" }) => {
    if (!["agreed", "declined", "withdrawn"].includes(input?.answer))
      throw new Error("Agree or decline");
    return { id: required(input.id, "request"), answer: input.answer };
  })
  .handler(async ({ data, context }) =>
    (await exchangeServer()).answerExchange(await adminDb(), context.userId, data),
  );

export const recordWeekExchange = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator(
    (input: {
      propertyId: string;
      id?: string | null;
      weekId?: string | null;
      otherWeekId?: string | null;
      to?: string | null;
      confirmation?: string | null;
    }) => ({
      propertyId: required(input?.propertyId, "property"),
      id: optional(input?.id) ?? null,
      weekId: optional(input?.weekId) ?? null,
      otherWeekId: optional(input?.otherWeekId) ?? null,
      to: optional(input?.to) ?? null,
      confirmation: optional(input?.confirmation) ?? null,
    }),
  )
  .handler(async ({ data, context }) => {
    await requireAdmin(context);
    return (await exchangeServer()).recordExchange(await adminDb(), context.userId, data);
  });

export const getOwnerSchedule = createServerFn({ method: "GET" })
  .middleware([requireSupabaseAuth])
  .inputValidator((input: { propertyId: string }) => ({
    propertyId: required(input?.propertyId, "property"),
  }))
  .handler(async ({ data, context }) => {
    const { ownerSchedule } = await import("@/lib/use-schedule-owner.server");
    return ownerSchedule(await adminDb(), context.userId, data.propertyId);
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
