/** What the Local Property Manager is sent: the address, dates and times. Never a name, an address of a person, a rank or a list. Pure. */
import { stayText } from "@/lib/use-schedule/ranking";

export interface ManagerWeek {
  startDate: string;
  endDate: string;
  kind: "holiday" | "set_aside" | "open";
}
export interface ManagerMessage {
  subject: string;
  text: string;
}

const day = (d: string) =>
  new Date(`${d}T12:00:00Z`).toLocaleDateString("en-US", {
    timeZone: "UTC",
    weekday: "short",
    month: "short",
    day: "numeric",
    year: "numeric",
  });
const line = (w: ManagerWeek) =>
  `${stayText(w.startDate, w.endDate)}, ${w.endDate.slice(0, 4)}: ${w.kind === "set_aside" ? "set aside for cleaning, maintenance and inspection" : "in use"}`;
const HOUSEKEEPING = "Housekeeping is every changeover Friday, 10:00 AM to 4:00 PM.";
const zone = (z: string) => `All times are local time at the home (${z.replace(/_/g, " ")}).`;

/** The full year. With `before`, the message starts with what is different from the schedule sent earlier. */
export function scheduleMessage(
  home: { label: string; timeZone: string },
  weeks: ManagerWeek[],
  before: ManagerWeek[] | null = null,
): ManagerMessage {
  const has = (list: ManagerWeek[], w: ManagerWeek) =>
    list.some(
      (x) => x.startDate === w.startDate && (x.kind === "set_aside") === (w.kind === "set_aside"),
    );
  const gone = before?.filter((w) => !has(weeks, w)) ?? [];
  const added = before ? weeks.filter((w) => !has(before, w)) : [];
  const changes = [
    ...(gone.length ? ["No longer valid:", ...gone.map(line), ""] : []),
    ...(added.length ? ["New:", ...added.map(line), ""] : []),
  ];
  return {
    subject: `${before ? "Changed schedule" : "Schedule"} for ${home.label}`,
    text: [
      `${before ? "The schedule of this home has changed" : "The schedule"}: ${home.label}`,
      `${day(weeks[0]!.startDate)} to ${day(weeks.at(-1)!.endDate)}`,
      "",
      zone(home.timeZone),
      HOUSEKEEPING,
      "",
      ...changes,
      "All weeks:",
      ...weeks.map(line),
    ].join("\n"),
  };
}

/** Weeks that changed hands. The dates stay as they were. */
export function changedWeeksMessage(
  home: { label: string; timeZone: string },
  starts: string[],
): ManagerMessage {
  return {
    subject: `Changed use at ${home.label}`,
    text: [
      `Someone else now uses ${home.label} in the weeks that begin on:`,
      ...starts.map(day),
      "",
      "The dates and the housekeeping times stay the same.",
      zone(home.timeZone),
    ].join("\n"),
  };
}

/** Sent when a scheduled use ends (Operating Agreement 9.b). */
export function housekeepingMessage(
  home: { label: string; timeZone: string },
  ended: ManagerWeek,
  next: ManagerWeek | null,
): ManagerMessage {
  const after = !next
    ? "The next scheduled use is not known yet."
    : next.kind === "set_aside"
      ? `The home is then set aside for cleaning, maintenance and inspection until ${day(next.endDate)}, 10:00 AM.`
      : "The next use begins today at 4:00 PM.";
  return {
    subject: `Housekeeping today at ${home.label}`,
    text: [
      `The scheduled use of ${home.label} ended today, ${day(ended.endDate)}, at 10:00 AM.`,
      "Housekeeping is from 10:00 AM to 4:00 PM.",
      after,
      "",
      zone(home.timeZone),
    ].join("\n"),
  };
}
