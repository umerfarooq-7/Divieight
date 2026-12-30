/** The Administrator's page: settings that block, the review of a draft, exchanging two weeks, publishing once, and the overview of all homes. */
import { beforeAll, beforeEach, describe, expect, it } from "vitest";
import { PGLITE_AVAILABLE, type Db } from "./helpers/fresh-db";
import {
  ACCOUNT,
  ADMIN,
  HOME,
  LOGIN,
  SELLER,
  resetUseScheduleDb,
  serverClient,
  setClock,
  useScheduleDb,
} from "./helpers/use-schedule-pg";
import { checkSchedule, exchangeWeeks, type Week } from "@/lib/use-schedule/check";
import type { HolidayKey } from "@/lib/use-schedule/dates";
import {
  adminPage,
  exchangeDraftWeeks,
  overview,
  publishYear,
  reviewYear,
  setWindow,
} from "@/lib/use-schedule-admin.server";
import { saveMyList, saveSettings } from "@/lib/use-schedule.server";
import { runUseScheduleSweep } from "@/lib/use-schedule-run.server";
import {
  exchangeDraftUseWeeks,
  getUseScheduleAdmin,
  getUseScheduleOverview,
  getUseYearReview,
  publishUseYear,
} from "@/lib/use-schedule.functions";

describe.skipIf(!PGLITE_AVAILABLE)("the Administrator", () => {
  let pg: Db;
  let db: ReturnType<typeof serverClient>;
  const rows = async (sql: string, params: unknown[] = []) =>
    (await pg.query(sql, params)).rows as Array<Record<string, any>>;
  const refusal = (p: Promise<unknown>) =>
    p.then(
      () => "allowed",
      (e: Error) => e.message,
    );
  const at = async (iso: string) => {
    await setClock(pg, iso);
    return new Date(iso);
  };
  const run = async (iso: string) => runUseScheduleSweep(db, await at(iso));
  const OPEN = "2027-03-02T07:00:00Z";
  const CLOSE = "2027-03-20T06:00:00Z";
  const AFTER = new Date("2027-03-20T07:00:00Z");
  const kinds = async (iso: string) => (await overview(db, new Date(iso))).map((i) => i.kind);
  const yearId = async () =>
    (
      await rows(
        "SELECT id FROM use_schedule_years WHERE property_id = $1 ORDER BY year_number DESC LIMIT 1",
        [HOME],
      )
    )[0]!.id as string;
  /** Opens and closes year 1. `lists` by place number. */
  async function draft(lists: Record<number, [string, HolidayKey[]]> = {}) {
    await saveSettings(db, ADMIN, HOME, {
      springDate: "04-15",
      fallDate: "10-15",
      timeZone: "America/Denver",
    });
    const now = await at(OPEN);
    const { yearId: id } = await setWindow(
      db,
      ADMIN,
      HOME,
      { number: 1, opensAt: OPEN, closesAt: CLOSE },
      now,
    );
    for (const [place, [login, ranking]] of Object.entries(lists))
      await saveMyList(db, login, { yearId: id, placeNumber: Number(place), ranking });
    await run(CLOSE);
    return reviewYear(db, id, AFTER);
  }
  /** One seller with the first two places; the two holidays left for the second are both next to another week of theirs. */
  async function flagged() {
    await rows(
      "UPDATE cap_table_entries SET holder_type = 'retained_seller', buyer_account_id = NULL, seller_id = $2 WHERE property_id = $1 AND share_number IN (1, 2)",
      [HOME, SELLER],
    );
    await rows(
      "INSERT INTO property_priority_ranks (property_id, seller_id, ranked_at) VALUES ($1, $2, '2026-12-01T00:00:00Z')",
      [HOME, SELLER],
    );
    const others: HolidayKey[] = [
      "presidents",
      "independence",
      "thanksgiving",
      "mlk",
      "memorial",
      "labor",
    ];
    return draft(Object.fromEntries(others.map((h, i) => [i + 1, [LOGIN(i + 3), [h]]])));
  }

  beforeAll(async () => {
    pg = await useScheduleDb();
    db = serverClient(pg);
  }, 60_000);
  beforeEach(async () => {
    await resetUseScheduleDb(pg);
    await at("2027-03-01T12:00:00Z");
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
  });

  it("settings: blocked with the reasons, then ready", async () => {
    const before = await adminPage(db, HOME);
    expect(before.next).toEqual({
      number: 1,
      problems: [
        "The spring off-season date is missing.",
        "The fall off-season date is missing.",
        "The time zone is missing.",
      ],
    });
    expect((await overview(db, new Date("2027-03-01T12:00:00Z")))[0]).toMatchObject({
      kind: "blocked",
      text: expect.stringContaining("The time zone is missing."),
    });
    await saveSettings(db, ADMIN, HOME, {
      springDate: "04-15",
      fallDate: "10-15",
      timeZone: "America/Denver",
    });
    const after = await adminPage(db, HOME);
    expect(after.next.problems).toEqual([]);
    expect(after.names[ACCOUNT(1)]).toBe("Person 1 & Partner 1");
    expect(after.history[0]).toMatchObject({
      what: "Settings saved",
      by: `Administrator ${ADMIN.slice(0, 8)}`,
    });
    expect((await overview(db))[0]!.text).toBe("Use year 1: set the first selection window.");
  });

  it("while the window is open nobody sees a list, only who has sent one; more time is told to every Owner", async () => {
    await saveSettings(db, ADMIN, HOME, {
      springDate: "04-15",
      fallDate: "10-15",
      timeZone: "America/Denver",
    });
    const now = await at(OPEN);
    const { yearId: id, opened } = await setWindow(
      db,
      ADMIN,
      HOME,
      { number: 1, opensAt: OPEN, closesAt: "2027-03-15T06:00:00Z" },
      now,
    );
    expect(opened).toBe(true);
    await saveMyList(db, LOGIN(1), { yearId: id, placeNumber: 1, ranking: ["christmas"] });
    const view = await reviewYear(db, id, now);
    expect(view.listsOpen).toBe(false);
    expect(view.places.every((p) => p.listed === null)).toBe(true);
    expect(JSON.stringify([view, await adminPage(db, HOME)])).not.toContain('"christmas"');
    expect(
      (await adminPage(db, HOME)).places.filter((p) => p.submitted).map((p) => p.place_number),
    ).toEqual([1]);
    expect(await kinds(OPEN)).toEqual(["open"]);
    await setWindow(db, ADMIN, HOME, { number: 1, opensAt: OPEN, closesAt: CLOSE }, now);
    expect(
      (
        await rows(
          "SELECT message FROM notifications WHERE seller_id = $1 AND message LIKE 'You now have%'",
          [LOGIN(4)],
        )
      ).length,
    ).toBe(1);
    expect(
      await refusal(
        setWindow(
          db,
          ADMIN,
          HOME,
          { number: 1, opensAt: OPEN, closesAt: "2027-03-10T06:00:00Z" },
          now,
        ),
      ),
    ).toContain("only be moved later");
  });

  it("a normal draft: every check passes, and two admins publishing together publish and tell once", async () => {
    const view = await draft({ 3: [LOGIN(3), ["labor", "christmas"]] });
    expect(view.status).toBe("draft");
    expect(checkSchedule(view.weeks, view.previousOwner, view.setAside)).toEqual({
      checks: expect.not.arrayContaining([expect.objectContaining({ passed: false })]),
      reasons: [],
    });
    expect(view.places[2]).toMatchObject({
      listed: ["labor", "christmas"],
      choice: expect.any(Number),
    });
    expect(view.places[4]).toMatchObject({ listed: null, choice: null });
    expect(await kinds("2027-03-20T07:00:00Z")).toEqual(["review"]);
    expect(await kinds("2027-03-24T07:00:00Z")).toEqual(["overdue"]);
    // Reading and trying never save.
    exchangeWeeks(view.weeks, 5, 6);
    expect((await reviewYear(db, view.id, AFTER)).version).toBe(view.version);
    const results = await Promise.all([
      publishYear(db, ADMIN, { yearId: view.id, version: view.version }, AFTER),
      publishYear(db, ADMIN, { yearId: view.id, version: view.version }, AFTER),
    ]);
    expect(results.map((r) => r.result).sort()).toEqual(["already", "published"]);
    expect(results.map((r) => r.told).sort()).toEqual([0, 8]);
    expect(
      await rows("SELECT count(*)::int AS n FROM notifications WHERE message LIKE '%is ready.'"),
    ).toEqual([{ n: 16 }]); // two people on each account
    expect(
      (await adminPage(db, HOME)).history.filter((h) => h.what === "Schedule published"),
    ).toHaveLength(1);
    expect(
      await refusal(
        exchangeDraftWeeks(db, ADMIN, {
          yearId: view.id,
          version: view.version,
          weekA: 5,
          weekB: 6,
          reason: "x",
        }),
      ),
    ).toContain("Only a draft");
  });

  it("an exchange: only open weeks of two Owners, with a reason, on the draft the admin has seen", async () => {
    const view = await draft();
    const open = view.weeks.filter((w) => w.kind === "open");
    const holiday = view.weeks.find((w) => w.kind === "holiday")!;
    const [a, b] = [open[0]!, open.find((w) => w.owner !== open[0]!.owner)!];
    const send = (over = {}) =>
      exchangeDraftWeeks(db, ADMIN, {
        yearId: view.id,
        version: view.version,
        weekA: a.number,
        weekB: b.number,
        reason: "Asked",
        ...over,
      });
    expect(await refusal(send({ reason: " " }))).toContain("reason");
    expect(await refusal(send({ weekB: holiday.number }))).toContain("Only two open weeks");
    expect(
      await refusal(send({ weekB: open.find((w) => w !== a && w.owner === a.owner)!.number })),
    ).toContain("same Owner");
    expect(await refusal(send({ version: view.version + 1 }))).toContain("Someone else changed");
    await send();
    const after = await reviewYear(db, view.id, AFTER);
    expect(after.weeks.find((w) => w.number === a.number)!.owner).toBe(b.owner);
    expect(after.log.at(-1)).toMatchObject({ type: "admin_exchange", reason: "Asked" });
    // The page and the server judge the same way.
    expect(after.status).toBe(
      checkSchedule(after.weeks, after.previousOwner, after.setAside).reasons.length
        ? "needs_review"
        : "draft",
    );
    expect(
      await refusal(publishYear(db, ADMIN, { yearId: view.id, version: view.version })),
    ).toContain("Someone else changed");
  });

  it("an exchange that breaks a rule is shown before saving, keeps the draft in review, and another one repairs it", async () => {
    const view = await draft();
    const open = view.weeks.filter((w) => w.kind === "open");
    const judged = (weeks: Week[]) => checkSchedule(weeks, view.previousOwner, view.setAside);
    const [a, b] = open
      .flatMap((x) => open.filter((y) => y.owner !== x.owner).map((y) => [x, y] as const))
      .find(([x, y]) =>
        judged(exchangeWeeks(view.weeks, x.number, y.number)).reasons.some(
          (r) => r.rule === "back_to_back",
        ),
      )!;
    expect(
      judged(exchangeWeeks(view.weeks, a.number, b.number)).checks.find(
        (c) => c.label === "Nobody has two weeks in a row",
      )!.passed,
    ).toBe(false);
    const swap = { yearId: view.id, weekA: a.number, weekB: b.number, reason: "Test" };
    expect((await exchangeDraftWeeks(db, ADMIN, { ...swap, version: view.version })).status).toBe(
      "needs_review",
    );
    expect(
      await refusal(publishYear(db, ADMIN, { yearId: view.id, version: view.version + 1 })),
    ).toContain("written reason");
    expect(
      (await exchangeDraftWeeks(db, ADMIN, { ...swap, version: view.version + 1 })).status,
    ).toBe("draft");
    expect(
      (await publishYear(db, ADMIN, { yearId: view.id, version: view.version + 2 }, AFTER)).result,
    ).toBe("published");
  });

  it("a rule that can't be met: published only with a written reason, which stays on the page", async () => {
    const view = await flagged();
    expect(view.status).toBe("needs_review");
    const broken = checkSchedule(view.weeks, view.previousOwner, view.setAside).reasons;
    expect(broken.map((r) => view.names[r.owner!])).toContain("Sam Seller");
    expect(
      await refusal(publishYear(db, ADMIN, { yearId: view.id, version: view.version })),
    ).toContain("written reason");
    expect(
      await publishYear(
        db,
        ADMIN,
        { yearId: view.id, version: view.version, problemReason: "Both Owners agreed." },
        AFTER,
      ),
    ).toMatchObject({ result: "published" });
    expect((await reviewYear(db, view.id, AFTER)).problemReason).toBe("Both Owners agreed.");
  });

  it("year 2: the window opens by itself; by hand only when that is overdue", async () => {
    const view = await draft();
    await publishYear(db, ADMIN, { yearId: view.id, version: view.version }, AFTER);
    await rows(
      "UPDATE properties SET deed_recorded_at = '2027-03-31T20:00:00Z', listing_status = 'active' WHERE id = $1",
      [HOME],
    );
    expect((await adminPage(db, HOME)).automatic).toEqual({
      opensAt: "2028-02-28T07:00:00.000Z",
      closesAt: "2028-03-20T06:00:00.000Z",
    });
    const window = { number: 2, opensAt: "", closesAt: "2028-03-29T06:00:00Z" };
    expect(
      await refusal(setWindow(db, ADMIN, HOME, window, await at("2028-02-01T07:00:00Z"))),
    ).toContain("opens by itself on");
    expect(
      await setWindow(db, ADMIN, HOME, window, await at("2028-03-15T18:00:00Z")),
    ).toMatchObject({ opened: true });
    expect(await yearId()).not.toBe(view.id);
  });
});

describe("the callable functions", () => {
  it("are for admins", async () => {
    const calls = [
      () => getUseScheduleAdmin({ data: { propertyId: "p" } }),
      () => getUseYearReview({ data: { yearId: "y" } }),
      () =>
        exchangeDraftUseWeeks({
          data: { yearId: "y", version: 1, weekA: 1, weekB: 2, reason: "r" },
        }),
      () => publishUseYear({ data: { yearId: "y", version: 1 } }),
      () => getUseScheduleOverview(),
    ];
    for (const call of calls) await expect(call()).rejects.toThrow("Not authorized");
  });
});
