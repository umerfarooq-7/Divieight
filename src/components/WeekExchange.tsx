import { useState } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useServerFn } from "@tanstack/react-start";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { answerWeekExchange, askWeekExchange } from "@/lib/use-schedule.functions";
import type { OwnerSchedule } from "@/lib/use-schedule-owner.server";
import { localMoment } from "@/lib/use-schedule/time-zones";
import { formatDate } from "@/lib/format-date";

const FIELD =
  "mt-1 w-full rounded-md border border-input bg-background px-3 py-2 text-sm text-foreground";
const STATUS = {
  asked: "Waiting for an answer",
  agreed: "Agreed. The Administrator records it next",
  declined: "Declined",
  withdrawn: "Withdrawn",
  recorded: "Recorded",
} as const;

/** Owners agree between themselves (Operating Agreement 11.a.1); this asks the other Owner and tells the Administrator. Nothing changes until it is recorded. */
export function WeekExchange({
  data,
  exchanges,
}: {
  data: OwnerSchedule;
  exchanges: NonNullable<OwnerSchedule["exchanges"]>;
}) {
  const ask = useServerFn(askWeekExchange);
  const answer = useServerFn(answerWeekExchange);
  const qc = useQueryClient();
  const [open, setOpen] = useState(false);
  const [week, setWeek] = useState("");
  const [want, setWant] = useState("");
  const [note, setNote] = useState("");
  const run = useMutation({
    mutationFn: (what: () => Promise<string>) => what(),
    onSuccess: (text) => {
      toast.success(text);
      setOpen(false);
      setWeek("");
      setWant("");
      setNote("");
    },
    onError: (e: Error) => toast.error(e.message),
    onSettled: () => void qc.invalidateQueries({ queryKey: ["owner-schedule"] }),
  });
  const home = data.home!;
  const now = Date.now();
  const free = data.years
    .flatMap((y) => y.weeks)
    .filter(
      (w) =>
        w.kind !== "set_aside" && localMoment(w.startDate, "16:00", home.timeZone).getTime() > now,
    )
    .sort((a, b) => a.startDate.localeCompare(b.startDate));
  const name = (w: (typeof free)[number]) =>
    `${formatDate(w.startDate)} to ${formatDate(w.endDate)}${w.label ? ` (${w.label})` : ""}`;
  const reply = (id: string, what: "agreed" | "declined" | "withdrawn", text: string) =>
    run.mutate(async () => {
      await answer({ data: { id, answer: what } });
      return text;
    });

  return (
    <section aria-label="Exchange a week" className="no-print mt-6 border-t border-border pt-5">
      <h3 className="text-sm font-semibold text-foreground">Exchange a week</h3>
      <p className="mt-1 text-sm text-muted-foreground">
        Agree with another Owner first. The schedule changes when you both agree and the
        Administrator has recorded it.
      </p>
      {exchanges.list.length ? (
        <ul className="mt-3 divide-y divide-border text-sm text-foreground">
          {exchanges.list.map((e) => {
            const [mine, theirs] = e.mine
              ? [e.weekStart, e.otherWeekStart]
              : [e.otherWeekStart, e.weekStart];
            return (
              <li key={e.id} className="py-3">
                {e.kind === "gift"
                  ? e.mine
                    ? `You give ${e.other} the week of ${formatDate(e.weekStart)}.`
                    : `${e.other} gives you the week of ${formatDate(e.weekStart)}.`
                  : `Your week of ${formatDate(mine!)} for the week of ${formatDate(theirs!)} of ${e.other}.`}
                {e.note ? (
                  <span className="block text-muted-foreground">Note: {e.note}</span>
                ) : null}
                <span className="block text-xs text-muted-foreground">{STATUS[e.status]}</span>
                <div className="mt-2 flex flex-wrap gap-2 empty:hidden">
                  {!e.mine && e.status === "asked" ? (
                    <Button
                      type="button"
                      size="sm"
                      disabled={run.isPending}
                      onClick={() =>
                        reply(e.id, "agreed", "Agreed. The Administrator records it next.")
                      }
                    >
                      Agree
                    </Button>
                  ) : null}
                  {e.status === "asked" || e.status === "agreed" ? (
                    <Button
                      type="button"
                      size="sm"
                      variant="outline"
                      disabled={run.isPending}
                      onClick={() =>
                        e.mine
                          ? reply(e.id, "withdrawn", "Your request was withdrawn.")
                          : reply(e.id, "declined", "Declined.")
                      }
                    >
                      {e.mine ? "Withdraw" : "Decline"}
                    </Button>
                  ) : null}
                </div>
              </li>
            );
          })}
        </ul>
      ) : null}
      {open ? (
        <form
          className="mt-3 grid gap-3 sm:grid-cols-2"
          onSubmit={(ev) => {
            ev.preventDefault();
            run.mutate(async () => {
              const [kind, value] = [want.slice(0, 5), want.slice(5)];
              await ask({
                data: {
                  propertyId: home.id,
                  weekId: week,
                  otherWeekId: kind === "week:" ? value : null,
                  toPlace: kind === "gift:" ? Number(value) : null,
                  note,
                },
              });
              return "The other Owner and the Administrator were told.";
            });
          }}
        >
          <label className="text-xs text-muted-foreground">
            My week
            <select
              required
              value={week}
              onChange={(ev) => setWeek(ev.target.value)}
              className={FIELD}
            >
              <option value="">Choose a week</option>
              {free
                .filter((w) => w.mine)
                .map((w) => (
                  <option key={w.id} value={w.id}>
                    {name(w)}
                  </option>
                ))}
            </select>
          </label>
          <label className="text-xs text-muted-foreground">
            For
            <select
              required
              value={want}
              onChange={(ev) => setWant(ev.target.value)}
              className={FIELD}
            >
              <option value="">Choose their week, or a gift</option>
              <optgroup label="A week of another Owner">
                {free
                  .filter((w) => !w.mine)
                  .map((w) => (
                    <option key={w.id} value={`week:${w.id}`}>
                      {name(w)}: {w.owner}
                    </option>
                  ))}
              </optgroup>
              <optgroup label="Nothing: I give my week away">
                {exchanges.owners.map((o) => (
                  <option key={o.place} value={`gift:${o.place}`}>
                    Gift to {o.name}
                  </option>
                ))}
              </optgroup>
            </select>
          </label>
          <label className="text-xs text-muted-foreground sm:col-span-2">
            Note (optional)
            <textarea
              rows={2}
              maxLength={500}
              value={note}
              onChange={(ev) => setNote(ev.target.value)}
              className={FIELD}
            />
          </label>
          <div className="flex gap-2 sm:col-span-2">
            <Button type="submit" size="sm" disabled={run.isPending}>
              Ask
            </Button>
            <Button type="button" size="sm" variant="outline" onClick={() => setOpen(false)}>
              Cancel
            </Button>
          </div>
        </form>
      ) : free.some((w) => w.mine) ? (
        <Button
          type="button"
          size="sm"
          variant="outline"
          className="mt-3"
          onClick={() => setOpen(true)}
        >
          Ask for an exchange
        </Button>
      ) : null}
    </section>
  );
}
