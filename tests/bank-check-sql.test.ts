/** financial-recheck.sql on the real schema (PGlite): a share and an offer need a current check, an approval of documents is one, and no balance can be kept. */
import { afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { PGLITE_AVAILABLE, buildFreshDb, type Db } from "./helpers/fresh-db";

const U = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const [SELLER, BUYER, HOME, ACCOUNT, REQUEST, MEMBER] = [1, 2, 11, 31, 41, 51].map(U);
const SQL = readFileSync("financial-recheck.sql", "utf8");
let pg: Db;
const rows = async (sql: string, p?: unknown[]) => (await pg.query(sql, p)).rows;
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
const check = (days: number, over: { reason?: string; result?: string; subject?: string | null } = {}) =>
  pg.query("INSERT INTO bank_checks (buyer_account_id, reason, result, subject_id, provider, checked_at) VALUES ($1, $2, $3, $4, 'test', now() - make_interval(days => $5))", [ACCOUNT, over.reason ?? "vetting", over.result ?? "yes", over.subject ?? null, days]);
const reserve = () => failure("INSERT INTO pod_reservations (property_id, buyer_account_id, status) VALUES ($1, $2, 'reserved')", [HOME, ACCOUNT]);
const answer = (decision: string) => failure("INSERT INTO authorization_responses (request_id, decision) VALUES ($1, $2)", [REQUEST, decision]);

beforeAll(async () => {
  if (!PGLITE_AVAILABLE) return;
  ({ pg } = await buildFreshDb());
  // Made in the project itself, so the repository has no script that creates them on an empty database.
  await pg.exec(`
    CREATE TABLE IF NOT EXISTS authorization_requests (id uuid PRIMARY KEY, property_id uuid, buyer_account_id uuid, action_type text, status text DEFAULT 'pending', created_at timestamptz DEFAULT now());
    CREATE TABLE IF NOT EXISTS authorization_responses (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), request_id uuid, decision text);
    CREATE TABLE IF NOT EXISTS closing_funds_obligations (id uuid PRIMARY KEY, status text);`);
  await pg.exec(SQL);
}, 180_000);

describe.skipIf(!PGLITE_AVAILABLE)("financial-recheck.sql", () => {
  beforeEach(async () => {
    await pg.exec("BEGIN");
    for (const id of [SELLER, BUYER]) await raw("INSERT INTO auth.users (id, email) VALUES ($1, $2)", [id, `${id.slice(-2)}@t.invalid`]);
    await raw("INSERT INTO buyer_accounts (id, auth_user_id, email) VALUES ($1, $2, 'b@t.invalid')", [ACCOUNT, BUYER]);
    await raw("INSERT INTO properties (id, seller_id, address, city, state, zip, status, exit_type) VALUES ($1, $2, '9 Ranch Rd', 'Lusk', 'WY', '82225', 'listed', 'full_exit')", [HOME, SELLER]);
    await raw("INSERT INTO authorization_requests (id, property_id, buyer_account_id, action_type, created_at) VALUES ($1, $2, $3, 'offer_tender', now() - interval '1 day')", [REQUEST, HOME, ACCOUNT]);
  });
  afterEach(async () => {
    await pg.exec("ROLLBACK");
  });

  it("applies a second time", async () => {
    await pg.exec(SQL);
  });

  it("a share needs a yes of at most 30 days ago", async () => {
    expect(await reserve()).toMatch(/BANK_CHECK/);
    await check(31);
    expect(await reserve()).toMatch(/BANK_CHECK/);
    await check(29);
    expect(await reserve()).toBe("");
  });

  it("a later no stops it; the closing check says nothing about it", async () => {
    await check(5);
    await check(1, { reason: "closing_funds", result: "no" });
    await pg.exec("SAVEPOINT a");
    expect(await reserve()).toBe("");
    await pg.exec("ROLLBACK TO SAVEPOINT a");
    await check(1, { reason: "interest", result: "no" });
    expect(await reserve()).toMatch(/BANK_CHECK/);
  });

  it("confirming an offer needs a yes for that request; declining doesn't", async () => {
    await check(0);
    expect(await answer("declined")).toBe("");
    expect(await answer("confirmed")).toMatch(/BANK_CHECK/);
    await check(0, { reason: "authorization", subject: U(99) });
    expect(await answer("confirmed")).toMatch(/BANK_CHECK/);
    await check(0, { reason: "authorization", subject: REQUEST });
    expect(await answer("confirmed")).toBe("");
  });

  it("approving uploaded statements is a check from that day, for a share and for an offer that was already asked", async () => {
    await raw("UPDATE buyer_accounts SET liquidity_status = 'manual_review_pending', liquidity_verified = false WHERE id = $1", [ACCOUNT]);
    await pg.query("UPDATE buyer_accounts SET liquidity_status = 'manually_approved' WHERE id = $1", [ACCOUNT]);
    expect(await rows("SELECT reason, result FROM bank_checks")).toEqual([{ reason: "manual_review", result: "yes" }]);
    expect((await rows("SELECT liquidity_verified AS v FROM buyer_accounts WHERE id = $1", [ACCOUNT]))[0]!.v).toBe(true);
    expect(await answer("confirmed")).toBe("");
    expect(await reserve()).toBe("");
  });

  it("no balance can be saved, and the earlier ones are cleared", async () => {
    await pg.exec("ALTER TABLE account_liquidity_links DROP CONSTRAINT account_liquidity_links_no_balances");
    await raw("INSERT INTO account_members (id, buyer_account_id, role, email) VALUES ($1, $2, 'primary', 'b@t.invalid') ON CONFLICT DO NOTHING", [MEMBER, ACCOUNT]);
    await raw("INSERT INTO account_liquidity_links (buyer_account_id, linked_by_member_id, institution, balances) VALUES ($1, $2, 'x', '[{\"available\": 5}]')", [ACCOUNT, MEMBER]);
    await pg.exec(SQL);
    expect((await rows("SELECT balances FROM account_liquidity_links"))[0]!.balances).toEqual([]);
    expect(await failure("UPDATE account_liquidity_links SET balances = '[1]'")).toMatch(/no_balances/);
    const columns = (await rows("SELECT column_name AS c FROM information_schema.columns WHERE table_name = 'bank_checks'")).map((r) => r.c);
    expect(columns).not.toContainEqual(expect.stringMatching(/amount|balance|needed|threshold/));
  });

  it("an earlier check keeps its date; an account without one gets none", async () => {
    await raw("UPDATE buyer_accounts SET liquidity_verified = true, liquidity_verified_at = now() - interval '40 days' WHERE id = $1", [ACCOUNT]);
    await raw("INSERT INTO buyer_accounts (id, auth_user_id, email, liquidity_verified) VALUES ($1, $2, 'o@t.invalid', true)", [U(32), U(3)]);
    await pg.exec(SQL);
    await pg.exec(SQL);
    expect(await rows("SELECT buyer_account_id AS a, bank_check_current(buyer_account_id) AS c FROM bank_checks")).toEqual([{ a: ACCOUNT, c: false }]);
  });

  it("no browser reads a check, and nobody changes one", async () => {
    await check(1);
    for (const role of ["authenticated", "anon"]) {
      await pg.exec("SAVEPOINT r");
      await pg.exec(`SET LOCAL ROLE ${role}`);
      expect(await failure("SELECT * FROM bank_checks")).toMatch(/permission denied/);
      await pg.exec("ROLLBACK TO SAVEPOINT r");
    }
    await pg.exec("SET LOCAL ROLE service_role");
    expect(await failure("UPDATE bank_checks SET result = 'yes'")).toMatch(/permission denied/);
  });
});
