/** listing-lifecycle.sql on the real schema (PGlite): Terms Freeze, the 180 and 90 days, the 14 days' notice, and what happens to buyers when a listing ends. */
import { afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { PGLITE_AVAILABLE, buildFreshDb, type Db } from "./helpers/fresh-db";

const U = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const [SELLER, ADMIN, HOME, OTHER_HOME] = [1, 2, 11, 12].map(U);
const account = (n: number) => U(100 + n);
const DAY = 86_400_000;
const START = new Date("2026-01-10T12:00:00Z").getTime();
const at = (days: number) => new Date(START + days * DAY).toISOString();
let pg: Db;
const rows = async (sql: string, p?: unknown[]) => (await pg.query(sql, p)).rows;
const val = async (sql: string, p?: unknown[]) => Object.values((await rows(sql, p))[0]!)[0] as any;
const failure = async (sql: string, p?: unknown[]) => {
  await pg.exec("SAVEPOINT s");
  try {
    await pg.query(sql, p);
    return "";
  } catch (e) {
    await pg.exec("ROLLBACK TO SAVEPOINT s");
    return (e as Error).message;
  }
};
const raw = async (sql: string, p?: unknown[]) => {
  await pg.exec("SET LOCAL session_replication_role = replica");
  await pg.query(sql, p);
  await pg.exec("SET LOCAL session_replication_role = origin");
};
const asSeller = async (sql: string, p?: unknown[]) => {
  await pg.exec("SAVEPOINT r");
  await pg.exec(`SET LOCAL ROLE authenticated; SELECT set_config('request.jwt.claim.sub', '${SELLER}', true); SELECT set_config('request.jwt.claim.role', 'authenticated', true)`);
  const out = await failure(sql, p);
  await pg.exec("RESET ROLE; SELECT set_config('request.jwt.claim.sub', '', true); SELECT set_config('request.jwt.claim.role', '', true)");
  return out;
};
/** A home published on day 0, with its period. */
const home = async (kept = 0, id = HOME) => {
  await raw(
    "INSERT INTO properties (id, seller_id, address, city, state, zip, status, exit_type, retained_shares, listing_price, published_at, created_at) VALUES ($1, $2, '9 Ranch Rd', 'Lusk', 'WY', '82225', 'listed', $3, $4, 800000, $5, $5)",
    [id, SELLER, kept ? "hybrid_exit" : "full_exit", kept, at(0)],
  );
  await raw("INSERT INTO listing_periods (property_id, published_at, ends_at) VALUES ($1, $2, $3)", [id, at(0), at(180)]);
};
/** Shares reserved on a day of the test's clock (put in directly: the database's own clock is today's). */
const reserve = async (count: number, day: number, first = 1) => {
  for (let i = first; i < first + count; i++) await raw("INSERT INTO pod_reservations (property_id, buyer_account_id, reserved_at, status) VALUES ($1, $2, $3, 'reserved')", [HOME, account(i), at(day)]);
  await raw("UPDATE properties SET hard_locked = true, hard_locked_at = COALESCE(hard_locked_at, $2) WHERE id = $1", [HOME, at(day)]);
};
const endsOn = async () => {
  const d = await val("SELECT listing_end_at($1)", [HOME]);
  return d ? Math.round((new Date(d).getTime() - START) / DAY) : null;
};
const due = (day: number) => val("SELECT end_listing_if_due($1, $2)", [HOME, at(day)]);
const withdraw = (day: number) => val("SELECT withdraw_listing($1, $2, $3)", [HOME, SELLER, at(day)]);
const status = () => val("SELECT status::text FROM properties WHERE id = $1", [HOME]);
const offer = () => raw("INSERT INTO authorization_requests (property_id, buyer_account_id, action_type, status, deadline_at) VALUES ($1, $2, 'offer_tender', 'authorized', now())", [HOME, account(1)]);

beforeAll(async () => {
  if (!PGLITE_AVAILABLE) return;
  ({ pg } = await buildFreshDb());
  // Tables the repository has no script for (they were made in the project itself), with the columns these rules read.
  await pg.exec(`
    ALTER TABLE properties ADD COLUMN IF NOT EXISTS published_at timestamptz, ADD COLUMN IF NOT EXISTS listing_agent_id uuid;
    CREATE TABLE IF NOT EXISTS authorization_requests (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), property_id uuid, buyer_account_id uuid, action_type text, status text DEFAULT 'pending', deadline_at timestamptz);
    CREATE TABLE IF NOT EXISTS substitution_invitations (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), property_id uuid, buyer_account_id uuid, expires_at timestamptz, status text DEFAULT 'pending', responded_at timestamptz);
    CREATE TABLE IF NOT EXISTS listing_election_changes (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), property_id uuid, from_retained_shares integer, to_retained_shares integer, status text DEFAULT 'pending', decided_at timestamptz);
    CREATE TABLE IF NOT EXISTS listing_versions (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), property_id uuid, kind text, facts jsonb, media jsonb, submitted_by uuid, status text DEFAULT 'agent_review');
    CREATE OR REPLACE FUNCTION public.close_open_listing_version(_property_id uuid, _note text) RETURNS void LANGUAGE sql AS $$ UPDATE public.listing_versions SET status = 'replaced' WHERE property_id = _property_id $$;`);
  await pg.exec(/CREATE OR REPLACE FUNCTION public\.listing_facts[\s\S]*?\n\$\$;/.exec(readFileSync("listing-two-approvals.sql", "utf8"))![0]);
  for (const f of ["property-priority-rank.sql", "listing-lifecycle.sql"]) await pg.exec(readFileSync(f, "utf8"));
}, 180_000);

describe.skipIf(!PGLITE_AVAILABLE)("listing-lifecycle.sql", () => {
  beforeEach(async () => {
    await pg.exec("BEGIN");
    for (const id of [SELLER, ADMIN]) await raw("INSERT INTO auth.users (id, email) VALUES ($1, $2)", [id, `${id.slice(-2)}@t.invalid`]);
    await raw("INSERT INTO user_roles (user_id, role) VALUES ($1, 'admin')", [ADMIN]);
    await raw("INSERT INTO sellers (id, email, full_name, address, date_of_birth, exit_type) VALUES ($1, 's@t.invalid', 'Sam Seller', '9 Ranch Rd', '1970-01-01', 'full_exit')", [SELLER]);
    for (let i = 1; i <= 8; i++) await raw("INSERT INTO buyer_accounts (id, auth_user_id, email) VALUES ($1, $2, $3)", [account(i), U(200 + i), `b${i}@t.invalid`]);
  });
  afterEach(async () => {
    await pg.exec("ROLLBACK");
  });

  it("applies cleanly, and a second time", async () => {
    await pg.exec(readFileSync("listing-lifecycle.sql", "utf8"));
  });

  it("ends 180 days after publication when nobody reserved", async () => {
    await home();
    expect(await endsOn()).toBe(180);
    expect((await due(179.99)).ended).toBe(false);
    expect((await due(180)).ended).toBe(true);
    expect(await status()).toBe("expired");
  });

  it("a Terms Freeze late in the period carries it to 90 days after the freeze; an early one changes nothing", async () => {
    await home();
    await reserve(1, 20);
    expect(await endsOn()).toBe(180);
    await raw("UPDATE pod_reservations SET reserved_at = $1", [at(170)]);
    await raw("UPDATE properties SET hard_locked_at = $1", [at(170)]);
    expect(await endsOn()).toBe(260);
    expect((await due(259.99)).ended).toBe(false);
    expect((await due(260)).ended).toBe(true);
  });

  it("an offer that has been presented keeps the listing going", async () => {
    await home();
    await reserve(2, 20);
    await offer();
    expect(await endsOn()).toBeNull();
    expect((await due(1000)).ended).toBe(false);
  });

  it("the seller extends once at a time, and not after Terms Freeze", async () => {
    await home();
    await val("SELECT extend_listing($1, $2, $3)", [HOME, SELLER, at(10)]);
    expect(await endsOn()).toBe(360);
    expect(await failure("SELECT extend_listing($1, $2, $3)", [HOME, SELLER, at(11)])).toMatch(/already extended/);
    await val("SELECT extend_listing($1, $2, $3)", [HOME, SELLER, at(200)]);
    expect(await endsOn()).toBe(540);
    await reserve(1, 210);
    expect(await failure("SELECT extend_listing($1, $2, $3)", [HOME, SELLER, at(400)])).toMatch(/can no longer be extended/);
    expect(await failure("SELECT extend_listing($1, $2, $3)", [HOME, ADMIN, at(400)])).toMatch(/not found/);
  });

  it("before Terms Freeze a withdrawal takes effect at once", async () => {
    await home();
    expect((await withdraw(5)).ended).toBe(true);
    expect(await status()).toBe("withdrawn");
  });

  it("three committed shares: 14 days' notice; four: no withdrawal", async () => {
    await home(1);
    await reserve(2, 5);
    expect((await withdraw(10)).ended).toBe(false);
    expect((await due(23.99)).ended).toBe(false);
    expect((await due(24)).ended).toBe(true);
    expect(await status()).toBe("withdrawn");
  });

  it("four committed shares, one of them kept, refuse a withdrawal", async () => {
    await home(1);
    await reserve(3, 5);
    expect(await failure("SELECT withdraw_listing($1, $2, $3)", [HOME, SELLER, at(10)])).toMatch(/can no longer be withdrawn/);
  });

  it("a fourth share during the 14 days makes the notice void, and the seller is told once", async () => {
    await home();
    await reserve(3, 5);
    // The database's clock is the real one here, so the notice is given today.
    await raw("UPDATE listing_periods SET ends_at = now() + interval '90 days' WHERE property_id = $1", [HOME]);
    await val("SELECT withdraw_listing($1, $2)", [HOME, SELLER]);
    await pg.query("INSERT INTO pod_reservations (property_id, buyer_account_id, status) VALUES ($1, $2, 'reserved')", [HOME, account(4)]);
    expect((await rows("SELECT notice_void_at FROM listing_periods WHERE property_id = $1", [HOME]))[0]!.notice_void_at).not.toBeNull();
    expect((await val("SELECT end_listing_if_due($1, now() + interval '15 days')", [HOME])).ended).toBe(false);
    expect(await status()).toBe("listed");
    expect(await val("SELECT mark_notice_void_told($1)", [HOME])).toBe(true);
    expect(await val("SELECT mark_notice_void_told($1)", [HOME])).toBe(false);
    // The group falls below four again: the void notice does not come back, a new one is needed.
    await pg.query("UPDATE pod_reservations SET status = 'withdrawn' WHERE buyer_account_id = $1", [account(4)]);
    expect((await val("SELECT end_listing_if_due($1, now() + interval '15 days')", [HOME])).ended).toBe(false);
    expect((await val("SELECT withdraw_listing($1, $2)", [HOME, SELLER])).notice_effective_at).toBeTruthy();
  });

  it("the seller can take a notice back", async () => {
    await home();
    await reserve(1, 5);
    await withdraw(10);
    expect(await failure("SELECT withdraw_listing($1, $2, $3)", [HOME, SELLER, at(11)])).toMatch(/already given notice/);
    await val("SELECT cancel_withdrawal_notice($1, $2)", [HOME, SELLER]);
    expect((await due(30)).ended).toBe(false);
  });

  it("no share is reserved in a listing whose time or notice is over", async () => {
    await home();
    await reserve(1, 5);
    const join = ["INSERT INTO pod_reservations (property_id, buyer_account_id, status) VALUES ($1, $2, 'reserved')", [HOME, account(2)]] as const;
    await raw("UPDATE listing_periods SET ends_at = now() + interval '5 days', notice_effective_at = now() - interval '1 minute' WHERE property_id = $1", [HOME]);
    expect(await failure(join[0], [...join[1]])).toMatch(/LISTING_ENDED/);
    await raw("UPDATE listing_periods SET notice_effective_at = NULL, ends_at = now() - interval '1 minute' WHERE property_id = $1", [HOME]);
    await raw("UPDATE properties SET hard_locked_at = now() - interval '100 days' WHERE id = $1", [HOME]);
    expect(await failure(join[0], [...join[1]])).toMatch(/LISTING_ENDED/);
  });

  it("ending releases every share and rank, closes what was open, and can't be repeated or undone", async () => {
    await home(1);
    await reserve(2, 5);
    await raw("INSERT INTO property_priority_ranks (property_id, buyer_account_id, ranked_at, reason, status) VALUES ($1, $2, now(), 'reserved', 'active'), ($1, $3, now(), 'interest', 'active')", [HOME, account(1), account(5)]);
    await raw("INSERT INTO authorization_requests (property_id, buyer_account_id, action_type, status, deadline_at) VALUES ($1, $2, 'offer_tender', 'pending', now())", [HOME, account(1)]);
    await raw("INSERT INTO substitution_invitations (property_id, buyer_account_id, expires_at) VALUES ($1, $2, now() + interval '3 days')", [HOME, account(6)]);
    await val("SELECT end_listing($1, 'period_ended', NULL, $2)", [HOME, at(200)]);
    const waiting = () => val("SELECT listing_period_states(NULL)");
    expect([...(await waiting())[0].ended_buyers].sort()).toEqual([account(1), account(2), account(5)]);
    await val("SELECT mark_listing_end_told($1)", [HOME]);
    expect(await waiting()).toEqual([]);
    expect(await rows("SELECT DISTINCT status FROM pod_reservations")).toEqual([{ status: "listing_ended" }]);
    expect(await rows("SELECT DISTINCT status, release_reason FROM property_priority_ranks")).toEqual([{ status: "released", release_reason: "listing_ended" }]);
    expect(await val("SELECT status FROM authorization_requests")).toBe("withdrawn");
    expect(await val("SELECT status FROM substitution_invitations")).toBe("superseded");
    expect(await val("SELECT hard_locked FROM properties WHERE id = $1", [HOME])).toBe(true);
    expect(await val("SELECT listing_ended_unsold(status::text) FROM properties WHERE id = $1", [HOME])).toBe(true);
    expect((await val("SELECT end_listing($1, 'withdrawn', NULL)", [HOME])).ended).toBe(false);
    expect(await failure("UPDATE properties SET status = 'draft' WHERE id = $1", [HOME])).toMatch(/has ended/);
    expect(await asSeller("UPDATE properties SET description = 'new' WHERE id = $1", [HOME])).toMatch(/has ended/);
    expect(await asSeller("DELETE FROM properties WHERE id = $1", [HOME])).toMatch(/not deleted/);
  });

  it("at Terms Freeze price, exit type and kept shares are fixed for everybody, also when the buyer has left", async () => {
    await home(1);
    await reserve(1, 5);
    await raw("UPDATE pod_reservations SET status = 'withdrawn'");
    for (const change of ["listing_price = 1", "exit_type = 'full_exit', retained_shares = 0", "retained_shares = 2"]) {
      await pg.exec("SELECT set_config('divieight.listing_write', 'internal', true)");
      expect(await failure(`UPDATE properties SET ${change} WHERE id = $1`, [HOME])).toMatch(/TERMS_FREEZE/);
    }
    expect(await failure("UPDATE properties SET hard_locked = false WHERE id = $1", [HOME])).toMatch(/can't be undone/);
    expect(await failure("UPDATE properties SET description = 'New roof' WHERE id = $1", [HOME])).toBe("");
    await pg.exec("SELECT set_config('divieight.listing_write', '', true)");
    const send = (price: number) => failure("INSERT INTO listing_versions (property_id, kind, facts, media, submitted_by) VALUES ($1, 'change', $2, '[]', $3)", [HOME, JSON.stringify({ listing_price: price }), SELLER]);
    expect(await send(1)).toMatch(/TERMS_FREEZE/);
    expect(await send(800000)).not.toMatch(/TERMS_FREEZE/);
  });

  it("a live listing with reserved shares can't be taken down around end_listing()", async () => {
    await home();
    await reserve(1, 5);
    expect(await failure("UPDATE properties SET status = 'draft' WHERE id = $1", [HOME])).toMatch(/can't be taken down directly/);
  });

  it("a sale outside the platform ends the listing, not after an offer or with a date in the future", async () => {
    await home();
    await reserve(5, 5);
    const report = "SELECT report_outside_sale($1, $2, $3, $4)";
    expect(await failure(report, [HOME, SELLER, at(20).slice(0, 10), at(10)])).toMatch(/Enter the day/);
    await pg.exec("SAVEPOINT before_offer");
    await offer();
    expect(await failure(report, [HOME, SELLER, at(9).slice(0, 10), at(10)])).toMatch(/An offer has been presented/);
    await pg.exec("ROLLBACK TO SAVEPOINT before_offer");
    expect((await val(report, [HOME, SELLER, at(9).slice(0, 10), at(10)])).ended).toBe(true);
    expect(await status()).toBe("ended");
  });

  it("the admin decides about older listings, and about a purchase agreement that ended", async () => {
    await home();
    await raw("UPDATE listing_periods SET admin_decides = true WHERE property_id = $1", [HOME]);
    expect((await due(500)).ended).toBe(false);
    expect(await failure("SELECT admin_decide_listing($1, $2, 'end', $3)", [HOME, SELLER, at(500)])).toMatch(/Not authorized/);
    expect(await failure("SELECT admin_decide_listing($1, $2, 'no_closing', $3)", [HOME, ADMIN, at(500)])).toMatch(/can't be done/);
    await val("SELECT admin_decide_listing($1, $2, 'keep', $3)", [HOME, ADMIN, at(500)]);
    expect(await endsOn()).toBe(680);
    await offer();
    expect((await val("SELECT admin_decide_listing($1, $2, 'no_closing', $3)", [HOME, ADMIN, at(510)])).ended).toBe(true);
  });

  it("gives today's live listings their period, marks the overdue ones for the admin, and does that only the first time", async () => {
    await raw("DELETE FROM audit_log WHERE action_type = 'listing.lifecycle_started'");
    for (const [id, days] of [[HOME, 200], [OTHER_HOME, 10]] as const)
      await raw("INSERT INTO properties (id, seller_id, address, city, state, zip, status, exit_type, published_at) VALUES ($1, $2, 'a', 'b', 'WY', '82225', 'listed', 'full_exit', now() - make_interval(days => $3))", [id, SELLER, days]);
    const sql = readFileSync("listing-lifecycle.sql", "utf8");
    await pg.exec(sql);
    const marked = () => rows("SELECT property_id, admin_decides FROM listing_periods ORDER BY property_id");
    expect(await marked()).toEqual([{ property_id: HOME, admin_decides: true }, { property_id: OTHER_HOME, admin_decides: false }]);
    expect((await val("SELECT end_listing_if_due($1)", [HOME])).ended).toBe(false);
    await raw("UPDATE listing_periods SET ends_at = now() - interval '1 day' WHERE property_id = $1", [OTHER_HOME]);
    await pg.exec(sql);
    expect((await marked())[1]!.admin_decides).toBe(false);
  });

  it("nobody reads a period or calls these functions from a browser", async () => {
    await home();
    expect(await asSeller("SELECT * FROM listing_periods")).toMatch(/permission denied/);
    expect(await asSeller("SELECT end_listing($1, 'withdrawn', $2)", [HOME, SELLER])).toMatch(/permission denied/);
    expect(await asSeller("SELECT withdraw_listing($1, $2)", [HOME, SELLER])).toMatch(/permission denied/);
  });
});
