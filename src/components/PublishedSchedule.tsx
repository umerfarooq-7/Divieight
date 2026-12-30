import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { useServerFn } from "@tanstack/react-start";
import { CalendarDays, Printer } from "lucide-react";
import { Button } from "@/components/ui/button";
import { WeekExchange } from "@/components/WeekExchange";
import { formatDate } from "@/lib/format-date";
import { getOwnerSchedule } from "@/lib/use-schedule.functions";
import type { OwnerSchedule, OwnerWeek } from "@/lib/use-schedule-owner.server";
import { calendarFile } from "@/lib/use-schedule/calendar-file";
import { stayText } from "@/lib/use-schedule/ranking";
import { cn } from "@/lib/utils";

/** "04-15" as "April 15" */
const monthDay = (d: string) =>
  new Date(`2028-${d}T12:00:00Z`).toLocaleDateString("en-US", {
    timeZone: "UTC",
    month: "long",
    day: "numeric",
  });

const what = (w: OwnerWeek) =>
  w.kind === "holiday"
    ? w.label
    : w.kind === "set_aside"
      ? "Cleaning, maintenance and inspection"
      : null;

/** The published schedule on the Owner's page and, before closing, on the buyer's page of the home. Shows nothing until a year is published. */
export function PublishedSchedule({ propertyId, userId }: { propertyId: string; userId: string }) {
  const load = useServerFn(getOwnerSchedule);
  const { data, isError } = useQuery({
    queryKey: ["owner-schedule", propertyId, userId],
    retry: false,
    queryFn: () => load({ data: { propertyId } }),
  });
  if (isError)
    return (
      <p className="mt-6 text-sm text-muted-foreground">
        The published schedule couldn't be loaded. Reload the page to try again.
      </p>
    );
  return data?.home && data.years.length ? <PublishedScheduleView data={data} /> : null;
}

export function PublishedScheduleView({ data }: { data: OwnerSchedule }) {
  const [number, setNumber] = useState(
    // The year that is running, or the first one that is still to come.
    () =>
      (
        [...data.years].reverse().find((y) => y.endDate >= new Date().toISOString().slice(0, 10)) ??
        data.years[0]!
      ).number,
  );
  const [all, setAll] = useState(false);
  const year = data.years.find((y) => y.number === number) ?? data.years[0]!;
  const home = data.home!;
  const mine = year.weeks.filter((w) => w.mine);

  function download() {
    const url = URL.createObjectURL(
      new Blob([calendarFile(home, mine, new Date())], { type: "text/calendar;charset=utf-8" }),
    );
    const a = document.createElement("a");
    a.href = url;
    a.download = `my-weeks-${year.startDate.slice(0, 4)}.ics`;
    a.click();
    URL.revokeObjectURL(url);
  }

  return (
    <section
      aria-label="Published schedule"
      id="published-schedule"
      className="mt-6 rounded-xl border border-border bg-card p-4 sm:p-6"
    >
      {/* Printing shows only this part of the page, always with the full year. */}
      <style>{`@media print { body * { visibility: hidden } #published-schedule, #published-schedule * { visibility: visible } #published-schedule { position: absolute; left: 0; top: 0; width: 100%; border: 0 } #published-schedule .no-print { display: none } #published-schedule .print-only { display: block } }`}</style>
      <h2 className="font-display text-lg font-semibold text-foreground">
        Schedule {`${year.startDate.slice(0, 4)}–${year.endDate.slice(0, 4)}`}
      </h2>
      <p className="mt-1 text-sm text-muted-foreground">
        {home.label}. Times are local time at the home.
        {home.offSeason.length
          ? ` Off-season dates: ${home.offSeason.map(monthDay).join(" and ")}.`
          : ""}
      </p>
      <div className="no-print mt-4 flex flex-wrap gap-2">
        {data.years.length > 1
          ? data.years.map((y) => (
              <Button
                key={y.number}
                type="button"
                size="sm"
                variant={y.number === year.number ? "default" : "outline"}
                aria-pressed={y.number === year.number}
                onClick={() => setNumber(y.number)}
              >
                {`${y.startDate.slice(0, 4)}–${y.endDate.slice(0, 4)}`}
              </Button>
            ))
          : null}
        <Button type="button" size="sm" variant="outline" onClick={() => window.print()}>
          <Printer className="h-4 w-4" aria-hidden /> Print
        </Button>
        <Button
          type="button"
          size="sm"
          variant="outline"
          disabled={!mine.length}
          onClick={download}
        >
          <CalendarDays className="h-4 w-4" aria-hidden /> Add my weeks to a calendar
        </Button>
      </div>

      <h3 className="mt-5 text-sm font-semibold text-foreground">My weeks</h3>
      {mine.length ? (
        <Weeks weeks={mine} owners={false} />
      ) : (
        <p className="mt-2 text-sm text-muted-foreground">You have no weeks in this year.</p>
      )}

      {data.exchanges ? <WeekExchange data={data} exchanges={data.exchanges} /> : null}

      <div className="no-print mt-5">
        <Button
          type="button"
          size="sm"
          variant="outline"
          aria-expanded={all}
          onClick={() => setAll(!all)}
        >
          {all ? "Hide the full year" : "Show the full year"}
        </Button>
      </div>
      <div className={cn("print-only", !all && "hidden")}>
        <h3 className="mt-5 text-sm font-semibold text-foreground">The full year</h3>
        <Weeks weeks={year.weeks} owners />
      </div>

      {data.credits.length ? (
        <div className="no-print">
          <h3 className="mt-6 text-sm font-semibold text-foreground">
            Credits for set-aside weeks
          </h3>
          <p className="mt-1 text-sm text-muted-foreground">
            Your part of the Administrator Compensation for weeks the home was set aside. Each
            credit is on your next monthly statement.
          </p>
          <ul className="mt-2 divide-y divide-border text-sm">
            {data.credits.map((c, i) => (
              <li key={i} className="flex justify-between gap-3 py-2 text-foreground">
                <span>Week of {formatDate(c.weekStart)}</span>
                <span>
                  {(c.amountCents / 100).toLocaleString("en-US", {
                    style: "currency",
                    currency: "USD",
                  })}
                </span>
              </li>
            ))}
          </ul>
        </div>
      ) : null}
    </section>
  );
}

function Weeks({ weeks, owners }: { weeks: OwnerWeek[]; owners: boolean }) {
  return (
    <ol className="mt-2 divide-y divide-border text-sm">
      {weeks.map((w) => (
        <li
          key={w.number}
          className={cn(
            "flex flex-col gap-0.5 py-2 text-foreground sm:flex-row sm:justify-between sm:gap-4",
            owners && w.mine && "font-semibold",
          )}
        >
          <span>
            {stayText(w.startDate, w.endDate)}, {w.endDate.slice(0, 4)}
            {what(w) ? (
              <span className="block text-xs font-normal text-muted-foreground">
                {w.kind === "holiday" ? `Holiday: ${what(w)}` : what(w)}
              </span>
            ) : null}
          </span>
          {owners && w.owner ? <span>{w.mine ? "You" : w.owner}</span> : null}
        </li>
      ))}
    </ol>
  );
}
