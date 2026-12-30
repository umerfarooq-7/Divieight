/**
 * Client change A9 on a real Postgres (PGlite): the seller signs the Listing Agreement, Revision 5, and nothing is sent for approval or published without it.
 * The real SQL scripts run on a small copy of the base tables, and the app's own server functions run on top of them. Skips when PGlite isn't installed.
 */
import { createHash } from "node:crypto";
import { readdirSync, readFileSync } from "node:fs";
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { PGLITE_AVAILABLE } from "./helpers/fresh-db";
import { ADMIN, AGENT, AGENT_USER, BROKER_USER, OTHER_USER, SELLER, U, openListingPg } from "./helpers/listing-pg";
import { approveListing, decideItem, submitListing } from "@/lib/listing-review.server";
import { agreementState, decideElectionChange, requestElectionChange, saveDisclosures, signListingAgreement, signedAgreementOf } from "@/lib/listing-agreement.server";
import { executedCopy, listExecutedDocuments } from "@/lib/document-access.server";
import { AGENT_AGREEMENT_NOTE, buildListingAgreement, LISTING_AGREEMENT_VERSION, validDay } from "@/lib/listing-agreement";
import { buildListingAgreementV2, hashDocument } from "@/lib/legal-documents";
import { parseBlocks, tableOfContents } from "@/lib/document-reader";

const w9 = { onFile: true };
vi.mock("@/lib/seller-w9.server", () => ({
  assertSellerW9ForProperty: async () => { if (!w9.onFile) throw new Error("A seller who keeps shares must complete a W-9 first."); },
  sellerW9State: async () => ({ w9: w9.onFile ? { id: "w" } : null }),
  SELLER_W9_REQUIRED: "A seller who keeps shares must complete a W-9 first.",
}));
vi.mock("@/lib/seller-vetting.server", () => ({ sellerListingGate: async () => ({ blocked: false, review: false, open: ["Selfie"], message: "" }) }));

const sha = (s: string) => createHash("sha256").update(s, "utf8").digest("hex");
const words = (s: string) => s.replace(/\s+/g, " ").trim();
const part = { sellerName: "Sam Seller", coOwners: [], day: "2026-12-30", propertyLine: "9 Ranch Rd, Lusk, WY 82225", exitType: "hybrid_exit", retainedShares: 1 };

describe("the text", () => {
  const stored = words(readFileSync("docs/legal/listing-agreement-rev5.txt", "utf8"));
  it("is the client's Revision 5, word for word, with only the signature part filled in", () => {
    const blank = words(buildListingAgreement(part))
      .replace("Name(s): Sam Seller Date: 30 December 2026", "Name(s): ____________________ Date: ____________")
      .replace("Property: 9 Ranch Rd, Lusk, WY 82225", "Property: ____________________")
      .replace("Exit type: Hybrid Exit Retention Election: 1 Share", "Exit type: Full Exit / Hybrid Exit Retention Election: ____");
    expect(blank).toBe(stored);
  });
  it("never changes: a new text is a new version", () => {
    // If this fails, a text people have signed was edited. Make a new version instead.
    expect(sha(stored)).toBe("3c106e50e2fe9d9628df3249029470443b60d84a7345a032a1625a6cc2a22528");
    expect(sha(buildListingAgreement(part))).toBe("536f91a129015662e79052d44a5e3bf7fe3fd9383917efa74f60725b97dc72e5");
    expect(hashDocument(buildListingAgreementV2({ full_name: "Sam Seller", exit_type: "full_exit", retained_shares: 0 }, null))).toBe("djb2_32f58768_4328");
  });
  it("names the co-owners, the exit type and the kept shares", () => {
    expect(buildListingAgreement({ ...part, coOwners: ["Ann Owner", "Bo Owner"] })).toContain("Name(s): Sam Seller, for themselves and for Ann Owner, Bo Owner Date:");
    expect(buildListingAgreement({ ...part, exitType: "full_exit", retainedShares: 0 })).toContain("Exit type: Full Exit Retention Election: None");
    expect(buildListingAgreement({ ...part, retainedShares: 2 })).toContain("Retention Election: 2 Shares");
  });
  it("has all fifteen sections in the reader's contents", () => {
    expect(tableOfContents(parseBlocks(buildListingAgreement(part))).map((e) => e.number)).toEqual(Array.from({ length: 15 }, (_, i) => String(i + 1)));
  });
  it("takes the person's own day, but never a made-up one", () => {
    const now = new Date("2026-12-31T02:00:00Z");
    expect(validDay("2026-12-30", now)).toBe("2026-12-30");
    expect(validDay("2025-01-01", now)).toBe("2026-12-31");
    expect(validDay("tomorrow", now)).toBe("2026-12-31");
  });
});

describe.skipIf(!PGLITE_AVAILABLE)("signing, publishing and later changes", () => {
  let t: Awaited<ReturnType<typeof openListingPg>>;
  let n = 200;
  let P = "";
  const db = () => t.db;
  const day = new Date().toISOString().slice(0, 10);
  const request = { ip: "203.0.113.7", userAgent: "Test browser" };
  const state = (propertyId = P) => agreementState(db(), { userId: SELLER, propertyId, day });
  const sign = async (o: Record<string, unknown> = {}) =>
    signListingAgreement(db(), { userId: SELLER, propertyId: P, day, hash: (await state()).hash, typedName: "Sam Seller", confirmsOwner: true, confirmsAuthority: false, confirmsDisclosures: true, request, ...o } as never);
  const property = () => t.one("SELECT * FROM properties WHERE id = $1", [P]);
  const signed = () => t.rows("SELECT * FROM signed_documents WHERE property_id = $1", [P]);
  const version = () => t.one("SELECT * FROM listing_versions WHERE property_id = $1 ORDER BY submitted_at DESC LIMIT 1", [P]);
  const agentApproves = async () => {
    for (const i of await t.rows("SELECT id FROM listing_content_items WHERE property_id = $1 AND disposition = 'pending'", [P])) await decideItem(db(), { itemId: i.id, disposition: "approved", userId: AGENT_USER, agentId: AGENT, brokerId: null });
  };
  const publish = async () => { await agentApproves(); return approveListing(db(), { adminId: ADMIN, versionId: (await version()).id }); };
  const told = async (uid: string) => (await t.rows("SELECT message FROM notifications WHERE seller_id = $1", [uid])).map((r) => r.message).join("\n");
  const actions = async () => (await t.rows("SELECT action_type FROM audit_log WHERE entity_id = $1", [P])).map((r) => r.action_type);
  const v2 = async (text: string, o: { keep?: boolean } = {}) => {
    const hash = hashDocument(text);
    await t.pg.query("ALTER TABLE signed_documents DISABLE TRIGGER USER");
    await t.pg.query("INSERT INTO signed_documents (seller_id, property_id, document_type, document_version, document_hash, signed_name) VALUES ($1, $2, 'listing_agreement', 'v2', $3, 'Sam Seller')", [SELLER, P, hash]);
    await t.pg.query("ALTER TABLE signed_documents ENABLE TRIGGER USER");
    if (o.keep) await t.pg.query("INSERT INTO executed_document_texts (document_hash, document_type, document_version, body, body_sha256) VALUES ($1, 'listing_agreement', 'v2', $2, $3)", [hash, text, sha(text)]);
  };

  beforeAll(async () => {
    t = await openListingPg();
    await t.pg.exec(`
      ALTER TABLE public.sellers ADD COLUMN exit_type text, ADD COLUMN retained_shares smallint, ADD COLUMN onboarding_status text;
      ALTER TABLE public.properties ADD COLUMN has_co_owners boolean NOT NULL DEFAULT false, ADD COLUMN co_owners jsonb NOT NULL DEFAULT '[]', ADD COLUMN encumbrances jsonb NOT NULL DEFAULT '{}',
        ADD COLUMN supporting_documents jsonb NOT NULL DEFAULT '[]', ADD COLUMN last_completed_step text, ADD COLUMN hard_locked boolean NOT NULL DEFAULT false;
      CREATE TABLE public.signed_documents (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), seller_id uuid REFERENCES public.sellers(id) ON DELETE CASCADE, buyer_account_id uuid, document_type text NOT NULL, document_version text NOT NULL,
        signed_name text NOT NULL, document_hash text, ip_address text, property_id uuid REFERENCES public.properties(id) ON DELETE SET NULL, created_at timestamptz NOT NULL DEFAULT now());
      ALTER TABLE public.signed_documents ENABLE ROW LEVEL SECURITY;
      GRANT SELECT, INSERT ON public.signed_documents TO authenticated; GRANT ALL ON public.signed_documents TO service_role;
      CREATE POLICY own ON public.signed_documents FOR SELECT USING (auth.uid() = seller_id);
      CREATE POLICY "Sellers can create their own signed documents" ON public.signed_documents FOR INSERT WITH CHECK (auth.uid() = seller_id AND buyer_account_id IS NULL);
      CREATE TABLE public.pod_reservations (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), property_id uuid, status text);
      CREATE TABLE public.enrollment_payments (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), seller_id uuid, status text);
      GRANT ALL ON public.pod_reservations, public.enrollment_payments TO service_role;`);
    await t.pg.exec(/CREATE OR REPLACE FUNCTION public\.kept_shares[\s\S]*?\$\$;/.exec(readFileSync("reservation-guard.sql", "utf8"))![0]);
    for (const f of ["document-access.sql", "listing-agent-approval.sql", "listing-agent-engagement.sql", "listing-approval-escalation.sql", "listing-lock.sql", "listing-two-approvals.sql"]) await t.pg.exec(readFileSync(f, "utf8"));
    // Before the script: one listing already waiting for approval.
    await t.pg.exec(`INSERT INTO public.properties (id, seller_id, address, city, state, zip, listing_agent_id, listing_agent_engagement_status) VALUES ('${U(191)}', '${SELLER}', '2 Waiting St', 'Lusk', 'WY', '82225', '${AGENT}', 'accepted');
      SELECT public.submit_listing_version('${U(191)}', '${SELLER}');`);
    const sql = readFileSync("listing-agreement-rev5.sql", "utf8");
    await t.pg.exec(sql);
    await t.pg.exec(sql); // safe to run again
  }, 120_000);

  it("a seller whose listing was already waiting is asked to sign, once", async () => {
    expect((await told(SELLER)).match(/Please sign the Listing Agreement \(Revision 5\) for 2 Waiting St/g)).toHaveLength(1);
  });

  describe("one home", () => {
    beforeEach(async () => {
      w9.onFile = true;
      P = U(n++);
      await t.pg.exec(`DELETE FROM public.notifications; DELETE FROM public.enrollment_payments;
        INSERT INTO public.properties (id, seller_id, address, city, state, zip, property_type, bedrooms, bathrooms, square_footage, listing_price, description, exit_type, retained_shares, listing_agent_id, listing_agent_engagement_status)
          VALUES ('${P}', '${SELLER}', '9 Ranch Rd', 'Lusk', 'WY', '82225', 'Villa', 3, 2.5, 2100, 800000, 'A quiet home.', 'hybrid_exit', 1, '${AGENT}', 'accepted');`);
    });

    it("the signature keeps the version, the SHA-256 of the text shown, the name, time, address, device and what was confirmed; then the listing goes to the agent", async () => {
      const shown = await state();
      expect(shown.hash).toBe(`sha256_${sha(shown.text)}`);
      expect(await sign()).toMatchObject({ submitted: true });
      expect(await signed()).toMatchObject([{ document_version: "Revision 5", document_hash: shown.hash, signed_name: "Sam Seller", ip_address: request.ip, user_agent: request.userAgent, details: { property: shown.property.line, exit_type: "hybrid_exit", retained_shares: 1, confirms_owner_or_authorized: true } }]);
      expect((await signed())[0]!.created_at).toBeInstanceOf(Date);
      expect(await version()).toMatchObject({ kind: "new", status: "agent_review" });
      expect(await actions()).toContain("seller.listing_agreement_signed");
      expect((await t.one("SELECT onboarding_status FROM sellers WHERE id = $1", [SELLER])).onboarding_status).toBe("active");
      // Pressing the button twice makes one signature.
      await sign();
      expect(await signed()).toHaveLength(1);
    });

    it("the seller and the Listing Agent open the same signed text, also after the home's data changes", async () => {
      const shown = await state();
      await sign();
      await t.pg.query("UPDATE sellers SET full_name = 'Samuel Seller' WHERE id = $1", [SELLER]);
      const doc = (await listExecutedDocuments(db(), { userId: SELLER, role: "seller" })).find((d) => d.hash === shown.hash && d.auditRef)!;
      expect((await executedCopy(db(), { userId: SELLER, role: "seller", id: doc.id })).text).toBe(shown.text);
      expect((await signedAgreementOf(db(), { id: P })).signed).toMatchObject({ version: "Revision 5", text: shown.text });
      await t.pg.query("UPDATE sellers SET full_name = 'Sam Seller' WHERE id = $1", [SELLER]);
    });

    it("a wrong name, a missing confirmation, a text that isn't the one shown, a missing W-9 or someone else's home is refused", async () => {
      await expect(sign({ typedName: "Sam Smith" })).rejects.toThrow("full legal name");
      await expect(sign({ confirmsOwner: false })).rejects.toThrow("authorized to act");
      await expect(sign({ confirmsDisclosures: false })).rejects.toThrow("lien, easement and covenant");
      await expect(sign({ hash: "something else" })).rejects.toThrow("Reload the page");
      w9.onFile = false;
      await expect(sign()).rejects.toThrow("W-9");
      await expect(signListingAgreement(db(), { userId: OTHER_USER, propertyId: P, day, hash: "x", typedName: "Olga Other", confirmsOwner: true, confirmsAuthority: true, confirmsDisclosures: true, request })).rejects.toThrow("Property not found");
      expect(await signed()).toEqual([]);
    });

    it("co-owners are named in the text and need the authority confirmation; a ticked lien needs a description", async () => {
      await expect(saveDisclosures(db(), { userId: SELLER, propertyId: P, disclosures: { coOwners: [], types: ["liens"], details: " " } })).rejects.toThrow("Describe");
      const old = (await state()).hash;
      await saveDisclosures(db(), { userId: SELLER, propertyId: P, disclosures: { coOwners: ["Ann Owner", ""], types: ["liens"], details: "Bank mortgage" } });
      expect((await state()).text).toContain("for themselves and for Ann Owner");
      await expect(sign({ hash: old, confirmsAuthority: true })).rejects.toThrow("Reload the page");
      await expect(sign()).rejects.toThrow("documented authority");
      await sign({ confirmsAuthority: true });
      expect((await signed())[0]!.details).toMatchObject({ co_owners: ["Ann Owner"], confirms_authority_for_co_owners: true, encumbrances: { types: ["liens"], details: "Bank mortgage" } });
      await expect(saveDisclosures(db(), { userId: SELLER, propertyId: P, disclosures: { coOwners: [], types: [], details: "" } })).rejects.toThrow("already signed");
    });

    it("without a signature nothing is sent for approval and nothing is published, whoever writes", async () => {
      await expect(submitListing(db(), { userId: SELLER, propertyId: P })).rejects.toThrow("Sign the Listing Agreement first");
      expect(await t.as("", "service_role", () => t.refused("UPDATE properties SET status = 'listed' WHERE id = $1", [P]))).toMatch(/Listing Agreement|approval/);
      // A signature for another address is not a signature for this one.
      await sign();
      await t.seller(() => t.pg.query("UPDATE properties SET address = '10 Ranch Rd' WHERE id = $1", [P]));
      await expect(submitListing(db(), { userId: SELLER, propertyId: P })).rejects.toThrow("Sign the Listing Agreement first");
      expect(await sign()).toMatchObject({ submitted: true });
      expect(await signed()).toHaveLength(2);
      expect(await publish()).toEqual({ published: true, message: null });
    });

    it("a listing that was approved without Revision 5 waits for the signature, then is published with the approvals it had", async () => {
      await t.pg.exec("ALTER TABLE listing_versions DISABLE TRIGGER listing_versions_need_agreement");
      await submitListing(db(), { userId: SELLER, propertyId: P });
      await t.pg.exec("ALTER TABLE listing_versions ENABLE TRIGGER listing_versions_need_agreement");
      await v2(buildListingAgreementV2({ full_name: "Sam Seller", exit_type: "hybrid_exit", retained_shares: 1 }, await property() as never));
      expect(await publish()).toMatchObject({ published: false, message: expect.stringContaining("hasn't signed") });
      expect((await property()).status).toBe("pending_review");
      expect(await told(SELLER)).toContain("Please sign the Listing Agreement for 9 Ranch Rd");
      expect(await sign()).toMatchObject({ submitted: true, message: expect.stringContaining("already in review") });
      expect(await approveListing(db(), { adminId: ADMIN, versionId: (await version()).id })).toMatchObject({ published: true });
    });

    it("a listing sent back for changes is not sent again just because it was signed", async () => {
      await t.pg.query("UPDATE properties SET content_approval_status = 'changes_requested' WHERE id = $1", [P]);
      expect(await sign()).toMatchObject({ submitted: false, message: expect.stringContaining("sent back for changes") });
    });

    it("a v2 signature opens with the v2 text, kept or not, and a live listing keeps it", async () => {
      const text = buildListingAgreementV2({ full_name: "Sam Seller", exit_type: "hybrid_exit", retained_shares: 1 }, await property() as never);
      await v2(text);
      await t.pg.exec(`ALTER TABLE properties DISABLE TRIGGER USER; UPDATE properties SET status = 'listed' WHERE id = '${P}'; ALTER TABLE properties ENABLE TRIGGER USER;`);
      expect((await signedAgreementOf(db(), { id: P })).signed).toMatchObject({ version: "v2", text });
      expect(await t.rows("SELECT body FROM executed_document_texts WHERE document_hash = $1", [hashDocument(text)])).toEqual([{ body: text }]);
      await expect(sign()).rejects.toThrow("This listing is live");
      // Not provable: say so, never show another text.
      await t.pg.exec("ALTER TABLE signed_documents DISABLE TRIGGER USER");
      await t.pg.query("UPDATE signed_documents SET document_hash = 'djb2_unknown' WHERE property_id = $1", [P]);
      await t.pg.exec("ALTER TABLE signed_documents ENABLE TRIGGER USER");
      expect((await signedAgreementOf(db(), { id: P })).signed!.text).toBeNull();
    });

    it("the signature can't be written from a browser, changed or deleted; removing an unpublished home keeps it", async () => {
      const row = "INSERT INTO signed_documents (seller_id, property_id, document_type, document_version, signed_name) VALUES ($1, $2, 'listing_agreement', 'Revision 5', 'x')";
      expect(await t.seller(() => t.refused(row, [SELLER, P]))).not.toBe("");
      await sign();
      expect(await t.as("", "service_role", () => t.refused("UPDATE signed_documents SET signed_name = 'x' WHERE property_id = $1", [P]))).toMatch(/never changed/);
      expect(await t.as("", "service_role", () => t.refused("DELETE FROM signed_documents WHERE property_id = $1", [P]))).toMatch(/never changed/);
      const id = (await signed())[0]!.id;
      expect(await t.refused("DELETE FROM properties WHERE id = $1", [P])).toBe("");
      expect(await t.one("SELECT property_id FROM signed_documents WHERE id = $1", [id])).toEqual({ property_id: null });
    });

    describe("the exit type and the kept shares after signing", () => {
      const ask = (exitType: string, retainedShares: number) => requestElectionChange(db(), { userId: SELLER, propertyId: P, exitType, retainedShares });
      const waiting = () => t.one("SELECT * FROM listing_election_changes WHERE property_id = $1 AND status = 'pending'", [P]);
      const decide = async (o: Record<string, unknown> = {}) => decideElectionChange(db(), { userId: AGENT_USER, changeId: (await waiting()).id, confirm: true, reason: "", ...o } as never);

      it("change only when the Listing Agent confirms; the signed copy stays, and the change is shown next to it", async () => {
        await sign();
        const before = (await signedAgreementOf(db(), { id: P })).signed!;
        expect(await t.seller(() => t.refused("UPDATE properties SET exit_type = 'full_exit', retained_shares = 0 WHERE id = $1", [P]))).toMatch(/Listing Agent confirms/);
        await ask("full_exit", 0);
        expect(await property()).toMatchObject({ exit_type: "hybrid_exit", retained_shares: 1 });
        expect(await told(AGENT_USER)).toContain("asks to change from Hybrid Exit, keeping 1 Share to Full Exit");
        for (const userId of [SELLER, BROKER_USER, OTHER_USER, ADMIN]) await expect(decide({ userId })).rejects.toThrow("Only the Listing Agent");
        await decide();
        expect(await property()).toMatchObject({ exit_type: "full_exit", retained_shares: 0, status: "pending_review", content_approval_status: "pending" });
        expect((await version()).facts).toMatchObject({ exit_type: "full_exit", retained_shares: 0 });
        expect((await t.one("SELECT original_content FROM listing_content_items WHERE property_id = $1 AND item_type = 'facts'", [P])).original_content).toContain("Full Exit");
        const now = await signedAgreementOf(db(), { id: P });
        expect(now.signed).toEqual(before);
        expect(now.changes).toMatchObject([{ from: "Hybrid Exit, keeping 1 Share", to: "Full Exit", status: "confirmed", agentName: "Lee Lister" }]);
        const mine = (await listExecutedDocuments(db(), { userId: SELLER, role: "seller" })).find((d) => d.laterChanges?.length);
        expect(mine!.laterChanges![0]).toContain("to Full Exit, confirmed by the Listing Agent");
        expect(await actions()).toEqual(expect.arrayContaining(["listing.election_change_requested", "listing.election_change_confirmed"]));
      });

      it("a live listing changes the same way and stays live", async () => {
        await sign();
        await publish();
        await ask("full_exit", 0);
        await decide();
        expect(await property()).toMatchObject({ status: "listed", exit_type: "full_exit", retained_shares: 0 });
      });

      it("a declined change changes nothing and says why; a new request replaces the one before", async () => {
        await sign();
        await ask("full_exit", 0);
        await expect(decide({ confirm: false })).rejects.toThrow("reason");
        await decide({ confirm: false, reason: "We agreed on one share." });
        expect(await property()).toMatchObject({ exit_type: "hybrid_exit", retained_shares: 1 });
        expect(await told(SELLER)).toContain("We agreed on one share.");
        await ask("full_exit", 0);
        await ask("full_exit", 0);
        expect((await signedAgreementOf(db(), { id: P })).changes.map((c) => c.status)).toEqual(["declined", "withdrawn", "pending"]);
      });

      it("is refused after the first reservation, also when it was asked for before", async () => {
        await sign();
        await ask("full_exit", 0);
        await t.pg.query("INSERT INTO pod_reservations (property_id, status) VALUES ($1, 'withdrawn')", [P]);
        await expect(decide()).rejects.toThrow("A buyer has reserved a share");
        await expect(ask("full_exit", 0)).rejects.toThrow("A buyer has reserved a share");
        expect((await state()).termsFrozen).toBe(true);
      });

      it("a second share needs its fee and never more than two; it also needs a signature and an engaged agent", async () => {
        await expect(ask("full_exit", 0)).rejects.toThrow("Sign the Listing Agreement first");
        await sign();
        await expect(ask("hybrid_exit", 2)).rejects.toThrow("Platform Enrollment Fee");
        await expect(ask("hybrid_exit", 3)).rejects.toThrow("one or two shares");
        await expect(ask("hybrid_exit", 1)).rejects.toThrow("already your choice");
        await t.pg.query("INSERT INTO enrollment_payments (seller_id, status) VALUES ($1, 'paid')", [SELLER]);
        await ask("hybrid_exit", 2);
        await decide();
        expect(await property()).toMatchObject({ retained_shares: 2 });
        await t.pg.query("UPDATE properties SET listing_agent_engagement_status = 'pending' WHERE id = $1", [P]);
        await expect(ask("full_exit", 0)).rejects.toThrow("accept the engagement");
      });

      it("a browser can't read or write the changes or call the functions", async () => {
        expect(await t.seller(() => t.refused("SELECT * FROM listing_election_changes"))).toMatch(/permission denied/);
        expect(await t.seller(() => t.refused("SELECT request_listing_election($1, $2, 'full_exit', 0)", [P, SELLER]))).toMatch(/permission denied/);
        expect(await t.seller(() => t.refused("SELECT decide_listing_election($1, $2, true, null)", [P, AGENT_USER]))).toMatch(/permission denied/);
      });
    });
  });
});

describe("the screens", () => {
  const files = (d: string): string[] => readdirSync(d, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? files(`${d}/${e.name}`) : /\.tsx?$/.test(e.name) ? [`${d}/${e.name}`] : []));
  it("no page says seller agreement, and the seller is told the agent's agreement is made elsewhere", () => {
    for (const f of files("src")) expect(readFileSync(f, "utf8"), f).not.toMatch(/seller'?s? agreement/i);
    expect(AGENT_AGREEMENT_NOTE).toBe("Your agreement with your Listing Agent is separate and is made outside divieight.");
    const page = readFileSync("src/routes/onboarding.agreement.tsx", "utf8");
    expect(page).toContain("{AGENT_AGREEMENT_NOTE}");
    expect(page).toContain("Listing Agreement — divieight");
  });
  it("the browser writes no signature and sends no address lookup to another site", () => {
    const page = readFileSync("src/routes/onboarding.agreement.tsx", "utf8");
    expect(page).not.toMatch(/ipify|from\("signed_documents"\)/);
    expect(LISTING_AGREEMENT_VERSION).toBe("Revision 5");
  });
  it("both sides show the signed copy", () => {
    for (const f of ["src/routes/onboarding.agreement.tsx", "src/routes/agent.listings.$id.tsx"]) expect(readFileSync(f, "utf8"), f).toContain("<SignedListingAgreement");
  });
});
