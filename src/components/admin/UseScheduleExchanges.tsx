import { useState } from "react";
import { CARD, FIELD } from "@/components/admin/UseScheduleReview";
import { Button } from "@/components/ui/button";
import { formatDate } from "@/lib/format-date";
import type { adminExchanges } from "@/lib/use-schedule-exchange.server";
import { weeksInARow } from "@/lib/use-schedule/check";

type Data = NonNullable<Awaited<ReturnType<typeof adminExchanges>>>;
export interface Recording {
  id?: string;
  weekId?: string;
  otherWeekId?: string | null;
  to?: string;
  confirmation: string;
}
const STATUS = {
  asked: "Waiting for the other Owner",
  agreed: "Both Owners agreed",
  declined: "Declined",
  withdrawn: "Withdrawn",
  recorded: "Recorded",
} as const;

/** Exchanges and gifts of published weeks (C.10). The Administrator records what both Owners agreed to. */
export function UseScheduleExchanges({
  data,
  busy,
  onRecord,
}: {
  data: Data;
  busy: boolean;
  onRecord: (input: Recording) => Promise<boolean>;
}) {
  const [confirming, setConfirming] = useState<string | null>(null);
  const [how, setHow] = useState("");
  const [week, setWeek] = useState("");
  const [want, setWant] = useState("");
  const [elsewhere, setElsewhere] = useState("");
  const free = data.weeks.filter((w) => w.free);
  const first = free.find((w) => w.id === week);
  const second = want.startsWith("week:") ? free.find((w) => w.id === want.slice(5)) : undefined;
  const to = second?.owner ?? (want.startsWith("gift:") ? want.slice(5) : null);
  const name = (w: Data["weeks"][number]) =>
    `${formatDate(w.startDate)} to ${formatDate(w.endDate)}${w.label ? ` (${w.label})` : ""}`;

  const inARow = (weekId: string, from: string, otherId: string | null, other: string) =>
    weeksInARow(data.weeks, { [weekId]: other, ...(otherId ? { [otherId]: from } : {}) }).map(
      (r) => (
        <p key={r.from + r.owner} className="mt-1 text-sm text-muted-foreground">
          For your information: {data.names[r.owner]} then has weeks in a row, {formatDate(r.from)}{" "}
          to {formatDate(r.to)}. That is allowed.
        </p>
      ),
    );

  if (!data.weeks.length) return null;
  return (
    <section className={CARD}>
      <h2 className="text-sm font-semibold text-foreground">Exchanges between Owners</h2>
      {data.list.length ? (
        <ul className="mt-2 max-h-96 divide-y divide-border overflow-y-auto text-sm text-foreground">
          {data.list.map((e) => {
            const waiting = e.status === "asked" || e.status === "agreed";
            return (
              <li key={e.id} className="py-3">
                {data.names[e.from]} gives {data.names[e.to]} the week of {formatDate(e.weekStart)}
                {e.otherWeekStart
                  ? ` for the week of ${formatDate(e.otherWeekStart)}.`
                  : " as a gift."}
                {e.note ? (
                  <span className="block text-muted-foreground">Note: {e.note}</span>
                ) : null}
                {e.confirmation ? (
                  <span className="block text-muted-foreground">
                    How it was confirmed: {e.confirmation}
                  </span>
                ) : null}
                <span className="block text-xs text-muted-foreground">{STATUS[e.status]}</span>
                {waiting && e.weekId ? inARow(e.weekId, e.from, e.otherWeekId, e.to) : null}
                {!waiting ? null : e.status === "agreed" ? (
                  <Button
                    type="button"
                    size="sm"
                    className="mt-2"
                    disabled={busy}
                    onClick={() => void onRecord({ id: e.id, confirmation: "" })}
                  >
                    Record it
                  </Button>
                ) : confirming === e.id ? (
                  <form
                    className="mt-2"
                    onSubmit={(ev) => {
                      ev.preventDefault();
                      void onRecord({ id: e.id, confirmation: how }).then(
                        (ok) => ok && setConfirming(null),
                      );
                    }}
                  >
                    <label className="text-xs text-muted-foreground">
                      How did the other Owner confirm it?
                      <input
                        required
                        value={how}
                        onChange={(ev) => setHow(ev.target.value)}
                        className={FIELD}
                      />
                    </label>
                    <Button type="submit" size="sm" className="mt-2" disabled={busy}>
                      Record it
                    </Button>
                  </form>
                ) : (
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    className="mt-2"
                    onClick={() => {
                      setHow("");
                      setConfirming(e.id);
                    }}
                  >
                    They agreed elsewhere
                  </Button>
                )}
              </li>
            );
          })}
        </ul>
      ) : null}
      <form
        className="mt-4"
        onSubmit={(ev) => {
          ev.preventDefault();
          void onRecord({
            weekId: week,
            otherWeekId: second?.id ?? null,
            to: to ?? "",
            confirmation: elsewhere,
          }).then((ok) => {
            if (!ok) return;
            setWeek("");
            setWant("");
            setElsewhere("");
          });
        }}
      >
        <h3 className="text-sm font-medium text-foreground">
          Record an exchange that was agreed elsewhere
        </h3>
        <div className="mt-2 grid gap-3 sm:grid-cols-2">
          <label className="text-xs text-muted-foreground">
            Week
            <select
              required
              value={week}
              onChange={(ev) => {
                setWeek(ev.target.value);
                setWant("");
              }}
              className={FIELD}
            >
              <option value="">Choose a week</option>
              {free.map((w) => (
                <option key={w.id} value={w.id}>
                  {name(w)}: {data.names[w.owner!]}
                </option>
              ))}
            </select>
          </label>
          <label className="text-xs text-muted-foreground">
            For
            <select
              required
              disabled={!first}
              value={want}
              onChange={(ev) => setWant(ev.target.value)}
              className={FIELD}
            >
              <option value="">Choose the other week, or a gift</option>
              <optgroup label="The week of another Owner">
                {free
                  .filter((w) => w.owner !== first?.owner)
                  .map((w) => (
                    <option key={w.id} value={`week:${w.id}`}>
                      {name(w)}: {data.names[w.owner!]}
                    </option>
                  ))}
              </optgroup>
              <optgroup label="Nothing: a gift">
                {data.owners
                  .filter((o) => o !== first?.owner)
                  .map((o) => (
                    <option key={o} value={`gift:${o}`}>
                      Gift to {data.names[o]}
                    </option>
                  ))}
              </optgroup>
            </select>
          </label>
          <label className="text-xs text-muted-foreground sm:col-span-2">
            How did both Owners confirm it?
            <input
              required
              value={elsewhere}
              onChange={(ev) => setElsewhere(ev.target.value)}
              className={FIELD}
            />
          </label>
        </div>
        {first && to ? inARow(first.id, first.owner!, second?.id ?? null, to) : null}
        <Button type="submit" size="sm" className="mt-3" disabled={busy}>
          Record the exchange
        </Button>
      </form>
    </section>
  );
}
