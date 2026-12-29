import { readFileSync } from "node:fs";
import { beforeAll, describe, expect, it } from "vitest";
import { PGLITE_AVAILABLE, type Db } from "./helpers/fresh-db";

/** identity-provider.sql: append-only scans, no buyer read of screenings, and the copied hourly job. */
let pg: Db;
const M = "00000000-0000-4000-8000-000000000001";
const A = "00000000-0000-4000-8000-000000000002";
const sql = readFileSync("identity-provider.sql", "utf8");
const failure = async (q: string) => pg.query(q).then(() => "", (e: Error) => e.message);
const rows = async (q: string) => (await pg.query(q)).rows;

beforeAll(async () => {
  if (!PGLITE_AVAILABLE) return;
  const { PGlite } = (await import(/* @vite-ignore */ "@electric-sql/pglite" as string)) as { PGlite: new () => Db };
  pg = new PGlite();
  await pg.exec(`
    CREATE ROLE anon NOLOGIN; CREATE ROLE authenticated NOLOGIN; CREATE ROLE service_role NOLOGIN BYPASSRLS;
    CREATE SCHEMA auth; CREATE SCHEMA cron;
    GRANT USAGE ON SCHEMA public, auth TO anon, authenticated, service_role;
    CREATE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql AS 'SELECT NULL::uuid';
    CREATE FUNCTION public.has_role(uuid, text) RETURNS boolean LANGUAGE sql AS 'SELECT false';
    CREATE TABLE buyer_accounts (id uuid PRIMARY KEY, auth_user_id uuid);
    CREATE TABLE account_members (id uuid PRIMARY KEY, buyer_account_id uuid, status text DEFAULT 'active');
    CREATE TABLE eligibility_declarations (id uuid PRIMARY KEY);
    CREATE SCHEMA storage; CREATE TABLE storage.buckets (id text PRIMARY KEY, name text, public boolean); CREATE TABLE storage.objects (bucket_id text, name text);
    CREATE FUNCTION storage.foldername(text) RETURNS text[] LANGUAGE sql AS $$ SELECT string_to_array($1, '/') $$;
    INSERT INTO buyer_accounts VALUES ('${A}'); INSERT INTO account_members VALUES ('${M}', '${A}');
    CREATE TABLE cron.job (jobid bigserial, jobname text, schedule text, command text);
    CREATE FUNCTION cron.schedule(text, text, text) RETURNS bigint LANGUAGE sql AS 'INSERT INTO cron.job (jobname, schedule, command) VALUES ($1, $2, $3) RETURNING jobid';
    CREATE FUNCTION cron.unschedule(bigint) RETURNS boolean LANGUAGE sql AS 'DELETE FROM cron.job WHERE jobid = $1 RETURNING true';
  `);
  await pg.exec(readFileSync("member-liveness.sql", "utf8"));
  await pg.exec(readFileSync("eligibility-results.sql", "utf8"));
  await pg.exec(sql); // the jobs aren't scheduled yet: it still applies
  await pg.query("INSERT INTO cron.job (jobname, schedule, command) VALUES ('divieight-held-reminders', '0 5 * * *', 'SELECT post(''https://app/api/public/held-reminder-sweep'', ''the-secret'')')");
  await pg.exec(sql);
  await pg.exec(sql);
});

describe.skipIf(!PGLITE_AVAILABLE)("identity-provider.sql", () => {
  it("copies the scheduled job once, with its address and secret, and leaves the original", async () => {
    expect(await rows("SELECT jobname, schedule, command FROM cron.job ORDER BY jobname")).toEqual([
      expect.objectContaining({ jobname: "divieight-held-reminders" }),
      { jobname: "divieight-identity-screening", schedule: "55 * * * *", command: "SELECT post('https://app/api/public/identity-screening-sweep', 'the-secret')" },
    ]);
  });

  it("a signed-in person can't read screenings, results or scans", async () => {
    await pg.exec("SET ROLE authenticated");
    for (const t of ["member_sanctions_screenings", "eligibility_results", "member_id_scans"]) expect(await failure(`SELECT * FROM ${t}`), t).toMatch(/permission denied/);
    await pg.exec("RESET ROLE");
  });

  it("the server adds scans and never changes one", async () => {
    await pg.exec("SET ROLE service_role");
    expect(await failure(`INSERT INTO member_id_scans (account_member_id, buyer_account_id, provider, status, checked_at) VALUES ('${M}', '${A}', 'simulated', 'passed', now())`)).toBe("");
    expect(await failure("UPDATE member_id_scans SET status = 'failed'")).toMatch(/permission denied/);
    await pg.exec("RESET ROLE");
    expect(await failure("UPDATE member_id_scans SET status = 'failed'")).toMatch(/append-only/);
    expect(await failure("DELETE FROM member_id_scans")).toMatch(/append-only/);
  });

  it("a selfie attempt takes its answer and reference once, and nothing after", async () => {
    await pg.query(`INSERT INTO member_liveness_checks (account_member_id, buyer_account_id, id_document_ref, selfie_url, status) VALUES ('${M}', '${A}', 'i', 's', 'pending')`);
    expect(await failure("UPDATE member_liveness_checks SET selfie_url = 'other'")).toMatch(/can't be changed/);
    expect(await failure("UPDATE member_liveness_checks SET status = 'passed', checked_at = now(), provider_reference = 'r1'")).toBe("");
    expect(await failure("UPDATE member_liveness_checks SET provider_reference = 'r2'")).toMatch(/can't be changed/);
  });
});
