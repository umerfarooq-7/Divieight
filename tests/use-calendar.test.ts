/** The calendar from before the Use Schedule: only to read, until the first schedule of the home is published. Nobody picks a week any more. */
import { existsSync, readFileSync } from "node:fs";
import { describe, it, expect } from "vitest";
import { harness } from "./setup";
import { seedPod, IDS, USERS } from "./fixtures";
import * as functions from "@/lib/use-calendar.functions";
import * as server from "@/lib/use-calendar.server";
import { getOwnerProperty } from "@/lib/owner.functions";

const { getAdminCalendar, getOwnerCalendar } = functions;
const as = (user: string) => (harness.userId = user);
const db = () => harness.db;
const A = IDS.property;
const YEAR = new Date().getUTCFullYear() + 1;
const start = (n: number) => new Date(Date.UTC(YEAR, 0, 1 + (n - 1) * 7)).toISOString().slice(0, 10);

/** Weeks 1, 3, 8 and 11 were picked by B1 and week 4 by B2. */
function seed(status = "locked") {
  seedPod(db());
  const cap = (share_number: number, holder: Record<string, unknown>) =>
    db().seed("cap_table_entries", [{ property_id: A, share_number, buyer_account_id: null, seller_id: null, account_member_names: [], ...holder }]);
  for (const n of [1, 2]) cap(n, { holder_type: "buyer_account", buyer_account_id: IDS.b1, account_member_names: ["Alice One", "Bob One"] });
  for (const n of [3, 4, 5]) cap(n, { holder_type: "buyer_account", buyer_account_id: IDS.b2, account_member_names: ["Carol Two"] });
  for (const n of [6, 7, 8]) cap(n, { holder_type: "retained_seller", seller_id: IDS.seller });
  db().seed("use_calendar_years", [{ id: "y1", property_id: A, year: YEAR, status }]);
  const picked: Record<number, string> = { 1: IDS.b1, 3: IDS.b1, 4: IDS.b2, 8: IDS.b1, 11: IDS.b1 };
  db().seed("use_calendar_weeks", Array.from({ length: 52 }, (_, i) => ({ property_id: A, year: YEAR, week_number: i + 1, start_date: start(i + 1), end_date: start(i + 2), is_holiday: false, holder_key: picked[i + 1] ?? null })));
}
const key = (buyer: string, status: string) => db().seed("co_owner_digital_keys", [{ property_id: A, holder_type: "buyer_account", buyer_account_id: buyer, shares: 2, status }]);
const active = () => db().seed("entity_genesis", [{ property_id: A, oa_executed_at: "2026-10-05T00:00:00.000Z" }]);

describe("the earlier calendar", () => {
  it("has no way left to pick a week or to run turns", () => {
    expect(Object.keys(functions).sort()).toEqual(["getAdminCalendar", "getOwnerCalendar"]);
    expect(Object.keys(server).sort()).toEqual(["adminCalendar", "nextStays", "ownerCalendar"]);
    expect(existsSync("src/routes/api.public.use-calendar-sweep.ts")).toBe(false);
    expect(readFileSync("src/lib/use-calendar.server.ts", "utf8")).not.toMatch(/\.(insert|update|upsert|delete|rpc)\(/);
  });

  it("an Owner reads it, also with a revoked key; others are masked until ownership is active", async () => {
    seed();
    key(IDS.b2, "revoked");
    as(USERS.b2);
    const view = await getOwnerCalendar({ data: { propertyId: A } });
    expect(view.weeks).toHaveLength(52);
    expect(view.year).toEqual({ year: YEAR, myPicked: 1 });
    expect(view.weeks[0]).toMatchObject({ state: "other", holderName: "Another owner" });
    expect(JSON.stringify(view)).not.toContain("Alice");
    as("u-nobody");
    expect((await getOwnerCalendar({ data: { propertyId: A } })).allowed).toBe(false);
  });

  it("names other owners once active, and never returns holder keys or user ids", async () => {
    seed();
    active();
    key(IDS.b2, "active");
    as(USERS.b2);
    const view = await getOwnerCalendar({ data: { propertyId: A } });
    expect(view.weeks[0]).toMatchObject({ state: "other", holderName: "Alice One & Bob One" });
    expect(view.weeks[1]).toMatchObject({ state: "open", holderName: null });
    for (const secret of [IDS.b1, USERS.b1, IDS.seller]) expect(JSON.stringify(view)).not.toContain(secret);
  });

  it("is gone once a Use Schedule is published, and a draft was never shown", async () => {
    seed();
    db().seed("use_schedule_years", [{ id: "s1", property_id: A, status: "published" }]);
    as(USERS.b1);
    expect(await getOwnerCalendar({ data: { propertyId: A } })).toEqual({ allowed: true, years: [], year: null, weeks: [] });
    db().table("use_schedule_years")[0]!.status = "window_open";
    expect((await getOwnerCalendar({ data: { propertyId: A } })).weeks).toHaveLength(52);
    db().table("use_calendar_years")[0]!.status = "draft";
    expect((await getOwnerCalendar({ data: { propertyId: A } })).year).toBeNull();
  });

  it("the admin reads every year; an Owner doesn't", async () => {
    seed();
    as(USERS.b1);
    await expect(getAdminCalendar({ data: { propertyId: A } })).rejects.toThrow("Not authorized");
    as(USERS.admin);
    const { years } = await getAdminCalendar({ data: { propertyId: A } });
    expect(years[0]!.weeks[3]).toEqual({ weekNumber: 4, startDate: start(4), holderName: "Carol Two" });
  });

  it("the dashboard shows this holder's next 3 stays only", async () => {
    seed();
    active();
    key(IDS.b1, "active");
    as(USERS.b1);
    const r = await getOwnerProperty({ data: { propertyId: A } });
    if (r.access !== "active") throw new Error("expected active");
    expect(r.property.upcomingStays.map((s) => s.weekNumber)).toEqual([1, 3, 8]);
  });
});
