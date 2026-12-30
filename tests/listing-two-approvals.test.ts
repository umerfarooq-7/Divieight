/**
 * Client change A8 on a real Postgres (PGlite): a listing is published only after its Listing Agent and divieight approved exactly what will be shown.
 * The real SQL scripts run on a small copy of the base tables, and the app's own server functions run on top of them. Skips when PGlite isn't installed.
 */
import { readFileSync } from "node:fs";
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { PGLITE_AVAILABLE, type Db } from "./helpers/fresh-db";
import { ADMIN, AGENT, AGENT_USER, BROKER, BROKER_USER, OTHER_AGENT, OTHER_USER, SELLER, U, openListingPg } from "./helpers/listing-pg";
import { approveListing, decideItem, declineListing, returnListing, reviewQueue, submitListing } from "@/lib/listing-review.server";
import { VERSION_STATUS_LABELS, exitText, type ListingChangeInput } from "@/lib/listing-approval";

vi.mock("@/lib/seller-w9.server", () => ({ assertSellerW9ForProperty: async () => undefined }));
vi.mock("@/lib/seller-vetting.server", () => ({ sellerListingGate: async () => ({ blocked: gate.blocked, review: false, open: ["Selfie"], message: "Your eligibility isn't clear." }) }));
const gate = { blocked: false };

let n = 100;
let P = "";
let pg: Db;
let t: Awaited<ReturnType<typeof openListingPg>>;
let db: any;
const rows: typeof t.rows = (...a) => t.rows(...a);
const one: typeof t.one = (...a) => t.one(...a);
const refused: typeof t.refused = (...a) => t.refused(...a);
const as: typeof t.as = (...a) => t.as(...a);
const seller: typeof t.seller = (fn) => t.seller(fn);

const property = () => one("SELECT * FROM properties WHERE id = $1", [P]);
const version = () => one("SELECT * FROM listing_versions WHERE property_id = $1 ORDER BY submitted_at DESC LIMIT 1", [P]);
const pending = () => rows("SELECT * FROM listing_content_items WHERE property_id = $1 AND disposition = 'pending' ORDER BY created_at, label", [P]);
const agentDecides = (itemId: string, o: Record<string, unknown> = {}) => decideItem(db, { itemId, disposition: "approved", userId: AGENT_USER, agentId: AGENT, brokerId: null, ...o } as never);
const agentApproves = async () => { for (const i of await pending()) await agentDecides(i.id); };
const send = (change?: ListingChangeInput) => submitListing(db, { userId: SELLER, propertyId: P, change });
const approve = async () => approveListing(db, { adminId: ADMIN, versionId: (await version()).id });
const publicPage = () => as("", "anon", async () => ({ home: (await rows("SELECT * FROM properties WHERE id = $1", [P]))[0], media: await rows("SELECT * FROM property_media WHERE property_id = $1 ORDER BY display_order", [P]) }));
const told = async (uid: string) => (await rows("SELECT message FROM notifications WHERE seller_id = $1", [uid])).map((r) => r.message as string);
/** What the edit page sends: the whole listing with the seller's edits in it. */
async function edited(o: Partial<ListingChangeInput["facts"]> = {}, media?: (m: any[]) => any[]): Promise<ListingChangeInput> {
  const p = await property();
  const m = await rows("SELECT id, url, media_type, caption, narrative FROM property_media WHERE property_id = $1 ORDER BY display_order", [P]);
  const facts = Object.fromEntries(["address", "city", "state", "zip", "property_type", "usage_tag", "bedrooms", "square_footage", "amenities", "description"].map((k) => [k, p[k]]));
  return { facts: { ...facts, bathrooms: Number(p.bathrooms), listing_price: Number(p.listing_price), ...o } as never, media: media ? media(m) : m } as ListingChangeInput;
}

describe.skipIf(!PGLITE_AVAILABLE)("listing-two-approvals.sql and the review flow", () => {
  beforeAll(async () => {
    t = await openListingPg();
    ({ pg, db } = t);
    for (const f of ["listing-agent-approval.sql", "listing-agent-engagement.sql", "listing-approval-escalation.sql", "listing-lock.sql"]) await pg.exec(readFileSync(f, "utf8"));
    // What exists before the script: one live listing, one waiting under the earlier process, one only saved.
    await pg.exec(`INSERT INTO public.properties (id, seller_id, address, status, content_approval_status, listing_agent_id, listing_agent_engagement_status, published_at, listing_price) VALUES
      ('${U(91)}', '${SELLER}', '1 Live St', 'listed', 'approved', '${AGENT}', 'accepted', '2026-10-01T00:00:00Z', 100),
      ('${U(92)}', '${SELLER}', '2 Waiting St', 'pending_review', 'approved', '${AGENT}', 'accepted', NULL, 100),
      ('${U(93)}', '${SELLER}', '3 Saved St', 'pending_review', 'not_submitted', NULL, 'none', NULL, 100);
      INSERT INTO public.listing_content_items (property_id, item_type, original_content, disposition) VALUES ('${U(92)}', 'description', 'Old text', 'approved');`);
    const sql = readFileSync("listing-two-approvals.sql", "utf8");
    await pg.exec(sql);
    await pg.exec(sql); // safe to run again
  }, 120_000);

  beforeEach(async () => {
    gate.blocked = false;
    P = U(n++);
    await pg.exec(`DELETE FROM public.notifications;
      INSERT INTO public.properties (id, seller_id, address, city, state, zip, property_type, usage_tag, bedrooms, bathrooms, square_footage, listing_price, description, exit_type, retained_shares, amenities, listing_agent_id, listing_agent_engagement_status)
        VALUES ('${P}', '${SELLER}', '9 Ranch Rd', 'Lusk', 'WY', '82225', 'Villa', 'owner_occupied', 3, 2.5, 2100, 800000, 'A quiet home near the river.', 'hybrid_exit', 1, '["Pool"]', '${AGENT}', 'accepted');
      INSERT INTO public.property_media (property_id, url, caption, display_order) VALUES ('${P}', '${P}/a.jpg', 'Front door', 0), ('${P}', '${P}/b.jpg', NULL, 1);`);
  });

  it("the agent is asked about the facts and price, the photos and every text", async () => {
    await send();
    const items = await pending();
    expect(items.map((i) => i.item_type).sort()).toEqual(["description", "facts", "photo_caption", "photos"]);
    const facts = items.find((i) => i.item_type === "facts")!.original_content;
    expect(facts).toContain("Price: $800,000");
    expect(facts).toContain("Hybrid Exit, seller keeps 1 of 8 shares");
  });

  it("clean content is not published after the agent approves; it is after divieight approves, and the admins are told", async () => {
    await send();
    await agentApproves();
    expect(await property()).toMatchObject({ status: "pending_review", content_approval_status: "approved", compliance_status: "waiting_review", published_at: null });
    expect(await version()).toMatchObject({ status: "admin_review", flagged_phrases: [] });
    expect((await version()).scanned_at).not.toBeNull();
    expect((await told(ADMIN)).join()).toMatch(/waiting for divieight's review/);
    expect((await publicPage()).home).toBeUndefined();

    expect(await approve()).toEqual({ published: true, message: null });
    expect((await publicPage()).home).toMatchObject({ status: "listed" });
    expect(await version()).toMatchObject({ status: "published", agent_id: AGENT, agent_approved_by: AGENT_USER, admin_approved_by: ADMIN });
    const log = (await rows("SELECT action_type FROM audit_log WHERE entity_id = $1", [P])).map((r) => r.action_type);
    for (const a of ["listing.content_submitted_for_approval", "listing.agent_approved", "listing.phrase_scan_done", "listing.admin_approved", "listing.published"]) expect(log).toContain(a);
  });

  it("flagged phrases go to the same queue, with the agent's comment", async () => {
    await pg.query("UPDATE properties SET description = 'A guaranteed return on this home.' WHERE id = $1", [P]);
    await send();
    const items = await pending();
    for (const i of items) await agentDecides(i.id, i.item_type === "facts" ? { comment: "Price checked against two sales." } : {});
    const row = (await reviewQueue(db)).find((r) => r.property_id === P)!;
    expect(row.status).toBe("admin_review");
    expect(row.flagged_phrases.length).toBeGreaterThan(0);
    expect(row).toMatchObject({ agent_name: "Lee Lister", seller_name: "Sam Seller", agent_comment: "Property facts and price: Price checked against two sales." });
    expect(row.photos).toHaveLength(2);
  });

  it("divieight cannot publish before the agent approves, and cannot give the agent's approval", async () => {
    await send();
    await expect(approve()).rejects.toThrow("The Listing Agent has not approved this listing yet.");
    const [item] = await pending();
    await expect(decideItem(db, { itemId: item!.id, disposition: "approved", userId: ADMIN, agentId: null, brokerId: null })).rejects.toThrow("Not authorized");
    await expect(decideItem(db, { itemId: item!.id, disposition: "approved", userId: OTHER_USER, agentId: OTHER_AGENT, brokerId: null })).rejects.toThrow("Not authorized");
    expect((await property()).status).toBe("pending_review");
  });

  it("only an admin can give divieight's approval", async () => {
    await send();
    await agentApproves();
    const id = (await version()).id;
    await expect(approveListing(db, { adminId: AGENT_USER, versionId: id })).rejects.toThrow("Not authorized");
    await expect(declineListing(db, { adminId: SELLER, versionId: id, reason: "Not this one" })).rejects.toThrow("Not authorized");
  });

  it("a listing with no photos and no text still needs the agent, and one with no Listing Agent never publishes", async () => {
    await pg.query("DELETE FROM property_media WHERE property_id = $1", [P]);
    await pg.query("UPDATE properties SET description = NULL, listing_agent_id = NULL, listing_agent_engagement_status = 'none' WHERE id = $1", [P]);
    expect(await send()).toMatchObject({ itemCount: 1 });
    const [item] = await pending();
    await expect(agentDecides(item!.id)).rejects.toThrow("Accept the engagement");
    await expect(approve()).rejects.toThrow("has not approved");
    await pg.query("UPDATE properties SET listing_agent_id = $2, listing_agent_engagement_status = 'accepted' WHERE id = $1", [P, AGENT]);
    await agentApproves();
    expect((await approve()).published).toBe(true);
  });

  it("the agent's broker can stand in, and it is recorded", async () => {
    await send();
    for (const i of await pending()) await decideItem(db, { itemId: i.id, disposition: "approved", userId: BROKER_USER, agentId: null, brokerId: BROKER });
    expect(await version()).toMatchObject({ status: "admin_review", agent_approved_role: "broker_of_record", agent_approved_by: BROKER_USER });
  });

  it("the agent's wording is what is published; facts and photos can only be approved or sent back", async () => {
    await send();
    const items = await pending();
    await expect(agentDecides(items.find((i) => i.item_type === "facts")!.id, { disposition: "approved_with_modification", revisedText: "x" })).rejects.toThrow("The seller makes the change");
    for (const i of items) await agentDecides(i.id, i.item_type === "photo_caption" ? { disposition: "approved_with_modification", revisedText: "The front door" } : {});
    await approve();
    expect((await publicPage()).media[0]!.caption).toBe("The front door");
  });

  it("a declined listing tells the seller and the agent why, and both approvals start again", async () => {
    await send();
    await agentApproves();
    await expect(declineListing(db, { adminId: ADMIN, versionId: (await version()).id, reason: " " })).rejects.toThrow("Say why");
    await declineListing(db, { adminId: ADMIN, versionId: (await version()).id, reason: "The second photo shows a neighbour." });
    expect(await property()).toMatchObject({ status: "draft", compliance_status: "denied", listing_rejection_reason: "The second photo shows a neighbour." });
    for (const u of [SELLER, AGENT_USER]) expect((await told(u)).join()).toContain("The second photo shows a neighbour.");
    await expect(approve()).rejects.toThrow("no longer waiting");
    await send();
    expect(await version()).toMatchObject({ status: "agent_review", agent_approved_at: null });
    expect(await pending()).toHaveLength(4);
    expect((await property()).listing_rejection_reason).toBeNull();
  });

  it("the agent sending one item back, or the whole listing, returns it to the seller", async () => {
    await send();
    const [first, second] = await pending();
    await agentDecides(first!.id, { disposition: "rejected", reason: "Wrong price" });
    expect(await property()).toMatchObject({ status: "draft", content_approval_status: "changes_requested", listing_rejection_reason: "Wrong price" });
    await expect(agentDecides(second!.id)).rejects.toThrow("no longer waiting");
    await send();
    await agentApproves();
    await returnListing(db, { userId: AGENT_USER, agent: { id: AGENT, full_name: "Lee Lister" }, propertyId: P, reason: "I found a mistake." });
    expect((await version()).status).toBe("changes_requested");
    await expect(approve()).rejects.toThrow("no longer waiting");
  });

  it("an edit after the agent approved ends the review: text, price and photos alike", async () => {
    const edits = ["UPDATE properties SET description = 'New text' WHERE id = $1", "UPDATE properties SET listing_price = 900000 WHERE id = $1", "UPDATE property_media SET caption = 'New' WHERE property_id = $1 AND display_order = 0", "DELETE FROM property_media WHERE property_id = $1 AND display_order = 1"];
    for (const sql of edits) {
      await send();
      await agentApproves();
      const id = (await version()).id;
      await seller(() => pg.query(sql, [P]));
      expect(await property()).toMatchObject({ status: "draft", content_approval_status: "not_submitted" });
      expect((await one("SELECT status FROM listing_versions WHERE id = $1", [id])).status).toBe("replaced");
      await expect(approveListing(db, { adminId: ADMIN, versionId: id })).rejects.toThrow("no longer waiting");
    }
  });

  it("a new Listing Agent decides again", async () => {
    await send();
    await agentApproves();
    await pg.query("UPDATE properties SET listing_agent_id = $2, listing_agent_engagement_status = 'pending' WHERE id = $1", [P, OTHER_AGENT]);
    expect(await version()).toMatchObject({ status: "agent_review", agent_approved_at: null });
    expect(await pending()).toHaveLength(4);
    await expect(agentDecides((await pending())[0]!.id)).rejects.toThrow("Accept the engagement");
  });

  describe("a live listing", () => {
    beforeEach(async () => {
      await send();
      await agentApproves();
      await approve();
    });

    it("a new caption is not public until both approve, and only the caption is asked about", async () => {
      await send(await edited({}, (m) => m.map((x, i) => (i === 0 ? { ...x, caption: "Repainted door" } : x))));
      expect((await pending()).map((i) => i.item_type)).toEqual(["photo_caption"]);
      const captionNow = async () => (await publicPage()).media[0]!.caption;
      expect(await captionNow()).toBe("Front door");
      await agentApproves();
      expect(await captionNow()).toBe("Front door");
      expect((await property()).status).toBe("listed");
      const published = (await property()).published_at;
      expect((await approve()).published).toBe(true);
      expect(await captionNow()).toBe("Repainted door");
      expect((await property()).published_at).toEqual(published);
      expect((await rows("SELECT status FROM listing_versions WHERE property_id = $1 ORDER BY submitted_at", [P])).map((r) => r.status)).toEqual(["superseded", "published"]);
    });

    it("price, text and photos change together, once", async () => {
      await send(await edited({ listing_price: 850000, description: "Now with a new roof." }, (m) => [{ id: null, url: `${P}/c.jpg`, media_type: "photo", caption: "Roof", narrative: null }, m[0]]));
      expect((await pending()).map((i) => i.item_type).sort()).toEqual(["description", "facts", "photo_caption", "photos"]);
      await agentApproves();
      expect(await publicPage()).toMatchObject({ home: { listing_price: "800000" }, media: [{ url: `${P}/a.jpg` }, { url: `${P}/b.jpg` }] });
      await approve();
      const page = await publicPage();
      expect(page.home).toMatchObject({ listing_price: "850000", description: "Now with a new roof.", exit_type: "hybrid_exit", retained_shares: 1 });
      expect(page.media.map((m) => m.url)).toEqual([`${P}/c.jpg`, `${P}/a.jpg`]);
    });

    it("a declined change leaves the live page alone", async () => {
      await send(await edited({ description: "Too much." }));
      await agentApproves();
      await declineListing(db, { adminId: ADMIN, versionId: (await version()).id, reason: "Please say less." });
      expect(await property()).toMatchObject({ status: "listed", description: "A quiet home near the river.", listing_rejection_reason: null });
      for (const u of [SELLER, AGENT_USER]) expect((await told(u)).join()).toContain("Please say less.");
    });

    it("nothing can be changed around the approvals, by the seller or by the server", async () => {
      const writes = ["UPDATE properties SET description = 'x' WHERE id = $1", "UPDATE properties SET listing_price = 1 WHERE id = $1", "UPDATE properties SET retained_shares = 2 WHERE id = $1", "UPDATE property_media SET caption = 'x' WHERE property_id = $1", "DELETE FROM property_media WHERE property_id = $1", "INSERT INTO property_media (property_id, url) VALUES ($1, 'z.jpg')"];
      for (const w of writes) {
        expect(await seller(() => refused(w, [P])), w).toMatch(/This listing is live/);
        expect(await as("", "service_role", () => refused(w, [P])), w).toMatch(/This listing is live/);
      }
      await expect(send()).rejects.toThrow("Use Edit listing");
      await expect(send(await edited())).rejects.toThrow("Nothing has changed");
      await expect(send(await edited({}, (m) => [...m, { id: null, url: "someone-else/x.jpg", media_type: "photo" }]))).rejects.toThrow("does not belong");
      const sneaky = await edited({ description: "y" });
      Object.assign(sneaky.facts, { retained_shares: 7, seller_id: OTHER_USER });
      await send(sneaky);
      expect((await version()).facts).toMatchObject({ retained_shares: 1 });
      expect((await version()).facts).not.toHaveProperty("seller_id");
    });

    it("the file behind a live or waiting photo can't be swapped or deleted", async () => {
      await pg.query("INSERT INTO storage.objects (bucket_id, name) VALUES ('property-media', $1), ('property-media', $2)", [`${P}/a.jpg`, `${P}/unused.jpg`]);
      expect(await seller(() => rows("UPDATE storage.objects SET metadata = '{}' WHERE name LIKE $1 RETURNING name", [`${P}/%`]))).toEqual([{ name: `${P}/unused.jpg` }]);
      expect(await seller(() => rows("DELETE FROM storage.objects WHERE name LIKE $1 RETURNING name", [`${P}/%`]))).toEqual([{ name: `${P}/unused.jpg` }]);
    });

    it("a full pod can't be changed, and ordinary platform updates still work", async () => {
      await send(await edited({ description: "Later." }));
      await agentApproves();
      await as("", "service_role", () => pg.query("UPDATE properties SET listing_status = 'system_lock' WHERE id = $1", [P]));
      await expect(approve()).rejects.toThrow("the pod is full");
      expect((await property()).description).toBe("A quiet home near the river.");
    });
  });

  it("nobody sets the status or the approvals directly", async () => {
    expect(await seller(() => refused("UPDATE properties SET status = 'listed' WHERE id = $1", [P]))).toMatch(/needs the Listing Agent's approval and divieight's approval/);
    expect(await as("", "service_role", () => refused("UPDATE properties SET status = 'listed' WHERE id = $1", [P]))).toMatch(/needs the Listing Agent's approval/);
    expect(await seller(() => refused("INSERT INTO properties (seller_id, status) VALUES ($1, 'listed')", [SELLER]))).toMatch(/needs the Listing Agent's approval/);
    for (const set of ["content_approval_status = 'approved'", "compliance_status = 'cleared'", `listing_agent_id = '${OTHER_AGENT}'`, "listing_agent_engagement_status = 'pending'"]) {
      expect(await seller(() => refused(`UPDATE properties SET ${set} WHERE id = $1`, [P])), set).toMatch(/set by the platform/);
    }
    await send();
    expect(await seller(() => refused("UPDATE listing_versions SET status = 'approved' WHERE property_id = $1", [P]))).toMatch(/permission denied/);
    expect(await seller(() => refused("UPDATE listing_content_items SET disposition = 'approved' WHERE property_id = $1", [P]))).toMatch(/permission denied/);
    const versionId = (await version()).id;
    expect(await seller(() => refused("SELECT publish_listing_version($1)", [versionId]))).toMatch(/permission denied/);
    // Both approvals recorded but the status written by hand: still refused, because the approved copy must be what is published.
    await agentApproves();
    gate.blocked = true;
    expect(await approve()).toMatchObject({ published: false });
    expect(await as("", "service_role", () => refused("UPDATE properties SET status = 'listed' WHERE id = $1", [P]))).toMatch(/needs the Listing Agent's approval/);
    gate.blocked = false;
    expect(await approve()).toMatchObject({ published: true });
  });

  it("a seller reads only their own versions", async () => {
    await send();
    expect(await seller(() => rows("SELECT id FROM listing_versions WHERE property_id = $1", [P]))).toHaveLength(1);
    expect(await as(OTHER_USER, "authenticated", () => rows("SELECT id FROM listing_versions"))).toHaveLength(0);
    expect(await as("", "anon", () => refused("SELECT id FROM listing_versions"))).toMatch(/permission denied/);
  });

  it("what was already live stays live, and what was waiting goes back to its agent", async () => {
    expect(await one("SELECT status, published_at FROM properties WHERE id = $1", [U(91)])).toMatchObject({ status: "listed" });
    expect(await rows("SELECT kind, status, note FROM listing_versions WHERE property_id = $1", [U(91)])).toEqual([{ kind: "earlier", status: "published", note: "Published under the earlier process." }]);
    expect(await rows("SELECT kind, status FROM listing_versions WHERE property_id = $1", [U(92)])).toEqual([{ kind: "new", status: "agent_review" }]);
    expect(await rows("SELECT disposition FROM listing_content_items WHERE property_id = $1 AND original_content = 'Old text'", [U(92)])).toEqual([{ disposition: "approved" }]);
    expect(await rows("SELECT id FROM listing_versions WHERE property_id = $1", [U(93)])).toEqual([]);
  });

  it("a property can still be deleted before it is live", async () => {
    await send();
    expect(await seller(() => refused("DELETE FROM properties WHERE id = $1", [P]))).toBe("");
  });
});

describe("the screens", () => {
  it("say who still has to approve, in plain words", () => {
    expect(VERSION_STATUS_LABELS.admin_review).toBe("Waiting for divieight review");
    expect(exitText({ exit_type: "hybrid_exit", retained_shares: 2 })).toContain("keeps 2 of 8");
    for (const f of ["src/components/ListingAgentTagger.tsx", "src/routes/agent.listings.$id.tsx", "src/routes/agent.listings.index.tsx", "src/routes/admin.listing-compliance.tsx"]) expect(readFileSync(f, "utf8"), f).not.toMatch(/Gate [12]/);
  });
  it("no page writes published content or the listing status straight to the database for a live listing", () => {
    expect(readFileSync("src/routes/onboarding.media.tsx", "utf8")).not.toMatch(/status: "pending_review"/);
    for (const f of ["src/routes/onboarding.media.tsx", "src/routes/onboarding.listing.tsx"]) expect(readFileSync(f, "utf8"), f).toMatch(/data\.status === "listed"[\s\S]{0,80}listings\/\$id\/edit/);
  });
});
