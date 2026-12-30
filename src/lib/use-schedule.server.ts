/**
 * The Use Schedule on the server (Exhibit C): settings, the eight places, the selection window, the holiday lists, and the draft made from them.
 * The dates come from use-schedule/dates.ts, the weeks from use-schedule/allocate.ts, and the database (use-schedule.sql) refuses what the rules don't allow.
 */
import { deliver, adminRecipients } from "@/lib/authorization.notify.server";
import { compareRanks, type RankRow } from "@/lib/priority-rank";
import { sellerAcceptanceAuthorized } from "@/lib/title-escrow.server";
import {
  allocate,
  orderForYear,
  PLACES,
  type Decision,
  type Reason,
} from "@/lib/use-schedule/allocate";
import {
  buildUseYear,
  HOLIDAY_NAMES,
  type HolidayKey,
  type OffSeasonDates,
  type UseYear,
} from "@/lib/use-schedule/dates";
import { localDate, localMoment, suggestTimeZone } from "@/lib/use-schedule/time-zones";

export type UseScheduleDb = {
  from: (t: string) => any;
  rpc: (
    fn: string,
    args: Record<string, unknown>,
  ) => PromiseLike<{ data: any; error: { message: string } | null }>;
};

type Db = UseScheduleDb;

const MISSING_SCHEMA =
  "The database is missing the Use Schedule. Run use-schedule.sql in Supabase.";
const DAY_MS = 86_400_000;
export const NO_LIST_TEXT =
  "If none of the holidays on your list is free when your turn comes, you get the earliest holiday still available.";

export interface SettingsRow {
  property_id: string;
  spring_date: string | null;
  fall_date: string | null;
  time_zone: string | null;
  closing_date: string | null;
  closing_is_final: boolean;
  year_one_start: string | null;
  property_manager_name: string | null;
  property_manager_email: string | null;
  administrator_compensation_cents: number | null;
  dates_locked_at: string | null;
}

export interface YearRow {
  id: string;
  property_id: string;
  year_number: number;
  start_date: string;
  end_date: string;
  status: "preparing" | "window_open" | "draft" | "needs_review" | "published";
  window_opens_at: string | null;
  window_closes_at: string | null;
  window_opened_at: string | null;
  reminder_sent_at: string | null;
  selection_order: number[] | null;
  review_reasons: Reason[];
  allocation_log: Decision[];
  published_by: string | null;
  published_with_problem_reason: string | null;
  draft_version: number;
  published_at: string | null;
}

export interface PlaceRow {
  place_number: number;
  share_number: number;
  owner_key: string;
}

/** Runs a query and stops on an error, so a failed read is never taken for "nothing there". */
export async function read<T>(
  query: PromiseLike<{ data: unknown; error?: { message: string } | null }>,
): Promise<T> {
  const { data, error } = await query;
  if (error)
    throw new Error(
      /use_schedule/.test(error.message) && /does not exist|schema cache/.test(error.message)
        ? MISSING_SCHEMA
        : error.message,
    );
  return data as T;
}
const call = <T>(db: Db, fn: string, args: Record<string, unknown>) => read<T>(db.rpc(fn, args));

export const loadSettings = (db: Db, propertyId: string) =>
  read<SettingsRow | null>(
    db.from("use_schedule_settings").select("*").eq("property_id", propertyId).maybeSingle(),
  );
export const loadYears = async (db: Db, propertyId: string) =>
  (await read<YearRow[] | null>(
    db
      .from("use_schedule_years")
      .select("*")
      .eq("property_id", propertyId)
      .order("year_number", { ascending: true }),
  )) ?? [];
export const loadYear = (db: Db, yearId: string) =>
  read<YearRow | null>(db.from("use_schedule_years").select("*").eq("id", yearId).maybeSingle());
export const loadPlaces = async (db: Db, propertyId: string) =>
  (await read<PlaceRow[] | null>(
    db
      .from("use_schedule_places")
      .select("place_number, share_number, owner_key")
      .eq("property_id", propertyId)
      .is("valid_to", null)
      .order("place_number", { ascending: true }),
  )) ?? [];

export const offSeason = (s: SettingsRow | null): OffSeasonDates | null =>
  s?.spring_date && s.fall_date ? { spring: s.spring_date, fall: s.fall_date } : null;

async function audit(
  db: Db,
  actorId: string | null,
  action: string,
  propertyId: string,
  metadata: Record<string, unknown>,
) {
  await db.from("audit_log").insert({
    actor_id: actorId,
    actor_type: actorId ? "admin" : "system",
    action_type: `use_schedule.${action}`,
    entity_type: "use_schedule",
    entity_id: propertyId,
    metadata,
  });
}

async function tellAdmins(
  db: Db,
  propertyId: string,
  subject: string,
  message: string,
  dedupeKey: string,
) {
  for (const admin of await adminRecipients(db))
    await deliver(db, admin, {
      subject,
      message,
      link: `/admin/properties/${propertyId}/calendar`,
      type: "use_schedule_admin",
      propertyId,
      dedupeKey,
    });
}

// ---------------------------------------------------------------------------
// The closing date
// ---------------------------------------------------------------------------

export type HomeRow = {
  id: string;
  address: string | null;
  city: string | null;
  state: string | null;
  listing_status: string | null;
  anticipated_closing_date: string | null;
  deed_recorded_at: string | null;
};

export async function loadHome(db: Db, propertyId: string): Promise<HomeRow> {
  const home = await read<HomeRow | null>(
    db
      .from("properties")
      .select(
        "id, address, city, state, listing_status, anticipated_closing_date, deed_recorded_at",
      )
      .eq("id", propertyId)
      .maybeSingle(),
  );
  if (!home) throw new Error("Property not found");
  return home;
}

export const homeLabel = (home: HomeRow) =>
  [home.address, home.city, home.state].filter(Boolean).join(", ");

/** The recorded closing, else the date from the title company, else the one the admin entered. */
export function closingOf(
  home: HomeRow,
  settings: SettingsRow | null,
): { date: string | null; final: boolean } {
  if (settings?.closing_is_final) return { date: settings.closing_date, final: true };
  const zone = settings?.time_zone ?? suggestTimeZone(home.state).suggested;
  if (home.deed_recorded_at && zone)
    return { date: localDate(new Date(home.deed_recorded_at), zone), final: true };
  return {
    date: home.anticipated_closing_date?.slice(0, 10) ?? settings?.closing_date ?? null,
    final: false,
  };
}

/** The next eight use years, with anything wrong in them. */
export const previewYears = (closing: string, off: OffSeasonDates) =>
  Array.from({ length: PLACES }, (_, i) => buildUseYear(closing, i + 1, off)).map((y) => ({
    number: y.number,
    startDate: y.startDate,
    weeks: y.weeks.length,
    problems: y.problems,
  }));

// ---------------------------------------------------------------------------
// Settings
// ---------------------------------------------------------------------------

export interface SettingsInput {
  springDate?: string;
  fallDate?: string;
  timeZone?: string;
  propertyManagerName?: string | null;
  propertyManagerEmail?: string | null;
  /** For one share and one year. */
  administratorCompensationCents?: number | null;
}

/** Saves what was given and leaves the rest. Returns the next eight years, so a badly chosen date shows at once. */
export async function saveSettings(
  db: Db,
  actorId: string,
  propertyId: string,
  input: SettingsInput,
) {
  const home = await loadHome(db, propertyId);
  const before = await loadSettings(db, propertyId);
  const given: Partial<SettingsRow> = {
    spring_date: input.springDate,
    fall_date: input.fallDate,
    time_zone: input.timeZone,
    property_manager_name: input.propertyManagerName,
    property_manager_email: input.propertyManagerEmail,
    administrator_compensation_cents: input.administratorCompensationCents,
  };
  const changed = Object.fromEntries(
    Object.entries(given).filter(
      ([k, v]) => v !== undefined && v !== (before?.[k as keyof SettingsRow] ?? null),
    ),
  );
  if ((changed.spring_date || changed.fall_date) && before?.dates_locked_at)
    throw new Error(
      "The off-season dates are fixed since the first selection window opened. They stay the same every year.",
    );
  const after = { ...before, ...changed } as SettingsRow;
  const off = offSeason(after);
  if (off) buildUseYear("2027-03-31", 1, off); // stops on a month and day that don't exist
  if (Object.keys(changed).length) {
    await read(
      db.from("use_schedule_settings").upsert(
        {
          property_id: propertyId,
          ...changed,
          updated_by: actorId,
          updated_at: new Date().toISOString(),
        },
        { onConflict: "property_id" },
      ),
    );
    await audit(db, actorId, "settings_saved", propertyId, {
      before: Object.fromEntries(
        Object.keys(changed).map((k) => [k, before?.[k as keyof SettingsRow] ?? null]),
      ),
      after: changed,
    });
  }
  const closing = closingOf(home, after);
  return {
    closingDate: closing.date,
    years: closing.date && off ? previewYears(closing.date, off) : [],
  };
}

// ---------------------------------------------------------------------------
// The eight places
// ---------------------------------------------------------------------------

interface ShareRow {
  shareNumber: number;
  ownerKey: string;
  since: string | null;
}

export const holdsShare = async (db: Db, propertyId: string, keys: string[]) =>
  (await shareHolders(db, propertyId)).some((s) => keys.includes(s.ownerKey));

async function shareHolders(db: Db, propertyId: string): Promise<ShareRow[]> {
  type Cap = {
    share_number: number;
    holder_type: string;
    buyer_account_id: string | null;
    seller_id: string | null;
    acquisition_date: string | null;
  };
  const cap =
    (await read<Cap[] | null>(
      db
        .from("cap_table_entries")
        .select("share_number, holder_type, buyer_account_id, seller_id, acquisition_date")
        .eq("property_id", propertyId),
    )) ?? [];
  return cap
    .map((c) => ({
      shareNumber: c.share_number,
      ownerKey:
        c.holder_type === "retained_seller" ? `seller:${c.seller_id}` : String(c.buyer_account_id),
      since: c.acquisition_date,
    }))
    .sort((a, b) => a.shareNumber - b.shareNumber);
}

/**
 * The year 1 order: everyone by their Priority Rank in this home, a seller who keeps shares too (C.6). The two shares of one Owner follow each other (C.10(d)).
 * This is the only place that decides it.
 */
export async function yearOneOrder(
  db: Db,
  propertyId: string,
): Promise<Array<{ shareNumber: number; ownerKey: string; rankedAt: string | null }>> {
  const shares = await shareHolders(db, propertyId);
  const rows =
    (await read<RankRow[] | null>(
      db
        .from("property_priority_ranks")
        .select("seq, buyer_account_id, seller_id, ranked_at, status, created_at")
        .eq("property_id", propertyId)
        .eq("status", "active"),
    )) ?? [];
  const ranks = new Map(
    rows.map((r) => [r.seller_id ? `seller:${r.seller_id}` : String(r.buyer_account_id), r]),
  );
  const time = (s: string | null) => (s ? Date.parse(s) : Infinity);
  return shares
    .sort((a, b) => {
      if (a.ownerKey === b.ownerKey) return a.shareNumber - b.shareNumber;
      const [ra, rb] = [ranks.get(a.ownerKey), ranks.get(b.ownerKey)];
      if (ra && rb) return compareRanks(ra, rb);
      if (ra || rb) return ra ? -1 : 1;
      return time(a.since) - time(b.since) || a.ownerKey.localeCompare(b.ownerKey); // no rank on record: after everyone who has one
    })
    .map((s) => ({
      shareNumber: s.shareNumber,
      ownerKey: s.ownerKey,
      rankedAt: ranks.get(s.ownerKey)?.ranked_at ?? null,
    }));
}

/** Who has which place once the order is fixed: an Owner keeps their places, and a place whose Owner has left goes to the Owner of the share that is over. */
export function placesAfterChange(
  current: PlaceRow[],
  shares: Array<{ shareNumber: number; ownerKey: string }>,
): PlaceRow[] {
  const left = [...shares].sort((a, b) => a.shareNumber - b.shareNumber);
  const take = (match: (s: { shareNumber: number; ownerKey: string }) => boolean) => {
    const i = left.findIndex(match);
    return i < 0 ? undefined : left.splice(i, 1)[0];
  };
  const found = new Map<number, { shareNumber: number; ownerKey: string }>();
  // The same share first, then another share of the same Owner, then what is left.
  const passes = [
    (p: PlaceRow) => take((s) => s.ownerKey === p.owner_key && s.shareNumber === p.share_number),
    (p: PlaceRow) => take((s) => s.ownerKey === p.owner_key),
    (p: PlaceRow) => take((s) => s.shareNumber === p.share_number) ?? take(() => true),
  ];
  for (const pass of passes)
    for (const p of current) {
      const share = found.has(p.place_number) ? undefined : pass(p);
      if (share) found.set(p.place_number, share);
    }
  return current.flatMap((p) => {
    const s = found.get(p.place_number);
    return s
      ? [{ place_number: p.place_number, share_number: s.shareNumber, owner_key: s.ownerKey }]
      : [];
  });
}

/** Brings the places in line with the ranks (before the first window) or with who holds the shares (after it). Returns why it can't, or null. */
export async function syncPlaces(
  db: Db,
  propertyId: string,
  actorId: string | null,
  reason: string,
): Promise<string | null> {
  const shares = await shareHolders(db, propertyId);
  if (shares.length !== PLACES)
    return `All eight shares need an Owner first (${shares.length} of 8 now).`;
  const [settings, current] = [
    await loadSettings(db, propertyId),
    await loadPlaces(db, propertyId),
  ];
  const wanted =
    settings?.dates_locked_at && current.length === PLACES
      ? placesAfterChange(current, shares)
      : (await yearOneOrder(db, propertyId)).map((o, i) => ({
          place_number: i + 1,
          share_number: o.shareNumber,
          owner_key: o.ownerKey,
        }));
  const same = wanted.every((w) =>
    current.some(
      (c) =>
        c.place_number === w.place_number &&
        c.share_number === w.share_number &&
        c.owner_key === w.owner_key,
    ),
  );
  if (!same)
    await call(db, "set_use_schedule_places", {
      _property: propertyId,
      _places: wanted,
      _reason: reason,
      _actor: actorId,
    });
  return null;
}

// ---------------------------------------------------------------------------
// The selection window
// ---------------------------------------------------------------------------

/** Everything that stops the window of a use year, in the words the admin sees. Empty when it can open. */
export async function windowProblems(
  db: Db,
  propertyId: string,
  number: number,
): Promise<string[]> {
  const [home, settings] = [await loadHome(db, propertyId), await loadSettings(db, propertyId)];
  const out: string[] = [];
  if (!settings?.spring_date) out.push("The spring off-season date is missing.");
  if (!settings?.fall_date) out.push("The fall off-season date is missing.");
  if (!settings?.time_zone) out.push("The time zone is missing.");
  const shares = await shareHolders(db, propertyId);
  if (shares.length !== PLACES)
    out.push(`All eight shares need an Owner first (${shares.length} of 8 now).`);
  const closing = closingOf(home, settings);
  if (!closing.date) out.push("The planned closing date is missing.");
  const off = offSeason(settings);
  if (closing.date && off) out.push(...buildUseYear(closing.date, number, off).problems);
  if (number === 1) {
    if (!(await sellerAcceptanceAuthorized(db, propertyId)))
      out.push("The purchase offer has not been accepted yet.");
    if (closing.final || home.listing_status === "active")
      out.push("The home has closed. The first holidays are chosen before closing.");
  } else {
    const before = (await loadYears(db, propertyId)).find((y) => y.year_number === number - 1);
    if (before?.status !== "published")
      out.push(`The schedule of use year ${number - 1} has to be published first.`);
  }
  return out;
}

const saveClosing = (
  db: Db,
  propertyId: string,
  closing: { date: string; final: boolean },
  yearOneStart: string,
) =>
  read(
    db
      .from("use_schedule_settings")
      .update({
        closing_date: closing.date,
        closing_is_final: closing.final,
        year_one_start: yearOneStart,
        updated_at: new Date().toISOString(),
      })
      .eq("property_id", propertyId),
  );

/** The admin sets the first window. A time that has come opens it at once; a later one waits for the scheduled run. */
export async function setYearOneWindow(
  db: Db,
  actorId: string,
  propertyId: string,
  input: { opensAt: string; closesAt: string; plannedClosingDate?: string | null },
  now = new Date(),
) {
  const home = await loadHome(db, propertyId);
  let settings = await loadSettings(db, propertyId);
  if (
    input.plannedClosingDate &&
    settings &&
    !closingOf(home, settings).final &&
    !home.anticipated_closing_date
  ) {
    settings = { ...settings, closing_date: input.plannedClosingDate };
    await saveClosing(
      db,
      propertyId,
      { date: input.plannedClosingDate, final: false },
      buildUseYear(
        input.plannedClosingDate,
        1,
        offSeason(settings) ?? { spring: "04-15", fall: "10-15" },
      ).startDate,
    );
  }
  const problems = await windowProblems(db, propertyId, 1);
  if (problems.length) throw new Error(problems.join(" "));
  const closing = closingOf(home, settings);
  // C.9: the schedule is published before closing, so at least one full day has to be left for it.
  if (
    Date.parse(input.closesAt) >
    localMoment(closing.date!, "00:00", settings!.time_zone!).getTime() - DAY_MS
  )
    throw new Error(
      `The window has to close at least one full day before the planned closing on ${closing.date}, so the schedule can be reviewed and published first.`,
    );
  const year = buildUseYear(closing.date!, 1, offSeason(settings)!);
  await saveClosing(db, propertyId, { date: closing.date!, final: false }, year.startDate);
  const yearId = await call<string>(db, "set_use_schedule_window", {
    _property: propertyId,
    _number: 1,
    _start: year.startDate,
    _end: year.endDate,
    _opens: input.opensAt,
    _closes: input.closesAt,
    _actor: actorId,
  });
  const opened =
    Date.parse(input.opensAt) <= now.getTime() ? await openWindow(db, yearId, actorId) : false;
  return { yearId, opened };
}

/** Opens a window whose time has come: the places are brought up to date, every condition is checked again, and the order of the year is saved. False when it was open already. */
export async function openWindow(db: Db, yearId: string, actorId: string | null): Promise<boolean> {
  const year = await loadYear(db, yearId);
  if (!year) throw new Error("That use year does not exist.");
  if (year.status !== "preparing") return false;
  const problems = await windowProblems(db, year.property_id, year.year_number);
  const placeProblem = problems.length
    ? null
    : await syncPlaces(db, year.property_id, actorId, "The selection window opens.");
  if (placeProblem) problems.push(placeProblem);
  if (problems.length) throw new Error(problems.join(" "));
  return (
    (await call<string>(db, "open_use_schedule_window", { _year: yearId, _actor: actorId })) ===
    "opened"
  );
}

/** C.9: within three days after the window closes and, for year 1, before closing. */
export function publishDeadline(year: YearRow, settings: SettingsRow): string {
  const days = Date.parse(year.window_closes_at!) + 3 * DAY_MS;
  const closing =
    year.year_number === 1 && settings.closing_date && settings.time_zone
      ? localMoment(settings.closing_date, "00:00", settings.time_zone).getTime()
      : Infinity;
  return new Date(Math.min(days, closing)).toISOString();
}

/** The automatic window of year 2 and later: 21 full days at the home, 32 days before the year begins. */
export function automaticWindow(
  year: UseYear,
  timeZone: string,
): { opensAt: string; closesAt: string } | null {
  if (!year.selectionWindow) return null;
  const dayAfter = new Date(Date.parse(`${year.selectionWindow.lastDay}T00:00:00Z`) + DAY_MS)
    .toISOString()
    .slice(0, 10);
  return {
    opensAt: localMoment(year.selectionWindow.firstDay, "00:00", timeZone).toISOString(),
    closesAt: localMoment(dayAfter, "00:00", timeZone).toISOString(),
  };
}

// ---------------------------------------------------------------------------
// The holiday lists
// ---------------------------------------------------------------------------

/** The owner keys a person acts for: their Buyer Account (either login of it), and themselves as a seller. */
export async function ownerKeys(db: Db, userId: string): Promise<string[]> {
  const { buyerAccountByLogin } = await import("@/lib/property-members.server");
  const account = await buyerAccountByLogin<{ id: string }>(db, userId, "id");
  return [...(account ? [account.id] : []), `seller:${userId}`];
}

export interface MyPlace {
  placeNumber: number;
  /** 1 for who chooses first this year. */
  position: number;
  ranking: HolidayKey[];
  savedAt: string | null;
  savedBy: string | null;
}

export interface MySelection {
  yearId: string;
  yearNumber: number;
  startDate: string;
  status: YearRow["status"];
  /** The list can be changed now. */
  open: boolean;
  opensAt: string | null;
  closesAt: string | null;
  timeZone: string;
  holidays: Array<{
    key: HolidayKey;
    name: string;
    label: string;
    startDate: string;
    endDate: string;
  }>;
  places: MyPlace[];
  /** Everyone's position. Other Owners are named only once ownership is active. Never says who has sent a list. */
  order: Array<{ position: number; name: string; mine: number | null }>;
  /** The server's clock, so the time left is right on a device whose clock is wrong. */
  now: string;
  note: string;
}

export interface MyUseSchedule {
  /** The person holds a share of this home. */
  allowed: boolean;
  /** When the first window is due, before any window has opened. */
  opensAt: string | null;
  timeZone: string | null;
  selection: MySelection | null;
}

/** What the Use Schedule page shows one person. Anyone without a share of the home gets nothing. */
export async function myUseSchedule(
  db: Db,
  userId: string,
  propertyId: string,
  now = new Date(),
): Promise<MyUseSchedule> {
  const keys = await ownerKeys(db, userId);
  if (!(await holdsShare(db, propertyId, keys)))
    return { allowed: false, opensAt: null, timeZone: null, selection: null };
  const selection = await mySelection(db, userId, propertyId, now);
  if (selection) return { allowed: true, opensAt: null, timeZone: selection.timeZone, selection };
  const next = (await loadYears(db, propertyId)).at(-1);
  const waiting =
    next?.status === "preparing" && Date.parse(next.window_closes_at ?? "") > now.getTime();
  return {
    allowed: true,
    opensAt: waiting ? next.window_opens_at : null,
    timeZone: (await loadSettings(db, propertyId))?.time_zone ?? null,
    selection: null,
  };
}

/** The person's own places and lists in the newest year whose window has opened. Null for anyone without a place. Nothing about other Owners' lists. */
export async function mySelection(
  db: Db,
  userId: string,
  propertyId: string,
  now = new Date(),
): Promise<MySelection | null> {
  const keys = await ownerKeys(db, userId);
  const all = await loadPlaces(db, propertyId);
  const mine = all.filter((p) => keys.includes(p.owner_key));
  if (!mine.length) return null;
  const year = (await loadYears(db, propertyId)).filter((y) => y.status !== "preparing").at(-1);
  const settings = await loadSettings(db, propertyId);
  const off = offSeason(settings);
  if (!year || !off || !settings?.closing_date || !settings.time_zone) return null;
  type Pref = {
    place_number: number;
    ranking: HolidayKey[];
    submitted_by: string;
    updated_at: string;
  };
  const lists =
    (await read<Pref[] | null>(
      db
        .from("use_schedule_preferences")
        .select("place_number, ranking, submitted_by, updated_at")
        .eq("year_id", year.id)
        .in(
          "place_number",
          mine.map((p) => p.place_number),
        ),
    )) ?? [];
  const people = [...new Set(lists.map((l) => l.submitted_by))];
  const members = people.length
    ? ((await read<Array<{ auth_user_id: string; full_name: string | null }> | null>(
        db.from("account_members").select("auth_user_id, full_name").in("auth_user_id", people),
      )) ?? [])
    : [];
  const nameOf = (id: string) =>
    id === userId
      ? "You"
      : members.find((m) => m.auth_user_id === id)?.full_name || "The other person on your account";
  const at = now.getTime();
  const { loadOwnerProperty } = await import("@/lib/owner.functions");
  const access = await loadOwnerProperty(db as never, userId, propertyId);
  const names = new Map<string, string>();
  if (access.access === "active") {
    const { rankedHolders } = await import("@/lib/ranked-holders.server");
    for (const h of await rankedHolders(db as never, propertyId)) names.set(h.holderKey, h.name);
  }
  return {
    yearId: year.id,
    yearNumber: year.year_number,
    startDate: year.start_date,
    status: year.status,
    open:
      year.status === "window_open" &&
      at >= Date.parse(year.window_opens_at!) &&
      at < Date.parse(year.window_closes_at!),
    opensAt: year.window_opens_at,
    closesAt: year.window_closes_at,
    timeZone: settings.time_zone,
    holidays: buildUseYear(settings.closing_date, year.year_number, off)
      .weeks.filter((w) => w.holiday)
      .map((w) => ({
        key: w.holiday!,
        name: HOLIDAY_NAMES[w.holiday!],
        label: w.label!,
        startDate: w.startDate,
        endDate: w.endDate,
      })),
    places: mine
      .map((p) => {
        const list = lists.find((l) => l.place_number === p.place_number);
        return {
          placeNumber: p.place_number,
          position: year.selection_order!.indexOf(p.place_number) + 1,
          ranking: list?.ranking ?? [],
          savedAt: list?.updated_at ?? null,
          savedBy: list ? nameOf(list.submitted_by) : null,
        };
      })
      .sort((a, b) => a.placeNumber - b.placeNumber),
    order: year.selection_order!.map((n, i) => {
      const owner = all.find((p) => p.place_number === n)?.owner_key;
      const share = mine.findIndex((p) => p.place_number === n);
      return {
        position: i + 1,
        name: share >= 0 ? "You" : (owner && names.get(owner)) || "Another owner",
        mine: share >= 0 ? share + 1 : null,
      };
    }),
    now: now.toISOString(),
    note: NO_LIST_TEXT,
  };
}

/** The database checks the place, the holidays and the clock. */
export async function saveMyList(
  db: Db,
  userId: string,
  input: { yearId: string; placeNumber: number; ranking: string[] },
) {
  const savedAt = await call<string>(db, "save_holiday_list", {
    _year: input.yearId,
    _place: input.placeNumber,
    _ranking: input.ranking,
    _user: userId,
  });
  return { savedAt, note: input.ranking.length < PLACES ? NO_LIST_TEXT : null };
}

// ---------------------------------------------------------------------------
// The draft
// ---------------------------------------------------------------------------

/** Who has the last week of the use year before, for the rule on two weeks in a row. */
export async function lastOwnerBefore(db: Db, year: YearRow): Promise<string | null> {
  const before = (await loadYears(db, year.property_id)).find(
    (y) => y.year_number === year.year_number - 1,
  );
  if (!before) return null;
  const last = await read<Array<{ owner_key: string | null }> | null>(
    db
      .from("use_schedule_weeks")
      .select("owner_key")
      .eq("year_id", before.id)
      .order("week_number", { ascending: false })
      .limit(1),
  );
  return last?.[0]?.owner_key ?? null;
}

/** Makes the draft of a year from the lists as they are. "stale" means another run was first. */
export async function makeDraft(
  db: Db,
  yearId: string,
  actorId: string | null,
  reason: string | null = null,
): Promise<"draft" | "needs_review" | "stale"> {
  const year = await loadYear(db, yearId);
  if (!year?.selection_order) throw new Error("That window has not opened yet.");
  const settings = await loadSettings(db, year.property_id);
  const dates = buildUseYear(settings!.closing_date!, year.year_number, offSeason(settings)!);
  const placeProblem = await syncPlaces(db, year.property_id, actorId, "The draft is made.");
  if (placeProblem) throw new Error(placeProblem);
  const places = await loadPlaces(db, year.property_id);
  const lists =
    (await read<Array<{ place_number: number; ranking: HolidayKey[] }> | null>(
      db.from("use_schedule_preferences").select("place_number, ranking").eq("year_id", yearId),
    )) ?? [];
  const last = await lastOwnerBefore(db, year);

  const order = year.selection_order.map((n) => {
    const place = places.find((p) => p.place_number === n)!;
    return {
      id: String(n),
      owner: place.owner_key,
      preferences: lists.find((l) => l.place_number === n)?.ranking ?? [],
    };
  });
  const result = allocate(dates, order, last);
  return call(db, "save_use_schedule_draft", {
    _year: yearId,
    _version: year.draft_version,
    _start: dates.startDate,
    _end: dates.endDate,
    _weeks: result.weeks.map((w, i) => ({
      week_number: w.index + 1,
      start_date: w.startDate,
      kind: w.kind,
      holiday: dates.weeks[i]!.holiday,
      label: w.label,
      place_number: w.placeId ? Number(w.placeId) : null,
      owner_key: w.owner,
    })),
    _reasons: result.reasons,
    _log: result.log,
    _reason: reason,
    _actor: actorId,
  });
}

// ---------------------------------------------------------------------------
// When the closing date moves
// ---------------------------------------------------------------------------

export type ClosingResult = "nothing" | "same_start" | "dates_moved" | "new_draft" | "too_late";

/**
 * The planned date changed, or the real closing was recorded. The same start Friday changes nothing. Otherwise year 1 moves: an open window keeps its lists, and
 * a schedule already made is made again from the same lists, as a new draft for the admin.
 */
export async function closingDateChanged(
  db: Db,
  propertyId: string,
  actorId: string | null = null,
): Promise<ClosingResult> {
  const settings = await loadSettings(db, propertyId);
  const off = offSeason(settings);
  if (!settings || !off) return "nothing";
  const home = await loadHome(db, propertyId);
  const closing = closingOf(home, settings);
  if (!closing.date) return "nothing";
  const next = buildUseYear(closing.date, 1, off);
  const years = await loadYears(db, propertyId);
  const year = years.find((y) => y.year_number === 1);
  // The start is compared too, so a run that stopped halfway is finished by the next one.
  if (
    closing.date === settings.closing_date &&
    closing.final === settings.closing_is_final &&
    (!year || year.start_date === next.startDate)
  )
    return "nothing";
  const where = homeLabel(home);
  const key = `use_schedule_closing:${propertyId}:${closing.date}:${closing.final}`;

  if (
    year &&
    year.start_date !== next.startDate &&
    years.some((y) => y.year_number > 1 && y.status !== "preparing")
  ) {
    await tellAdmins(
      db,
      propertyId,
      "Closing date changed",
      `The closing date of ${where} is now ${closing.date}, but a later use year has begun. The Use Schedule was not changed. Check it.`,
      key,
    );
    return "too_late";
  }
  await saveClosing(db, propertyId, { date: closing.date, final: closing.final }, next.startDate);
  if (!year || year.start_date === next.startDate) return "same_start";

  const moved = `The closing date of ${where} is now ${closing.date}, so use year 1 begins on ${next.startDate} instead of ${year.start_date}.`;
  await audit(db, actorId, "closing_date_changed", propertyId, {
    closing_date: closing.date,
    final: closing.final,
    before_start: year.start_date,
    start: next.startDate,
    status: year.status,
  });
  if (year.status === "preparing" || year.status === "window_open") {
    await call(db, "move_use_schedule_year", {
      _year: year.id,
      _start: next.startDate,
      _end: next.endDate,
      _actor: actorId,
    });
    const late =
      settings.time_zone &&
      Date.parse(year.window_closes_at!) >
        localMoment(closing.date, "00:00", settings.time_zone).getTime() - DAY_MS;
    await tellAdmins(
      db,
      propertyId,
      "Use Schedule dates moved",
      `${moved} The holiday lists stay.${late ? " The selection window now closes too late to publish before closing." : ""}${next.problems.length ? ` ${next.problems.join(" ")}` : ""}`,
      key,
    );
    return "dates_moved";
  }
  await makeDraft(db, year.id, actorId, `The closing date changed to ${closing.date}.`);
  await tellAdmins(
    db,
    propertyId,
    "Use Schedule needs publishing again",
    `${moved} A new draft was made from the same holiday lists. Review it and publish it${year.status === "published" ? " again" : ""}.`,
    key,
  );
  return "new_draft";
}

/** For the title and closing steps: they never wait for, or fail because of, the Use Schedule. What goes wrong is logged, and the scheduled run tries again. */
export async function noteClosingDate(db: Db, propertyId: string): Promise<void> {
  try {
    await closingDateChanged(db, propertyId);
  } catch (e) {
    console.error("[use-schedule] the closing date could not be applied:", (e as Error).message);
    await audit(db, null, "closing_date_failed", propertyId, { error: (e as Error).message });
  }
}

// ---------------------------------------------------------------------------
// The admin's view
// ---------------------------------------------------------------------------

/** Settings, order, windows and what is in the way. Who has sent a list, but not what is in it. */
export async function adminUseSchedule(db: Db, propertyId: string, now = new Date()) {
  const home = await loadHome(db, propertyId);
  const settings = await loadSettings(db, propertyId);
  const years = await loadYears(db, propertyId);
  const closing = closingOf(home, settings);
  const off = offSeason(settings);
  const places = await loadPlaces(db, propertyId);
  const order = await yearOneOrder(db, propertyId);
  const rankedAt = new Map(order.map((o) => [o.ownerKey, o.rankedAt]));
  const current = years.at(-1);
  const next =
    current?.status === "published" ? current.year_number + 1 : (current?.year_number ?? 1);
  const sent = current
    ? (
        (await read<Array<{ place_number: number }> | null>(
          db.from("use_schedule_preferences").select("place_number").eq("year_id", current.id),
        )) ?? []
      ).map((p) => p.place_number)
    : [];
  // Before the first window the places follow the ranks of today.
  const shown =
    places.length === PLACES && settings?.dates_locked_at
      ? places
      : order.map((o, i) => ({
          place_number: i + 1,
          share_number: o.shareNumber,
          owner_key: o.ownerKey,
        }));
  return {
    settings,
    timeZone: suggestTimeZone(home.state),
    closing,
    preview: closing.date && off ? previewYears(closing.date, off) : [],
    places: shown.map((p) => ({
      ...p,
      rankedAt: rankedAt.get(p.owner_key) ?? null,
      submitted: sent.includes(p.place_number),
    })),
    orderNow: orderForYear(
      shown.map((p) => p.place_number),
      next,
    ),
    orderNext: orderForYear(
      shown.map((p) => p.place_number),
      next + 1,
    ),
    years: years.map((y) => {
      const waiting = y.status === "draft" || y.status === "needs_review";
      const deadline = waiting && settings ? publishDeadline(y, settings) : null;
      return {
        ...y,
        publishBy: deadline,
        overdue: deadline !== null && now.getTime() >= Date.parse(deadline),
      };
    }),
    next: {
      number: next,
      problems:
        !current || current.status === "published" || current.status === "preparing"
          ? await windowProblems(db, propertyId, next)
          : [],
    },
  };
}
