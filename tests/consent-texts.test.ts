/** The December 16, 2026 texts, compared word for word with the client's documents (docs/legal), and what they change for people who accepted earlier ones. */
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { beforeEach, describe, expect, it } from "vitest";
import { harness } from "./setup";
import { IDS, seedPod, USERS } from "./fixtures";
import { BLOCK1_VERSIONS, BLOCK2_VERSIONS, BLOCK3, BLOCK5, BLOCK5_VERSIONS, block1ConsentText, block2AuthorizationText, PLAID_POLICY } from "@/constants/authorizationsCopy";
import { block4DeclarationLine, block4Questions } from "@/constants/eligibilityCopy";
import { loadMemberSteps } from "@/lib/account-rollup";
import { setPerksChoiceFn } from "@/lib/member-steps.functions";
import { parseBlocks, tableOfContents } from "@/lib/document-reader";
import { buildPra } from "@/lib/pra";
import { renderTextPdf } from "@/lib/simple-pdf";
import { BASELINE, publishProblem, today } from "@/lib/tc";
import { TERMS_DRAFT } from "@/lib/terms-2026-12-16";

const words = (s: string) => s.replace(/\s+/g, " ").trim();
const sha = (s: string) => createHash("sha256").update(s).digest("hex");
const praCopy = words(readFileSync("docs/legal/pra-v16.txt", "utf8"));
const termsCopy = words(readFileSync("docs/legal/terms-2026-12-16.txt", "utf8"));

describe("the texts are the client's, word for word", () => {
  it("the PRA, Version 16: only the names and the date are filled in", () => {
    expect(words(buildPra({ name: null, day: null }))).toBe(praCopy);
    const signed = buildPra({ name: "Alice One", day: "2026-12-30" });
    expect(words(signed.replace("December 30, 2026\nPreferred Member: Alice One\nPrinted Name: Alice One", "____________________________\nPreferred Member: ____________________________\nPrinted Name: ____________________________"))).toBe(praCopy);
    expect(buildPra({ name: "Bob One", signer: "Alice One", day: "2026-12-30" })).toContain("Preferred Member: Bob One, by Alice One under documented authority\nPrinted Name: Bob One");
    // While it is only being read, nothing looks signed.
    expect(buildPra({ name: "Alice One", day: null })).toContain("Acceptance Date: ____________________________\nPreferred Member: ____________________________\nPrinted Name: Alice One");
  });

  it("the Terms, with the Onboarding Consent Package", () => {
    expect(words(TERMS_DRAFT.body)).toBe(termsCopy);
  });

  it("Blocks 1, 2, 3 and 5 are the ones in the package, and Block 4 already was", () => {
    for (const text of [block1ConsentText, block2AuthorizationText, BLOCK3.text, BLOCK5.text]) expect(termsCopy).toContain(`“${text}”`);
    const plain = (s: string) => s.replace(/[‘’]/g, "'");
    [...block4Questions].forEach((q, i) => expect(plain(termsCopy)).toContain(plain(`${i + 1}. ${q}`)));
    expect(termsCopy).toContain(block4DeclarationLine);
  });

  it("no text that anyone accepted or signs ever changes: a new one is a new version", () => {
    expect([...BLOCK1_VERSIONS, ...BLOCK2_VERSIONS, ...BLOCK5_VERSIONS].map((v) => `${v.version} ${sha(v.text).slice(0, 16)}`)).toMatchInlineSnapshot(`
      [
        "block1-v1 2d18b5299119ec93",
        "block1-v2 265246c4c6ccefc6",
        "block2-v1 7e773231a35a412f",
        "block2-v2 c538dd8e818ad738",
        "v1 7970fdbc86340091",
        "v2 f03005570b9889a5",
      ]
    `);
    expect(sha(buildPra({ name: "Alice One", day: "2026-12-30" })).slice(0, 16)).toMatchInlineSnapshot(`"adac60aa1d673a2c"`);
  });

  it("nothing shown says power of attorney is given, or that the fee is refundable", () => {
    for (const text of [block1ConsentText, block2AuthorizationText, BLOCK3.text, BLOCK5.text]) expect(text).not.toMatch(/power of attorney|irrevocabl|fiduciary|refundable/i);
    expect(block2AuthorizationText).toContain("does not act in my name or as my attorney-in-fact");
  });
});

describe("reading and publishing them", () => {
  it("both open with their sections, and the Plaid policy is a link", () => {
    const sections = (t: string) => tableOfContents(parseBlocks(t)).filter((x) => /^section-\d+$/.test(x.id)).length;
    expect(sections(buildPra({ name: null, day: null }))).toBe(16);
    expect(sections(TERMS_DRAFT.body)).toBe(22);
    expect(block1ConsentText.split(PLAID_POLICY.label)).toHaveLength(2);
    expect(PLAID_POLICY.url).toMatch(/^https:\/\/plaid\.com\//);
  });

  it("a downloaded copy keeps its quotation marks and apostrophes", () => {
    const pdf = new TextDecoder("latin1").decode(renderTextPdf(buildPra({ name: "Alice One", day: null }), "PRA"));
    expect(pdf).toContain("the \\223Agreement\\224 or \\223PRA\\224");
    expect(pdf).toContain("Member\\222s");
    expect(pdf.match(/\?/g)).toBeNull();
  });

  it("the Terms can be published from the admin page as they are", () => {
    expect(publishProblem({ version: TERMS_DRAFT.version, effectiveDate: today(), body: TERMS_DRAFT.body, isMaterial: true, summary: TERMS_DRAFT.summary }, [BASELINE])).toBeNull();
    expect(BASELINE.version).toBe("1.0");
  });
});

describe("people already on the platform", () => {
  beforeEach(() => {
    seedPod(harness.db);
    for (const m of harness.db.table("account_members")) Object.assign(m, { status: "active" });
    harness.userId = USERS.b1;
  });

  it("consents given on the earlier texts still count towards the Golden Ticket", async () => {
    harness.db.seed("member_plaid_consents", [{ account_member_id: IDS.b1m1, buyer_account_id: IDS.b1, text_version: "block1-v1" }, { account_member_id: IDS.b1m2, buyer_account_id: IDS.b1, text_version: "block1-made-up" }]);
    harness.db.seed("member_block2_authorizations", [{ account_member_id: IDS.b1m1, buyer_account_id: IDS.b1, text_version: "block2-v1" }]);
    const steps = await loadMemberSteps(harness.db as never, IDS.b1);
    expect(steps.find((s) => s.memberId === IDS.b1m1)).toMatchObject({ block1: true, block2: true });
    expect(steps.find((s) => s.memberId === IDS.b1m2)).toMatchObject({ block1: false, block2: false });
  });

  it("Member Perks: one choice for the account, made and taken back at any time by its holder, each time on the record", async () => {
    const account = () => harness.db.table("buyer_accounts").find((a) => a.id === IDS.b1)!;
    await setPerksChoiceFn({ data: { consent: false } });
    expect(account()).toMatchObject({ lifestyle_perks_consent: false, lifestyle_perks_consent_at: null });
    await setPerksChoiceFn({ data: { consent: true } });
    expect(account().lifestyle_perks_consent).toBe(true);
    await setPerksChoiceFn({ data: { consent: false } });
    expect(account()).toMatchObject({ lifestyle_perks_consent: false, lifestyle_perks_consent_at: null });
    const log = harness.db.table("audit_log").filter((a) => String(a.action_type).startsWith("buyer.perks_"));
    expect(log.map((a) => a.action_type)).toEqual(["buyer.perks_consent_declined", "buyer.perks_consent_given", "buyer.perks_consent_withdrawn"]);
    expect(log[1]!.metadata).toMatchObject({ text_version: "block3-v2", text_hash: `sha256_${sha(BLOCK3.text)}` });
    harness.userId = "nobody";
    await expect(setPerksChoiceFn({ data: { consent: true } })).rejects.toThrow(/account holder/);
  });

  it("each person accepts Blocks 1, 2 and 5 for themselves, and the browser writes no signed document", () => {
    const block5 = readFileSync("src/components/Block5AdviceNotice.tsx", "utf8");
    expect(block5).not.toMatch(/supabase|documented authority|ipify/);
    expect(readFileSync("consent-package.sql", "utf8")).toContain('DROP POLICY IF EXISTS "Buyers can create their own signed documents"');
  });
});
