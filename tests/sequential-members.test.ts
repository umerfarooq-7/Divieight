import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { JOURNEY_KEYS, journeyDone, journeyMember, lastStepsOpen, nextJourneyPath, nextOnboardingStep, type ChecklistItem } from "@/lib/account-members";
import { BUYER_ENROLLMENT_CENTS, enrollmentFeeCents } from "@/lib/buyer-fee";

const checklist = (doneKeys: readonly string[]): ChecklistItem[] =>
  [...JOURNEY_KEYS, "standard", "w9", "independent_advice"].map((key) => ({ key, label: key, done: doneKeys.includes(key) }));
const member = (role: "primary" | "member", doneKeys: readonly string[]) => ({ id: role, role, checklist: checklist(doneKeys) });
const ALL = [...JOURNEY_KEYS];

const BEFORE_BANK = ALL.filter((k) => k !== "bank_check" && k !== "hold_harmless");

describe("two members go one at a time", () => {
  it("both finish the steps before the bank check, then the bank check once, then each signs the Hold Harmless", () => {
    const at = (a: readonly string[], b: readonly string[]) => [member("primary", a), member("member", b)];
    // The holder can't sign yet: that must not keep the second member from their turn.
    expect(journeyMember(at(BEFORE_BANK, []))?.role).toBe("member");
    const both = at(BEFORE_BANK, BEFORE_BANK);
    expect(lastStepsOpen(both)).toBe(true);
    expect(journeyMember(both)?.role).toBe("primary");
    expect(nextJourneyPath(both[0]!)).toBe("/buyer/onboarding/liquidity");
    const checked = [...BEFORE_BANK, "bank_check"];
    expect(nextJourneyPath(at(checked, checked)[0]!)).toBe("/buyer/onboarding/hold-harmless");
    expect(journeyMember(at(ALL, checked))?.role).toBe("member");
  });

  it("the account holder is first; the second member only starts once the holder has finished every step", () => {
    expect(journeyMember([member("member", []), member("primary", [])])?.role).toBe("primary");
    expect(journeyMember([member("primary", ["identity", "liveness"]), member("member", [])])?.role).toBe("primary");
    expect(journeyMember([member("primary", ALL), member("member", [])])?.role).toBe("member");
  });

  it("nobody has a turn on a one-member account, or once both are done", () => {
    expect(journeyMember([member("primary", [])])).toBeNull();
    expect(journeyMember([member("primary", ALL), member("member", ALL)])).toBeNull();
  });

  it("a member counts as done only when every onboarding step is done", () => {
    expect(journeyDone(member("primary", ALL))).toBe(true);
    for (const key of JOURNEY_KEYS) expect(journeyDone(member("primary", ALL.filter((k) => k !== key)))).toBe(false);
  });

  it("sends a member to their first open step", () => {
    expect(nextJourneyPath(member("member", []))).toBe("/buyer/onboarding/identity");
    expect(nextJourneyPath(member("member", ["identity"]))).toBe("/buyer/onboarding/liveness");
    expect(nextJourneyPath(member("member", ["identity", "liveness"]))).toBe("/buyer/onboarding/eligibility");
    expect(nextJourneyPath(member("member", ["identity", "liveness", "standard"]))).toBe("/buyer/onboarding/payment");
    expect(nextJourneyPath(member("member", ["identity", "liveness", "standard", "pra"]))).toBe("/buyer/onboarding/vetting");
    expect(nextJourneyPath(member("member", ["identity", "liveness", "standard", "pra", "declaration"]))).toBe("/buyer/onboarding/w9");
    expect(nextJourneyPath(member("member", ["identity", "liveness", "standard", "pra", "declaration", "w9"]))).toBe("/buyer/onboarding/entity-formation");
    expect(nextJourneyPath(member("member", ["identity", "liveness", "standard", "pra", "declaration", "w9", "block2"]))).toBe("/buyer/onboarding/liquidity");
    expect(nextJourneyPath(member("member", ALL))).toBeNull();
  });
});

describe("one enrollment fee per account", () => {
  it("is $2,570, however many people are on the account", () => {
    expect(BUYER_ENROLLMENT_CENTS).toBe(257000);
    expect(enrollmentFeeCents()).toBe(257000);
  });

  it("the server charges for one, and records the amount", () => {
    const src = readFileSync("src/utils/payments.functions.ts", "utf8");
    expect(src).toContain("quantity: 1 }");
    expect(src).not.toContain("memberCount");
    expect(src).toContain("amount_cents: feeCents");
  });

  it("the payment screen shows the one fee", () => {
    const src = readFileSync("src/routes/buyer.onboarding.payment.tsx", "utf8");
    expect(src).toContain("enrollmentFeeCents()");
    expect(src).toContain("Pay {formatUsd(feeCents)} now");
    expect(src).not.toContain("per member");
  });
});

describe("the onboarding screens follow the order", () => {
  it("every onboarding screen uses the one-person-at-a-time gate", () => {
    expect(readFileSync("src/components/EligibilityStandardPage.tsx", "utf8")).toContain("journey={next !== ");
    for (const f of ["identity", "liveness", "pra-review", "payment", "vetting", "liquidity", "hold-harmless"]) {
      expect(readFileSync(`src/routes/buyer.onboarding.${f}.tsx`, "utf8"), f).toMatch(/<ActingMemberGate[^>]* journey>/);
    }
  });

  it("the account holder goes on to the account steps after liveness; the second member goes to the Eligibility Standard", () => {
    const src = readFileSync("src/routes/buyer.onboarding.liveness.tsx", "utf8");
    expect(src).toContain('isPrimary ? "/buyer/onboarding/lifestyle" : "/buyer/onboarding/eligibility"');
  });

  it("the last screen hands over to the other member", () => {
    expect(readFileSync("src/routes/buyer.onboarding.liquidity.tsx", "utf8")).toContain("<JourneyHandoverCard");
    expect(readFileSync("src/components/AccountMembersCard.tsx", "utf8")).toContain("<JourneyHandoverCard");
  });
});

describe("what the dashboard says is still to do", () => {
  const ALL_KEYS = ["identity", "liveness", "standard", "independent_advice", "pra", "declaration", "w9", "block1", "block2", "bank_check", "hold_harmless"];
  const done = (...keys: string[]) => ({ checklist: ALL_KEYS.map((key) => ({ key, label: key, done: keys.includes(key) })) });

  it("is the W-9 for a buyer who has done everything else, and its button goes to the W-9 page", () => {
    const step = nextOnboardingStep(done(...ALL_KEYS.filter((k) => k !== "w9")));
    expect(step).toMatchObject({ key: "w9", label: "W-9", path: "/buyer/onboarding/w9" });
  });

  it("names the first open step, in the order the onboarding goes", () => {
    expect(nextOnboardingStep(done())).toMatchObject({ key: "identity", path: "/buyer/onboarding/identity" });
    expect(nextOnboardingStep(done("identity"))).toMatchObject({ key: "liveness", path: "/buyer/onboarding/liveness" });
    expect(nextOnboardingStep(done("identity", "liveness"))).toMatchObject({ key: "standard", path: "/buyer/onboarding/eligibility" });
    expect(nextOnboardingStep(done("identity", "liveness", "standard", "independent_advice"))).toMatchObject({ key: "pra", path: "/buyer/onboarding/payment" });
    expect(nextOnboardingStep(done("identity", "liveness", "standard", "independent_advice", "pra"))).toMatchObject({ key: "declaration", path: "/buyer/onboarding/vetting" });
    expect(nextOnboardingStep(done("identity", "liveness", "standard", "independent_advice", "pra", "declaration", "w9"))).toMatchObject({ key: "block2", path: "/buyer/onboarding/entity-formation" });
    expect(nextOnboardingStep(done("identity", "liveness", "standard", "independent_advice", "pra", "declaration", "w9", "block2"))).toMatchObject({ key: "block1", path: "/buyer/onboarding/liquidity" });
    expect(nextOnboardingStep(done(...ALL_KEYS.filter((k) => k !== "bank_check" && k !== "hold_harmless")))).toMatchObject({ key: "bank_check", path: "/buyer/onboarding/liquidity" });
    expect(nextOnboardingStep(done(...ALL_KEYS.filter((k) => k !== "hold_harmless")))).toMatchObject({ key: "hold_harmless", path: "/buyer/onboarding/hold-harmless" });
  });

  it("is nothing once every step is done", () => {
    expect(nextOnboardingStep(done(...ALL_KEYS))).toBeNull();
  });
});

describe("the onboarding screens", () => {
  it("W-9 is a numbered step between Vetting and Entity Formation, and vetting leads to it", () => {
    expect(readFileSync("src/components/BuyerOnboardingStepper.tsx", "utf8")).toContain('["Identity", "Lifestyle", "Payment", "Vetting", "W-9", "Entity", "Liquidity", "Hold Harmless"]');
    expect(readFileSync("src/routes/buyer.onboarding.vetting.tsx", "utf8")).toContain('navigate({ to: "/buyer/onboarding/w9" })');
    const w9 = readFileSync("src/routes/buyer.onboarding.w9.tsx", "utf8");
    expect(w9).toContain("<BuyerOnboardingStepper current={5} />");
    // After saving it goes to whatever is still open for this person, or the dashboard: it may have been done from the dashboard, out of order.
    expect(w9).toContain('navigate({ to: next?.path ?? "/buyer/dashboard" })');
    expect(w9).not.toContain('navigate({ to: "/buyer/onboarding/liquidity" })');
  });

  it("nobody on their own account sees Switch person", () => {
    for (const f of ["src/routes/buyer.onboarding.pra-review.tsx", "src/routes/buyer.onboarding.w9.tsx", "src/routes/buyer.kyo.tsx"]) {
      expect(readFileSync(f, "utf8"), f).toMatch(/\{multi \? \(/);
    }
  });

  it("the dashboard says the onboarding is incomplete at the top, with a button to the page", () => {
    const src = readFileSync("src/routes/buyer.dashboard.tsx", "utf8");
    expect(src).toContain("Your onboarding is incomplete");
    expect(src).toContain("to={todo.step.path}");
  });
});
