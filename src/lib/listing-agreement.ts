/**
 * The divieight Platform Listing Agreement, Revision 5 (16 December 2026): the only agreement a seller signs here. The text is the client's, word for word
 * (docs/legal/listing-agreement-rev5.txt is the stored copy a test compares it with). Only the signature part is filled in.
 *
 * People sign this text: a change is a new version, never an edit of this one. The earlier v2 text stays in legal-documents.ts for the signatures made on it.
 */
export const LISTING_AGREEMENT_VERSION = "Revision 5";
export const LISTING_AGREEMENT_EFFECTIVE = "16 December 2026";
export const AGENT_AGREEMENT_NOTE = "Your agreement with your Listing Agent is separate and is made outside divieight.";
export const SIGN_FIRST = "Sign the Listing Agreement first";

export interface SignaturePart {
  /** The seller who signs, and the co-owners they act for. */
  sellerName: string;
  coOwners: string[];
  /** "2026-12-30" */
  day: string;
  propertyLine: string;
  exitType: string | null;
  retainedShares: number | null;
}

export interface ElectionChange {
  id: string;
  from: string;
  to: string;
  status: "pending" | "confirmed" | "declined" | "withdrawn";
  requestedAt: string;
  decidedAt: string | null;
  agentName: string | null;
  reason: string | null;
}

export interface SignedAgreement {
  id: string;
  version: string;
  signedName: string;
  signedAt: string;
  hash: string | null;
  /** The exact text signed, or null when none can be proven identical. */
  text: string | null;
}

/** The disclosures of Section 5, kept in the property's own fields. */
export interface Disclosures {
  coOwners: string[];
  types: string[];
  details: string;
}
export const ENCUMBRANCE_LABELS: Record<string, string> = { liens: "Liens", easements: "Easements", covenants: "Covenants (CC&Rs)", other: "Other" };

const shares = (n: number | null) => `${n ?? 0} ${n === 1 ? "Share" : "Shares"}`;
export const electionText = (exitType: string | null | undefined, retained: number | null | undefined) =>
  exitType === "hybrid_exit" ? `Hybrid Exit, keeping ${shares(retained ?? 0)}` : "Full Exit";

export const propertyLine = (p: { address: string | null; city: string | null; state: string | null; zip: string | null }) => `${p.address ?? ""}, ${p.city ?? ""}, ${p.state ?? ""} ${p.zip ?? ""}`;

export function longDate(day: string): string {
  const [y, m, d] = day.split("-").map(Number);
  return `${d} ${["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"][m! - 1]} ${y}`;
}

/** The person's own calendar day, accepted only when it is today somewhere on earth. */
export function validDay(day: unknown, now = new Date()): string {
  const t = typeof day === "string" && /^\d{4}-\d{2}-\d{2}$/.test(day) ? Date.parse(`${day}T12:00:00Z`) : NaN;
  return Number.isNaN(t) || Math.abs(t - now.getTime()) > 27 * 3600_000 ? now.toISOString().slice(0, 10) : (day as string);
}

/** What is wrong with the disclosures, or null. */
export function disclosuresProblem(d: Disclosures): string | null {
  if (d.types.some((t) => !(t in ENCUMBRANCE_LABELS))) return "Choose from the list of liens, easements and covenants.";
  if (d.types.length > 0 && !d.details.trim()) return "Describe the liens, easements, covenants or other matters you ticked.";
  return null;
}

const BODY = `divieight Platform Listing Agreement
Revision 5, 16 December 2026.

This Platform Listing Agreement (the "Agreement") is between divieight, LLC ("divieight," "we," "us") and the person or persons who sign it as seller (the "Seller," "you"). It governs the listing of your property on the divieight platform (the "Platform"). You sign it on the Listing Commitment screen of seller onboarding, before your property is shown to buyers.

1. What this Agreement is, and what it is not

1.1 This Agreement sets out how your property is listed and offered on the Platform: the terms of sale you set, divieight's role as marketplace administrator, the timeline, and, for a Hybrid Exit, the rules for the shares you keep.

1.2 This Agreement does not sell your property. A sale happens only under a written real estate purchase agreement (the "Purchase Agreement") between you and the limited liability company formed to acquire the property for its members (the "LLC"), negotiated through licensed real estate agents.

1.3 This Agreement is not your agreement with your own agent. You engage your Listing Agent under a separate listing agreement with that agent's brokerage. That agreement sets your agent's commission. divieight is not a party to it, does not see its terms unless you choose to share them, and earns, shares in and distributes no part of the seller-side commission.

1.4 The Platform Terms and Conditions (the "Terms") also apply to you. Where this Agreement and the Terms differ on a matter of listing, this Agreement controls.

2. Words used in this Agreement

• Property: the real property you list, identified on the Listing Commitment screen.
• Share: a one-eighth interest in the Property, held as a membership interest in the LLC.
• Full Exit: you sell all eight Shares and keep none.
• Hybrid Exit: you sell some Shares and keep one or two, becoming a co-owner.
• Retention Election: the number of Shares you keep in a Hybrid Exit.
• Buyer Group: the vetted buyers who commit to Shares in the Property.
• Terms Freeze: the moment the first Share in the Property is reserved by a buyer.
• Hard-Lock: the moment the Buyer Group is full, meaning the Shares committed by buyers, together with any Shares you keep, total eight.
• Operating Agreement: the Co-Ownership Operating Agreement of the LLC.

3. divieight's role

3.1 divieight is the marketplace administrator. It presents your listing to vetted buyers, records which Shares are reserved and committed, coordinates documents, and keeps an audit record.

3.2 divieight is not a real estate broker or agent, does not represent you or any buyer in the sale, and owes you no fiduciary duty. Your Listing Agent represents you.

3.3 divieight holds and pays no money in your sale. Earnest money is paid to the title or escrow company. The title or escrow company pays your sale proceeds and every commission at closing.

3.4 You pay divieight nothing to list. The only amount a seller ever pays divieight is the Platform Enrollment Fee on a second retained Share (Section 6.3).

3.5 divieight does not guarantee that a Buyer Group will form, that a sale will close, or any price or timing.

4. Your Listing Agent

4.1 You must designate a licensed real estate agent to represent you (your "Listing Agent"). You give the agent's name, sponsoring broker, and contact details, and divieight invites the agent to join the Platform if not already a member.

4.2 Once verified on the Platform, your Listing Agent can see: your exit type; your Retention Election; this Agreement as signed; your public listing; the Share reservation tracker; Buyer Group formation status, including the Buyer Group's members once Hard-Lock is reached; and closing-stage status. Your Listing Agent does not see buyers' personal or financial information beyond what is needed to identify the members of the Buyer Group at closing.

4.3 Your Listing Agent approves all listing content before it is published (Section 7).

5. Your authority and what you tell us

5.1 You confirm that you are the owner of record of the Property, or are authorized to act for the owner, and you identify every other owner. Where there are co-sellers, the one who acts for the others confirms that they have documented authority to do so.

5.2 You disclose every lien, encumbrance, easement and covenant affecting the Property that you know of, and you provide supporting documents (such as your deed or prior title insurance) as you have them. divieight's review supplements, but does not replace, the title company's.

5.3 You make every property disclosure that the law of the Property's state requires, through your Listing Agent.

5.4 You confirm that everything you provide is true and complete, and you will tell us promptly if anything changes.

5.5 You provide your identity documents, the tax information needed for the closing and for reporting the sale, and the beneficial-ownership information federal anti-money-laundering rules require for residential real estate transfers. The Privacy Policy describes how we handle it.

6. Exit type and the Shares you keep

6.1 You choose a Full Exit or a Hybrid Exit at onboarding.

6.2 In a Hybrid Exit you may keep no more than two (2) Shares. The Shares offered for sale are the eight Shares less those you keep.

6.3 The first Share you keep is the Legacy Seat and carries no fee. A second kept Share requires the Platform Enrollment Fee for that Share, at the rate then in effect, payable on the Listing Commitment screen. The fee is fully earned when paid and is not refunded. If the listing ends without a closing, the fee remains good for twelve (12) months from the date it was paid: if you list the Property again on the Platform within that time and keep a second Share, you pay no further fee for it.

6.4 You may change your exit type or Retention Election until Terms Freeze. Each change is confirmed by your Listing Agent and recorded. After Terms Freeze, neither can be changed.

7. Your listing content

7.1 Photographs, descriptions, captions and comments for your listing go first to your Listing Agent for approval, and then through divieight's pre-publication review, before anything is published.

7.2 Listing content must be accurate and must not:
• describe a Share as an investment or make claims about return, income, yield, profit or appreciation; or
• state or suggest any preference, limitation or discrimination prohibited by fair housing law or by divieight's Anti-Discrimination Policy.

7.3 divieight may decline or remove content that does not meet Section 7.2. It will tell you and your Listing Agent why.

7.4 Your content remains yours. You grant divieight a licence to display it on the Platform while the listing is active and to keep it in the audit record afterwards.

8. Price and terms of sale

8.1 You set the asking price and the other terms of sale with your Listing Agent. You may change them until Terms Freeze.

8.2 At Terms Freeze, the asking price and terms of sale are fixed for the remainder of the listing, so that every buyer who joins the Buyer Group joins on the same terms.

8.3 As a condition of listing on the Platform, you agree that the buyer-side real estate commission, payable under the LLC's written buyer-representation agreement and not exceeding three percent (3.0%) of the purchase price of the Shares sold to buyers, is paid from your sale proceeds at closing by the title or escrow company. Shares you keep are excluded from that calculation. Your asking price should allow for it.

9. Timeline

9.1 Your listing is published once it clears Section 7. It remains active for one hundred eighty (180) days from publication (the "Listing Period"). Before Terms Freeze, you may extend it by notice on the Platform.

9.2 Buyers reserve and commit to Shares during the Listing Period. You and your Listing Agent can follow progress on the Share reservation tracker.

9.3 If Terms Freeze has occurred when the Listing Period would end, the listing continues until ninety (90) days after Terms Freeze, unless an offer is presented under Section 9.4 before then.

9.4 At Hard-Lock, the Buyer Group's agent (the Heavy Lifting Agent) presents the LLC's offer on the fixed price and terms. You agree to accept an offer that matches the fixed price and terms, and to sign a Purchase Agreement on those terms within five (5) business days. The Purchase Agreement then governs the sale, including deadlines, earnest money, inspections and closing.

10. Ending the listing

10.1 Before Terms Freeze, you may withdraw your listing at any time by notice on the Platform.

10.2 After Terms Freeze, you may withdraw only while the Property is less than half committed: that is, while the Shares committed by buyers, together with any Shares you keep, total fewer than four (4). You withdraw by notice on the Platform, and the withdrawal takes effect fourteen (14) days later. If that total reaches four (4) before then, the notice has no effect and the listing continues. You agree not to sell the Property, or any interest in it, to any buyer introduced through the Platform, other than through the Platform, for twelve (12) months after your withdrawal takes effect.

10.3 The listing also ends when the Listing Period, and any continuation under Section 9.3, ends without an offer having been presented under Section 9.4, when a Purchase Agreement ends without closing, or when the sale closes.

10.4 When the listing ends without a closing, the Property is removed from public view. Buyers who had reserved Shares are told only that the listing has ended.

11. Selling elsewhere

11.1 The Platform listing is not exclusive. You may also market the Property elsewhere through your Listing Agent. If you sign a contract to sell the Property, or any interest in it, outside the Platform, you will tell divieight within two (2) business days, and the listing ends.

12. Closing

12.1 The title or escrow company named in the Purchase Agreement conducts the closing, pays your proceeds, pays every commission from the sale proceeds in accordance with state law, and files the federal information return for the sale as the law requires.

12.2 divieight provides the title or escrow company with the documents and information the Platform holds for the transaction, and records the closing.

13. If you keep Shares (Hybrid Exit)

13.1 Before your listing is published, you complete the same vetting as every buyer, including the eligibility declaration, and you acknowledge the Operating Agreement.

13.2 At closing you become a member of the LLC that acquires the Property, holding the Shares you kept, with the same rights and duties as every other holder of a Share. The Operating Agreement governs you in all respects from then on.

13.3 Your kept Shares are subject to the twelve-month Retention Lock (the Mandatory Holding Period in the Operating Agreement) and to the Operating Agreement's limit of two Shares per owner, however acquired.

14. Fair housing

You agree to comply with all fair housing laws and with divieight's Anti-Discrimination Policy in every part of your listing and sale.

15. General

15.1 Electronic signature. You sign this Agreement electronically, as Section 11 of the Terms describes.

15.2 Disputes and governing law. Sections 16 and 17 of the Terms apply to this Agreement, including binding individual arbitration and the class action waiver.

15.3 Version. The version of this Agreement you sign is recorded and governs your listing. A later version applies to a listing only if you sign it.

15.4 Survival. Sections 3.3, 7.4, 10.2, 12 and 15 survive the end of the listing.

15.5 Notices. We send notices to you on the Platform and by email to the address on your account. You send notices to us on the Platform or to support@divieight.com.`;

export function buildListingAgreement(s: SignaturePart): string {
  const names = s.coOwners.length ? `${s.sellerName}, for themselves and for ${s.coOwners.join(", ")}` : s.sellerName;
  const hybrid = s.exitType === "hybrid_exit";
  return `${BODY.trimEnd()}

Signed by the Seller (electronically, on the Platform)

Name(s): ${names} Date: ${longDate(s.day)}

Property: ${s.propertyLine}

Exit type: ${hybrid ? "Hybrid Exit" : "Full Exit"} Retention Election: ${hybrid ? shares(s.retainedShares) : "None"}

divieight, LLC`;
}
