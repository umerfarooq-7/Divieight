/**
 * The Administrator's side of the Use Schedule (Exhibit C: C.4, C.7(a), C.8, C.9, C.10): what the admin page shows, exchanging two weeks of a draft, publishing,
 * and the overview of every home. The functions in the database check everything again.
 */
import { PLACES } from "@/lib/use-schedule/allocate";
import { checkSchedule, exchangeWeeks, type Week } from "@/lib/use-schedule/check";
import { buildUseYear, type HolidayKey } from "@/lib/use-schedule/dates";
import { momentText } from "@/lib/use-schedule/time-zones";
import {
  adminUseSchedule,
  automaticWindow,
  closingOf,
  homeLabel,
  lastOwnerBefore,
  loadHome,
  loadSettings,
  loadYear,
  loadYears,
  offSeason,
  openWindow,
  publishDeadline,
  read,
  setYearOneWindow,
  windowProblems,
  type UseScheduleDb,
  type YearRow,
} from "@/lib/use-schedule.server";
import { adminExchanges } from "@/lib/use-schedule-exchange.server";
import { managerMessages, sendManagerSchedule } from "@/lib/use-schedule-manager.server";
import { tellLongerWindow, tellPublished } from "@/lib/use-schedule-run.server";

type Db = UseScheduleDb;
const DAY_MS = 86_400_000;
/** How long before a window a problem shows in the overview. */
const AHEAD_MS = 60 * DAY_MS;

/** The people behind each owner key: "Ann Lee & Bo Lee". */
export async function ownerNames(
  db: Db,
  keys: Array<string | null>,
): Promise<Record<string, string>> {
  const all = [...new Set(keys.filter((k): k is string => Boolean(k)))];
  const [accounts, sellers] = [
    all.filter((k) => !k.startsWith("seller:")),
    all.filter((k) => k.startsWith("seller:")).map((k) => k.slice(7)),
  ];
  const members = accounts.length
    ? ((await read<Array<{
        buyer_account_id: string;
        full_name: string | null;
        role: string | null;
      }> | null>(
        db
          .from("account_members")
          .select("buyer_account_id, full_name, role")
          .in("buyer_account_id", accounts)
          .eq("status", "active")
          .order("role", { ascending: true }),
      )) ?? [])
    : [];
  const people = sellers.length
    ? ((await read<Array<{ id: string; full_name: string | null }> | null>(
        db.from("sellers").select("id, full_name").in("id", sellers),
      )) ?? [])
    : [];
  const out: Record<string, string> = {};
  for (const key of all) {
    const names = key.startsWith("seller:")
      ? people.filter((p) => `seller:${p.id}` === key).map((p) => p.full_name)
      : members.filter((m) => m.buyer_account_id === key).map((m) => m.full_name);
    out[key] = names.filter(Boolean).join(" & ") || "Name not on file";
  }
  return out;
}

export async function loadWeeks(db: Db, yearId: string): Promise<Week[]> {
  type Row = {
    id: string;
    week_number: number;
    start_date: string;
    end_date: string;
    kind: Week["kind"];
    holiday: HolidayKey | null;
    label: string | null;
    place_number: number | null;
    owner_key: string | null;
  };
  const rows =
    (await read<Row[] | null>(
      db
        .from("use_schedule_weeks")
        .select(
          "id, week_number, start_date, end_date, kind, holiday, label, place_number, owner_key",
        )
        .eq("year_id", yearId)
        .order("week_number", { ascending: true }),
    )) ?? [];
  return rows.map((r) => ({
    id: r.id,
    number: r.week_number,
    startDate: r.start_date,
    endDate: r.end_date,
    kind: r.kind,
    holiday: r.holiday,
    label: r.label,
    place: r.place_number,
    owner: r.owner_key,
  }));
}

async function setAsideDays(db: Db, year: YearRow): Promise<string[]> {
  const settings = await loadSettings(db, year.property_id);
  return buildUseYear(settings!.closing_date!, year.year_number, offSeason(settings)!)
    .weeks.filter((w) => w.kind === "set_aside")
    .map((w) => w.startDate);
}

const ACTIONS: Record<string, string> = {
  settings_saved: "Settings saved",
  places_set: "The eight places were set",
  window_set: "Selection window set",
  window_opened: "Selection window opened",
  list_saved: "A holiday list was saved",
  dates_moved: "Dates moved with the closing date",
  draft_saved: "Draft saved",
  published: "Schedule published",
  weeks_changed: "Published weeks changed",
  exchange_asked: "An Owner asked for an exchange",
  exchange_answered: "An Owner answered a request",
  credits_added: "Credits added for a set-aside week",
  closing_date_changed: "Closing date changed",
  closing_date_failed: "The closing date could not be applied",
  run_failed: "The scheduled run failed",
};

/** Everything the admin page of one home shows, except a year's weeks. */
export async function adminPage(db: Db, propertyId: string, now = new Date()) {
  const base = await adminUseSchedule(db, propertyId, now);
  const home = await loadHome(db, propertyId);
  type Audit = {
    id: string;
    actor_id: string | null;
    actor_type: string;
    action_type: string;
    metadata: Record<string, unknown> | null;
    created_at: string;
  };
  const log =
    (await read<Audit[] | null>(
      db
        .from("audit_log")
        .select("id, actor_id, actor_type, action_type, metadata, created_at")
        .eq("entity_type", "use_schedule")
        .eq("entity_id", propertyId)
        .order("created_at", { ascending: false })
        .limit(200),
    )) ?? [];
  // The automatic window of the next year, for a home whose first year is done.
  const { settings } = base;
  const off = offSeason(settings);
  const automatic =
    base.next.number > 1 && off && settings?.time_zone && settings.closing_date
      ? automaticWindow(
          buildUseYear(settings.closing_date, base.next.number, off),
          settings.time_zone,
        )
      : null;
  return {
    ...base,
    label: homeLabel(home),
    manager: await managerMessages(db, propertyId, await loadYears(db, propertyId)),
    exchanges: await adminExchanges(db, propertyId, now),
    plannedDateFromTitle: Boolean(home.anticipated_closing_date),
    automatic,
    names: await ownerNames(
      db,
      base.places.map((p) => p.owner_key),
    ),
    history: log.map((a) => ({
      id: a.id,
      at: a.created_at,
      what: ACTIONS[a.action_type.replace("use_schedule.", "")] ?? a.action_type,
      year: typeof a.metadata?.year_number === "number" ? a.metadata.year_number : null,
      reason: typeof a.metadata?.reason === "string" ? a.metadata.reason : null,
      by: !a.actor_id
        ? "Automatic"
        : a.actor_type === "owner"
          ? "An Owner"
          : `Administrator ${a.actor_id.slice(0, 8)}`,
    })),
  };
}

/** One year with its weeks, checks, lists and exchanges. The lists stay closed, to the admin too, until the window is over (C.7). */
export async function reviewYear(db: Db, yearId: string, now = new Date()) {
  const year = await loadYear(db, yearId);
  if (!year) throw new Error("That use year does not exist.");
  const windowOver =
    Boolean(year.window_opened_at) && now.getTime() >= Date.parse(year.window_closes_at!);
  const [weeks, previousOwner, setAside] = [
    await loadWeeks(db, yearId),
    await lastOwnerBefore(db, year),
    await setAsideDays(db, year),
  ];
  const lists = windowOver
    ? ((await read<Array<{ place_number: number; ranking: HolidayKey[] }> | null>(
        db
          .from("use_schedule_preferences")
          .select("place_number, ranking")
          .eq("year_id", yearId)
          .order("place_number", { ascending: true }),
      )) ?? [])
    : null;
  type Change = {
    id: string;
    kind: string;
    before: unknown;
    after: unknown;
    reason: string;
    created_at: string;
  };
  const changes =
    (await read<Change[] | null>(
      db
        .from("use_schedule_changes")
        .select("id, kind, before, after, reason, created_at")
        .eq("year_id", yearId)
        .order("created_at", { ascending: false }),
    )) ?? [];
  const places = Array.from({ length: PLACES }, (_, i) => i + 1).map((n) => {
    const own = weeks.filter((w) => w.place === n);
    const given = year.allocation_log.find((d) => d.type === "holiday" && d.placeId === String(n));
    return {
      place: n,
      owner: own[0]?.owner ?? null,
      choice: given?.type === "holiday" ? given.choice : null,
      listed: lists?.find((l) => l.place_number === n)?.ranking ?? null,
    };
  });
  return {
    id: year.id,
    number: year.year_number,
    status: year.status,
    version: year.draft_version,
    startDate: year.start_date,
    endDate: year.end_date,
    publishedAt: year.published_at,
    problemReason: year.published_with_problem_reason,
    weeks,
    previousOwner,
    setAside,
    places,
    listsOpen: windowOver,
    order: year.selection_order ?? [],
    log: year.allocation_log,
    changes: changes.map((c) => ({ id: c.id, kind: c.kind, reason: c.reason, at: c.created_at })),
    names: await ownerNames(db, [previousOwner, ...weeks.map((w) => w.owner)]),
  };
}

const STALE = "Someone else changed this draft. Look at it again before you go on.";

/** Exchanges two open weeks of a draft between their Owners. The result is checked again; a rule that is still broken keeps the draft in review. */
export async function exchangeDraftWeeks(
  db: Db,
  actorId: string,
  input: { yearId: string; version: number; weekA: number; weekB: number; reason: string },
) {
  const reason = input.reason.trim();
  if (!reason) throw new Error("Give a reason for the exchange.");
  const year = await loadYear(db, input.yearId);
  if (!year || (year.status !== "draft" && year.status !== "needs_review"))
    throw new Error("Only a draft can be changed here.");
  if (year.draft_version !== input.version) throw new Error(STALE);
  const weeks = await loadWeeks(db, year.id);
  const [a, b] = [
    weeks.find((w) => w.number === input.weekA),
    weeks.find((w) => w.number === input.weekB),
  ];
  if (!a || !b || a.kind !== "open" || b.kind !== "open")
    throw new Error("Only two open weeks can be exchanged.");
  if (a.owner === b.owner) throw new Error("Both weeks belong to the same Owner.");
  const next = exchangeWeeks(weeks, a.number, b.number);
  const { reasons } = checkSchedule(
    next,
    await lastOwnerBefore(db, year),
    await setAsideDays(db, year),
  );
  const status = await read<"draft" | "needs_review" | "stale">(
    db.rpc("save_use_schedule_draft", {
      _year: year.id,
      _version: input.version,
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
      _reasons: reasons,
      _log: [
        ...year.allocation_log,
        {
          type: "admin_exchange",
          week: a.number - 1,
          withWeek: b.number - 1,
          owners: [a.owner!, b.owner!],
          reason,
        },
      ],
      _reason: reason,
      _actor: actorId,
    }),
  );
  if (status === "stale") throw new Error(STALE);
  return { status, reasons };
}

/** Publishes once. A second admin at the same moment gets "already", and nobody is told twice. */
export async function publishYear(
  db: Db,
  actorId: string,
  input: { yearId: string; version: number; problemReason?: string | null },
  now = new Date(),
) {
  const result = await read<"published" | "already" | "stale">(
    db.rpc("publish_use_schedule", {
      _year: input.yearId,
      _version: input.version,
      _actor: actorId,
      _problem_reason: input.problemReason?.trim() || null,
    }),
  );
  if (result === "stale") throw new Error(STALE);
  if (result === "already") return { result, told: 0, manager: "already" as const };
  const year = (await loadYear(db, input.yearId))!;
  let told = 0;
  try {
    told = await tellPublished(db, year.property_id, year, now);
  } catch (e) {
    // It is published. The scheduled run sends what is still missing.
    console.error("[use-schedule] telling the Owners failed:", (e as Error).message);
  }
  let manager: "sent" | "failed" | "none" | "already" = "failed";
  try {
    manager = await sendManagerSchedule(db, year.id, now);
  } catch (e) {
    console.error("[use-schedule] writing to the property manager failed:", (e as Error).message);
  }
  return { result, told, manager };
}

/** Year 1: when the admin wants. A later year opens by itself; by hand only when that is overdue, and then at once. An open window only gets longer. */
export async function setWindow(
  db: Db,
  actorId: string,
  propertyId: string,
  input: { number: number; opensAt: string; closesAt: string; plannedClosingDate?: string | null },
  now = new Date(),
) {
  const existing = (await loadYears(db, propertyId)).find((y) => y.year_number === input.number);
  const wasOpen = existing?.status === "window_open";
  let result: { yearId: string; opened: boolean };
  if (input.number === 1) result = await setYearOneWindow(db, actorId, propertyId, input, now);
  else {
    const problems = await windowProblems(db, propertyId, input.number);
    if (problems.length) throw new Error(problems.join(" "));
    const settings = (await loadSettings(db, propertyId))!;
    const year = buildUseYear(settings.closing_date!, input.number, offSeason(settings)!);
    const automatic = automaticWindow(year, settings.time_zone!)!;
    if (!wasOpen && now.getTime() < Date.parse(automatic.opensAt))
      throw new Error(
        `This window opens by itself on ${momentText(automatic.opensAt, settings.time_zone!)}.`,
      );
    const yearId = await read<string>(
      db.rpc("set_use_schedule_window", {
        _property: propertyId,
        _number: input.number,
        _start: year.startDate,
        _end: year.endDate,
        _opens: now.toISOString(),
        _closes: input.closesAt,
        _actor: actorId,
      }),
    );
    result = { yearId, opened: await openWindow(db, yearId, actorId) };
  }
  if (wasOpen) await tellLongerWindow(db, result.yearId, now);
  return result;
}

export interface OverviewItem {
  propertyId: string;
  label: string;
  kind: "overdue" | "review" | "blocked" | "open";
  text: string;
}

/** The homes that need the Administrator, the most urgent first: overdue, drafts, blocked windows, open windows. */
export async function overview(db: Db, now = new Date()): Promise<OverviewItem[]> {
  const settings =
    (await read<Array<{ property_id: string }> | null>(
      db.from("use_schedule_settings").select("property_id"),
    )) ?? [];
  const accepted =
    (await read<Array<{ property_id: string | null }> | null>(
      db
        .from("authorization_requests")
        .select("property_id")
        .eq("status", "authorized")
        .in("action_type", ["counter_offer_acceptance", "final_repa_acceptance"]),
    )) ?? [];
  const out: OverviewItem[] = [];
  for (const id of new Set([...settings, ...accepted].flatMap((r) => r.property_id ?? []))) {
    const [home, years, set] = [
      await loadHome(db, id),
      await loadYears(db, id),
      await loadSettings(db, id),
    ];
    const add = (kind: OverviewItem["kind"], text: string) =>
      out.push({ propertyId: id, label: homeLabel(home), kind, text });
    const last = years.at(-1);
    for (const y of years) {
      if (y.status === "window_open")
        add(
          "open",
          `Use year ${y.year_number}: holiday selection is open until ${momentText(y.window_closes_at!, set!.time_zone!)}.`,
        );
      if (y.status !== "draft" && y.status !== "needs_review") continue;
      const by = publishDeadline(y, set!);
      const late = now.getTime() >= Date.parse(by);
      add(
        late ? "overdue" : "review",
        `Use year ${y.year_number}: ${y.status === "draft" ? "the draft is ready for your review" : "the draft needs your decision"}. ${late ? "It was due" : "Publish it"} by ${momentText(by, set!.time_zone!)}.`,
      );
    }
    // A window that can't open: before the first one from the accepted offer on, later from two months before.
    let next: number | null = null;
    if (!last || (last.year_number === 1 && last.status === "preparing")) {
      const closed = closingOf(home, set).final || home.listing_status === "active";
      if (!closed && accepted.some((a) => a.property_id === id)) next = 1;
    } else if (last.status === "published" || last.status === "preparing") {
      const number = last.status === "published" ? last.year_number + 1 : last.year_number;
      const opens = automaticWindow(
        buildUseYear(set!.closing_date!, number, offSeason(set)!),
        set!.time_zone!,
      )!.opensAt;
      if (Date.parse(opens) - now.getTime() < AHEAD_MS) next = number;
    }
    if (next) {
      const problems = await windowProblems(db, id, next);
      if (problems.length)
        add("blocked", `Use year ${next}: the selection window can't open. ${problems.join(" ")}`);
      else if (next === 1 && !last) add("blocked", "Use year 1: set the first selection window.");
    }
  }
  const rank = ["overdue", "review", "blocked", "open"];
  return out.sort(
    (a, b) => rank.indexOf(a.kind) - rank.indexOf(b.kind) || a.label.localeCompare(b.label),
  );
}
