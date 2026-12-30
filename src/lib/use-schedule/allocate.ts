/**
 * Use Schedule allocation (Exhibit C, 23 December 2026: C.6, C.7(b) and (c), C.8, C.10(d)). Pure: the same input always gives the same schedule.
 *
 * Eight places, one per share. Each place gets one holiday week from its list and five open weeks. All of one Owner's weeks count together, so an Owner
 * with two shares never has two weeks in a row either. A year that breaks a rule is never "complete": it goes to the Administrator with the reasons.
 */
import { type HolidayKey, type UseYear } from "@/lib/use-schedule/dates";

export const PLACES = 8;
export const OPEN_WEEKS_PER_PLACE = 5;

export interface Place {
  /** Names the place, for example its share. */
  id: string;
  owner: string;
  /** Holidays, first choice first. Can be empty or partial. */
  preferences: HolidayKey[];
}

export type Season = "winter" | "spring" | "summer" | "fall";
export const SEASONS: Season[] = ["winter", "spring", "summer", "fall"];

/** The season of the Friday a week begins. */
export const seasonOf = (startDate: string): Season =>
  SEASONS[Math.floor((Number(startDate.slice(5, 7)) % 12) / 3)]!;

export interface AllocatedWeek {
  index: number;
  startDate: string;
  endDate: string;
  kind: "holiday" | "set_aside" | "open";
  label: string | null;
  /** Null for a set-aside week. */
  placeId: string | null;
  owner: string | null;
}

export type Decision =
  | {
      type: "holiday";
      placeId: string;
      owner: string;
      holiday: HolidayKey;
      week: number;
      choice: number | null;
      basis: "preference" | "earliest_free" | "back_to_back_unavoidable";
      skipped: HolidayKey[];
    }
  | { type: "open"; placeId: string; owner: string; week: number }
  | { type: "exchange"; week: number; withWeek: number; owners: [string, string] }
  | { type: "no_exchange"; week: number; owner: string }
  /** Two open weeks exchanged in the draft by the Administrator. */
  | {
      type: "admin_exchange";
      week: number;
      withWeek: number;
      owners: [string, string];
      reason: string;
    };

export interface Reason {
  rule: "calendar" | "back_to_back" | "season";
  owner: string | null;
  weeks: number[];
  message: string;
}

export interface Allocation {
  status: "complete" | "needs_administrator";
  reasons: Reason[];
  weeks: AllocatedWeek[];
  log: Decision[];
}

/** The order of a use year: Priority Rank order in year 1, and every later year the first place moves to the end. */
export function orderForYear<T>(yearOneOrder: T[], number: number): T[] {
  if (!yearOneOrder.length) return [];
  const shift = (number - 1) % yearOneOrder.length;
  return [...yearOneOrder.slice(shift), ...yearOneOrder.slice(0, shift)];
}

/** `places` are in this year's order. `previousOwner` has the last week of the use year before (null in year 1, or when that week was set aside). */
export function allocate(year: UseYear, places: Place[], previousOwner: string | null): Allocation {
  if (places.length !== PLACES)
    throw new Error(`A schedule needs ${PLACES} places, one per share.`);
  if (new Set(places.map((p) => p.id)).size !== PLACES)
    throw new Error("Each place needs its own id.");

  const log: Decision[] = [];
  const holder: Array<Place | null> = year.weeks.map(() => null);
  const result = (reasons: Reason[]): Allocation => ({
    status: reasons.length ? "needs_administrator" : "complete",
    reasons,
    weeks: year.weeks.map((w, i) => ({
      index: w.index,
      startDate: w.startDate,
      endDate: w.endDate,
      kind: w.kind,
      label: w.label,
      placeId: holder[i]?.id ?? null,
      owner: holder[i]?.owner ?? null,
    })),
    log,
  });
  if (year.problems.length)
    return result(
      year.problems.map((message) => ({ rule: "calendar", owner: null, weeks: [], message })),
    );

  /** The Owner of a week; -1 is the last week of the year before. */
  const ownerAt = (week: number) => (week === -1 ? previousOwner : (holder[week]?.owner ?? null));
  const breaks = (week: number, owner = ownerAt(week)) =>
    owner !== null && (ownerAt(week - 1) === owner || ownerAt(week + 1) === owner);

  // ---- Holidays: down the order, the highest free choice -------------------------
  const free = year.weeks
    .filter((w) => w.kind === "holiday")
    .map((w) => ({ key: w.holiday!, week: w.index }));
  for (const place of places) {
    const wanted = [...new Set(place.preferences)].flatMap((key) =>
      free.filter((h) => h.key === key),
    );
    // After the list: the earliest-dated free holiday.
    const candidates = [...wanted, ...free.filter((h) => !wanted.includes(h))];
    const chosen = candidates.find((h) => !breaks(h.week, place.owner)) ?? candidates[0]!;
    const unavoidable = breaks(chosen.week, place.owner);
    const choice = place.preferences.indexOf(chosen.key);
    log.push({
      type: "holiday",
      placeId: place.id,
      owner: place.owner,
      holiday: chosen.key,
      week: chosen.week,
      choice: choice < 0 ? null : choice + 1,
      basis: unavoidable ? "back_to_back_unavoidable" : choice < 0 ? "earliest_free" : "preference",
      skipped: unavoidable ? [] : candidates.slice(0, candidates.indexOf(chosen)).map((h) => h.key),
    });
    holder[chosen.week] = place;
    free.splice(free.indexOf(chosen), 1);
  }

  // ---- Open weeks: one at a time in the same order ----------------------------------
  const open = year.weeks.filter((w) => w.kind === "open").map((w) => w.index);
  open.forEach((week, i) => {
    const place = places[i % PLACES]!;
    holder[week] = place;
    log.push({ type: "open", placeId: place.id, owner: place.owner, week });
  });

  // ---- Two weeks in a row: exchange with the nearest open week of another Owner --------
  const owners = [...new Set(places.map((p) => p.owner))];
  const missingSeasons = (owner: string) =>
    SEASONS.filter(
      (s) => !holder.some((p, i) => p?.owner === owner && seasonOf(year.weeks[i]!.startDate) === s),
    );
  const swap = (a: number, b: number) => ([holder[a], holder[b]] = [holder[b]!, holder[a]!]);
  for (const week of open) {
    if (!breaks(week)) continue;
    const owner = ownerAt(week)!;
    const nearest = open
      .filter((o) => ownerAt(o) !== owner)
      .sort((a, b) => Math.abs(a - week) - Math.abs(b - week) || a - b);
    const other = nearest.find((o) => {
      const pair = [owner, ownerAt(o)!];
      const before = pair.map((p) => missingSeasons(p).length);
      swap(week, o);
      const good =
        !breaks(week) && !breaks(o) && pair.every((p, i) => missingSeasons(p).length <= before[i]!);
      swap(week, o);
      return good;
    });
    if (other === undefined) {
      log.push({ type: "no_exchange", week, owner });
      continue;
    }
    log.push({ type: "exchange", week, withWeek: other, owners: [owner, ownerAt(other)!] });
    swap(week, other);
  }

  // ---- The whole year once more ------------------------------------------------------
  return result(
    brokenRules(
      year.weeks.map((w, i) => ({ ...w, owner: holder[i]?.owner ?? null })),
      previousOwner,
      owners,
    ),
  );
}

/** C.8(b) and (c) for a finished year: two weeks in a row for one Owner, and an Owner without a week in every season. */
export function brokenRules(
  weeks: Array<{ startDate: string; label: string | null; owner: string | null }>,
  previousOwner: string | null,
  owners = [...new Set(weeks.flatMap((w) => w.owner ?? []))],
): Reason[] {
  const reasons: Reason[] = [];
  const ownerAt = (i: number) => (i === -1 ? previousOwner : weeks[i]!.owner);
  const named = (i: number) =>
    i === -1
      ? "the last week of the previous use year"
      : `${new Date(`${weeks[i]!.startDate}T12:00:00Z`).toLocaleDateString("en-US", { timeZone: "UTC", month: "short", day: "numeric", year: "numeric" })}${weeks[i]!.label ? ` (${weeks[i]!.label})` : ""}`;
  for (let i = 0; i < weeks.length; i++)
    if (ownerAt(i) !== null && ownerAt(i) === ownerAt(i - 1))
      reasons.push({
        rule: "back_to_back",
        owner: ownerAt(i),
        weeks: [i - 1, i],
        message: `Two weeks in a row for one Owner: ${named(i - 1)} and ${named(i)}.`,
      });
  for (const owner of owners)
    for (const season of SEASONS)
      if (!weeks.some((w) => w.owner === owner && seasonOf(w.startDate) === season))
        reasons.push({
          rule: "season",
          owner,
          weeks: [],
          message: `One Owner has no week in ${season}.`,
        });
  return reasons;
}
