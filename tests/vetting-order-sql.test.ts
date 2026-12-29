import { readFileSync } from "node:fs";
import { beforeAll, describe, expect, it } from "vitest";
import { PGLITE_AVAILABLE, type Db } from "./helpers/fresh-db";

/** vetting-order.sql: approving uploaded documents moves the account to its next step. */
let pg: Db;
const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;

beforeAll(async () => {
  if (!PGLITE_AVAILABLE) return;
  const { PGlite } = (await import(/* @vite-ignore */ "@electric-sql/pglite" as string)) as { PGlite: new () => Db };
  pg = new PGlite();
  await pg.exec(`
    CREATE ROLE anon NOLOGIN; CREATE ROLE authenticated NOLOGIN;
    CREATE TABLE buyer_accounts (id uuid PRIMARY KEY, onboarding_status text, liquidity_status text DEFAULT 'manual_review_pending', liquidity_verified boolean DEFAULT false);
    CREATE TABLE account_members (id uuid PRIMARY KEY, buyer_account_id uuid, role text, status text);
    CREATE TABLE signed_documents (buyer_account_id uuid, account_member_id uuid, document_type text);
  `);
  const sql = readFileSync("vetting-order.sql", "utf8");
  await pg.exec(sql);
  await pg.exec(sql); // safe to re-run
});

/** An account with a holder and a second person; returns its status after the update. */
let n = 0;
async function after(set: string, signed: Array<"holder" | "old-holder" | "second">, start = "liquidity_pending", second = "active") {
  const [a, h, s] = [id(++n), id(++n), id(++n)];
  await pg.query("INSERT INTO buyer_accounts (id, onboarding_status) VALUES ($1, $2)", [a, start]);
  await pg.query("INSERT INTO account_members VALUES ($2, $1, 'primary', 'active'), ($3, $1, 'member', $4)", [a, h, s, second]);
  for (const who of signed) await pg.query("INSERT INTO signed_documents VALUES ($1, $2, 'HOLD_HARMLESS')", [a, who === "holder" ? h : who === "second" ? s : null]);
  await pg.query(`UPDATE buyer_accounts SET ${set} WHERE id = $1`, [a]);
  return (await pg.query("SELECT onboarding_status FROM buyer_accounts WHERE id = $1", [a])).rows[0]!.onboarding_status;
}
const APPROVE = "liquidity_status = 'manually_approved'";

describe.skipIf(!PGLITE_AVAILABLE)("vetting-order.sql", () => {
  it("goes to the Hold Harmless while anyone still has to sign, and past it when everyone has", async () => {
    expect(await after(APPROVE, [])).toBe("hold_harmless_pending");
    expect(await after("liquidity_verified = true", ["holder"])).toBe("hold_harmless_pending");
    expect(await after(APPROVE, ["holder", "second"])).toBe("golden_ticket_pending");
    expect(await after(APPROVE, ["old-holder", "second"])).toBe("golden_ticket_pending");
    expect(await after(APPROVE, ["old-holder"])).toBe("hold_harmless_pending");
    expect(await after(APPROVE, ["holder"], "liquidity_pending", "removed")).toBe("golden_ticket_pending");
  });

  it("leaves every other step and every other change alone", async () => {
    for (const s of ["vetting_pending", "golden_ticket_pending", "active", "archived"]) expect(await after(APPROVE, [], s)).toBe(s);
    expect(await after("liquidity_status = 'insufficient'", [])).toBe("liquidity_pending");
  });
});
