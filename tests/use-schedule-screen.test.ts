/** The holiday list screen: moving holidays, and what it says before saving, after saving, with two shares, and after closing. */
import { readFileSync } from "node:fs";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { UseScheduleView } from "@/components/UseScheduleSelection";
import type { MySelection } from "@/lib/use-schedule.server";
import { HOLIDAY_NAMES, buildUseYear } from "@/lib/use-schedule/dates";
import { dropIndex, fullOrder, moveItem, ordinal, stayText } from "@/lib/use-schedule/ranking";

describe("the list", () => {
  it("moves up, down and to a dropped place", () => {
    expect(moveItem(["a", "b", "c", "d"], 2, 1)).toEqual(["a", "c", "b", "d"]);
    expect(moveItem(["a", "b", "c", "d"], 0, 3)).toEqual(["b", "c", "d", "a"]);
    const middles = [10, 30, 50, 70];
    expect([5, 31, 55, 90].map((y) => dropIndex(middles, y, 1))).toEqual([0, 1, 2, 3]);
    expect(dropIndex(middles, 30, 1)).toBe(1);
  });
  it("keeps the saved order first, and reads weeks and positions in words", () => {
    expect(fullOrder(["christmas"], ["labor", "christmas", "mlk"])).toEqual([
      "christmas",
      "labor",
      "mlk",
    ]);
    expect([1, 2, 3, 4, 8, 11, 21].map(ordinal)).toEqual([
      "1st",
      "2nd",
      "3rd",
      "4th",
      "8th",
      "11th",
      "21st",
    ]);
    expect(stayText("2027-12-24", "2027-12-31")).toBe(
      "Fri, Dec 24, 4:00 PM to Fri, Dec 31, 10:00 AM",
    );
  });
});

describe("the screen", () => {
  const holidays = buildUseYear("2027-03-31", 1, { spring: "04-15", fall: "10-15" })
    .weeks.filter((w) => w.holiday)
    .map((w) => ({
      key: w.holiday!,
      name: HOLIDAY_NAMES[w.holiday!],
      label: w.label!,
      startDate: w.startDate,
      endDate: w.endDate,
    }));
  const place = (placeNumber: number, over = {}) => ({
    placeNumber,
    position: placeNumber,
    ranking: [],
    savedAt: null,
    savedBy: null,
    ...over,
  });
  const selection = (over: Partial<MySelection> = {}): MySelection => ({
    yearId: "y",
    yearNumber: 1,
    startDate: "2027-04-02",
    status: "window_open",
    open: true,
    opensAt: "2027-03-02T07:00:00Z",
    closesAt: "2027-03-20T06:00:00Z",
    timeZone: "America/Denver",
    holidays,
    places: [place(3)],
    order: Array.from({ length: 8 }, (_, i) => ({
      position: i + 1,
      name: i === 2 ? "You" : "Another owner",
      mine: i === 2 ? 1 : null,
    })),
    now: "2027-03-17T06:00:00Z",
    note: "Without a list, you get the earliest holiday still available when your turn comes.",
    ...over,
  });
  const view = (s: MySelection | null, over = {}) =>
    renderToStaticMarkup(
      createElement(UseScheduleView, {
        data: { allowed: true, opensAt: null, timeZone: "America/Denver", selection: s, ...over },
        onSave: async () => null,
        onClosed: () => undefined,
      }),
    )
      .replace(/<!-- -->/g, "")
      .replace(/&#x27;/g, "'");
  const all = holidays.map((h) => h.key);

  it("at first: nothing looks saved, and the Save button waits to be pressed", () => {
    const html = view(selection());
    expect(html).toContain("Rank the eight holidays, first choice at the top.");
    expect(html).toContain("Nothing is saved yet.");
    expect(html).not.toMatch(/Saved /);
    expect(html).toContain("Closes Fri, Mar 19, 2027, 11:59 PM MDT (3d 0h left).");
    expect(html).toContain("You choose 3rd of 8.");
    expect(html).toContain("Fri, Dec 24, 4:00 PM to Fri, Dec 31, 10:00 AM");
    for (const h of holidays)
      for (const way of ["up", "down"])
        expect(html).toContain(`aria-label="Move ${h.name} ${way}"`);
    expect(html).toMatch(/<button(?![^>]* disabled="")[^>]*>Save<\/button>/);
  });
  it("saved: when, by whom, and nothing to save until something changes", () => {
    const html = view(
      selection({
        places: [place(3, { ranking: all, savedAt: "2027-03-05T12:00:00Z", savedBy: "Partner 1" })],
      }),
    );
    expect(html).toContain("Saved Fri, Mar 5, 2027, 5:00 AM MST by Partner 1.");
    expect(html).not.toContain("Nothing is saved yet");
    expect(html).toMatch(/<button[^>]* disabled=""[^>]*>Save<\/button>/);
  });
  it("two shares: two lists with their own position, and a way to copy", () => {
    const html = view(selection({ places: [place(3), place(4)] }));
    for (const text of [
      "You choose 3rd of 8.",
      "You choose 4th of 8.",
      "Save Share 1",
      "Save Share 2",
      "Copy the order from Share 1",
      "Copy the order from Share 2",
      "back to back when that can be avoided",
    ])
      expect(html).toContain(text);
  });
  it("closed: the list as it was sent, with nothing to press", () => {
    const closed = { open: false, status: "draft" as const };
    const html = view(
      selection({
        ...closed,
        places: [
          place(3, { ranking: ["christmas"], savedAt: "2027-03-05T12:00:00Z", savedBy: "You" }),
        ],
      }),
    );
    expect(html).toContain("The schedule is being prepared.");
    expect(html).toContain("Christmas");
    expect(html).not.toContain("Labor Day");
    expect(html).not.toContain("<button");
    expect(view(selection(closed))).toContain("No list was saved.");
  });
  it("before the first window: when it opens", () => {
    expect(view(null, { opensAt: "2027-03-02T07:00:00Z" })).toContain(
      "You can rank your holidays from Mon, Mar 1, 2027, 11:59 PM MST",
    );
    expect(view(null)).toContain("hasn't opened yet");
  });
  it("the pages: no week picking or turns, and the buyer's page has the same lists", () => {
    const owner = readFileSync("src/routes/owner.properties.$propertyId.calendar.tsx", "utf8");
    expect(owner).not.toMatch(/selectCalendarWeek|deadlineAt|isMyTurn/);
    for (const page of [owner, readFileSync("src/routes/buyer.pods.$id.tsx", "utf8")])
      expect(page).toContain("<UseScheduleSelection");
  });
});
