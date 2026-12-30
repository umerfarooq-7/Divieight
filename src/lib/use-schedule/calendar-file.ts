/** A calendar file (.ics) with an Owner's own weeks. The times are fixed moments, so every calendar shows the right one, also over a clock change. Pure. */
import { CHECK_IN_TIME, CHECK_OUT_TIME } from "@/lib/use-schedule/dates";
import { stayText } from "@/lib/use-schedule/ranking";
import { localMoment } from "@/lib/use-schedule/time-zones";

const stamp = (d: Date) => d.toISOString().replace(/[-:]|\.\d{3}/g, "");
const text = (s: string) =>
  s.replace(/\\/g, "\\\\").replace(/;/g, "\\;").replace(/,/g, "\\,").replace(/\r?\n/g, "\\n");
/** Lines are at most 75 bytes; a longer one goes on after a space. */
function fold(line: string): string {
  const out: string[] = [];
  let part = "";
  for (const c of line) {
    if (new TextEncoder().encode(part + c).length > 73) {
      out.push(part);
      part = "";
    }
    part += c;
  }
  return [...out, part].join("\r\n ");
}

export function calendarFile(
  home: { id: string; label: string; timeZone: string },
  weeks: Array<{ startDate: string; endDate: string; label: string | null }>,
  now: Date,
): string {
  const lines = [
    "BEGIN:VCALENDAR",
    "VERSION:2.0",
    "PRODID:-//divieight//Use Schedule//EN",
    "CALSCALE:GREGORIAN",
  ];
  for (const w of weeks)
    lines.push(
      "BEGIN:VEVENT",
      `UID:${home.id}-${w.startDate}@divieight.com`,
      `DTSTAMP:${stamp(now)}`,
      `DTSTART:${stamp(localMoment(w.startDate, CHECK_IN_TIME, home.timeZone))}`,
      `DTEND:${stamp(localMoment(w.endDate, CHECK_OUT_TIME, home.timeZone))}`,
      `SUMMARY:${text(`Your week at ${home.label}${w.label ? ` (${w.label})` : ""}`)}`,
      `LOCATION:${text(home.label)}`,
      `DESCRIPTION:${text(`${stayText(w.startDate, w.endDate)}, time at the home.`)}`,
      "END:VEVENT",
    );
  lines.push("END:VCALENDAR");
  return `${lines.map(fold).join("\r\n")}\r\n`;
}
