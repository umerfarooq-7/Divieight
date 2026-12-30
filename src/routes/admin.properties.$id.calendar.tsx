import { useState } from "react";
import { createFileRoute, Link } from "@tanstack/react-router";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useServerFn } from "@tanstack/react-start";
import { toast } from "sonner";
import { CARD, FIELD, UseScheduleReview } from "@/components/admin/UseScheduleReview";
import { UseScheduleExchanges } from "@/components/admin/UseScheduleExchanges";
import { Button } from "@/components/ui/button";
import { formatDate } from "@/lib/format-date";
import { getAdminCalendar } from "@/lib/use-calendar.functions";
import type { adminPage } from "@/lib/use-schedule-admin.server";
import {
  exchangeDraftUseWeeks,
  getUseScheduleAdmin,
  getUseYearReview,
  publishUseYear,
  recordWeekExchange,
  saveUseScheduleSettings,
  sendScheduleToManager,
  setUseWindow,
} from "@/lib/use-schedule.functions";
import { ordinal } from "@/lib/use-schedule/ranking";
import { localInput, localMoment, momentText, TIME_ZONES } from "@/lib/use-schedule/time-zones";
import { cn } from "@/lib/utils";

export const Route = createFileRoute("/admin/properties/$id/calendar")({
  head: () => ({
    meta: [
      { title: "Use Schedule — divieight admin" },
      {
        name: "description",
        content: "Settings, selection window, draft review and publishing of the Use Schedule.",
      },
      { property: "og:title", content: "Use Schedule — divieight admin" },
      { property: "og:type", content: "website" },
      { name: "twitter:card", content: "summary" },
    ],
  }),
  component: AdminUseSchedule,
});

type Page = Awaited<ReturnType<typeof adminPage>>;

const STATUS = {
  preparing: "Window not open yet",
  window_open: "Holiday selection is open",
  draft: "Draft ready for your review",
  needs_review: "Draft needs your decision",
  published: "Published",
} as const;

function AdminUseSchedule() {
  const { id } = Route.useParams();
  const load = useServerFn(getUseScheduleAdmin);
  const { data, isLoading, error } = useQuery({
    queryKey: ["admin-use-schedule", id],
    retry: false,
    queryFn: () => load({ data: { propertyId: id } }),
  });
  return (
    <div>
      <Link to="/admin/properties" className="text-sm text-muted-foreground hover:text-foreground">
        ← Properties
      </Link>
      <h1 className="mt-3 font-display text-2xl font-semibold text-foreground">Use Schedule</h1>
      {data ? <p className="mt-1 text-sm text-muted-foreground">{data.label}</p> : null}
      {isLoading ? (
        <p className="mt-6 text-sm text-muted-foreground">Loading…</p>
      ) : error ? (
        <p className="mt-6 text-sm text-destructive">{error.message}</p>
      ) : null}
      {data ? (
        <div className="mt-5 space-y-6">
          <Years data={data} propertyId={id} />
          <SettingsForm key={JSON.stringify(data.settings)} data={data} propertyId={id} />
          <WindowForm
            key={`${data.next.number}${data.years.at(-1)?.window_closes_at}${data.years.at(-1)?.status}`}
            data={data}
            propertyId={id}
          />
          <Exchanges data={data} propertyId={id} />
          <ManagerMail data={data} propertyId={id} />
          <Order data={data} />
          <History data={data} />
          {data.years.some((y) => y.status === "published") ? null : (
            <EarlierCalendar propertyId={id} />
          )}
        </div>
      ) : null}
    </div>
  );
}

/** Runs a change, says how it went, and reads the page again. */
function useChange(propertyId: string) {
  const qc = useQueryClient();
  const run = useMutation({
    mutationFn: (change: () => Promise<string>) => change(),
    onSuccess: (text) => toast.success(text),
    onError: (e: Error) => toast.error(e.message),
    onSettled: () => {
      void qc.invalidateQueries({ queryKey: ["admin-use-schedule", propertyId] });
      void qc.invalidateQueries({ queryKey: ["admin-use-year"] });
    },
  });
  return {
    busy: run.isPending,
    change: (fn: () => Promise<string>) =>
      run.mutateAsync(fn).then(
        () => true,
        () => false,
      ),
  };
}

function Years({ data, propertyId }: { data: Page; propertyId: string }) {
  const load = useServerFn(getUseYearReview);
  const exchange = useServerFn(exchangeDraftUseWeeks);
  const publish = useServerFn(publishUseYear);
  const { busy, change } = useChange(propertyId);
  const [picked, setPicked] = useState<string | null>(null);
  const year =
    data.years.find((y) => y.id === picked) ??
    data.years.find((y) => y.status === "draft" || y.status === "needs_review") ??
    data.years.at(-1);
  const { data: review, error } = useQuery({
    queryKey: ["admin-use-year", year?.id, year?.draft_version, year?.status],
    enabled: !!year,
    retry: false,
    queryFn: () => load({ data: { yearId: year!.id } }),
  });
  const zone = data.settings?.time_zone;
  if (!year || !zone) return null;
  return (
    <section>
      <div className="flex flex-wrap gap-2">
        {data.years.map((y) => (
          <Button
            key={y.id}
            type="button"
            size="sm"
            variant={y.id === year.id ? "default" : "outline"}
            aria-pressed={y.id === year.id}
            onClick={() => setPicked(y.id)}
          >
            Use year {y.year_number}
          </Button>
        ))}
      </div>
      <h2 className="mt-3 font-display text-lg font-semibold text-foreground">
        Use year {year.year_number}: {STATUS[year.status]}
      </h2>
      <p className="mt-1 text-sm text-muted-foreground">
        From {formatDate(year.start_date)} to {formatDate(year.end_date)}
        {year.published_at ? `. Published ${momentText(year.published_at, zone)}` : ""}
      </p>
      {year.publishBy ? (
        <p
          className={cn(
            "mt-1 text-sm",
            year.overdue ? "font-semibold text-destructive" : "text-foreground",
          )}
        >
          {year.overdue ? "Overdue. It was due by" : "Publish by"}{" "}
          {momentText(year.publishBy, zone)}
        </p>
      ) : null}
      <div className="mt-4">
        {error ? <p className="text-sm text-destructive">{error.message}</p> : null}
        {review ? (
          <UseScheduleReview
            year={review}
            timeZone={zone}
            busy={busy}
            onExchange={(weekA, weekB, reason) =>
              change(async () => {
                const r = await exchange({
                  data: { yearId: review.id, version: review.version, weekA, weekB, reason },
                });
                return r.status === "draft"
                  ? "Exchanged. Every rule is met."
                  : "Exchanged. A rule is still broken.";
              })
            }
            onPublish={(problemReason) =>
              void change(async () => {
                const r = await publish({
                  data: { yearId: review.id, version: review.version, problemReason },
                });
                return r.result === "already"
                  ? "This schedule was already published."
                  : `Published. ${r.told} Owners were told.${r.manager === "none" ? " Property manager not notified: no email is entered." : r.manager === "failed" ? " The email to the property manager failed. It is tried again." : ""}`;
              })
            }
          />
        ) : !error ? (
          <p className="text-sm text-muted-foreground">Loading…</p>
        ) : null}
      </div>
    </section>
  );
}

const Needed = ({ missing }: { missing: boolean }) =>
  missing ? (
    <span className="font-medium text-destructive"> Needed before the first window can open</span>
  ) : null;

function SettingsForm({ data, propertyId }: { data: Page; propertyId: string }) {
  const save = useServerFn(saveUseScheduleSettings);
  const { busy, change } = useChange(propertyId);
  const s = data.settings;
  const [spring, setSpring] = useState(s?.spring_date ?? "");
  const [fall, setFall] = useState(s?.fall_date ?? "");
  const [zone, setZone] = useState(s?.time_zone ?? data.timeZone.suggested ?? "");
  const [name, setName] = useState(s?.property_manager_name ?? "");
  const [email, setEmail] = useState(s?.property_manager_email ?? "");
  const [pay, setPay] = useState(
    s?.administrator_compensation_cents != null
      ? (s.administrator_compensation_cents / 100).toFixed(2)
      : "",
  );
  const locked = Boolean(s?.dates_locked_at);
  const monthDay = (
    label: string,
    value: string,
    set: (v: string) => void,
    saved: string | null | undefined,
  ) => (
    <label className="text-xs text-muted-foreground">
      {label}
      <Needed missing={!saved} />
      {/* The year is not used: the same month and day count every year. */}
      <input
        type="text"
        inputMode="numeric"
        placeholder="MM-DD"
        value={value}
        disabled={locked}
        onChange={(e) => set(e.target.value)}
        className={cn(FIELD, locked && "opacity-60")}
      />
    </label>
  );
  const bad = data.preview.filter((y) => y.problems.length);
  return (
    <section className={CARD}>
      <h2 className="text-sm font-semibold text-foreground">Settings</h2>
      <div className="mt-3 grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
        {monthDay("Spring off-season date", spring, setSpring, s?.spring_date)}
        {monthDay("Fall off-season date", fall, setFall, s?.fall_date)}
        <label className="text-xs text-muted-foreground">
          Time zone of the home
          <Needed missing={!s?.time_zone} />
          <select value={zone} onChange={(e) => setZone(e.target.value)} className={FIELD}>
            <option value="">Choose a time zone</option>
            {TIME_ZONES.map((z) => (
              <option key={z} value={z}>
                {z.replace(/_/g, " ")}
              </option>
            ))}
          </select>
        </label>
        <label className="text-xs text-muted-foreground">
          Local Property Manager
          <input value={name} onChange={(e) => setName(e.target.value)} className={FIELD} />
        </label>
        <label className="text-xs text-muted-foreground">
          Their email
          <input
            type="email"
            value={email}
            onChange={(e) => setEmail(e.target.value)}
            className={FIELD}
          />
        </label>
        <label className="text-xs text-muted-foreground">
          Administrator Compensation per share and year, in dollars (optional)
          <input
            inputMode="decimal"
            value={pay}
            onChange={(e) => setPay(e.target.value)}
            className={FIELD}
          />
        </label>
      </div>
      {data.settings &&
      data.settings.administrator_compensation_cents === null &&
      data.years.some((y) => y.status === "published") ? (
        <p className="mt-3 text-sm font-medium text-destructive">
          Enter the Administrator Compensation to apply the credit for set-aside weeks.
        </p>
      ) : null}
      {locked ? (
        <p className="mt-3 text-sm text-muted-foreground">
          The off-season dates are fixed since the first selection window opened. They stay the same
          every year.
        </p>
      ) : null}
      <p className="mt-3 text-sm text-muted-foreground">
        {data.closing.date
          ? `${data.closing.final ? "Closed on" : "Planned closing:"} ${formatDate(data.closing.date)}.`
          : "The planned closing date is not known yet."}
        {data.preview.length
          ? bad.length
            ? ""
            : " The next eight use years can all be scheduled with these dates."
          : ""}
      </p>
      {bad.map((y) => (
        <p key={y.number} className="mt-1 text-sm text-destructive">
          Use year {y.number}: {y.problems.join(" ")}
        </p>
      ))}
      <Button
        type="button"
        className="mt-3"
        disabled={busy}
        onClick={() =>
          void change(async () => {
            const dollars = pay.replace(/[$,\s]/g, "");
            if (dollars && !/^\d+(\.\d{1,2})?$/.test(dollars))
              throw new Error("Enter the Administrator Compensation as an amount of zero or more");
            await save({
              data: {
                propertyId,
                ...(locked ? {} : { springDate: spring || undefined, fallDate: fall || undefined }),
                timeZone: zone || undefined,
                propertyManagerName: name,
                propertyManagerEmail: email,
                administratorCompensationCents: dollars ? Math.round(Number(dollars) * 100) : null,
              },
            });
            return "Settings saved.";
          })
        }
      >
        Save settings
      </Button>
    </section>
  );
}

function WindowForm({ data, propertyId }: { data: Page; propertyId: string }) {
  const save = useServerFn(setUseWindow);
  const { busy, change } = useChange(propertyId);
  const zone = data.settings?.time_zone ?? null;
  const last = data.years.at(-1);
  const number = data.next.number;
  const year = last?.year_number === number ? last : undefined;
  const isOpen = year?.status === "window_open";
  const [opens, setOpens] = useState(
    year?.window_opens_at && zone ? localInput(year.window_opens_at, zone) : "",
  );
  const [closes, setCloses] = useState(
    year?.window_closes_at && zone ? localInput(year.window_closes_at, zone) : "",
  );
  const [planned, setPlanned] = useState(data.closing.date ?? "");
  const waiting =
    year?.status === "draft" ||
    year?.status === "needs_review" ||
    (isOpen && Date.parse(year.window_closes_at!) <= Date.now());
  const automaticLater =
    number > 1 && data.automatic && Date.parse(data.automatic.opensAt) > Date.now();
  // A date the title company has given is the one that counts.
  const askDate = number === 1 && !isOpen && !data.plannedDateFromTitle && !data.closing.final;
  const problems = data.next.problems.filter(
    (p) => !(askDate && p === "The planned closing date is missing."),
  );
  return (
    <section className={CARD}>
      <h2 className="text-sm font-semibold text-foreground">
        Selection window of use year {number}
      </h2>
      {number > 1 && data.automatic && zone ? (
        <p className="mt-2 text-sm text-muted-foreground">
          Opens by itself {momentText(data.automatic.opensAt, zone)} and closes{" "}
          {momentText(data.automatic.closesAt, zone)}.
        </p>
      ) : null}
      {isOpen && zone ? (
        <p className="mt-2 text-sm text-foreground">
          Open until {momentText(year.window_closes_at!, zone)}. While it is open, the closing time
          can only be moved later.
        </p>
      ) : null}
      {problems.length ? (
        <>
          <p className="mt-2 text-sm text-foreground">It can't open yet:</p>
          <ul className="mt-1 list-disc pl-5 text-sm text-destructive">
            {problems.map((p) => (
              <li key={p}>{p}</li>
            ))}
          </ul>
        </>
      ) : null}
      {waiting ? (
        <p className="mt-2 text-sm text-muted-foreground">The window has closed.</p>
      ) : !zone || problems.length || (automaticLater && !isOpen) ? null : (
        <>
          <div className="mt-3 grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
            {askDate ? (
              <label className="text-xs text-muted-foreground">
                Planned closing date
                <input
                  type="date"
                  value={planned}
                  onChange={(e) => setPlanned(e.target.value)}
                  className={FIELD}
                />
              </label>
            ) : null}
            {number === 1 && !isOpen ? (
              <label className="text-xs text-muted-foreground">
                Opens
                <input
                  type="datetime-local"
                  value={opens}
                  onChange={(e) => setOpens(e.target.value)}
                  className={FIELD}
                />
              </label>
            ) : null}
            <label className="text-xs text-muted-foreground">
              Closes
              <input
                type="datetime-local"
                value={closes}
                onChange={(e) => setCloses(e.target.value)}
                className={FIELD}
              />
            </label>
          </div>
          <p className="mt-2 text-xs text-muted-foreground">
            Times at the home ({zone.replace(/_/g, " ")}).
            {number > 1 && !isOpen ? " The window opens at once." : ""}
          </p>
          <Button
            type="button"
            className="mt-3"
            disabled={busy || !closes || (number === 1 && !isOpen && !opens)}
            onClick={() =>
              void change(async () => {
                const at = (v: string) =>
                  localMoment(v.slice(0, 10), v.slice(11, 16), zone).toISOString();
                const r = await save({
                  data: {
                    propertyId,
                    number,
                    opensAt: isOpen
                      ? year.window_opens_at!
                      : opens
                        ? at(opens)
                        : new Date().toISOString(),
                    closesAt: at(closes),
                    plannedClosingDate: askDate ? planned : null,
                  },
                });
                return isOpen
                  ? "The window is longer now, and every Owner was told."
                  : r.opened
                    ? "The window is open. Every Owner is told within 15 minutes."
                    : "Saved. The window opens by itself at that time.";
              })
            }
          >
            {isOpen ? "Move the closing time" : "Save the window"}
          </Button>
        </>
      )}
      {isOpen ? (
        <ul className="mt-4 space-y-1 text-sm">
          {data.places.map((p) => (
            <li key={p.place_number} className="text-foreground">
              {data.names[p.owner_key]} (share {p.share_number}):{" "}
              {p.submitted ? "list sent" : "no list yet"}
            </li>
          ))}
        </ul>
      ) : null}
    </section>
  );
}

function Exchanges({ data, propertyId }: { data: Page; propertyId: string }) {
  const record = useServerFn(recordWeekExchange);
  const { busy, change } = useChange(propertyId);
  if (!data.exchanges) return null;
  return (
    <UseScheduleExchanges
      data={data.exchanges}
      busy={busy}
      onRecord={(input) =>
        change(async () => {
          const r = await record({ data: { propertyId, ...input } });
          return r.result === "already"
            ? "This exchange was already recorded."
            : "Recorded. The schedule has changed and the Owners were told.";
        })
      }
    />
  );
}

const MAIL: Record<string, string> = { sent: "sent", failed: "not sent", pending: "being sent" };

function ManagerMail({ data, propertyId }: { data: Page; propertyId: string }) {
  const send = useServerFn(sendScheduleToManager);
  const { busy, change } = useChange(propertyId);
  const zone = data.settings?.time_zone;
  const published = data.years.filter((y) => y.status === "published");
  if (!zone || !published.length) return null;
  const email = data.settings?.property_manager_email;
  return (
    <section className={CARD}>
      <h2 className="text-sm font-semibold text-foreground">
        Messages to the Local Property Manager
      </h2>
      {data.manager.notNotified.length ? (
        <p className="mt-2 text-sm font-medium text-destructive">
          Property manager not notified of use year {data.manager.notNotified.join(" and ")}.
        </p>
      ) : null}
      {email ? (
        <div className="mt-3 flex flex-wrap gap-2">
          {published.slice(-2).map((y) => (
            <Button
              key={y.id}
              type="button"
              size="sm"
              variant="outline"
              disabled={busy}
              onClick={() =>
                void change(async () => {
                  const r = await send({ data: { yearId: y.id } });
                  if (r.result !== "sent")
                    throw new Error(
                      "The email could not be sent. Check the address and try again.",
                    );
                  return `The schedule was sent to ${email}.`;
                })
              }
            >
              Send the schedule of use year {y.year_number}
            </Button>
          ))}
        </div>
      ) : (
        <p className="mt-2 text-sm text-muted-foreground">
          Enter the email of the Local Property Manager in the settings, then send the schedule
          here.
        </p>
      )}
      <ul className="mt-3 max-h-64 divide-y divide-border overflow-y-auto text-sm">
        {data.manager.list.map((m) => (
          <li
            key={m.id}
            className={cn("py-2", m.status === "failed" ? "text-destructive" : "text-foreground")}
          >
            {m.what} to {m.to}: {MAIL[m.status]}
            <span className="block text-xs text-muted-foreground">{momentText(m.at, zone)}</span>
          </li>
        ))}
      </ul>
    </section>
  );
}

function Order({ data }: { data: Page }) {
  const place = (n: number) => data.places.find((p) => p.place_number === n)!;
  if (!data.places.length) return null;
  return (
    <section className={CARD}>
      <h2 className="text-sm font-semibold text-foreground">Selection order</h2>
      <div className="mt-2 grid gap-4 sm:grid-cols-2">
        {(
          [
            [data.next.number, data.orderNow],
            [data.next.number + 1, data.orderNext],
          ] as const
        ).map(([year, order]) => (
          <div key={year}>
            <h3 className="text-xs font-medium text-muted-foreground">Use year {year}</h3>
            <ol className="mt-1 space-y-1 text-sm text-foreground">
              {order.map((n, i) => (
                <li key={n}>
                  {ordinal(i + 1)}: {data.names[place(n).owner_key]} (share {place(n).share_number})
                  {year === data.next.number ? (
                    <span className="block text-xs text-muted-foreground">
                      {place(n).rankedAt
                        ? `Ranked ${new Date(place(n).rankedAt!).toLocaleString()}`
                        : "No rank on record"}
                    </span>
                  ) : null}
                </li>
              ))}
            </ol>
          </div>
        ))}
      </div>
    </section>
  );
}

function History({ data }: { data: Page }) {
  const zone = data.settings?.time_zone ?? "UTC";
  return (
    <section className={CARD}>
      <h2 className="text-sm font-semibold text-foreground">History</h2>
      {data.history.length ? (
        <ul className="mt-2 max-h-96 divide-y divide-border overflow-y-auto text-sm">
          {data.history.map((h) => (
            <li key={h.id} className="py-2 text-foreground">
              {h.what}
              {h.year ? ` (use year ${h.year})` : ""}
              {h.reason ? `: ${h.reason}` : ""}
              <span className="block text-xs text-muted-foreground">
                {momentText(h.at, zone)}, {h.by}
              </span>
            </li>
          ))}
        </ul>
      ) : (
        <p className="mt-2 text-sm text-muted-foreground">Nothing yet.</p>
      )}
    </section>
  );
}

/** What was picked in the calendar before the Use Schedule. Only to read. */
function EarlierCalendar({ propertyId }: { propertyId: string }) {
  const load = useServerFn(getAdminCalendar);
  const { data } = useQuery({
    queryKey: ["admin-calendar", propertyId],
    retry: false,
    queryFn: () => load({ data: { propertyId } }),
  });
  if (!data?.years.length) return null;
  return (
    <section className={CARD}>
      <h2 className="text-sm font-semibold text-foreground">Earlier calendar</h2>
      {data.years.map((y) => (
        <details key={y.id} className="mt-2 text-sm text-foreground">
          <summary className="cursor-pointer">{y.year}</summary>
          <ul className="mt-1 space-y-1 pl-4">
            {y.weeks
              .filter((w) => w.holderName)
              .map((w) => (
                <li key={w.weekNumber}>
                  Week {w.weekNumber} ({formatDate(w.startDate)}): {w.holderName}
                </li>
              ))}
          </ul>
        </details>
      ))}
    </section>
  );
}
