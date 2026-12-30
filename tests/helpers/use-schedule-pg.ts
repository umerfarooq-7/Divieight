/** A Postgres (PGlite) with use-schedule.sql as written, on small stand-ins for the tables it builds on. */
import { readFileSync } from "node:fs";
import type { Db } from "./fresh-db";

export const U = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
/** Buyer Account n, its holder's login, and its second person's login. */
export const ACCOUNT = (n: number) => U(100 + n);
export const LOGIN = (n: number) => U(200 + n);
export const SECOND_LOGIN = (n: number) => U(300 + n);
export const SELLER = U(400);
export const ADMIN = U(500);
export const HOME = U(1000);
export const OTHER_HOME = U(1001);
export const USE_SCHEDULE_SQL = readFileSync("use-schedule.sql", "utf8");
export const USE_SCHEDULE_CREDITS_SQL = readFileSync("use-schedule-credits.sql", "utf8");
export const USE_SCHEDULE_EXCHANGES_SQL = readFileSync("use-schedule-exchanges.sql", "utf8");

/** Accounts 1 to 8 hold shares 1 to 8 of HOME. Account 9 holds a share of OTHER_HOME. */
export async function useScheduleDb(): Promise<Db> {
  const { PGlite } = (await import(/* @vite-ignore */ "@electric-sql/pglite" as string)) as {
    PGlite: new (o?: Record<string, unknown>) => Db;
  };
  // A date stays a plain date, as the Supabase client gives it.
  const pg = new PGlite({ parsers: { 1082: (v: string) => v } });
  await pg.exec(`
    CREATE ROLE anon NOLOGIN; CREATE ROLE authenticated NOLOGIN; CREATE ROLE service_role NOLOGIN BYPASSRLS;
    CREATE SCHEMA auth; GRANT USAGE ON SCHEMA public, auth TO anon, authenticated, service_role;
    CREATE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql STABLE AS $$ SELECT NULLIF(current_setting('test.uid', true), '')::uuid $$;
    CREATE FUNCTION public.has_role(_u uuid, _r text) RETURNS boolean LANGUAGE sql STABLE AS $$ SELECT _r = 'admin' AND _u = '${ADMIN}'::uuid $$;
    CREATE TABLE properties (id uuid PRIMARY KEY, seller_id uuid, address text, city text, state text, listing_status text DEFAULT 'forming', exit_type text, retained_shares integer,
      anticipated_closing_date date, deed_recorded_at timestamptz);
    CREATE TABLE buyer_accounts (id uuid PRIMARY KEY, auth_user_id uuid, email text);
    CREATE TABLE account_members (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), buyer_account_id uuid, auth_user_id uuid, full_name text, email text, role text, status text DEFAULT 'active');
    CREATE TABLE sellers (id uuid PRIMARY KEY, full_name text, email text);
    CREATE TABLE user_roles (user_id uuid, role text);
    CREATE TABLE authorization_requests (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), property_id uuid, status text, action_type text);
    CREATE TABLE notifications (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), seller_id uuid, message text, type text, property_id uuid, dedupe_key text, created_at timestamptz DEFAULT now(), UNIQUE (seller_id, dedupe_key));
    CREATE TABLE owner_notification_preferences (user_id uuid, type text, email_enabled boolean);
    CREATE TABLE cap_table_entries (property_id uuid, share_number integer, holder_type text, buyer_account_id uuid, seller_id uuid, account_member_names text[], acquisition_date timestamptz DEFAULT now());
    CREATE TABLE property_priority_ranks (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), seq bigserial, property_id uuid, buyer_account_id uuid, seller_id uuid, ranked_at timestamptz(3), status text DEFAULT 'active', created_at timestamptz DEFAULT now());
    CREATE TABLE audit_log (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), actor_id uuid, actor_type text, action_type text, entity_type text, entity_id text, metadata jsonb, created_at timestamptz DEFAULT now());
    CREATE FUNCTION public.login_on_account(_user uuid, _account uuid) RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER AS $$
      SELECT EXISTS (SELECT 1 FROM public.buyer_accounts b WHERE b.id = _account AND b.auth_user_id = _user) OR EXISTS (SELECT 1 FROM public.account_members m WHERE m.buyer_account_id = _account AND m.auth_user_id = _user AND m.status = 'active') $$;
    CREATE FUNCTION public.is_own_holder_key(_user uuid, _holder_key text) RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER AS $$
      SELECT _user IS NOT NULL AND (_holder_key = 'seller:' || _user::text OR EXISTS (SELECT 1 FROM public.buyer_accounts b WHERE b.id::text = _holder_key AND public.login_on_account(_user, b.id))) $$;
    CREATE FUNCTION public.is_property_owner(_user uuid, _property uuid) RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER AS $$
      SELECT EXISTS (SELECT 1 FROM public.cap_table_entries c WHERE c.property_id = _property AND ((c.holder_type = 'buyer_account' AND public.login_on_account(_user, c.buyer_account_id)) OR (c.holder_type = 'retained_seller' AND c.seller_id = _user))) $$;
    GRANT ALL ON ALL TABLES IN SCHEMA public TO service_role; GRANT USAGE ON ALL SEQUENCES IN SCHEMA public TO service_role;`);
  await pg.exec(USE_SCHEDULE_SQL);
  // The credits add to the statement of monthly-statements.sql, which has its own tests.
  await pg.exec(
    `CREATE FUNCTION public.build_statement_snapshot(_property uuid, _member uuid, _period text) RETURNS jsonb LANGUAGE sql STABLE AS $$ SELECT jsonb_build_object('books', _period) $$`,
  );
  await pg.exec(USE_SCHEDULE_CREDITS_SQL);
  await pg.exec(USE_SCHEDULE_EXCHANGES_SQL);
  await resetUseScheduleDb(pg);
  return pg;
}

/** Empties every table and puts the starting people and homes back: much quicker than another database. */
export async function resetUseScheduleDb(pg: Db): Promise<void> {
  const tables = (
    await pg.query(
      "SELECT string_agg(format('public.%I', tablename), ', ') AS t FROM pg_tables WHERE schemaname = 'public'",
    )
  ).rows[0]!.t;
  await pg.exec(`TRUNCATE ${tables} RESTART IDENTITY CASCADE`);
  await pg.query(
    "INSERT INTO sellers (id, full_name, email) VALUES ($1, 'Sam Seller', 'seller@test.local')",
    [SELLER],
  );
  await pg.query("INSERT INTO user_roles VALUES ($1, 'admin')", [ADMIN]);
  for (const [id, address] of [
    [HOME, "1 Ski Rd"],
    [OTHER_HOME, "2 Other Rd"],
  ])
    await pg.query(
      "INSERT INTO properties (id, seller_id, address, city, state, exit_type) VALUES ($1, $2, $3, 'Logan', 'UT', 'full_exit')",
      [id, SELLER, address],
    );
  for (let n = 1; n <= 10; n++) {
    await pg.query("INSERT INTO buyer_accounts VALUES ($1, $2, $3)", [
      ACCOUNT(n),
      LOGIN(n),
      `b${n}@test.local`,
    ]);
    await pg.query(
      "INSERT INTO account_members (buyer_account_id, auth_user_id, full_name, email, role) VALUES ($1, $2, $3, $4, 'primary'), ($1, $5, $6, $7, 'secondary')",
      [
        ACCOUNT(n),
        LOGIN(n),
        `Person ${n}`,
        `b${n}@test.local`,
        SECOND_LOGIN(n),
        `Partner ${n}`,
        `p${n}@test.local`,
      ],
    );
  }
  for (let n = 1; n <= 8; n++)
    await pg.query(
      "INSERT INTO cap_table_entries (property_id, share_number, holder_type, buyer_account_id) VALUES ($1, $2, 'buyer_account', $3)",
      [HOME, n, ACCOUNT(n)],
    );
  await pg.query(
    "INSERT INTO cap_table_entries (property_id, share_number, holder_type, buyer_account_id) VALUES ($1, 1, 'buyer_account', $2)",
    [OTHER_HOME, ACCOUNT(9)],
  );
}

/** Sets the clock every window is measured by. */
export const setClock = (pg: Db, at: string) =>
  pg.exec(
    `CREATE OR REPLACE FUNCTION public.use_schedule_now() RETURNS timestamptz LANGUAGE sql VOLATILE SET search_path = public AS $$ SELECT '${new Date(at).toISOString()}'::timestamptz $$`,
  );

/** Runs as a signed-in person, a visitor or the server. */
export async function as<T>(
  pg: Db,
  role: "anon" | "authenticated" | "service_role",
  uid: string,
  fn: () => Promise<T>,
): Promise<T> {
  await pg.exec(`SELECT set_config('test.uid', '${uid}', false); SET ROLE ${role}`);
  try {
    return await fn();
  } finally {
    await pg.exec("RESET ROLE; SELECT set_config('test.uid', '', false)");
  }
}

/** Just enough of the Supabase client for the server functions to run on this database, as the server. */
export function serverClient(pg: Db) {
  type Result = { data: any; error: { message: string; code?: string } | null };
  const plain = (r: Record<string, any>) =>
    Object.fromEntries(
      Object.entries(r).map(([k, v]) => [k, v instanceof Date ? v.toISOString() : v]),
    );
  const run = (sql: string, params: unknown[], shape: (r: any[]) => any): Promise<Result> =>
    as(pg, "service_role", "", () => pg.query(sql, params)).then(
      (r) => ({ data: shape(r.rows.map(plain)), error: null }),
      (e: any) => ({ data: null, error: { message: e.message, code: e.code } }),
    );
  class Query {
    private cols = "*";
    private where: string[] = [];
    private params: unknown[] = [];
    private sort: string[] = [];
    private max = "";
    private one = false;
    private returning = "";
    private write: {
      kind: "insert" | "update" | "upsert";
      row: Record<string, unknown>;
      key?: string;
    } | null = null;
    constructor(private table: string) {}
    private p(v: unknown) {
      this.params.push(v);
      return `$${this.params.length}`;
    }
    select(cols = "*") {
      this.cols = cols;
      this.returning = ` RETURNING ${cols}`;
      return this;
    }
    insert(row: Record<string, unknown>) {
      this.write = { kind: "insert", row };
      return this;
    }
    update(row: Record<string, unknown>) {
      this.write = { kind: "update", row };
      return this;
    }
    upsert(row: Record<string, unknown>, o: { onConflict: string }) {
      this.write = { kind: "upsert", row, key: o.onConflict };
      return this;
    }
    eq(c: string, v: unknown) {
      this.where.push(`${c}::text = (${this.p(String(v))})::text`);
      return this;
    }
    is(c: string, v: null | boolean) {
      this.where.push(`${c} IS ${v === null ? "NULL" : String(v)}`);
      return this;
    }
    in(c: string, v: unknown[]) {
      this.where.push(
        v.length ? `${c}::text IN (${v.map((x) => this.p(String(x))).join(", ")})` : "false",
      );
      return this;
    }
    order(c: string, o?: { ascending?: boolean }) {
      this.sort.push(`${c} ${o?.ascending === false ? "DESC" : "ASC"}`);
      return this;
    }
    limit(n: number) {
      this.max = ` LIMIT ${n}`;
      return this;
    }
    maybeSingle() {
      this.one = true;
      return this;
    }
    then(ok: (v: Result) => unknown, bad?: (e: unknown) => unknown) {
      const w = this.where.length ? ` WHERE ${this.where.join(" AND ")}` : "";
      let sql = `SELECT ${this.cols} FROM public.${this.table}${w}${this.sort.length ? ` ORDER BY ${this.sort.join(", ")}` : ""}${this.max}`;
      if (this.write) {
        const { kind, row, key } = this.write;
        const names = Object.keys(row);
        if (kind === "update")
          sql = `UPDATE public.${this.table} SET ${names.map((n) => `${n} = ${this.p(row[n])}`).join(", ")}${w}`;
        else
          sql = `INSERT INTO public.${this.table} (${names.join(", ")}) VALUES (${names.map((n) => this.p(row[n])).join(", ")})${key ? ` ON CONFLICT (${key}) DO UPDATE SET ${names.map((n) => `${n} = EXCLUDED.${n}`).join(", ")}` : ""}`;
      }
      if (this.write) sql += this.returning;
      return run(sql, this.params, (r) => (this.one ? (r[0] ?? null) : r)).then(ok, bad);
    }
  }
  return {
    from: (table: string) => new Query(table) as any,
    rpc: (fn: string, args: Record<string, unknown>) =>
      run(
        `SELECT public.${fn}(${Object.keys(args)
          .map((k, i) => `${k} => $${i + 1}`)
          .join(", ")}) AS r`,
        Object.values(args),
        (r) => r[0]?.r,
      ),
  };
}
