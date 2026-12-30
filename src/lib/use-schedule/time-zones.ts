/** Time zones of the homes: a suggestion from the state, and a local time turned into the real moment. Pure. */

/** The zone most of the state uses, then the others in it. */
const STATE_ZONES: Record<string, string[]> = {
  AL: ["America/Chicago"],
  AK: ["America/Anchorage", "America/Adak"],
  AZ: ["America/Phoenix", "America/Denver"],
  AR: ["America/Chicago"],
  CA: ["America/Los_Angeles"],
  CO: ["America/Denver"],
  CT: ["America/New_York"],
  DE: ["America/New_York"],
  DC: ["America/New_York"],
  FL: ["America/New_York", "America/Chicago"],
  GA: ["America/New_York"],
  HI: ["Pacific/Honolulu"],
  ID: ["America/Boise", "America/Los_Angeles"],
  IL: ["America/Chicago"],
  IN: ["America/Indiana/Indianapolis", "America/Chicago"],
  IA: ["America/Chicago"],
  KS: ["America/Chicago", "America/Denver"],
  KY: ["America/New_York", "America/Chicago"],
  LA: ["America/Chicago"],
  ME: ["America/New_York"],
  MD: ["America/New_York"],
  MA: ["America/New_York"],
  MI: ["America/Detroit", "America/Chicago"],
  MN: ["America/Chicago"],
  MS: ["America/Chicago"],
  MO: ["America/Chicago"],
  MT: ["America/Denver"],
  NE: ["America/Chicago", "America/Denver"],
  NV: ["America/Los_Angeles", "America/Denver"],
  NH: ["America/New_York"],
  NJ: ["America/New_York"],
  NM: ["America/Denver"],
  NY: ["America/New_York"],
  NC: ["America/New_York"],
  ND: ["America/Chicago", "America/Denver"],
  OH: ["America/New_York"],
  OK: ["America/Chicago"],
  OR: ["America/Los_Angeles", "America/Boise"],
  PA: ["America/New_York"],
  RI: ["America/New_York"],
  SC: ["America/New_York"],
  SD: ["America/Chicago", "America/Denver"],
  TN: ["America/Chicago", "America/New_York"],
  TX: ["America/Chicago", "America/Denver"],
  UT: ["America/Denver"],
  VT: ["America/New_York"],
  VA: ["America/New_York"],
  WA: ["America/Los_Angeles"],
  WV: ["America/New_York"],
  WI: ["America/Chicago"],
  WY: ["America/Denver"],
};

export const TIME_ZONES = [...new Set(Object.values(STATE_ZONES).flat())].sort();

/** The admin confirms it: some states have two. */
export function suggestTimeZone(state: string | null | undefined): {
  suggested: string | null;
  others: string[];
} {
  const zones = STATE_ZONES[(state ?? "").trim().toUpperCase()] ?? [];
  return { suggested: zones[0] ?? null, others: zones.slice(1) };
}

const wallClock = (at: Date, timeZone: string) => {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hourCycle: "h23",
  }).formatToParts(at);
  const get = (type: string) => parts.find((p) => p.type === type)!.value;
  return {
    date: `${get("year")}-${get("month")}-${get("day")}`,
    time: `${get("hour")}:${get("minute")}:${get("second")}`,
  };
};

/** The calendar date at the home at that moment. */
export const localDate = (at: Date, timeZone: string): string => wallClock(at, timeZone).date;

/** The moment it is `time` ("16:00") on `date` at the home. A time the clocks skip in spring becomes the same distance after the change. */
export function localMoment(date: string, time: string, timeZone: string): Date {
  const wanted = Date.parse(`${date}T${time}:00Z`);
  const offset = (ms: number) => {
    const w = wallClock(new Date(ms), timeZone);
    return Date.parse(`${w.date}T${w.time}Z`) - ms;
  };
  // The offset just before the change and just after it: the first one that fits.
  for (const o of [offset(wanted - 86_400_000), offset(wanted + 86_400_000)])
    if (offset(wanted - o) === o) return new Date(wanted - o);
  return new Date(wanted - offset(wanted - 86_400_000));
}

/** A moment for a date and time field, as clocks at the home show it: "2028-03-20T00:00". */
export const localInput = (iso: string, timeZone: string): string => {
  const w = wallClock(new Date(iso), timeZone);
  return `${w.date}T${w.time.slice(0, 5)}`;
};

/** "Sun, Mar 19, 2028, 11:59 PM MDT": a moment as people at the home read it. The end of a day is shown as that day, not as midnight of the next one. */
export function momentText(iso: string, timeZone: string): string {
  const at = new Date(iso);
  const shown = wallClock(at, timeZone).time === "00:00:00" ? new Date(at.getTime() - 60_000) : at;
  return new Intl.DateTimeFormat("en-US", {
    timeZone,
    weekday: "short",
    month: "short",
    day: "numeric",
    year: "numeric",
    hour: "numeric",
    minute: "2-digit",
    timeZoneName: "short",
  })
    .format(shown)
    .replace(/ /g, " ");
}
