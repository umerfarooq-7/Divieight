/** Published weeks that change hands (Exhibit C.10): exchanges and gifts between Owners, and the weeks of a share that was sold. */
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { createElement } from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { renderToStaticMarkup } from "react-dom/server";
import { UseScheduleExchanges } from "@/components/admin/UseScheduleExchanges";
import { PublishedScheduleView } from "@/components/PublishedSchedule";
import { PGLITE_AVAILABLE, type Db } from "./helpers/fresh-db";
import {
  ACCOUNT,
  ADMIN,
  HOME,
  LOGIN,
  SECOND_LOGIN,
  USE_SCHEDULE_EXCHANGES_SQL,
  as,
  resetUseScheduleDb,
  serverClient,
  setClock,
  useScheduleDb,
} from "./helpers/use-schedule-pg";
import { adminPage, publishYear, reviewYear, setWindow } from "@/lib/use-schedule-admin.server";
import {
  answerExchange,
  askExchange,
  finishTransfer,
  recordExchange,
} from "@/lib/use-schedule-exchange.server";
import { ownerSchedule } from "@/lib/use-schedule-owner.server";
import { runUseScheduleSweep } from "@/lib/use-schedule-run.server";
import { loadPlaces, mySelection, saveMyList, saveSettings } from "@/lib/use-schedule.server";
import { weeksInARow } from "@/lib/use-schedule/check";

const mail = vi.hoisted(() => ({
  sent: [] as Array<{ to: string; subject: string; text?: string }>,
}));
vi.mock("@/lib/mailer.server", async (original) => ({
  ...(await original<object>()),
  sendMail: async (m: { to: string; subject: string; text?: string }) => {
    mail.sent.push(m);
    return true;
  },
}));
const MANAGER = "manager@test.local";

describe("weeks in a row after an exchange", () => {
  const w = (id: string, startDate: string, endDate: string, owner: string) => ({
    id,
    startDate,
    endDate,
    owner,
  });
  const weeks = [
    w("1", "2027-04-02", "2027-04-09", "a"),
    w("2", "2027-04-09", "2027-04-16", "b"),
    w("3", "2027-04-16", "2027-04-23", "c"),
    w("4", "2027-04-23", "2027-04-30", "c"),
  ];
  it("names only the pairs the exchange makes", () => {
    expect(weeksInARow(weeks, { "2": "a" })).toEqual([
      { owner: "a", from: "2027-04-02", to: "2027-04-16" },
    ]);
    expect(weeksInARow(weeks, { "1": "x" })).toEqual([]);
  });
});

describe.skipIf(!PGLITE_AVAILABLE)("a published schedule", () => {
  let pg: Db;
  let db: ReturnType<typeof serverClient>;
  type Week = {
    id: string;
    week_number: number;
    start_date: string;
    owner_key: string;
    place_number: number;
    kind: string;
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
  const NOW = "2027-03-21T12:00:00Z";
  let yearId = "";
  const weeksOf = (owner: string) =>
    rows<Week>("SELECT * FROM use_schedule_weeks WHERE owner_key = $1 ORDER BY start_date", [
      owner,
    ]);
  const allWeeks = () => rows<Week>("SELECT * FROM use_schedule_weeks ORDER BY start_date");
  const messages = async (login: string) =>
    (await rows("SELECT message FROM notifications WHERE seller_id = $1", [login])).map(
      (n) => n.message as string,
    );
  const seasons = async (id: string) => (await reviewYear(db, id))!;
  /** Share n goes to another account, as the Final Sync does it. */
  const sell = (share: number, to: string) =>
    rows(
      "UPDATE cap_table_entries SET buyer_account_id = $1 WHERE property_id = $2 AND share_number = $3",
      [to, HOME, share],
    );
  const publishDraft = async (id: string, iso: string) => {
    const draft = await seasons(id);
    await publishYear(
      db,
      ADMIN,
      {
        yearId: id,
        version: draft.version,
        problemReason: draft.status === "draft" ? null : "No other way.",
      },
      await at(iso),
    );
  };

  beforeAll(async () => {
    pg = await useScheduleDb();
    // It can be run again, and an Owner's history survives that.
    await pg.exec(USE_SCHEDULE_EXCHANGES_SQL);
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
      propertyManagerEmail: MANAGER,
    });
    await setWindow(
      db,
      ADMIN,
      HOME,
      { number: 1, opensAt: "2027-03-02T07:00:00Z", closesAt: "2027-03-20T06:00:00Z" },
      await at("2027-03-01T12:00:00Z"),
    );
    await run("2027-03-02T07:00:00Z");
    await run("2027-03-20T07:00:00Z");
    yearId = (await rows("SELECT id FROM use_schedule_years WHERE property_id = $1", [HOME]))[0]!
      .id;
    await publishDraft(yearId, NOW);
    mail.sent.length = 0;
  });

  it("changes only when both agreed and the Administrator records it; everyone sees it and those concerned are told once", async () => {
    const [mine, theirs] = [(await weeksOf(ACCOUNT(1)))[2]!, (await weeksOf(ACCOUNT(2)))[3]!];
    const now = new Date(NOW);
    const ask = {
      propertyId: HOME,
      weekId: mine.id,
      otherWeekId: theirs.id,
      toPlace: null,
      note: "As we said",
    };
    await expect(askExchange(db, LOGIN(3), ask, now)).rejects.toThrow("not your week");
    // The second person of a Buyer Account can ask too.
    const { id } = await askExchange(db, SECOND_LOGIN(1), ask, now);
    await expect(askExchange(db, LOGIN(1), ask, now)).rejects.toThrow("already asked");
    expect(await weeksOf(ACCOUNT(1))).toHaveLength(6);
    expect((await messages(LOGIN(2))).join()).toMatch(
      /Person 1 & Partner 1 offers you .* Their note: As we said/,
    );
    expect((await messages(ADMIN)).join()).toMatch(/waiting for the other Owner/);

    const record = (confirmation: string | null) =>
      recordExchange(db, ADMIN, { propertyId: HOME, id, confirmation }, now);
    await expect(record(null)).rejects.toThrow("Both Owners have to agree first");
    await expect(answerExchange(db, LOGIN(1), { id, answer: "agreed" }, now)).rejects.toThrow(
      "can't answer",
    );
    await answerExchange(db, LOGIN(2), { id, answer: "agreed" }, now);
    expect((await weeksOf(ACCOUNT(1))).map((w) => w.id)).toContain(mine.id);
    const order = await loadPlaces(db, HOME);
    expect(await record(null)).toEqual({ result: "recorded" });
    expect(await record(null)).toEqual({ result: "already" });

    expect((await weeksOf(ACCOUNT(1))).map((w) => w.id)).toContain(theirs.id);
    expect((await weeksOf(ACCOUNT(2))).map((w) => w.id)).toContain(mine.id);
    expect(await loadPlaces(db, HOME)).toEqual(order);
    const third = await ownerSchedule(db, LOGIN(3), HOME);
    expect(third.years[0]!.weeks.find((w) => w.id === mine.id)!.owner).toBe("Person 2 & Partner 2");
    expect(third.exchanges!.list).toEqual([]);
    expect(JSON.stringify(third)).not.toContain(ACCOUNT(1));

    const [log] = await rows("SELECT * FROM use_schedule_changes WHERE kind = 'exchange'");
    expect(log!.before.map((b: any) => b.owner_key)).toEqual([ACCOUNT(1), ACCOUNT(2)]);
    for (const n of [1, 2])
      expect(
        (await messages(LOGIN(n))).filter((m) => /You now have: .* You no longer have: /.test(m)),
      ).toHaveLength(1);
    expect((await messages(LOGIN(3))).join()).not.toMatch(/now have/);
    const told = mail.sent.filter((m) => m.to === MANAGER);
    expect(told.map((m) => m.subject)).toEqual(["Changed use at 1 Ski Rd, Logan, UT"]);
    expect(told[0]!.text).not.toMatch(/Person|Partner|[Oo]wner|@/);
    const actors = await rows(
      "SELECT actor_type FROM audit_log WHERE action_type LIKE 'use_schedule.exchange_%'",
    );
    expect(actors.map((a) => a.actor_type)).toEqual(["owner", "owner"]);
  });

  it("a request that is declined or withdrawn is over", async () => {
    const [mine, theirs] = [(await weeksOf(ACCOUNT(1)))[2]!, (await weeksOf(ACCOUNT(2)))[3]!];
    const now = new Date(NOW);
    const ask = () =>
      askExchange(
        db,
        LOGIN(1),
        { propertyId: HOME, weekId: mine.id, otherWeekId: theirs.id, toPlace: null, note: null },
        now,
      );
    for (const [answer, login] of [
      ["declined", LOGIN(2)],
      ["withdrawn", LOGIN(1)],
    ] as const) {
      const { id } = await ask();
      await answerExchange(db, login, { id, answer }, now);
      await expect(
        recordExchange(db, ADMIN, { propertyId: HOME, id, confirmation: "By phone" }, now),
      ).rejects.toThrow("already finished");
    }
    expect(await weeksOf(ACCOUNT(1))).toHaveLength(6);
  });

  it("agreed elsewhere: recorded with how it was confirmed, also when it makes weeks in a row; a gift is one way", async () => {
    const now = new Date(NOW);
    const all = await allWeeks();
    // A week of account 2 right after one of account 1.
    const next = all.findIndex(
      (w, i) =>
        w.kind === "open" && w.owner_key !== ACCOUNT(1) && all[i - 1]?.owner_key === ACCOUNT(1),
    );
    const [neighbour, own] = [
      all[next]!,
      (await weeksOf(ACCOUNT(1))).find((w) => w.id !== all[next - 1]!.id && w.kind === "open")!,
    ];
    const input = {
      propertyId: HOME,
      weekId: own.id,
      otherWeekId: neighbour.id,
      to: neighbour.owner_key,
    };
    await expect(recordExchange(db, ADMIN, { ...input, confirmation: " " }, now)).rejects.toThrow(
      "how that was confirmed",
    );
    await expect(
      recordExchange(db, LOGIN(1), { ...input, confirmation: "Email" }, now),
    ).rejects.toThrow("Only the Administrator");
    await recordExchange(db, ADMIN, { ...input, confirmation: "Emails of both" }, now);
    expect((await weeksOf(ACCOUNT(1))).map((w) => w.id)).toEqual(
      expect.arrayContaining([neighbour.id, all[next - 1]!.id]),
    );

    const gift = (await weeksOf(ACCOUNT(3)))[4]!;
    await recordExchange(
      db,
      ADMIN,
      { propertyId: HOME, weekId: gift.id, to: ACCOUNT(4), confirmation: "Call with both" },
      now,
    );
    expect([(await weeksOf(ACCOUNT(3))).length, (await weeksOf(ACCOUNT(4))).length]).toEqual([
      5, 7,
    ]);
    const page = (await adminPage(db, HOME, now)) as any;
    expect(page.exchanges.list.map((e: any) => [e.kind, e.status, e.confirmation])).toEqual([
      ["gift", "recorded", "Call with both"],
      ["exchange", "recorded", "Emails of both"],
    ]);
  });

  it("set-aside weeks, weeks that began, and people outside the home are refused", async () => {
    const now = new Date(NOW);
    const all = await allWeeks();
    const mine = (await weeksOf(ACCOUNT(1)))[0]!;
    const aside = all.find((w) => w.kind === "set_aside")!;
    const record = (weekId: string, otherWeekId: string | null, to: string) =>
      recordExchange(
        db,
        ADMIN,
        { propertyId: HOME, weekId, otherWeekId, to, confirmation: "Both wrote" },
        now,
      );
    await expect(record(mine.id, aside.id, ACCOUNT(2))).rejects.toThrow("set-aside");
    await expect(record(mine.id, null, ACCOUNT(9))).rejects.toThrow("another Owner of this home");
    await expect(record(mine.id, null, ACCOUNT(1))).rejects.toThrow("another Owner of this home");
    await at(`${mine.start_date}T22:00:00Z`); // 4:00 PM at the home
    await expect(record(mine.id, null, ACCOUNT(2))).rejects.toThrow("already begun");
  });

  it("the two Owners and the admin read an exchange; nobody writes one directly", async () => {
    const [mine, theirs] = [(await weeksOf(ACCOUNT(1)))[2]!, (await weeksOf(ACCOUNT(2)))[3]!];
    const { id } = await askExchange(
      db,
      LOGIN(1),
      { propertyId: HOME, weekId: mine.id, otherWeekId: theirs.id, toPlace: null, note: null },
      new Date(NOW),
    );
    const seen = (uid: string) =>
      as(
        pg,
        "authenticated",
        uid,
        async () => (await pg.query("SELECT * FROM use_schedule_exchanges")).rows.length,
      );
    expect([
      await seen(LOGIN(1)),
      await seen(SECOND_LOGIN(2)),
      await seen(LOGIN(3)),
      await seen(ADMIN),
    ]).toEqual([1, 1, 0, 1]);
    for (const role of ["authenticated", "service_role"] as const)
      await expect(
        as(pg, role, LOGIN(1), () =>
          pg.query("UPDATE use_schedule_exchanges SET status = 'agreed'"),
        ),
      ).rejects.toThrow("permission denied");
    await expect(
      as(pg, "authenticated", LOGIN(2), () =>
        pg.query("SELECT answer_use_schedule_exchange($1, 'agreed', $2)", [id, LOGIN(2)]),
      ),
    ).rejects.toThrow("permission denied");
    await expect(rows("DELETE FROM use_schedule_exchanges")).rejects.toThrow("never deleted");
    await rows("DELETE FROM properties WHERE id = $1", [HOME]);
    expect(await rows("SELECT * FROM use_schedule_exchanges")).toEqual([]);
  });

  it("a sale in the middle of the year moves the later weeks and the place; the week in progress stays", async () => {
    const before = await weeksOf(ACCOUNT(1));
    const place = before[0]!.place_number;
    const running = before[2]!;
    const day = await at(`${running.start_date}T23:00:00Z`);
    await sell(1, ACCOUNT(10));
    expect(await finishTransfer(db, HOME, ADMIN, day)).toBe(3);
    expect(await finishTransfer(db, HOME, ADMIN, day)).toBe(0);
    expect((await weeksOf(ACCOUNT(1))).map((w) => w.id)).toEqual(
      before.slice(0, 3).map((w) => w.id),
    );
    expect((await weeksOf(ACCOUNT(10))).map((w) => w.id)).toEqual(before.slice(3).map((w) => w.id));
    expect((await loadPlaces(db, HOME)).find((p) => p.place_number === place)!.owner_key).toBe(
      ACCOUNT(10),
    );
    expect((await ownerSchedule(db, LOGIN(1), HOME)).allowed).toBe(false);
    const fresh = await ownerSchedule(db, LOGIN(10), HOME);
    expect(fresh.years[0]!.weeks.filter((w) => w.mine)).toHaveLength(3);
    expect((await messages(LOGIN(10))).filter((m) => /You now have/.test(m))).toHaveLength(1);
    expect((await messages(ADMIN)).join()).toMatch(
      /3 weeks that have not begun went to the new Owner/,
    );
  });

  it("the scheduled run finishes a sale that stopped halfway, and the next year follows the place", async () => {
    await sell(1, ACCOUNT(10));
    await run("2027-04-01T12:00:00Z");
    expect(await weeksOf(ACCOUNT(1))).toEqual([]);
    expect(await weeksOf(ACCOUNT(10))).toHaveLength(6);

    // The window of year 2: the list of the seller goes with the place, and the new Owner changes it.
    await run("2028-02-28T07:00:00Z");
    const second = (
      await rows("SELECT id, status FROM use_schedule_years WHERE year_number = 2")
    )[0]!;
    expect(second.status).toBe("window_open");
    const list = async (n: number, ranking: string[]) => {
      const now = await at("2028-03-01T12:00:00Z");
      const [p] = (await mySelection(db, LOGIN(n), HOME, now))!.places;
      await saveMyList(db, LOGIN(n), { yearId: second.id, placeNumber: p!.placeNumber, ranking });
      return p!;
    };
    await list(2, ["christmas"]);
    await sell(2, ACCOUNT(9));
    await run("2028-03-02T12:00:00Z");
    expect((await list(9, ["thanksgiving"])).ranking).toEqual(["christmas"]);
    expect(await mySelection(db, LOGIN(2), HOME, new Date("2028-03-02T12:00:00Z"))).toBeNull();

    // A draft that waits for the Administrator goes to the new Owner as well, and can be published.
    await run("2028-03-20T07:00:00Z");
    const mine = () =>
      rows("SELECT 1 FROM use_schedule_weeks WHERE year_id = $1 AND owner_key = $2", [
        second.id,
        ACCOUNT(3),
      ]);
    expect(await mine()).toHaveLength(6);
    await sell(3, ACCOUNT(1));
    await run("2028-03-20T08:00:00Z");
    expect(await mine()).toHaveLength(0);
    await publishDraft(second.id, "2028-03-20T09:00:00Z");
    expect(
      await rows("SELECT 1 FROM use_schedule_weeks WHERE year_id = $1 AND owner_key = $2", [
        second.id,
        ACCOUNT(1),
      ]),
    ).toHaveLength(6);
  });

  it("an Owner who sells one of two shares keeps the other place and its weeks", async () => {
    await sell(2, ACCOUNT(1));
    await finishTransfer(db, HOME, ADMIN, new Date(NOW));
    const two = await weeksOf(ACCOUNT(1));
    expect(two).toHaveLength(12);
    const sold = (await loadPlaces(db, HOME)).find((p) => p.share_number === 1)!.place_number;
    await sell(1, ACCOUNT(10));
    await finishTransfer(db, HOME, ADMIN, new Date(NOW));
    expect((await weeksOf(ACCOUNT(1))).map((w) => w.id)).toEqual(
      two.filter((w) => w.place_number !== sold).map((w) => w.id),
    );
    expect(await weeksOf(ACCOUNT(10))).toHaveLength(6);
  });

  it("the screens: an Owner can ask, and the admin sees weeks in a row as information", async () => {
    const all = await allWeeks();
    const i = all.findIndex(
      (w, n) =>
        w.kind === "open" && all[n - 1]?.owner_key === ACCOUNT(1) && w.owner_key !== ACCOUNT(1),
    );
    const own = (await weeksOf(ACCOUNT(1))).find((w) => w.id !== all[i - 1]!.id)!;
    const other = Number(all[i]!.owner_key.slice(-2));
    await askExchange(
      db,
      LOGIN(1),
      { propertyId: HOME, weekId: own.id, otherWeekId: all[i]!.id, toPlace: null, note: null },
      new Date(NOW),
    );
    const wrap = (el: unknown) =>
      renderToStaticMarkup(
        createElement(QueryClientProvider, { client: new QueryClient() }, el as never),
      );
    const page = (await adminPage(db, HOME, new Date(NOW))) as any;
    const admin = wrap(
      createElement(UseScheduleExchanges, {
        data: page.exchanges,
        busy: false,
        onRecord: async () => true,
      }),
    );
    expect(admin).toMatch(/For your information: Person 1 &amp; Partner 1 then has weeks in a row/);
    vi.setSystemTime(new Date(NOW));
    try {
      const theirs = wrap(
        createElement(PublishedScheduleView, {
          data: await ownerSchedule(db, LOGIN(other % 100), HOME),
        }),
      );
      expect(theirs).toContain(">Agree<");
      const asked = wrap(
        createElement(PublishedScheduleView, { data: await ownerSchedule(db, LOGIN(1), HOME) }),
      );
      expect(asked).toContain(">Withdraw<");
      expect(asked).toContain("Ask for an exchange");
    } finally {
      vi.useRealTimers();
    }
  });
});
