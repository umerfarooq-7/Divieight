/** A small copy of the listing tables on PGlite, and just enough of the Supabase client for the server functions to run on it as the service role. */
import { SUPABASE_STUB, type Db } from "./fresh-db";

export const U = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
export const SELLER = U(1);
export const AGENT_USER = U(2);
export const BROKER_USER = U(3);
export const ADMIN = U(4);
export const OTHER_USER = U(5);
export const AGENT = U(11);
export const OTHER_AGENT = U(12);
export const BROKER = U(21);

export const LISTING_TABLES = `
      CREATE TYPE public.app_role AS ENUM ('admin', 'buyer', 'seller');
      CREATE TYPE public.listing_status AS ENUM ('forming', 'system_lock', 'closing_ready', 'active');
      CREATE TABLE public.user_roles (user_id uuid, role public.app_role);
      CREATE FUNCTION public.has_role(_user_id uuid, _role public.app_role) RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER AS $$ SELECT EXISTS (SELECT 1 FROM public.user_roles WHERE user_id = _user_id AND role = _role) $$;
      CREATE TABLE public.sellers (id uuid PRIMARY KEY, full_name text);
      CREATE TABLE public.brokers (id uuid PRIMARY KEY, auth_user_id uuid);
      CREATE TABLE public.agents (id uuid PRIMARY KEY, full_name text, auth_user_id uuid, broker_id uuid);
      CREATE TABLE public.notifications (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), seller_id uuid, message text, type text, property_id uuid, dedupe_key text);
      CREATE TABLE public.audit_log (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), actor_id uuid, actor_type text, action_type text, entity_type text, entity_id text, metadata jsonb);
      CREATE TABLE public.properties (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), seller_id uuid, address text, city text, state text, zip text, status text NOT NULL DEFAULT 'draft',
        listing_status public.listing_status NOT NULL DEFAULT 'forming', property_type text, usage_tag text, bedrooms integer, bathrooms numeric, square_footage integer, amenities jsonb NOT NULL DEFAULT '[]',
        listing_price numeric, description text, exit_type text, retained_shares smallint, created_at timestamptz NOT NULL DEFAULT now());
      CREATE TABLE public.property_media (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), property_id uuid NOT NULL REFERENCES public.properties(id) ON DELETE CASCADE, url text, caption text, display_order integer NOT NULL DEFAULT 0, media_type text NOT NULL DEFAULT 'photo', narrative text);
      CREATE TABLE public.property_documents (id uuid PRIMARY KEY, property_id uuid);
      GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO authenticated, service_role;
      GRANT SELECT ON public.properties, public.property_media TO anon;
      GRANT SELECT, INSERT, UPDATE, DELETE ON storage.objects TO authenticated;
      ALTER TABLE public.properties ENABLE ROW LEVEL SECURITY; ALTER TABLE public.property_media ENABLE ROW LEVEL SECURITY;
      CREATE POLICY own ON public.properties FOR ALL TO authenticated USING (seller_id = auth.uid()) WITH CHECK (seller_id = auth.uid());
      CREATE POLICY pub ON public.properties FOR SELECT TO anon USING (status = 'listed');
      CREATE POLICY own ON public.property_media FOR ALL TO authenticated USING (EXISTS (SELECT 1 FROM public.properties p WHERE p.id = property_id AND p.seller_id = auth.uid()));
      CREATE POLICY pub ON public.property_media FOR SELECT TO anon USING (EXISTS (SELECT 1 FROM public.properties p WHERE p.id = property_id AND p.status = 'listed'));
      CREATE POLICY own ON storage.objects FOR ALL TO authenticated USING (true) WITH CHECK (true);
      INSERT INTO public.user_roles VALUES ('${ADMIN}', 'admin');
      INSERT INTO public.sellers VALUES ('${SELLER}', 'Sam Seller');
      INSERT INTO public.brokers VALUES ('${BROKER}', '${BROKER_USER}');
      INSERT INTO public.agents VALUES ('${AGENT}', 'Lee Lister', '${AGENT_USER}', '${BROKER}'), ('${OTHER_AGENT}', 'Olga Other', '${OTHER_USER}', NULL);
    `;

export function listingPg(pg: Db) {
  const rows = async (sql: string, params?: unknown[]) => (await pg.query(sql, params)).rows;
  const one = async (sql: string, params?: unknown[]) => (await rows(sql, params))[0]!;
  const refused = (sql: string, params?: unknown[]) => pg.query(sql, params).then(() => "", (e: Error) => e.message);
  const as = async <T>(uid: string, role: string, fn: () => Promise<T>): Promise<T> => {
    await pg.exec(`SELECT set_config('request.jwt.claim.sub', '${uid}', false); SELECT set_config('request.jwt.claim.role', '${role}', false); SET ROLE ${role};`);
    try {
      return await fn();
    } finally {
      await pg.exec("RESET ROLE; SELECT set_config('request.jwt.claim.sub', '', false); SELECT set_config('request.jwt.claim.role', '', false);");
    }
  };
  const seller = <T>(fn: () => Promise<T>) => as(SELLER, "authenticated", fn);

  class Q {
    private where: string[] = [];
    private params: unknown[] = [];
    private set: Record<string, unknown> | null = null;
    private ins: Record<string, unknown> | null = null;
    private tail = "";
    private one = false;
    constructor(private table: string) {}
    select() { return this; }
    insert(r: Record<string, unknown>) { this.ins = r; return this; }
    update(r: Record<string, unknown>) { this.set = r; return this; }
    private p(v: unknown) { this.params.push(v); return `$${this.params.length}`; }
    eq(c: string, v: unknown) { this.where.push(`${c} = ${this.p(v)}`); return this; }
    in(c: string, v: unknown[]) { this.where.push(v.length ? `${c}::text IN (${v.map((x) => this.p(x)).join(",")})` : "false"); return this; }
    order(c: string, o?: { ascending?: boolean }) { this.tail += `${this.tail ? "," : " ORDER BY"} ${c} ${o?.ascending === false ? "DESC" : "ASC"}`; return this; }
    limit() { return this; }
    maybeSingle() { this.one = true; return this; }
    single = this.maybeSingle;
    async run() {
      const set = this.set ? Object.entries(this.set).map(([k, v]) => `${k} = ${this.p(v)}`).join(", ") : "";
      const w = this.where.length ? ` WHERE ${this.where.join(" AND ")}` : "";
      const sql = this.ins
        ? `INSERT INTO public.${this.table} (${Object.keys(this.ins).join(",")}) VALUES (${Object.values(this.ins).map((v) => this.p(v)).join(",")}) RETURNING *`
        : this.set ? `UPDATE public.${this.table} SET ${set}${w}` : `SELECT * FROM public.${this.table}${w}${this.tail}`;
      return query(sql, this.params, (r) => (this.one ? (r[0] ?? null) : r));
    }
    then(ok: (v: any) => unknown, bad?: (e: unknown) => unknown) { return this.run().then(ok, bad); }
  }
  const iso = (r: Record<string, any>) => Object.fromEntries(Object.entries(r).map(([k, v]) => [k, v instanceof Date ? v.toISOString() : v]));
  async function query(sql: string, params: unknown[], shape: (r: any[]) => any) {
    return as("", "service_role", () => pg.query(sql, params)).then((r) => ({ data: shape(r.rows.map(iso)), error: null }), (e: any) => ({ data: null, error: { message: e.message, code: e.code } }));
  }
  const db = {
    from: (t: string) => new Q(t),
    rpc: (fn: string, a: Record<string, unknown>) => query(`SELECT public.${fn}(${Object.keys(a).map((k, i) => `${k} => $${i + 1}`).join(", ")}) AS r`, Object.values(a), (r) => r[0]?.r),
  } as any;
  return { pg, rows, one, refused, as, seller, db };
}

export async function openListingPg() {
  const { PGlite } = (await import(/* @vite-ignore */ "@electric-sql/pglite" as string)) as { PGlite: new () => Db };
  const pg = new PGlite();
  await pg.exec(SUPABASE_STUB);
  await pg.exec(LISTING_TABLES);
  return listingPg(pg);
}
