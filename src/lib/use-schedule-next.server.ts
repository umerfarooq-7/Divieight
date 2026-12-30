/** Imports nothing that runs: the dashboard's loader reaches this file, and what it imports would end up in the browser build. */
import type { UseScheduleDb } from "@/lib/use-schedule.server";

type Db = UseScheduleDb;

/** The next weeks of one Owner. Null while the home has no published schedule, so the earlier calendar still counts. */
export async function nextUseWeeks(
  db: Db,
  propertyId: string,
  ownerKey: string,
  limit: number,
  now = new Date(),
) {
  const { data: years, error } = await db
    .from("use_schedule_years")
    .select("id")
    .eq("property_id", propertyId)
    .eq("status", "published");
  if (error || !years?.length) return null;
  const { data, error: failed } = await db
    .from("use_schedule_weeks")
    .select("week_number, start_date, end_date")
    .eq("property_id", propertyId)
    .in(
      "year_id",
      years.map((y: { id: string }) => y.id),
    )
    .eq("owner_key", ownerKey)
    .order("start_date", { ascending: true });
  if (failed) throw new Error(failed.message);
  const today = now.toISOString().slice(0, 10);
  return ((data ?? []) as Array<{ week_number: number; start_date: string; end_date: string }>)
    .filter((w) => w.end_date >= today)
    .slice(0, limit)
    .map((w) => ({ weekNumber: w.week_number, startDate: w.start_date, endDate: w.end_date }));
}
