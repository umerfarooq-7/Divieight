/**
 * Use Schedule dates (Exhibit C, 23 December 2026: C.2 to C.5 and C.11). Pure: no database, no clock.
 *
 * Every date is a plain calendar date, YYYY-MM-DD. Inside this file a date is a day number (days since 1970-01-01), so no computer's time zone can move it.
 * The times below are the property's own local time.
 */

export const CHECK_IN_TIME = "16:00";
export const CHECK_OUT_TIME = "10:00";
/** Housekeeping: from check-out to check-in on each changeover Friday. */
export const OPEN_WEEKS = 40;
export const SELECTION_OPENS_DAYS_BEFORE = 32;
export const SELECTION_DAYS = 21;

export type HolidayKey =
  | "new_years"
  | "mlk"
  | "presidents"
  | "memorial"
  | "independence"
  | "labor"
  | "thanksgiving"
  | "christmas";

export const HOLIDAY_NAMES: Record<HolidayKey, string> = {
  new_years: "New Year's Day",
  mlk: "Martin Luther King Jr. Day",
  presidents: "Presidents Day",
  memorial: "Memorial Day",
  independence: "Independence Day",
  labor: "Labor Day",
  thanksgiving: "Thanksgiving Day",
  christmas: "Christmas Day",
};
export const HOLIDAY_KEYS = Object.keys(HOLIDAY_NAMES) as HolidayKey[];

/** The property's two off-season dates, month and day: "04-15". */
export interface OffSeasonDates {
  spring: string;
  fall: string;
}

export interface ScheduleWeek {
  /** 0 for the first week of the use year. */
  index: number;
  /** The Friday it begins, at CHECK_IN_TIME. */
  startDate: string;
  /** The Friday it ends, at CHECK_OUT_TIME: also the day the next week begins. */
  endDate: string;
  kind: "holiday" | "set_aside" | "open";
  holiday: HolidayKey | null;
  /** "Memorial Day", or "Memorial Day (nearest week)" when the holiday itself falls outside this use year. */
  label: string | null;
}

export interface UseYear {
  number: number;
  startDate: string;
  /** The day the next use year starts. */
  endDate: string;
  weeks: ScheduleWeek[];
  /** Null in year 1, whose selection is opened by the Administrator. Both days are included in full. */
  selectionWindow: { firstDay: string; lastDay: string } | null;
  /** Empty when the calendar can be used. */
  problems: string[];
}

// ---- Day numbers -------------------------------------------------------------

const DAY_MS = 86_400_000;
const FRIDAY = 5;
const dayOf = (year: number, month: number, day: number) => Date.UTC(year, month - 1, day) / DAY_MS;
const iso = (day: number) => new Date(day * DAY_MS).toISOString().slice(0, 10);
/** 0 is Sunday. 1970-01-01 was a Thursday. */
const weekday = (day: number) => (((day + 4) % 7) + 7) % 7;
const yearOf = (day: number) => new Date(day * DAY_MS).getUTCFullYear();
const daysIn = (year: number, month: number) => new Date(Date.UTC(year, month, 0)).getUTCDate();

function parseDate(date: string): number {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(date);
  const day = m ? dayOf(+m[1]!, +m[2]!, +m[3]!) : NaN;
  if (!m || iso(day) !== date) throw new Error(`"${date}" is not a date (YYYY-MM-DD).`);
  return day;
}

function parseMonthDay(monthDay: string): { month: number; day: number } {
  const m = /^(\d{2})-(\d{2})$/.exec(monthDay);
  const [month, day] = m ? [+m[1]!, +m[2]!] : [0, 0];
  if (month < 1 || month > 12 || day < 1 || day > daysIn(2028, month))
    throw new Error(`"${monthDay}" is not a month and day (MM-DD).`);
  return { month, day };
}

/** That month and day in a year. 29 February becomes the 28th in a year without one. */
const inYear = (year: number, md: { month: number; day: number }) =>
  dayOf(year, md.month, Math.min(md.day, daysIn(year, md.month)));
const fridayOnOrAfter = (day: number) => day + ((FRIDAY - weekday(day) + 7) % 7);
const nearestFriday = (day: number) => fridayOnOrAfter(day - 3);
/** The nth given weekday of a month. */
const nth = (year: number, month: number, dow: number, n: number) => {
  const first = dayOf(year, month, 1);
  return first + ((dow - weekday(first) + 7) % 7) + (n - 1) * 7;
};

// ---- Rules -------------------------------------------------------------------

function holidayIn(year: number, key: HolidayKey): number {
  switch (key) {
    case "new_years":
      return dayOf(year, 1, 1);
    case "mlk":
      return nth(year, 1, 1, 3);
    case "presidents":
      return nth(year, 2, 1, 3);
    case "memorial": {
      const last = dayOf(year, 5, 31);
      return last - ((weekday(last) - 1 + 7) % 7);
    }
    case "independence":
      return dayOf(year, 7, 4);
    case "labor":
      return nth(year, 9, 1, 1);
    case "thanksgiving":
      return nth(year, 11, 4, 4);
    case "christmas":
      return dayOf(year, 12, 25);
  }
}

/** The actual date of a holiday in a calendar year. */
export const holidayDate = (year: number, key: HolidayKey): string => iso(holidayIn(year, key));

function yearStart(closing: number, number: number): number {
  const first = fridayOnOrAfter(closing + 1);
  if (number === 1) return first;
  const d = new Date(first * DAY_MS);
  return nearestFriday(
    inYear(d.getUTCFullYear() + number - 1, { month: d.getUTCMonth() + 1, day: d.getUTCDate() }),
  );
}

/** The first day of a use year. Always counted from year 1. */
export function startOfUseYear(closingDate: string, number: number): string {
  if (!Number.isInteger(number) || number < 1) throw new Error("A use year is numbered from 1.");
  return iso(yearStart(parseDate(closingDate), number));
}

/** One use year: every week, what it is, and anything that stops the calendar from being used. */
export function buildUseYear(
  closingDate: string,
  number: number,
  offSeason: OffSeasonDates,
): UseYear {
  const start = parseDate(startOfUseYear(closingDate, number));
  const end = yearStart(parseDate(closingDate), number + 1);
  const count = (end - start) / 7;
  const weeks: ScheduleWeek[] = Array.from({ length: count }, (_, index) => ({
    index,
    startDate: iso(start + index * 7),
    endDate: iso(start + index * 7 + 7),
    kind: "open",
    holiday: null,
    label: null,
  }));
  const problems: string[] = [];
  // Every calendar year this use year could meet, and one on each side for what just misses it.
  const years = Array.from(
    { length: yearOf(end) - yearOf(start) + 3 },
    (_, i) => yearOf(start) - 1 + i,
  );

  /** The next open week from an end of the year, going inward. */
  const inward = (fromStart: boolean) =>
    (fromStart ? weeks : [...weeks].reverse()).find((w) => w.kind === "open");
  /** Which end of the year is closer to something that falls outside it. `days` are the candidates, none of them inside. On a tie, the start. */
  const closerToStart = (days: number[]) => {
    const before = Math.min(...days.filter((d) => d < start).map((d) => start - d));
    const after = Math.min(...days.filter((d) => d >= end).map((d) => d - end + 1));
    return before <= after;
  };

  // Holidays first. The ones inside the year, then the ones that missed it.
  const missedHolidays: Array<{ key: HolidayKey; dates: number[] }> = [];
  for (const key of HOLIDAY_KEYS) {
    const dates = years.map((y) => holidayIn(y, key));
    const day = dates.find((d) => d >= start && d < end); // twice in one year: the first counts
    if (day === undefined) {
      missedHolidays.push({ key, dates });
      continue;
    }
    Object.assign(weeks[Math.floor((day - start) / 7)]!, {
      kind: "holiday",
      holiday: key,
      label: HOLIDAY_NAMES[key],
    });
  }
  for (const { key, dates } of missedHolidays) {
    const week = inward(closerToStart(dates));
    if (week)
      Object.assign(week, {
        kind: "holiday",
        holiday: key,
        label: `${HOLIDAY_NAMES[key]} (nearest week)`,
      });
    else problems.push(`${HOLIDAY_NAMES[key]} has no free week in use year ${number}.`);
  }

  // Then the set-aside weeks. Each of the four is looked up on its own.
  const setAside = (week: ScheduleWeek | undefined, what: string): ScheduleWeek | undefined => {
    if (!week)
      problems.push(`The set-aside week for ${what} has no free week in use year ${number}.`);
    else if (week.kind === "holiday")
      problems.push(
        `The set-aside week for ${what} (${week.startDate}) lands on ${week.label}. Choose another off-season date.`,
      );
    else if (week.kind === "set_aside")
      problems.push(
        `The set-aside week for ${what} (${week.startDate}) is already set aside. Choose off-season dates that are further apart.`,
      );
    else {
      week.kind = "set_aside";
      return week;
    }
    return undefined;
  };
  const four = (["spring", "fall"] as const).flatMap((season) =>
    [0, 21].map((offset) => {
      const md = parseMonthDay(offSeason[season]);
      const fridays = years.map((y) => fridayOnOrAfter(inYear(y, md)) + offset);
      return {
        first: season === "spring" && offset === 0,
        what: `${offSeason[season]}${offset ? " (three weeks later)" : ""}`,
        fridays,
        inside: fridays.find((f) => f >= start && f < end),
      };
    }),
  );
  let firstSpring: ScheduleWeek | undefined;
  for (const s of [
    ...four.filter((x) => x.inside !== undefined),
    ...four.filter((x) => x.inside === undefined),
  ]) {
    // A missed week is counted in whole weeks from either end, so its Friday is measured by the week it belongs to.
    const week =
      s.inside !== undefined
        ? weeks[(s.inside - start) / 7]
        : inward(closerToStart(s.fridays.map((f) => (f < start ? f + 6 : f))));
    const placed = setAside(week, s.what);
    if (s.first) firstSpring = placed;
  }
  // A 53rd week: the one right after the first spring week. When that week is the last of the year, the nearest free one before it.
  if (count === 53 && firstSpring)
    setAside(
      weeks[firstSpring.index + 1] ?? inward(false),
      `the 53rd week, after ${offSeason.spring}`,
    );

  const open = weeks.filter((w) => w.kind === "open").length;
  if (open !== OPEN_WEEKS)
    problems.push(
      `Use year ${number} has ${open} open weeks instead of ${OPEN_WEEKS} (off-season dates ${offSeason.spring} and ${offSeason.fall}).`,
    );

  const opens = start - SELECTION_OPENS_DAYS_BEFORE;
  return {
    number,
    startDate: iso(start),
    endDate: iso(end),
    weeks,
    selectionWindow:
      number === 1 ? null : { firstDay: iso(opens), lastDay: iso(opens + SELECTION_DAYS - 1) },
    problems,
  };
}
