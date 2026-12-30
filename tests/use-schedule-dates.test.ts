/** Use Schedule dates, Exhibit C sections C.2 to C.5 and C.11. */
import { describe, expect, it } from "vitest";
import {
  HOLIDAY_KEYS,
  buildUseYear,
  holidayDate,
  startOfUseYear,
  type UseYear,
} from "@/lib/use-schedule/dates";

const OFF = { spring: "04-15", fall: "10-15" };
const CLOSING = "2027-03-31";
const year = (n: number, closing = CLOSING, off = OFF) => buildUseYear(closing, n, off);
const aside = (y: UseYear) => y.weeks.filter((w) => w.kind === "set_aside").map((w) => w.startDate);
const week = (y: UseYear, key: string) => y.weeks.find((w) => w.holiday === key)!;
const add = (date: string, days: number) =>
  new Date(Date.parse(`${date}T00:00:00Z`) + days * 86_400_000).toISOString().slice(0, 10);

describe("closing on 31 March 2027", () => {
  it("year 1", () => {
    const y = year(1);
    expect([y.startDate, y.weeks.length, y.selectionWindow]).toEqual(["2027-04-02", 52, null]);
    expect(aside(y)).toEqual(["2027-04-16", "2027-05-07", "2027-10-15", "2027-11-05"]);
    expect(y.weeks[0]).toMatchObject({ startDate: "2027-04-02", endDate: "2027-04-09" });
    expect(y.problems).toEqual([]);
  });
  it("year 2 and its selection window", () => {
    const y = year(2);
    expect([y.startDate, y.weeks.length]).toEqual(["2028-03-31", 52]);
    expect(y.selectionWindow).toEqual({ firstDay: "2028-02-28", lastDay: "2028-03-19" });
  });
  it("year 3 has 53 weeks and five set aside", () => {
    const y = year(3);
    expect([y.startDate, y.weeks.length]).toEqual(["2029-03-30", 53]);
    expect(aside(y)).toEqual([
      "2029-04-20",
      "2029-04-27",
      "2029-05-11",
      "2029-10-19",
      "2029-11-09",
    ]);
  });
  it("years 4 to 8, each ending where the next one starts", () => {
    expect([4, 5, 6, 7, 8].map((n) => year(n).startDate)).toEqual([
      "2030-04-05",
      "2031-04-04",
      "2032-04-02",
      "2033-04-01",
      "2034-03-31",
    ]);
    for (const n of [4, 5, 6, 7, 8]) expect(year(n).weeks).toHaveLength(52);
    for (const n of [1, 2, 3, 4, 5, 6, 7]) expect(year(n).endDate).toBe(year(n + 1).startDate);
  });
  it("a holiday on a Friday belongs to the week that begins that day", () => {
    expect(week(year(5), "independence").startDate).toBe("2031-07-04");
  });
});

describe("starting dates", () => {
  it("a closing on a Friday starts the next Friday", () => {
    expect(startOfUseYear("2027-04-02", 1)).toBe("2027-04-09");
    expect(startOfUseYear("2027-04-01", 1)).toBe("2027-04-02");
  });
  it("a 29 February start is counted from 28 February in other years", () => {
    // 29 February 2036 is a Friday.
    expect(startOfUseYear("2036-02-28", 1)).toBe("2036-02-29");
    expect(startOfUseYear("2036-02-28", 2)).toBe("2037-02-27"); // 28 February 2037 is a Saturday
    expect(startOfUseYear("2036-02-28", 5)).toBe("2040-03-02"); // 29 February 2040 is a Wednesday
  });
  it("refuses what is not a date", () => {
    for (const bad of ["2027-02-30", "31/03/2027", ""])
      expect(() => startOfUseYear(bad, 1)).toThrow("not a date");
    expect(() => year(1, CLOSING, { spring: "13-01", fall: "10-15" })).toThrow(
      "not a month and day",
    );
    expect(() => startOfUseYear(CLOSING, 0)).toThrow("numbered from 1");
  });
});

describe("holidays", () => {
  it("are the actual dates", () => {
    expect(HOLIDAY_KEYS.map((k) => holidayDate(2027, k))).toEqual([
      "2027-01-01",
      "2027-01-18",
      "2027-02-15",
      "2027-05-31",
      "2027-07-04",
      "2027-09-06",
      "2027-11-25",
      "2027-12-25",
    ]);
  });

  it("one that falls twice counts once, and one that misses the year goes to the nearest end", () => {
    let twice = 0;
    let missed = 0;
    for (let c = "2027-01-01"; c < "2028-01-01"; c = add(c, 1))
      for (let n = 1; n <= 8; n++) {
        const y = year(n, c);
        for (const key of HOLIDAY_KEYS) {
          const inside = [0, 1]
            .map((i) => holidayDate(Number(y.startDate.slice(0, 4)) + i, key))
            .filter((d) => d >= y.startDate && d < y.endDate);
          const w = week(y, key);
          if (inside.length) {
            expect(w.startDate <= inside[0]! && inside[0]! < w.endDate).toBe(true);
            expect(w.label).not.toContain("nearest");
            if (inside.length > 1) twice++;
          } else {
            missed++;
            expect(w.label).toContain("(nearest week)");
            // The first or last week, or the next free one inward.
            const edge = Math.min(w.index, y.weeks.length - 1 - w.index);
            const outer = y.weeks.filter(
              (x) =>
                Math.min(x.index, y.weeks.length - 1 - x.index) < edge &&
                x.index < 26 === w.index < 26,
            );
            expect(outer.every((x) => x.kind !== "open")).toBe(true);
          }
        }
      }
    expect(twice).toBeGreaterThan(0);
    expect(missed).toBeGreaterThan(0);
  }, 30_000);
});

describe("every closing date of 2027, eight years", () => {
  it("gives 8 holiday weeks, 4 or 5 set-aside weeks and 40 open weeks, with no problem", () => {
    const wrong: string[] = [];
    for (let c = "2027-01-01"; c < "2028-01-01"; c = add(c, 1))
      for (let n = 1; n <= 8; n++) {
        const y = year(n, c);
        const has = (k: string) => y.weeks.filter((w) => w.kind === k).length;
        const ok =
          has("holiday") === 8 &&
          has("set_aside") === y.weeks.length - 48 &&
          has("open") === 40 &&
          !y.problems.length &&
          [52, 53].includes(y.weeks.length);
        if (!ok) wrong.push(`${c} year ${n}: ${y.problems.join(" ")}`);
      }
    expect(wrong).toEqual([]);
  }, 30_000);
});

describe("badly chosen off-season dates", () => {
  it("name the holiday they land on", () => {
    const y = year(1, CLOSING, { spring: "04-15", fall: "11-19" }); // begins Friday 19 November: Thanksgiving week
    expect(y.problems.join(" ")).toContain("11-19 (2027-11-19) lands on Thanksgiving Day");
    expect(y.problems.join(" ")).toContain("41 open weeks instead of 40");
    expect(week(y, "thanksgiving").kind).toBe("holiday");
  });
  it("name dates that share a week", () => {
    expect(year(1, CLOSING, { spring: "04-15", fall: "05-06" }).problems.join(" ")).toContain(
      "already set aside",
    );
  });
});
