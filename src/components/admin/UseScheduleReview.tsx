import { useState } from "react";
import { Button } from "@/components/ui/button";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { formatDate } from "@/lib/format-date";
import type { reviewYear } from "@/lib/use-schedule-admin.server";
import { seasonOf, SEASONS } from "@/lib/use-schedule/allocate";
import { checkSchedule, exchangeWeeks, type Check, type Week } from "@/lib/use-schedule/check";
import { HOLIDAY_NAMES } from "@/lib/use-schedule/dates";
import { ordinal, stayText } from "@/lib/use-schedule/ranking";
import { momentText } from "@/lib/use-schedule/time-zones";
import { cn } from "@/lib/utils";

export type YearReview = Awaited<ReturnType<typeof reviewYear>>;
export const FIELD =
  "mt-1 block w-full rounded-lg border border-border bg-background px-3 py-2 text-sm text-foreground";
export const CARD = "rounded-xl border border-border bg-card p-4 sm:p-5";

const kindText = (w: Week) =>
  w.kind === "holiday"
    ? w.label!
    : w.kind === "set_aside"
      ? "Cleaning, maintenance and inspection"
      : "Open week";

function Checks({ checks }: { checks: Check[] }) {
  return (
    <ul className="mt-2 space-y-1 text-sm">
      {checks.map((c) => (
        <li key={c.label} className={c.passed ? "text-foreground" : "font-medium text-destructive"}>
          {c.passed ? "✓ Passed" : "✗ Failed"}: {c.label}
        </li>
      ))}
    </ul>
  );
}

/** One use year for the Administrator: the checks, the exchange, publishing, and all its weeks. */
export function UseScheduleReview({
  year,
  timeZone,
  busy,
  onExchange,
  onPublish,
}: {
  year: YearReview;
  timeZone: string;
  busy: boolean;
  onExchange: (weekA: number, weekB: number, reason: string) => Promise<boolean>;
  onPublish: (problemReason: string | null) => void;
}) {
  const [view, setView] = useState<"table" | "calendar">("table");
  const { checks, reasons } = checkSchedule(year.weeks, year.previousOwner, year.setAside);
  const name = (owner: string | null) => (owner ? (year.names[owner] ?? "An Owner") : "");
  const draft = year.status === "draft" || year.status === "needs_review";
  const reasonText = (r: (typeof reasons)[number]) =>
    `${r.owner ? `${name(r.owner)}: ` : ""}${r.message}`;
  const exchanges = year.log.filter((d) => d.type === "exchange" || d.type === "admin_exchange");
  const week = (i: number) => formatDate(year.weeks[i]?.startDate);

  if (!year.weeks.length)
    return (
      <p className="text-sm text-muted-foreground">
        There is no draft yet. It is made when the selection window closes.
      </p>
    );
  return (
    <div className="space-y-4">
      {reasons.length ? (
        <section className="rounded-xl border border-destructive/50 bg-destructive/10 p-4">
          <h3 className="text-sm font-semibold text-foreground">
            {draft ? "This draft needs your decision" : "Published although a rule was not met"}
          </h3>
          <ul className="mt-2 list-disc space-y-1 pl-5 text-sm text-foreground">
            {reasons.map((r) => (
              <li key={reasonText(r)}>{reasonText(r)}</li>
            ))}
          </ul>
          {year.problemReason ? (
            <p className="mt-2 text-sm text-foreground">Reason given: {year.problemReason}</p>
          ) : null}
        </section>
      ) : null}

      <section className={CARD}>
        <h3 className="text-sm font-semibold text-foreground">Checks</h3>
        <Checks checks={checks} />
        {draft ? (
          <Publish
            year={year}
            busy={busy}
            broken={!checks.every((c) => c.passed)}
            onPublish={onPublish}
          />
        ) : null}
      </section>

      {draft ? (
        <Exchange key={year.version} year={year} name={name} busy={busy} onExchange={onExchange} />
      ) : null}

      <section className={CARD}>
        <h3 className="text-sm font-semibold text-foreground">Each share</h3>
        <ul className="mt-2 divide-y divide-border">
          {year.order.map((n, i) => {
            const p = year.places.find((x) => x.place === n)!;
            const own = year.weeks.filter((w) => w.place === n);
            const holiday = own.find((w) => w.kind === "holiday");
            const ownerWeeks = year.weeks.filter((w) => w.owner && w.owner === p.owner);
            const seasons = SEASONS.filter((s) =>
              ownerWeeks.some((w) => seasonOf(w.startDate) === s),
            );
            return (
              <li key={n} className="py-3 text-sm text-foreground">
                <p className="font-medium">
                  {ordinal(i + 1)}: {name(p.owner)}
                </p>
                <p>
                  {holiday
                    ? `${holiday.label}, ${p.choice ? `${ordinal(p.choice)} choice` : p.listed?.length ? "not on their list" : "no list was sent"}`
                    : "No holiday"}
                </p>
                <p className="text-muted-foreground">
                  Other weeks from{" "}
                  {own
                    .filter((w) => w.kind === "open")
                    .map((w) => formatDate(w.startDate))
                    .join("; ")}
                </p>
                <p className="text-muted-foreground">Seasons: {seasons.join(", ")}</p>
                {p.listed ? (
                  <p className="text-muted-foreground">
                    Their list: {p.listed.map((h) => HOLIDAY_NAMES[h]).join(", ")}
                  </p>
                ) : null}
              </li>
            );
          })}
        </ul>
      </section>

      <section className={CARD}>
        <h3 className="text-sm font-semibold text-foreground">Weeks exchanged to keep the rules</h3>
        {exchanges.length ? (
          <ul className="mt-2 space-y-1 text-sm text-foreground">
            {exchanges.map((d, i) => (
              <li key={i}>
                {week(d.week)} ({name(d.owners[0])}) with {week(d.withWeek)} ({name(d.owners[1])}):{" "}
                {d.type === "exchange"
                  ? "one Owner had two weeks in a row"
                  : `by the Administrator. ${d.reason}`}
              </li>
            ))}
          </ul>
        ) : (
          <p className="mt-2 text-sm text-muted-foreground">None.</p>
        )}
        {year.changes.length ? (
          <>
            <h3 className="mt-4 text-sm font-semibold text-foreground">Changes after publishing</h3>
            <ul className="mt-2 space-y-1 text-sm text-foreground">
              {year.changes.map((c) => (
                <li key={c.id}>
                  {momentText(c.at, timeZone)}: {c.kind}. {c.reason}
                </li>
              ))}
            </ul>
          </>
        ) : null}
      </section>

      <section className={CARD}>
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h3 className="text-sm font-semibold text-foreground">The full year</h3>
          <div className="flex gap-2">
            {(["table", "calendar"] as const).map((v) => (
              <Button
                key={v}
                type="button"
                size="sm"
                variant={view === v ? "default" : "outline"}
                aria-pressed={view === v}
                onClick={() => setView(v)}
              >
                {v === "table" ? "Table" : "Calendar"}
              </Button>
            ))}
          </div>
        </div>
        {view === "table" ? (
          <WeekTable weeks={year.weeks} name={name} />
        ) : (
          <WeekCalendar weeks={year.weeks} name={name} />
        )}
      </section>
    </div>
  );
}

function WeekTable({ weeks, name }: { weeks: Week[]; name: (o: string | null) => string }) {
  return (
    <div className="mt-3 overflow-x-auto">
      <table className="w-full min-w-[36rem] text-left text-sm">
        <thead className="text-xs text-muted-foreground">
          <tr>
            <th className="py-2 pr-3 font-medium">Week</th>
            <th className="py-2 pr-3 font-medium">From and to</th>
            <th className="py-2 pr-3 font-medium">Kind</th>
            <th className="py-2 font-medium">Owner</th>
          </tr>
        </thead>
        <tbody className="divide-y divide-border">
          {weeks.map((w) => (
            <tr
              key={w.number}
              className={cn("text-foreground", w.kind === "set_aside" && "text-muted-foreground")}
            >
              <td className="py-2 pr-3">{w.number}</td>
              <td className="py-2 pr-3">
                {stayText(w.startDate, w.endDate)}, {w.endDate.slice(0, 4)}
              </td>
              <td className="py-2 pr-3">{kindText(w)}</td>
              <td className="py-2">{name(w.owner)}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function WeekCalendar({ weeks, name }: { weeks: Week[]; name: (o: string | null) => string }) {
  const months = [...new Set(weeks.map((w) => w.startDate.slice(0, 7)))];
  return (
    <div className="mt-3 grid gap-4 sm:grid-cols-2 xl:grid-cols-3">
      {months.map((m) => (
        <div key={m}>
          <h4 className="text-xs font-semibold text-foreground">
            {new Date(`${m}-15T12:00:00Z`).toLocaleDateString("en-US", {
              month: "long",
              year: "numeric",
              timeZone: "UTC",
            })}
          </h4>
          <ul className="mt-1 space-y-1">
            {weeks
              .filter((w) => w.startDate.startsWith(m))
              .map((w) => (
                <li
                  key={w.number}
                  className={cn(
                    "rounded-md border border-border p-2 text-xs text-foreground",
                    w.kind === "holiday" && "border-accent bg-accent/10",
                    w.kind === "set_aside" && "bg-muted text-muted-foreground",
                  )}
                >
                  <span className="font-medium">
                    {[w.startDate, w.endDate]
                      .map((d) => formatDate(d).replace(/, \d{4}$/, ""))
                      .join(" to ")}
                  </span>
                  {w.kind === "open" ? "" : `, ${kindText(w)}`}
                  {w.owner ? <span className="block">{name(w.owner)}</span> : null}
                </li>
              ))}
          </ul>
        </div>
      ))}
    </div>
  );
}

function Exchange({
  year,
  name,
  busy,
  onExchange,
}: {
  year: YearReview;
  name: (o: string | null) => string;
  busy: boolean;
  onExchange: (a: number, b: number, reason: string) => Promise<boolean>;
}) {
  const [[a, b], setPair] = useState<[string, string]>(["", ""]);
  const [reason, setReason] = useState("");
  const open = year.weeks.filter((w) => w.kind === "open");
  const first = open.find((w) => w.number === Number(a));
  const result =
    a && b
      ? checkSchedule(
          exchangeWeeks(year.weeks, Number(a), Number(b)),
          year.previousOwner,
          year.setAside,
        )
      : null;
  const options = (list: Week[]) =>
    list.map((w) => (
      <option key={w.number} value={w.number}>
        {formatDate(w.startDate)}: {name(w.owner)}
      </option>
    ));
  return (
    <section className={CARD}>
      <h3 className="text-sm font-semibold text-foreground">Exchange two open weeks</h3>
      <div className="mt-2 grid gap-3 sm:grid-cols-2">
        <label className="text-xs text-muted-foreground">
          This week
          <select value={a} onChange={(e) => setPair([e.target.value, ""])} className={FIELD}>
            <option value="">Choose a week</option>
            {options(open)}
          </select>
        </label>
        <label className="text-xs text-muted-foreground">
          With this week
          <select
            value={b}
            disabled={!a}
            onChange={(e) => setPair([a, e.target.value])}
            className={FIELD}
          >
            <option value="">Choose a week</option>
            {options(open.filter((w) => w.owner !== first?.owner))}
          </select>
        </label>
      </div>
      {result ? (
        <div className="mt-3 rounded-lg border border-border p-3" aria-live="polite">
          <p className="text-sm font-medium text-foreground">
            {result.checks.every((c) => c.passed)
              ? "With this exchange every rule is met."
              : "With this exchange a rule is still broken:"}
          </p>
          {result.reasons.map((r) => (
            <p key={`${r.owner}${r.message}`} className="mt-1 text-sm text-destructive">
              {name(r.owner)}: {r.message}
            </p>
          ))}
          <label className="mt-3 block text-xs text-muted-foreground">
            Reason (saved in the history)
            <input value={reason} onChange={(e) => setReason(e.target.value)} className={FIELD} />
          </label>
          <Button
            type="button"
            className="mt-3"
            disabled={busy || !reason.trim()}
            onClick={() => void onExchange(Number(a), Number(b), reason)}
          >
            Exchange the weeks
          </Button>
        </div>
      ) : null}
    </section>
  );
}

function Publish({
  year,
  busy,
  broken,
  onPublish,
}: {
  year: YearReview;
  busy: boolean;
  broken: boolean;
  onPublish: (reason: string | null) => void;
}) {
  const [asking, setAsking] = useState(false);
  const [writing, setWriting] = useState(false);
  const [reason, setReason] = useState("");
  const owners = new Set(year.weeks.flatMap((w) => w.owner ?? [])).size;
  return (
    <div className="mt-4 border-t border-border pt-4">
      {!broken ? (
        <Button type="button" disabled={busy} onClick={() => setAsking(true)}>
          Publish the schedule
        </Button>
      ) : !writing ? (
        <p className="text-sm text-muted-foreground">
          Exchange two weeks below until every check passes. If that truly can't be done,{" "}
          <button
            type="button"
            className="underline hover:text-foreground"
            onClick={() => setWriting(true)}
          >
            publish it with a written reason
          </button>
          .
        </p>
      ) : (
        <>
          <label className="block text-xs text-muted-foreground">
            Why can't this be solved? The reason is saved and shown on this page.
            <textarea
              value={reason}
              onChange={(e) => setReason(e.target.value)}
              rows={3}
              className={FIELD}
            />
          </label>
          <div className="mt-2 flex gap-2">
            <Button
              type="button"
              variant="destructive"
              disabled={busy || reason.trim().length < 10}
              onClick={() => setAsking(true)}
            >
              Publish with a broken rule
            </Button>
            <Button type="button" variant="outline" onClick={() => setWriting(false)}>
              Go back
            </Button>
          </div>
        </>
      )}
      <AlertDialog open={asking} onOpenChange={setAsking}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>
              {broken ? "Publish although a rule is broken?" : "Publish this schedule?"}
            </AlertDialogTitle>
            <AlertDialogDescription>
              {owners} Owners will be told. After that the schedule is fixed for the year. It
              changes only by a recorded exchange or transfer.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Go back</AlertDialogCancel>
            <AlertDialogAction onClick={() => onPublish(broken ? reason : null)}>
              Publish
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}
