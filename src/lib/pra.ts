/**
 * The Priority Reservation & Membership Agreement, Version 16 (December 16, 2026): the one a buyer reads and signs now. The text is the client's, word for word
 * (docs/legal/pra-v16.txt is the copy a test compares it with). Only the names and the date in the signature part are filled in.
 *
 * People sign this text: a change is a new version, never an edit of this one. The earlier v2 text stays in legal-documents.ts for the signatures made on it.
 * Built on the server only: a page shows what the server sends it, so what is read, hashed, signed and kept is one text.
 */
export const PRA_VERSION = "v16";
export const PRA_EFFECTIVE = "December 16, 2026";
export const PRA_CHANGED =
  "The Priority Reservation Agreement changed since you opened this page. Reload the page and read it again before you sign.";

const LINE = "____________________________";

/** "2026-12-30" becomes "December 30, 2026". */
export const praDate = (day: string) =>
  new Date(`${day}T12:00:00Z`).toLocaleDateString("en-US", {
    timeZone: "UTC",
    month: "long",
    day: "numeric",
    year: "numeric",
  });

/**
 * The agreement for one person. `day` is null while it is only being read: the signature and the date are then left blank.
 * `signer` is set when somebody signs it for this person under documented authority.
 */
export function buildPra(p: { name: string | null; signer?: string | null; day: string | null }): string {
  const name = p.name?.trim() || LINE;
  const signer = p.signer?.trim();
  return `${PRA_TEXT}

Signature

Acceptance Date: ${p.day ? praDate(p.day) : LINE}
Preferred Member: ${!p.day ? LINE : signer ? `${name}, by ${signer} under documented authority` : name}
Printed Name: ${name}

divieight, LLC, Manager

By: ${LINE}
Name: ${LINE}
Title: ${LINE}`;
}

const PRA_TEXT = `PRIORITY RESERVATION & MEMBERSHIP AGREEMENT

(This is a legally binding agreement; you should consult an attorney.)

Version 16 - December 16, 2026. This version conforms the Agreement to two decisions: that of 7 December 2026 that financial capacity is re-verified at defined steps only: when the Preferred Member indicates interest in a Subject Property or joins a Buyer Group, when asked to authorize an offer, and when the Closing Funds Notice is issued (Sections 2.1 and 10.5); and that of 15 December 2026 that the Platform's model assumes a full-price offer and that the buyer-side commission is paid from the seller's proceeds, not funded by the Preferred Member (Sections 7.2, 7.5, 9.4 and 9.8). Versions 14 and 15 are superseded in their entirety.

This PRIORITY RESERVATION & MEMBERSHIP AGREEMENT (the “Agreement” or “PRA”) is made between divieight, LLC, a Utah limited liability company (the “Manager”), and the undersigned (the “Preferred Member”) as of the Acceptance Date set forth on the signature page.

RECITALS

WHEREAS, the Manager operates a proprietary digital platform (the “Platform”) for the vetting, matching, and educational onboarding of individuals seeking co-ownership of residential real-estate properties listed on the Platform (each, a “Subject Property”) in groups of eight buyers (a “Buyer Group”);

WHEREAS, the Preferred Member desires access to the Platform to identify a compatible Buyer Group and to participate in the structured acquisition of a Subject Property through a separate, standalone Delaware limited liability company (the “LLC”) formed to take title to that Subject Property;

WHEREAS, the vetting process involves immediate third-party costs and administrative labor, including identity verification (KYC), a liveness confirmation, financial liquidity vetting (via Plaid or equivalent), screening against United States government sanctions, politically-exposed-person and law-enforcement watchlists, and compatibility filtering;

WHEREAS, the Manager maintains a Virtual Data Room for each Subject Property, containing the due-diligence reports (appraisals, inspections, inventory, and similar) for review by Preferred Members prior to formal participation in the acquisition;

WHEREAS, the Preferred Member’s execution of this Agreement entitles the Preferred Member to a Priority Rank, which is recorded by the Platform with a precise time stamp when the Preferred Member indicates interest in a Subject Property — a rank that determines the Preferred Member’s order of selection on the Use Schedule (an exhibit to the property’s Co-Ownership Operating Agreement) and certain other ordering rights set forth in the platform documentation; the words “Priority” and “Reservation” in the title of this Agreement reflect, respectively, the rank-by-time-stamp and the slot-reservation features of the Platform’s Buyer Group formation process; and

WHEREAS, the Preferred Member acknowledges that the divieight Terms and Conditions govern the Preferred Member’s general relationship with the Platform, and that any acquisition initiated under this Agreement will require the Preferred Member’s separate execution of the property’s Co-Ownership Operating Agreement at closing.

AGREEMENT

NOW, THEREFORE, in consideration of the promises, mutual obligations, and efficient use of time herein set forth, the parties agree as follows:

1. Platform Enrollment Fee and Term

Upon execution of this Agreement, the Preferred Member shall pay a Platform Enrollment Fee of Two Thousand Five Hundred Seventy Dollars ($2,570) (the “Platform Enrollment Fee”).

1.1. Term of Access. The Platform Enrollment Fee grants the Preferred Member twelve (12) months of “Priority Status” within the Platform.

1.2. Earned Status. The Platform Enrollment Fee is fully earned by the Manager upon receipt, in consideration of the Manager’s immediate commencement of the vetting process, the Preferred Member’s access to the Platform, the deployment of the Manager’s proprietary matching algorithm, and as compensation to the Manager for the performance of the duties referenced in Section 4. The Platform Enrollment Fee is not a deposit toward real estate, is not held in escrow, and is not refundable at any time and under any circumstances.

1.3. Priority Rank. The Preferred Member’s payment of the Platform Enrollment Fee, together with the Preferred Member’s electronic execution of this Agreement, entitles the Preferred Member to receive a Priority Rank. No Priority Rank is recorded until the Preferred Member indicates interest in a specific Subject Property through the Platform.

The Priority Rank is determined by the precise time stamp at which the Platform records that indication of interest, and is specific to that Subject Property. Where the Preferred Member joins the Buyer Group for that property, the Priority Rank determines the Preferred Member’s order of selection on the property’s Use Schedule, an exhibit to the property’s Co-Ownership Operating Agreement, and may also affect the ordering of other rights as set forth in the Platform’s operational documentation. Selection by a higher-ranked member precedes selection by a lower-ranked member. The Co-Ownership Operating Agreement binds every Owner to the resulting order of selection.

The Priority Rank is personal to the Preferred Member and may not be sold or assigned apart from a membership interest acquired under it. Where the Preferred Member later transfers a membership interest in accordance with the Co-Ownership Operating Agreement, the Priority Rank associated with that interest passes to the acquiring Owner, who succeeds to the same order of selection.

The Priority Rank is extinguished where the Preferred Member withdraws from the Buyer Group for the Subject Property to which it attaches, upon Default, and upon expiry of the term described in Section 1.1.

1.4. Change of Preference. The Preferred Member may hold a Priority Rank for only one Subject Property at a time. Where the Preferred Member indicates interest in a different Subject Property, the Priority Rank for the earlier property is released and a new Priority Rank is recorded as of the time stamp of the later indication. Where the Preferred Member has joined a Buyer Group for the earlier Subject Property, an indication of interest in a different Subject Property constitutes withdrawal from that Buyer Group.

A released Priority Rank is not restored, and a Preferred Member who again indicates interest in a Subject Property for which a Priority Rank was previously released receives a new Priority Rank recorded as of that later time.

A change of property preference does not extend the term described in Section 1.1 and gives rise to no additional Platform Enrollment Fee.

2. The 12-Month Service Guarantee

The Manager acknowledges that matching compatible co-owners requires diligence.

2.1. Data Freshness. A verification of the Preferred Member's financial capacity remains current for thirty (30) days. The Manager shall, at its own expense, re-verify the Preferred Member's financial capacity through Plaid or an equivalent service (i) whenever the Preferred Member indicates interest in a Subject Property or joins a Buyer Group, if the most recent verification is no longer current; (ii) whenever the Preferred Member is asked to authorize an offer to purchase; and (iii) when the Closing Funds Notice described in Section 7.4 is issued, measured against the amount the Preferred Member then remains obliged to fund. The Manager has no obligation to re-verify a Preferred Member who has taken none of those steps, and the absence of a current verification does not shorten the term described in Section 1.1.

2.2. No Application to Other Costs. The Platform Enrollment Fee is fully earned by the Manager upon receipt and is not refundable, transferable, or creditable. It is not applied, in whole or in part, against the purchase price of any 1/8th share, against earnest money, against closing-table costs, against any real-estate commission, or against any other amount the Preferred Member is required to fund in connection with an acquisition. The Platform Enrollment Fee purchases Platform access and the vetting, onboarding, and administrative services described in Sections 1 and 4, and nothing further.

3. Seller Retention

Where a Subject Property is sourced from a seller who elects a Hybrid Exit, the seller may retain no more than two (2) 1/8th shares. The seller’s first retained 1/8th share (the “Legacy Seat”) is exempt from the Platform Enrollment Fee. Each additional retained 1/8th share requires the seller to pay a separate Platform Enrollment Fee per share, at the rate then in effect, in accordance with the Platform’s seller-onboarding procedures.

4. Disbursement and Use of Funds

The Platform Enrollment Fee is allocated, in part, to the Manager’s costs of operating the Platform’s vetting and onboarding infrastructure, including:

• Vetting costs: identity verification (KYC), liquidity verification (via Plaid or equivalent), and sanctions and watchlist screening;
• Organization: formation and administration of the property’s standalone Delaware limited liability company; and
• Matching: access to the Platform and compatibility filtering with prospective Buyer Group members.

5. Withdrawal and Vacated Places in a Buyer Group

Joining a Buyer Group is the free choice of each Preferred Member. The Manager does not select, assign, invite or install any Preferred Member into a Buyer Group.

5.1. Vacated Place. Where the Preferred Member (the “Withdrawing Member”) withdraws from a Buyer Group, or is in Default under Section 8, the Withdrawing Member’s place in that Buyer Group becomes open. The Platform shows the open place in the same way it shows any Buyer Group with room, and any Preferred Member who meets Section 5.2 may choose to join it. Nothing the Platform shows about the open place identifies the Withdrawing Member or states the reason the place became open.

5.2. Joining a Vacated Place. A Preferred Member who chooses to join a vacated place (a “Joining Member”) must have completed the vetting described in Section 10.5 and compatibility filtering, and must execute the documents, and deposit any earnest money, that the other members of the Buyer Group have executed or deposited, within the time the transaction requires. A Joining Member’s Priority Rank ranks after that of every member already in the Buyer Group. Section 1.4 applies to any Priority Rank the Joining Member holds for another Subject Property.

5.3. Release of the Withdrawing Member. The Withdrawing Member is released from further obligations regarding the specific Subject Property upon withdrawal, whether or not the vacated place is filled. The disposition of the Withdrawing Member’s Platform Enrollment Fee remains as set forth in Section 1.2 (non-refundable; fully earned upon receipt). For the avoidance of doubt, where the Withdrawing Member’s withdrawal constitutes a Default under Section 8, the additional consequences of Default set forth in Section 8 also apply.

6. Earnest Money

6.1. Distinction from the Platform Enrollment Fee. The Platform Enrollment Fee described in Section 1 is paid by the Preferred Member at the execution of this Agreement, is fully earned by the Manager upon receipt, and compensates the Manager for Platform access and vetting services. The Platform Enrollment Fee is separate and distinct from any earnest money the Preferred Member may be required to deposit in connection with a specific real-estate transaction.

6.2. When Earnest Money Is Required. Earnest money becomes payable at the time a seller of a Subject Property formally accepts the Buyer Group’s offer to purchase. Each Preferred Member shall deposit, in proportion to the number of 1/8th shares the Preferred Member is acquiring, the Preferred Member’s pro-rata share of the aggregate earnest money required by the Real Estate Purchase Agreement.

6.3. Custody of Earnest Money. Earnest money is held in escrow by the title or escrow company designated for the transaction, in accordance with the terms of the Real Estate Purchase Agreement and applicable state real-estate law. The Manager does not hold earnest money.

7. Closing Funds

7.1. What the Platform Enrollment Fee Funds. The Platform Enrollment Fee described in Section 1, together with the allocations described in Section 4, funds the Manager’s compensation as platform operator and as manager of the LLC; the Platform’s third-party API and vendor costs (including without limitation Plaid, ARELLO, identity-verification services, and sanctions and watchlist screening services); the property appraisal; and the property inspection. The Platform Enrollment Fee does not fund any payment to any real estate agent, broker, or brokerage.

7.2. What the Platform Enrollment Fee Does Not Fund. The Platform Enrollment Fee does not fund any line item that would appear on the closing settlement statement, including without limitation: the purchase price of the Preferred Member’s 1/8th share(s); applicable property and transfer taxes; title-company fees and title insurance; recording fees; escrow fees; lender fees (if any); and any prepaid items. These costs are paid by the Preferred Member separately at closing as described in Section 7.3. The buyer-side real-estate commission is not among them; it is paid from the seller's proceeds as described in Section 7.5.

7.3. Preferred Member’s Closing-Table Funding Obligation. In addition to the Platform Enrollment Fee and any required earnest money (Section 6), the Preferred Member shall fund, in proportion to the number of 1/8th shares the Preferred Member is acquiring, the Preferred Member’s pro-rata share of the closing-table costs identified on the closing settlement statement for the Subject Property, including the items described in Section 7.2.

7.4. Closing Funds Notice. In advance of closing, the Manager shall issue to each Preferred Member a Closing Funds Notice identifying: (i) the exact amount the Preferred Member is required to fund; (ii) the title or escrow company’s escrow account information; (iii) the wire deadline (as specified in the Real Estate Purchase Agreement and the closing schedule); and (iv) acceptable funding methods. The Manager does not hold or distribute closing funds; closing funds are wired by the Preferred Member directly to the title or escrow company’s escrow account. Failure of the Preferred Member to fund the closing-table costs in full by the deadline specified in the Closing Funds Notice constitutes a Default under Section 8.

7.5. Buyer-Side Commission. The Preferred Member acknowledges that the LLC, as buyer entity, will engage a Buyer’s Agent (the Heavy Lifting Agent described in Section 9.2, who may or may not be the Preferred Member’s own Resident Agent referenced in Section 9.1) through a written buyer-representation agreement to facilitate the LLC’s acquisition of the Subject Property at a buyer-side commission not exceeding three percent (3.0%) of the purchase price, allocated per the Platform’s commission cascade framework. It is noted that every seller who lists on the Platform agrees, as a condition of listing, that this commission is paid from the seller's proceeds at closing. The Preferred Member does not fund it, and it is not included in the Closing Funds Notice issued under Section 7.4.

8. Default

Once a seller has accepted a formal offer to purchase a Subject Property, the Preferred Member’s status moves from “Priority Member” to “Contract Participant.” If the Preferred Member subsequently fails to close — including by failing to deposit earnest money under Section 6, by failing to fund the closing-table costs by the deadline specified in the Closing Funds Notice (Section 7.4), or by any other failure to perform the Preferred Member’s obligations under the Real Estate Purchase Agreement (a “Default”) — the consequences are as follows:

8.1. Forfeiture of Earnest Money. The defaulting Preferred Member’s pro-rata earnest-money deposit is forfeited in accordance with the terms of the Real Estate Purchase Agreement. The Platform Enrollment Fee remains as set forth in Section 1.2 (non-refundable; fully earned upon receipt) and is unaffected by the Default.

8.2. Release from Further Obligations. Upon Default, the defaulting Preferred Member is released from any further obligation under this Agreement with respect to the specific Subject Property. The defaulting Preferred Member’s release is a consequence of the Default itself and the forfeiture of the earnest-money deposit, and is not contingent upon the vacated place being filled.

8.3. The Manager’s Obligation to Preserve the Acquisition. Upon Default, the Manager shall act diligently and in good faith to preserve the acquisition for the benefit of the non-defaulting Preferred Members, including by (i) opening the defaulting Preferred Member’s place in the Buyer Group under Section 5; (ii) coordinating with the title or escrow company, with the Resident Agents tethered to the non-defaulting Preferred Members, and with the seller and the seller’s representatives, to keep the transaction on track; and (iii) communicating timely status updates to the non-defaulting Preferred Members. The Manager’s obligation under this Section 8.3 is one of best efforts; the Manager does not guarantee that any Preferred Member will choose to join the Buyer Group in time to preserve the closing.

8.4. Failure to Salvage. If no Preferred Member joins the vacated place in time to preserve the closing, and the seller terminates the Real Estate Purchase Agreement as a result, the non-defaulting Preferred Members shall receive their pro-rata earnest-money deposits, and any closing-table funds already wired to the title or escrow company, returned to them through escrow in accordance with the Real Estate Purchase Agreement. The defaulting Preferred Member’s forfeited earnest-money deposit shall be applied as the Real Estate Purchase Agreement directs.

8.5. Termination of Priority Status. Notwithstanding Section 1.1, the Preferred Member’s twelve-month Priority Status terminates upon Default. The defaulting Preferred Member shall not be entitled to apply the Platform Enrollment Fee, or any portion of it, to a different Subject Property, to a future acquisition, or to any other use within the Platform after Default. A Preferred Member who has Defaulted and who later wishes to re-engage the Platform must complete a new onboarding cycle and pay a new Platform Enrollment Fee at the rate then in effect.

9. Agency Representation and Professional Compensation

The Preferred Member acknowledges and agrees that the Manager, in its capacity as administrative manager of the LLC and as Lead Buyer for purposes of acquisition coordination, is authorized to coordinate the acquisition of the Subject Property on behalf of the Buyer Group. The Manager acts in the name of the LLC and does not act in the name of, or as attorney-in-fact for, any Preferred Member.

9.1. Buyer Representation. Each Preferred Member is represented in the purchase transaction by their own individually selected and tethered real-estate agent who is licensed in the Subject Property’s geographic market (the “Resident Agent”). The Resident Agent owes the Preferred Member the full fiduciary duties of buyer representation. Whether the Preferred Member’s Resident Agent is the Preferred Member’s pre-existing agent, an agent who originally introduced the Preferred Member to the Platform, or an agent assigned by the Platform from among locally licensed and tenured agents, the Resident Agent’s representation of the Preferred Member is preserved and unaffected by this Agreement.

9.2. Coordination with the Manager. To facilitate the orderly coordination of the acquisition, one of the Resident Agents tethered to the Buyer Group serves as the primary point of contact between the Buyer Group’s agents and the Manager (in the Manager’s capacity as administrative manager of the LLC and as Lead Buyer). That agent is selected by the Manager from among the Resident Agents tethered to members of the Buyer Group, in accordance with the selection process maintained in the Platform’s operational documentation, and must accept the role. Selection is an administrative act of the Manager; it is not a fiduciary act toward any Preferred Member, and it confers no compensation on the Manager. This designation does not alter, diminish, or transfer any other Resident Agent’s representation of, or fiduciary duties to, that agent’s tethered Preferred Member; each Preferred Member continues to be represented by their own Resident Agent. The Platform refers to this designated coordinating agent as the “Heavy Lifting Agent” in its operational documentation; for purposes of this Agreement, the Preferred Member need only understand that one Resident Agent of the Buyer Group will serve this coordinating role, and that the Manager designates which one.

9.3. Referring Agent. The Preferred Member may have been introduced to the Platform by a real-estate agent (a “Referring Agent”). Where the Referring Agent does not live or work in the Subject Property’s geographic market, the Referring Agent is a “Non-Resident Agent” and is entitled, under a Standard NAR Referral Agreement, to twenty-five percent (25%) of the buyer-side commission attributable to the Preferred Member’s share, with the remaining seventy-five percent (75%) allocated to the Preferred Member’s tethered Resident Agent. Where the Referring Agent is licensed in the Subject Property’s market and is acceptable to the Preferred Member, the Referring Agent may serve as the Preferred Member’s Resident Agent, in which case no Non-Resident Agent referral allocation arises. Where the Preferred Member came to the Platform without referral, no Referring Agent compensation arises and one hundred percent (100%) of the buyer-side commission attributable to the Preferred Member’s share is allocated to the Preferred Member’s tethered Resident Agent.

9.4. Buyer-Side Commission. The buyer-side real-estate commission does not exceed three percent (3.0%) of the gross purchase price, calculated on the value of the shares purchased by the Buyer Group and excluding any 1/8th shares retained by a Hybrid-Exit seller. It is paid from the seller's proceeds at closing, as every seller agrees in the Platform's Listing Agreement, and the Preferred Member has no obligation to fund it.

9.5. Commission Flow. The buyer-side commission is paid at closing by the title or escrow company from the closing-table proceeds, in accordance with the Platform’s commission framework and applicable state real-estate-licensing law. Each agent’s portion is disbursed to that agent’s sponsoring broker (the agent’s Broker of Record). The Manager does not earn, share in, or distribute real-estate commissions.

9.6. Manager’s Fiduciary Restraint and Buyer-Authorization Requirement. Notwithstanding the Manager’s authority under this Section 9 to coordinate the acquisition of the Subject Property, the Manager shall not undertake the following actions without the express, contemporaneous authorization of the affected Preferred Member: (i) the tender of any offer to purchase the Subject Property, or any modification, counter-offer, or revision to a previously tendered offer; (ii) the acceptance of any seller counter-offer; (iii) the acceptance of the final terms (price, contingencies, closing date, and material conditions) of the Real Estate Purchase Agreement; (iv) the waiver of any contingency in the Real Estate Purchase Agreement; and (v) any other action that in substance constitutes a fiduciary buyer-side action properly within the incumbency of the Preferred Member’s tethered Resident Agent. The Manager’s coordination role does not include substituting the Manager’s judgment for the judgment of the Preferred Member or the Preferred Member’s Resident Agent on matters within the Resident Agent’s professional incumbency. Where Preferred Member authorization is required under this subsection, the Manager will collect such authorization through the Platform’s documented authorization mechanism, time-stamped and audit-logged.

9.7. Appraisal and Inspection Communication. The Manager will arrange, using funds described in Section 7.1, for an independent property appraisal and a property inspection of the Subject Property, each conducted by a qualified, licensed professional. Upon completion of the appraisal and the inspection, the Manager will promptly make the resulting reports available to each Preferred Member through the Preferred Member’s portal and through the Preferred Member’s tethered Resident Agent, in unredacted form. The Manager will not interpret, characterize, or recommend any course of action with respect to the contents of the appraisal or the inspection report; the interpretation of those reports and any resulting decision (proceeding to closing, requesting a price adjustment, requesting repairs, withdrawing under contingency, or otherwise) belongs to each Preferred Member, advised by the Preferred Member’s tethered Resident Agent. The Manager will, however, promptly surface any material adverse finding (such as a substantial appraisal-versus-purchase-price gap, a structural concern, or a hazardous-condition finding) to all affected Preferred Members and to their Resident Agents, so that they may take timely action.

9.8 Full-Price Offer. The Preferred Member acknowledges that the Platform's model assumes an offer to purchase the Subject Property at the seller's full asking price, subject to appraisal and inspection. This acknowledgment does not require the Preferred Member to authorize any offer. No offer will be tendered without the Preferred Member's authorization under Section 9.6.

10. Manager Limitation of Liability; Mutual Hold-Harmless Among Preferred Members

10.1. Manager’s Standard of Performance. The Manager’s obligations under this Agreement are obligations of good faith and reasonable diligence, not guarantees of outcome. The Manager does not warrant that any specific acquisition will close, that any Buyer Group will form, that any property will pass appraisal or inspection, or that any other Preferred Member will perform their obligations under this Agreement, the Real Estate Purchase Agreement, or the Co-Ownership Operating Agreement.

10.2. Limitation of Liability for Preferred-Member Conduct. The Manager shall not be liable to the Preferred Member for any loss, cost, delay, or damage arising out of or relating to the conduct, performance, or non-performance of any other Preferred Member, including without limitation any other Preferred Member’s withdrawal, default, breach of the Real Estate Purchase Agreement, breach of the Co-Ownership Operating Agreement, or breach of this Agreement. The Preferred Member acknowledges that co-purchase and co-ownership inherently depend on the cooperation of fellow Preferred Members, and the Preferred Member assumes the risk of fellow-Preferred-Member non-performance to the extent such non-performance is not the result of the Manager’s gross negligence or willful misconduct.

10.3. Mutual Hold-Harmless. The Preferred Member agrees to hold the Manager harmless from any claim, demand, or liability brought against the Manager by the Preferred Member, or by anyone claiming through the Preferred Member, that arises out of the conduct, performance, or non-performance of any other Preferred Member, except where the loss results from the Manager’s gross negligence or willful misconduct.

10.4. No Third-Party Beneficiaries. Except as expressly stated in this Agreement, no Person other than the Manager and the Preferred Member shall have any rights under this Agreement.

10.5. Nature and Limits of Vetting. Vetting, on the divieight platform, means: confirmation of identity against a government-issued document; a liveness confirmation that a real person is present and that the document is theirs; screening against United States government sanctions, politically-exposed-person and law-enforcement watchlists; verification of financial capacity; and a declaration made under penalty of perjury that the participant meets the published Participant Eligibility Standard. Vetting does not include a criminal history search and does not involve a consumer report. The Manager additionally performs compatibility filtering, which is not part of vetting.

The sanctions, politically-exposed-person and law-enforcement screening and the verification of financial capacity are checks against records and information made available to the Manager by third-party providers at a particular point in time. The Manager performs them in good faith and on the same standard for every Preferred Member, and nothing in this subsection reduces that obligation. The Manager does not represent or warrant that any record source is complete, current or accurate, that any record exists or does not exist, or that any matter would be disclosed by the checks performed. Vetting that discloses no adverse matter is not a finding that no adverse matter exists.

The eligibility declaration is not a check. It is a sworn statement by the Preferred Member who makes it, and the Manager does not verify it. The Manager does not search court records, does not obtain a criminal history report in the ordinary course, and does not compare what any Preferred Member declares against any outside source. In the ordinary course, a Preferred Member who declares untruthfully is not detected by anything the Manager does. Every Preferred Member should understand that the other members of a Buyer Group have sworn to their own eligibility and that no one has checked it.

The Manager makes no representation or warranty as to the character, honesty, judgment, conduct or future behavior of any Preferred Member, and no Preferred Member is entitled to treat another Preferred Member’s completion of vetting, or admission to a Buyer Group, as evidence of any of those things. Each Preferred Member is responsible for their own dealings with every other Preferred Member.

What is repeated, and what is not. The confirmation of identity, the liveness confirmation and the eligibility declaration are performed once, as a condition of participation. The verification of financial capacity is repeated as described in Section 2.1, when the Preferred Member takes a step toward a purchase and when the Closing Funds Notice is issued. The screening against sanctions, politically-exposed-person and law-enforcement watchlists is repeated periodically while the account is active. Apart from those, the Manager has no obligation to re-vet any Preferred Member and no obligation to monitor any Preferred Member after vetting is complete.

The Preferred Member’s own obligation runs the other way. In the eligibility declaration the Preferred Member undertakes to notify the Manager within ten days if any statement in it stops being true.

11. No Equitable Rights; No Recording

This Agreement shall not be recorded nor shall payment of the Platform Enrollment Fee create an equitable interest in real property.

12. Acknowledgments

The Preferred Member represents that the Preferred Member has read this Agreement before payment of the Platform Enrollment Fee, having been presented with the full Agreement on a Pre-Payment Review screen (scrollable, searchable, and downloadable), and acknowledges that the Platform Enrollment Fee is a payment for Platform access and vetting services and is separate from the eventual purchase price of any real-estate interest. The Preferred Member further acknowledges that the Platform records the Preferred Member’s review and acceptance in the Audit Vault as a time-stamped event tied to the Preferred Member’s account.

13. Fund Handling

The Platform Enrollment Fee is payable to divieight, LLC and held in a corporate operating account maintained by divieight, LLC, to be used for the administrative purposes described in Section 4.

14. Governing Law and Dispute Resolution

The internal affairs of any LLC formed under the Platform are governed by the laws of the State of Delaware, without regard to its conflict-of-laws provisions. Disputes between the Preferred Member and the Manager arising under or relating to this Agreement shall be resolved exclusively by binding individual arbitration administered by the American Arbitration Association (the “AAA”) in Salt Lake County, Utah, in accordance with its Consumer Arbitration Rules then in effect, on the same terms set forth in Section 16 of the divieight Terms and Conditions, including without limitation the class-action waiver, the jury-trial waiver, the small-claims-court and intellectual-property-injunction carve-outs, the thirty-day opt-out, the delegation clause, and the notice-of-dispute and informal-resolution procedure. The Federal Arbitration Act, 9 U.S.C. §§ 1 et seq., governs the interpretation and enforcement of this Section 14. Section 16 of the Terms and Conditions is incorporated herein by reference and applies to disputes under this Agreement; in the event of any conflict between this Section 14 and Section 16 of the Terms and Conditions, the more recent of the two shall control.

15. Indemnification by Preferred Members for Due Diligence Reliance

15.1 Acknowledgment of Due Diligence Materials. Each Preferred Member acknowledges that prior to authorizing the tender of any offer to purchase the Subject Property, the Preferred Member has had access through the Virtual Data Room maintained by the Manager for the Subject Property to, without limitation: (i) the seller’s property-disclosure documents required by applicable state law; (ii) the Subject Property’s inspection report and any addenda or supplemental findings thereto; (iii) the Subject Property’s appraisal; (iv) any inventory schedule applicable to the Subject Property; (v) the title commitment and title-search materials; and (vi) any other due-diligence documents made available by the Manager (collectively, the “Due Diligence Materials”).

15.2 Acknowledgment of Manager’s Restraint on Interpretation. The Preferred Member acknowledges and agrees that the Manager makes the Due Diligence Materials available as received from the originating vendor or third party, without independent verification, interpretation, summary, characterization, or recommendation. Interpretation of the Due Diligence Materials and their implications for the Preferred Member’s decision to participate in the acquisition is the responsibility of the Preferred Member, advised by the Preferred Member’s tethered Resident Agent (whose fiduciary duties run to the Preferred Member and not to the Manager) and, if the Preferred Member so chooses, by independent legal, financial, structural, environmental, or other professional counsel of the Preferred Member’s own selection and at the Preferred Member’s own expense.

15.3 Acknowledgment of Informed Decision. The Preferred Member represents and warrants that: (i) the Preferred Member has had a full and fair opportunity to review each Due Diligence Material; (ii) the Preferred Member has consulted, to the extent the Preferred Member deemed appropriate, with the Preferred Member’s tethered Resident Agent regarding the Due Diligence Materials and the Preferred Member’s decision to participate in the acquisition; (iii) the Preferred Member has had the opportunity to consult with independent counsel of the Preferred Member’s own choosing; (iv) the Preferred Member has made an informed and independent decision to execute this Agreement, to authorize the tender of an offer to purchase the Subject Property, and to fund the Preferred Member’s pro-rata share of the earnest-money deposit and the closing-table costs; and (v) the Preferred Member is not relying upon any representation, statement, opinion, summary, or recommendation by the Manager regarding the contents, accuracy, completeness, or adequacy of any Due Diligence Material.

15.4 Indemnification. To the fullest extent permitted by applicable law, each Preferred Member shall indemnify, defend, and hold harmless the Manager and each of the Manager’s officers, directors, members, managers, employees, agents, affiliates, successors, and assigns (collectively, the “Indemnified Parties”) from and against any and all claims, demands, actions, causes of action, proceedings, suits, liabilities, damages, losses, judgments, settlements, fines, penalties, costs, and expenses, including without limitation reasonable attorneys’ fees and disbursements, expert-witness fees, and court costs (collectively, “Losses”), arising out of, relating to, or in connection with:

(i) the Preferred Member’s reliance upon, or interpretation of, any Due Diligence Material; (ii) the contents, accuracy, completeness, or adequacy of any Due Diligence Material, including without limitation any seller’s property-disclosure document, inspection report, appraisal, inventory schedule, or title-search material; (iii) any condition of the Subject Property — whether known, unknown, disclosed, undisclosed, latent, patent, structural, environmental, mechanical, or otherwise — existing at, prior to, or following the closing of the acquisition; (iv) the Preferred Member’s decision to execute this Agreement, to authorize the tender of an offer to purchase the Subject Property, to fund the Preferred Member’s pro-rata share of the earnest-money deposit or closing-table costs, or to participate in the ownership of the Subject Property through the Subject Property’s Delaware LLC; and (v) any claim by the Preferred Member, or by any person or entity claiming through or on behalf of the Preferred Member, that the Manager failed to disclose, summarize, interpret, or otherwise communicate to the Preferred Member the substance of any Due Diligence Material.

15.5 Exclusions. Notwithstanding the foregoing, this Section shall not require any Preferred Member to indemnify any Indemnified Party for Losses to the extent such Losses are finally determined by a court of competent jurisdiction (or, where applicable, by a binding arbitral tribunal) to have resulted from: (i) the Indemnified Party’s own gross negligence, fraud, or willful misconduct; (ii) the Indemnified Party’s material breach of an express obligation under this Agreement, the platform’s Terms and Conditions, or the Operating Agreement of the Subject Property’s Delaware LLC; or (iii) the Indemnified Party’s violation of a non-waivable right of the Preferred Member under applicable consumer-protection, fair-credit-reporting, fair-housing, or anti-discrimination law.

15.6 Notice and Defense. Upon becoming aware of any claim or proceeding for which indemnification is sought under this Section, the Indemnified Party shall provide reasonably prompt written notice thereof to the Preferred Member. The Preferred Member shall have the right, but not the obligation, to assume the defense of such claim or proceeding with counsel reasonably acceptable to the Indemnified Party, at the Preferred Member’s expense. The failure of the Indemnified Party to provide prompt notice shall not relieve the Preferred Member of indemnification obligations under this Section except to the extent the Preferred Member is materially prejudiced by the delay. The Indemnified Party and the Preferred Member shall reasonably cooperate with one another in the investigation, defense, and resolution of any indemnifiable claim.

15.7 Survival. The acknowledgments, representations, warranties, and indemnification obligations set forth in this Section shall survive: (i) the execution and delivery of this Agreement; (ii) the closing of the acquisition of the Subject Property; (iii) the formation and any subsequent dissolution of the Subject Property’s Delaware LLC; (iv) the Preferred Member’s transfer, withdrawal, expulsion, or termination of the Preferred Member’s membership interest in the Subject Property’s Delaware LLC, by any means, including without limitation a transfer through the Platform’s secondary market; and (v) any termination, expiration, or rescission of this Agreement.

15.8 Joint and Several Liability of Multi-Member Buyer Accounts. Where a Buyer Account includes more than one Account Member, the indemnification obligations set forth in this Section are joint and several among all Account Members of that Buyer Account.

15.9 Cumulative Remedies. The indemnification obligations set forth in this Section are in addition to, and not in limitation of, any other rights or remedies of the Indemnified Parties available under this Agreement, the platform’s Terms and Conditions, the Operating Agreement of the Subject Property’s Delaware LLC, or applicable law.

16. Acceptance

The Preferred Member’s electronic execution of this Agreement on the Platform, together with the Preferred Member’s payment of the Platform Enrollment Fee, constitutes acceptance of this Agreement.`;
