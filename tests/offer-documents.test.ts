/** Title commitment, inspection and appraisal before any offer: the gate, the request, the response, the title order, and the database's own check. */
import { readFileSync } from "node:fs";
import { beforeAll, beforeEach, describe, expect, it } from "vitest";
import { harness } from "./setup";
import { IDS, USERS, acknowledgeOfferDocuments, seedOfferDocuments, seedPod } from "./fixtures";
import { PGLITE_AVAILABLE, type Db } from "./helpers/fresh-db";
import { AUTHORIZATION_ACTIONS } from "@/lib/authorization";
import {
  createAuthorizationRequest,
  getBuyerAuthorization,
  listAuthorizationTargets,
  listBuyerAuthorizations,
  respondToAuthorization,
} from "@/lib/authorization.functions";
import { getBuyerActionItems } from "@/lib/buyer-actions.functions";
import { missingOfferDocuments, notReadyText } from "@/lib/due-diligence";
import { placeDiligenceDocument } from "@/lib/due-diligence.functions";
import { deliverPropertyReport } from "@/lib/reports.functions";
import { listTitleEscrowAdmin, orderTitleCommitment, sendTitleClosingBundle, simulateTitleMilestone } from "@/lib/title-escrow.functions";

const db = () => harness.db;
const as = (u: string) => (harness.userId = u);
const P = IDS.property;

const send = (actionType: (typeof AUTHORIZATION_ACTIONS)[number] = "offer_tender") => {
  as(USERS.admin);
  return createAuthorizationRequest({ data: { propertyId: P, buyerAccountId: IDS.b2, actionType, headline: "Offer", terms: {}, commissionExpected: false } });
};
const answer = (requestId: string) => {
  as(USERS.b2);
  return respondToAuthorization({ data: { requestId, accountMemberId: IDS.b2m1, decision: "confirmed", signedName: "Carol Two", secondaryVerificationMethod: "typed_initials" } });
};
const view = (id: string) => (as(USERS.b2), getBuyerAuthorization({ data: { id } }));
const doc = (category: string) => db().table("due_diligence_inventory").find((d) => d.category === category && !d.superseded_by)!;
const fillPod = () => Object.assign(db().table("properties")[0]!, { exit_type: "hybrid_exit", retained_shares: 5 });
const acceptOffer = () =>
  db().seed("authorization_requests", [{ property_id: P, buyer_account_id: IDS.b2, action_type: "final_repa_acceptance", status: "authorized", headline: "x", deadline_at: "2027-01-01T00:00:00Z", consequence_text: "x" }]);

beforeEach(() => seedPod(db()));

describe("the list and the words", () => {
  it("names what is missing; a replaced or not Required document does not count", () => {
    expect(notReadyText(missingOfferDocuments([]))).toBe("Not ready yet: waiting for the title commitment, the inspection and the appraisal.");
    const have = (category: never, o = {}) => ({ category, required: true, superseded_by: null, ...o });
    expect(notReadyText(missingOfferDocuments([have("title_commitment" as never), have("inspection" as never)]))).toBe("Not ready yet: waiting for the appraisal.");
    expect(missingOfferDocuments([have("appraisal" as never, { superseded_by: "x" }), have("inspection" as never, { required: false })])).toEqual(["title_commitment", "inspection", "appraisal"]);
  });
});

describe("the documents must exist", () => {
  it("(1) with no documents, every offer step is refused by the server, and nothing is written or sent", async () => {
    fillPod();
    for (const a of AUTHORIZATION_ACTIONS) await expect(send(a)).rejects.toThrow("waiting for the title commitment, the inspection and the appraisal");
    expect(db().table("authorization_requests")).toHaveLength(0);
    expect(db().notificationsFor(USERS.b2)).toHaveLength(0);
  });

  it("(1) a request from before this rule can't be answered, and the buyer sees a plain message, not an error", async () => {
    db().seed("authorization_requests", [{ id: "old", property_id: P, buyer_account_id: IDS.b2, action_type: "offer_tender", status: "pending", headline: "x", terms: {}, deadline_at: "2027-01-01T00:00:00Z", consequence_text: "x", created_at: "2026-11-01T00:00:00Z" }]);
    await expect(answer("old")).rejects.toThrow("Not ready yet");
    expect(db().table("authorization_responses")).toHaveLength(0);
    expect(await view("old")).toMatchObject({ allowed: false, notReady: "Not ready yet: waiting for the title commitment, the inspection and the appraisal." });
    expect((await listBuyerAuthorizations({ data: {} })).rows[0]).toMatchObject({ gateClear: false, notReady: expect.stringContaining("Not ready yet") });
    expect((await getBuyerActionItems()).actions.filter((a) => a.kind === "authorization")).toEqual([]);
  });

  it("(2) two of three: refused, naming the missing one; the admin's checklist shows it", async () => {
    seedOfferDocuments(db(), P, { only: ["title_commitment", "inspection"] });
    await expect(send()).rejects.toThrow("Not ready yet: waiting for the appraisal.");
    as(USERS.admin);
    const { targets } = await listAuthorizationTargets();
    expect(targets.find((t) => t.buyerAccountId === IDS.b2)).toMatchObject({ missingDocuments: ["appraisal"], gateClear: false });
  });

  it("(3) all three on file but not acknowledged: refused; acknowledged by everyone: allowed", async () => {
    seedOfferDocuments(db(), P, { acked: false });
    const { id } = await send();
    await expect(answer(id)).rejects.toThrow("acknowledgments must be completed first");
    expect(await view(id)).toMatchObject({ allowed: false, gateBlocker: "both", notReady: null });
    acknowledgeOfferDocuments(db());
    expect(await view(id)).toMatchObject({ allowed: true, askingPrice: 2_500_000 });
    expect((await answer(id)).disposition).toBe("authorized");
  });

  it("a new version before the offer is authorized needs everyone again; an authorized offer stays authorized and readable", async () => {
    seedOfferDocuments(db());
    const { id: done } = await send();
    await answer(done);
    const { id: open } = await send("offer_revision");
    as(USERS.admin);
    const r = await placeDiligenceDocument({ data: { propertyId: P, documentTitle: "Appraisal 2", category: "appraisal", fileUrl: "a2.pdf", contentHash: "h2", supersedesId: doc("appraisal").id } });
    expect(r.ok).toBe(true);
    await expect(answer(open)).rejects.toThrow("acknowledgments must be completed first");
    expect(db().table("authorization_requests").find((x) => x.id === done)!.status).toBe("authorized");
  });

  it("the three are always Required, even when the box is sent unticked", async () => {
    as(USERS.admin);
    await placeDiligenceDocument({ data: { propertyId: P, documentTitle: "T", category: "title_commitment", fileUrl: "t.pdf", contentHash: "t", required: false } });
    expect(doc("title_commitment").required).toBe(true);
  });

  it("an appraisal with no price typed is compared with the asking price, and a large gap is shown to buyers and agents at once", async () => {
    as(USERS.admin);
    const r = await deliverPropertyReport({ data: { propertyId: P, reportType: "appraisal", title: "Appraisal", fileUrl: "a.pdf", contentHash: "a", appraisedValue: 2_250_000 } });
    expect(r.flags.map((f) => f.code)).toEqual(["appraisal_below_contract"]);
    for (const u of [USERS.b1, USERS.b2, USERS.ra]) expect(db().notificationsFor(u).some((n) => n.type === "report_flag")).toBe(true);
  });
});

describe("(4) the title commitment is ordered before the offer, on the order the closing uses", () => {
  const order = () => (as(USERS.admin), orderTitleCommitment({ data: { propertyId: P } }));
  const fire = (milestone: "order_opened" | "title_report_ready" | "earnest_money_deposited") => (as(USERS.admin), simulateTitleMilestone({ data: { propertyId: P, milestone } }));

  it("only an admin, and only with all eight shares reserved (shares the seller keeps count)", async () => {
    await expect(order()).rejects.toThrow("3 of 8 now");
    fillPod();
    as(USERS.b2);
    await expect(orderTitleCommitment({ data: { propertyId: P } })).rejects.toThrow("Not authorized");
    expect((await order()).externalOrderId).toMatch(/^SIM-QUALIA-/);
    await expect(order()).rejects.toThrow("already open");
    expect(db().table("title_escrow_orders")).toHaveLength(1);
    expect(db().audits("title.preliminary_ordered")).toHaveLength(1);
  });

  it("delivers the commitment to members and agents, waits there, and the closing continues the same order", async () => {
    fillPod();
    const first = await order();
    await fire("order_opened");
    await fire("title_report_ready");
    expect(doc("title_commitment")).toBeTruthy();
    for (const u of [USERS.b1, USERS.b2, USERS.ra]) expect(db().notificationsFor(u).some((n) => /Title Commitment/.test(n.message))).toBe(true);
    await expect(fire("earnest_money_deposited")).rejects.toThrow("Send the Closing Bundle first");
    as(USERS.admin);
    await expect(sendTitleClosingBundle({ data: { propertyId: P } })).rejects.toThrow("hasn't been accepted");
    expect((await listTitleEscrowAdmin()).rows[0]).toMatchObject({ closingBundlePending: true, sharesFilled: 8 });

    acceptOffer();
    const closing = await sendTitleClosingBundle({ data: { propertyId: P } });
    expect(closing.externalOrderId).toBe(first.externalOrderId);
    expect(db().table("title_escrow_orders")).toHaveLength(1);
    expect(db().audits("title.closing_bundle_sent")[0].metadata).toMatchObject({ continued_preliminary_order: true, external_order_id: first.externalOrderId });
    expect(db().table("title_escrow_orders")[0]!.bundle_payload.preliminary).toBeUndefined();
    await expect(sendTitleClosingBundle({ data: { propertyId: P } })).rejects.toThrow("already open");
    expect((await fire("earnest_money_deposited")).status).toBe("processed");
  });

  it("two admins at the same moment open one order", async () => {
    fillPod();
    as(USERS.admin);
    const both = await Promise.allSettled([orderTitleCommitment({ data: { propertyId: P } }), orderTitleCommitment({ data: { propertyId: P } })]);
    expect(both.map((r) => r.status).sort()).toEqual(["fulfilled", "rejected"]);
    expect(db().table("title_escrow_orders")).toHaveLength(1);
  });
});

describe.skipIf(!PGLITE_AVAILABLE)("offer-documents-gate.sql: the database refuses too", () => {
  let pg: Db;
  const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
  const failure = (sql: string, params: unknown[] = []) => pg.query(sql, params).then(() => "", (e: Error) => e.message);
  const add = (category: string, required = true) =>
    pg.query("INSERT INTO due_diligence_inventory (property_id, document_title, category, file_url, content_hash, required) VALUES ($1, 'd', $2, 'f', 'h', $3)", [id(1), category, required]);
  const request = (n: number, status = "pending") => failure("INSERT INTO authorization_requests (id, property_id, status) VALUES ($1, $2, $3)", [id(n), id(1), status]);

  beforeAll(async () => {
    const { PGlite } = (await import(/* @vite-ignore */ "@electric-sql/pglite" as string)) as { PGlite: new () => Db };
    pg = new PGlite();
    await pg.exec(`
      CREATE ROLE anon NOLOGIN; CREATE ROLE authenticated NOLOGIN; CREATE ROLE service_role NOLOGIN BYPASSRLS;
      CREATE TABLE due_diligence_inventory (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), property_id uuid, document_title text, category text, file_url text, content_hash text, required boolean NOT NULL DEFAULT true, superseded_by uuid);
      CREATE TABLE authorization_requests (id uuid PRIMARY KEY, property_id uuid, status text NOT NULL DEFAULT 'pending', escalated_at timestamptz);
      CREATE TABLE authorization_responses (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), request_id uuid REFERENCES authorization_requests(id), decision text);
      CREATE TABLE title_escrow_orders (id uuid PRIMARY KEY, property_id uuid UNIQUE);
      INSERT INTO authorization_requests VALUES ('${id(50)}', '${id(1)}', 'pending', NULL), ('${id(51)}', '${id(1)}', 'authorized', NULL);
    `);
    const sql = readFileSync("offer-documents-gate.sql", "utf8");
    await pg.exec(sql);
    await pg.exec(sql); // safe to run again
  });

  it("no request, answer or authorization without the three; other updates and authorized offers are left alone", async () => {
    expect(await request(60)).toContain("waiting for title commitment, inspection, appraisal");
    expect(await failure("INSERT INTO authorization_responses (request_id, decision) VALUES ($1, 'confirmed')", [id(50)])).toContain("Not ready yet");
    expect(await failure("UPDATE authorization_requests SET status = 'authorized' WHERE id = $1", [id(50)])).toContain("Not ready yet");
    expect(await failure("UPDATE authorization_requests SET escalated_at = now() WHERE id = $1", [id(50)])).toBe("");
    expect(await failure("UPDATE authorization_requests SET status = 'authorized', escalated_at = now() WHERE id = $1", [id(51)])).toBe("");
    await add("title_commitment");
    await add("inspection");
    await add("appraisal", false);
    expect(await request(60)).toContain("waiting for appraisal");
    await add("appraisal");
    expect(await request(60)).toBe("");
    expect(await failure("INSERT INTO authorization_responses (request_id, decision) VALUES ($1, 'confirmed')", [id(60)])).toBe("");
    expect(await failure("UPDATE authorization_requests SET status = 'authorized' WHERE id = $1", [id(60)])).toBe("");
  });
});
