import { readFileSync } from "node:fs";
import { beforeAll, describe, expect, it } from "vitest";
import { PGLITE_AVAILABLE, type Db } from "./helpers/fresh-db";

/** commission-cap.sql: new and changed provisions are held to 3%; the ones already on file are left alone. */
let pg: Db;
const SQL = readFileSync("commission-cap.sql", "utf8");
const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const failure = (sql: string, params: unknown[] = []) => pg.query(sql, params).then(() => "", (e: Error) => e.message);
const add = (n: number, rate: number, funding = "proceeds_at_closing") =>
  failure("INSERT INTO authorization_commission_items (id, request_id, rate_percent, funding_source, instrument_hash) VALUES ($1, $1, $2, $3, 'h')", [id(n), rate, funding]);

beforeAll(async () => {
  if (!PGLITE_AVAILABLE) return;
  const { PGlite } = (await import(/* @vite-ignore */ "@electric-sql/pglite" as string)) as { PGlite: new () => Db };
  pg = new PGlite();
  await pg.exec(`
    CREATE ROLE anon NOLOGIN; CREATE ROLE authenticated NOLOGIN; CREATE ROLE service_role NOLOGIN BYPASSRLS;
    CREATE SCHEMA auth; CREATE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql STABLE AS $$ SELECT NULL::uuid $$;
    CREATE TABLE buyer_accounts (id uuid PRIMARY KEY, auth_user_id uuid);
    CREATE TABLE authorization_requests (id uuid PRIMARY KEY, buyer_account_id uuid);
  `);
  for (let n = 1; n <= 9; n++) await pg.query("INSERT INTO authorization_requests (id) VALUES ($1)", [id(n)]);
  await pg.exec(readFileSync("authorization-commission.sql", "utf8"));
  expect(await add(1, 5)).toBe("");
  expect(await add(2, 2, "member_at_closing")).toBe("");
  await pg.exec(SQL);
  await pg.exec(SQL); // safe to re-run
});

describe.skipIf(!PGLITE_AVAILABLE)("commission-cap.sql", () => {
  it("a direct insert above 3 fails; 3 is accepted", async () => {
    expect(await add(3, 4)).toContain("can't be more than 3%.");
    expect(await add(3, 3.001)).toContain("can't be more than 3%.");
    expect(await add(3, -1)).not.toBe("");
    expect(await add(3, 2, "member_at_closing")).toContain("seller's proceeds");
    expect(await add(3, 3)).toBe("");
    expect(await failure("UPDATE authorization_commission_items SET rate_percent = 3.5 WHERE id = $1", [id(3)])).toContain("3%");
    expect(await failure("UPDATE authorization_commission_items SET status = 'authorized' WHERE id = $1", [id(3)])).toBe("");
  });

  it("old rows are unchanged and listed; they can be declined or brought down, not authorized", async () => {
    const list = (await pg.query(SQL.slice(SQL.lastIndexOf("SELECT i.id")))).rows;
    expect(list.map((r) => [r.id, Number(r.rate_percent)])).toEqual([[id(1), 5], [id(2), 2]]);
    expect(await failure("UPDATE authorization_commission_items SET status = 'authorized' WHERE id = $1", [id(1)])).toContain("3%");
    expect(await failure("UPDATE authorization_commission_items SET status = 'declined' WHERE id = $1", [id(1)])).toBe("");
    expect(await failure("UPDATE authorization_commission_items SET rate_percent = 3, status = 'proposed' WHERE id = $1", [id(1)])).toBe("");
  });

  it("the database and the code hold the same maximum", async () => {
    const { MAX_BUYER_SIDE_COMMISSION_PERCENT } = await import("@/lib/commission-item");
    expect(Number((await pg.query("SELECT max_buyer_side_commission_percent() AS n")).rows[0]!.n)).toBe(MAX_BUYER_SIDE_COMMISSION_PERCENT);
  });
});
