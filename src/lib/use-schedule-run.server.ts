/**
 * The scheduled run of the Use Schedule (Exhibit C, C.7 and C.9): opens windows, reminds, closes, makes the draft, and keeps the Administrator informed.
 * It never publishes. Everything can run twice, or at the same moment: the database opens and drafts a year once, and each notice is claimed before it is sent.
 */
import {
  adminRecipients,
  deliver,
  type AuthorizationRecipient,
} from "@/lib/authorization.notify.server";
import { buildUseYear } from "@/lib/use-schedule/dates";
import { localDate, localMoment, momentText } from "@/lib/use-schedule/time-zones";
import {
  automaticWindow,
  closingDateChanged,
  homeLabel,
  loadHome,
  loadPlaces,
  loadSettings,
  loadYear,
  loadYears,
  makeDraft,
  openWindow,
  publishDeadline,
  read,
  windowProblems,
  type HomeRow,
  type SettingsRow,
  type UseScheduleDb,
  type YearRow,
} from "@/lib/use-schedule.server";

type Db = UseScheduleDb;
const DAY_MS = 86_400_000;
const HOUR_MS = 3_600_000;
export const REMINDER_DAYS = 3;
/** A window that opens later than this after its time gets its 21 days from when it really opened. */
const LATE_MS = HOUR_MS;
/** Another run is sending it: after this long it is taken to have stopped halfway. */
const CLAIM_MS = 10 * 60_000;
const ATTEMPTS = 3;

interface Home {
  id: string;
  label: string;
  row: HomeRow;
  settings: SettingsRow;
  zone: string;
}

export interface SweepResult {
  opened: number;
  drafted: number;
  notices: number;
  failed: string[];
}

// ---------------------------------------------------------------------------
// Notices
// ---------------------------------------------------------------------------

/** Sends one notice once. The row is claimed first, so two runs at the same moment send one; a notice that failed is tried again, three times in all. */
async function sendOnce(
  db: Db,
  notice: {
    propertyId: string;
    yearId: string | null;
    kind: string;
    recipient: string;
    key: string;
  },
  now: Date,
  send: () => Promise<boolean>,
): Promise<number> {
  const at = now.toISOString();
  const { error } = await db.from("use_schedule_notices").insert({
    property_id: notice.propertyId,
    year_id: notice.yearId,
    kind: notice.kind,
    recipient: notice.recipient,
    dedupe_key: notice.key,
    attempts: 1,
    created_at: at,
  });
  if (error) {
    const existing = await read<{
      id: string;
      status: string;
      attempts: number;
      created_at: string;
    } | null>(
      db
        .from("use_schedule_notices")
        .select("id, status, attempts, created_at")
        .eq("dedupe_key", notice.key)
        .maybeSingle(),
    );
    if (!existing) throw new Error((error as { message: string }).message);
    const stopped =
      existing.status === "pending" && now.getTime() - Date.parse(existing.created_at) > CLAIM_MS;
    if (existing.attempts >= ATTEMPTS || !(existing.status === "failed" || stopped)) return 0;
    const claimed = await read<unknown[] | null>(
      db
        .from("use_schedule_notices")
        .update({ status: "pending", attempts: existing.attempts + 1, created_at: at })
        .eq("id", existing.id)
        .eq("attempts", existing.attempts)
        .select("id"),
    );
    if (!claimed?.length) return 0;
  }
  let sent = false;
  let detail: string | null = null;
  try {
    sent = await send();
    if (!sent) detail = "Neither the portal nor the email accepted it.";
  } catch (e) {
    detail = (e as Error).message.slice(0, 300);
  }
  await read(
    db
      .from("use_schedule_notices")
      .update({ status: sent ? "sent" : "failed", detail, sent_at: sent ? at : null })
      .eq("dedupe_key", notice.key),
  );
  return sent ? 1 : 0;
}

const accepted = (r: { portal: boolean; emailed: boolean; duplicate?: boolean }) =>
  r.portal || r.emailed || Boolean(r.duplicate);

/** The login of an owner key; deliver() passes the notice on to the other person of a Buyer Account. */
async function ownerRecipient(db: Db, ownerKey: string): Promise<AuthorizationRecipient | null> {
  if (ownerKey.startsWith("seller:"))
    return { authUserId: ownerKey.slice("seller:".length), email: null };
  const account = await read<{ auth_user_id: string; email: string | null } | null>(
    db.from("buyer_accounts").select("auth_user_id, email").eq("id", ownerKey).maybeSingle(),
  );
  return account ? { authUserId: account.auth_user_id, email: account.email } : null;
}

/** Buyers are not Owners until closing, so before it their link goes to the page of their group. */
const ownerLink = (home: Home, ownerKey: string) =>
  home.row.listing_status === "active" || ownerKey.startsWith("seller:")
    ? `/owner/properties/${home.id}/calendar`
    : `/buyer/pods/${home.id}#use-schedule`;

async function tellOwners(
  db: Db,
  home: Home,
  year: YearRow,
  kind: string,
  ownerKeys: string[],
  subject: string,
  message: string,
  now: Date,
): Promise<number> {
  let sent = 0;
  for (const owner of new Set(ownerKeys)) {
    const key = `use_schedule:${kind}:${year.id}:${owner}`;
    sent += await sendOnce(
      db,
      { propertyId: home.id, yearId: year.id, kind, recipient: owner, key },
      now,
      async () => {
        const to = await ownerRecipient(db, owner);
        if (!to) throw new Error("No login was found for this Owner.");
        return accepted(
          await deliver(db, to, {
            subject,
            message,
            link: ownerLink(home, owner),
            type: "use_schedule",
            propertyId: home.id,
            dedupeKey: key,
          }),
        );
      },
    );
  }
  return sent;
}

async function tellAdmins(
  db: Db,
  homeId: string,
  yearId: string | null,
  kind: string,
  key: string,
  subject: string,
  message: string,
  now: Date,
): Promise<number> {
  let sent = 0;
  for (const admin of await adminRecipients(db)) {
    const own = `use_schedule:${kind}:${key}:${admin.authUserId}`;
    sent += await sendOnce(
      db,
      { propertyId: homeId, yearId, kind, recipient: `admin:${admin.authUserId}`, key: own },
      now,
      async () =>
        accepted(
          await deliver(db, admin, {
            subject,
            message,
            link: `/admin/properties/${homeId}/calendar`,
            type: "use_schedule_admin",
            propertyId: homeId,
            dedupeKey: own,
          }),
        ),
    );
  }
  return sent;
}

// ---------------------------------------------------------------------------
// The steps
// ---------------------------------------------------------------------------

/** Opens what is due. A year that cannot open is reported to the admins once a day, with the reason. */
async function openDue(
  db: Db,
  home: Home,
  years: YearRow[],
  now: Date,
  out: SweepResult,
): Promise<void> {
  const last = years.at(-1);
  if (!last) return; // the first window is set by the Administrator
  const blocked = async (number: number, reason: string) => {
    out.notices += await tellAdmins(
      db,
      home.id,
      null,
      "blocked",
      `${home.id}:${number}:${localDate(now, home.zone)}`,
      "A selection window can't open",
      `The holiday selection for use year ${number} of ${home.label} can't open. ${reason}`,
      now,
    );
  };

  if (last.year_number === 1 && last.status === "preparing") {
    if (!last.window_opens_at || now.getTime() < Date.parse(last.window_opens_at)) return;
    const problems =
      now.getTime() >= Date.parse(last.window_closes_at!)
        ? ["The closing time has passed. Set a new window."]
        : await windowProblems(db, home.id, 1);
    if (problems.length) return blocked(1, problems.join(" "));
    if (await openWindow(db, last.id, null)) out.opened++;
    return;
  }

  // Year 2 and later: the year after the newest one, or the newest one when it was prepared but did not open.
  const number = last.status === "preparing" ? last.year_number : last.year_number + 1;
  const year = buildUseYear(home.settings.closing_date!, number, {
    spring: home.settings.spring_date!,
    fall: home.settings.fall_date!,
  });
  const planned = automaticWindow(year, home.zone)!;
  if (now.getTime() < Date.parse(planned.opensAt)) return;
  const problems = await windowProblems(db, home.id, number);
  if (problems.length) return blocked(number, problems.join(" "));
  let window = planned;
  if (now.getTime() - Date.parse(planned.opensAt) > LATE_MS) {
    // 21 full days from now, to the end of that day at the home.
    const lastDay = localDate(new Date(now.getTime() + 21 * DAY_MS), home.zone);
    window = {
      opensAt: now.toISOString(),
      closesAt: localMoment(
        new Date(Date.parse(`${lastDay}T00:00:00Z`) + DAY_MS).toISOString().slice(0, 10),
        "00:00",
        home.zone,
      ).toISOString(),
    };
    if (Date.parse(window.closesAt) >= localMoment(year.startDate, "16:00", home.zone).getTime())
      return blocked(
        number,
        `The scheduled run was late, and 21 full days no longer fit before the use year begins on ${year.startDate}. Set the window by hand.`,
      );
  }
  const yearId = await read<string>(
    db.rpc("set_use_schedule_window", {
      _property: home.id,
      _number: number,
      _start: year.startDate,
      _end: year.endDate,
      _opens: window.opensAt,
      _closes: window.closesAt,
      _actor: null,
    }),
  );
  if (await openWindow(db, yearId, null)) out.opened++;
}

async function duringWindow(
  db: Db,
  home: Home,
  year: YearRow,
  now: Date,
  out: SweepResult,
): Promise<void> {
  const places = await loadPlaces(db, home.id);
  const closes = Date.parse(year.window_closes_at!);
  const until = momentText(year.window_closes_at!, home.zone);
  if (now.getTime() < closes) {
    out.notices += await tellOwners(
      db,
      home,
      year,
      "opened",
      places.map((p) => p.owner_key),
      "Rank your holidays",
      `Rank your holidays for ${home.label}. You have until ${until}. You can change your list until then.`,
      now,
    );
    // Three days before; halfway through a window that is shorter than that.
    const opened = Date.parse(year.window_opened_at ?? year.window_opens_at!);
    const remindAt = Math.max(closes - REMINDER_DAYS * DAY_MS, opened + (closes - opened) / 2);
    if (now.getTime() < remindAt) return;
    const sent =
      (await read<Array<{ place_number: number }> | null>(
        db.from("use_schedule_preferences").select("place_number").eq("year_id", year.id),
      )) ?? [];
    const without = places.filter((p) => !sent.some((s) => s.place_number === p.place_number));
    const inThree = Math.round((closes - now.getTime()) / DAY_MS) === REMINDER_DAYS;
    for (const owner of new Set(without.map((p) => p.owner_key))) {
      const [all, missing] = [
        places.filter((p) => p.owner_key === owner),
        without.filter((p) => p.owner_key === owner),
      ];
      const which =
        all.length > 1 && missing.length < all.length
          ? `Your holiday list for Share ${all.findIndex((p) => p.place_number === missing[0]!.place_number) + 1} of ${home.label}`
          : `Your holiday list for ${home.label}`;
      out.notices += await tellOwners(
        db,
        home,
        year,
        "reminder",
        [owner],
        "Your holiday list is missing",
        `${which} closes ${inThree ? "in 3 days, " : ""}on ${until}. Without a list, you get the earliest holiday still available when your turn comes.`,
        now,
      );
    }
    if (!year.reminder_sent_at)
      await read(
        db
          .from("use_schedule_years")
          .update({ reminder_sent_at: now.toISOString() })
          .eq("id", year.id),
      );
    return;
  }
  if ((await makeDraft(db, year.id, null)) !== "stale") out.drafted++;
}

/** The admins hear that a draft is ready, or what is wrong with it; again a day before the deadline; and when the deadline has passed. */
async function draftNotices(db: Db, home: Home, year: YearRow, now: Date): Promise<number> {
  const deadline = publishDeadline(year, home.settings);
  const by = momentText(deadline, home.zone);
  const what = `the use year ${year.year_number} schedule for ${home.label}`;
  const tell = (kind: string, key: string, subject: string, message: string) =>
    tellAdmins(db, home.id, year.id, kind, key, subject, message, now);
  let sent =
    year.status === "draft"
      ? await tell(
          "draft_ready",
          year.id,
          "Ready for your review",
          `A draft of ${what} is ready for your review. Publish it by ${by}.`,
        )
      : await tell(
          "needs_review",
          year.id,
          "A Use Schedule needs your decision",
          `The draft of ${what} can't be published as it is. ${year.review_reasons.map((r) => r.message).join(" ")} Fix it and publish it by ${by}.`,
        );
  const left = Date.parse(deadline) - now.getTime();
  if (left <= 0)
    sent += await tell(
      "overdue",
      `${year.id}:${deadline}`,
      "A Use Schedule is overdue",
      `${what[0]!.toUpperCase()}${what.slice(1)} should have been published by ${by}. Review and publish it now.`,
    );
  else if (left <= DAY_MS)
    sent += await tell(
      "publish_reminder",
      `${year.id}:${deadline}`,
      "Publish the Use Schedule",
      `${what[0]!.toUpperCase()}${what.slice(1)} is not published yet. It is due by ${by}.`,
    );
  return sent;
}

/** Tells every Owner that a schedule is ready, once for each time it is published. */
export async function tellPublished(
  db: Db,
  propertyId: string,
  year: YearRow,
  now = new Date(),
): Promise<number> {
  const row = await loadHome(db, propertyId);
  const settings = await loadSettings(db, propertyId);
  if (!settings?.time_zone) return 0;
  const home: Home = {
    id: propertyId,
    label: homeLabel(row),
    row,
    settings,
    zone: settings.time_zone,
  };
  const places = await loadPlaces(db, propertyId);
  const name = `${year.start_date.slice(0, 4)}–${year.end_date.slice(0, 4)}`;
  return tellOwners(
    db,
    home,
    year,
    `published:${year.draft_version}`,
    places.map((p) => p.owner_key),
    "Your Use Schedule is ready",
    `The ${name} schedule for ${home.label} is ready.`,
    now,
  );
}

/** An open window was given more time. */
export async function tellLongerWindow(db: Db, yearId: string, now = new Date()): Promise<number> {
  const year = await loadYear(db, yearId);
  const settings = year && (await loadSettings(db, year.property_id));
  if (!year || !settings?.time_zone) return 0;
  const row = await loadHome(db, year.property_id);
  const home: Home = { id: row.id, label: homeLabel(row), row, settings, zone: settings.time_zone };
  const places = await loadPlaces(db, row.id);
  return tellOwners(
    db,
    home,
    year,
    `longer:${year.window_closes_at}`,
    places.map((p) => p.owner_key),
    "More time to rank your holidays",
    `You now have until ${momentText(year.window_closes_at!, home.zone)} to rank your holidays for ${home.label}.`,
    now,
  );
}

async function runHome(db: Db, propertyId: string, now: Date, out: SweepResult): Promise<void> {
  // A closing date that could not be applied when it came in is applied here.
  await closingDateChanged(db, propertyId);
  const settings = await loadSettings(db, propertyId);
  if (
    !settings?.time_zone ||
    !settings.spring_date ||
    !settings.fall_date ||
    !settings.closing_date
  )
    return;
  const row = await loadHome(db, propertyId);
  const home: Home = {
    id: propertyId,
    label: homeLabel(row),
    row,
    settings,
    zone: settings.time_zone,
  };

  await openDue(db, home, await loadYears(db, propertyId), now, out);
  for (const year of await loadYears(db, propertyId))
    if (year.status === "window_open") await duringWindow(db, home, year, now, out);
  for (const year of await loadYears(db, propertyId)) {
    if (year.status === "draft" || year.status === "needs_review")
      out.notices += await draftNotices(db, home, year, now);
    // Publishing tells the Owners at once; this finishes the job when that stopped halfway.
    if (year.status === "published" && now.getTime() - Date.parse(year.published_at!) < 7 * DAY_MS)
      out.notices += await tellPublished(db, propertyId, year, now);
  }
}

/** One home that fails is reported and doesn't stop the others. */
export async function runUseScheduleSweep(db: Db, now = new Date()): Promise<SweepResult> {
  const out: SweepResult = { opened: 0, drafted: 0, notices: 0, failed: [] };
  const homes =
    (await read<Array<{ property_id: string }> | null>(
      db
        .from("use_schedule_settings")
        .select("property_id")
        .order("property_id", { ascending: true }),
    )) ?? [];
  for (const { property_id: id } of homes) {
    try {
      await runHome(db, id, now, out);
    } catch (e) {
      const message = (e as Error).message;
      out.failed.push(id);
      console.error(`[use-schedule] the run failed for home ${id}:`, message);
      try {
        const sent = await tellAdmins(
          db,
          id,
          null,
          "run_failed",
          `${id}:${now.toISOString().slice(0, 10)}`,
          "The Use Schedule run failed",
          `The scheduled run could not finish for ${homeLabel(await loadHome(db, id))}. ${message}`,
          now,
        );
        if (sent)
          await db.from("audit_log").insert({
            actor_id: null,
            actor_type: "system",
            action_type: "use_schedule.run_failed",
            entity_type: "use_schedule",
            entity_id: id,
            metadata: { error: message },
          });
      } catch {
        // the failure itself is in the result
      }
    }
  }
  return out;
}
