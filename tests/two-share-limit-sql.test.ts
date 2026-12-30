/**
 * two-share-limit.sql on the real schema (PGlite, built from the repository's own SQL): kept shares, the second-share fee, the seller's vetting before publication
 * and the two-share limit on every way to get a share. Skips when PGlite isn't installed.
 */
import { afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { PGLITE_AVAILABLE, buildFreshDb, type Db } from "./helpers/fresh-db";

const U = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const [SELLER, BUYER, HOME, HOME2, VETTING, MEMBER, BUYER_ACCOUNT, OTHER_ACCOUNT, LISTING, SALE] = [1, 2, 11, 12, 21, 22, 31, 32, 41, 51].map(U);
let pg: Db;
const rows = async (sql: string, p?: unknown[]) => (await pg.query(sql, p)).rows;
/** Runs inside the test's transaction; a refusal leaves the rest of the test working. */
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
/** Rows other rules would refuse are put in with the triggers off, as they were before this file. */
const raw = async (sql: string, p?: unknown[]) => {
  await pg.exec("SET LOCAL session_replication_role = replica");
  await pg.query(sql, p);
  await pg.exec("SET LOCAL session_replication_role = origin");
};
const asSeller = async (sql: string, p?: unknown[]) => {
  await pg.exec("SAVEPOINT r");
  await pg.exec(`SET LOCAL ROLE authenticated; SELECT set_config('request.jwt.claim.sub', '${SELLER}', true)`);
  const out = await failure(sql, p);
  await pg.exec("RESET ROLE; SELECT set_config('request.jwt.claim.sub', '', true)");
  return out;
};
const home = (id: string, kept: number, status = "draft") =>
  raw("INSERT INTO properties (id, seller_id, address, city, state, zip, status, exit_type, retained_shares) VALUES ($1, $2, '9 Ranch Rd', 'Lusk', 'WY', '82225', $4, 'hybrid_exit', $3)", [id, SELLER, kept, status]);
const paid = (property: string | null, at = "now()") => raw(`INSERT INTO enrollment_payments (seller_id, property_id, retained_shares, amount_cents, status, environment, created_at) VALUES ($1, $2, 2, 257000, 'paid', 'sandbox', ${at})`, [SELLER, property]);
const claim = async (id: string) => (await rows("SELECT claim_second_share_fee($1) AS f", [id]))[0]!.f as string | null;

beforeAll(async () => {
  if (PGLITE_AVAILABLE) ({ pg } = await buildFreshDb());
}, 180_000);

describe.skipIf(!PGLITE_AVAILABLE)("two-share-limit.sql", () => {
  beforeEach(async () => {
    await pg.exec("BEGIN");
    for (const id of [SELLER, BUYER]) await raw("INSERT INTO auth.users (id, email) VALUES ($1, $2)", [id, `${id.slice(-2)}@t.invalid`]);
    await raw("INSERT INTO sellers (id, email, full_name, address, date_of_birth, exit_type, retained_shares) VALUES ($1, 's@t.invalid', 'Sam Seller', '9 Ranch Rd', '1970-01-01', 'hybrid_exit', 1)", [SELLER]);
    await raw("INSERT INTO buyer_accounts (id, auth_user_id, email) VALUES ($1, $2, 'b@t.invalid'), ($3, $4, 'o@t.invalid')", [BUYER_ACCOUNT, BUYER, OTHER_ACCOUNT, U(3)]);
  });
  afterEach(async () => {
    await pg.exec("ROLLBACK");
  });

  it("three kept shares are refused, from a browser and from the server; one and two are fine", async () => {
    expect(await failure("UPDATE sellers SET retained_shares = 3 WHERE id = $1", [SELLER])).toMatch(/one or two shares/);
    expect(await asSeller("UPDATE sellers SET retained_shares = 3 WHERE id = $1", [SELLER])).toMatch(/one or two shares/);
    expect(await asSeller("UPDATE sellers SET retained_shares = 2 WHERE id = $1", [SELLER])).toBe("");
    const add = "INSERT INTO properties (seller_id, address, city, state, zip, exit_type, retained_shares) VALUES ($1, 'a', 'b', 'WY', '82225', 'hybrid_exit', $2)";
    expect(await failure(add, [SELLER, 3])).toMatch(/one or two shares/);
    expect(await failure(add, [SELLER, null])).toMatch(/one or two shares/);
    expect(await failure(add, [SELLER, 2])).toBe("");
  });

  it("an older listing that keeps five stays as it is and can still be edited", async () => {
    await home(HOME, 5);
    expect(await failure("UPDATE properties SET description = 'x', retained_shares = 5 WHERE id = $1", [HOME])).toBe("");
    expect(await failure("UPDATE properties SET retained_shares = 4 WHERE id = $1", [HOME])).toMatch(/one or two shares/);
  });

  it("a browser can't write a payment", async () => {
    expect(await asSeller("INSERT INTO enrollment_payments (seller_id, retained_shares, amount_cents, status) VALUES ($1, 2, 257000, 'paid')", [SELLER])).toMatch(/permission denied|row-level security/);
  });

  it("one payment covers one home, once", async () => {
    await home(HOME, 2);
    expect(await claim(HOME)).toBeNull();
    await paid(null);
    const fee = await claim(HOME);
    expect(fee).toBeTruthy();
    expect(await claim(HOME)).toBe(fee);
    await home(HOME2, 2);
    expect(await claim(HOME2)).toBeNull();
  });

  it("a listing that ended without a closing leaves its fee for the same home, for twelve months from the payment", async () => {
    for (const [status, at, covered] of [["expired", "now() - interval '11 months'", true], ["expired", "now() - interval '13 months'", false], ["listed", "now()", false]] as const) {
      await pg.exec("SAVEPOINT c");
      await home(HOME, 2, status);
      await paid(HOME, at);
      await home(HOME2, 2);
      expect(Boolean(await claim(HOME2)), `${status} ${at}`).toBe(covered);
      await pg.exec("ROLLBACK TO SAVEPOINT c");
    }
    await home(HOME, 2, "expired");
    await paid(HOME);
    await home(HOME2, 2);
    await raw("UPDATE properties SET address = '1 Other St' WHERE id = $1", [HOME2]);
    expect(await claim(HOME2)).toBeNull();
  });

  const vetted = async () => {
    await raw("INSERT INTO buyer_accounts (id, auth_user_id, email, intent, liquidity_verified) VALUES ($1, $2, 's@t.invalid', 'seller_vetting', true)", [VETTING, U(99)]);
    await raw("INSERT INTO account_members (id, buyer_account_id, full_name, role, status, date_of_birth, id_document_url) VALUES ($1, $2, 'Sam Seller', 'primary', 'active', '1970-01-01', 'x/id.jpg')", [MEMBER, VETTING]);
    await raw("UPDATE sellers SET vetting_account_id = $2 WHERE id = $1", [SELLER, VETTING]);
    await raw("INSERT INTO member_liveness_checks (account_member_id, buyer_account_id, id_document_ref, selfie_url, provider, status, checked_at) VALUES ($1, $2, 'x', 'y', 'simulated', 'passed', now())", [MEMBER, VETTING]);
    await raw("INSERT INTO eligibility_declarations (id, account_member_id, buyer_account_id, standard_version, rendered_text_snapshot, declaration_hash, status, answers, signed_name, attested_personally) VALUES ($1, $2, $3, '1.1', 't', 'sha256_' || repeat('a', 64), 'complete', '{\"q1\":\"yes\",\"q2\":\"yes\",\"q3\":\"yes\",\"q4\":\"yes\",\"q5\":\"yes\",\"q6\":\"yes\"}', 'Sam Seller', true)", [U(61), MEMBER, VETTING]);
    await raw("INSERT INTO eligibility_results (account_member_id, buyer_account_id, standard_version, result, declaration_id, screening_snapshot) VALUES ($1, $2, '1.1', 'eligible', $3, '{}')", [MEMBER, VETTING, U(61)]);
    await raw("INSERT INTO seller_w9 (seller_id, legal_name, tax_classification, address, tin_kind, tin_last4, signed_name) VALUES ($1, 'Sam Seller', 'individual', 'a', 'ssn', '6789', 'Sam Seller')", [SELLER]);
    await raw("INSERT INTO signed_documents (buyer_account_id, account_member_id, document_type, document_version, signed_name) VALUES ($1, $2, 'HOLD_HARMLESS', 'v', 'Sam Seller')", [VETTING, MEMBER]);
    await raw("INSERT INTO seller_owner_acknowledgments (seller_id, topic, text_version, text_hash, text_shown) SELECT $1, t, 'v', 'h', 'x' FROM unnest(ARRAY['operating_agreement', 'holding_period', 'resale_terms', 'use_schedule']) t", [SELLER]);
  };
  const open = async () => (await rows("SELECT seller_vetting_open($1) AS o", [SELLER]))[0]!.o as string[];

  it("lists what is open, and a listing with kept shares isn't published before it is empty", async () => {
    expect(await open()).toEqual(["identity", "selfie", "eligibility", "w9", "bank_check", "hold_harmless", "owner_terms"]);
    await home(HOME, 1);
    const publish = "SELECT 1 FROM set_config('divieight.listing_write', 'internal', true)";
    await pg.query(publish);
    expect(await failure("UPDATE properties SET status = 'listed' WHERE id = $1", [HOME])).toMatch(/Seller vetting is not complete/);
    await vetted();
    expect(await open()).toEqual([]);
    for (const [undo, step] of [
      ["UPDATE account_members SET full_name = 'Someone Else' WHERE id = $1", "identity"],
      ["UPDATE member_liveness_checks SET status = 'failed' WHERE account_member_id = $1", "selfie"],
      ["UPDATE eligibility_results SET result = 'held' WHERE account_member_id = $1", "eligibility"],
    ] as const) {
      await pg.exec("SAVEPOINT v");
      await raw(undo, [MEMBER]);
      expect(await open()).toEqual([step]);
      await pg.exec("ROLLBACK TO SAVEPOINT v");
    }
  });

  it("a vetted seller's listing gets past the vetting; with two kept shares it also needs the fee", async () => {
    await vetted();
    await home(HOME, 2);
    const list = () => failure("UPDATE properties SET status = 'listed' WHERE id = $1", [HOME]);
    expect(await list()).toMatch(/second kept share is not paid/);
    await paid(HOME);
    expect(await list()).not.toMatch(/vetting|kept share/);
  });

  it("the vetting record is never a buyer, and the seller can't point to another one or change the checked name", async () => {
    await vetted();
    await home(HOME, 1);
    expect(await failure("INSERT INTO pod_reservations (property_id, buyer_account_id) VALUES ($1, $2)", [HOME, VETTING])).toMatch(/can't reserve a share/);
    expect(await failure("UPDATE buyer_accounts SET golden_ticket_issued = true WHERE id = $1", [VETTING])).toMatch(/never gets a Golden Ticket/);
    expect(await asSeller("UPDATE sellers SET vetting_account_id = $2 WHERE id = $1", [SELLER, BUYER_ACCOUNT])).toMatch(/Only divieight/);
    expect(await asSeller("UPDATE sellers SET full_name = 'New Name' WHERE id = $1", [SELLER])).toMatch(/already checked/);
    expect(await asSeller("UPDATE sellers SET phone = '555' WHERE id = $1", [SELLER])).toBe("");
    expect(await asSeller("INSERT INTO seller_owner_acknowledgments (seller_id, topic, text_version, text_hash, text_shown) VALUES ($1, 'holding_period', 'v2', 'h', 'x')", [SELLER])).toMatch(/permission denied/);
  });

  const cap = (n: number, account: string | null, seller: string | null = null) =>
    raw("INSERT INTO cap_table_entries (property_id, share_number, holder_type, buyer_account_id, seller_id, retention_lock_expires_at) VALUES ($1, $2, $3, $4, $5, now())", [HOME, n, seller ? "retained_seller" : "buyer_account", account, seller]);
  const sell = (key: string, share = 3, listing = LISTING, sale = SALE) => async () => {
    await raw("INSERT INTO resale_listings (id, property_id, share_number, seller_holder_key, seller_user_id, asking_price, rofr_closes_at, status) VALUES ($1, $2, $3, $4, $5, 1000, now() + interval '1 day', 'rofr_exercised')", [listing, HOME, share, OTHER_ACCOUNT, U(3)]);
    return failure("INSERT INTO resale_transactions (id, listing_id, buyer_holder_key, buyer_user_id, price, status) VALUES ($1, $2, $3, $4, 1000, 'pending_closing')", [sale, listing, key, BUYER]);
  };

  it("a third share by resale is refused, and a purchase waiting to close counts", async () => {
    await home(HOME, 1);
    await cap(1, null, SELLER);
    await cap(2, BUYER_ACCOUNT);
    for (const n of [3, 4]) await cap(n, OTHER_ACCOUNT);
    expect(await sell(BUYER_ACCOUNT)()).toBe("");
    expect(await sell(BUYER_ACCOUNT, 4, U(42), U(52))()).toMatch(/HOLDING_LIMIT/);
    await raw("UPDATE resale_listings SET status = 'rofr_open' WHERE id = $1", [U(42)]);
    expect(await failure("INSERT INTO resale_rofr_elections (listing_id, holder_key, status) VALUES ($1, $2, 'active')", [U(42), BUYER_ACCOUNT])).toMatch(/HOLDING_LIMIT/);
    // A seller who keeps one share can buy one more, like any owner.
    await raw("UPDATE resale_transactions SET status = 'cancelled' WHERE id = $1", [SALE]);
    expect(await failure("INSERT INTO resale_transactions (id, listing_id, buyer_holder_key, buyer_user_id, price, status) VALUES ($1, $2, $3, $4, 1000, 'pending_closing')", [U(53), U(42), `seller:${SELLER}`, SELLER])).toBe("");
  });

  it("the cap table itself never moves a share to an owner with two", async () => {
    await home(HOME, 1);
    for (const n of [1, 2]) await cap(n, BUYER_ACCOUNT);
    await cap(3, OTHER_ACCOUNT);
    expect(await failure("UPDATE cap_table_entries SET buyer_account_id = $2 WHERE property_id = $1 AND share_number = 3", [HOME, BUYER_ACCOUNT])).toMatch(/HOLDING_LIMIT/);
    expect(await failure("UPDATE cap_table_entries SET acquisition_date = now() WHERE property_id = $1 AND share_number = 1", [HOME])).toBe("");
  });

  it("a reservation of three shares is refused", async () => {
    await home(HOME, 1);
    expect(await failure("INSERT INTO pod_reservations (property_id, buyer_account_id, shares_reserved) VALUES ($1, $2, 3)", [HOME, BUYER_ACCOUNT])).not.toBe("");
  });

  it("is safe to run again", async () => {
    await pg.exec(readFileSync("two-share-limit.sql", "utf8"));
  });
});
