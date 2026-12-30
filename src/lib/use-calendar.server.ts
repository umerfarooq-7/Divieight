/**
 * The calendar from before the Use Schedule (Exhibit C). Its tables are read only: nobody picks a week any more. A home shows it as "Earlier calendar" until its first
 * Use Schedule is published.
 */
import { loadOwnerProperty } from "@/lib/owner.functions";
import { rankedHolders } from "@/lib/ranked-holders.server";
import { holderFor } from "@/lib/votes.server";

type Db = { from: (t: string) => any };
const FORMER_HOLDER = "Former holder";

interface YearRow {
  id: string;
  property_id: string;
  year: number;
}
interface WeekRow {
  week_number: number;
  start_date: string;
  end_date: string;
  is_holiday: boolean;
  holder_key: string | null;
}

async function yearWeeks(db: Db, year: YearRow): Promise<WeekRow[]> {
  const { data } = await db
    .from("use_calendar_weeks")
    .select("week_number, start_date, end_date, is_holiday, holder_key")
    .eq("property_id", year.property_id)
    .eq("year", year.year)
    .order("week_number", { ascending: true });
  return (data ?? []) as WeekRow[];
}

const hasSchedule = async (db: Db, propertyId: string) => {
  const { data } = await db.from("use_schedule_years").select("id").eq("property_id", propertyId).eq("status", "published").limit(1);
  return Boolean(data?.length);
};

export interface OwnerCalendar {
  allowed: boolean;
  years: number[];
  year: { year: number; myPicked: number } | null;
  weeks: Array<{ weekNumber: number; startDate: string; endDate: string; isHoliday: boolean; state: "mine" | "other" | "open"; holderName: string | null }>;
}

export async function ownerCalendar(db: Db, userId: string, propertyId: string, requestedYear: number | null): Promise<OwnerCalendar> {
  const holder = await holderFor(db, userId, propertyId);
  if (!holder) return { allowed: false, years: [], year: null, weeks: [] };
  const nothing: OwnerCalendar = { allowed: true, years: [], year: null, weeks: [] };
  if (await hasSchedule(db, propertyId)) return nothing;
  const { data, error } = await db.from("use_calendar_years").select("id, property_id, year").eq("property_id", propertyId).neq("status", "draft").order("year", { ascending: false });
  const years = error ? [] : ((data ?? []) as YearRow[]);
  if (!years.length) return nothing;
  const year = years.find((y) => y.year === requestedYear) ?? years.find((y) => y.year === new Date().getUTCFullYear()) ?? years[0]!;
  const weeks = await yearWeeks(db, year);

  // Other owners are named only once ownership is active, as on the roster.
  const access = await loadOwnerProperty(db as never, userId, propertyId);
  const names = access.access === "active" ? new Map((await rankedHolders(db, propertyId)).map((h) => [h.holderKey, h.name])) : new Map<string, string>();
  return {
    allowed: true,
    years: years.map((y) => y.year),
    year: { year: year.year, myPicked: weeks.filter((w) => w.holder_key === holder.holderKey).length },
    weeks: weeks.map((w) => {
      const mine = w.holder_key === holder.holderKey;
      return {
        weekNumber: w.week_number,
        startDate: w.start_date,
        endDate: w.end_date,
        isHoliday: w.is_holiday,
        state: mine ? "mine" : w.holder_key ? "other" : "open",
        holderName: mine ? "You" : w.holder_key ? (names.get(w.holder_key) ?? "Another owner") : null,
      };
    }),
  };
}

/** Dashboard snapshot: this holder's next stays. */
export async function nextStays(db: Db, propertyId: string, holderKey: string, limit = 3) {
  // From its first published Use Schedule on, a home uses that one.
  const { nextUseWeeks } = await import("@/lib/use-schedule-next.server");
  const scheduled = await nextUseWeeks(db as never, propertyId, holderKey, limit);
  if (scheduled) return scheduled;
  const { data, error } = await db
    .from("use_calendar_weeks")
    .select("year, week_number, start_date, end_date")
    .eq("property_id", propertyId)
    .eq("holder_key", holderKey)
    .gte("end_date", new Date().toISOString().slice(0, 10))
    .order("start_date", { ascending: true })
    .limit(limit);
  if (error) return [];
  return ((data ?? []) as Array<{ year: number; week_number: number; start_date: string; end_date: string }>).map((w) => ({
    weekNumber: w.week_number,
    startDate: w.start_date,
    endDate: w.end_date,
  }));
}

export async function adminCalendar(db: Db, propertyId: string) {
  const { data } = await db.from("use_calendar_years").select("id, property_id, year").eq("property_id", propertyId).order("year", { ascending: false });
  const nameOf = new Map((await rankedHolders(db, propertyId)).map((h) => [h.holderKey, h.name]));
  const years = [];
  for (const year of (data ?? []) as YearRow[])
    years.push({
      id: year.id,
      year: year.year,
      weeks: (await yearWeeks(db, year)).map((w) => ({
        weekNumber: w.week_number,
        startDate: w.start_date,
        holderName: w.holder_key ? (nameOf.get(w.holder_key) ?? FORMER_HOLDER) : null,
      })),
    });
  return { years };
}
