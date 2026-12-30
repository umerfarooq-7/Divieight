/** What a seller who keeps shares acknowledges before the listing is published (Terms of Use section 7, Listing Agreement 13.1 and 13.3). A changed text gets a new version. */
export const OWNER_TERMS_VERSION = "2026-12-16";

export const OWNER_TERMS = [
  {
    topic: "operating_agreement",
    title: "Operating Agreement",
    text: "I will be a member of the company that owns the home. I have read about the Operating Agreement, I understand that it sets the rights and duties of every owner, including votes, costs and capital calls, and I will sign it before closing like every other owner.",
  },
  {
    topic: "holding_period",
    title: "Twelve-month holding period",
    text: "I will hold every share I keep for at least twelve months from the closing. During that time I can't sell or transfer it, except as the Operating Agreement allows.",
  },
  {
    topic: "resale_terms",
    title: "Selling a share later",
    text: "When I sell a share later, I sell it through the platform, and the other owners have the right of first refusal. No owner may hold more than two shares of a home, however they were obtained.",
  },
  {
    topic: "use_schedule",
    title: "Use Schedule and how the home is run",
    text: "My weeks come from the Use Schedule, which follows the same rules for every owner. I have no special right to the home because I owned it before. Decisions about the home are made by divieight as Manager and by the owners' votes.",
  },
] as const;

export type OwnerTermsTopic = (typeof OWNER_TERMS)[number]["topic"];

export const VETTING_STEPS = [
  { key: "identity", label: "Your ID" },
  { key: "selfie", label: "Selfie" },
  { key: "eligibility", label: "Eligibility declaration" },
  { key: "w9", label: "W-9" },
  { key: "bank_check", label: "Bank check" },
  { key: "hold_harmless", label: "Hold Harmless" },
  { key: "owner_terms", label: "Owner terms" },
] as const;
export type VettingStepKey = (typeof VETTING_STEPS)[number]["key"];

/** The same words whatever the reason: the reason is on divieight's screens only. */
export const VETTING_REVIEW_MESSAGE = "Your vetting is not complete yet. divieight is looking at it and will contact you if anything more is needed.";
export const VETTING_OPEN_MESSAGE = "Finish your vetting before your listing can be published. Open it from your dashboard.";
