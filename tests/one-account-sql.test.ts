/** one-account-one-fee.sql on a real Postgres: two logins reach one account, each person's private records are theirs, and the browser can't write payments or people. */
import { beforeAll, describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { PGLITE_AVAILABLE, buildFreshDb, type Db } from "./helpers/fresh-db";

const U = (n: number) => `00000000-0000-4000-9000-${String(n).padStart(12, "0")}`;
const HOLLY = U(1);
const CASEY = U(2); // the second person, own login
const OLD = U(3); // holds an older account whose second person shares this login
const NEW = U(4); // a login with an account of its own and no member row yet
const ACC = U(11);
const ACC_OLD = U(12);
const ACC_NEW = U(13);
const M_HOLLY = U(21);
const M_CASEY = U(22);
const M_OLD = U(23);
const M_SHARED = U(24);
const HOME = U(31);
const HOME_OLD = U(32);

let pg: Db;
const rows = async (sql: string) => (await pg.query(sql)).rows;
async function as<T>(uid: string, fn: () => Promise<T>): Promise<T> {
  await pg.exec(`SET SESSION AUTHORIZATION authenticator; SET ROLE authenticated; SELECT set_config('request.jwt.claim.sub', '${uid}', false); SELECT set_config('request.jwt.claim.role', 'authenticated', false);`);
  try {
    return await fn();
  } finally {
    await pg.exec("RESET ROLE; SET SESSION AUTHORIZATION postgres; SELECT set_config('request.jwt.claim.sub', '', false); SELECT set_config('request.jwt.claim.role', '', false);");
  }
}
const ids = (uid: string, table: string, col = "id") => as(uid, async () => (await rows(`SELECT ${col} AS v FROM public.${table} ORDER BY 1`)).map((r) => r.v as string));
const refused = (uid: string, sql: string) => as(uid, () => pg.query(sql).then(() => "", (e: Error) => e.message));

beforeAll(async () => {
  if (!PGLITE_AVAILABLE) return;
  ({ pg } = await buildFreshDb());
  // Safe to run a second time.
  await pg.exec(readFileSync("one-account-one-fee.sql", "utf8"));
  await pg.exec("SET session_replication_role = replica");
  await pg.exec(`
    INSERT INTO auth.users (id, email) VALUES ('${HOLLY}', 'h@test.invalid'), ('${CASEY}', 'c@test.invalid'), ('${OLD}', 'o@test.invalid'), ('${NEW}', 'n@test.invalid');
    INSERT INTO public.buyer_accounts (id, auth_user_id, email) VALUES ('${ACC}', '${HOLLY}', 'h@test.invalid'), ('${ACC_OLD}', '${OLD}', 'o@test.invalid'), ('${ACC_NEW}', '${NEW}', 'n@test.invalid');
    INSERT INTO public.account_members (id, buyer_account_id, full_name, role, status, auth_user_id) VALUES
      ('${M_HOLLY}', '${ACC}', 'Holly', 'primary', 'active', NULL), ('${M_CASEY}', '${ACC}', 'Casey', 'member', 'active', '${CASEY}'),
      ('${M_OLD}', '${ACC_OLD}', 'Olive', 'primary', 'active', NULL), ('${M_SHARED}', '${ACC_OLD}', 'Otto', 'member', 'active', NULL);
    INSERT INTO public.properties (id, seller_id, address, city, state, zip, status) VALUES ('${HOME}', '${U(99)}', '1 A St', 'Lusk', 'WY', '82225', 'listed'), ('${HOME_OLD}', '${U(99)}', '2 B St', 'Bend', 'OR', '97701', 'pending');
    INSERT INTO public.cap_table_entries (property_id, share_number, holder_type, buyer_account_id, retention_lock_expires_at) VALUES ('${HOME}', 1, 'buyer_account', '${ACC}', now()), ('${HOME_OLD}', 1, 'buyer_account', '${ACC_OLD}', now());
    INSERT INTO public.wishlist (buyer_account_id, property_id) VALUES ('${ACC_OLD}', '${HOME}');
    INSERT INTO public.signed_documents (buyer_account_id, account_member_id, document_type, document_version, signed_name) VALUES
      ('${ACC}', '${M_HOLLY}', 'PRA', 'v1', 'Holly'), ('${ACC}', '${M_CASEY}', 'PRA', 'v1', 'Casey'), ('${ACC}', NULL, 'PRA', 'v0', 'Holly early'),
      ('${ACC_OLD}', '${M_OLD}', 'PRA', 'v1', 'Olive'), ('${ACC_OLD}', '${M_SHARED}', 'PRA', 'v1', 'Otto');
  `);
  await pg.exec("SET session_replication_role = origin");
}, 180_000);

describe.skipIf(!PGLITE_AVAILABLE)("one-account-one-fee.sql", () => {
  it("both logins see the account's share, and nobody else's", async () => {
    expect(await ids(HOLLY, "cap_table_entries", "property_id")).toEqual([HOME]);
    expect(await ids(CASEY, "cap_table_entries", "property_id")).toEqual([HOME]);
    expect(await ids(OLD, "cap_table_entries", "property_id")).toEqual([HOME_OLD]);
  });

  it("both logins are an owner of the home, and of no other", async () => {
    for (const u of [HOLLY, CASEY]) {
      const [r] = await as(u, () => rows(`SELECT public.is_property_owner('${u}', '${HOME}') AS mine, public.is_property_owner('${u}', '${HOME_OLD}') AS other, public.is_own_holder_key('${u}', '${ACC}') AS key, public.is_own_holder_key('${u}', '${ACC_OLD}') AS otherkey`));
      expect(r).toMatchObject({ mine: true, other: false, key: true, otherkey: false });
    }
  });

  it("each login reads its own person and signatures; a shared login reads both people", async () => {
    expect(await ids(HOLLY, "account_members")).toEqual([M_HOLLY]);
    expect(await ids(CASEY, "account_members")).toEqual([M_CASEY]);
    expect(await ids(OLD, "account_members")).toEqual([M_OLD, M_SHARED]);
    expect(await ids(HOLLY, "signed_documents", "signed_name")).toEqual(["Holly", "Holly early"]);
    expect(await ids(CASEY, "signed_documents", "signed_name")).toEqual(["Casey"]);
    expect(await ids(OLD, "signed_documents", "signed_name")).toEqual(["Olive", "Otto"]);
  });

  it("the saved homes are the account's: either login adds and removes, never on another account", async () => {
    expect(await refused(CASEY, `INSERT INTO public.wishlist (buyer_account_id, property_id) VALUES ('${ACC}', '${HOME}')`)).toBe("");
    expect(await ids(HOLLY, "wishlist", "buyer_account_id")).toEqual([ACC]);
    expect(await refused(CASEY, `INSERT INTO public.wishlist (buyer_account_id, property_id) VALUES ('${ACC_OLD}', '${HOME_OLD}')`)).toMatch(/row-level security/);
  });

  it("someone taken off the account loses it at once", async () => {
    await pg.exec(`SET session_replication_role = replica; UPDATE public.account_members SET status = 'removed', removed_at = now() WHERE id = '${M_CASEY}'; SET session_replication_role = origin;`);
    expect(await ids(CASEY, "cap_table_entries", "property_id")).toEqual([]);
    expect(await ids(CASEY, "signed_documents", "signed_name")).toEqual([]);
    await pg.exec(`SET session_replication_role = replica; UPDATE public.account_members SET status = 'active', removed_at = NULL WHERE id = '${M_CASEY}'; SET session_replication_role = origin;`);
  });

  it("the browser can't write a payment or add a second person; sign-up still adds the account holder", async () => {
    expect(await refused(HOLLY, `INSERT INTO public.buyer_enrollment_payments (buyer_account_id, auth_user_id) VALUES ('${ACC}', '${HOLLY}')`)).toMatch(/permission denied/);
    expect(await refused(NEW, `INSERT INTO public.account_members (buyer_account_id, full_name, role, email) VALUES ('${ACC_NEW}', 'Extra', 'member', 'x@test.invalid')`)).toMatch(/row-level security/);
    expect(await refused(NEW, `INSERT INTO public.account_members (buyer_account_id, full_name, role, email) VALUES ('${ACC_NEW}', 'Nora', 'primary', 'n@test.invalid')`)).toBe("");
  });

  it("nobody can ask the database about someone else's login", async () => {
    expect(await refused(OLD, `SELECT public.login_on_account('${HOLLY}', '${ACC}')`)).toMatch(/permission denied/);
  });

  it("the property-access check takes both logins, where that check exists", async () => {
    // Its tables are not in this repository's SQL, so the least of them is made here.
    await pg.exec(`
      CREATE TABLE IF NOT EXISTS public.agents (id uuid PRIMARY KEY, auth_user_id uuid);
      CREATE TABLE IF NOT EXISTS public.pods (id uuid, property_id uuid, heavy_lifting_agent_id uuid, hla_status text);
      ALTER TABLE public.properties ADD COLUMN IF NOT EXISTS listing_agent_id uuid;
      CREATE OR REPLACE FUNCTION public.effective_resident_agent(_a uuid, _p uuid) RETURNS uuid LANGUAGE sql AS 'SELECT NULL::uuid';
      CREATE OR REPLACE FUNCTION public.user_has_property_access(_user uuid, _property uuid) RETURNS boolean LANGUAGE sql AS 'SELECT false';
    `);
    await pg.exec(readFileSync("one-account-one-fee.sql", "utf8"));
    const [r] = await rows(`SELECT public.user_has_property_access('${HOLLY}', '${HOME}') AS h, public.user_has_property_access('${CASEY}', '${HOME}') AS c, public.user_has_property_access('${CASEY}', '${HOME_OLD}') AS other`);
    expect(r).toMatchObject({ h: true, c: true, other: false });
  });
});
