import { useEffect, useRef, useState, type PointerEvent, type ReactNode } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useServerFn } from "@tanstack/react-start";
import { ArrowDown, ArrowUp, GripVertical } from "lucide-react";
import { toast } from "sonner";
import { timeLeft } from "@/components/owner/VoteBits";
import { Button } from "@/components/ui/button";
import { formatDate } from "@/lib/format-date";
import { getMyHolidayLists, saveMyHolidayList } from "@/lib/use-schedule.functions";
import type { MyPlace, MySelection, MyUseSchedule } from "@/lib/use-schedule.server";
import type { HolidayKey } from "@/lib/use-schedule/dates";
import { dropIndex, fullOrder, moveItem, ordinal, stayText } from "@/lib/use-schedule/ranking";
import { momentText } from "@/lib/use-schedule/time-zones";
import { cn } from "@/lib/utils";

const HOW = [
  "When the window closes, holidays are given in the order below: each Owner gets the highest holiday on their list that is still free.",
  "The other five weeks for each share are placed automatically.",
  "Nobody gets two weeks in a row, and everyone gets at least one week in every season.",
  "The schedule appears here within three days after the window closes.",
];

/** The holiday lists of the signed-in person for one home. Opens on the Owner's calendar page and, before closing, on the buyer's page of the home (embedded). */
export function UseScheduleSelection({
  propertyId,
  userId,
  embedded = false,
}: {
  propertyId: string;
  userId: string;
  embedded?: boolean;
}) {
  const qc = useQueryClient();
  const load = useServerFn(getMyHolidayLists);
  const send = useServerFn(saveMyHolidayList);
  const queryKey = ["use-schedule", propertyId, userId];
  const { data, isLoading, isError, refetch } = useQuery({
    queryKey,
    retry: false,
    queryFn: () => load({ data: { propertyId } }),
  });

  if (embedded && !data?.selection && !data?.opensAt) return null;
  if (isLoading) return <p className="text-sm text-muted-foreground">Loading…</p>;
  if (isError || !data)
    return (
      <p className="text-sm text-muted-foreground">
        We couldn't load the Use Schedule.{" "}
        <button
          type="button"
          onClick={() => void refetch()}
          className="font-medium text-primary hover:underline"
        >
          Try again
        </button>
      </p>
    );
  return (
    <UseScheduleView
      data={data}
      embedded={embedded}
      onSave={async (yearId, placeNumber, ranking) => {
        try {
          await send({ data: { yearId, placeNumber, ranking } });
          await qc.invalidateQueries({ queryKey });
          return null;
        } catch (e) {
          // The window may have closed while the page was open: show the page as it is now.
          await qc.invalidateQueries({ queryKey });
          return (e as Error).message;
        }
      }}
      onClosed={() => void qc.invalidateQueries({ queryKey })}
    />
  );
}

type Save = (yearId: string, placeNumber: number, ranking: HolidayKey[]) => Promise<string | null>;

export function UseScheduleView({
  data,
  embedded = false,
  onSave,
  onClosed,
}: {
  data: MyUseSchedule;
  embedded?: boolean;
  onSave: Save;
  onClosed: () => void;
}) {
  const s = data.selection;
  const Title = embedded ? "h2" : "h1";
  const top = useRef<HTMLElement>(null);
  // The link in a notice points here, but this part appears after the page has loaded.
  useEffect(() => {
    if (embedded && window.location.hash === "#use-schedule") top.current?.scrollIntoView();
  }, [embedded]);
  return (
    <section
      ref={top}
      aria-label="Use Schedule"
      className={
        embedded ? "mt-6 scroll-mt-24 rounded-xl border border-border bg-card p-4 sm:p-6" : ""
      }
    >
      <Title
        className={cn(
          "font-display font-semibold text-foreground",
          embedded ? "text-lg" : "text-2xl sm:text-3xl",
        )}
      >
        Use Schedule
      </Title>
      {s ? (
        <Selection key={s.yearId} s={s} onSave={onSave} onClosed={onClosed} />
      ) : (
        <p className="mt-3 text-sm text-muted-foreground">
          {data.opensAt && data.timeZone
            ? `You can rank your holidays from ${momentText(data.opensAt, data.timeZone)}. We'll tell you when it opens.`
            : "Holiday selection hasn't opened yet. We'll tell you when you can rank your holidays."}
        </p>
      )}
    </section>
  );
}

function Selection({
  s,
  onSave,
  onClosed,
}: {
  s: MySelection;
  onSave: Save;
  onClosed: () => void;
}) {
  const all = s.holidays.map((h) => h.key);
  /** Changes that are not saved yet, by place. */
  const [edits, setEdits] = useState<Record<number, HolidayKey[]>>({});
  const [problem, setProblem] = useState<string | null>(null);
  // The server's clock, moved on by the time since the page got it.
  const [clock, setClock] = useState(() => Date.parse(s.now));
  useEffect(() => {
    const [server, here] = [Date.parse(s.now), Date.now()];
    setClock(server);
    const timer = setInterval(() => setClock(server + Date.now() - here), 15_000);
    return () => clearInterval(timer);
  }, [s.now]);
  const closes = Date.parse(s.closesAt!);
  const timeUp = s.open && clock >= closes;
  const closed = useRef(onClosed);
  closed.current = onClosed;
  useEffect(() => {
    if (timeUp) closed.current();
  }, [timeUp]);

  const orderOf = (p: MyPlace) => edits[p.placeNumber] ?? fullOrder(p.ranking, all);
  const two = s.places.length > 1;

  async function save(p: MyPlace) {
    setProblem(null);
    const error = await onSave(s.yearId, p.placeNumber, orderOf(p));
    if (error) return setProblem(error);
    setEdits(({ [p.placeNumber]: _saved, ...rest }) => rest);
    toast.success("Your list is saved.");
  }

  return (
    <>
      <p className="mt-1 text-sm text-muted-foreground">
        Use year {s.yearNumber}, starting {formatDate(s.startDate)}
      </p>
      {s.open ? (
        <>
          <p className="mt-4 text-base text-foreground">
            Rank the eight holidays, first choice at the top.
          </p>
          <p className="mt-1 text-sm text-foreground">
            Closes {momentText(s.closesAt!, s.timeZone)}
            {timeUp ? "." : ` (${timeLeft(closes, clock)} left).`} You can change your list until
            then.
          </p>
        </>
      ) : (
        <p className="mt-4 rounded-lg border border-border bg-secondary p-4 text-sm font-medium text-foreground">
          {s.status === "published"
            ? "The schedule for this year is published."
            : "The window is closed. The schedule is being prepared."}
        </p>
      )}
      {problem ? (
        <p
          role="alert"
          className="mt-4 rounded-lg border border-destructive/50 bg-destructive/10 p-4 text-sm text-foreground"
        >
          {problem}
        </p>
      ) : null}
      {two ? (
        <p className="mt-3 text-sm text-muted-foreground">
          You have two shares, so you have two lists and get two holidays. They won't be back to
          back when that can be avoided.
        </p>
      ) : null}

      <div className={cn("mt-5 grid gap-6", two && "xl:grid-cols-2")}>
        {s.places.map((p, i) => {
          const other = s.places.find((o) => o !== p);
          return (
            <PlaceList
              key={p.placeNumber}
              s={s}
              place={p}
              title={two ? `Share ${i + 1}` : null}
              order={orderOf(p)}
              changed={p.placeNumber in edits}
              onChange={(next) => setEdits((e) => ({ ...e, [p.placeNumber]: next }))}
              onSave={() => save(p)}
              copy={
                other
                  ? {
                      label: `Copy the order from Share ${s.places.indexOf(other) + 1}`,
                      run: () => setEdits((e) => ({ ...e, [p.placeNumber]: orderOf(other) })),
                    }
                  : null
              }
            />
          );
        })}
      </div>

      <div className="mt-6 grid gap-6 md:grid-cols-2">
        <div>
          <h2 className="text-sm font-semibold text-foreground">What happens next</h2>
          <ul className="mt-2 list-disc space-y-1 pl-5 text-sm text-muted-foreground">
            {HOW.map((line) => (
              <li key={line}>{line}</li>
            ))}
          </ul>
        </div>
        <div>
          <h2 className="text-sm font-semibold text-foreground">Order this year</h2>
          <ol className="mt-2 space-y-1 text-sm">
            {s.order.map((o) => (
              <li
                key={o.position}
                className={o.mine ? "font-semibold text-foreground" : "text-muted-foreground"}
              >
                {ordinal(o.position)}: {o.name}
                {o.mine && two ? ` (Share ${o.mine})` : ""}
              </li>
            ))}
          </ol>
        </div>
      </div>
    </>
  );
}

function PlaceList(props: {
  s: MySelection;
  place: MyPlace;
  title: string | null;
  order: HolidayKey[];
  changed: boolean;
  onChange: (next: HolidayKey[]) => void;
  onSave: () => Promise<void>;
  copy: { label: string; run: () => void } | null;
}) {
  const { s, place, title, order, changed, onChange, onSave, copy } = props;
  const [saving, setSaving] = useState(false);
  const [moved, setMoved] = useState("");
  const [drag, setDrag] = useState<{ from: number; to: number; startY: number; dy: number } | null>(
    null,
  );
  const list = useRef<HTMLOListElement>(null);
  const middles = useRef<number[]>([]);
  const holiday = (k: HolidayKey) => s.holidays.find((h) => h.key === k)!;
  const saved = place.savedAt !== null;
  const editable = s.open && !saving;

  function move(from: number, to: number) {
    if (!editable || to < 0 || to >= order.length || to === from) return;
    onChange(moveItem(order, from, to));
    setMoved(`${holiday(order[from]!).name} is now number ${to + 1} of ${order.length}.`);
  }
  function grab(e: PointerEvent<HTMLElement>, from: number) {
    if (!editable || e.button !== 0) return;
    e.preventDefault();
    e.currentTarget.setPointerCapture(e.pointerId);
    middles.current = [...list.current!.children].map((li) => {
      const r = li.getBoundingClientRect();
      return r.top + r.height / 2 + window.scrollY;
    });
    setDrag({ from, to: from, startY: e.pageY, dy: 0 });
  }

  let status: ReactNode;
  if (!s.open)
    status = saved ? null : <p className="text-sm text-foreground">No list was saved. {s.note}</p>;
  else if (!saved)
    status = (
      <p className="rounded-lg border border-amber-500/60 bg-amber-500/10 p-3 text-sm text-foreground">
        <strong>Nothing is saved yet.</strong>{" "}
        {changed
          ? "Press Save to keep your order."
          : "The holidays below are only in date order. Put them in your order and press Save."}{" "}
        {s.note}
      </p>
    );
  else if (changed)
    status = (
      <p className="rounded-lg border border-amber-500/60 bg-amber-500/10 p-3 text-sm text-foreground">
        You have changes that are not saved. Press Save to keep them.
      </p>
    );

  const shown = s.open ? order : place.ranking;
  return (
    <div>
      {title ? <h2 className="text-base font-semibold text-foreground">{title}</h2> : null}
      <p className="text-sm text-foreground">
        You choose {ordinal(place.position)} of {s.order.length}.
      </p>
      <div className="mt-3">{status}</div>
      <ol
        ref={list}
        aria-label={title ? `Holidays for ${title}` : "Holidays"}
        className="mt-3 space-y-2"
      >
        {shown.map((k, i) => {
          const h = holiday(k);
          const lifted = drag?.from === i;
          const target = drag && drag.to !== drag.from && drag.to === i;
          return (
            <li
              key={k}
              style={lifted ? { transform: `translateY(${drag.dy}px)` } : undefined}
              className={cn(
                "flex items-center gap-2 rounded-lg border border-border bg-card p-2",
                lifted && "relative z-10 shadow-lg",
                target &&
                  (drag.to < drag.from
                    ? "border-t-4 border-t-primary"
                    : "border-b-4 border-b-primary"),
              )}
            >
              {s.open ? (
                <span
                  aria-hidden
                  title="Drag to move"
                  onPointerDown={(e) => grab(e, i)}
                  onPointerMove={(e) =>
                    drag &&
                    setDrag({
                      ...drag,
                      dy: e.pageY - drag.startY,
                      to: dropIndex(middles.current, e.pageY, drag.from),
                    })
                  }
                  onPointerUp={() => {
                    if (drag) move(drag.from, drag.to);
                    setDrag(null);
                  }}
                  onPointerCancel={() => setDrag(null)}
                  className="flex h-11 w-8 shrink-0 cursor-grab touch-none select-none items-center justify-center text-muted-foreground"
                >
                  <GripVertical className="h-5 w-5" />
                </span>
              ) : null}
              <span className="w-5 shrink-0 text-center text-sm font-semibold text-foreground">
                {i + 1}
              </span>
              <span className="min-w-0 flex-1 text-sm">
                <span className="block font-medium text-foreground">{h.name}</span>
                <span className="block text-xs text-muted-foreground">
                  {stayText(h.startDate, h.endDate)}
                </span>
              </span>
              {s.open ? (
                <span className="flex shrink-0 gap-1">
                  {(
                    [
                      [-1, "up", ArrowUp],
                      [1, "down", ArrowDown],
                    ] as const
                  ).map(([step, word, Icon]) => {
                    const off = !editable || i + step < 0 || i + step >= order.length;
                    // aria-disabled, not disabled: a keyboard user keeps their place at the top and the bottom.
                    return (
                      <button
                        key={word}
                        type="button"
                        aria-label={`Move ${h.name} ${word}`}
                        aria-disabled={off}
                        onClick={() => move(i, i + step)}
                        className={cn(
                          "flex h-11 w-11 items-center justify-center rounded-md border border-border text-foreground",
                          off ? "opacity-30" : "hover:bg-secondary",
                        )}
                      >
                        <Icon className="h-4 w-4" aria-hidden />
                      </button>
                    );
                  })}
                </span>
              ) : null}
            </li>
          );
        })}
      </ol>
      <p aria-live="polite" className="sr-only">
        {moved}
      </p>
      {s.open ? (
        <div className="mt-3 flex flex-wrap items-center gap-2">
          <Button
            type="button"
            disabled={saving || (saved && !changed && place.ranking.length === order.length)}
            onClick={async () => {
              setSaving(true);
              await onSave();
              setSaving(false);
            }}
          >
            {saving ? "Saving…" : title ? `Save ${title}` : "Save"}
          </Button>
          {copy ? (
            <Button type="button" variant="outline" disabled={saving} onClick={copy.run}>
              {copy.label}
            </Button>
          ) : null}
        </div>
      ) : null}
      {saved ? (
        <p className="mt-2 text-sm text-muted-foreground">
          Saved {momentText(place.savedAt!, s.timeZone)} by{" "}
          {place.savedBy === "You" ? "you" : place.savedBy}.
        </p>
      ) : null}
    </div>
  );
}
