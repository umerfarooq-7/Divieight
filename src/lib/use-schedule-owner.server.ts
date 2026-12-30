/** The published Use Schedule as an Owner sees it (C.9): every week and who has it. In year 1 also the buyers of the home, before closing. No Digital Key is asked for. */
import { loadWeeks, ownerNames } from "@/lib/use-schedule-admin.server";
import { myExchanges, type MyExchange } from "@/lib/use-schedule-exchange.server";
import type { Week } from "@/lib/use-schedule/check";
import {
  homeLabel,
  holdsShare,
  loadHome,
  loadSettings,
  loadYears,
  ownerKeys,
  read,
  type UseScheduleDb,
} from "@/lib/use-schedule.server";

type Db = UseScheduleDb;

export interface OwnerWeek extends Omit<Week, "owner" | "place"> {
  owner: string | null;
  mine: boolean;
}
export interface OwnerSchedule {
  allowed: boolean;
  home: { id: string; label: string; timeZone: string; offSeason: string[] } | null;
  /** The newest first. */
  years: Array<{ number: number; startDate: string; endDate: string; weeks: OwnerWeek[] }>;
  /** Credits for set-aside weeks (Operating Agreement 5.a.4), the newest first. */
  credits: Array<{ weekStart: string; amountCents: number; creditedOn: string }>;
  /** Null when exchanges are not available. */
  exchanges: { owners: Array<{ place: number; name: string }>; list: MyExchange[] } | null;
}

export async function ownerSchedule(
  db: Db,
  userId: string,
  propertyId: string,
): Promise<OwnerSchedule> {
  const keys = await ownerKeys(db, userId);
  if (!(await holdsShare(db, propertyId, keys)))
    return { allowed: false, home: null, years: [], credits: [], exchanges: null };
  const settings = await loadSettings(db, propertyId);
  const published = (await loadYears(db, propertyId))
    .filter((y) => y.status === "published")
    .reverse();
  if (!settings?.time_zone || !published.length)
    return { allowed: true, home: null, years: [], credits: [], exchanges: null };
  const weeks = await Promise.all(published.map((y) => loadWeeks(db, y.id)));
  const names = await ownerNames(
    db,
    weeks.flat().map((w) => w.owner),
  );
  return {
    allowed: true,
    home: {
      id: propertyId,
      label: homeLabel(await loadHome(db, propertyId)),
      timeZone: settings.time_zone,
      offSeason: [settings.spring_date, settings.fall_date].filter((d): d is string => Boolean(d)),
    },
    years: published.map((y, i) => ({
      number: y.year_number,
      startDate: y.start_date,
      endDate: y.end_date,
      weeks: weeks[i]!.map(({ place: _place, owner, ...w }) => ({
        ...w,
        owner: owner ? names[owner]! : null,
        mine: owner !== null && keys.includes(owner),
      })),
    })),
    credits: await myCredits(db, propertyId, keys),
    exchanges: await myExchanges(db, propertyId, keys),
  };
}

async function myCredits(db: Db, propertyId: string, keys: string[]) {
  try {
    const rows = await read<Array<{
      week_start: string;
      amount_cents: number;
      credited_on: string;
    }> | null>(
      db
        .from("use_schedule_credits")
        .select("week_start, amount_cents, credited_on")
        .eq("property_id", propertyId)
        .in("owner_key", keys)
        .order("week_start", { ascending: false }),
    );
    return (rows ?? []).map((r) => ({
      weekStart: r.week_start,
      amountCents: Number(r.amount_cents),
      creditedOn: r.credited_on,
    }));
  } catch (e) {
    // The schedule is shown also before use-schedule-credits.sql has been run.
    console.error("[use-schedule] reading the credits failed:", (e as Error).message);
    return [];
  }
}
