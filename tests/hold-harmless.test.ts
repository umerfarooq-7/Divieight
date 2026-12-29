/** The Hold Harmless: each person's own signature, on the text shown, and every signed version still opens. */
import { beforeEach, describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { harness } from "./setup";
import { seedPod, IDS, USERS } from "./fixtures";
import { holdHarmlessRecital, partThreeCoOwnerNotice } from "@/constants/eligibilityCopy";
import { CURRENT_HOLD_HARMLESS, HOLD_HARMLESS_VERSIONS } from "@/lib/hold-harmless";
import { getSignatureState, signMemberDocumentFn } from "@/lib/member-steps.functions";
import { getMyExecutedCopy, listMyExecutedDocuments } from "@/lib/document-access.functions";

const db = () => harness.db;
const rows = () => db().table("signed_documents").filter((d) => d.document_type === "HOLD_HARMLESS");
const sign = (id: string, typedName: string, over: Record<string, string> = {}) =>
  signMemberDocumentFn({ data: { actingMemberId: id, documentType: "HOLD_HARMLESS", documentVersion: CURRENT_HOLD_HARMLESS.version, documentHash: CURRENT_HOLD_HARMLESS.hash, typedName, ...over } });

beforeEach(() => {
  seedPod(db());
  for (const m of db().table("account_members")) m.status = "active";
  harness.userId = USERS.b1;
});

it("the signed versions never change: a new text is a new version", () => {
  // If this fails, a text people have signed was edited. Add a new version instead (see hold-harmless.ts).
  expect(HOLD_HARMLESS_VERSIONS.map((v) => [v.version, v.hash])).toEqual([
    ["hh-v1", "8897258a63645052"],
    ["hh-v2", "f486bfe76a74d255"],
  ]);
  expect(CURRENT_HOLD_HARMLESS.text).toBe(`${holdHarmlessRecital}\n\n${partThreeCoOwnerNotice}`);
});

describe("signing", () => {
  it("two people make two signatures, each with their version, hash, name, address and device", async () => {
    expect((await sign(IDS.b1m1, "Alice One")).waitingOn).toEqual(["Bob One"]);
    expect((await sign(IDS.b1m2, "Bob One")).waitingOn).toEqual([]);
    expect(rows().map((r) => [r.account_member_id, r.acted_by_member_id, r.signed_name])).toEqual([[IDS.b1m1, IDS.b1m1, "Alice One"], [IDS.b1m2, IDS.b1m2, "Bob One"]]);
    for (const r of rows()) {
      expect(r).toMatchObject({ document_version: CURRENT_HOLD_HARMLESS.version, document_hash: CURRENT_HOLD_HARMLESS.hash });
      expect(r).toHaveProperty("ip_address");
      expect(r).toHaveProperty("user_agent");
    }
  });

  it("a wrong name, another member's name, or a text that isn't the one in force is refused", async () => {
    await expect(sign(IDS.b1m1, "Alicia Won")).rejects.toThrow("The signature must be");
    await expect(sign(IDS.b1m2, "Alice One")).rejects.toThrow("The signature must be");
    await expect(sign(IDS.b1m1, "Alice One", { documentHash: "something-else" })).rejects.toThrow("was updated");
    await expect(sign(IDS.b1m1, "Alice One", { documentVersion: "hh-v1", documentHash: HOLD_HARMLESS_VERSIONS[0]!.hash })).rejects.toThrow("was updated");
    expect(rows()).toEqual([]);
  });
});

describe("the signed copy in the person's documents", () => {
  const copyOf = async () => {
    const doc = (await listMyExecutedDocuments({ data: { role: "buyer" } })).documents.find((d) => d.kind === "hold_harmless")!;
    return { doc, copy: await getMyExecutedCopy({ data: { role: "buyer", id: doc.id } }) };
  };

  it("is the text the page showed", async () => {
    await sign(IDS.b1m1, "Alice One");
    const { doc, copy } = await copyOf();
    expect(doc).toMatchObject({ version: CURRENT_HOLD_HARMLESS.version, hash: CURRENT_HOLD_HARMLESS.hash, copyAvailable: true });
    expect(copy.text).toBe(CURRENT_HOLD_HARMLESS.text);
    expect(await getSignatureState({ data: { actingMemberId: IDS.b1m1, documentType: "HOLD_HARMLESS" } })).toMatchObject({ signed: true, signedVersion: CURRENT_HOLD_HARMLESS.version });
  });

  it("an earlier signature is still valid and opens the text it was made on", async () => {
    const v1 = HOLD_HARMLESS_VERSIONS[0]!;
    // From before members were named on signatures: it is the account holder's.
    db().seed("signed_documents", [{ id: "old", buyer_account_id: IDS.b1, account_member_id: null, document_type: "HOLD_HARMLESS", document_version: "hh-v1", document_hash: v1.hash, signed_name: "Alice One", created_at: "2026-08-01T00:00:00Z" }]);
    const { copy } = await copyOf();
    expect(copy.text).toBe("I acknowledge that while the platform vets all members, I remain responsible for my final property decisions.");
    expect(await getSignatureState({ data: { actingMemberId: IDS.b1m1, documentType: "HOLD_HARMLESS" } })).toMatchObject({ signed: true, signedVersion: "hh-v1" });
    await sign(IDS.b1m1, "Alice One"); // nothing to sign again
    expect(rows()).toHaveLength(1);
  });
});

it("the page shows the whole text and leaves the name for the person to type", () => {
  const page = readFileSync("src/routes/buyer.onboarding.hold-harmless.tsx", "utf8");
  expect(page).toContain("{shown.text}");
  expect(page).not.toMatch(/<details|Accordion|Collapsible|line-clamp|max-h-/);
  expect(page).toContain('const [signedName, setSignedName] = useState("");');
  expect(page).toContain("I have read and agree to the Hold Harmless.");
});
