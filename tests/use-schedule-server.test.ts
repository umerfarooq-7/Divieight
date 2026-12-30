/** The Use Schedule server code on a real Postgres with use-schedule.sql: settings, order, first window, lists, draft, and a closing date that moves. */
import { beforeAll, beforeEach, describe, expect, it } from "vitest";
import { harness } from "./setup";
import { USERS, seedPod } from "./fixtures";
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
import { HOLIDAY_KEYS, buildUseYear } from "@/lib/use-schedule/dates";
import { localDate, localMoment, suggestTimeZone, TIME_ZONES } from "@/lib/use-schedule/time-zones";
import {
  adminUseSchedule,
  automaticWindow,
  closingDateChanged,
  makeDraft,
  myUseSchedule,
  mySelection,
  noteClosingDate,
  openWindow,
  placesAfterChange,
  saveMyList,
  saveSettings,
  setYearOneWindow,
  syncPlaces,
  windowProblems,
  yearOneOrder,
} from "@/lib/use-schedule.server";
import {
  getUseScheduleAdmin,
  saveMyHolidayList,
  saveUseScheduleSettings,
  setUseWindow,
} from "@/lib/use-schedule.functions";

describe("time zones", () => {
  it("suggests from the state, and names the other one where there are two", () => {
    expect(suggestTimeZone("ut")).toEqual({ suggested: "America/Denver", others: [] });
    expect(suggestTimeZone("ID").others).toEqual(["America/Los_Angeles"]);
    expect(suggestTimeZone(null)).toEqual({ suggested: null, others: [] });
    for (const z of TIME_ZONES)
      expect(() => new Intl.DateTimeFormat("en", { timeZone: z })).not.toThrow();
  });
  it("turns a local time into the moment, on both sides of a clock change", () => {
    const at = (d: string, t: string, z = "America/Denver") => localMoment(d, t, z).toISOString();
    expect(at("2028-02-28", "00:00")).toBe("2028-02-28T07:00:00.000Z");
    expect(at("2028-03-20", "00:00")).toBe("2028-03-20T06:00:00.000Z");
    expect(at("2027-03-14", "01:30")).toBe("2027-03-14T08:30:00.000Z");
    expect(at("2027-03-14", "03:30")).toBe("2027-03-14T09:30:00.000Z");
    expect(at("2027-11-07", "16:00")).toBe("2027-11-07T23:00:00.000Z");
    expect(at("2027-07-02", "16:00", "Pacific/Honolulu")).toBe("2027-07-03T02:00:00.000Z");
    expect(localDate(new Date("2027-04-01T03:00:00Z"), "America/Denver")).toBe("2027-03-31");
  });
  it("the automatic window is 21 full days at the home", () => {
    expect(
      automaticWindow(
        buildUseYear("2027-03-31", 2, { spring: "04-15", fall: "10-15" }),
        "America/Denver",
      ),
    ).toEqual({ opensAt: "2028-02-28T07:00:00.000Z", closesAt: "2028-03-20T06:00:00.000Z" });
  });
});

describe("places after a change of Owner", () => {
  const P = (owners: string) =>
    [...owners].map((owner_key, i) => ({ place_number: i + 1, share_number: i + 1, owner_key }));
  const S = (owners: string) =>
    [...owners].map((ownerKey, i) => ({ shareNumber: i + 1, ownerKey }));
  const names = (p: ReturnType<typeof placesAfterChange>) => p.map((x) => x.owner_key).join("");
  it("the new Owner takes the place of the one who left, also when the shares are numbered again", () => {
    expect(names(placesAfterChange(P("ABCDEFGH"), S("XBCDEFGH")))).toBe("XBCDEFGH");
    expect(names(placesAfterChange(P("ABCDEFGH"), S("BCDEFGHX")))).toBe("XBCDEFGH");
  });
  it("an Owner who sells one of two shares keeps the place of the other", () => {
    expect(names(placesAfterChange(P("AABCDEFG"), S("XABCDEFG")))).toBe("XABCDEFG");
    expect(names(placesAfterChange(P("AABCDEFG"), S("AXBCDEFG")))).toBe("AXBCDEFG");
  });
});

describe.skipIf(!PGLITE_AVAILABLE)("on the database", () => {
  let pg: Db;
  let db: ReturnType<typeof serverClient>;
  const rows = async (sql: string, params: unknown[] = []) =>
    (await pg.query(sql, params)).rows as Array<Record<string, any>>;
  const refusal = (p: Promise<unknown>) =>
    p.then(
      () => "allowed",
      (e: Error) => e.message,
    );
  const OFF = { springDate: "04-15", fallDate: "10-15", timeZone: "America/Denver" };
  const WINDOW = { opensAt: "2027-03-02T07:00:00Z", closesAt: "2027-03-20T06:00:00Z" };
  const NOW = new Date("2027-03-05T12:00:00Z");
  const AFTER = "2027-03-20T06:00:00Z";
  const accept = () =>
    rows(
      "INSERT INTO authorization_requests (property_id, status, action_type) VALUES ($1, 'authorized', 'final_repa_acceptance')",
      [HOME],
    );
  const closing = (date: string | null) =>
    rows("UPDATE properties SET anticipated_closing_date = $2 WHERE id = $1", [HOME, date]);
  /** Account n has the nth best rank, except where the test says otherwise. */
  const rank = (n: number, at: string) =>
    rows(
      "INSERT INTO property_priority_ranks (property_id, buyer_account_id, ranked_at) VALUES ($1, $2, $3)",
      [HOME, ACCOUNT(n), at],
    );
  const y1 = async () =>
    (
      await rows(
        "SELECT id, status, start_date::text, draft_version FROM use_schedule_years WHERE year_number = 1",
      )
    )[0]!;
  const lists = () =>
    rows("SELECT place_number, ranking FROM use_schedule_preferences ORDER BY place_number");
  const adminNotices = async () =>
    (
      await rows("SELECT message FROM notifications WHERE seller_id = $1 ORDER BY created_at", [
        ADMIN,
      ])
    ).map((r) => r.message as string);

  beforeAll(async () => {
    pg = await useScheduleDb();
    db = serverClient(pg);
  }, 60_000);
  beforeEach(async () => {
    await resetUseScheduleDb(pg);
    await setClock(pg, NOW.toISOString());
    await closing("2027-03-31");
    // Share 8 has the best rank: the order is by rank, not by share number.
    for (let n = 1; n <= 8; n++)
      await rank(n, `2026-10-${String(20 - n).padStart(2, "0")}T10:00:00.000Z`);
  });

  const ready = async () => {
    await accept();
    await saveSettings(db, ADMIN, HOME, OFF);
    return (await setYearOneWindow(db, ADMIN, HOME, WINDOW, NOW)).yearId;
  };

  it("(1) without off-season dates the window does not open, and the reason is clear", async () => {
    await accept();
    expect(await refusal(setYearOneWindow(db, ADMIN, HOME, WINDOW, NOW))).toBe(
      "The spring off-season date is missing. The fall off-season date is missing. The time zone is missing.",
    );
    await saveSettings(db, ADMIN, HOME, { springDate: "04-15", timeZone: "America/Denver" });
    expect(await windowProblems(db, HOME, 1)).toEqual(["The fall off-season date is missing."]);
    expect(await rows("SELECT id FROM use_schedule_years")).toEqual([]);
  });

  it("settings: shows the problems of the next eight years at once, and records who changed what", async () => {
    const bad = await saveSettings(db, ADMIN, HOME, { ...OFF, fallDate: "11-19" });
    expect(bad.years).toHaveLength(8);
    expect(bad.years[0]!.problems.join(" ")).toContain("lands on Thanksgiving Day");
    await accept();
    expect(await refusal(setYearOneWindow(db, ADMIN, HOME, WINDOW, NOW))).toContain("Thanksgiving");
    const good = await saveSettings(db, ADMIN, HOME, {
      fallDate: "10-15",
      propertyManagerName: "Pat",
      propertyManagerEmail: "pat@test.local",
    });
    expect(good.years.flatMap((y) => y.problems)).toEqual([]);
    expect(good.years.slice(0, 3).map((y) => [y.startDate, y.weeks])).toEqual([
      ["2027-04-02", 52],
      ["2028-03-31", 52],
      ["2029-03-30", 53],
    ]);
    const log = await rows(
      "SELECT actor_id, metadata FROM audit_log WHERE action_type = 'use_schedule.settings_saved' ORDER BY created_at",
    );
    expect(log.at(-1)).toMatchObject({
      actor_id: ADMIN,
      metadata: {
        before: { fall_date: "11-19", property_manager_name: null },
        after: { fall_date: "10-15", property_manager_name: "Pat" },
      },
    });
    expect(await refusal(saveSettings(db, ADMIN, HOME, { springDate: "02-30" }))).toContain(
      "not a month and day",
    );
  });

  it("the first window waits for the accepted offer, eight Owners, and leaves time to publish", async () => {
    await saveSettings(db, ADMIN, HOME, OFF);
    expect(await refusal(setYearOneWindow(db, ADMIN, HOME, WINDOW, NOW))).toBe(
      "The purchase offer has not been accepted yet.",
    );
    await accept();
    expect(
      await refusal(
        setYearOneWindow(db, ADMIN, HOME, { ...WINDOW, closesAt: "2027-03-30T12:00:00Z" }, NOW),
      ),
    ).toContain("one full day before the planned closing");
    await rows("DELETE FROM cap_table_entries WHERE property_id = $1 AND share_number = 8", [HOME]);
    expect(await refusal(setYearOneWindow(db, ADMIN, HOME, WINDOW, NOW))).toBe(
      "All eight shares need an Owner first (7 of 8 now).",
    );
    await rows("UPDATE properties SET deed_recorded_at = '2027-03-01T18:00:00Z' WHERE id = $1", [
      HOME,
    ]);
    expect((await windowProblems(db, HOME, 1)).join(" ")).toContain("has closed");
  });

  it("without a date from the title company the admin's planned date is used", async () => {
    await closing(null);
    await accept();
    await saveSettings(db, ADMIN, HOME, OFF);
    expect(await refusal(setYearOneWindow(db, ADMIN, HOME, WINDOW, NOW))).toBe(
      "The planned closing date is missing.",
    );
    expect(
      await setYearOneWindow(db, ADMIN, HOME, { ...WINDOW, plannedClosingDate: "2027-03-31" }, NOW),
    ).toMatchObject({ opened: true });
    expect((await y1()).start_date).toBe("2027-04-02");
  });

  it("(6) a seller who kept shares stands in rank order, not last, with two places in a row", async () => {
    await rows(
      "UPDATE cap_table_entries SET holder_type = 'retained_seller', buyer_account_id = NULL, seller_id = $2 WHERE property_id = $1 AND share_number IN (1, 2)",
      [HOME, SELLER],
    );
    await rows(
      "INSERT INTO property_priority_ranks (property_id, seller_id, ranked_at) VALUES ($1, $2, '2026-10-14T12:00:00Z')",
      [HOME, SELLER],
    );
    const order = await yearOneOrder(db, HOME);
    expect(order.map((o) => o.shareNumber)).toEqual([8, 7, 6, 1, 2, 5, 4, 3]);
    expect(order[3]!.ownerKey).toBe(`seller:${SELLER}`);
    const id = await ready();
    expect(
      (await mySelection(db, SELLER, HOME, NOW))!.places.map((p) => [p.placeNumber, p.position]),
    ).toEqual([
      [4, 4],
      [5, 5],
    ]);
    await saveMyList(db, SELLER, { yearId: id, placeNumber: 5, ranking: ["labor"] });
  });

  it("a rank that changes before the window opens changes the order; a later opening time waits", async () => {
    await accept();
    await saveSettings(db, ADMIN, HOME, OFF);
    await syncPlaces(db, HOME, ADMIN, "test");
    await rows("DELETE FROM property_priority_ranks WHERE buyer_account_id = $1", [ACCOUNT(1)]);
    await rank(1, "2026-09-01T00:00:00Z");
    const later = await setYearOneWindow(
      db,
      ADMIN,
      HOME,
      { ...WINDOW, opensAt: "2027-03-06T07:00:00Z" },
      NOW,
    );
    expect(later.opened).toBe(false);
    expect(await refusal(openWindow(db, later.yearId, null))).toContain("not time");
    await setClock(pg, "2027-03-06T07:00:00Z");
    expect([
      await openWindow(db, later.yearId, null),
      await openWindow(db, later.yearId, null),
    ]).toEqual([true, false]);
    expect(
      (
        await rows(
          "SELECT owner_key FROM use_schedule_places WHERE valid_to IS NULL ORDER BY place_number",
        )
      )[0]!.owner_key,
    ).toBe(ACCOUNT(1));
  });

  it("(2) the off-season dates are fixed after the first window opens", async () => {
    await ready();
    expect(await refusal(saveSettings(db, ADMIN, HOME, { springDate: "04-20" }))).toContain(
      "fixed since the first selection window opened",
    );
    expect(
      await refusal(
        saveSettings(db, ADMIN, HOME, { springDate: "04-15", propertyManagerName: "Pat" }),
      ),
    ).toBe("allowed");
    const view = await adminUseSchedule(db, HOME);
    expect(view.places[0]).toMatchObject({
      place_number: 1,
      share_number: 8,
      owner_key: ACCOUNT(8),
      rankedAt: "2026-10-12T10:00:00.000Z",
      submitted: false,
    });
    expect(view.orderNow).toEqual([1, 2, 3, 4, 5, 6, 7, 8]);
    expect(view.orderNext).toEqual([2, 3, 4, 5, 6, 7, 8, 1]);
  });

  it("lists: both logins see and change it, and nobody else's is shown", async () => {
    const id = await ready();
    const place = (await mySelection(db, LOGIN(1), HOME, NOW))!.places[0]!;
    expect(place).toEqual({
      placeNumber: 8,
      position: 8,
      ranking: [],
      savedAt: null,
      savedBy: null,
    });
    expect(
      (await saveMyList(db, LOGIN(1), { yearId: id, placeNumber: 8, ranking: ["christmas"] })).note,
    ).toContain("earliest holiday still available");
    expect(
      (
        await saveMyList(db, SECOND_LOGIN(1), {
          yearId: id,
          placeNumber: 8,
          ranking: [...HOLIDAY_KEYS],
        })
      ).note,
    ).toBeNull();
    const seen = (await mySelection(db, LOGIN(1), HOME, NOW))!;
    expect(seen.places).toEqual([
      {
        placeNumber: 8,
        position: 8,
        ranking: [...HOLIDAY_KEYS],
        savedAt: NOW.toISOString(),
        savedBy: "Partner 1",
      },
    ]);
    expect(seen.holidays.find((h) => h.key === "christmas")).toMatchObject({
      startDate: "2027-12-24",
      endDate: "2027-12-31",
    });
    expect(seen).toMatchObject({ open: true, yearNumber: 1, timeZone: "America/Denver" });
    expect((await mySelection(db, LOGIN(2), HOME, NOW))!.places[0]!.ranking).toEqual([]);
    expect(await mySelection(db, LOGIN(9), HOME, NOW)).toBeNull();
    expect(
      (await adminUseSchedule(db, HOME)).places
        .filter((p) => p.submitted)
        .map((p) => p.place_number),
    ).toEqual([8]);
    expect(JSON.stringify(await adminUseSchedule(db, HOME))).not.toContain("ranking");
  });

  it("the page: the order without names before closing, nothing about others' lists, and nothing for another home", async () => {
    await accept();
    expect(await myUseSchedule(db, LOGIN(1), HOME, NOW)).toMatchObject({
      allowed: true,
      selection: null,
      opensAt: null,
    });
    await rows("DELETE FROM authorization_requests");
    const id = await ready();
    const before = (await myUseSchedule(db, LOGIN(1), HOME, NOW)).selection!;
    expect(before.order.map((o) => o.name)).toEqual([...Array(7).fill("Another owner"), "You"]);
    expect(before.order[7]).toEqual({ position: 8, name: "You", mine: 1 });
    // The answer is the same whether or not another Owner has sent a list.
    await saveMyList(db, LOGIN(2), { yearId: id, placeNumber: 7, ranking: ["christmas"] });
    expect(await lists()).toHaveLength(1);
    expect((await myUseSchedule(db, LOGIN(1), HOME, NOW)).selection).toEqual(before);
    // The second person of the account has the same page.
    expect((await myUseSchedule(db, SECOND_LOGIN(1), HOME, NOW)).selection!.places).toEqual(
      before.places,
    );
    const nothing = { allowed: false, opensAt: null, timeZone: null, selection: null };
    expect(await myUseSchedule(db, LOGIN(9), HOME, NOW)).toEqual(nothing);
    expect(await myUseSchedule(db, LOGIN(1), OTHER_HOME, NOW)).toEqual(nothing);
  });

  it("(3) a list saved one second after closing is refused, (4) and so is one for another place", async () => {
    const id = await ready();
    expect(
      await refusal(saveMyList(db, LOGIN(1), { yearId: id, placeNumber: 7, ranking: ["mlk"] })),
    ).toContain("not your place");
    await setClock(pg, "2027-03-20T06:00:01Z");
    expect(
      await refusal(saveMyList(db, LOGIN(1), { yearId: id, placeNumber: 8, ranking: ["mlk"] })),
    ).toContain("window is closed");
    expect(await lists()).toEqual([]);
  });

  it("the draft is made from the lists, once", async () => {
    const id = await ready();
    for (const n of [1, 8])
      await saveMyList(db, LOGIN(n), { yearId: id, placeNumber: 9 - n, ranking: ["christmas"] });
    expect(await refusal(makeDraft(db, id, null))).toContain("after the selection window closes");
    await setClock(pg, AFTER);
    expect(await makeDraft(db, id, null)).toBe("draft");
    // Account 8 chooses first; account 1 is last and gets the earliest one left.
    const got = await rows(
      "SELECT owner_key, holiday FROM use_schedule_weeks WHERE kind = 'holiday'",
    );
    expect(got.find((r) => r.holiday === "christmas")!.owner_key).toBe(ACCOUNT(8));
    expect((await rows("SELECT count(*)::int AS n FROM use_schedule_weeks"))[0]!.n).toBe(52);
  });

  describe("(5) a closing date that moves", () => {
    const later = async (date: string) => {
      await closing(date);
      return closingDateChanged(db, HOME);
    };
    it("the same start Friday changes nothing", async () => {
      await ready();
      expect(await later("2027-04-01")).toBe("same_start");
      expect(await closingDateChanged(db, HOME)).toBe("nothing");
      expect((await y1()).start_date).toBe("2027-04-02");
      expect(await adminNotices()).toEqual([]);
    });
    it("while the window is open the dates move and the lists stay", async () => {
      const id = await ready();
      await saveMyList(db, LOGIN(1), { yearId: id, placeNumber: 8, ranking: ["labor"] });
      expect(await later("2027-04-06")).toBe("dates_moved");
      expect(await y1()).toMatchObject({ status: "window_open", start_date: "2027-04-09" });
      expect(await lists()).toEqual([{ place_number: 8, ranking: ["labor"] }]);
      expect((await adminNotices())[0]).toContain("begins on 2027-04-09 instead of 2027-04-02");
    });
    it("a published schedule becomes a new draft from the same lists, and the admin is told once", async () => {
      const id = await ready();
      for (let n = 1; n <= 8; n++)
        await saveMyList(db, LOGIN(n), {
          yearId: id,
          placeNumber: 9 - n,
          ranking: [HOLIDAY_KEYS[n - 1]!],
        });
      const before = await lists();
      await setClock(pg, AFTER);
      await makeDraft(db, id, null);
      const holidays = () =>
        rows(
          "SELECT holiday, owner_key FROM use_schedule_weeks WHERE kind = 'holiday' ORDER BY holiday",
        );
      const chosen = await holidays();
      expect(
        (
          await db.rpc("publish_use_schedule", {
            _year: id,
            _version: (await y1()).draft_version,
            _actor: ADMIN,
            _problem_reason: null,
          })
        ).data,
      ).toBe("published");

      // The deed is recorded on 6 April at 11 p.m. in Utah: 7 April in London, 6 April at the home.
      await rows("UPDATE properties SET deed_recorded_at = '2027-04-07T05:00:00Z' WHERE id = $1", [
        HOME,
      ]);
      expect(await closingDateChanged(db, HOME)).toBe("new_draft");
      expect(await y1()).toMatchObject({ status: "draft", start_date: "2027-04-09" });
      expect(
        await rows("SELECT closing_date::text, closing_is_final FROM use_schedule_settings"),
      ).toEqual([{ closing_date: "2027-04-06", closing_is_final: true }]);
      expect(await lists()).toEqual(before);
      expect(await holidays()).toEqual(chosen);
      expect(await rows("SELECT kind FROM use_schedule_changes")).toEqual([{ kind: "rebuild" }]);
      expect(await closingDateChanged(db, HOME)).toBe("nothing");
      expect(await adminNotices()).toHaveLength(1);
      expect((await adminNotices())[0]).toContain("publish it again");
    });
    it("a failure never reaches the closing step, and the next run finishes the work", async () => {
      const id = await ready();
      await setClock(pg, AFTER);
      await makeDraft(db, id, null);
      await closing("2027-04-06");
      const broken = {
        ...db,
        rpc: async () => ({ data: null, error: { message: "the connection was lost" } }),
      };
      await expect(noteClosingDate(broken as never, HOME)).resolves.toBeUndefined();
      expect(
        await rows(
          "SELECT metadata FROM audit_log WHERE action_type = 'use_schedule.closing_date_failed'",
        ),
      ).toEqual([{ metadata: { error: "the connection was lost" } }]);
      expect((await y1()).start_date).toBe("2027-04-02");
      expect(await closingDateChanged(db, HOME)).toBe("new_draft");
      expect((await y1()).start_date).toBe("2027-04-09");
    });
  });

  it("year 2 needs year 1 published, and a home that has a new Owner keeps its order", async () => {
    const id = await ready();
    expect(await windowProblems(db, HOME, 2)).toContain(
      "The schedule of use year 1 has to be published first.",
    );
    await rows(
      "UPDATE cap_table_entries SET buyer_account_id = $2 WHERE property_id = $1 AND share_number = 8",
      [HOME, ACCOUNT(10)],
    );
    await setClock(pg, AFTER);
    await makeDraft(db, id, null);
    expect(
      (
        await rows(
          "SELECT owner_key FROM use_schedule_places WHERE valid_to IS NULL ORDER BY place_number",
        )
      ).map((r) => r.owner_key),
    ).toEqual([10, 7, 6, 5, 4, 3, 2, 1].map(ACCOUNT));
  });
});

describe("the callable functions", () => {
  it("settings and windows are for admins, and bad input stops early", async () => {
    seedPod(harness.db);
    harness.userId = USERS.b1;
    const window = {
      number: 1,
      propertyId: "p",
      opensAt: "2027-03-02T07:00:00Z",
      closesAt: "2027-03-20T06:00:00Z",
    };
    await expect(getUseScheduleAdmin({ data: { propertyId: "p" } })).rejects.toThrow(
      "Not authorized",
    );
    await expect(
      saveUseScheduleSettings({ data: { propertyId: "p", springDate: "04-15" } }),
    ).rejects.toThrow("Not authorized");
    await expect(setUseWindow({ data: window })).rejects.toThrow("Not authorized");
    await expect(setUseWindow({ data: { ...window, closesAt: "soon" } })).rejects.toThrow(
      "valid closing time",
    );
    await expect(
      saveUseScheduleSettings({ data: { propertyId: "p", propertyManagerEmail: "nobody" } }),
    ).rejects.toThrow("valid email");
    await expect(
      saveMyHolidayList({ data: { yearId: "y", placeNumber: 9, ranking: ["mlk"] } }),
    ).rejects.toThrow("one of your places");
  });
});
