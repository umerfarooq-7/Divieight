/** Owners are people: the W-9 of a buyer, or of a seller who keeps shares, is an individual's with an SSN or an ITIN. Server and database. */
import { readFileSync } from "node:fs";
import { randomBytes } from "node:crypto";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { harness } from "./setup";
import { IDS, USERS, seedPod } from "./fixtures";
import { PGLITE_AVAILABLE, type Db } from "./helpers/fresh-db";
import { getMyW9, listEntityOwnerW9s, submitW9Fn } from "@/lib/member-steps.functions";
import { submitSellerW9 } from "@/lib/seller-w9.server";
import { TAX_CLASSIFICATIONS, classificationLabel, normalizeTin, ownerTinKinds } from "@/lib/w9";

const db = () => harness.db;
beforeEach(() => {
  vi.stubEnv("W9_TIN_ENCRYPTION_KEY", randomBytes(32).toString("base64"));
  seedPod(db());
  for (const m of db().table("account_members")) Object.assign(m, { status: "active", role: m.role === "secondary" ? "member" : m.role });
  db().seed("sellers", [{ id: IDS.seller, full_name: "Sam Seller", exit_type: "full_exit" }]);
});
afterEach(() => vi.unstubAllEnvs());

const buyer = (o: Record<string, string> = {}) => {
  harness.userId = USERS.b1;
  return submitW9Fn({ data: { actingMemberId: IDS.b1m1, legalName: "Alice One", taxClassification: "individual", address: "1 Main St", tinKind: "ssn", tin: "123-45-6789", signedName: "Alice One", ...o } });
};
const seller = (o: Record<string, string> = {}) =>
  submitSellerW9(db() as never, { userId: IDS.seller, legalName: "Seller Homes LLC", taxClassification: "llc", address: "1 Main St", tinKind: "ein", tin: "12-3456789", signedName: "Sam Seller", request: { ip: null, userAgent: null }, ...o } as never);

describe("a buyer", () => {
  it("(1) can't send another classification or an EIN, and nothing is saved", async () => {
    for (const c of TAX_CLASSIFICATIONS.filter((x) => x.value !== "individual")) await expect(buyer({ taxClassification: c.value })).rejects.toThrow("Shares are held by people, in their own names.");
    await expect(buyer({ tinKind: "ein", tin: "12-3456789" })).rejects.toThrow("not an Employer Identification Number");
    expect(db().table("member_w9")).toEqual([]);
    expect(db().table("member_w9_tin_secrets")).toEqual([]);
    expect(ownerTinKinds()).toEqual(["ssn", "itin"]);
  });

  it("can file with an ITIN", async () => {
    expect((await buyer({ tinKind: "itin", tin: "912-70-1234" })).w9).toMatchObject({ tin_kind: "itin", tin_last4: "1234", tax_classification: "individual" });
  });

  it("an ITIN is checked: it starts with 9 and has a middle pair that is issued", () => {
    for (const good of ["912-50-1234", "912 65 1234", "999-88-0001", "900-92-1234", "912-94-1234"]) expect(normalizeTin(good, "itin")).toMatch(/^9\d{8}$/);
    for (const bad of ["123-70-1234", "912-49-1234", "912-66-1234", "912-89-1234", "912-93-1234"]) expect(() => normalizeTin(bad, "itin")).toThrow("valid ITIN");
    expect(() => normalizeTin("912-70-123", "itin")).toThrow("9-digit");
    expect(() => normalizeTin("912-70-1234", "ssn")).toThrow("valid Social Security");
  });
});

describe("a seller", () => {
  it("(2) who sells every share can still be an LLC", async () => {
    expect((await seller()).w9).toMatchObject({ tax_classification: "llc", tin_kind: "ein" });
  });

  it("who keeps a share is an owner: the buyer's rule", async () => {
    db().table("sellers")[0]!.exit_type = "hybrid_exit";
    await expect(seller()).rejects.toThrow("Shares are held by people");
    expect(db().table("seller_w9_tin_secrets")).toEqual([]);
    expect((await seller({ taxClassification: "individual", tinKind: "itin", tin: "912-70-1234" })).w9.tin_kind).toBe("itin");
  });
});

describe("forms from before the rule", () => {
  it("(4) still open, and the admin sees them listed without a tax number", async () => {
    const old = { address: "1 Main", tin_last4: "6789", signed_at: "2026-01-01T00:00:00Z" };
    db().seed("member_w9", [{ id: "w-old", account_member_id: IDS.b1m1, legal_name: "Alice Trust", tax_classification: "trust_estate", tin_kind: "ein", signed_name: "Alice One", ...old }]);
    db().seed("member_w9", [{ id: "w-ok", account_member_id: IDS.b2m1, legal_name: "Carol Two", tax_classification: "individual", tin_kind: "ssn", signed_name: "Carol Two", ...old }]);
    db().seed("seller_w9", [{ id: "s-full", seller_id: IDS.seller, legal_name: "Seller LLC", tax_classification: "llc", tin_kind: "ein", signed_name: "Sam Seller", ...old }]);
    harness.userId = USERS.b1;
    expect((await getMyW9({ data: { actingMemberId: IDS.b1m1 } })).w9).toMatchObject({ tax_classification: "trust_estate" });
    expect(classificationLabel("trust_estate")).toBe("Trust / estate");
    await expect(listEntityOwnerW9s()).rejects.toThrow("Not authorized");
    harness.userId = USERS.admin;
    // The full-exit seller's LLC is allowed, so it isn't listed.
    expect(await listEntityOwnerW9s()).toEqual([{ id: "w-old", filedBy: "buyer", legalName: "Alice Trust", classification: "Trust / estate", tinKind: "ein", signedAt: old.signed_at }]);
    db().table("sellers")[0]!.exit_type = "hybrid_exit";
    const all = await listEntityOwnerW9s();
    expect(all.map((w) => w.filedBy)).toEqual(["buyer", "seller"]);
    expect(JSON.stringify(all)).not.toContain("6789");
  });
});

describe.skipIf(!PGLITE_AVAILABLE)("people-only-buyers.sql", () => {
  let pg: Db;
  const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
  const file = (table: string, who: string, n: number, classification: string, kind: string) =>
    pg
      .query(`INSERT INTO ${table} (${table === "seller_w9" ? "seller_id" : "account_member_id"}, legal_name, tax_classification, tin_kind, signed_at) VALUES ($1, $2, $3, $4, now())`, [id(n), who, classification, kind])
      .then(() => "", (e: Error) => e.message);

  beforeAll(async () => {
    const { PGlite } = (await import(/* @vite-ignore */ "@electric-sql/pglite" as string)) as { PGlite: new () => Db };
    pg = new PGlite();
    const w9 = (who: string) => `(id uuid PRIMARY KEY DEFAULT gen_random_uuid(), ${who} uuid, legal_name text, tax_classification text, tin_kind text NOT NULL CHECK (tin_kind IN ('ssn', 'ein')), signed_at timestamptz)`;
    await pg.exec(`
      CREATE TABLE sellers (id uuid, exit_type text); CREATE TABLE properties (seller_id uuid, exit_type text);
      CREATE TABLE member_w9 ${w9("account_member_id")}; CREATE TABLE seller_w9 ${w9("seller_id")};
      INSERT INTO sellers VALUES ('${id(1)}', 'full_exit'), ('${id(2)}', 'hybrid_exit');`);
    expect(await file("member_w9", "Old Trust", 9, "trust_estate", "ein")).toBe("");
    const sql = readFileSync("people-only-buyers.sql", "utf8");
    await pg.exec(sql);
    await pg.exec(sql); // safe to run again
  });

  it("the database refuses a company as an owner, accepts an ITIN, and keeps and lists what is on file", async () => {
    expect(await file("member_w9", "Acme LLC", 1, "llc", "ein")).toContain("Shares are held by people");
    expect(await file("member_w9", "Acme", 1, "individual", "ein")).toContain("Shares are held by people");
    expect(await file("member_w9", "Ann", 1, "individual", "itin")).toBe("");
    expect(await file("seller_w9", "Full LLC", 1, "llc", "ein")).toBe("");
    expect(await file("seller_w9", "Hybrid LLC", 2, "llc", "ein")).toContain("Shares are held by people");
    expect(await file("seller_w9", "Sam", 2, "individual", "ssn")).toBe("");
    const sql = readFileSync("people-only-buyers.sql", "utf8");
    const listed = (await pg.query(sql.slice(sql.lastIndexOf("SELECT 'buyer'")))).rows;
    expect(listed.map((r) => r.legal_name)).toEqual(["Old Trust"]);
    await pg.query("UPDATE sellers SET exit_type = 'hybrid_exit'");
    expect((await pg.query(sql.slice(sql.lastIndexOf("SELECT 'buyer'")))).rows.map((r) => r.legal_name)).toEqual(["Old Trust", "Full LLC"]);
  });
});
