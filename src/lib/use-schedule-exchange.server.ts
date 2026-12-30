/**
 * Published weeks that change hands (Exhibit C.10; Operating Agreement 11.a): an exchange or a gift that both Owners agreed to and the Administrator records, and
 * the weeks of a share that was sold. The selection order never changes by an exchange. The functions in the database check everything again.
 */
import { loadWeeks, ownerNames } from "@/lib/use-schedule-admin.server";
import { sendManagerChange } from "@/lib/use-schedule-manager.server";
import { homeOf, tellAdmins, tellOwners } from "@/lib/use-schedule-notices.server";
import { checkSchedule } from "@/lib/use-schedule/check";
import { buildUseYear } from "@/lib/use-schedule/dates";
import { stayText } from "@/lib/use-schedule/ranking";
import { localMoment } from "@/lib/use-schedule/time-zones";
import {
  lastOwnerBefore,
  loadPlaces,
  loadSettings,
  loadYears,
  offSeason,
  read,
  syncPlaces,
  type UseScheduleDb,
} from "@/lib/use-schedule.server";

type Db = UseScheduleDb;
const DAY_MS = 86_400_000;

interface ExchangeRow {
  id: string;
  property_id: string;
  kind: "exchange" | "gift";
  week_id: string | null;
  week_start: string;
  from_owner_key: string;
  other_week_id: string | null;
  other_week_start: string | null;
  to_owner_key: string;
  note: string | null;
  status: "asked" | "agreed" | "declined" | "withdrawn" | "recorded";
  confirmation: string | null;
  asked_at: string;
  recorded_at: string | null;
}
const COLUMNS =
  "id, property_id, kind, week_id, week_start, from_owner_key, other_week_id, other_week_start, to_owner_key, note, status, confirmation, asked_at, recorded_at";

/** "Fri Jul 2, 4:00 PM to Fri Jul 9, 10:00 AM, 2027" */
const weekText = (start: string) => {
  const end = new Date(Date.parse(`${start}T00:00:00Z`) + 7 * DAY_MS).toISOString().slice(0, 10);
  return `${stayText(start, end)}, ${end.slice(0, 4)}`;
};

/** Null before use-schedule-exchanges.sql has been run: the schedule is shown without exchanges. */
async function loadExchanges(db: Db, propertyId: string): Promise<ExchangeRow[] | null> {
  try {
    return (
      (await read<ExchangeRow[] | null>(
        db
          .from("use_schedule_exchanges")
          .select(COLUMNS)
          .eq("property_id", propertyId)
          .order("asked_at", { ascending: false })
          .limit(100),
      )) ?? []
    );
  } catch (e) {
    console.error("[use-schedule] reading the exchanges failed:", (e as Error).message);
    return null;
  }
}

const loadExchange = (db: Db, id: string) =>
  read<ExchangeRow | null>(
    db.from("use_schedule_exchanges").select(COLUMNS).eq("id", id).maybeSingle(),
  );

export interface MyExchange {
  id: string;
  kind: "exchange" | "gift";
  status: ExchangeRow["status"];
  /** True when I asked. */
  mine: boolean;
  other: string;
  weekStart: string;
  otherWeekStart: string | null;
  note: string | null;
}

/** For the Owner's page: the requests this Owner made or received, and the Owners a week can be given to, by their place. */
export async function myExchanges(db: Db, propertyId: string, keys: string[]) {
  const rows = await loadExchanges(db, propertyId);
  if (!rows) return null;
  const places = await loadPlaces(db, propertyId);
  const own = rows.filter((r) => keys.includes(r.from_owner_key) || keys.includes(r.to_owner_key));
  const others = places.filter(
    (p, i) =>
      !keys.includes(p.owner_key) && places.findIndex((q) => q.owner_key === p.owner_key) === i,
  );
  const names = await ownerNames(db, [
    ...own.flatMap((r) => [r.from_owner_key, r.to_owner_key]),
    ...others.map((p) => p.owner_key),
  ]);
  return {
    owners: others.map((p) => ({ place: p.place_number, name: names[p.owner_key]! })),
    list: own.map((r): MyExchange => {
      const mine = keys.includes(r.from_owner_key);
      return {
        id: r.id,
        kind: r.kind,
        status: r.status,
        mine,
        other: names[mine ? r.to_owner_key : r.from_owner_key]!,
        weekStart: r.week_start,
        otherWeekStart: r.other_week_start,
        note: r.note,
      };
    }),
  };
}

/** For the Administrator's page: the weeks that can still change hands, and every request. */
export async function adminExchanges(db: Db, propertyId: string, now: Date) {
  const rows = await loadExchanges(db, propertyId);
  const settings = await loadSettings(db, propertyId);
  if (!rows || !settings?.time_zone) return null;
  const zone = settings.time_zone;
  const years = (await loadYears(db, propertyId)).filter((y) => y.status === "published");
  const weeks = (await Promise.all(years.map((y) => loadWeeks(db, y.id)))).flat();
  const places = await loadPlaces(db, propertyId);
  const names = await ownerNames(db, [
    ...weeks.map((w) => w.owner),
    ...places.map((p) => p.owner_key),
    ...rows.flatMap((r) => [r.from_owner_key, r.to_owner_key]),
  ]);
  return {
    names,
    owners: [...new Set(places.map((p) => p.owner_key))],
    weeks: weeks.map((w) => ({
      id: w.id,
      startDate: w.startDate,
      endDate: w.endDate,
      label: w.label,
      owner: w.owner,
      free:
        w.kind !== "set_aside" && now.getTime() < localMoment(w.startDate, "16:00", zone).getTime(),
    })),
    list: rows.map((r) => ({
      id: r.id,
      kind: r.kind,
      status: r.status,
      from: r.from_owner_key,
      to: r.to_owner_key,
      weekId: r.week_id,
      otherWeekId: r.other_week_id,
      weekStart: r.week_start,
      otherWeekStart: r.other_week_start,
      note: r.note,
      confirmation: r.confirmation,
      at: r.recorded_at ?? r.asked_at,
    })),
  };
}

/** A notice that fails never undoes what was saved. */
async function quietly(what: () => Promise<unknown>) {
  try {
    await what();
  } catch (e) {
    console.error("[use-schedule] a notice about an exchange failed:", (e as Error).message);
  }
}

const inWords = (e: ExchangeRow) =>
  e.other_week_start
    ? `${weekText(e.week_start)} for ${weekText(e.other_week_start)}`
    : `${weekText(e.week_start)} as a gift`;

/** An Owner asks another Owner. Nothing changes yet. */
export async function askExchange(
  db: Db,
  userId: string,
  input: {
    propertyId: string;
    weekId: string;
    otherWeekId: string | null;
    toPlace: number | null;
    note: string | null;
  },
  now = new Date(),
): Promise<{ id: string }> {
  const to = input.otherWeekId
    ? (
        (await read<{ owner_key: string | null } | null>(
          db
            .from("use_schedule_weeks")
            .select("owner_key")
            .eq("id", input.otherWeekId)
            .eq("property_id", input.propertyId)
            .maybeSingle(),
        )) ?? null
      )?.owner_key
    : (await loadPlaces(db, input.propertyId)).find((p) => p.place_number === input.toPlace)
        ?.owner_key;
  if (!to) throw new Error("Choose the week or the Owner you want to exchange with.");
  const id = await read<string>(
    db.rpc("ask_use_schedule_exchange", {
      _property: input.propertyId,
      _week: input.weekId,
      _other_week: input.otherWeekId,
      _to: to,
      _note: input.note,
      _user: userId,
    }),
  );
  await quietly(async () => {
    const [e, home] = [(await loadExchange(db, id))!, (await homeOf(db, input.propertyId))!];
    const names = await ownerNames(db, [e.from_owner_key, e.to_owner_key]);
    const from = names[e.from_owner_key]!;
    const note = e.note ? ` Their note: ${e.note}` : "";
    await tellOwners(
      db,
      home,
      null,
      "exchange_asked",
      [e.to_owner_key],
      e.kind === "gift" ? "An Owner wants to give you a week" : "An Owner wants to exchange weeks",
      `${from} offers you ${inWords(e)} at ${home.label}. Agree or decline on the Use Schedule page.${note}`,
      now,
      id,
    );
    await tellAdmins(
      db,
      home.id,
      null,
      "exchange_asked",
      id,
      "An Owner asked for an exchange",
      `${from} offers ${names[e.to_owner_key]} ${inWords(e)} at ${home.label}. It is waiting for the other Owner.`,
      now,
    );
  });
  return { id };
}

export async function answerExchange(
  db: Db,
  userId: string,
  input: { id: string; answer: "agreed" | "declined" | "withdrawn" },
  now = new Date(),
): Promise<void> {
  await read(
    db.rpc("answer_use_schedule_exchange", {
      _id: input.id,
      _answer: input.answer,
      _user: userId,
    }),
  );
  await quietly(async () => {
    const e = (await loadExchange(db, input.id))!;
    const home = (await homeOf(db, e.property_id))!;
    const names = await ownerNames(db, [e.from_owner_key, e.to_owner_key]);
    const [who, whom] =
      input.answer === "withdrawn"
        ? [e.from_owner_key, e.to_owner_key]
        : [e.to_owner_key, e.from_owner_key];
    const did = { agreed: "agreed to", declined: "declined", withdrawn: "withdrew" }[input.answer];
    await tellOwners(
      db,
      home,
      null,
      `exchange_${input.answer}`,
      [whom],
      `Your exchange was ${input.answer === "agreed" ? "agreed to" : input.answer}`,
      `${names[who]} ${did} ${inWords(e)} at ${home.label}.${input.answer === "agreed" ? " It counts when the Administrator has recorded it." : ""}`,
      now,
      e.id,
    );
    if (input.answer === "agreed")
      await tellAdmins(
        db,
        home.id,
        null,
        "exchange_agreed",
        e.id,
        "An exchange is ready to record",
        `${names[e.from_owner_key]} and ${names[e.to_owner_key]} agreed on ${inWords(e)} at ${home.label}. Record it on the Use Schedule page.`,
        now,
      );
  });
}

/** The Administrator records it, and the published schedule changes at once. */
export async function recordExchange(
  db: Db,
  actorId: string,
  input: {
    propertyId: string;
    id?: string | null;
    weekId?: string | null;
    otherWeekId?: string | null;
    to?: string | null;
    confirmation: string | null;
  },
  now = new Date(),
): Promise<{ result: "recorded" | "already" }> {
  const done = await read<{ result: "recorded" | "already"; change_id?: string }>(
    db.rpc("record_use_schedule_exchange", {
      _id: input.id ?? null,
      _property: input.propertyId,
      _week: input.weekId ?? null,
      _other_week: input.otherWeekId ?? null,
      _to: input.to ?? null,
      _confirmation: input.confirmation,
      _actor: actorId,
    }),
  );
  if (done.change_id) await quietly(() => tellChanges(db, input.propertyId, now, done.change_id));
  return { result: done.result };
}

/**
 * C.10(c): after a sale the new Owner has the place of the share, its order, its holiday list and every week that has not begun. Can run at any time; when everything
 * is in order it changes nothing. A home without a selection order yet has nothing to move.
 */
export async function finishTransfer(
  db: Db,
  propertyId: string,
  actorId: string | null,
  now = new Date(),
): Promise<number> {
  if (!(await loadPlaces(db, propertyId)).length) return 0;
  if (await syncPlaces(db, propertyId, actorId, "The share changed hands.")) return 0;
  const { data, error } = await db.rpc("move_transferred_weeks", {
    _property: propertyId,
    _actor: actorId,
  });
  if (error) {
    // Before use-schedule-exchanges.sql has been run the places move, and the weeks with a later run.
    if (/move_transferred_weeks/.test((error as { message: string }).message)) {
      console.error("[use-schedule] weeks not moved. Has use-schedule-exchanges.sql been run?");
      return 0;
    }
    throw new Error((error as { message: string }).message);
  }
  const moved = (data ?? []) as Array<{ change_id: string; starts: string[] }>;
  for (const m of moved) await quietly(() => tellChanges(db, propertyId, now, m.change_id));
  await giveDraftToOwners(db, propertyId, actorId);
  return moved.reduce((n, m) => n + m.starts.length, 0);
}

/** A draft that is waiting for the Administrator keeps its weeks; they go to who has the place now, and the rules are checked again. */
async function giveDraftToOwners(db: Db, propertyId: string, actorId: string | null) {
  const places = await loadPlaces(db, propertyId);
  const settings = await loadSettings(db, propertyId);
  for (const year of await loadYears(db, propertyId)) {
    if (year.status !== "draft" && year.status !== "needs_review") continue;
    const weeks = await loadWeeks(db, year.id);
    const next = weeks.map((w) => ({
      ...w,
      owner: w.place ? places.find((p) => p.place_number === w.place)!.owner_key : w.owner,
    }));
    if (next.every((w, i) => w.owner === weeks[i]!.owner)) continue;
    const setAside = buildUseYear(settings!.closing_date!, year.year_number, offSeason(settings)!)
      .weeks.filter((w) => w.kind === "set_aside")
      .map((w) => w.startDate);
    await read(
      db.rpc("save_use_schedule_draft", {
        _year: year.id,
        _version: year.draft_version,
        _start: year.start_date,
        _end: year.end_date,
        _weeks: next.map((w) => ({
          week_number: w.number,
          start_date: w.startDate,
          kind: w.kind,
          holiday: w.holiday,
          label: w.label,
          place_number: w.place,
          owner_key: w.owner,
        })),
        _reasons: checkSchedule(next, await lastOwnerBefore(db, year), setAside).reasons,
        _log: year.allocation_log,
        _reason: "The share changed hands.",
        _actor: actorId,
      }),
    );
  }
}

/** Tells the Owners and the property manager about weeks that changed hands, and the admins about a sold share. With an id only that change; the scheduled run goes over the last seven days. */
export async function tellChanges(
  db: Db,
  propertyId: string,
  now: Date,
  changeId?: string,
): Promise<number> {
  type Side = Array<{ start_date: string; owner_key: string }>;
  const all =
    (await read<Array<{
      id: string;
      kind: string;
      before: Side;
      after: Side;
      created_at: string;
    }> | null>(
      db
        .from("use_schedule_changes")
        .select("id, kind, before, after, created_at")
        .eq("property_id", propertyId)
        .in("kind", ["exchange", "gift", "transfer", "correction"])
        .order("created_at", { ascending: false })
        .limit(50),
    )) ?? [];
  const changes = all.filter((c) =>
    changeId ? c.id === changeId : now.getTime() - Date.parse(c.created_at) < 7 * DAY_MS,
  );
  const home = changes.length ? await homeOf(db, propertyId) : null;
  if (!home) return 0;
  let sent = 0;
  for (const c of changes) {
    const list = (side: Side, owner: string) =>
      side
        .filter((w) => w.owner_key === owner)
        .map((w) => weekText(w.start_date))
        .join("; ");
    // Who sold a share is told with the sale itself.
    const owners = [...c.after, ...(c.kind === "transfer" ? [] : c.before)].map((w) => w.owner_key);
    for (const owner of new Set(owners)) {
      const [got, gone] = [list(c.after, owner), list(c.before, owner)];
      sent += await tellOwners(
        db,
        home,
        null,
        "weeks_changed",
        [owner],
        "Your weeks have changed",
        `The Use Schedule of ${home.label} has changed.${got ? ` You now have: ${got}.` : ""}${gone ? ` You no longer have: ${gone}.` : ""}`,
        now,
        c.id,
      );
    }
    if (c.kind === "transfer")
      sent += await tellAdmins(
        db,
        propertyId,
        null,
        "weeks_transferred",
        c.id,
        "Weeks went to a new Owner",
        `A share of ${home.label} changed hands. ${c.after.length} ${c.after.length === 1 ? "week that has" : "weeks that have"} not begun went to the new Owner.`,
        now,
      );
    sent += await sendManagerChange(
      db,
      propertyId,
      c.id,
      c.after.map((w) => w.start_date),
      now,
    );
  }
  return sent;
}
