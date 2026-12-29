/** Identity checks: one switch, screening only after the ID and the selfie, no answer is never clear, and the person is never told why. */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { readFileSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";
import { harness } from "./setup";
import { seedPod, IDS, USERS } from "./fixtures";
import { checkSelfie, identityProviders, scanIdDocument, screenPerson, setIdentityProviderForTesting } from "@/lib/identity-provider";
import { saveMemberIdentityFn, getMyAccountMembers } from "@/lib/account-members.functions";
import { getLivenessState, submitLivenessSelfie } from "@/lib/liveness.functions";
import { getDeclarationState, submitEligibilityDeclaration } from "@/lib/eligibility-declaration.functions";
import { listPossibleSanctionsMatches, resolveSanctionsIdentity } from "@/lib/eligibility-engine.functions";
import { retryPendingScreenings } from "@/lib/eligibility-engine.server";
import { listMyTetheredBuyers } from "@/lib/agent-leads.functions";
import { openVerificationRequestFn } from "@/lib/buyer-status.functions";

const db = () => harness.db;
const screenings = () => db().table("member_sanctions_screenings");
const member = (id: string) => db().table("account_members").find((m) => m.id === id)!;
const yes = { q1: "yes", q2: "yes", q3: "yes", q4: "yes", q5: "yes", q6: "yes" } as const;
const subject = { fullName: "Alice One", dateOfBirth: "1980-01-01", idDocumentRef: "x" };
const photo = { storagePath: "u/s.jpg", fileName: "me.jpg", contentType: "image/jpeg" };

const identity = (id: string, name: string, path: string | null = `${USERS.b1}/buyer-license-1.jpg`) => {
  harness.userId = USERS.b1;
  return saveMemberIdentityFn({ data: { actingMemberId: id, fullName: name, address: "1 Main St", dateOfBirth: id === IDS.b1m1 ? "1980-01-01" : "1982-02-02", idDocumentNumber: `ID-${id}`, idDocumentPath: path } });
};
let n = 0;
const selfie = (id: string, fileName = "me.jpg") => {
  harness.userId = USERS.b1;
  return submitLivenessSelfie({ data: { actingMemberId: id, selfiePath: `${USERS.b1}/selfie-${++n}.jpg`, selfieFileName: fileName, contentType: "image/jpeg" } });
};
const declare = (id: string) => {
  harness.userId = USERS.b1;
  return submitEligibilityDeclaration({ data: { actingMemberId: id, answers: yes, attestedPersonally: true, signedName: member(id).full_name, supersedesId: null } });
};

beforeEach(() => {
  seedPod(db());
  for (const m of db().table("account_members")) Object.assign(m, { status: "active", id_document_url: null, date_of_birth: null, address: null, vetting_status: null });
  db().table("buyer_accounts").find((a) => a.id === IDS.b1)!.onboarding_status = "not_started";
  vi.spyOn(console, "error").mockImplementation(() => {});
});
afterEach(() => {
  for (const c of ["id_scan", "selfie", "screening"] as const) setIdentityProviderForTesting(c, null);
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

describe("when a person is screened", () => {
  it("not on the ID alone, not on a selfie that didn't pass, and once for each person after both", async () => {
    await identity(IDS.b1m1, "Alice One");
    expect(screenings()).toEqual([]);
    await selfie(IDS.b1m1, "liveness-inconclusive.jpg");
    expect(screenings()).toEqual([]);
    await selfie(IDS.b1m1);
    expect(screenings().map((s) => [s.account_member_id, s.status])).toEqual([[IDS.b1m1, "clear"]]);
    await identity(IDS.b1m2, "Bob One");
    await selfie(IDS.b1m2);
    await declare(IDS.b1m1);
    await declare(IDS.b1m2);
    expect(screenings().map((s) => s.account_member_id).sort()).toEqual([IDS.b1m1, IDS.b1m2].sort());
  });

  it("the provider, its reference, the time and the result are saved with all three checks", async () => {
    await identity(IDS.b1m1, "Alice One");
    await selfie(IDS.b1m1);
    const [scan] = db().table("member_id_scans");
    const [live] = db().table("member_liveness_checks");
    expect(scan).toMatchObject({ account_member_id: IDS.b1m1, provider: "simulated", status: "passed" });
    expect(live).toMatchObject({ provider: "simulated", status: "passed" });
    expect(screenings()[0]).toMatchObject({ provider: "simulated", status: "clear" });
    for (const r of [scan, live, screenings()[0]]) expect(r!.provider_reference).toMatch(/^sim-/);
    expect(scan!.checked_at && live!.checked_at).toBeTruthy();
    // Nothing about the person or the document is copied into the scan record.
    expect(JSON.stringify(scan)).not.toMatch(/Alice|Main St|ID-|license/);
  });
});

describe("the ID scan", () => {
  it("an ID that isn't accepted, or a provider that doesn't answer, saves no identity", async () => {
    await expect(identity(IDS.b1m1, "Alice One", `${USERS.b1}/id-scan-fail.jpg`)).rejects.toThrow("couldn't accept that ID photo");
    setIdentityProviderForTesting("id_scan", { provider: "acme", scan: async () => { throw new Error("down"); } });
    await expect(identity(IDS.b1m1, "Alice One")).rejects.toThrow("try again in a few minutes");
    expect(member(IDS.b1m1).id_document_url).toBeNull();
    expect(db().table("member_id_scans").map((s) => [s.provider, s.status])).toEqual([["simulated", "failed"], ["acme", "error"]]);
  });
});

describe("a provider that doesn't answer", () => {
  it("is never clear: the account waits, and the hourly retry finishes it", async () => {
    let up = false;
    setIdentityProviderForTesting("screening", { provider: "acme", screen: async () => { if (!up) throw new Error("timeout"); return { status: "clear", listName: null, matchedName: null, reference: "ref-9" }; } });
    await identity(IDS.b1m1, "Alice One");
    await selfie(IDS.b1m1);
    const r = await declare(IDS.b1m1);
    expect(r).toMatchObject({ result: null, reasonCodes: ["confirming_details"] });
    expect(new Set(screenings().map((s) => s.status))).toEqual(new Set(["pending"]));
    expect(await retryPendingScreenings(db() as never)).toEqual({ retried: 0, stillWaiting: 1, failed: 0 });
    expect(member(IDS.b1m1).vetting_status).not.toBe("cleared");
    expect(db().table("eligibility_results")).toEqual([]);

    up = true;
    expect(await retryPendingScreenings(db() as never)).toEqual({ retried: 1, stillWaiting: 0, failed: 0 });
    expect(screenings().at(-1)).toMatchObject({ status: "clear", provider: "acme", provider_reference: "ref-9" });
    expect(member(IDS.b1m1).vetting_status).toBe("cleared");
    const count = screenings().length;
    expect(await retryPendingScreenings(db() as never)).toEqual({ retried: 0, stillWaiting: 0, failed: 0 });
    expect(screenings()).toHaveLength(count);
  });

  it("an answer that isn't one of the two known ones counts as no answer", async () => {
    setIdentityProviderForTesting("screening", { provider: "acme", screen: async () => ({ status: "ok", listName: null, matchedName: null }) as never });
    expect((await screenPerson(subject)).status).toBe("error");
  });
});

describe("a possible match", () => {
  it("holds the account, tells the admin why, and tells the person and their agent nothing", async () => {
    await identity(IDS.b1m1, "Sanctions Test Person");
    const shown: unknown[] = [await selfie(IDS.b1m1)];
    shown.push(await declare(IDS.b1m1));
    shown.push(await openVerificationRequestFn({ data: { actingMemberId: IDS.b1m1 } }));
    shown.push(await getDeclarationState({ data: { actingMemberId: IDS.b1m1 } }));
    shown.push(await getLivenessState({ data: { actingMemberId: IDS.b1m1 } }));
    shown.push(await getMyAccountMembers());
    shown.push(db().table("notifications").filter((x) => x.recipient_id === USERS.b1 || x.user_id === USERS.b1));
    harness.userId = USERS.ra;
    shown.push(await listMyTetheredBuyers());
    // Their own name carries the QA words, so it is taken out before looking.
    const text = JSON.stringify(shown).replaceAll("Sanctions Test Person", "");
    expect(text).not.toMatch(/sanction|watchlist|match|OFAC|SDN/i);
    expect(member(IDS.b1m1).vetting_status).toBe("verification_pending");
    expect(db().table("eligibility_results")).toEqual([]);

    harness.userId = USERS.admin;
    const [m] = await listPossibleSanctionsMatches();
    expect(m).toMatchObject({ memberId: IDS.b1m1, listName: "OFAC SDN (simulated)" });
    expect((await resolveSanctionsIdentity({ data: { memberId: IDS.b1m1, screeningId: m!.screeningId, samePerson: false } })).result).toBe("eligible");
  });

  it("the buyer's pages don't read screenings or results, and say nothing about them", () => {
    for (const f of readdirSync("src/routes").filter((x) => x.startsWith("buyer."))) expect(readFileSync(`src/routes/${f}`, "utf8"), f).not.toMatch(/member_sanctions_screenings|from\("eligibility_results|possible_match/);
    expect(readFileSync("src/routes/buyer.verification.tsx", "utf8")).not.toMatch(/sanction|watchlist|\bmatch\b/i);
  });
});

describe("the switch", () => {
  it("each check has its own setting, and changing one leaves the other two alone", async () => {
    expect(identityProviders({})).toEqual({ id_scan: "simulated", selfie: "simulated", screening: "simulated" });
    vi.stubEnv("IDENTITY_SCREENING_PROVIDER", "plaid");
    expect(identityProviders()).toEqual({ id_scan: "simulated", selfie: "simulated", screening: "plaid" });
    expect((await scanIdDocument({ storagePath: "u/id.jpg" })).status).toBe("passed");
    expect((await checkSelfie(photo, "u/id.jpg")).status).toBe("passed");
    expect(await screenPerson(subject)).toMatchObject({ status: "error", reason_code: "provider_not_configured", provider: "plaid" });
    vi.unstubAllEnvs();
    vi.stubEnv("IDENTITY_SELFIE_PROVIDER", "Plaid");
    expect((await checkSelfie(photo, "u/id.jpg")).status).toBe("error");
    expect((await screenPerson(subject)).status).toBe("clear");
  });

  it("Plaid says it isn't configured, and sends nothing to anyone", async () => {
    const fetch = vi.spyOn(globalThis, "fetch");
    vi.stubEnv("IDENTITY_ID_SCAN_PROVIDER", "plaid");
    expect(await scanIdDocument({ storagePath: "u/id.jpg" })).toMatchObject({ status: "error", reason_code: "provider_not_configured" });
    expect(vi.mocked(console.error).mock.calls.join(" ")).toContain("Plaid isn't configured for the ID scan yet");
    expect(fetch).not.toHaveBeenCalled();
    expect(readFileSync("src/lib/identity-provider/plaid.ts", "utf8")).not.toMatch(/fetch\(|https?:\/\//);
  });

  it("an unknown provider is an error, never a silent pass", async () => {
    for (const name of ["nobody", "constructor"]) {
      vi.stubEnv("IDENTITY_SCREENING_PROVIDER", name);
      expect(await screenPerson(subject)).toMatchObject({ status: "error", provider: name });
    }
  });

  it("nothing outside the module reaches a provider directly, and no setting is a browser one", () => {
    const walk = (d: string): string[] => readdirSync(d).flatMap((f) => (statSync(join(d, f)).isDirectory() ? walk(join(d, f)) : [join(d, f).replaceAll("\\", "/")]));
    const offenders = walk("src").filter((f) => /\.tsx?$/.test(f) && !f.startsWith("src/lib/identity-provider/")).filter((f) => /from "[^"]*identity-provider\/(simulated|plaid)|import\("[^"]*identity-provider\/(simulated|plaid)|VITE_IDENTITY/.test(readFileSync(f, "utf8")));
    expect(offenders).toEqual([]);
  });
});
