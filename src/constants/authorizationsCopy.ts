/**
 * The Onboarding Consent Package: Blocks 1, 2, 3 and 5. (Block 4 is in eligibilityCopy.ts.) Exact client text: do not change a word.
 *
 * Every text anyone accepted stays here, oldest first. A new text is added at the end as a new version: it is for new acceptances only, and an earlier
 * acceptance keeps counting.
 */
export interface ConsentVersion {
  version: string;
  text: string;
}

/** Block 1: linking a bank account through Plaid. */
export const BLOCK1_VERSIONS: ConsentVersion[] = [
  {
    version: "block1-v1",
    text: "I authorize divieight to securely link my financial accounts via Plaid to verify my liquidity. divieight uses secure, tokenized access and does not store my bank login credentials.",
  },
  {
    version: "block1-v2",
    text: "I authorize divieight to securely link my financial accounts via Plaid. I understand that divieight will use this access to verify that my Buyer Account holds the liquidity required for the transaction: once during vetting; again when I indicate interest in a property or join a forming group, if my last verification is more than thirty (30) days old; again when I am asked to authorize an offer; and once more when the Closing Funds Notice is issued, against the amount I then still owe. I understand that this verification produces a yes-or-no result, that the underlying account values are not disclosed to any other platform participant, and that no rating, ranking, or score derived from my finances is displayed to anyone. I acknowledge that divieight uses secure, tokenized access and does not store my bank login credentials. I have read and agree to the [Plaid End User Privacy Policy].",
  },
];

/** Block 2: forming the property's company, and divieight as its manager. */
export const BLOCK2_VERSIONS: ConsentVersion[] = [
  {
    version: "block2-v1",
    text: "I appoint divieight as my Limited Power of Attorney (LPOA) for entity formation. I authorize divieight to act as the 'Authorized Person' and 'Organizer' to file a Certificate of Formation in the State of Delaware and to apply for an Employer Identification Number (EIN) with the IRS on my behalf. This authorization is limited strictly to these administrative tasks for the purpose of establishing a co-ownership entity. Further, I appoint divieight as manager of the real estate ownership entity and authorize divieight to take the lead and fully coordinate all administrative actions in coordinating the acquisition of real estate.",
  },
  {
    version: "block2-v2",
    text: "I authorize divieight, LLC to act as ‘Authorized Person’ and ‘Organizer’ to file a Certificate of Formation in the State of Delaware for the limited liability company that will hold title to the property, and to apply to the IRS for that company’s Employer Identification Number. divieight acts in the name of that company and does not act in my name or as my attorney-in-fact. Further, I appoint divieight as manager of that company and authorize divieight to take the lead and fully coordinate all administrative actions in coordinating the acquisition of real estate.",
  },
];

/** Block 3: Member Perks. One choice for the account, never needed for anything. */
export const BLOCK3_VERSIONS: ConsentVersion[] = [
  {
    version: "block3-v1",
    text: "I want access to exclusive divieight Member Perks. I agree that divieight may share anonymized demographic and budgetary data with curated partners for preferred pricing. My personal information will not be shared without further explicit consent.",
  },
  {
    version: "block3-v2",
    text: "I want to access exclusive divieight Member Perks. By checking this box, I agree that, once a partner arrangement is in effect, divieight may share anonymized demographic and budgetary data — such as my location preferences and the price range I declared at onboarding for a one-eighth share — with curated Lifestyle Partners to provide me with preferred pricing and discounts. I understand that this data is combined with that of other members so that it does not identify me; that nothing derived from the verification of my financial capacity is ever shared; that my personally identifiable information will never be shared with these partners without my further explicit consent at the time I choose to redeem an offer; and that I may withdraw this consent at any time.",
  },
];

/** Block 5: independent professional advice. */
export const BLOCK5_VERSIONS: ConsentVersion[] = [
  {
    version: "v1",
    text: "divieight is a technology platform, not a law, accounting, tax, or investment advisory firm. Your real estate agent is licensed for brokerage services and is not authorized to give legal, tax, accounting, or investment advice. Co-ownership involves an LLC, an operating agreement, and tax consequences personal to you. divieight recommends you retain your own attorney and CPA. By checking this box, you acknowledge having been so advised — this does not require you to actually retain anyone, only that the recommendation was made to you.",
  },
  {
    version: "v2",
    text: "I understand that divieight is a technology platform. divieight is not a law firm, an accounting firm, a tax advisor, or an investment advisor, and divieight does not provide legal, tax, accounting, or investment advice. I understand that my real estate agent is licensed to provide real estate brokerage services and is not authorized to provide legal, tax, accounting, or investment advice. I understand that co-ownership through this platform involves a limited liability company, an operating agreement, and tax consequences personal to me and my circumstances. divieight recommends that I retain my own attorney and my own certified public accountant to review these matters before I commit. I acknowledge that I have been so advised, and that the decision whether to obtain independent professional advice is mine alone.",
  },
];
export const BLOCK5_DOCUMENT_TYPE = "block_5_independent_advice";

const last = (all: ConsentVersion[]) => all[all.length - 1]!;
export const BLOCK1_VERSION = last(BLOCK1_VERSIONS).version;
export const block1ConsentText = last(BLOCK1_VERSIONS).text;
export const BLOCK2_VERSION = last(BLOCK2_VERSIONS).version;
export const block2AuthorizationText = last(BLOCK2_VERSIONS).text;
export const BLOCK3 = last(BLOCK3_VERSIONS);
export const BLOCK5 = last(BLOCK5_VERSIONS);

/** An acceptance of any version that was ever shown counts. */
export const acceptedVersion = (all: ConsentVersion[], version: string | null | undefined) =>
  all.some((v) => v.version === version);

/** The part of Block 1 that is a link on the screen. */
export const PLAID_POLICY = {
  label: "[Plaid End User Privacy Policy]",
  url: "https://plaid.com/legal/#end-user-privacy-policy",
};
