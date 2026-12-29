import { readFileSync, readdirSync } from "node:fs";
import { beforeAll, describe, expect, it } from "vitest";
import { ENTITY_CONFIG } from "@/lib/credentialing";
import { BROKER_COLUMNS, brokerRedirect, brokerStatusLabel } from "@/lib/broker";
import { TAX_FORM_GATE_MESSAGE } from "@/lib/payment-gate";
import { gateMessage } from "@/lib/tax-forms";
import { PGLITE_AVAILABLE, type Db } from "./helpers/fresh-db";

/** A7: the platform keeps no broker bank details; the last onboarding step is the tax form. */
describe("broker onboarding without bank details", () => {
  it("goes from the acknowledgments to the tax form, and a broker left in the old step lands there too", () => {
    expect(ENTITY_CONFIG.broker.next.afterCompliance).toBe("tax_form_pending");
    expect(brokerRedirect("tax_form_pending")).toBe("/broker/onboarding/tax-form");
    expect(brokerRedirect("banking_pending")).toBe("/broker/onboarding/tax-form");
    expect(brokerRedirect("active")).toBe("/broker/dashboard");
    expect(ENTITY_CONFIG.broker.steps.join(" ")).not.toMatch(/bank/i);
    expect(brokerStatusLabel("banking_pending")).toBe("Tax form pending");
    expect(readFileSync("src/routes/broker.onboarding.banking.tsx", "utf8")).toContain('redirect({ to: "/broker/onboarding/tax-form"');
  });

  it("no broker screen or helper mentions a payout, a routing number or an account number", () => {
    const files = [
      ...readdirSync("src/routes").filter((f) => /^broker\.|^admin\.brokers|^agent\..*broker/.test(f)).map((f) => `src/routes/${f}`),
      "src/components/TaxFormGateBanner.tsx", "src/lib/broker.ts",
    ];
    for (const f of files) expect(readFileSync(f, "utf8"), f).not.toMatch(/payout|routing number|account number|account holder|bank_(account|routing|details)/i);
  });

  it("the server reads named columns, none of them a bank column", () => {
    expect(BROKER_COLUMNS).not.toMatch(/bank|\*/);
    expect(readFileSync("src/lib/broker.ts", "utf8")).not.toMatch(/from\("brokers"\)\s*\.select\("\*"\)/);
  });

  it("the tax form messages say who pays: the title company", () => {
    expect(TAX_FORM_GATE_MESSAGE).toBe("A valid tax form is needed before the title company can pay your brokerage's commission.");
    for (const c of ["tax_form_missing", "tax_form_expired", "tax_form_rejected"] as const) {
      expect(gateMessage(c)).toMatch(/title company/);
      expect(gateMessage(c)).not.toMatch(/payout/);
    }
  });
});

describe.skipIf(!PGLITE_AVAILABLE)("remove-broker-bank-details.sql", () => {
  let pg: Db;
  const ID = "00000000-0000-4000-8000-000000000001";
  const NEW = "00000000-0000-4000-8000-000000000002";
  const sql = readFileSync("remove-broker-bank-details.sql", "utf8");
  const failure = (q: string) => pg.query(q).then(() => "", (e: Error) => e.message);
  const as = async <T>(role: string, fn: () => Promise<T>) => {
    await pg.exec(`SET ROLE ${role}`);
    try { return await fn(); } finally { await pg.exec("RESET ROLE"); }
  };

  beforeAll(async () => {
    const { PGlite } = (await import(/* @vite-ignore */ "@electric-sql/pglite" as string)) as { PGlite: new () => Db };
    pg = new PGlite();
    await pg.exec(`
      CREATE ROLE anon NOLOGIN; CREATE ROLE authenticated NOLOGIN; CREATE ROLE service_role NOLOGIN BYPASSRLS;
      CREATE SCHEMA auth; CREATE TABLE auth.users (id uuid PRIMARY KEY);
      GRANT USAGE ON SCHEMA public, auth TO anon, authenticated, service_role;
      CREATE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql AS $$ SELECT '${ID}'::uuid $$;
      INSERT INTO auth.users VALUES ('${ID}'), ('${NEW}');
    `);
    // The real table, exactly as brokers-onboarding.sql and the later files make it (that file's other tables are not needed here).
    const base = readFileSync("brokers-onboarding.sql", "utf8");
    await pg.exec(base.slice(0, base.indexOf("CREATE UNIQUE INDEX")));
    const at = base.indexOf("GRANT SELECT, INSERT, UPDATE ON public.brokers");
    await pg.exec(base.slice(at, base.indexOf(";", base.indexOf('CREATE POLICY "Broker can update own record"')) + 1));
    await pg.exec("ALTER TABLE brokers ADD COLUMN tax_form_verified boolean NOT NULL DEFAULT false, ADD COLUMN tax_form_verified_at timestamptz, ADD COLUMN eo_expires_at timestamptz");
    await pg.query(`INSERT INTO brokers (id, auth_user_id, brokerage_name, onboarding_status, bank_account_last4, bank_account_holder) VALUES ('${ID}', '${ID}', 'Acme', 'banking_pending', '4321', 'Acme LLC')`);
    await pg.exec(sql);
    await pg.exec(sql);
  });

  it("keeps what was saved, but no signed-in user can read it", async () => {
    expect((await pg.query("SELECT bank_account_last4, bank_account_holder FROM brokers")).rows).toEqual([{ bank_account_last4: "4321", bank_account_holder: "Acme LLC" }]);
    await as("authenticated", async () => {
      for (const c of ["bank_account_last4", "bank_routing_last4", "bank_account_holder", "bank_account_secure_ref", "bank_details_saved_at", "*"]) expect(await failure(`SELECT ${c} FROM brokers`), c).toMatch(/permission denied/);
    });
    await as("anon", async () => expect(await failure("SELECT id FROM brokers")).toMatch(/permission denied/));
  });

  it("every column the app reads exists and is readable", async () => {
    const r = await as("authenticated", async () => (await pg.query(`SELECT ${BROKER_COLUMNS} FROM brokers`)).rows);
    expect(r).toHaveLength(1);
  });

  it("nobody can write bank details, not even the server; everything else still saves", async () => {
    for (const role of ["authenticated", "service_role"]) {
      await as(role, async () => {
        expect(await failure(`UPDATE brokers SET bank_account_last4 = '9999' WHERE id = '${ID}'`), role).toMatch(/doesn't keep broker bank details/);
        expect(await failure(`UPDATE brokers SET bank_account_holder = NULL WHERE id = '${ID}'`), role).toMatch(/doesn't keep broker bank details/);
      });
    }
    expect(await failure(`INSERT INTO brokers (brokerage_name, bank_routing_last4) VALUES ('X', '1111')`)).toMatch(/doesn't keep broker bank details/);
    await as("authenticated", async () => expect(await failure(`UPDATE brokers SET phone = '555' WHERE id = '${ID}'`)).toBe(""));
    expect(await failure(`INSERT INTO brokers (brokerage_name) VALUES ('Fine')`)).toBe("");
  });

  it("a broker waiting at the old step moves to the tax form step and can finish", async () => {
    expect((await pg.query(`SELECT onboarding_status FROM brokers WHERE id = '${ID}'`)).rows).toEqual([{ onboarding_status: "tax_form_pending" }]);
    await as("authenticated", async () => expect(await failure(`UPDATE brokers SET onboarding_status = 'active' WHERE id = '${ID}'`)).toBe(""));
  });
});
