/** A whole use year against the rules, as the Administrator sees it: each rule passed or failed. Pure, so the page can try an exchange before anything is saved. */
import {
  brokenRules,
  OPEN_WEEKS_PER_PLACE,
  PLACES,
  type Reason,
} from "@/lib/use-schedule/allocate";
import type { HolidayKey } from "@/lib/use-schedule/dates";

export interface Week {
  id: string;
  /** 1 for the first week of the use year. */
  number: number;
  startDate: string;
  endDate: string;
  kind: "holiday" | "set_aside" | "open";
  holiday: HolidayKey | null;
  label: string | null;
  place: number | null;
  owner: string | null;
}

export interface Check {
  label: string;
  passed: boolean;
}

/** `setAside` are the Fridays the calendar sets aside for this year. */
export function checkSchedule(
  weeks: Week[],
  previousOwner: string | null,
  setAside: string[],
): { checks: Check[]; reasons: Reason[] } {
  const reasons = brokenRules(weeks, previousOwner);
  const places = Array.from({ length: PLACES }, (_, i) => weeks.filter((w) => w.place === i + 1));
  const aside = weeks.filter((w) => w.kind === "set_aside").map((w) => w.startDate);
  return {
    checks: [
      {
        label: `${PLACES * (OPEN_WEEKS_PER_PLACE + 1)} weeks have an Owner`,
        passed: weeks.filter((w) => w.owner).length === PLACES * (OPEN_WEEKS_PER_PLACE + 1),
      },
      {
        label: "Every share has six weeks: one holiday and five others",
        passed: places.every(
          (p) =>
            p.filter((w) => w.kind === "holiday").length === 1 &&
            p.filter((w) => w.kind === "open").length === OPEN_WEEKS_PER_PLACE,
        ),
      },
      {
        label: "Nobody has two weeks in a row",
        passed: !reasons.some((r) => r.rule === "back_to_back"),
      },
      {
        label: "Everyone has a week in every season",
        passed: !reasons.some((r) => r.rule === "season"),
      },
      {
        label: "The right weeks are set aside",
        passed: aside.length === setAside.length && aside.every((d) => setAside.includes(d)),
      },
    ],
    reasons,
  };
}

/** The same year with two weeks exchanged between their Owners. */
export function exchangeWeeks(weeks: Week[], a: number, b: number): Week[] {
  const [first, second] = [weeks.find((w) => w.number === a)!, weeks.find((w) => w.number === b)!];
  const give = (w: Week, from: Week) => ({ ...w, place: from.place, owner: from.owner });
  return weeks.map((w) => (w === first ? give(w, second) : w === second ? give(w, first) : w));
}
