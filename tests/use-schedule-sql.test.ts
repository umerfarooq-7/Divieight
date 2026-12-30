/** use-schedule.sql on a real Postgres: places, windows, lists, drafts, publishing, changes, and who may read what. */
import { beforeAll, describe, expect, it } from "vitest";
import { PGLITE_AVAILABLE, type Db } from "./helpers/fresh-db";
import {
  ACCOUNT,
  ADMIN,
  HOME,
  LOGIN,
  OTHER_HOME,
  SECOND_LOGIN,
  SELLER,
  USE_SCHEDULE_CREDITS_SQL,
  USE_SCHEDULE_SQL,
  as,
  setClock,
  useScheduleDb,
} from "./helpers/use-schedule-pg";
import {
  HOLIDAY_KEYS,
  buildUseYear,
  type HolidayKey,
  type UseYear,
} from "@/lib/use-schedule/dates";
import { allocate, orderForYear, type Allocation } from "@/lib/use-schedule/allocate";

let pg: Db;
const rows = async (sql: string, params: unknown[] = []) =>
  (await pg.query(sql, params)).rows as Array<Record<string, any>>;
const server = (sql: string, params: unknown[] = []) =>
  as(pg, "service_role", "", () => rows(sql, params));
const signedIn = (uid: string, sql: string, params: unknown[] = []) =>
  as(pg, "authenticated", uid, () => rows(sql, params));
const refusal = (p: Promise<unknown>) =>
  p.then(
    () => "allowed",
    (e: Error) => e.message,
  );

const OFF = { spring: "04-15", fall: "10-15" };
const year = (n: number, closing = "2027-03-31") => buildUseYear(closing, n, OFF);
const places = (owners = [1, 2, 3, 4, 5, 6, 7, 8].map(ACCOUNT)) =>
  owners.map((owner_key, i) => ({ place_number: i + 1, share_number: i + 1, owner_key }));
const setPlaces = (p = places(), home = HOME) =>
  server("SELECT set_use_schedule_places($1, $2, 'test', $3) AS r", [
    home,
    JSON.stringify(p),
    ADMIN,
  ]);
const setWindow = async (y: UseYear, opens: string, closes: string) =>
  (
    await server("SELECT set_use_schedule_window($1, $2, $3, $4, $5, $6, $7) AS r", [
      HOME,
      y.number,
      y.startDate,
      y.endDate,
      opens,
      closes,
      ADMIN,
    ])
  )[0]!.r as string;
const open = async (id: string) =>
  (await server("SELECT open_use_schedule_window($1, $2) AS r", [id, ADMIN]))[0]!.r as string;
const saveList = (id: string, place: number, list: string[], user: string) =>
  server("SELECT save_holiday_list($1, $2, $3, $4) AS r", [id, place, list, user]);
const statusOf = async (id: string) =>
  (
    await rows(
      "SELECT status, draft_version, start_date::text, selection_order, published_at FROM use_schedule_years WHERE id = $1",
      [id],
    )
  )[0]!;

const weeksJson = (a: Allocation, y: UseYear) =>
  a.weeks.map((w, i) => ({
    week_number: w.index + 1,
    start_date: w.startDate,
    kind: w.kind,
    holiday: y.weeks[i]!.holiday,
    label: w.label,
    place_number: w.placeId ? Number(w.placeId) : null,
    owner_key: w.owner,
  }));
const schedule = (y: UseYear, previous: string | null = null, owners = places()) =>
  weeksJson(
    allocate(
      y,
      orderForYear(owners, y.number).map((p) => ({
        id: String(p.place_number),
        owner: p.owner_key,
        preferences: HOLIDAY_KEYS as HolidayKey[],
      })),
      previous,
    ),
    y,
  );
const saveDraft = async (
  id: string,
  y: UseYear,
  weeks: unknown[],
  version: number,
  reasons: unknown[] = [],
) =>
  (
    await server("SELECT save_use_schedule_draft($1, $2, $3, $4, $5, $6, '[]', NULL, $7) AS r", [
      id,
      version,
      y.startDate,
      y.endDate,
      JSON.stringify(weeks),
      JSON.stringify(reasons),
      ADMIN,
    ])
  )[0]!.r as string;
const publish = async (id: string, version: number, reason: string | null = null) =>
  (
    await server("SELECT publish_use_schedule($1, $2, $3, $4) AS r", [id, version, ADMIN, reason])
  )[0]!.r as string;

let y1 = "";
let y2 = "";

describe.skipIf(!PGLITE_AVAILABLE)("use-schedule.sql", () => {
  beforeAll(async () => {
    pg = await useScheduleDb();
    await pg.exec(USE_SCHEDULE_SQL); // twice, without error
    await pg.exec(USE_SCHEDULE_CREDITS_SQL);
    await setClock(pg, "2027-03-01T12:00:00Z");
  }, 60_000);

  describe("settings", () => {
    const insert = (v: Record<string, unknown>) =>
      server(
        `INSERT INTO use_schedule_settings (property_id, ${Object.keys(v).join(", ")}) VALUES ('${OTHER_HOME}', ${Object.keys(
          v,
        )
          .map((_, i) => `$${i + 1}`)
          .join(", ")})`,
        Object.values(v),
      );
    it("refuses dates and time zones that don't exist", async () => {
      expect(await refusal(insert({ spring_date: "02-30" }))).toContain("check");
      expect(await refusal(insert({ spring_date: "13-01" }))).toContain("check");
      expect(await refusal(insert({ time_zone: "America/Nowhere" }))).toContain("not a time zone");
      expect(await refusal(insert({ spring_date: "02-29", time_zone: "America/Denver" }))).toBe(
        "allowed",
      );
    });
    it("only the server writes them", async () => {
      expect(
        await refusal(signedIn(LOGIN(1), "UPDATE use_schedule_settings SET spring_date = '01-01'")),
      ).toContain("permission denied");
    });
  });

  describe("places", () => {
    it("must match the eight shares and their holders", async () => {
      expect(await refusal(setPlaces(places().slice(1)))).toContain("eight shares");
      expect(await refusal(setPlaces(places([1, 2, 3, 4, 5, 6, 7, 9].map(ACCOUNT))))).toContain(
        "eight shares",
      );
      expect(
        await refusal(setPlaces([...places().slice(1), { ...places()[1]!, place_number: 1 }])),
      ).toContain("eight shares");
      expect(await refusal(setPlaces([places()[0]!], OTHER_HOME))).toContain("eight shares");
      expect((await setPlaces())[0]!.r).toBe(8);
      expect((await setPlaces())[0]!.r).toBe(0); // nothing changed
    });
    it("can be put in another order until the first window opens, and the history stays", async () => {
      const swapped = places().map((p) =>
        p.place_number <= 2 ? { ...p, place_number: 3 - p.place_number } : p,
      );
      expect((await setPlaces(swapped))[0]!.r).toBe(2);
      expect((await setPlaces())[0]!.r).toBe(2);
      expect((await rows("SELECT count(*)::int AS n FROM use_schedule_places"))[0]!.n).toBe(12);
      expect(await refusal(rows("UPDATE use_schedule_places SET owner_key = 'x'"))).toContain(
        "never changed",
      );
      expect(await refusal(rows("DELETE FROM use_schedule_places"))).toContain("never changed");
    });
  });

  describe("the window", () => {
    it("needs a time zone, off-season dates, and to close before the use year", async () => {
      const w = () => setWindow(year(1), "2027-03-02T07:00:00Z", "2027-03-20T06:00:00Z");
      expect(await refusal(w())).toContain("time zone");
      await server(
        "INSERT INTO use_schedule_settings (property_id, time_zone, closing_date, year_one_start) VALUES ($1, 'America/Denver', '2027-03-31', '2027-04-02')",
        [HOME],
      );
      expect(
        await refusal(setWindow(year(1), "2027-03-02T07:00:00Z", "2027-04-02T22:00:00Z")),
      ).toContain("before the use year");
      expect(
        await refusal(setWindow(year(1), "2027-02-02T07:00:00Z", "2027-02-20T07:00:00Z")),
      ).toContain("in the future");
      y1 = await w();
      await setClock(pg, "2027-03-02T08:00:00Z");
      expect(await refusal(open(y1))).toContain("off-season dates");
      await server(
        "UPDATE use_schedule_settings SET spring_date = '04-15', fall_date = '10-15' WHERE property_id = $1",
        [HOME],
      );
    });
    it("opens at its time, once, with the order of the year", async () => {
      await setClock(pg, "2027-03-02T06:59:00Z");
      expect(await refusal(open(y1))).toContain("not time");
      expect(await refusal(saveList(y1, 1, ["christmas"], LOGIN(1)))).toContain("window is closed");
      await setClock(pg, "2027-03-02T07:00:00Z");
      expect(await open(y1)).toBe("opened");
      expect(await open(y1)).toBe("already");
      expect(await statusOf(y1)).toMatchObject({
        status: "window_open",
        selection_order: [1, 2, 3, 4, 5, 6, 7, 8],
      });
    });
    it("fixes the off-season dates and the order", async () => {
      expect(
        await refusal(
          server("UPDATE use_schedule_settings SET spring_date = '04-20' WHERE property_id = $1", [
            HOME,
          ]),
        ),
      ).toContain("fixed since the first");
      expect(
        await refusal(
          server("UPDATE use_schedule_settings SET dates_locked_at = NULL WHERE property_id = $1", [
            HOME,
          ]),
        ),
      ).toContain("fixed since the first");
      expect(
        await refusal(
          server(
            "UPDATE use_schedule_settings SET property_manager_name = 'Pat', property_manager_email = 'pat@test.local' WHERE property_id = $1",
            [HOME],
          ),
        ),
      ).toBe("allowed");
      expect(
        await refusal(
          setPlaces(
            places().map((p) =>
              p.place_number <= 2 ? { ...p, place_number: 3 - p.place_number } : p,
            ),
          ),
        ),
      ).toContain("order is fixed");
    });
    it("can be made longer while it is open, not shorter", async () => {
      expect(
        await refusal(setWindow(year(1), "2027-03-02T07:00:00Z", "2027-03-19T06:00:00Z")),
      ).toContain("only be moved later");
      expect(await setWindow(year(1), "2027-03-02T07:00:00Z", "2027-03-21T06:00:00Z")).toBe(y1);
    });
  });

  describe("lists", () => {
    it("either login of the account saves; the last save counts", async () => {
      await saveList(y1, 1, ["christmas", "labor"], LOGIN(1));
      await saveList(y1, 1, ["labor"], SECOND_LOGIN(1));
      await saveList(y1, 2, ["mlk"], LOGIN(2));
      expect(
        await rows(
          "SELECT ranking, submitted_by FROM use_schedule_preferences WHERE place_number = 1",
        ),
      ).toEqual([{ ranking: ["labor"], submitted_by: SECOND_LOGIN(1) }]);
    });
    it("refuses another place, an unknown or repeated holiday, and an empty list", async () => {
      expect(await refusal(saveList(y1, 2, ["mlk"], LOGIN(1)))).toContain("not your place");
      expect(await refusal(saveList(y1, 2, ["mlk"], LOGIN(9)))).toContain("not your place");
      for (const bad of [["easter"], ["mlk", "mlk"], []])
        expect(await refusal(saveList(y1, 1, bad, LOGIN(1)))).toContain("at least one");
    });
    it("can't be written without the server", async () => {
      expect(
        await refusal(
          signedIn(LOGIN(1), "SELECT save_holiday_list($1, 1, ARRAY['mlk'], $2)", [y1, LOGIN(1)]),
        ),
      ).toContain("permission denied");
      expect(
        await refusal(
          signedIn(LOGIN(1), "UPDATE use_schedule_preferences SET ranking = ARRAY['mlk']"),
        ),
      ).toContain("permission denied");
    });
    it("only its own Owner reads a list: not another Owner, and not the admin while the window is open", async () => {
      const read = async (uid: string) =>
        (await signedIn(uid, "SELECT place_number FROM use_schedule_preferences ORDER BY 1")).map(
          (r) => r.place_number,
        );
      expect(await read(LOGIN(1))).toEqual([1]);
      expect(await read(SECOND_LOGIN(1))).toEqual([1]);
      expect(await read(LOGIN(3))).toEqual([]);
      expect(await read(ADMIN)).toEqual([]);
      await setClock(pg, "2027-03-21T06:00:00Z");
      expect(await read(LOGIN(3))).toEqual([]);
      expect(await read(ADMIN)).toEqual([1, 2]);
      expect(
        await refusal(as(pg, "anon", "", () => rows("SELECT * FROM use_schedule_preferences"))),
      ).toContain("permission denied");
    });
    it("one second after closing nothing is saved", async () => {
      await setClock(pg, "2027-03-21T05:59:59Z");
      expect(await refusal(saveList(y1, 1, ["labor", "mlk"], LOGIN(1)))).toBe("allowed");
      await setClock(pg, "2027-03-21T06:00:01Z");
      expect(await refusal(saveList(y1, 1, ["mlk"], LOGIN(1)))).toContain("window is closed");
      expect(
        await refusal(rows("UPDATE use_schedule_preferences SET ranking = ARRAY['mlk']")),
      ).toContain("window is closed");
      expect(await refusal(rows("DELETE FROM use_schedule_preferences"))).toContain(
        "never deleted",
      );
      // The content of a list is not in the log.
      expect(
        JSON.stringify(
          await rows(
            "SELECT metadata FROM audit_log WHERE action_type = 'use_schedule.list_saved'",
          ),
        ),
      ).not.toContain("labor");
    });
  });

  describe("draft and publishing", () => {
    it("no draft before the window closes, and a draft is seen by the admin only", async () => {
      await setClock(pg, "2027-03-21T05:00:00Z");
      expect(await refusal(saveDraft(y1, year(1), schedule(year(1)), 0))).toContain(
        "after the selection window closes",
      );
      await setClock(pg, "2027-03-21T06:00:00Z");
      expect(await saveDraft(y1, year(1), schedule(year(1)), 0)).toBe("draft");
      expect(await saveDraft(y1, year(1), schedule(year(1)), 0)).toBe("stale"); // a second run changes nothing
      const seen = async (uid: string) =>
        (await signedIn(uid, "SELECT count(*)::int AS n FROM use_schedule_weeks"))[0]!.n;
      expect([await seen(LOGIN(1)), await seen(ADMIN)]).toEqual([0, 52]);
    });
    it("half a schedule, or one with a wrong week, is never published", async () => {
      const whole = schedule(year(1));
      let version = 1;
      const tryWeeks = async (weeks: unknown[]) => {
        await saveDraft(y1, year(1), weeks, version++);
        return refusal(publish(y1, version));
      };
      expect(await tryWeeks(whole.slice(0, 26))).toContain("every week");
      const openWeek = whole.findIndex((w) => w.kind === "open");
      expect(
        await tryWeeks(
          whole.map((w, i) => (i === openWeek ? { ...w, owner_key: null, place_number: null } : w)),
        ),
      ).toContain("no Owner");
      expect(
        await tryWeeks(
          whole.map((w) => (w.owner_key === ACCOUNT(1) ? { ...w, owner_key: ACCOUNT(10) } : w)),
        ),
      ).toContain("changed hands");
      expect(
        await refusal(
          saveDraft(
            y1,
            year(1),
            whole.map((w) =>
              w.kind === "set_aside" ? { ...w, owner_key: ACCOUNT(1), place_number: 1 } : w,
            ),
            version,
          ),
        ),
      ).toContain("check");
      expect((await statusOf(y1)).status).toBe("draft");
      await saveDraft(y1, year(1), whole, version);
    });
    it("a broken rule needs a written reason", async () => {
      const w = schedule(year(1));
      // Put two weeks of one Owner side by side by exchanging two open weeks.
      const i = w.findIndex((x, k) => x.kind === "open" && w[k + 1]!.kind === "open");
      const j = w.findIndex(
        (x, k) => k > i + 1 && x.kind === "open" && x.owner_key === w[i]!.owner_key,
      );
      const bad = w.map((x, k) =>
        k === i + 1
          ? { ...x, owner_key: w[j]!.owner_key, place_number: w[j]!.place_number }
          : k === j
            ? { ...x, owner_key: w[i + 1]!.owner_key, place_number: w[i + 1]!.place_number }
            : x,
      );
      const v = (await statusOf(y1)).draft_version as number;
      expect(await saveDraft(y1, year(1), bad, v, [{ rule: "back_to_back" }])).toBe("needs_review");
      expect(await refusal(publish(y1, v + 1))).toContain("two weeks in a row");
      expect(await saveDraft(y1, year(1), w, v + 1)).toBe("draft");
    });
    it("a person publishes, once; then every Owner of the home reads it and nobody else", async () => {
      const v = (await statusOf(y1)).draft_version as number;
      expect(await publish(y1, v - 1)).toBe("stale");
      expect(
        await refusal(server("SELECT publish_use_schedule($1, $2, NULL, NULL)", [y1, v])),
      ).toContain("A person");
      expect(await publish(y1, v)).toBe("published");
      expect(await publish(y1, v)).toBe("already");
      const seen = async (uid: string) =>
        (await signedIn(uid, "SELECT count(*)::int AS n FROM use_schedule_weeks"))[0]!.n;
      expect([
        await seen(LOGIN(1)),
        await seen(SECOND_LOGIN(8)),
        await seen(LOGIN(9)),
        await seen(SELLER),
      ]).toEqual([52, 52, 0, 0]);
    });
    it("Owners read the off-season dates, not the property manager", async () => {
      expect(
        await signedIn(LOGIN(1), "SELECT spring_date, fall_date FROM use_schedule_settings"),
      ).toEqual([{ spring_date: "04-15", fall_date: "10-15" }]);
      expect(
        await refusal(
          signedIn(LOGIN(1), "SELECT property_manager_email FROM use_schedule_settings"),
        ),
      ).toContain("permission denied");
      expect(
        await refusal(signedIn(LOGIN(1), "SELECT review_reasons FROM use_schedule_years")),
      ).toContain("permission denied");
      expect(await signedIn(LOGIN(9), "SELECT id FROM use_schedule_years")).toEqual([]);
      for (const t of ["places", "changes", "notices"])
        expect(await refusal(signedIn(LOGIN(1), `SELECT * FROM use_schedule_${t}`))).toContain(
          "permission denied",
        );
    });
  });

  describe("after publishing", () => {
    const week = async (n: number) =>
      (
        await rows(
          "SELECT id AS week_id, owner_key, place_number, kind FROM use_schedule_weeks WHERE year_id = $1 AND week_number = $2",
          [y1, n],
        )
      )[0]!;
    const change = (list: unknown[], reason = "Both agreed", kind = "exchange") =>
      server("SELECT change_published_weeks($1, $2, $3, $4, $5) AS r", [
        HOME,
        kind,
        JSON.stringify(list),
        reason,
        ADMIN,
      ]);
    it("weeks can't be edited, not even in the database editor", async () => {
      expect(await refusal(rows("UPDATE use_schedule_weeks SET owner_key = 'x'"))).toContain(
        "recorded exchange",
      );
      expect(await refusal(rows("DELETE FROM use_schedule_weeks"))).toContain("recorded exchange");
      expect(
        await refusal(rows("UPDATE use_schedule_years SET status = 'draft', published_at = NULL")),
      ).toContain("recorded exchange");
      expect(await refusal(rows("DELETE FROM use_schedule_years"))).toContain("never deleted");
      expect(
        await refusal(
          saveDraft(y1, year(1), schedule(year(1)), (await statusOf(y1)).draft_version),
        ),
      ).toContain("recorded exchange");
    });
    it("an exchange is recorded with before and after, all of it or nothing", async () => {
      const [a, b, m] = [await week(1), await week(2), await week(3)];
      expect(m.kind).toBe("set_aside");
      const swap = [
        {
          week_id: a.week_id,
          from_owner_key: a.owner_key,
          owner_key: b.owner_key,
          place_number: b.place_number,
        },
        {
          week_id: b.week_id,
          from_owner_key: b.owner_key,
          owner_key: a.owner_key,
          place_number: a.place_number,
        },
      ];
      expect(await refusal(change([swap[0], { ...swap[1], from_owner_key: "someone" }]))).toContain(
        "belongs to someone else",
      );
      expect(
        await refusal(
          change([
            { week_id: m.week_id, from_owner_key: null, owner_key: a.owner_key, place_number: 1 },
          ]),
        ),
      ).toContain("set-aside");
      expect(await refusal(change(swap, " "))).toContain("reason");
      expect((await week(1)).owner_key).toBe(a.owner_key);
      await change(swap);
      expect([(await week(1)).owner_key, (await week(2)).owner_key]).toEqual([
        b.owner_key,
        a.owner_key,
      ]);
      expect(
        await rows(
          "SELECT kind, before->0->>'owner_key' AS b, after->0->>'owner_key' AS a FROM use_schedule_changes",
        ),
      ).toEqual([{ kind: "exchange", b: a.owner_key, a: b.owner_key }]);
      expect(await refusal(rows("UPDATE use_schedule_weeks SET owner_key = 'x'"))).toContain(
        "recorded exchange",
      ); // closed again
    });
    it("the change log can't be edited", async () => {
      expect(await refusal(rows("UPDATE use_schedule_changes SET reason = 'x'"))).toContain(
        "never changed",
      );
      expect(await refusal(rows("DELETE FROM use_schedule_changes"))).toContain("never changed");
      expect(
        await refusal(
          server(
            "INSERT INTO use_schedule_changes (property_id, kind, before, after, reason) VALUES ($1, 'exchange', '[]', '[]', 'x')",
            [HOME],
          ),
        ),
      ).toContain("permission denied");
    });
    it("a changed closing date makes a new draft of year 1, and the old schedule is kept", async () => {
      const later = year(1, "2027-04-05");
      const v = (await statusOf(y1)).draft_version as number;
      expect(await saveDraft(y1, later, schedule(later), v)).toBe("draft");
      expect(await statusOf(y1)).toMatchObject({ start_date: "2027-04-09", published_at: null });
      expect(
        await rows(
          "SELECT jsonb_array_length(before) AS b, jsonb_array_length(after) AS a, reason FROM use_schedule_changes WHERE kind = 'rebuild'",
        ),
      ).toEqual([{ b: 52, a: 52, reason: "The closing date changed." }]);
      expect(await saveDraft(y1, year(1), schedule(year(1)), v + 1)).toBe("draft");
      expect(await publish(y1, v + 2)).toBe("published");
    });
    it("a sold share: the place gets the new Owner, everyone else keeps theirs", async () => {
      await pg.query(
        "UPDATE cap_table_entries SET buyer_account_id = $1 WHERE property_id = $2 AND share_number = 1",
        [ACCOUNT(10), HOME],
      );
      expect(
        await refusal(
          setPlaces(
            places([10, 3, 2, 4, 5, 6, 7, 8].map(ACCOUNT)).map((p) =>
              p.place_number === 2
                ? { ...p, share_number: 3 }
                : p.place_number === 3
                  ? { ...p, share_number: 2 }
                  : p,
            ),
          ),
        ),
      ).toContain("order is fixed");
      expect((await setPlaces(places([10, 2, 3, 4, 5, 6, 7, 8].map(ACCOUNT))))[0]!.r).toBe(1);
      expect(
        await rows(
          "SELECT owner_key FROM use_schedule_places WHERE place_number = 1 AND valid_to IS NULL",
        ),
      ).toEqual([{ owner_key: ACCOUNT(10) }]);
    });
    it("year 2: the order turns by one place, and needs year 1 published", async () => {
      await setClock(pg, "2028-02-28T07:00:00Z");
      y2 = await setWindow(year(2), "2028-02-28T07:00:00Z", "2028-03-20T06:00:00Z");
      expect(await open(y2)).toBe("opened");
      expect((await statusOf(y2)).selection_order).toEqual([2, 3, 4, 5, 6, 7, 8, 1]);
      expect(
        await refusal(
          saveDraft(
            y1,
            year(1, "2027-04-05"),
            schedule(year(1, "2027-04-05")),
            (await statusOf(y1)).draft_version,
          ),
        ),
      ).toContain("recorded exchange");
      const y3 = await setWindow(year(3), "2028-02-28T07:00:00Z", "2028-03-20T06:00:00Z");
      expect(await refusal(open(y3))).toContain("year before");
    });
  });

  it("everything goes with the home, and the functions are the server's", async () => {
    for (const f of [
      "set_use_schedule_places(NULL, NULL, NULL, NULL)",
      "open_use_schedule_window(NULL, NULL)",
      "publish_use_schedule(NULL, NULL, NULL, NULL)",
      "change_published_weeks(NULL, NULL, NULL, NULL, NULL)",
      "use_schedule_problems(NULL)",
    ])
      expect(await refusal(signedIn(ADMIN, `SELECT ${f}`))).toContain("permission denied");
    await pg.query("DELETE FROM properties WHERE id = $1", [HOME]);
    expect((await rows("SELECT count(*)::int AS n FROM use_schedule_weeks"))[0]!.n).toBe(0);
  });
});
