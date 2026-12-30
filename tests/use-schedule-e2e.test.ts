/** The whole calendar from the accepted offer to use year 3, with a clock the test sets: the example of Exhibit C.11, then the harder homes. */
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { PGLITE_AVAILABLE, type Db } from "./helpers/fresh-db";
import {
  ACCOUNT,
  ADMIN,
  HOME,
  LOGIN,
  SECOND_LOGIN,
  SELLER,
  resetUseScheduleDb,
  serverClient,
  setClock,
  useScheduleDb,
} from "./helpers/use-schedule-pg";
import { overview, publishYear, reviewYear, setWindow } from "@/lib/use-schedule-admin.server";
import {
  answerExchange,
  askExchange,
  finishTransfer,
  recordExchange,
} from "@/lib/use-schedule-exchange.server";
import { ownerSchedule } from "@/lib/use-schedule-owner.server";
import { runUseScheduleSweep } from "@/lib/use-schedule-run.server";
import { mySelection, noteClosingDate, saveMyList, saveSettings } from "@/lib/use-schedule.server";
import { seasonOf } from "@/lib/use-schedule/allocate";
import type { HolidayKey } from "@/lib/use-schedule/dates";

const mail = vi.hoisted(() => ({ sent: [] as Array<{ to: string; subject: string }> }));
vi.mock("@/lib/mailer.server", async (original) => ({
  ...(await original<object>()),
  sendMail: async (m: { to: string; subject: string }) => {
    mail.sent.push(m);
    return true;
  },
}));

/** Every Owner of the client's sample ranks the holidays like this. */
const LIST: HolidayKey[] = [
  "christmas",
  "new_years",
  "presidents",
  "independence",
  "thanksgiving",
  "mlk",
  "memorial",
  "labor",
];
/** The client's sample, as in prompt B2 and tests/use-schedule-allocate.test.ts. Not to be changed to make a test pass. */
const SAMPLE = [
  "ABMCDMEFGHGABDCDEFGHABHCDEFGMHAMBECDEFABGFHACBCDEFGH",
  "BCDMEFMGHAHBCEDEFGHABCADEFGHAMBCMFDEFGBCHGABDCDEFGHA",
  "CDEMMFMGAHABCFDEFGHABCBDEFGHAMBCMGDEFGCDHAHBCDEFEGHAB",
  "DEMFGMHBABCDGEFGHABCDCEFGHABMCDMEHFGHDEABACDEFGFHABC",
  "EFMGHMACBCDEFHGHABCDEDFGHABCMDEMFAGHAEFBCBDEFGHGABCD",
  "FGMHAMBCDEDFGAHABCDEFGEHABCDMEFMGBHABCFGDCEFHGHABCDE",
  "GHMABMCDEFEGHBABCDEFGHFABCDEFMGHMCABCDGHEDFGAHABCDEF",
  "HABMCDMEFGFHACBCDEFGHAGBCDEFGMHAMDBCDEHAFEGHBABCDEFG",
];

/** The days the windows of use years 2 to 8 open. */
const OPENS = [
  "2028-02-28",
  "2029-02-26",
  "2030-03-04",
  "2031-03-03",
  "2032-03-01",
  "2033-02-28",
  "2034-02-27",
];

/** With 7 May as the spring date, the second set-aside week is the one of Memorial Day, unless the home closes after it. */
const BAD = { springDate: "05-07", closing: "2027-05-20", good: "2027-05-28" };

describe.skipIf(!PGLITE_AVAILABLE)("the whole calendar", () => {
  let pg: Db;
  let db: ReturnType<typeof serverClient>;
  type Week = {
    id: string;
    week_number: number;
    start_date: string;
    kind: string;
    holiday: HolidayKey | null;
    place_number: number | null;
    owner_key: string | null;
  };
  const rows = async <T = Record<string, any>>(sql: string, params: unknown[] = []) =>
    (await pg.query(sql, params)).rows as T[];
  const at = async (iso: string) => {
    await setClock(pg, iso);
    return new Date(iso);
  };
  const run = async (iso: string) => {
    const r = await runUseScheduleSweep(db, await at(iso));
    expect(r.failed).toEqual([]);
    return r;
  };
  const year = async (n: number) =>
    (
      await rows("SELECT * FROM use_schedule_years WHERE property_id = $1 AND year_number = $2", [
        HOME,
        n,
      ])
    )[0];
  const weeks = async (n: number) =>
    rows<Week>("SELECT * FROM use_schedule_weeks WHERE year_id = $1 ORDER BY week_number", [
      (await year(n))!.id,
    ]);
  /** One letter per week for its place: A is place 1. M is set aside. */
  const letters = async (n: number) =>
    (await weeks(n)).map((w) => (w.place_number ? "ABCDEFGH"[w.place_number - 1] : "M")).join("");
  const holidays = async (n: number) =>
    Object.fromEntries(
      (await weeks(n)).flatMap((w) =>
        w.kind === "holiday" ? [["ABCDEFGH"[w.place_number! - 1]!, w.holiday!]] : [],
      ),
    );
  const told = async (login: string, text: string) =>
    (
      await rows("SELECT message FROM notifications WHERE seller_id = $1 AND message LIKE $2", [
        login,
        `%${text}%`,
      ])
    ).length;
  const rank = async (login: string, n: number, ranking: HolidayKey[], which = 0) => {
    const mine = (await mySelection(db, login, HOME))!;
    await saveMyList(db, login, {
      yearId: (await year(n))!.id,
      placeNumber: mine.places[which]!.placeNumber,
      ranking,
    });
  };
  const publish = async (n: number, iso: string) => {
    const now = await at(iso);
    const draft = (await reviewYear(db, (await year(n))!.id, now))!;
    expect(draft.status).toBe("draft");
    await publishYear(db, ADMIN, { yearId: draft.id, version: draft.version }, now);
  };
  /** C.3 to C.8 for a year in the database, checked here without the code's own check. */
  const rulesHold = async (n: number) => {
    const all = await weeks(n);
    const previous = n > 1 ? (await weeks(n - 1)).at(-1)!.owner_key : null;
    all.forEach((w, i) => {
      const before = i ? all[i - 1]!.owner_key : previous;
      if (w.owner_key) expect([w.start_date, w.owner_key]).not.toEqual([w.start_date, before]);
      expect(new Date(`${w.start_date}T12:00:00Z`).getUTCDay()).toBe(5);
      expect(w.owner_key === null).toBe(w.kind === "set_aside");
    });
    for (let p = 1; p <= 8; p++) {
      const own = all.filter((w) => w.place_number === p);
      expect(own.filter((w) => w.kind === "holiday")).toHaveLength(1);
      expect(own.filter((w) => w.kind === "open")).toHaveLength(5);
    }
    for (const owner of new Set(all.flatMap((w) => w.owner_key ?? [])))
      expect(
        new Set(all.filter((w) => w.owner_key === owner).map((w) => seasonOf(w.start_date))).size,
      ).toBe(4);
  };
  const accepted = () =>
    rows(
      "INSERT INTO authorization_requests (property_id, status, action_type) VALUES ($1, 'authorized', 'final_repa_acceptance')",
      [HOME],
    );
  const settings = (more: object = {}) =>
    saveSettings(db, ADMIN, HOME, {
      springDate: "04-15",
      fallDate: "10-15",
      timeZone: "America/Denver",
      propertyManagerEmail: "manager@test.local",
      ...more,
    });
  /** The first window: 2 March to the end of 19 March at the home. */
  const firstWindow = async () =>
    setWindow(
      db,
      ADMIN,
      HOME,
      { number: 1, opensAt: "2027-03-02T07:00:00Z", closesAt: "2027-03-20T06:00:00Z" },
      await at("2027-03-01T12:00:00Z"),
    );
  const closed = () =>
    rows(
      "UPDATE properties SET deed_recorded_at = '2027-03-31T20:00:00Z', listing_status = 'active' WHERE id = $1",
      [HOME],
    );

  beforeAll(async () => {
    pg = await useScheduleDb();
    db = serverClient(pg);
  }, 60_000);
  beforeEach(async () => {
    mail.sent.length = 0;
    await resetUseScheduleDb(pg);
    await rows("UPDATE properties SET anticipated_closing_date = '2027-03-31' WHERE id = $1", [
      HOME,
    ]);
    // A to H, highest Priority Rank first.
    for (let n = 1; n <= 8; n++)
      await rows(
        "INSERT INTO property_priority_ranks (property_id, buyer_account_id, ranked_at) VALUES ($1, $2, $3)",
        [HOME, ACCOUNT(n), `2026-10-${10 + n}T10:00:00Z`],
      );
  });

  it("the example of C.11: three use years, a sale and an exchange", async () => {
    // a. Nothing opens before the offer is accepted and the dates are entered.
    await expect(firstWindow()).rejects.toThrow(/off-season date is missing/);
    await settings();
    await expect(firstWindow()).rejects.toThrow(/offer has not been accepted/);
    await accepted();
    await firstWindow();
    await run("2027-03-02T07:00:00Z");
    for (let n = 1; n <= 8; n++) {
      expect(await told(LOGIN(n), "Rank your holidays for")).toBe(1);
      expect(await told(SECOND_LOGIN(n), "Rank your holidays for")).toBe(1);
      await rank(LOGIN(n), 1, LIST);
    }
    await run("2027-03-20T06:00:00Z");
    expect(await letters(1)).toBe(SAMPLE[0]);
    expect((await weeks(1)).filter((w) => w.kind === "set_aside").map((w) => w.start_date)).toEqual(
      ["2027-04-16", "2027-05-07", "2027-10-15", "2027-11-05"],
    );
    // Held for the Administrator: no Owner sees it before a person publishes it.
    expect((await ownerSchedule(db, LOGIN(1), HOME)).years).toEqual([]);
    expect((await overview(db, new Date("2027-03-20T07:00:00Z"))).map((i) => i.kind)).toContain(
      "review",
    );
    await publish(1, "2027-03-20T18:00:00Z");
    await rulesHold(1);
    const buyer = await ownerSchedule(db, LOGIN(1), HOME);
    expect(buyer.years[0]!.weeks).toHaveLength(52);
    expect(buyer.years[0]!.weeks.filter((w) => w.mine)).toHaveLength(6);
    expect(mail.sent.map((m) => m.to)).toContain("manager@test.local");
    await closed();
    await run("2027-04-01T12:00:00Z");
    expect((await year(1))!.start_date).toBe("2027-04-02");

    // b. Year 2 opens by itself. C and E send nothing.
    await run("2028-02-28T06:45:00Z");
    expect(await year(2)).toBeUndefined();
    await run("2028-02-28T07:00:00Z");
    const second = (await year(2))!;
    expect(second).toMatchObject({ status: "window_open", start_date: "2028-03-31" });
    expect(second.selection_order).toEqual([2, 3, 4, 5, 6, 7, 8, 1]);
    // 21 full days: to the end of 19 March at the home.
    expect(new Date(second.window_closes_at).toISOString()).toBe("2028-03-20T06:00:00.000Z");
    for (const n of [1, 2, 4, 6, 7, 8]) await rank(LOGIN(n), 2, LIST);
    await run("2028-03-17T06:15:00Z");
    for (let n = 1; n <= 8; n++)
      expect(await told(LOGIN(n), "Without a list, you get")).toBe(n === 3 || n === 5 ? 1 : 0);
    await run("2028-03-20T06:00:00Z");
    expect(await holidays(2)).toEqual({
      B: "christmas",
      C: "memorial",
      D: "new_years",
      E: "independence",
      F: "presidents",
      G: "thanksgiving",
      H: "mlk",
      A: "labor",
    });
    await publish(2, "2028-03-20T18:00:00Z");
    await rulesHold(2);

    // c. A sells in the summer. The week that is running stays with A.
    const own = (await weeks(2)).filter((w) => w.owner_key === ACCOUNT(1));
    const running = own[1]!;
    await rows(
      "UPDATE cap_table_entries SET buyer_account_id = $1 WHERE property_id = $2 AND buyer_account_id = $3",
      [ACCOUNT(10), HOME, ACCOUNT(1)],
    );
    await finishTransfer(db, HOME, ADMIN, await at(`${running.start_date}T23:00:00Z`));
    const after = await weeks(2);
    expect(after.filter((w) => w.owner_key === ACCOUNT(1)).map((w) => w.id)).toEqual(
      own.slice(0, 2).map((w) => w.id),
    );
    expect(after.filter((w) => w.owner_key === ACCOUNT(10)).map((w) => w.id)).toEqual(
      own.slice(2).map((w) => w.id),
    );
    expect((await ownerSchedule(db, LOGIN(1), HOME)).allowed).toBe(false);

    // d. B gives a week for one of G.
    const later = (owner: string) =>
      after.filter(
        (w) => w.owner_key === owner && w.kind === "open" && w.start_date > "2028-09-01",
      );
    const [b, g] = [later(ACCOUNT(2))[0]!, later(ACCOUNT(7))[0]!];
    const now = await at("2028-08-20T12:00:00Z");
    const { id } = await askExchange(
      db,
      LOGIN(2),
      { propertyId: HOME, weekId: b.id, otherWeekId: g.id, toPlace: null, note: null },
      now,
    );
    await answerExchange(db, LOGIN(7), { id, answer: "agreed" }, now);
    await recordExchange(db, ADMIN, { propertyId: HOME, id, confirmation: null }, now);
    const seen = (await ownerSchedule(db, LOGIN(4), HOME)).years.find((y) => y.number === 2)!;
    expect(seen.weeks.find((w) => w.id === b.id)!.owner).toBe("Person 7 & Partner 7");
    expect(seen.weeks.find((w) => w.id === g.id)!.owner).toBe("Person 2 & Partner 2");

    // e. Year 3: 53 weeks, five set aside, and the new Owner on the place of A.
    await run("2029-02-27T07:00:00Z");
    const third = (await year(3))!;
    expect(third).toMatchObject({ status: "window_open", start_date: "2029-03-30" });
    expect(third.selection_order).toEqual([3, 4, 5, 6, 7, 8, 1, 2]);
    for (const n of [2, 3, 4, 5, 6, 7, 8, 10]) await rank(LOGIN(n), 3, LIST);
    await run(new Date(third.window_closes_at).toISOString());
    const all = await weeks(3);
    expect(all).toHaveLength(53);
    expect(all.filter((w) => w.kind === "set_aside").map((w) => w.start_date)).toEqual([
      "2029-04-20",
      "2029-04-27",
      "2029-05-11",
      "2029-10-19",
      "2029-11-09",
    ]);
    expect(all.filter((w) => w.owner_key === ACCOUNT(10))).toHaveLength(6);
    expect(all.filter((w) => w.owner_key === ACCOUNT(1))).toHaveLength(0);
    await publish(3, new Date(Date.parse(third.window_closes_at) + 3_600_000).toISOString());
    await rulesHold(3);
  }, 90_000);

  it("eight use years with every list sent are the client's sample, week for week", async () => {
    await settings();
    await accepted();
    await firstWindow();
    await run("2027-03-02T07:00:00Z");
    for (let n = 1; n <= 8; n++) {
      if (n > 1) {
        // The window opens by itself: not the day before, but on its day.
        const opens = Date.parse(`${OPENS[n - 2]}T07:00:00Z`);
        await run(new Date(opens - 86_400_000).toISOString());
        expect(await year(n)).toBeUndefined();
        await run(new Date(opens).toISOString());
        expect((await year(n))!.status).toBe("window_open");
        await rulesHold(n - 1);
      }
      for (let o = 1; o <= 8; o++) await rank(LOGIN(o), n, LIST);
      const closes = Date.parse((await year(n))!.window_closes_at);
      await run(new Date(closes).toISOString());
      expect([n, await letters(n)]).toEqual([n, SAMPLE[n - 1]]);
      await publish(n, new Date(closes + 3_600_000).toISOString());
      if (n === 1) await closed();
    }
  }, 240_000);

  it("a Hybrid Exit seller with two shares: two places by rank, twelve weeks, never two in a row", async () => {
    await rows(
      "UPDATE cap_table_entries SET holder_type = 'retained_seller', buyer_account_id = NULL, seller_id = $2 WHERE property_id = $1 AND share_number IN (1, 2)",
      [HOME, SELLER],
    );
    await rows(
      "UPDATE properties SET exit_type = 'hybrid_exit', retained_shares = 2 WHERE id = $1",
      [HOME],
    );
    await rows(
      "INSERT INTO property_priority_ranks (property_id, seller_id, ranked_at) VALUES ($1, $2, '2026-10-14T12:00:00Z')",
      [HOME, SELLER],
    );
    await settings();
    await accepted();
    await firstWindow();
    await run("2027-03-02T07:00:00Z");
    const places = (await mySelection(db, SELLER, HOME))!.places;
    expect(places.map((p) => p.position)).toEqual([3, 4]);
    await rank(LOGIN(3), 1, ["labor"]);
    await rank(LOGIN(4), 1, ["memorial"]);
    await rank(SELLER, 1, LIST, 0);
    await rank(SELLER, 1, LIST, 1);
    await run("2027-03-20T06:00:00Z");
    const mine = (await weeks(1)).filter((w) => w.owner_key === `seller:${SELLER}`);
    expect(mine).toHaveLength(12);
    // Christmas, and then not New Year's, which would be the next week.
    expect(mine.flatMap((w) => w.holiday ?? []).sort()).toEqual(["christmas", "presidents"]);
    await publish(1, "2027-03-20T18:00:00Z");
    await rulesHold(1);
    expect(
      (await ownerSchedule(db, SELLER, HOME)).years[0]!.weeks.filter((w) => w.mine),
    ).toHaveLength(12);
  }, 60_000);

  it("a Buyer Account of two people: one list, either login, the last save counts, both are told", async () => {
    await settings();
    await accepted();
    await firstWindow();
    await run("2027-03-02T07:00:00Z");
    await rank(LOGIN(3), 1, ["christmas"]);
    await rank(SECOND_LOGIN(3), 1, ["thanksgiving"]);
    expect((await mySelection(db, LOGIN(3), HOME))!.places[0]!.ranking).toEqual(["thanksgiving"]);
    await run("2027-03-20T06:00:00Z");
    expect((await holidays(1)).C).toBe("thanksgiving");
    await publish(1, "2027-03-20T18:00:00Z");
    for (const login of [LOGIN(3), SECOND_LOGIN(3)]) {
      expect(await told(login, "is ready.")).toBe(1);
      expect(
        (await ownerSchedule(db, login, HOME)).years[0]!.weeks.filter((w) => w.mine),
      ).toHaveLength(6);
    }
  }, 60_000);

  it("a closing date that moves after the draft: the same lists on the new dates, published again by a person", async () => {
    await settings();
    await accepted();
    await firstWindow();
    await run("2027-03-02T07:00:00Z");
    for (let n = 1; n <= 8; n++) await rank(LOGIN(n), 1, LIST);
    await run("2027-03-20T06:00:00Z");
    await rows("UPDATE properties SET anticipated_closing_date = '2027-04-08' WHERE id = $1", [
      HOME,
    ]);
    await noteClosingDate(db, HOME);
    expect(await year(1)).toMatchObject({ status: "draft", start_date: "2027-04-09" });
    expect((await holidays(1)).A).toBe("christmas");
    expect(await told(ADMIN, "A new draft was made from the same holiday lists")).toBe(1);
    await publish(1, "2027-03-21T18:00:00Z");
    await rulesHold(1);
  }, 60_000);

  it("a closing date that puts a set-aside week on a holiday: nothing opens, and the Administrator reads why", async () => {
    await settings({ springDate: BAD.springDate });
    await accepted();
    await rows("UPDATE properties SET anticipated_closing_date = $2 WHERE id = $1", [
      HOME,
      BAD.closing,
    ]);
    await noteClosingDate(db, HOME);
    await expect(firstWindow()).rejects.toThrow(/lands on Memorial Day/);
    await rows("UPDATE properties SET anticipated_closing_date = $2 WHERE id = $1", [
      HOME,
      BAD.good,
    ]);
    await noteClosingDate(db, HOME);
    await firstWindow();
    await run("2027-03-02T07:00:00Z");
    // It moves back to the bad date after the draft: the draft waits for a decision and can't go out as it is.
    await run("2027-03-20T06:00:00Z");
    expect((await year(1))!.status).toBe("draft");
    await rows("UPDATE properties SET anticipated_closing_date = $2 WHERE id = $1", [
      HOME,
      BAD.closing,
    ]);
    await run("2027-03-20T07:00:00Z");
    expect((await year(1))!.status).toBe("needs_review");
    expect(await told(ADMIN, "lands on Memorial Day")).toBeGreaterThan(0);
    const draft = (await reviewYear(db, (await year(1))!.id))!;
    await expect(
      publishYear(db, ADMIN, { yearId: draft.id, version: draft.version, problemReason: "Anyway" }),
    ).rejects.toThrow();
    expect((await ownerSchedule(db, LOGIN(1), HOME)).years).toEqual([]);
  }, 60_000);
});
