/**
 * reservation-guard.sql on a real Postgres (PGlite), with the original pod_reservations migration as written: first the problem (nine shares
 * go in, and a buyer writes a row directly), then the same after the guard. Skips when PGlite isn't installed.
 *
 * PGlite has one connection, so two requests at the same instant can't be run here: what is tested is that whoever comes second is refused,
 * and that the home's row is locked before the shares are counted.
 */
import { beforeAll, describe, expect, it } from "vitest";
import { readFileSync, readdirSync } from "node:fs";
import { PGLITE_AVAILABLE, type Db } from "./helpers/fresh-db";

const U = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const BUYER = (n: number) => U(100 + n);
const AUTH = (n: number) => U(200 + n);
const AGENT = U(301);
const LISTER = U(302);
let pg: Db;
let homes = 0;

const rows = async (sql: string, params?: unknown[]) => (await pg.query(sql, params)).rows;
const failure = (sql: string, params?: unknown[]) => pg.query(sql, params).then(() => "", (e: Error) => e.message);
async function as<T>(role: "authenticated" | "service_role", uid: string, fn: () => Promise<T>): Promise<T> {
  await pg.exec(`SELECT set_config('test.uid', '${uid}', false); SET ROLE ${role}`);
  try {
    return await fn();
  } finally {
    await pg.exec("RESET ROLE");
  }
}
const home = async (over: Record<string, unknown> = {}) => {
  const id = U(1000 + ++homes);
  const p = { status: "listed", listing_status: "forming", exit_type: "full_exit", retained_shares: null, listing_agent_id: null, ...over };
  await pg.query("INSERT INTO properties (id, status, listing_status, exit_type, retained_shares, listing_agent_id) VALUES ($1, $2, $3, $4, $5, $6)", [id, p.status, p.listing_status, p.exit_type, p.retained_shares, p.listing_agent_id]);
  return id;
};
const insert = "INSERT INTO pod_reservations (property_id, buyer_account_id) VALUES ($1, $2)";
const reserve = (property: string, n: number) => as("service_role", "", async () => (await rows("SELECT reserve_share($1, $2) AS r", [property, BUYER(n)]))[0]!.r as Record<string, any>);
const taken = async (property: string) => Number((await rows("SELECT COALESCE(SUM(shares_reserved), 0) AS n FROM pod_reservations WHERE property_id = $1 AND status = 'reserved'", [property]))[0]!.n);
const property = async (id: string) => (await rows("SELECT * FROM properties WHERE id = $1", [id]))[0]!;

const GUARD = readFileSync("reservation-guard.sql", "utf8");
const before = { shares: 0, direct: "" };
let old = "";

beforeAll(async () => {
  if (!PGLITE_AVAILABLE) return;
  const { PGlite } = (await import(/* @vite-ignore */ "@electric-sql/pglite" as string)) as { PGlite: new () => Db };
  pg = new PGlite();
  await pg.exec(`
    CREATE ROLE anon NOLOGIN; CREATE ROLE authenticated NOLOGIN; CREATE ROLE service_role NOLOGIN BYPASSRLS;
    CREATE SCHEMA auth; GRANT USAGE ON SCHEMA public, auth TO anon, authenticated, service_role;
    CREATE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql STABLE AS $$ SELECT NULLIF(current_setting('test.uid', true), '')::uuid $$;
    CREATE FUNCTION public.update_updated_at_column() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN NEW.updated_at := now(); RETURN NEW; END $$;
    CREATE TYPE public.listing_status AS ENUM ('forming', 'system_lock', 'closing_ready', 'active');
    CREATE TABLE properties (id uuid PRIMARY KEY, address text, city text, state text, status text, listing_status public.listing_status, exit_type text, retained_shares smallint, listing_agent_id uuid);
    CREATE TABLE buyer_accounts (id uuid PRIMARY KEY, auth_user_id uuid, liquidity_verified boolean DEFAULT true, golden_ticket_issued boolean DEFAULT true, tether_status text DEFAULT 'tethered', tethered_resident_agent_id uuid);
    CREATE FUNCTION public.effective_resident_agent(_buyer uuid, _property uuid) RETURNS uuid LANGUAGE sql STABLE AS $$ SELECT tethered_resident_agent_id FROM buyer_accounts WHERE id = _buyer $$;
    CREATE FUNCTION public.reserve_share_with_agent(uuid, uuid, uuid, boolean) RETURNS uuid LANGUAGE sql AS $$ SELECT NULL::uuid $$;
    GRANT EXECUTE ON FUNCTION public.reserve_share_with_agent(uuid, uuid, uuid, boolean) TO authenticated;
    GRANT SELECT ON properties, buyer_accounts TO anon, authenticated; GRANT ALL ON properties, buyer_accounts TO service_role;
  `);
  const migration = readdirSync("supabase/migrations").find((f) => f.startsWith("20260731122027"))!;
  await pg.exec(readFileSync(`supabase/migrations/${migration}`, "utf8"));
  for (let n = 1; n <= 12; n++) await pg.query("INSERT INTO buyer_accounts (id, auth_user_id, tethered_resident_agent_id) VALUES ($1, $2, $3)", [BUYER(n), AUTH(n), AGENT]);

  // Before the guard: two server requests that both saw one free share both insert, and a buyer inserts without the server.
  old = await home();
  for (let n = 1; n <= 9; n++) await pg.query(insert, [old, BUYER(n)]);
  before.shares = await taken(old);
  before.direct = await as("authenticated", AUTH(10), () => failure(insert, [old, BUYER(10)]));
  await pg.query("DELETE FROM pod_reservations WHERE property_id = $1 AND buyer_account_id = $2", [old, BUYER(10)]);

  await pg.exec(GUARD);
  await pg.exec(GUARD); // safe to re-run
});

describe.skipIf(!PGLITE_AVAILABLE)("reservation-guard.sql", () => {
  it("shows the problem it fixes: without it nine shares went in, and a buyer could write a reservation directly", () => {
    expect(before).toEqual({ shares: 9, direct: "" });
  });

  it("a normal reservation works, and the first one freezes the terms", async () => {
    const h = await home();
    expect(await reserve(h, 1)).toMatchObject({ ok: true, hard_lock_applied: true, system_lock_applied: false, available_after: 7 });
    const p = await property(h);
    expect(p).toMatchObject({ hard_locked: true, listing_status: "forming" });
    expect(await reserve(h, 2)).toMatchObject({ ok: true, hard_lock_applied: false, available_after: 6 });
    expect((await property(h)).hard_locked_at).toEqual(p.hard_locked_at);
  });

  it("two buyers for the last share: one gets it and locks the home, the other is told it is taken", async () => {
    const h = await home();
    for (let n = 1; n <= 7; n++) await reserve(h, n);
    expect(await reserve(h, 8)).toMatchObject({ ok: true, system_lock_applied: true, available_after: 0 });
    expect(await reserve(h, 9)).toEqual({ ok: false, reason: "sold_out" });
    expect(await taken(h)).toBe(8);
    expect((await property(h)).listing_status).toBe("system_lock");
  });

  it("locks the home before it counts the shares, in the function and in the rule", () => {
    for (const name of ["public.reserve_share(p_property_id", "public.pod_reservations_eight_guard()\nRETURNS"]) {
      const body = GUARD.replace(/\r\n/g, "\n").split(`FUNCTION ${name}`)[1]!.split("\n$$;")[0]!;
      expect(body.indexOf("FOR UPDATE")).toBeGreaterThan(0);
      expect(body.indexOf("FOR UPDATE")).toBeLessThan(body.indexOf("SUM("));
    }
  });

  it("shares the seller keeps count, and only on a Hybrid Exit", async () => {
    const h = await home({ exit_type: "hybrid_exit", retained_shares: 7 });
    expect(await reserve(h, 1)).toMatchObject({ ok: true, system_lock_applied: true });
    expect(await reserve(h, 2)).toMatchObject({ reason: "sold_out" });
    expect(await reserve(await home({ exit_type: "full_exit", retained_shares: 7 }), 1)).toMatchObject({ ok: true, available_after: 7 });
  });

  it("pressing twice makes one reservation", async () => {
    const h = await home();
    await reserve(h, 1);
    expect(await reserve(h, 1)).toEqual({ ok: false, reason: "already_reserved" });
    expect(await taken(h)).toBe(1);
  });

  it("checks the buyer and the listing", async () => {
    const h = await home();
    const without = async (column: string, value: unknown) => {
      const was = (await rows(`SELECT ${column} AS v FROM buyer_accounts WHERE id = $1`, [BUYER(1)]))[0]!.v;
      await pg.query(`UPDATE buyer_accounts SET ${column} = $1 WHERE id = $2`, [value, BUYER(1)]);
      const r = await reserve(h, 1);
      await pg.query(`UPDATE buyer_accounts SET ${column} = $1 WHERE id = $2`, [was, BUYER(1)]);
      return r.reason;
    };
    expect(await without("liquidity_verified", false)).toBe("not_liquidity_verified");
    expect(await without("golden_ticket_issued", false)).toBe("no_golden_ticket");
    expect(await without("tether_status", "pending")).toBe("not_tethered");
    expect(await without("tether_status", null)).toBe("not_tethered");
    expect((await reserve(h, 99)).reason).toBe("no_buyer_account");
    expect((await reserve(await home({ status: "pending" }), 1)).reason).toBe("not_found");
    expect((await reserve(await home({ listing_status: "closing_ready" }), 1)).reason).toBe("not_found");
    expect((await reserve(await home({ listing_agent_id: AGENT }), 1)).reason).toBe("dual_agency_conflict");
    expect((await reserve(await home({ listing_agent_id: LISTER }), 1)).ok).toBe(true);
    expect(await taken(h)).toBe(0);
  });

  it("a ninth share or a second one for the same account is refused for every writer, and a withdrawn row can't come back into a full home", async () => {
    const h = await home();
    for (let n = 1; n <= 8; n++) await as("service_role", "", () => pg.query(insert, [h, BUYER(n)]));
    expect(await as("service_role", "", () => failure(insert, [h, BUYER(9)]))).toContain("POD_FULL");
    await pg.query("UPDATE pod_reservations SET status = 'withdrawn' WHERE property_id = $1 AND buyer_account_id = $2", [h, BUYER(1)]);
    expect(await as("service_role", "", () => failure(insert, [h, BUYER(2)]))).toContain("ALREADY_RESERVED");
    await pg.query(insert, [h, BUYER(9)]);
    expect(await failure("UPDATE pod_reservations SET status = 'reserved' WHERE property_id = $1 AND buyer_account_id = $2", [h, BUYER(1)])).toContain("POD_FULL");
    expect(await failure("UPDATE pod_reservations SET shares_reserved = 2 WHERE property_id = $1 AND buyer_account_id = $2", [h, BUYER(9)])).toContain("POD_FULL");
    expect(await taken(h)).toBe(8);
  });

  it("a seller can't keep shares that buyers already hold", async () => {
    const h = await home();
    for (let n = 1; n <= 6; n++) await reserve(h, n);
    const keep = (k: number) => failure("UPDATE properties SET exit_type = 'hybrid_exit', retained_shares = $1 WHERE id = $2", [k, h]);
    expect(await keep(3)).toContain("POD_FULL");
    expect(await keep(2)).toBe("");
    expect((await reserve(h, 7)).reason).toBe("sold_out");
  });

  it("a buyer can read their reservation but not add, change or delete one, or call the functions", async () => {
    const h = await home();
    await reserve(h, 1);
    await as("authenticated", AUTH(1), async () => {
      expect(await rows("SELECT id FROM pod_reservations WHERE property_id = $1", [h])).toHaveLength(1);
      expect(await failure(insert, [await Promise.resolve(h), BUYER(1)])).toContain("permission denied");
      expect(await failure("UPDATE pod_reservations SET status = 'withdrawn' WHERE property_id = $1", [h])).toContain("permission denied");
      expect(await failure("DELETE FROM pod_reservations WHERE property_id = $1", [h])).toContain("permission denied");
      expect(await failure("SELECT reserve_share($1, $2)", [h, BUYER(1)])).toContain("permission denied");
      expect(await failure("SELECT reserve_share_with_agent($1, $2, $2, false)", [h, BUYER(1)])).toContain("permission denied");
    });
  });

  it("a home that was already over eight keeps its reservations, takes no new one, is listed, and people can still leave", async () => {
    expect(await taken(old)).toBe(9);
    expect((await reserve(old, 11)).reason).toBe("sold_out");
    const list = GUARD.slice(GUARD.lastIndexOf("SELECT p.id"));
    expect((await rows(list)).map((r) => [r.id, Number(r.reserved)])).toEqual([[old, 9]]);
    expect(await failure("UPDATE pod_reservations SET status = 'reserved', shares_reserved = 1 WHERE property_id = $1", [old])).toBe("");
    expect(await failure("UPDATE pod_reservations SET status = 'withdrawn' WHERE property_id = $1 AND buyer_account_id = $2", [old, BUYER(1)])).toBe("");
    expect(await taken(old)).toBe(8);
  });
});
