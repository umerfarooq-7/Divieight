/** Use Schedule allocation, Exhibit C sections C.6 to C.8 and C.10(d). Test 1 is the client's sample. */
import { describe, expect, it } from "vitest";
import {
  HOLIDAY_KEYS,
  buildUseYear,
  type HolidayKey,
  type UseYear,
} from "@/lib/use-schedule/dates";
import {
  SEASONS,
  allocate,
  orderForYear,
  seasonOf,
  type Allocation,
  type Place,
} from "@/lib/use-schedule/allocate";

const OFF = { spring: "04-15", fall: "10-15" };
const YEARS = Array.from({ length: 8 }, (_, i) => buildUseYear("2027-03-31", i + 1, OFF));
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
const NAMES = [..."ABCDEFGH"];
const places = (owners = NAMES, lists: HolidayKey[][] = owners.map(() => LIST)): Place[] =>
  owners.map((owner, i) => ({ id: `share-${i + 1}`, owner, preferences: lists[i]! }));
const letters = (a: Allocation) => a.weeks.map((w) => w.owner ?? "M").join("");
const holidays = (a: Allocation) =>
  Object.fromEntries(a.log.flatMap((d) => (d.type === "holiday" ? [[d.placeId, d.holiday]] : [])));

/** Eight years in a row, each knowing who had the last week before it. */
function run(yearOne: Place[], lists?: (year: number) => HolidayKey[][]) {
  let last: string | null = null;
  return YEARS.map((year) => {
    const own = lists?.(year.number);
    const order = orderForYear(
      own ? yearOne.map((p, i) => ({ ...p, preferences: own[i]! })) : yearOne,
      year.number,
    );
    const a = allocate(year, order, last);
    const before = last;
    last = a.weeks.at(-1)!.owner;
    return { year, a, before };
  });
}

/** The rules, checked without using the code's own check. */
function broken(year: UseYear, a: Allocation, before: string | null, all: Place[]): string[] {
  const out: string[] = [];
  const seq = [before, ...a.weeks.map((w) => w.owner)];
  seq.forEach((o, i) => i && o && o === seq[i - 1] && out.push(`row ${i - 1}`));
  for (const p of all) {
    const mine = a.weeks.filter((w) => w.placeId === p.id);
    if (mine.length !== 6 || mine.filter((w) => w.kind === "holiday").length !== 1)
      out.push(`count ${p.id}`);
  }
  for (const o of new Set(all.map((p) => p.owner)))
    for (const s of SEASONS)
      if (!a.weeks.some((w) => w.owner === o && seasonOf(w.startDate) === s))
        out.push(`season ${o} ${s}`);
  if (
    a.weeks.some(
      (w, i) => (w.kind === "set_aside") !== (w.owner === null) || w.kind !== year.weeks[i]!.kind,
    )
  )
    out.push("kinds");
  return out;
}

/** A small seeded generator, so the random runs are the same every time. */
function random(seed: number) {
  return () => {
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
const shuffled = <T>(items: T[], next: () => number) => {
  const a = [...items];
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(next() * (i + 1));
    [a[i], a[j]] = [a[j]!, a[i]!];
  }
  return a;
};
const randomList = (next: () => number) =>
  shuffled(HOLIDAY_KEYS, next).slice(0, Math.floor(next() * 9));

describe("the client's sample", () => {
  const EXPECTED = [
    "ABMCDMEFGHGABDCDEFGHABHCDEFGMHAMBECDEFABGFHACBCDEFGH",
    "BCDMEFMGHAHBCEDEFGHABCADEFGHAMBCMFDEFGBCHGABDCDEFGHA",
    "CDEMMFMGAHABCFDEFGHABCBDEFGHAMBCMGDEFGCDHAHBCDEFEGHAB",
    "DEMFGMHBABCDGEFGHABCDCEFGHABMCDMEHFGHDEABACDEFGFHABC",
    "EFMGHMACBCDEFHGHABCDEDFGHABCMDEMFAGHAEFBCBDEFGHGABCD",
    "FGMHAMBCDEDFGAHABCDEFGEHABCDMEFMGBHABCFGDCEFHGHABCDE",
    "GHMABMCDEFEGHBABCDEFGHFABCDEFMGHMCABCDGHEDFGAHABCDEF",
    "HABMCDMEFGFHACBCDEFGHAGBCDEFGMHAMDBCDEHAFEGHBABCDEFG",
  ];
  const sample = run(places());
  it.each(EXPECTED.map((e, i) => [i + 1, e] as const))("year %i", (n, expected) => {
    expect(letters(sample[n - 1]!.a)).toBe(expected);
    expect(sample[n - 1]!.a).toMatchObject({ status: "complete", reasons: [] });
  });
  it("year 1 holidays go down the list", () => {
    expect(Object.values(holidays(sample[0]!.a))).toEqual([
      "christmas",
      "new_years",
      "presidents",
      "independence",
      "thanksgiving",
      "mlk",
      "memorial",
      "labor",
    ]);
  });
  it("the same input gives the same result, and every exchange is in the log", () => {
    expect(run(places())).toEqual(sample);
    expect(sample[0]!.a.log.filter((d) => d.type === "open")).toHaveLength(40);
    expect(sample[0]!.a.log.some((d) => d.type === "exchange")).toBe(true);
  });
});

describe("holiday lists", () => {
  it("nobody sends one: the holidays go in date order", () => {
    const a = allocate(
      YEARS[0]!,
      places(
        NAMES,
        NAMES.map(() => []),
      ),
      null,
    );
    expect(Object.values(holidays(a))).toEqual([
      "memorial",
      "independence",
      "labor",
      "thanksgiving",
      "christmas",
      "new_years",
      "mlk",
      "presidents",
    ]);
    expect(a.status).toBe("complete");
  });
  it("a short list whose holidays are taken falls back to the earliest free one", () => {
    const a = allocate(
      YEARS[0]!,
      places(NAMES, [["christmas"], ["christmas"], ["christmas", "labor"], [], [], [], [], []]),
      null,
    );
    expect(Object.values(holidays(a)).slice(0, 4)).toEqual([
      "christmas",
      "memorial",
      "labor",
      "independence",
    ]);
    expect(a.log.filter((d) => d.type === "holiday").slice(0, 3)).toMatchObject([
      { choice: 1, basis: "preference" },
      { choice: null, basis: "earliest_free" },
      { choice: 2 },
    ]);
  });
  it("an Owner with two shares doesn't get Christmas and New Year's", () => {
    const a = allocate(YEARS[0]!, places([..."AABCDEFG"]), null);
    expect(Object.values(holidays(a)).slice(0, 3)).toEqual([
      "christmas",
      "presidents",
      "new_years",
    ]);
    expect(a.log[1]).toMatchObject({ skipped: ["new_years"] });
  });
  it("when only back-to-back holidays are left, the year goes to the Administrator", () => {
    // One Owner has the first and the last place; Christmas and New Year's are the last two free.
    const others = HOLIDAY_KEYS.filter((k) => k !== "christmas" && k !== "new_years");
    const a = allocate(
      YEARS[0]!,
      places([..."ABCDEFGA"], [["christmas"], ...others.map((k) => [k]), []]),
      null,
    );
    expect(a.log.filter((d) => d.type === "holiday").at(-1)).toMatchObject({
      holiday: "new_years",
      basis: "back_to_back_unavoidable",
    });
    expect(a.status).toBe("needs_administrator");
    expect(a.reasons[0]).toMatchObject({ rule: "back_to_back", owner: "A" });
    expect(a.reasons[0]!.message).toContain("Christmas Day");
  });
});

describe("between two use years", () => {
  it("the Owner of the last week doesn't get the first one", () => {
    const a = allocate(YEARS[0]!, places(), "A");
    expect(a.weeks[0]!.owner).not.toBe("A");
    expect(a.status).toBe("complete");
    expect(broken(YEARS[0]!, a, "A", places())).toEqual([]);
    expect(allocate(YEARS[0]!, places(), "C").weeks[0]!.owner).toBe("A");
  });
  it("the order turns by one place a year and comes round after eight", () => {
    expect([1, 2, 8, 9].map((n) => orderForYear(NAMES, n).join(""))).toEqual([
      "ABCDEFGH",
      "BCDEFGHA",
      "HABCDEFG",
      "ABCDEFGH",
    ]);
  });
});

describe("a calendar with a problem", () => {
  it("is never allocated", () => {
    const bad = buildUseYear("2027-03-31", 1, { spring: "04-15", fall: "11-19" });
    const a = allocate(bad, places(), null);
    expect(a.status).toBe("needs_administrator");
    expect(a.reasons[0]!.message).toContain("Thanksgiving");
    expect(a.weeks.every((w) => w.owner === null)).toBe(true);
    expect(() => allocate(YEARS[0]!, places().slice(1), null)).toThrow("8 places");
  });
});

describe("random lists, eight years each", () => {
  it("eight Owners, 1,000 runs: every year is complete and holds every rule", () => {
    const next = random(20261223);
    const wrong: string[] = [];
    for (let i = 0; i < 1000; i++) {
      const p = places();
      for (const { year, a, before } of run(p, () => p.map(() => randomList(next)))) {
        const b = broken(year, a, before, p);
        if (a.status !== "complete" || b.length)
          wrong.push(
            `run ${i} year ${year.number}: ${b.join(", ")} ${a.reasons.map((r) => r.message).join(" ")}`,
          );
      }
    }
    expect(wrong).toEqual([]);
  }, 60_000);

  it.each([
    ["one Owner", "AABCDEFG"],
    ["two Owners", "AABBCDEF"],
  ])(
    "%s with two shares: complete with every rule held, or flagged with a reason",
    (_, owners) => {
      const next = random(7);
      let flagged = 0;
      const runs = 250;
      for (let i = 0; i < runs; i++) {
        const p = places(shuffled([...owners], next));
        for (const { year, a, before } of run(p, () => p.map(() => randomList(next)))) {
          const b = broken(year, a, before, p);
          expect(b.filter((x) => x.startsWith("count") || x === "kinds")).toEqual([]);
          expect(a.weeks.filter((w) => w.owner === "A")).toHaveLength(12);
          // Flagged exactly when a rule is broken: never "complete" with a broken rule, never flagged without one.
          expect(a.status === "complete").toBe(b.length === 0);
          expect(a.reasons).toHaveLength(b.length);
          if (b.length) flagged++;
        }
      }
      console.info(`flagged ${owners}: ${flagged} of ${runs * 8}`);
      expect(flagged / (runs * 8)).toBeLessThan(0.05);
    },
    60_000,
  );
});
