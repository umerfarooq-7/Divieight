/** The holiday list on the screen: order, moving, and how weeks and positions read. Pure. */
import { CHECK_IN_TIME, CHECK_OUT_TIME, type HolidayKey } from "@/lib/use-schedule/dates";

/** The saved holidays first, then the others in the order they were given (the order of the year). */
export const fullOrder = (saved: HolidayKey[], all: HolidayKey[]): HolidayKey[] => [
  ...saved,
  ...all.filter((k) => !saved.includes(k)),
];

export function moveItem<T>(list: T[], from: number, to: number): T[] {
  const rest = list.filter((_, i) => i !== from);
  return [...rest.slice(0, to), list[from]!, ...rest.slice(to)];
}

/** Where a dragged row lands: the number of other rows whose middle is above the pointer. */
export const dropIndex = (middles: number[], pointer: number, from: number): number =>
  middles.filter((m, i) => i !== from && m < pointer).length;

export function ordinal(n: number): string {
  const end = n % 100 >= 11 && n % 100 <= 13 ? "th" : (["th", "st", "nd", "rd"][n % 10] ?? "th");
  return `${n}${end}`;
}

const hour = (time: string) => {
  const h = Number(time.slice(0, 2));
  return `${h % 12 || 12}:${time.slice(3)} ${h < 12 ? "AM" : "PM"}`;
};
const day = (date: string) =>
  new Date(`${date}T12:00:00Z`).toLocaleDateString("en-US", {
    timeZone: "UTC",
    weekday: "short",
    month: "short",
    day: "numeric",
  });

/** "Fri, Dec 24, 4:00 PM to Fri, Dec 31, 10:00 AM" */
export const stayText = (start: string, end: string): string =>
  `${day(start)}, ${hour(CHECK_IN_TIME)} to ${day(end)}, ${hour(CHECK_OUT_TIME)}`;
