/**
 * protect-buyer-status.sql on the real schema (PGlite, built from the repository's own SQL). First the problem: with the grants and the policy as they were,
 * a buyer marks themselves verified and issues their own Golden Ticket. Then the same after the script. Skips when PGlite isn't installed.
 */
import { beforeAll, describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { PGLITE_AVAILABLE, buildFreshDb, type Db } from "./helpers/fresh-db";

const U = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const [ALICE, ADMIN, NEW, SIGNUP] = [U(1), U(2), U(3), U(4)];
const [ACCOUNT, MEMBER] = [U(11), U(21)];
let pg: Db;
let columns: Array<{ name: string; type: string; udt: string }> = [];
let allowed: string[] = [];
const before = { ticket: false, member: "", signature: "", newRow: "" };

const rows = async (sql: string, p?: unknown[]) => (await pg.query(sql, p)).rows;
const failure = (sql: string, p?: unknown[]) => pg.query(sql, p).then(() => "", (e: Error) => e.message);
async function as<T>(role: "authenticated" | "service_role", uid: string, fn: () => Promise<T>): Promise<T> {
  await pg.exec(`SET SESSION AUTHORIZATION authenticator; SET ROLE ${role}; SELECT set_config('request.jwt.claim.sub', '${uid}', false)`);
  try {
    return await fn();
  } finally {
    await pg.exec("RESET ROLE; SET SESSION AUTHORIZATION postgres; SELECT set_config('request.jwt.claim.sub', '', false)");
  }
}
const account = async () => (await rows("SELECT * FROM public.buyer_accounts WHERE id = $1", [ACCOUNT]))[0]!;
const sign = (type: string) =>
  failure("INSERT INTO public.signed_documents (buyer_account_id, account_member_id, document_type, document_version, signed_name) VALUES ($1, $2, $3, 'v1', 'Alice A')", [ACCOUNT, MEMBER, type]);

/** A value for the column that differs from what is there now. */
function other(c: { name: string; type: string; udt: string }, current: unknown, labels: Record<string, string[]>): unknown {
  if (c.type === "boolean") return !current;
  if (c.type === "uuid") return U(999);
  if (c.type.startsWith("timestamp")) return "2020-01-01T00:00:00Z";
  if (c.type === "date") return "2020-01-01";
  if (["integer", "bigint", "smallint", "numeric"].includes(c.type)) return Number(current ?? 0) + 7;
  if (c.type === "jsonb" || c.type === "json") return JSON.stringify([{ zip: "00000" }]);
  if (c.type === "ARRAY") return "{changed}";
  if (c.type === "USER-DEFINED") return (labels[c.udt] ?? []).find((l) => l !== current);
  return "changed";
}

beforeAll(async () => {
  if (!PGLITE_AVAILABLE) return;
  ({ pg } = await buildFreshDb());
  await pg.exec("SET session_replication_role = replica");
  for (const id of [ALICE, ADMIN, NEW]) await pg.query("INSERT INTO auth.users (id, email) VALUES ($1, $2)", [id, `${id.slice(-2)}@t.invalid`]);
  await pg.query("INSERT INTO public.user_roles (user_id, role) VALUES ($1, 'admin')", [ADMIN]);
  await pg.query("INSERT INTO public.buyer_accounts (id, auth_user_id, email) VALUES ($1, $2, 'a@t.invalid')", [ACCOUNT, ALICE]);
  await pg.query("INSERT INTO public.account_members (id, buyer_account_id, full_name, role, status) VALUES ($1, $2, 'Alice A', 'primary', 'active')", [MEMBER, ACCOUNT]);
  await pg.exec("RESET session_replication_role");
  columns = (await rows("SELECT column_name AS name, data_type AS type, udt_name AS udt FROM information_schema.columns WHERE table_schema = 'public' AND table_name = 'buyer_accounts' ORDER BY ordinal_position")) as typeof columns;
  allowed = (await rows("SELECT public.buyer_account_browser_columns() AS c"))[0]!.c as string[];

  // The problem, with the original grants and policies put back for a moment.
  await pg.exec("BEGIN");
  await pg.exec(`
    DROP TRIGGER buyer_accounts_status_guard ON public.buyer_accounts;
    GRANT INSERT ON public.buyer_accounts TO authenticated;
    GRANT INSERT, UPDATE ON public.account_members TO authenticated;
    CREATE POLICY "Buyers update their own account members" ON public.account_members FOR UPDATE TO authenticated
      USING (EXISTS (SELECT 1 FROM public.buyer_accounts b WHERE b.id = buyer_account_id AND b.auth_user_id = auth.uid()));
    DROP POLICY IF EXISTS "Buyers can create their own signed documents" ON public.signed_documents;
    CREATE POLICY "Buyers can create their own signed documents" ON public.signed_documents FOR INSERT TO authenticated
      WITH CHECK (EXISTS (SELECT 1 FROM public.buyer_accounts b WHERE b.id = buyer_account_id AND b.auth_user_id = auth.uid()));
    SET LOCAL ROLE authenticated; SELECT set_config('request.jwt.claim.sub', '${ALICE}', true);`);
  await pg.query("UPDATE public.account_members SET vetting_status = 'cleared', id_document_url = 'x' WHERE id = $1", [MEMBER]);
  await pg.query("INSERT INTO public.signed_documents (buyer_account_id, account_member_id, document_type, document_version, signed_name) VALUES ($1, $2, 'PRA', 'v1', 'Alice A')", [ACCOUNT, MEMBER]);
  await pg.query("UPDATE public.buyer_accounts SET golden_ticket_issued = true, liquidity_verified = true WHERE id = $1", [ACCOUNT]);
  await pg.exec(`SELECT set_config('request.jwt.claim.sub', '${NEW}', true)`);
  await pg.query("INSERT INTO public.buyer_accounts (auth_user_id, email, golden_ticket_issued) VALUES ($1, 'n@t.invalid', true)", [NEW]);
  await pg.exec("RESET ROLE");
  before.ticket = (await account()).golden_ticket_issued as boolean;
  before.member = (await rows("SELECT vetting_status FROM public.account_members WHERE id = $1", [MEMBER]))[0]!.vetting_status as string;
  before.signature = String((await rows("SELECT count(*)::int AS n FROM public.signed_documents WHERE document_type = 'PRA'"))[0]!.n);
  before.newRow = String((await rows("SELECT golden_ticket_issued FROM public.buyer_accounts WHERE auth_user_id = $1", [NEW]))[0]!.golden_ticket_issued);
  await pg.exec("ROLLBACK");
}, 600_000);

describe.skipIf(!PGLITE_AVAILABLE)("protect-buyer-status.sql", () => {
  it("the problem: before it, a buyer could verify themselves and issue their own Golden Ticket", () => {
    expect(before).toEqual({ ticket: true, member: "cleared", signature: "1", newRow: "true" });
  });

  it("refuses a buyer's direct change to every column that isn't on the short allowed list, and changes nothing", async () => {
    const labels: Record<string, string[]> = {};
    for (const r of await rows("SELECT t.typname, e.enumlabel FROM pg_enum e JOIN pg_type t ON t.oid = e.enumtypid")) (labels[r.typname as string] ??= []).push(r.enumlabel as string);
    const now = await account();
    const guarded = columns.filter((c) => !allowed.includes(c.name));
    expect(guarded.map((c) => c.name)).toEqual(expect.arrayContaining(["golden_ticket_issued", "golden_ticket_issued_at", "liquidity_verified", "liquidity_verified_at", "liquidity_status", "priority_rank", "priority_rank_timestamp", "onboarding_status", "target_budget", "plaid_consent_at"]));
    for (const c of guarded) {
      const error = await as("authenticated", ALICE, () => failure(`UPDATE public.buyer_accounts SET "${c.name}" = $1 WHERE id = $2`, [other(c, now[c.name], labels), ACCOUNT]));
      expect(error, c.name).toMatch(new RegExp(`Only divieight can change this on a buyer account: .*${c.name}|row-level security`));
    }
    expect(await account()).toEqual(now);
  });

  it("protects a column added later without another script", async () => {
    await pg.exec("BEGIN; ALTER TABLE public.buyer_accounts ADD COLUMN tomorrow text");
    await pg.exec(`SET LOCAL ROLE authenticated; SELECT set_config('request.jwt.claim.sub', '${ALICE}', true)`);
    expect(await failure("UPDATE public.buyer_accounts SET tomorrow = 'x' WHERE id = $1", [ACCOUNT])).toMatch(/Only divieight can change this.*tomorrow/);
    await pg.exec("ROLLBACK");
  });

  it("a buyer still changes what is theirs: activity, perks and phone", async () => {
    await as("authenticated", ALICE, async () => {
      expect(await failure("UPDATE public.buyer_accounts SET last_activity_at = now(), stall_warning_sent_at = NULL, lifestyle_perks_consent = true, phone = '555' WHERE id = $1", [ACCOUNT])).toBe("");
    });
    expect(await account()).toMatchObject({ phone: "555", lifestyle_perks_consent: true });
  });

  it("the server and an admin can still change the status", async () => {
    const set = "UPDATE public.buyer_accounts SET liquidity_status = $1 WHERE id = $2 RETURNING id";
    expect(await as("service_role", "", () => rows(set, ["insufficient", ACCOUNT]))).toHaveLength(1);
    expect(await as("authenticated", ADMIN, () => rows(set, ["pending", ACCOUNT]))).toHaveLength(1);
  });

  it("a new account from the browser carries only the login, email and phone; the rest is at its default", async () => {
    await as("authenticated", NEW, async () => {
      for (const col of ["golden_ticket_issued", "liquidity_verified"]) {
        expect(await failure(`INSERT INTO public.buyer_accounts (auth_user_id, email, ${col}) VALUES ($1, 'n@t.invalid', true)`, [NEW]), col).toMatch(/permission denied/);
      }
      expect(await failure("INSERT INTO public.buyer_accounts (auth_user_id, email, onboarding_status) VALUES ($1, 'n@t.invalid', 'active')", [NEW])).toMatch(/permission denied/);
      // What ensureBuyerAccount (src/lib/buyer.ts) does for a Google sign-up.
      const [made] = await rows("INSERT INTO public.buyer_accounts (auth_user_id, email, phone) VALUES ($1, 'n@t.invalid', NULL) RETURNING id, onboarding_status, golden_ticket_issued", [NEW]);
      expect(made).toMatchObject({ onboarding_status: "not_started", golden_ticket_issued: false });
      expect(await failure("INSERT INTO public.account_members (buyer_account_id, full_name, role, email, vetting_status) VALUES ($1, 'New N', 'primary', 'n@t.invalid', 'cleared')", [made!.id])).toMatch(/permission denied/);
      expect(await failure("INSERT INTO public.account_members (buyer_account_id, full_name, role, email) VALUES ($1, 'New N', 'primary', 'n@t.invalid')", [made!.id])).toBe("");
    });
  });

  it("registering by email still makes the account and its holder", async () => {
    await pg.query("INSERT INTO auth.users (id, email, raw_user_meta_data) VALUES ($1, 's@t.invalid', '{\"account_type\":\"buyer\",\"full_name\":\"Sam S\"}')", [SIGNUP]);
    const made = await rows("SELECT m.full_name FROM public.buyer_accounts b JOIN public.account_members m ON m.buyer_account_id = b.id WHERE b.auth_user_id = $1", [SIGNUP]);
    expect(made).toEqual([{ full_name: "Sam S" }]);
  });

  it("identity, selfie and eligibility results can't be written by the buyer", async () => {
    await as("authenticated", ALICE, async () => {
      for (const set of ["vetting_status = 'cleared'", "id_document_url = 'x'", "date_of_birth = '1980-01-01'", "full_name = 'Someone Else'"]) {
        expect(await failure(`UPDATE public.account_members SET ${set} WHERE id = $1`, [MEMBER]), set).toMatch(/permission denied/);
      }
      for (const t of ["member_liveness_checks", "eligibility_results", "eligibility_declarations", "eligibility_page_acknowledgements", "member_plaid_consents", "member_w9"]) {
        expect(await failure(`INSERT INTO public.${t} (account_member_id, buyer_account_id) VALUES ($1, $2)`, [MEMBER, ACCOUNT]), t).toMatch(/permission denied/);
      }
    });
  });

  it("the PRA and the Hold Harmless can't be written directly, and neither can the advice notice", async () => {
    await as("authenticated", ALICE, async () => {
      expect(await sign("PRA")).toMatch(/row-level security/);
      expect(await sign("HOLD_HARMLESS")).toMatch(/row-level security/);
      expect(await sign("block_5_independent_advice")).toContain("row-level security");
      // Nor by calling it a seller's document.
      expect(await failure("INSERT INTO public.signed_documents (seller_id, buyer_account_id, account_member_id, document_type, document_version, signed_name) VALUES ($1, $2, $3, 'PRA', 'v1', 'Alice A')", [ALICE, ACCOUNT, MEMBER])).toMatch(/row-level security/);
    });
  });

  it("is safe to run again", async () => {
    await pg.exec(readFileSync("protect-buyer-status.sql", "utf8"));
    expect(await as("authenticated", ALICE, () => failure("UPDATE public.buyer_accounts SET golden_ticket_issued = true WHERE id = $1", [ACCOUNT]))).toMatch(/Only divieight/);
  });
});
