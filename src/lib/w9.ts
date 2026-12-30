/** Buyer W-9 (shared, no server imports). One W-9 per Account Member. */

export const TAX_CLASSIFICATIONS = [
  { value: "individual", label: "Individual / sole proprietor or single-member LLC" },
  { value: "c_corporation", label: "C corporation" },
  { value: "s_corporation", label: "S corporation" },
  { value: "partnership", label: "Partnership" },
  { value: "trust_estate", label: "Trust / estate" },
  { value: "llc", label: "Limited liability company (taxed as C, S or partnership)" },
] as const;

export type TaxClassification = (typeof TAX_CLASSIFICATIONS)[number]["value"];

/**
 * Whether a company, trust or partnership can own shares. Off: the members of each home's LLC are people, so a buyer's W-9, and that of a seller who
 * keeps shares, is an individual's, with an SSN or an ITIN. The database holds the same rule (people-only-buyers.sql). A seller who sells every share
 * and a broker are not owners: this doesn't touch them.
 */
export const ENTITY_BUYERS_ENABLED: boolean = false;

export const PEOPLE_ONLY_TEXT = "Shares are held by people, in their own names.";

export type TinKind = "ssn" | "ein" | "itin";

export const TIN_KIND_NAMES: Record<TinKind, string> = {
  ssn: "Social Security number",
  itin: "Individual taxpayer number (ITIN)",
  ein: "Employer Identification Number",
};
export const TIN_PLACEHOLDERS: Record<TinKind, string> = { ssn: "123-45-6789", itin: "912-70-1234", ein: "12-3456789" };

/** The tax numbers an owner can give. */
export const ownerTinKinds = (): TinKind[] => (ENTITY_BUYERS_ENABLED ? ["ssn", "itin", "ein"] : ["ssn", "itin"]);

export const asTinKind = (v: unknown): TinKind => (v === "ein" || v === "itin" ? v : "ssn");

/** How a W-9's classification is shown. */
export const classificationLabel = (value: string): string =>
  value === "individual" && !ENTITY_BUYERS_ENABLED ? "Individual" : (TAX_CLASSIFICATIONS.find((c) => c.value === value)?.label ?? value);

/** Refuses a company's classification, or an EIN, on the W-9 of someone who owns or will own a share. */
export function assertOwnerIsPerson(classification: string, kind: TinKind): void {
  if (ENTITY_BUYERS_ENABLED) return;
  if (classification !== "individual") throw new Error(`${PEOPLE_ONLY_TEXT} The tax classification must be Individual.`);
  if (kind === "ein") throw new Error(`${PEOPLE_ONLY_TEXT} Enter a Social Security number or an ITIN, not an Employer Identification Number.`);
}

/**
 * Validates and normalises a TIN: 9 digits, as an SSN (123-45-6789), an ITIN (912-70-1234) or an EIN (12-3456789).
 * Returns only digits. Never echoes the TIN back in an error.
 */
export function normalizeTin(input: string, kind: TinKind): string {
  const digits = String(input ?? "").replace(/[\s-]/g, "");
  if (!/^\d{9}$/.test(digits)) throw new Error(`Enter a 9-digit ${TIN_KIND_NAMES[kind]}.`);
  if (kind === "ssn") {
    // Never-issued SSN ranges: area 000, 666 or 900–999; group 00; serial 0000.
    const area = Number(digits.slice(0, 3));
    if (area === 0 || area === 666 || area >= 900 || digits.slice(3, 5) === "00" || digits.slice(5) === "0000") throw new Error("That isn't a valid Social Security number.");
  } else if (kind === "itin") {
    // An ITIN starts with 9, and its middle two digits are 50 to 65, 70 to 88, 90 to 92 or 94 to 99.
    const group = Number(digits.slice(3, 5));
    const issued = (group >= 50 && group <= 65) || (group >= 70 && group <= 88) || (group >= 90 && group <= 92) || group >= 94;
    if (digits[0] !== "9" || !issued) throw new Error("That isn't a valid ITIN.");
  } else if (digits.startsWith("00")) {
    throw new Error("That isn't a valid Employer Identification Number.");
  }
  return digits;
}

export const tinLast4 = (digits: string) => digits.slice(-4);

/** How a stored TIN is shown, ever: last four only. */
export const maskedTin = (last4: string | null, kind: TinKind | null) => (last4 ? (kind === "ein" ? `••-•••${last4}` : `•••-••-${last4}`) : "—");
