/**
 * property-priority-rank.sql on a real Postgres (PGlite), on top of the original pod_reservations migration and reservation-guard.sql as written:
 * ranks start with interest, one home at a time, 5.2, sales, sellers who keep shares, and the groups that were there before.
 */
import { beforeAll, describe, expect, it } from "vitest";
import { readFileSync, readdirSync } from "node:fs";
import { PGLITE_AVAILABLE, type Db } from "./helpers/fresh-db";

const U = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const B = (n: number) => U(100 + n);
const AUTH = (n: number) => U(200 + n);
const SELLER = U(400);
const RANK = readFileSync("property-priority-rank.sql", "utf8");
let pg: Db;
let homes = 0;

const rows = async (sql: string, params?: unknown[]) => (await pg.query(sql, params)).rows as Array<Record<string, any>>;
const failure = (sql: string, params?: unknown[]) => pg.query(sql, params).then(() => "", (e: Error) => e.message);
async function as<T>(role: string, uid: string, fn: () => Promise<T>): Promise<T> {
  await pg.exec(`SELECT set_config('test.uid', '${uid}', false); SET ROLE ${role}`);
  try {
    return await fn();
  } finally {
    await pg.exec("RESET ROLE");
  }
}
const home = async (over: Record<string, unknown> = {}) => {
  const id = U(1000 + ++homes);
  const p = { listing_status: "forming", exit_type: "full_exit", retained_shares: null, ...over };
  await pg.query("INSERT INTO properties (id, status, listing_status, exit_type, retained_shares, seller_id) VALUES ($1, 'listed', $2, $3, $4, $5)", [id, p.listing_status, p.exit_type, p.retained_shares, SELLER]);
  return id;
};
const call = async (sql: string, params: unknown[]) => (await as("service_role", "", () => rows(sql, params)))[0]!.r;
const interest = (h: string, n: number, leave: string[] = []) => call("SELECT indicate_interest($1, $2, $3) AS r", [h, B(n), leave]);
const reserve = (h: string, n: number) => call("SELECT reserve_share($1, $2) AS r", [h, B(n)]);
const reserveAndLeave = (h: string, n: number, leave: string[]) => call("SELECT reserve_share_and_leave($1, $2, $3) AS r", [h, B(n), leave]);
const active = (n: number) => rows("SELECT property_id, reason, ranked_at FROM property_priority_ranks WHERE buyer_account_id = $1 AND status = 'active' ORDER BY seq", [B(n)]);
const order = async (h: string) => (await rows("SELECT buyer_account_id, seller_id FROM property_priority_ranks WHERE property_id = $1 AND status = 'active' ORDER BY ranked_at, seq, created_at", [h])).map((r) => (r.seller_id ? "seller" : Number(String(r.buyer_account_id).slice(-3)) - 100));
const leaveGroup = (h: string, n: number, status = "withdrawn") => pg.query("UPDATE pod_reservations SET status = $3 WHERE property_id = $1 AND buyer_account_id = $2 AND status = 'reserved'", [h, B(n), status]);
const reservationId = async (h: string, n: number) => (await rows("SELECT id FROM pod_reservations WHERE property_id = $1 AND buyer_account_id = $2 AND status = 'reserved'", [h, B(n)]))[0]?.id as string;
/** Two later calls never share a millisecond, so the order in the tests is the order of the times. */
const tick = () => pg.query("SELECT pg_sleep(0.003)");

let old = "", closed = "", hybridOld = "";
let two: string[] = [];

describe.skipIf(!PGLITE_AVAILABLE)("property-priority-rank.sql", () => {
  beforeAll(async () => {
    const { PGlite } = (await import(/* @vite-ignore */ "@electric-sql/pglite" as string)) as { PGlite: new () => Db };
    pg = new PGlite();
    await pg.exec(`
      CREATE ROLE anon NOLOGIN; CREATE ROLE authenticated NOLOGIN; CREATE ROLE service_role NOLOGIN BYPASSRLS;
      CREATE SCHEMA auth; GRANT USAGE ON SCHEMA public, auth TO anon, authenticated, service_role;
      CREATE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql STABLE AS $$ SELECT NULLIF(current_setting('test.uid', true), '')::uuid $$;
      CREATE FUNCTION public.has_role(_u uuid, _r text) RETURNS boolean LANGUAGE sql STABLE AS $$ SELECT false $$;
      CREATE FUNCTION public.update_updated_at_column() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN NEW.updated_at := now(); RETURN NEW; END $$;
      CREATE TYPE public.listing_status AS ENUM ('forming', 'system_lock', 'closing_ready', 'active');
      CREATE TABLE properties (id uuid PRIMARY KEY, seller_id uuid, address text, city text, state text, status text, listing_status public.listing_status, exit_type text, retained_shares smallint, listing_agent_id uuid,
        hard_locked boolean, hard_locked_at timestamptz, created_at timestamptz DEFAULT now());
      CREATE TABLE buyer_accounts (id uuid PRIMARY KEY, auth_user_id uuid, email text, liquidity_verified boolean DEFAULT true, golden_ticket_issued boolean DEFAULT true, tether_status text DEFAULT 'tethered',
        tethered_resident_agent_id uuid, priority_rank integer, priority_rank_timestamp timestamptz);
      CREATE FUNCTION public.is_my_buyer_account(_id uuid) RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER AS $$ SELECT EXISTS (SELECT 1 FROM public.buyer_accounts WHERE id = _id AND auth_user_id = auth.uid()) $$;
      CREATE FUNCTION public.effective_resident_agent(_buyer uuid, _property uuid) RETURNS uuid LANGUAGE sql STABLE AS $$ SELECT NULL::uuid $$;
      CREATE TABLE audit_log (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), actor_id uuid, actor_type text, action_type text, entity_type text, entity_id text, metadata jsonb, created_at timestamptz DEFAULT now());
      CREATE TABLE cap_table_entries (property_id uuid, share_number integer, buyer_account_id uuid, seller_id uuid, acquisition_date timestamptz);
      CREATE TABLE cap_table_history (property_id uuid, share_number integer, from_buyer_account_id uuid, from_seller_id uuid, to_buyer_account_id uuid, to_seller_id uuid, resale_transaction_id uuid DEFAULT gen_random_uuid());
      CREATE TABLE signed_documents (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), property_id uuid, document_type text, created_at timestamptz DEFAULT now());
      CREATE TABLE listing_election_changes (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), property_id uuid, from_retained_shares integer, to_retained_shares integer, status text DEFAULT 'pending', decided_at timestamptz);
      GRANT SELECT ON properties, buyer_accounts TO anon, authenticated; GRANT ALL ON properties, buyer_accounts, audit_log TO service_role;`);
    await pg.exec(readFileSync(`supabase/migrations/${readdirSync("supabase/migrations").find((f) => f.startsWith("20260731122027"))}`, "utf8"));
    await pg.exec(readFileSync("reservation-guard.sql", "utf8"));

    // From before: accounts 1 to 5 paid on days 5, 4, 3, 2, 1. A rank number, where there is one, counted first.
    for (let n = 1; n <= 40; n++)
      await pg.query("INSERT INTO buyer_accounts (id, auth_user_id, priority_rank_timestamp) VALUES ($1, $2, $3)", [B(n), AUTH(n), n <= 5 ? `2026-11-0${6 - n}T10:00:00.123Z` : "2026-12-01T00:00:00Z"]);
    await pg.query("UPDATE buyer_accounts SET priority_rank = 1 WHERE id = $1", [B(2)]);
    await pg.query("UPDATE buyer_accounts SET priority_rank_timestamp = NULL WHERE id = $1", [B(40)]);
    old = await home();
    for (const n of [1, 2, 3, 4]) await pg.query("INSERT INTO pod_reservations (property_id, buyer_account_id) VALUES ($1, $2)", [old, B(n)]);
    closed = await home({ listing_status: "active" });
    await pg.query("INSERT INTO cap_table_entries VALUES ($1, 1, $2, NULL, '2026-06-01'), ($1, 2, $2, NULL, '2026-06-01'), ($1, 3, $3, NULL, '2026-06-01')", [closed, B(6), B(7)]);
    hybridOld = await home({ exit_type: "hybrid_exit", retained_shares: 1 });
    await pg.query("INSERT INTO signed_documents (property_id, document_type, created_at) VALUES ($1, 'listing_agreement', '2026-10-01T09:00:00Z')", [hybridOld]);
    two = [await home(), await home()];
    for (const h of two) await pg.query("INSERT INTO pod_reservations (property_id, buyer_account_id) VALUES ($1, $2)", [h, B(5)]);

    await pg.exec(RANK);
    await pg.exec(RANK); // safe to re-run
  });

  it("groups from before keep their order, marked as migrated, once each", async () => {
    // Before: number 1 (account 2) first, then by payment: 4, 3, 1.
    expect(await order(old)).toEqual([2, 4, 3, 1]);
    const all = await rows("SELECT reason, status FROM property_priority_ranks WHERE property_id = $1", [old]);
    expect(all).toHaveLength(4);
    expect(all.every((r) => r.reason === "migrated" && r.status === "active")).toBe(true);
    expect(await order(closed)).toEqual([6, 7]);
    expect((await rows("SELECT count(*)::int AS n FROM audit_log WHERE metadata->>'reason' = 'migrated'"))[0]!.n).toBeGreaterThanOrEqual(8);
  });

  it("the fee's date moved to its own column, and gives no rank", async () => {
    expect((await rows("SELECT count(*)::int AS n FROM buyer_accounts WHERE enrollment_paid_at IS DISTINCT FROM priority_rank_timestamp"))[0]!.n).toBe(0);
    await pg.query("UPDATE buyer_accounts SET enrollment_paid_at = now() WHERE id = $1", [B(40)]);
    expect(await active(40)).toEqual([]);
  });

  it("accounts with two open groups from before stay in both, and are listed", async () => {
    expect((await active(5)).map((r) => r.property_id).sort()).toEqual([...two].sort());
    const listed = await rows(RANK.slice(RANK.lastIndexOf("SELECT b.id AS buyer_account_id")));
    expect(listed.map((r) => r.buyer_account_id)).toEqual([B(5)]);
  });

  it("the first interest gives the rank, to the millisecond, and asking again changes nothing", async () => {
    const h = await home();
    const first = await interest(h, 10);
    expect(first).toMatchObject({ ok: true, reason: "ok" });
    const [r] = await active(10);
    expect(r).toMatchObject({ property_id: h, reason: "interest" });
    expect(new Date(r!.ranked_at).getTime()).toBe(new Date(first.ranked_at).getTime());
    await tick();
    expect(await interest(h, 10)).toMatchObject({ ok: true, reason: "already", ranked_at: first.ranked_at });
    // A reservation later keeps the time of the interest.
    await reserve(h, 10);
    expect((await active(10))[0]!.ranked_at).toEqual(r!.ranked_at);
  });

  it("two buyers in the same second are in the order they came, also in the same millisecond", async () => {
    const h = await home();
    await interest(h, 12);
    await interest(h, 11);
    expect(await order(h)).toEqual([12, 11]);
    const same = await home();
    await pg.query("INSERT INTO property_priority_ranks (property_id, buyer_account_id, ranked_at, reason) VALUES ($1, $2, '2026-12-01T00:00:00.5Z', 'interest')", [same, B(39)]);
    await pg.query("INSERT INTO property_priority_ranks (property_id, buyer_account_id, ranked_at, reason) VALUES ($1, $2, '2026-12-01T00:00:00.5Z', 'interest')", [same, B(38)]);
    expect(await order(same)).toEqual([39, 38]);
  });

  it("interest in a second home ends the first rank, and it never comes back", async () => {
    const [a, b] = [await home(), await home()];
    const first = await interest(a, 13);
    await interest(b, 13);
    expect((await active(13)).map((r) => r.property_id)).toEqual([b]);
    expect((await rows("SELECT status, release_reason FROM property_priority_ranks WHERE property_id = $1", [a]))[0]).toEqual({ status: "released", release_reason: "interest_in_another_home" });
    await tick();
    const again = await interest(a, 13);
    expect(new Date(again.ranked_at).getTime()).toBeGreaterThan(new Date(first.ranked_at).getTime());
    expect(await failure("UPDATE property_priority_ranks SET status = 'active', released_at = NULL WHERE property_id = $1 AND status = 'released'", [a])).toContain("never changed");
    expect(await failure("UPDATE property_priority_ranks SET ranked_at = '2020-01-01' WHERE property_id = $1 AND status = 'active'", [a])).toContain("never changed");
    expect(await failure("DELETE FROM property_priority_ranks WHERE property_id = $1", [a])).toContain("never deleted");
  });

  it("a share in another group has to be left, and is left only when agreed", async () => {
    const [a, b] = [await home(), await home()];
    await reserve(a, 14);
    expect(await as("service_role", "", () => failure("SELECT indicate_interest($1, $2, '{}')", [b, B(14)]))).toContain("IN_ANOTHER_GROUP");
    expect((await active(14)).map((r) => r.property_id)).toEqual([a]);
    const res = await interest(b, 14, [await reservationId(a, 14)]);
    expect(res.left).toMatchObject([{ property_id: a, shares: 1 }]);
    expect((await active(14)).map((r) => r.property_id)).toEqual([b]);
    expect((await rows("SELECT status FROM pod_reservations WHERE property_id = $1", [a]))[0]!.status).toBe("withdrawn");
  });

  it("reserving elsewhere is one step: when it fails, the buyer keeps the group they had", async () => {
    const [a, full, b] = [await home(), await home(), await home()];
    await reserve(a, 15);
    for (let n = 21; n <= 28; n++) await pg.query("INSERT INTO pod_reservations (property_id, buyer_account_id) VALUES ($1, $2)", [full, B(n)]);
    await pg.query("UPDATE properties SET listing_status = 'system_lock' WHERE id = $1", [full]);
    const mine = await reservationId(a, 15);
    expect(await reserveAndLeave(full, 15, [mine])).toMatchObject({ ok: false });
    expect(await reservationId(a, 15)).toBe(mine);
    expect((await active(15)).map((r) => r.property_id)).toEqual([a]);
    expect(await reserveAndLeave(b, 15, [mine])).toMatchObject({ ok: true, left: [{ property_id: a }] });
    expect((await active(15)).map((r) => [r.property_id, r.reason])).toEqual([[b, "reserved"]]);
    // A full group can't be left this way.
    const x = await home();
    expect(await as("service_role", "", async () => failure("SELECT indicate_interest($1, $2, $3)", [x, B(21), [await reservationId(full, 21)]]))).toContain("IN_ANOTHER_GROUP");
    expect(await reservationId(full, 21)).toBeTruthy();
  });

  it("leaving or a default ends the rank, and a buyer who joins after that ranks last (5.2)", async () => {
    const h = await home();
    await interest(h, 16); // earlier than everyone, but not in the group yet
    await tick();
    for (const n of [17, 18, 19]) await reserve(h, n);
    await leaveGroup(h, 18, "defaulted");
    expect((await rows("SELECT release_reason FROM property_priority_ranks WHERE property_id = $1 AND buyer_account_id = $2", [h, B(18)]))[0]!.release_reason).toBe("default");
    await tick();
    await reserve(h, 16);
    expect(await order(h)).toEqual([17, 19, 16]);
    expect((await active(16))[0]!.reason).toBe("joined_after_departure");
    await leaveGroup(h, 17);
    expect(await order(h)).toEqual([19, 16]);
  });

  it("owners of a closed home keep their rank there when they look at another", async () => {
    const h = await home();
    await interest(h, 6);
    expect((await active(6)).map((r) => r.property_id)).toEqual([closed, h]);
  });

  it("a sold share takes its rank to the new Owner, and an Owner with a share left keeps theirs", async () => {
    const before = (await rows("SELECT ranked_at FROM property_priority_ranks WHERE property_id = $1 AND buyer_account_id = $2", [closed, B(6)]))[0]!.ranked_at;
    const sell = async (share: number, from: number, to: number) => {
      await pg.query("UPDATE cap_table_entries SET buyer_account_id = $3 WHERE property_id = $1 AND share_number = $2", [closed, share, B(to)]);
      await pg.query("INSERT INTO cap_table_history (property_id, share_number, from_buyer_account_id, to_buyer_account_id) VALUES ($1, $2, $3, $4)", [closed, share, B(from), B(to)]);
    };
    await sell(1, 6, 30);
    expect(await order(closed)).toEqual([6, 30, 7]);
    expect((await active(30))[0]!.ranked_at).toEqual(before);
    await sell(2, 6, 31);
    expect((await rows("SELECT status, release_reason FROM property_priority_ranks WHERE property_id = $1 AND buyer_account_id = $2", [closed, B(6)]))[0]).toEqual({ status: "transferred", release_reason: "share_sold" });
    // An Owner who buys a second share keeps their own rank.
    await sell(1, 30, 7);
    expect(await order(closed)).toEqual([31, 7]);
  });

  it("a seller who keeps a share is ranked from the signature, or from the later choice", async () => {
    const seller = async (h: string) => rows("SELECT ranked_at, status, reason FROM property_priority_ranks WHERE property_id = $1 AND seller_id IS NOT NULL ORDER BY seq", [h]);
    expect((await seller(hybridOld)).map((r) => [new Date(r.ranked_at).toISOString(), r.reason])).toEqual([["2026-10-01T09:00:00.000Z", "migrated"]]);
    await interest(hybridOld, 32);
    expect(await order(hybridOld)).toEqual(["seller", 32]);

    const now = await home({ exit_type: "hybrid_exit", retained_shares: 1 });
    expect(await seller(now)).toEqual([]);
    await pg.query("INSERT INTO signed_documents (property_id, document_type, created_at) VALUES ($1, 'listing_agreement', '2026-12-20T08:00:00.250Z')", [now]);
    expect(new Date((await seller(now))[0]!.ranked_at).toISOString()).toBe("2026-12-20T08:00:00.250Z");

    const later = await home();
    await pg.query("INSERT INTO signed_documents (property_id, document_type, created_at) VALUES ($1, 'listing_agreement', '2026-12-01T08:00:00Z')", [later]);
    expect(await seller(later)).toEqual([]);
    const elect = async (from: number, to: number, at: string) => {
      const id = (await rows("INSERT INTO listing_election_changes (property_id, from_retained_shares, to_retained_shares) VALUES ($1, $2, $3) RETURNING id", [later, from, to]))[0]!.id;
      await pg.query("UPDATE properties SET exit_type = $2, retained_shares = $3 WHERE id = $1", [later, to ? "hybrid_exit" : "full_exit", to]);
      await pg.query("UPDATE listing_election_changes SET status = 'confirmed', decided_at = $2 WHERE id = $1", [id, at]);
    };
    await elect(0, 1, "2026-12-10T08:00:00Z");
    expect(new Date((await seller(later))[0]!.ranked_at).toISOString()).toBe("2026-12-10T08:00:00.000Z");
    await elect(1, 2, "2026-12-11T08:00:00Z"); // still a kept share: the rank stays
    expect(await seller(later)).toHaveLength(1);
    await elect(2, 0, "2026-12-12T08:00:00Z");
    expect((await seller(later))[0]!.status).toBe("released");
  });

  it("the end of the 12 months, or of a stalled enrollment, ends the rank", async () => {
    const [h, full] = [await home(), await home({ listing_status: "system_lock" })];
    await interest(h, 33);
    await interest(h, 34);
    await pg.query("INSERT INTO pod_reservations (property_id, buyer_account_id) VALUES ($1, $2)", [full, B(35)]);
    await pg.query("UPDATE buyer_accounts SET enrollment_paid_at = '2025-01-01' WHERE id = ANY ($1)", [[B(33), B(34), B(35)]]);
    // 34 is held, so left alone; 35 is in a full group on its way to closing.
    const ended = await as("service_role", "", () => rows("SELECT * FROM end_ranks_after_term('2026-02-01', $1)", [[B(34)]]));
    expect(ended).toEqual([{ buyer_account_id: B(33), property_id: h }]);
    expect(await active(34)).toHaveLength(1);
    expect(await active(35)).toHaveLength(1);
    expect(await interest(h, 33)).toMatchObject({ ok: false, reason: "not_enrolled" });
    await pg.query("UPDATE buyer_accounts SET enrollment_paid_at = NULL WHERE id = $1", [B(34)]);
    expect(await active(34)).toEqual([]);
    expect(await as("service_role", "", () => rows("SELECT * FROM end_ranks_after_term('2026-02-01', '{}')"))).toEqual([]);
  });

  it("running the file again gives nobody back a rank that ended", async () => {
    await leaveGroup(old, 3);
    await pg.query("UPDATE buyer_accounts SET enrollment_paid_at = NULL, priority_rank_timestamp = NULL WHERE id = $1", [B(1)]);
    const count = async () => (await rows("SELECT count(*)::int AS n FROM property_priority_ranks"))[0]!.n;
    const n = await count();
    await pg.exec(RANK);
    expect(await count()).toBe(n);
    expect(await order(old)).toEqual([2, 4]);
  });

  it("a buyer reads only their own rank and reservation, writes nothing, and a visitor only counts shares", async () => {
    const mine = await as("authenticated", AUTH(2), () => rows("SELECT DISTINCT buyer_account_id FROM property_priority_ranks"));
    expect(mine).toEqual([{ buyer_account_id: B(2) }]);
    expect(await as("authenticated", AUTH(2), () => rows("SELECT DISTINCT buyer_account_id FROM pod_reservations"))).toEqual([{ buyer_account_id: B(2) }]);
    expect(await as("authenticated", AUTH(2), () => failure("UPDATE property_priority_ranks SET status = 'released'"))).toContain("permission denied");
    expect(await as("authenticated", AUTH(2), () => failure("SELECT indicate_interest($1, $2, '{}')", [old, B(2)]))).toContain("permission denied");
    expect(await as("anon", "", () => failure("SELECT reserved_at FROM pod_reservations"))).toContain("permission denied");
    expect((await as("anon", "", () => rows("SELECT shares_reserved FROM pod_reservations WHERE property_id = $1 AND status = 'reserved'", [old]))).length).toBe(3);
  });
});
