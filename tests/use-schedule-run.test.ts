/** The scheduled run of the Use Schedule with a clock that moves: from the first window to the draft of year 2, late runs, double runs, and what people are told. */
import { readFileSync } from "node:fs";
import { beforeAll, beforeEach, describe, expect, it } from "vitest";
import { PGLITE_AVAILABLE, type Db } from "./helpers/fresh-db";
import {
  ACCOUNT,
  ADMIN,
  HOME,
  LOGIN,
  OTHER_HOME,
  SECOND_LOGIN,
  SELLER,
  resetUseScheduleDb,
  serverClient,
  setClock,
  useScheduleDb,
} from "./helpers/use-schedule-pg";
import { momentText } from "@/lib/use-schedule/time-zones";
import {
  adminUseSchedule,
  saveMyList,
  saveSettings,
  setYearOneWindow,
} from "@/lib/use-schedule.server";
import { runUseScheduleSweep } from "@/lib/use-schedule-run.server";

describe("times as people read them", () => {
  it("names the time zone, and shows the end of a day as that day", () => {
    expect(momentText("2028-03-20T06:00:00Z", "America/Denver")).toBe(
      "Sun, Mar 19, 2028, 11:59 PM MDT",
    );
    expect(momentText("2028-02-28T19:30:00Z", "America/Denver")).toBe(
      "Mon, Feb 28, 2028, 12:30 PM MST",
    );
  });
});

describe("the job", () => {
  it("runs every 15 minutes with the address and secret of the calendar job, which stay out of the file", () => {
    const sql = readFileSync("use-schedule-cron.sql", "utf8");
    expect(sql).toContain(
      "'*/15 * * * *', replace(_command, '/api/public/use-calendar-sweep', '/api/public/use-schedule-sweep')",
    );
    expect(sql).not.toMatch(/x-sweep-secret|https:/);
    // The jobs file makes the new job itself now; the calendar job is not made any more, and the exchanges file ends the one that is there.
    const jobs = readFileSync("cron-sweeps.sql", "utf8");
    expect(jobs).toContain("'divieight-use-schedule-sweep'");
    expect(jobs).not.toContain("use-calendar-sweep");
    expect(readFileSync("use-schedule-exchanges.sql", "utf8")).toContain(
      "WHERE jobname = 'divieight-use-calendar-sweep'",
    );
    expect(readFileSync("src/routes/api.public.use-schedule-sweep.ts", "utf8")).toContain(
      'runSweep(request, "use-schedule-sweep"',
    );
  });
});

describe.skipIf(!PGLITE_AVAILABLE)("the run", () => {
  let pg: Db;
  let db: ReturnType<typeof serverClient>;
  const rows = async (sql: string, params: unknown[] = []) =>
    (await pg.query(sql, params)).rows as Array<Record<string, any>>;
  const run = async (at: string) => {
    await setClock(pg, at);
    return runUseScheduleSweep(db, new Date(at));
  };
  const told = async (login: string, text = "") =>
    (
      await rows(
        "SELECT message FROM notifications WHERE seller_id = $1 AND message LIKE $2 ORDER BY created_at, id",
        [login, `%${text}%`],
      )
    ).map((r) => r.message as string);
  const count = async (text: string) =>
    (
      await rows("SELECT count(*)::int AS n FROM notifications WHERE message LIKE $1", [
        `%${text}%`,
      ])
    )[0]!.n as number;
  const year = async (n: number) =>
    (
      await rows(
        "SELECT id, status, start_date::text, window_closes_at, selection_order, draft_version FROM use_schedule_years WHERE property_id = $1 AND year_number = $2",
        [HOME, n],
      )
    )[0];
  const save = async (n: number, place: number, ranking: string[], user = LOGIN(n)) =>
    saveMyList(db, user, {
      yearId: (await rows("SELECT id FROM use_schedule_years WHERE status = 'window_open'"))[0]!.id,
      placeNumber: place,
      ranking,
    });
  const publish = async (n: number, reason: string | null = null) => {
    const y = (await year(n))!;
    const r = await db.rpc("publish_use_schedule", {
      _year: y.id,
      _version: y.draft_version,
      _actor: ADMIN,
      _problem_reason: reason,
    });
    if (r.error) throw new Error(r.error.message);
  };

  beforeAll(async () => {
    pg = await useScheduleDb();
    db = serverClient(pg);
  }, 60_000);
  beforeEach(async () => {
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
    await saveSettings(db, ADMIN, HOME, {
      springDate: "04-15",
      fallDate: "10-15",
      timeZone: "America/Denver",
    });
  });

  const OPENS = "2027-03-02T07:00:00Z";
  /** The first window: 2 March to the end of 19 March at the home. */
  const first = async (now = "2027-03-01T12:00:00Z") => {
    await setClock(pg, now);
    await setYearOneWindow(
      db,
      ADMIN,
      HOME,
      { opensAt: OPENS, closesAt: "2027-03-20T06:00:00Z" },
      new Date(now),
    );
  };
  /** Year 1 published and the home closed, as planned. */
  const throughYearOne = async () => {
    await first();
    await run("2027-03-02T07:05:00Z");
    await run("2027-03-20T06:05:00Z");
    await publish(1);
    await rows(
      "UPDATE properties SET deed_recorded_at = '2027-03-31T20:00:00Z', listing_status = 'active' WHERE id = $1",
      [HOME],
    );
  };

  it("a whole year, from the first window to the draft of year 2", async () => {
    await first();
    expect(await run("2027-03-02T06:45:00Z")).toMatchObject({ opened: 0, notices: 0 });
    expect(await run("2027-03-02T07:00:00Z")).toMatchObject({ opened: 1, notices: 8, failed: [] });
    // Both people of an account are told, with a page a buyer can open before closing.
    for (const login of [LOGIN(1), SECOND_LOGIN(1)])
      expect(await told(login)).toEqual([
        "Rank your holidays for 1 Ski Rd, Logan, UT. You have until Fri, Mar 19, 2027, 11:59 PM MDT. You can change your list until then.",
      ]);
    for (let n = 1; n <= 7; n++) await save(n, n, ["christmas", "labor"]);

    // Three days before: only account 8 has no list.
    expect((await run("2027-03-17T05:45:00Z")).notices).toBe(0);
    expect((await run("2027-03-17T06:00:00Z")).notices).toBe(1);
    expect(await told(SECOND_LOGIN(8), "Without a list")).toEqual([
      "Your holiday list for 1 Ski Rd, Logan, UT closes in 3 days, on Fri, Mar 19, 2027, 11:59 PM MDT. Without a list, you get the earliest holiday still available when your turn comes.",
    ]);
    expect(await told(LOGIN(1), "Without a list")).toEqual([]);

    expect(await run("2027-03-20T05:45:00Z")).toMatchObject({ drafted: 0 });
    expect(await run("2027-03-20T06:00:00Z")).toMatchObject({ drafted: 1, notices: 1 });
    expect((await year(1))!.status).toBe("draft");
    expect(await told(ADMIN, "ready for your review")).toEqual([
      "A draft of the use year 1 schedule for 1 Ski Rd, Logan, UT is ready for your review. Publish it by Mon, Mar 22, 2027, 11:59 PM MDT.",
    ]);

    // Nobody publishes by itself: a reminder a day before, then overdue.
    expect((await run("2027-03-22T06:30:00Z")).notices).toBe(1);
    expect(await told(ADMIN, "is not published yet")).toHaveLength(1);
    expect(
      (await adminUseSchedule(db, HOME, new Date("2027-03-22T06:30:00Z"))).years[0],
    ).toMatchObject({ overdue: false, publishBy: "2027-03-23T06:00:00.000Z" });
    expect((await run("2027-03-23T06:00:00Z")).notices).toBe(1);
    expect(await told(ADMIN, "should have been published")).toHaveLength(1);
    expect(
      (await adminUseSchedule(db, HOME, new Date("2027-03-23T06:00:00Z"))).years[0],
    ).toMatchObject({ overdue: true });
    expect((await year(1))!.status).toBe("draft");
    await publish(1);
    expect((await run("2027-03-23T07:00:00Z")).notices).toBe(8);
    expect(await told(LOGIN(3), "is ready")).toEqual([
      "The 2027–2028 schedule for 1 Ski Rd, Logan, UT is ready.",
    ]);

    // Closing as planned; the second window opens by itself on 28 February 2028 at the home.
    await rows(
      "UPDATE properties SET deed_recorded_at = '2027-03-31T20:00:00Z', listing_status = 'active' WHERE id = $1",
      [HOME],
    );
    expect(await run("2028-02-28T06:45:00Z")).toMatchObject({ opened: 0, notices: 0 });
    expect(await run("2028-02-28T07:00:00Z")).toMatchObject({ opened: 1, notices: 8 });
    expect(await year(2)).toMatchObject({
      status: "window_open",
      start_date: "2028-03-31",
      selection_order: [2, 3, 4, 5, 6, 7, 8, 1],
    });
    expect(await told(LOGIN(1), "Sun, Mar 19, 2028, 11:59 PM MDT")).toHaveLength(1);
    // Nobody submits: the holidays go in date order, and it is still a complete schedule.
    expect(await run("2028-03-17T06:00:00Z")).toMatchObject({ notices: 8 });
    expect(await run("2028-03-20T06:00:00Z")).toMatchObject({ drafted: 1 });
    expect((await year(2))!.status).toBe("draft");
    const got = await rows(
      "SELECT place_number FROM use_schedule_weeks WHERE year_id = $1 AND kind = 'holiday' ORDER BY week_number",
      [(await year(2))!.id],
    );
    expect(got.map((r) => r.place_number)).toEqual([2, 3, 4, 5, 6, 7, 8, 1]);
  }, 30_000);

  it("running twice, or two at once, opens, drafts and sends once", async () => {
    await first();
    const at = "2027-03-02T07:00:00Z";
    await setClock(pg, at);
    const both = await Promise.all([
      runUseScheduleSweep(db, new Date(at)),
      runUseScheduleSweep(db, new Date(at)),
    ]);
    expect(both.reduce((n, r) => n + r.opened, 0)).toBe(1);
    expect(both.flatMap((r) => r.failed)).toEqual([]);
    expect(await count("Rank your holidays")).toBe(16); // eight accounts, two people each
    expect(await run(at)).toMatchObject({ opened: 0, notices: 0 });
    const end = "2027-03-20T06:00:00Z";
    await setClock(pg, end);
    const closing = await Promise.all([
      runUseScheduleSweep(db, new Date(end)),
      runUseScheduleSweep(db, new Date(end)),
    ]);
    expect(closing.reduce((n, r) => n + r.drafted, 0)).toBe(1);
    expect((await year(1))!.draft_version).toBe(1);
    expect(await count("ready for your review")).toBe(1);
    expect(await run(end)).toMatchObject({ drafted: 0, notices: 0 });
  });

  it("a late run still gives 21 full days; when they no longer fit, the admin is told", async () => {
    await throughYearOne();
    expect(await run("2028-03-02T18:00:00Z")).toMatchObject({ opened: 1 });
    // Opened Thursday 2 March at 11 a.m.: open to the end of 23 March.
    expect((await year(2))!.window_closes_at.toISOString()).toBe("2028-03-24T06:00:00.000Z");
  });
  it("too late for 21 days before the use year", async () => {
    await throughYearOne();
    expect(await run("2028-03-15T18:00:00Z")).toMatchObject({ opened: 0 });
    expect(await year(2)).toBeUndefined();
    expect(await told(ADMIN, "21 full days no longer fit")).toHaveLength(1);
  });

  it("a window that can't open: the admin gets the reason once a day", async () => {
    await throughYearOne();
    await rows("DELETE FROM cap_table_entries WHERE property_id = $1 AND share_number = 3", [HOME]);
    await run("2028-02-28T07:00:00Z");
    await run("2028-02-28T12:00:00Z");
    expect(await told(ADMIN, "All eight shares need an Owner first (7 of 8 now).")).toHaveLength(1);
    await run("2028-02-29T12:00:00Z");
    expect(await told(ADMIN, "All eight shares need an Owner first (7 of 8 now).")).toHaveLength(2);
  });
  it("a first window that nobody opened in time is reported, not opened", async () => {
    await first();
    expect(await run("2027-03-20T07:00:00Z")).toMatchObject({ opened: 0, drafted: 0 });
    expect(await told(ADMIN, "Set a new window")).toHaveLength(1);
  });

  it("an Owner with two shares and one list is reminded about the other", async () => {
    await rows(
      "UPDATE cap_table_entries SET holder_type = 'retained_seller', buyer_account_id = NULL, seller_id = $2 WHERE property_id = $1 AND share_number IN (7, 8)",
      [HOME, SELLER],
    );
    await rows(
      "INSERT INTO property_priority_ranks (property_id, seller_id, ranked_at) VALUES ($1, $2, '2026-10-01T00:00:00Z')",
      [HOME, SELLER],
    );
    await first();
    await run("2027-03-02T07:00:00Z");
    expect(await told(SELLER, "Rank your holidays")).toHaveLength(1);
    await save(0, 1, ["christmas"], SELLER);
    await run("2027-03-17T06:00:00Z");
    expect(await told(SELLER, "Without a list")).toEqual([
      expect.stringContaining("Your holiday list for Share 2 of 1 Ski Rd"),
    ]);
  });

  it("a result with a broken rule goes to the admin with the reason, and nothing is published", async () => {
    // One Owner with the first and last place, and the only two holidays left at the end are a week apart.
    await rows(
      "UPDATE cap_table_entries SET holder_type = 'retained_seller', buyer_account_id = NULL, seller_id = $2 WHERE property_id = $1 AND share_number IN (1, 2)",
      [HOME, SELLER],
    );
    await rows(
      "INSERT INTO property_priority_ranks (property_id, seller_id, ranked_at) VALUES ($1, $2, '2026-12-01T00:00:00Z')",
      [HOME, SELLER],
    );
    await first();
    await run("2027-03-02T07:00:00Z");
    const others = ["presidents", "independence", "thanksgiving", "mlk", "memorial", "labor"];
    for (let n = 3; n <= 8; n++) await save(n, n - 2, [others[n - 3]!]);
    expect(await run("2027-03-20T06:00:00Z")).toMatchObject({ drafted: 1 });
    expect((await year(1))!.status).toBe("needs_review");
    expect((await told(ADMIN, "can't be published as it is"))[0]).toContain(
      "Two weeks in a row for one Owner",
    );
    expect(await count("is ready.")).toBe(0);
    await expect(publish(1)).rejects.toThrow("written reason");
  });

  it("a notice that failed is tried again, three times in all", async () => {
    await first();
    await rows("ALTER TABLE notifications RENAME TO notifications_away");
    try {
      await run("2027-03-02T07:00:00Z");
      expect(await rows("SELECT DISTINCT status, attempts FROM use_schedule_notices")).toEqual([
        { status: "failed", attempts: 1 },
      ]);
    } finally {
      await rows("ALTER TABLE notifications_away RENAME TO notifications");
    }
    expect(await run("2027-03-02T07:15:00Z")).toMatchObject({ notices: 8 });
    expect(await rows("SELECT DISTINCT status, attempts FROM use_schedule_notices")).toEqual([
      { status: "sent", attempts: 2 },
    ]);
  });

  it("one home that fails is reported and doesn't stop the others", async () => {
    await first();
    // OTHER_HOME sorts after HOME, so give the broken one the lower id by breaking HOME itself and running both.
    await saveSettings(db, ADMIN, OTHER_HOME, {
      springDate: "04-15",
      fallDate: "10-15",
      timeZone: "America/Denver",
    });
    const failing = {
      ...db,
      from: (t: string) => {
        const q = db.from(t);
        if (t !== "use_schedule_years") return q;
        const eq = q.eq.bind(q);
        q.eq = (c: string, v: unknown) => {
          if (v === HOME) throw new Error("the connection was lost");
          return eq(c, v);
        };
        return q;
      },
    };
    await rows("UPDATE properties SET anticipated_closing_date = '2027-05-05' WHERE id = $1", [
      OTHER_HOME,
    ]);
    await setClock(pg, "2027-03-02T07:00:00Z");
    expect(
      (await runUseScheduleSweep(failing as never, new Date("2027-03-02T07:00:00Z"))).failed,
    ).toEqual([HOME]);
    expect(await told(ADMIN, "the connection was lost")).toHaveLength(1);
    // The home after it was still done: its closing date was taken over.
    expect(
      await rows("SELECT closing_date::text FROM use_schedule_settings WHERE property_id = $1", [
        OTHER_HOME,
      ]),
    ).toEqual([{ closing_date: "2027-05-05" }]);
    expect(await run("2027-03-02T07:15:00Z")).toMatchObject({ opened: 1, failed: [] });
  });
});
