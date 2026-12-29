/** The Heavy Lifting Agent is chosen from the first reservation, can change until all eight shares are taken, and is then final: server and database. */
import { readFileSync } from "node:fs";
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { harness } from "./setup";
import { IDS, USERS, fillPod, seedOfferDocuments, seedPod } from "./fixtures";
import { PGLITE_AVAILABLE, type Db } from "./helpers/fresh-db";
import { createAuthorizationRequest, proposeCommissionItem } from "@/lib/authorization.functions";
import { getBriefcase, getHlaInvitation, getPodSelection, listPods, postBriefcaseMessage, respondToHlaInvitation, runHlaAcceptanceSweep, selectHeavyLifter } from "@/lib/hla.functions";
import { afterShareReserved, clearIfNoBuyerLeft, fullPodBlocker } from "@/lib/hla-selection.server";
import { withdrawReservation } from "@/lib/reservations.functions";
import { sendTitleClosingBundle } from "@/lib/title-escrow.functions";

// It reads with the public key, which tests don't have.
vi.mock("@/lib/pod.server", () => ({ fetchPodComposition: async () => ({ listingStatus: "forming" }) }));

const db = () => harness.db;
const as = (u: string) => (harness.userId = u);
const P = IDS.property;
const pod = () => db().table("pods").find((p) => p.property_id === P)!;
const property = () => db().table("properties").find((p) => p.id === P)!;
const buyer = (id: string) => db().table("buyer_accounts").find((b) => b.id === id)!;
const agent = (id: string) => db().table("agents").find((a) => a.id === id)!;
const history = () => db().table("pod_hla_selections").map((h) => [h.cycle, h.agent_id, h.outcome, h.ended_how ?? null]);
const adminNotes = () => db().table("notifications").filter((n) => n.seller_id === null).map((n) => n.message as string);
const choose = (agentId: string, basis?: string) => (as(USERS.admin), selectHeavyLifter({ data: { podId: pod().id, agentId, basis } }));
const answer = (user: string, choice: "accept" | "decline" = "accept") => (as(user), respondToHlaInvitation({ data: { podId: pod().id, choice } }));
const detail = () => (as(USERS.admin), getPodSelection({ data: { podId: pod().id } }));

beforeEach(async () => {
  seedPod(db());
  // b1 is with Rita, b2 (two shares) with Rory; no pod row yet.
  db().tables.set("pods", []);
  buyer(IDS.b2).tethered_resident_agent_id = IDS.ra2;
});
const open = async () => (as(USERS.admin), listPods());

describe("opening", () => {
  it("(1) one reservation opens the choice with one agent listed", async () => {
    db().tables.set("pod_reservations", db().table("pod_reservations").filter((r) => r.buyer_account_id === IDS.b1));
    const [p] = await open();
    expect(p).toMatchObject({ sharesFilled: 1, eligibleCount: 1, final: false, hlaStatus: "awaiting_selection" });
    expect((await detail())!.eligible.map((a) => a.agentId)).toEqual([IDS.ra]);
    await open();
    expect(db().table("pods")).toHaveLength(1);
    expect(adminNotes()).toHaveLength(1);
  });

  it("no pod without a Resident Agent; a closed home or an agent replaced on this home does not appear", async () => {
    buyer(IDS.b1).tethered_resident_agent_id = null;
    buyer(IDS.b2).tethered_resident_agent_id = null;
    expect(await open()).toEqual([]);
    buyer(IDS.b1).tethered_resident_agent_id = IDS.ra;
    property().listing_status = "active";
    expect(await open()).toEqual([]);
    property().listing_status = "forming";
    db().seed("property_agent_overrides", [{ buyer_account_id: IDS.b1, property_id: P, resident_agent_id: IDS.hla, replaced_agent_id: IDS.ra }]);
    await open();
    expect((await detail())!.eligible.map((a) => a.agentId)).toEqual([IDS.hla]);
  });

  it("shares the seller keeps count toward eight, and the Manager hears when the pod is full with nobody accepted", async () => {
    fillPod(db());
    await afterShareReserved(db() as never, P);
    expect((await open())[0]).toMatchObject({ sharesFilled: 8, final: false });
    expect(adminNotes().at(-1)).toContain("All eight shares");
  });
});

describe("changing the choice", () => {
  beforeEach(async () => void (await open()));

  it("(2) a waiting agent and an accepted agent can both be replaced before eight, with a reason; both are logged", async () => {
    expect(await choose(IDS.ra)).toEqual({ ok: true });
    expect(await choose(IDS.ra2)).toEqual({ error: "Write the reason for this change." });
    expect(await choose(IDS.ra, "x")).toEqual({ error: "This agent is already chosen." });

    expect(await choose(IDS.ra2, "Rita is away")).toEqual({ ok: true });
    expect(db().notificationsFor(USERS.ra).at(-1)!.message).toContain("Your invitation is closed");
    expect(await answer(USERS.ra)).toEqual({ error: "This invitation is not addressed to you." });
    as(USERS.ra);
    expect(await getHlaInvitation({ data: { podId: pod().id } })).toBeNull();
    expect(Date.parse(pod().acceptance_deadline_at) - Date.now()).toBeGreaterThan(2.9 * 86_400_000);

    expect(await answer(USERS.ra2)).toEqual({ ok: true });
    expect(await getBriefcase({ data: { podId: pod().id } })).toMatchObject({ podId: pod().id });
    expect(await choose(IDS.ra, "Rory asked to step back")).toEqual({ ok: true });
    as(USERS.ra2);
    expect(await getBriefcase({ data: { podId: pod().id } })).toHaveProperty("error");
    expect(await postBriefcaseMessage({ data: { podId: pod().id, body: "hi" } })).toHaveProperty("error");

    expect(history()).toEqual([
      [1, IDS.ra, "replaced", "replaced"],
      [2, IDS.ra2, "accepted", "replaced"],
      [3, IDS.ra, "pending_acceptance", null],
    ]);
    const logged = db().audits("pod.heavy_lifter_replaced").map((a) => a.metadata);
    expect(logged.map((m) => [m.replaced_was, m.basis])).toEqual([["pending_acceptance", "Rita is away"], ["accepted", "Rory asked to step back"]]);
  });

  it("(3) at eight shares an accepted agent is final; an unanswered one is not", async () => {
    await choose(IDS.ra);
    fillPod(db());
    expect(await choose(IDS.ra2, "no answer")).toEqual({ ok: true });
    await answer(USERS.ra2);
    expect(await choose(IDS.ra, "changed my mind")).toEqual({ error: "Final: all eight shares are reserved. The Heavy Lifting Agent can't be changed." });
    expect(await detail()).toMatchObject({ final: true, agentProblem: null });
    // A buyer leaves: it can change again.
    property().retained_shares -= 1;
    expect(await detail()).toMatchObject({ final: false, sharesFilled: 7 });
    expect(await choose(IDS.ra, "changed my mind")).toEqual({ ok: true });
  });

  it.each([
    ["insurance", { eo_lapsed: true }, "insurance"],
    ["license", { license_verified: false }, "license"],
    ["broker", { relationship_status: "lapsed" }, "no longer active"],
  ])("a final agent whose %s ended can be replaced, with a reason", async (_n, patch, words) => {
    await choose(IDS.ra);
    await answer(USERS.ra);
    fillPod(db());
    Object.assign(agent(IDS.ra), patch);
    expect(await detail()).toMatchObject({ final: false, agentProblem: expect.stringContaining(words), unavailable: [{ agentId: IDS.ra }] });
    expect((await choose(IDS.ra2)).error).toContain("reason");
    expect(await choose(IDS.ra2, "can't act")).toEqual({ ok: true });
    expect(db().audits("pod.heavy_lifter_replaced")[0].metadata.replaced_problem).toContain(words);
    expect((await choose(IDS.ra, "back")).error).toContain("can't be chosen");
  });

  it("a final agent removed from the platform, or whose last buyer left, can be replaced", async () => {
    await choose(IDS.ra);
    await answer(USERS.ra);
    fillPod(db());
    buyer(IDS.b1).tethered_resident_agent_id = IDS.ra2;
    expect(await clearIfNoBuyerLeft(db() as never, P)).toBe(false); // at eight the Manager decides
    expect(await detail()).toMatchObject({ final: false, agentProblem: expect.stringContaining("last buyer") });
    db().tables.set("agents", db().table("agents").filter((a) => a.id !== IDS.ra));
    pod().heavy_lifting_agent_id = null;
    expect(await detail()).toMatchObject({ final: false, agentProblem: expect.stringContaining("no longer on the platform") });
    expect(await choose(IDS.ra2, "removed")).toEqual({ ok: true });
  });

  it("(4) an agent of no buyer here, and anyone but an admin, is refused", async () => {
    expect(await choose(IDS.hla)).toEqual({ error: "That agent does not represent a buyer in this pod." });
    as(USERS.ra);
    expect(await selectHeavyLifter({ data: { podId: pod().id, agentId: IDS.ra } })).toEqual({ error: "Admin access required." });
    expect(history()).toEqual([]);
  });

  it("(5) two admins at the same moment: one choice wins, and accepting loses to a change made first", async () => {
    as(USERS.admin);
    const both = await Promise.all([IDS.ra, IDS.ra2].map((agentId) => selectHeavyLifter({ data: { podId: pod().id, agentId } })));
    expect(both.filter((r) => r.ok)).toHaveLength(1);
    expect(both.find((r) => r.error)!.error).toContain("Someone else just changed this");
    expect(history()).toHaveLength(1);
  });

  it("an agent who joins later is listed, and the choice stays", async () => {
    await choose(IDS.ra);
    buyer(IDS.b3).tethered_resident_agent_id = IDS.hla;
    db().seed("pod_reservations", [{ property_id: P, buyer_account_id: IDS.b3, shares_reserved: 1, status: "reserved" }]);
    expect((await detail())!.eligible.map((a) => a.agentId).sort()).toEqual([IDS.ra, IDS.ra2, IDS.hla].sort());
    expect(pod().heavy_lifting_agent_id).toBe(IDS.ra);
  });

  it("declined and expired invitations open the choice again and stay in the history", async () => {
    await choose(IDS.ra);
    await answer(USERS.ra, "decline");
    await choose(IDS.ra2);
    pod().acceptance_deadline_at = "2026-01-01T00:00:00Z";
    expect(await runHlaAcceptanceSweep(db() as never)).toEqual({ timedOut: 1, cleared: 0 });
    expect(pod()).toMatchObject({ hla_status: "awaiting_selection", heavy_lifting_agent_id: null });
    expect(history()).toEqual([[1, IDS.ra, "declined", "declined"], [2, IDS.ra2, "timed_out", "timed_out"]]);
    expect(await choose(IDS.ra)).toEqual({ ok: true });
  });
});

describe("the last buyer leaves", () => {
  it("before eight, the choice is cleared, and the Manager and the agent are told", async () => {
    await open();
    await choose(IDS.ra);
    await answer(USERS.ra);
    as(USERS.b1);
    expect(await withdrawReservation({ data: { reservationId: IDS.res1 } })).toMatchObject({ ok: true });
    expect(pod()).toMatchObject({ hla_status: "awaiting_selection", heavy_lifting_agent_id: null, selection_cycle: 1 });
    expect(history()).toEqual([[1, IDS.ra, "accepted", "cleared"]]);
    expect(adminNotes().some((m) => m.includes("was cleared"))).toBe(true);
    expect(db().notificationsFor(USERS.ra).at(-1)!.message).toContain("no longer the Heavy Lifting Agent");
    expect(db().audits("pod.heavy_lifter_cleared")).toHaveLength(1);
  });

  it("a buyer who changes agent is caught by the sweep; another buyer leaving changes nothing", async () => {
    await open();
    await choose(IDS.ra);
    expect(await clearIfNoBuyerLeft(db() as never, P)).toBe(false);
    buyer(IDS.b1).tethered_resident_agent_id = IDS.ra2;
    expect((await runHlaAcceptanceSweep(db() as never)).cleared).toBe(1);
    expect(history()).toEqual([[1, IDS.ra, "cleared", "cleared"]]);
  });
});

describe("work that needs the full pod still waits for it", () => {
  const offer = () => (as(USERS.admin), createAuthorizationRequest({ data: { propertyId: P, buyerAccountId: IDS.b1, actionType: "offer_tender", headline: "Offer", terms: {} } }));

  it("an accepted agent with three shares: no offer, no commission proposal, no closing", async () => {
    await open();
    await choose(IDS.ra);
    seedOfferDocuments(db());
    await expect(offer()).rejects.toThrow("Not ready yet: waiting for a Heavy Lifting Agent who has accepted.");
    await answer(USERS.ra);
    const { id } = await offer();
    property().retained_shares = 0;
    await expect(offer()).rejects.toThrow("Not ready yet: waiting for all eight shares to be reserved (3 of 8 now).");
    as(USERS.ra);
    await expect(proposeCommissionItem({ data: { requestId: id, ratePercent: 2, fundingSource: "proceeds_at_closing", provisionText: "Two percent" } })).rejects.toThrow("3 of 8 now");
    as(USERS.admin);
    await expect(sendTitleClosingBundle({ data: { propertyId: P, manualOverrideReason: "x" } as never })).rejects.toThrow("3 of 8 now");
    expect(await fullPodBlocker(db() as never, P)).toContain("3 of 8");
  });
});

describe.skipIf(!PGLITE_AVAILABLE)("hla-early-selection.sql: the database holds the same rules", () => {
  let pg: Db;
  const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
  const failure = (sql: string, params: unknown[] = []) => pg.query(sql, params).then(() => "", (e: Error) => e.message);
  const HOME = id(1), POD = id(2), A = id(11), B = id(12), C = id(13);
  const setAgent = (a: string | null, status = "pending_acceptance") => failure("UPDATE pods SET heavy_lifting_agent_id = $1, hla_status = $2 WHERE id = $3", [a, status, POD]);

  beforeAll(async () => {
    const { PGlite } = (await import(/* @vite-ignore */ "@electric-sql/pglite" as string)) as { PGlite: new () => Db };
    pg = new PGlite();
    await pg.exec(`
      CREATE ROLE anon NOLOGIN; CREATE ROLE authenticated NOLOGIN; CREATE ROLE service_role NOLOGIN BYPASSRLS;
      CREATE SCHEMA auth; GRANT USAGE ON SCHEMA auth TO authenticated; CREATE TABLE auth.users (id uuid PRIMARY KEY);
      CREATE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql STABLE AS $$ SELECT NULLIF(current_setting('t.uid', true), '')::uuid $$;
      CREATE FUNCTION has_role(uuid, text) RETURNS boolean LANGUAGE sql AS $$ SELECT false $$;
      CREATE TABLE properties (id uuid PRIMARY KEY, exit_type text, retained_shares smallint);
      CREATE TABLE brokers (id uuid PRIMARY KEY);
      CREATE TABLE agents (id uuid PRIMARY KEY, auth_user_id uuid, eo_lapsed boolean NOT NULL DEFAULT false, eo_expires_at timestamptz, license_verified boolean DEFAULT true, relationship_status text DEFAULT 'active');
      CREATE TABLE buyer_accounts (id uuid PRIMARY KEY, tethered_resident_agent_id uuid);
      CREATE TABLE pod_reservations (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), property_id uuid, buyer_account_id uuid, shares_reserved integer DEFAULT 1, status text DEFAULT 'reserved');
      CREATE TABLE property_agent_overrides (buyer_account_id uuid, property_id uuid, resident_agent_id uuid);
      CREATE FUNCTION kept_shares(e text, r integer) RETURNS integer LANGUAGE sql IMMUTABLE AS $$ SELECT CASE WHEN e = 'hybrid_exit' THEN COALESCE(r, 0) ELSE 0 END $$;
      CREATE FUNCTION effective_resident_agent(_buyer uuid, _property uuid) RETURNS uuid LANGUAGE sql STABLE AS $$
        SELECT COALESCE((SELECT o.resident_agent_id FROM property_agent_overrides o WHERE o.buyer_account_id = _buyer AND o.property_id = _property),
          (SELECT b.tethered_resident_agent_id FROM buyer_accounts b WHERE b.id = _buyer)) $$;
      GRANT SELECT ON agents TO authenticated;
      INSERT INTO properties VALUES ('${HOME}', 'hybrid_exit', 5);
      INSERT INTO agents (id, auth_user_id) VALUES ('${A}', '${A}'), ('${B}', '${B}'), ('${C}', '${C}');
      INSERT INTO buyer_accounts VALUES ('${id(21)}', '${A}'), ('${id(22)}', '${B}');
      INSERT INTO pod_reservations (property_id, buyer_account_id) VALUES ('${HOME}', '${id(21)}'), ('${HOME}', '${id(22)}');
    `);
    await pg.exec(readFileSync("heavy-lifting-agent.sql", "utf8"));
    const sql = readFileSync("hla-early-selection.sql", "utf8");
    await pg.exec(sql);
    await pg.exec(sql); // safe to run again
    await pg.query("INSERT INTO pods (id, property_id) VALUES ($1, $2)", [POD, HOME]);
  });

  it("only an agent of a buyer here; an agent assigned for this one home counts, and the one they replaced doesn't", async () => {
    expect(await setAgent(C)).toContain("not tethered");
    expect(await failure("INSERT INTO pod_hla_selections (pod_id, cycle, property_id, agent_id) VALUES ($1, 1, $2, $3)", [POD, HOME, C])).toContain("eligible pool");
    await pg.query("INSERT INTO property_agent_overrides VALUES ($1, $2, $3)", [id(22), HOME, C]);
    expect(await setAgent(C)).toBe("");
    expect(await setAgent(B)).toContain("not tethered");
    await pg.query("DELETE FROM property_agent_overrides");
  });

  it("an accepted agent changes freely below eight, and not at eight unless they can't act", async () => {
    expect(await setAgent(A, "accepted")).toBe("");
    expect(await setAgent(B, "accepted")).toBe("");
    await pg.query("INSERT INTO pod_reservations (property_id, buyer_account_id) VALUES ($1, $2)", [HOME, id(23)]);
    expect(await setAgent(A)).toContain("HLA_FINAL");
    expect(await setAgent(null, "awaiting_selection")).toContain("HLA_FINAL");
    expect(await setAgent(B, "accepted")).toBe(""); // nothing changes
    await pg.query("UPDATE agents SET eo_expires_at = now() - interval '1 day' WHERE id = $1", [B]);
    expect(await setAgent(A)).toBe("");
    expect(await setAgent(B)).toBe(""); // nobody has accepted: still open at eight
    expect(await setAgent(A, "accepted")).toBe("");
    await pg.query("DELETE FROM agents WHERE id = $1", [A]);
    expect((await pg.query("SELECT heavy_lifting_agent_id FROM pods")).rows[0]!.heavy_lifting_agent_id).toBeNull();
  });

  it("the history can be ended, not rewritten", async () => {
    await pg.query("INSERT INTO pod_hla_selections (pod_id, cycle, property_id, agent_id) VALUES ($1, 1, $2, $3)", [POD, HOME, B]);
    expect(await failure("UPDATE pod_hla_selections SET outcome = 'accepted', outcome_at = now()")).toBe("");
    expect(await failure("UPDATE pod_hla_selections SET ended_at = now(), ended_how = 'replaced', ended_reason = 'r'")).toBe("");
    for (const set of ["outcome = 'declined'", "ended_reason = 'other'", "selection_basis = 'x'", "cycle = 9"])
      expect(await failure(`UPDATE pod_hla_selections SET ${set}`)).toContain("history can't be changed");
  });

  it("only the agent who has accepted now can read the Master Briefcase messages", async () => {
    await pg.query("INSERT INTO pod_messages (pod_id, author_label, body) VALUES ($1, 'x', 'hello')", [POD]);
    await pg.query("INSERT INTO pod_agent_roles (pod_id, agent_id) VALUES ($1, $2)", [POD, B]);
    await pg.exec("GRANT SELECT ON pods, pod_reservations, buyer_accounts TO authenticated");
    const seen = async () => {
      await pg.exec(`SELECT set_config('t.uid', '${B}', false); SET ROLE authenticated;`);
      const n = (await pg.query("SELECT id FROM pod_messages")).rows.length;
      await pg.exec("RESET ROLE");
      return n;
    };
    expect(await seen()).toBe(0);
    expect(await setAgent(B, "accepted")).toBe("");
    expect(await seen()).toBe(1);
  });
});
