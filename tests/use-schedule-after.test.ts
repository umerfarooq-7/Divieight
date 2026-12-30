/** After publishing: what Owners see, what the Local Property Manager is sent, and the credit for a set-aside week. */
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { PublishedScheduleView } from "@/components/PublishedSchedule";
import type { OwnerSchedule } from "@/lib/use-schedule-owner.server";
import { PGLITE_AVAILABLE, type Db } from "./helpers/fresh-db";
import {
  ACCOUNT,
  ADMIN,
  HOME,
  LOGIN,
  SECOND_LOGIN,
  as,
  resetUseScheduleDb,
  serverClient,
  setClock,
  useScheduleDb,
} from "./helpers/use-schedule-pg";
import { adminPage, publishYear, reviewYear, setWindow } from "@/lib/use-schedule-admin.server";
import { sendManagerSchedule } from "@/lib/use-schedule-manager.server";
import { nextUseWeeks } from "@/lib/use-schedule-next.server";
import { ownerSchedule } from "@/lib/use-schedule-owner.server";
import { runUseScheduleSweep } from "@/lib/use-schedule-run.server";
import { saveSettings } from "@/lib/use-schedule.server";
import { calendarFile } from "@/lib/use-schedule/calendar-file";
import { scheduleMessage } from "@/lib/use-schedule/manager-messages";

const mail = vi.hoisted(() => ({
  ok: true,
  sent: [] as Array<{ to: string; subject: string; text?: string }>,
}));
vi.mock("@/lib/mailer.server", async (original) => ({
  ...(await original<object>()),
  sendMail: async (m: { to: string; subject: string; text?: string }) => {
    if (mail.ok) mail.sent.push(m);
    return mail.ok;
  },
}));

const MANAGER = "manager@test.local";
const toManager = () => mail.sent.filter((m) => m.to === MANAGER);

describe("the calendar file", () => {
  const home = { id: "h1", label: "1 Ski Rd, Logan", timeZone: "America/Denver" };
  it("has the right moments on both sides of a clock change", () => {
    // The clocks go back on 7 November 2027, inside this week.
    const file = calendarFile(
      home,
      [{ startDate: "2027-11-05", endDate: "2027-11-12", label: null }],
      new Date("2027-04-01T00:00:00Z"),
    );
    expect(file).toContain("DTSTART:20271105T220000Z\r\n");
    expect(file).toContain("DTEND:20271112T170000Z\r\n");
    expect(file).toContain("LOCATION:1 Ski Rd\\, Logan\r\n");
  });
  it("folds long lines", () => {
    const file = calendarFile(
      { ...home, label: "é".repeat(120) },
      [{ startDate: "2027-07-02", endDate: "2027-07-09", label: "Independence Day" }],
      new Date(),
    );
    for (const l of file.split("\r\n"))
      expect(new TextEncoder().encode(l).length).toBeLessThanOrEqual(75);
  });
});

describe("a changed schedule for the manager", () => {
  it("names the weeks that went and the weeks that came", () => {
    const week = (startDate: string, endDate: string, kind: "open" | "set_aside") => ({
      startDate,
      endDate,
      kind,
    });
    const m = scheduleMessage(
      { label: "1 Ski Rd", timeZone: "America/Denver" },
      [week("2027-04-09", "2027-04-16", "open")],
      [week("2027-04-02", "2027-04-09", "open"), week("2027-04-09", "2027-04-16", "open")],
    );
    expect(m.subject).toBe("Changed schedule for 1 Ski Rd");
    expect(m.text).toMatch(/No longer valid:\n.*Apr 2/);
    expect(m.text).not.toContain("New:");
  });
});

describe("the screens", () => {
  const week = (number: number, startDate: string, endDate: string, more: object) => ({
    number,
    startDate,
    endDate,
    season: "summer",
    holiday: null,
    label: null,
    owner: null,
    mine: false,
    ...more,
  });
  const data = {
    allowed: true,
    home: { id: "h1", label: "1 Ski Rd", timeZone: "America/Denver", offSeason: ["04-15", "10-15"] },
    years: [
      {
        number: 1,
        startDate: "2027-07-02",
        endDate: "2028-06-30",
        weeks: [
          week(1, "2027-07-02", "2027-07-09", {
            kind: "holiday",
            label: "Independence Day",
            owner: "Ann & Bo",
            mine: true,
          }),
          week(2, "2027-07-09", "2027-07-16", { kind: "set_aside" }),
          week(3, "2027-07-16", "2027-07-23", { kind: "open", owner: "Cy" }),
        ],
      },
    ],
    credits: [{ weekStart: "2027-07-09", amountCents: 5000, creditedOn: "2027-07-16" }],
  } as unknown as OwnerSchedule;
  it("own weeks come first, and holiday and set-aside weeks are marked with words", () => {
    const html = renderToStaticMarkup(createElement(PublishedScheduleView, { data }));
    expect(html.indexOf("My weeks")).toBeLessThan(html.indexOf("The full year"));
    for (const text of [
      "Holiday: Independence Day",
      "Cleaning, maintenance and inspection",
      "Cy",
      "$50.00",
      "Off-season dates: April 15 and October 15.",
      "Print",
    ])
      expect(html).toContain(text);
  });
});

describe.skipIf(!PGLITE_AVAILABLE)("after publishing", () => {
  let pg: Db;
  let db: ReturnType<typeof serverClient>;
  const rows = async (sql: string, params: unknown[] = []) =>
    (await pg.query(sql, params)).rows as Array<Record<string, any>>;
  const at = async (iso: string) => {
    await setClock(pg, iso);
    return new Date(iso);
  };
  const run = async (iso: string) => {
    const r = await runUseScheduleSweep(db, await at(iso));
    expect(r.failed).toEqual([]);
    return r;
  };
  const settings = (more: object) => saveSettings(db, ADMIN, HOME, more);
  const AFTER = "2027-03-20T07:00:00Z";
  let yearId = "";
  const publish = async () => {
    const draft = (await reviewYear(db, yearId))!;
    return publishYear(
      db,
      ADMIN,
      {
        yearId,
        version: draft.version,
        problemReason: draft.status === "draft" ? null : "No other way.",
      },
      await at(AFTER),
    );
  };
  const setAside = async () =>
    (await rows(
      "SELECT start_date, end_date FROM use_schedule_weeks WHERE year_id = $1 AND kind = 'set_aside' ORDER BY start_date",
      [yearId],
    )) as Array<{ start_date: string; end_date: string }>;

  beforeAll(async () => {
    pg = await useScheduleDb();
    db = serverClient(pg);
  }, 60_000);
  beforeEach(async () => {
    mail.ok = true;
    mail.sent.length = 0;
    await resetUseScheduleDb(pg);
    await rows("UPDATE properties SET anticipated_closing_date = '2027-03-31' WHERE id = $1", [
      HOME,
    ]);
    await rows(
      "INSERT INTO authorization_requests (property_id, status, action_type) VALUES ($1, 'authorized', 'final_repa_acceptance')",
      [HOME],
    );
    for (let n = 1; n <= 8; n++)
      await rows(
        "INSERT INTO property_priority_ranks (property_id, buyer_account_id, ranked_at) VALUES ($1, $2, $3)",
        [HOME, ACCOUNT(n), `2026-10-${10 + n}T10:00:00Z`],
      );
    await settings({ springDate: "04-15", fallDate: "10-15", timeZone: "America/Denver" });
    const now = await at("2027-03-01T12:00:00Z");
    await setWindow(
      db,
      ADMIN,
      HOME,
      { number: 1, opensAt: "2027-03-02T07:00:00Z", closesAt: "2027-03-20T06:00:00Z" },
      now,
    );
    await run("2027-03-02T07:00:00Z");
    await run(AFTER);
    yearId = (await rows("SELECT id FROM use_schedule_years WHERE property_id = $1", [HOME]))[0]!
      .id;
  });

  it("Owners see nothing of a draft, then the whole year with names; another home's Owner is refused", async () => {
    expect((await ownerSchedule(db, LOGIN(1), HOME)).years).toEqual([]);
    await publish();
    for (const login of [LOGIN(1), SECOND_LOGIN(1)]) {
      const s = await ownerSchedule(db, login, HOME);
      expect(s.years[0]!.weeks).toHaveLength(52);
      const mine = s.years[0]!.weeks.filter((w) => w.mine);
      expect(mine).toHaveLength(6);
      expect(new Set(mine.map((w) => w.owner))).toEqual(new Set(["Person 1 & Partner 1"]));
      expect(JSON.stringify(s)).not.toMatch(/@test\.local|owner_key/);
    }
    expect(await ownerSchedule(db, LOGIN(9), HOME)).toEqual({
      allowed: false,
      home: null,
      years: [],
      credits: [],
      exchanges: null,
    });
  });

  it("the dashboard shows an Owner's own next weeks", async () => {
    expect(await nextUseWeeks(db, HOME, ACCOUNT(1), 3)).toBeNull();
    await publish();
    const own = await rows(
      "SELECT start_date, end_date FROM use_schedule_weeks WHERE year_id = $1 AND owner_key = $2 ORDER BY start_date",
      [yearId, ACCOUNT(1)],
    );
    const next = await nextUseWeeks(
      db,
      HOME,
      ACCOUNT(1),
      3,
      new Date(`${own[1]!.start_date}T18:00:00Z`),
    );
    expect(next!.map((w) => w.startDate)).toEqual(own.slice(1, 4).map((w) => w.start_date));
  });

  it("without a manager publishing works and the page says so; one entered later is sent the schedule by hand", async () => {
    expect(await publish()).toMatchObject({ result: "published", told: 8, manager: "none" });
    expect(((await adminPage(db, HOME, new Date(AFTER))) as any).manager).toMatchObject({
      list: [],
      notNotified: [1],
    });
    await settings({ propertyManagerName: "Pat Manager", propertyManagerEmail: MANAGER });
    await run("2027-03-20T08:00:00Z");
    expect(toManager()).toEqual([]);
    expect(await sendManagerSchedule(db, yearId, new Date("2027-03-20T09:00:00Z"), true)).toBe(
      "sent",
    );
    expect(((await adminPage(db, HOME, new Date(AFTER))) as any).manager.notNotified).toEqual([]);
  });

  it("the manager gets addresses, dates and times, and nothing about people", async () => {
    await settings({ propertyManagerName: "Pat Manager", propertyManagerEmail: MANAGER });
    expect(await publish()).toMatchObject({ manager: "sent" });
    const [m] = toManager();
    expect(m!.text!.split("\n").filter((l) => /: (in use|set aside)/.test(l))).toHaveLength(52);
    expect(m!.text).toContain("10:00 AM to 4:00 PM");
    expect(m!.text!.match(/set aside for cleaning/g)).toHaveLength(4);
    await run("2027-04-09T16:05:00Z");
    expect(toManager().length).toBeGreaterThan(1);
    for (const x of toManager())
      expect(JSON.stringify({ ...x, to: "" })).not.toMatch(
        /Person|Partner|Seller|@|00000000-|[Ss]hare|[Rr]ank|[Oo]wner|Day\)/,
      );
  });

  it("housekeeping hears once when a scheduled use ends, not when a set-aside week ends, and not days late", async () => {
    await settings({ propertyManagerEmail: MANAGER });
    await publish();
    mail.sent.length = 0;
    const first = (
      await rows("SELECT end_date FROM use_schedule_weeks WHERE year_id = $1 AND week_number = 1", [
        yearId,
      ])
    )[0]!.end_date as string;
    await run(`${first}T15:59:00Z`); // 9:59 AM at the home
    expect(toManager()).toEqual([]);
    await run(`${first}T16:00:00Z`);
    await run(`${first}T16:15:00Z`);
    expect(toManager().map((m) => m.subject)).toEqual([
      "Housekeeping today at 1 Ski Rd, Logan, UT",
    ]);
    mail.sent.length = 0;
    const off = (await setAside())[0]!;
    await run(`${off.start_date}T17:00:00Z`);
    expect(toManager()[0]!.text).toContain("set aside for cleaning, maintenance and inspection");
    mail.sent.length = 0;
    await run(`${off.end_date}T17:00:00Z`);
    await run(
      `${off.end_date.slice(0, 8)}${String(Number(off.end_date.slice(8)) + 3).padStart(2, "0")}T17:00:00Z`,
    );
    expect(toManager()).toEqual([]);
  });

  it("an email that fails is recorded and tried again by the run", async () => {
    await settings({ propertyManagerEmail: MANAGER });
    mail.ok = false;
    expect(await publish()).toMatchObject({ result: "published", manager: "failed" });
    expect(((await adminPage(db, HOME, new Date(AFTER))) as any).manager).toMatchObject({
      list: [{ what: "Schedule", to: MANAGER, status: "failed" }],
      notNotified: [1],
    });
    mail.ok = true;
    await run("2027-03-20T07:15:00Z");
    await run("2027-03-20T07:30:00Z");
    expect(toManager()).toHaveLength(1);
  });

  it("a set-aside week that has ended gives every share its credit once", async () => {
    await publish();
    const [a, b] = await setAside();
    const credits = () =>
      rows("SELECT * FROM use_schedule_credits ORDER BY week_start, place_number");
    await run(`${a!.end_date}T17:00:00Z`);
    expect(await credits()).toEqual([]); // no amount entered, nothing guessed
    await settings({ administratorCompensationCents: 260_000 });
    await run(`${a!.end_date}T17:15:00Z`);
    await run(`${a!.end_date}T17:30:00Z`);
    const added = await credits();
    expect(added).toHaveLength(8);
    expect(new Set(added.map((c) => Number(c.amount_cents)))).toEqual(new Set([5_000]));
    await run(`${b!.end_date}T17:00:00Z`);
    expect(await credits()).toHaveLength(16);
    expect(
      await rows("SELECT 1 FROM audit_log WHERE action_type = 'use_schedule.credits_added'"),
    ).toHaveLength(2);

    const mine = (await ownerSchedule(db, LOGIN(1), HOME)).credits;
    expect(mine.map((c) => [c.weekStart, c.amountCents])).toEqual([
      [b!.start_date, 5_000],
      [a!.start_date, 5_000],
    ]);
    const seen = (uid: string) =>
      as(
        pg,
        "authenticated",
        uid,
        async () => (await pg.query("SELECT * FROM use_schedule_credits")).rows.length,
      );
    expect([await seen(LOGIN(1)), await seen(LOGIN(9)), await seen(ADMIN)]).toEqual([2, 0, 16]);

    const snapshot = async (account: string, period: string) =>
      (
        await rows("SELECT public.build_statement_snapshot($1, $2, $3) AS s", [
          HOME,
          account,
          period,
        ])
      )[0]!.s;
    const month = a!.end_date.slice(0, 7);
    expect((await snapshot(ACCOUNT(1), month)).set_aside_credits.items[0]).toEqual({
      week_start: a!.start_date,
      amount_cents: 5_000,
    });
    expect(await snapshot(ACCOUNT(1), "2027-01")).toEqual({ books: "2027-01" });

    await expect(rows("UPDATE use_schedule_credits SET amount_cents = 1")).rejects.toThrow(
      "never changed",
    );
    await expect(rows("DELETE FROM use_schedule_credits")).rejects.toThrow("never changed");
    await expect(
      rows("SELECT add_set_aside_credits($1, $2)", [yearId, (await setAside()).at(-1)!.start_date]),
    ).rejects.toThrow("not ended yet");

    await rows("DELETE FROM properties WHERE id = $1", [HOME]);
    expect(await credits()).toEqual([]);
  });
});
