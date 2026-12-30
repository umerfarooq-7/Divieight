/**
 * Messages to the Local Property Manager (Operating Agreement 9.b, Exhibit C.9). There is no login: they go to the address the Administrator entered.
 * Every message is a row of use_schedule_notices, sent or failed. A failed one is tried again by the scheduled run, and the Administrator can send the schedule again.
 */
import { sendMail } from "@/lib/mailer.server";
import { localMoment } from "@/lib/use-schedule/time-zones";
import {
  changedWeeksMessage,
  housekeepingMessage,
  scheduleMessage,
  type ManagerWeek,
} from "@/lib/use-schedule/manager-messages";
import {
  homeLabel,
  loadHome,
  loadSettings,
  loadYear,
  read,
  type UseScheduleDb,
  type YearRow,
} from "@/lib/use-schedule.server";
import { sendOnce } from "@/lib/use-schedule-notices.server";

type Db = UseScheduleDb;
const DAY_MS = 86_400_000;

async function managerOf(db: Db, propertyId: string) {
  const settings = await loadSettings(db, propertyId);
  if (!settings?.property_manager_email || !settings.time_zone) return null;
  return {
    email: settings.property_manager_email,
    home: { label: homeLabel(await loadHome(db, propertyId)), timeZone: settings.time_zone },
  };
}

const weeksOf = async (
  db: Db,
  column: "year_id" | "property_id",
  id: string,
  years?: string[],
): Promise<ManagerWeek[]> => {
  let query = db.from("use_schedule_weeks").select("start_date, end_date, kind").eq(column, id);
  if (years) query = query.in("year_id", years);
  const rows =
    (await read<Array<{ start_date: string; end_date: string; kind: ManagerWeek["kind"] }> | null>(
      query.order("start_date", { ascending: true }),
    )) ?? [];
  return rows.map((w) => ({ startDate: w.start_date, endDate: w.end_date, kind: w.kind }));
};

/** The schedule as it was before the closing date moved, when the manager has already been sent one for this year. */
async function sentBefore(db: Db, year: YearRow): Promise<ManagerWeek[] | null> {
  const sent =
    (await read<unknown[] | null>(
      db
        .from("use_schedule_notices")
        .select("id")
        .eq("year_id", year.id)
        .eq("kind", "manager_schedule")
        .eq("status", "sent")
        .limit(1),
    )) ?? [];
  if (!sent.length) return null;
  const rebuilt =
    (await read<Array<{ before: Array<{ start_date: string; kind: ManagerWeek["kind"] }> }> | null>(
      db
        .from("use_schedule_changes")
        .select("before")
        .eq("year_id", year.id)
        .eq("kind", "rebuild")
        .order("created_at", { ascending: false })
        .limit(1),
    )) ?? [];
  return (
    rebuilt[0]?.before.map((w) => ({
      startDate: w.start_date,
      endDate: new Date(Date.parse(`${w.start_date}T00:00:00Z`) + 7 * DAY_MS)
        .toISOString()
        .slice(0, 10),
      kind: w.kind,
    })) ?? null
  );
}

/** Sends the schedule of a published year. `again` is a new message even when one was sent. Returns "none" when no manager is entered. */
export async function sendManagerSchedule(
  db: Db,
  yearId: string,
  now = new Date(),
  again = false,
): Promise<"sent" | "failed" | "none" | "already"> {
  const year = await loadYear(db, yearId);
  if (year?.status !== "published") throw new Error("Only a published schedule can be sent.");
  const manager = await managerOf(db, year.property_id);
  if (!manager) return "none";
  const before = again ? null : await sentBefore(db, year);
  const key = `use_schedule:manager_schedule:${year.id}:${year.draft_version}:${manager.email.toLowerCase()}${again ? `:${now.toISOString()}` : ""}`;
  const message = scheduleMessage(manager.home, await weeksOf(db, "year_id", year.id), before);
  const sent = await sendOnce(
    db,
    {
      propertyId: year.property_id,
      yearId: year.id,
      kind: "manager_schedule",
      recipient: `manager:${manager.email}`,
      key,
    },
    now,
    () => sendMail({ to: manager.email, ...message }),
  );
  if (sent) return "sent";
  const row = await read<{ status: string } | null>(
    db.from("use_schedule_notices").select("status").eq("dedupe_key", key).maybeSingle(),
  );
  return row?.status === "sent" ? "already" : "failed";
}

/** Tells the manager, once, that weeks changed hands. */
export async function sendManagerChange(
  db: Db,
  propertyId: string,
  changeId: string,
  starts: string[],
  now: Date,
): Promise<number> {
  const manager = await managerOf(db, propertyId);
  if (!manager) return 0;
  return sendOnce(
    db,
    {
      propertyId,
      yearId: null,
      kind: "manager_change",
      recipient: `manager:${manager.email}`,
      key: `use_schedule:manager_change:${changeId}:${manager.email.toLowerCase()}`,
    },
    now,
    () => sendMail({ to: manager.email, ...changedWeeksMessage(manager.home, starts) }),
  );
}

/** The part of the scheduled run: retries a schedule that did not go out, and sends the housekeeping alert when a scheduled use has just ended. */
export async function managerRun(
  db: Db,
  propertyId: string,
  years: YearRow[],
  now: Date,
): Promise<number> {
  const manager = await managerOf(db, propertyId);
  const published = years.filter((y) => y.status === "published");
  if (!manager || !published.length) return 0;
  let sent = 0;
  // A manager who is entered later is not written to by itself: the Administrator sends the schedule from the page.
  for (const y of published) {
    const tried =
      (await read<unknown[] | null>(
        db
          .from("use_schedule_notices")
          .select("id")
          .eq(
            "dedupe_key",
            `use_schedule:manager_schedule:${y.id}:${y.draft_version}:${manager.email.toLowerCase()}`,
          )
          .in("status", ["failed", "pending"]),
      )) ?? [];
    if (tried.length && (await sendManagerSchedule(db, y.id, now)) === "sent") sent++;
  }
  const weeks = await weeksOf(
    db,
    "property_id",
    propertyId,
    published.map((y) => y.id),
  );
  for (const [i, week] of weeks.entries()) {
    const since =
      now.getTime() - localMoment(week.endDate, "10:00", manager.home.timeZone).getTime();
    // An alert that is a day late is of no use any more.
    if (week.kind === "set_aside" || since < 0 || since > DAY_MS) continue;
    const next = weeks[i + 1]?.startDate === week.endDate ? weeks[i + 1]! : null;
    sent += await sendOnce(
      db,
      {
        propertyId,
        yearId: null,
        kind: "manager_housekeeping",
        recipient: `manager:${manager.email}`,
        key: `use_schedule:manager_housekeeping:${propertyId}:${week.endDate}`,
      },
      now,
      () => sendMail({ to: manager.email, ...housekeepingMessage(manager.home, week, next) }),
    );
  }
  return sent;
}

/** For the admin page: the messages, and the published years whose schedule never reached the manager. */
export async function managerMessages(db: Db, propertyId: string, years: YearRow[]) {
  type Row = {
    id: string;
    year_id: string | null;
    kind: string;
    recipient: string;
    status: string;
    detail: string | null;
    sent_at: string | null;
    created_at: string;
  };
  const rows =
    (await read<Row[] | null>(
      db
        .from("use_schedule_notices")
        .select("id, year_id, kind, recipient, status, detail, sent_at, created_at")
        .eq("property_id", propertyId)
        .in("kind", ["manager_schedule", "manager_housekeeping", "manager_change"])
        .order("created_at", { ascending: false })
        .limit(60),
    )) ?? [];
  // A schedule that was published again after a new closing date has to go out again.
  const sent =
    (await read<Array<{ dedupe_key: string }> | null>(
      db
        .from("use_schedule_notices")
        .select("dedupe_key")
        .eq("property_id", propertyId)
        .eq("kind", "manager_schedule")
        .eq("status", "sent"),
    )) ?? [];
  const told = (y: YearRow) =>
    sent.some((r) =>
      r.dedupe_key.startsWith(`use_schedule:manager_schedule:${y.id}:${y.draft_version}:`),
    );
  return {
    list: rows.map((r) => ({
      id: r.id,
      what:
        r.kind === "manager_schedule"
          ? "Schedule"
          : r.kind === "manager_change"
            ? "Changed weeks"
            : "Housekeeping alert",
      to: r.recipient.replace("manager:", ""),
      status: r.status,
      detail: r.detail,
      at: r.sent_at ?? r.created_at,
    })),
    notNotified: years
      .filter((y) => y.status === "published" && !told(y))
      .map((y) => y.year_number),
  };
}
